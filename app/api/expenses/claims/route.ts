import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db, transaction } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import { record } from '@/app/lib/audit/record'
import { startApprovalForClaim } from '@/app/lib/approval-engine/resolveApprovalTier'
import { expenseCaller } from '@/app/lib/expenses/access'
import { worstVerdict, type Verdict } from '@/app/lib/expenses/expensePolicy'

// ── POST /api/expenses/claims ────────────────────────────────────────────────
// Submits some of the employee's unsubmitted expenses as one claim:
//   { itemIds: string[], title, purpose?, tripId?, declared: true }
// The employee must declare the receipts genuine and not claimed elsewhere.
// The claim takes the trip its expenses belong to; expenses of different trips
// can't share a claim. A tripId, when sent, must be that trip ("Claim this
// trip" sends it, so a trip's claim can't quietly hold something else).
//
// One transaction: the drafts are locked (an expense can't go into two
// claims), the claim takes the next number for the company's financial year,
// and the "Expense claims" chain starts (app/lib/approval-engine). When the
// company doesn't require approval, or only for flagged claims and this one is
// clean, the claim is approved at once and goes straight to reimbursement.
// A failure anywhere undoes it all, number included.
// ─────────────────────────────────────────────────────────────────────────────

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const me = caller.me

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const itemIds = Array.isArray(body?.itemIds) ? [...new Set(body.itemIds.filter((x): x is string => typeof x === 'string' && isUuid(x)))] : []
  if (itemIds.length === 0) return Response.json({ error: 'Pick at least one expense for the claim.' }, { status: 400 })
  if (itemIds.length > 100) return Response.json({ error: 'A claim can hold at most 100 expenses.' }, { status: 400 })
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  if (!title || title.length > 120) return Response.json({ error: 'Give the claim a short title (at most 120 characters).' }, { status: 400 })
  const purpose = typeof body?.purpose === 'string' && body.purpose.trim() ? body.purpose.trim() : null
  if (purpose && purpose.length > 500) return Response.json({ error: 'The purpose can be at most 500 characters.' }, { status: 400 })
  const tripId = typeof body?.tripId === 'string' && isUuid(body.tripId) ? body.tripId : null
  if (body?.declared !== true) {
    return Response.json({ error: 'Confirm that these receipts are genuine and not claimed anywhere else.' }, { status: 400 })
  }
  if (tripId && !(await expenses.ownTrip(db, me.client_id, me.id, tripId))) {
    return Response.json({ error: 'That trip is not one of yours.' }, { status: 422 })
  }

  const result = await transaction(async (tx): Promise<{ claim: expenses.ExpenseClaim; approvalRequired: boolean } | expenses.SubmitRefusal | 'wrong_trip' | null> => {
    // Read the lines' stored assessment for the claim's verdict and flag.
    const items = (await expenses.drafts(tx, me.client_id, me.id)).filter(i => itemIds.includes(i.id))
    if (items.length !== itemIds.length) return null
    const verdict = worstVerdict(items.map(i => ((i.policy_flags as { verdict?: Verdict } | null)?.verdict ?? 'green')))
    const flagged = verdict !== 'green' || items.some(i => ((i.risk as { level?: string } | null)?.level ?? 'ok') !== 'ok')

    if (tripId && items.some(i => i.trip_id !== tripId)) return 'wrong_trip'
    const claim = await expenses.submitClaim(tx, { clientId: me.client_id, employeeId: me.id, itemIds, title, purpose, verdict })
    if (!claim || typeof claim === 'string') return claim

    const outcome = await startApprovalForClaim(tx, {
      claimId: claim.id, clientId: me.client_id, employeeId: me.id, verdict, flagged, mode: me.expense_approval_mode,
      reason: `Expense claim ${claim.claim_no}: ${items.length} expense${items.length === 1 ? '' : 's'}`,
    })

    let final = claim
    if (!outcome.requiresApproval) {
      // No approval needed: every line approved now, the claim to reimbursement.
      final = (await expenses.decide(tx, me.client_id, claim.id, items.map(i => ({ itemId: i.id, approve: true, reason: null })))) ?? claim
    }
    await record(tx, 'expense_claim.submitted', {
      entityType: 'expense_claim', entityId: claim.id, clientId: me.client_id,
      metadata: { claim_no: claim.claim_no, lines: items.length, verdict, flagged, approval_required: outcome.requiresApproval },
    })
    return { claim: final, approvalRequired: outcome.requiresApproval }
  })

  if (result === 'mixed_trips') {
    return Response.json({ error: 'These expenses belong to different trips. Claim each trip’s expenses together, and expenses without a trip on their own.' }, { status: 422 })
  }
  if (result === 'wrong_trip') {
    return Response.json({ error: 'Some of these expenses are not on this trip. Claim them separately.' }, { status: 422 })
  }
  if (!result) {
    return Response.json({ error: 'Some of these expenses were changed or already claimed. Refresh and try again.' }, { status: 409 })
  }
  return Response.json({
    claim: { id: result.claim.id, claimNo: result.claim.claim_no, status: result.claim.status, totalClaimed: Number(result.claim.total_claimed) },
    approvalRequired: result.approvalRequired,
  }, { status: 201 })
})
