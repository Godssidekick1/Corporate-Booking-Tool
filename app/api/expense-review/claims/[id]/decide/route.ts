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

// ── POST /api/expense-review/claims/[id]/decide ──────────────────────────────
//   { lines: [{ itemId, approve, reason? }], note? }
// The approver's decision on their step, line by line: every line of the claim
// decided, and a reason for each rejected line (the employee reads it).
// Rejecting every line rejects the claim. Otherwise the step is approved and
// the chain moves on (app/lib/approval-engine); after its last step the claim
// is approved or partly approved and goes to reimbursement. A later step may
// change an earlier step's line decisions.
//
// Finance may also decide a claim whose company turned approval on but gave it
// no chain (it would otherwise wait for nobody).
// ─────────────────────────────────────────────────────────────────────────────

type LineIn = { itemId?: unknown; approve?: unknown; reason?: unknown }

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
    if (!l || typeof l.approve !== 'boolean') return Response.json({ error: 'Decide every line: approve it or reject it.' }, { status: 400 })
    const reason = typeof l.reason === 'string' ? l.reason.trim() : ''
    if (!l.approve && !reason) return Response.json({ error: `Give a reason for rejecting ${item.merchant ?? 'a line'}: the employee sees it.` }, { status: 400 })
    if (reason.length > 500) return Response.json({ error: 'A reason can be at most 500 characters.' }, { status: 400 })
    lines.push({ itemId: item.id, approve: l.approve, reason: l.approve ? null : reason })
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
      metadata: { claim_no: claim.claim_no, approved: lines.filter(l => l.approve).length, rejected: lines.filter(l => !l.approve).length, settled },
    })
    return { status: 200 as const, claimStatus: final?.status ?? 'submitted', totalApproved: final?.total_approved ?? null }
  })

  if (outcome.status === 403) return Response.json({ error: 'This claim is not waiting on you.' }, { status: 403 })
  if (outcome.status === 409) return Response.json({ error: 'This claim has already been decided.' }, { status: 409 })
  return Response.json({ ok: true, status: outcome.claimStatus, totalApproved: outcome.totalApproved === null ? null : Number(outcome.totalApproved) })
})
