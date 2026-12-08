import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db, transaction } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import * as approvals from '@/app/lib/repositories/approvals'
import * as audit from '@/app/lib/repositories/audit'
import { advanceApprovalChain } from '@/app/lib/approval-engine/resolveApprovalTier'
import type { Verdict } from '@/app/lib/rule-engine/evaluateBooking'
import { expenseCaller } from '@/app/lib/expenses/access'
import type { AlcoholRecord } from '@/app/lib/expenses/alcohol'

// ── POST /api/expense-review/claims/[id]/decide ──────────────────────────────
//   { lines: [{ itemId, approve, approvedAmount?, appeal?, reason? }], note? }
// The approver's decision on their step, line by line: every line of the claim
// decided. Each line is
//   approved             as claimed, or for less with approvedAmount and a
//                        reason (leaving out the alcohol, say)
//   rejected             with a reason
// and a line whose employee appealed ("this isn't alcohol") carries the
// answer: appeal 'accepted' (it stays in) or 'declined' (it comes out, so the
// line is approved for less or rejected). The employee reads every reason.
// Rejecting every line rejects the claim. Otherwise the step is approved and
// the chain moves on (app/lib/approval-engine); after its last step the claim
// is approved or partly approved and goes to reimbursement. A later step may
// change an earlier step's line decisions.
//
// The approvers are whoever the client's "Expense claims" chain names:
// finance usually, anyone the TMC maps (user, 2026-12-08). Finance may also
// decide a claim whose company turned approval on but gave it no chain (it
// would otherwise wait for nobody).
// ─────────────────────────────────────────────────────────────────────────────

type LineIn = { itemId?: unknown; approve?: unknown; reason?: unknown; approvedAmount?: unknown; appeal?: unknown }

export const POST = route(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const me = caller.me
  const { id } = await params
  const claim = isUuid(id) ? await expenses.reviewClaim(db, me.client_id, id) : null
  if (!claim) return Response.json({ error: 'Claim not found' }, { status: 404 })
  if (claim.status !== 'submitted') return Response.json({ error: 'This claim has already been decided.' }, { status: 409 })
  if (claim.employee_id === me.id) return Response.json({ error: "You can't decide your own claim." }, { status: 403 })

  const body = (await req.json().catch(() => null)) as { lines?: LineIn[]; note?: unknown } | null
  const items = await expenses.itemsOfClaim(db, me.client_id, id)
  const given = new Map((Array.isArray(body?.lines) ? body.lines : []).map(l => [l.itemId, l]))
  const lines: expenses.LineDecision[] = []
  for (const item of items) {
    const l = given.get(item.id)
    const what = item.merchant ?? 'a line'
    if (!l || typeof l.approve !== 'boolean') return Response.json({ error: 'Decide every line: approve it or reject it.' }, { status: 400 })
    const reason = typeof l.reason === 'string' ? l.reason.trim() : ''
    if (reason.length > 500) return Response.json({ error: 'A reason can be at most 500 characters.' }, { status: 400 })

    let approvedAmount: number | null = null
    if (l.approve && l.approvedAmount !== undefined && l.approvedAmount !== null) {
      const n = Number(l.approvedAmount)
      if (!Number.isFinite(n) || n <= 0 || Math.abs(Math.round(n * 100) - n * 100) > 1e-6) {
        return Response.json({ error: `The amount approved for ${what} should be in rupees, more than ₹0.` }, { status: 400 })
      }
      if (n > Number(item.amount)) return Response.json({ error: `${what}: you can't approve more than was claimed.` }, { status: 400 })
      if (n < Number(item.amount)) approvedAmount = n
    }
    if ((!l.approve || approvedAmount !== null) && !reason) {
      return Response.json({ error: `Give a reason for ${l.approve ? 'approving less for' : 'rejecting'} ${what}: the employee sees it.` }, { status: 400 })
    }

    // The employee appealed an alcohol line: the approver answers it.
    const record = item.alcohol as AlcoholRecord | null
    const appealed = !!record?.applies && record.lines.some(x => x.answer === 'not_alcohol')
    const appeal = l.appeal === 'accepted' || l.appeal === 'declined' ? l.appeal : null
    if (appealed && !appeal) return Response.json({ error: `${what}: accept or turn down the employee's appeal about alcohol.` }, { status: 400 })
    if (appealed && appeal === 'declined' && l.approve && approvedAmount === null) {
      return Response.json({ error: `${what}: turning the appeal down leaves the alcohol out. Approve less, or reject the line.` }, { status: 400 })
    }
    lines.push({ itemId: item.id, approve: l.approve, reason: l.approve && approvedAmount === null ? null : reason, approvedAmount, appeal: appealed ? appeal : null })
  }
  const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 1000) : null
  const allRejected = lines.every(l => !l.approve)

  const outcome = await transaction(async tx => {
    const step = await expenses.myPendingStep(tx, id, me.id)
    const unrouted = me.role === 'finance' && !(await expenses.hasLiveSteps(tx, id))
    if (!step && !unrouted) return { status: 403 as const }
    if (!(await expenses.setLineDecisions(tx, me.client_id, id, lines))) return { status: 409 as const }

    let settled = true
    if (step) {
      await approvals.decide(tx, step.id, allRejected ? 'rejected' : 'approved', note)
      if (!allRejected && step.chain_template_id) {
        const next = await advanceApprovalChain(tx, {
          subject: { claim: id }, clientId: me.client_id, employeeId: claim.employee_id, chainTemplateId: step.chain_template_id,
          completedTier: step.tier, verdict: (step.verdict as Verdict) ?? 'green', reason: step.reason ?? `Expense claim ${claim.claim_no}`,
        })
        settled = !next.requiresApproval
      }
    }
    const final = settled ? await expenses.settle(tx, me.client_id, id) : null
    await audit.append(tx, {
      action: 'expense_claim.decided', entityType: 'expense_claim', entityId: id, userId: user.id, clientId: me.client_id,
      metadata: {
        claim_no: claim.claim_no, approved: lines.filter(l => l.approve).length, rejected: lines.filter(l => !l.approve).length,
        approved_less: lines.filter(l => l.approvedAmount !== null && l.approvedAmount !== undefined).length,
        appeals_accepted: lines.filter(l => l.appeal === 'accepted').length, appeals_declined: lines.filter(l => l.appeal === 'declined').length,
        settled,
      },
    })
    return { status: 200 as const, claimStatus: final?.status ?? 'submitted', totalApproved: final?.total_approved ?? null }
  })

  if (outcome.status === 403) return Response.json({ error: 'This claim is not waiting on you.' }, { status: 403 })
  if (outcome.status === 409) return Response.json({ error: 'This claim has already been decided.' }, { status: 409 })
  return Response.json({ ok: true, status: outcome.claimStatus, totalApproved: outcome.totalApproved === null ? null : Number(outcome.totalApproved) })
})
