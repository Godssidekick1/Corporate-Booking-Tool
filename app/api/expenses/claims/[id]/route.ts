import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import { employeeItem } from '@/app/lib/expenses/views'
import { tripSummary } from '@/app/lib/expenses/tripSummary'

// ── GET /api/expenses/claims/[id] ────────────────────────────────────────────
// One of the employee's own claims with its lines: what was approved, what
// was rejected and why, and whether it has been paid back; and the trip it is
// for, with its flights and whole cost (app/lib/expenses/tripSummary.ts). Someone else's
// claim is "not found" here; reviewers use the Expense review routes.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser()
  const me = await expenses.callerRowAnyState(db, user.id)
  const { id } = await params
  const claim = me && isUuid(id) ? await expenses.claim(db, me.client_id, id) : null
  if (!me || !claim || claim.employee_id !== me.id) return Response.json({ error: 'Claim not found' }, { status: 404 })

  const [items, trip] = await Promise.all([
    expenses.itemsOfClaim(db, me.client_id, id),
    tripSummary(db, me.client_id, claim.trip_id, claim.employee_id),
  ])
  return Response.json({
    claim: {
      id: claim.id, claimNo: claim.claim_no, title: claim.title, purpose: claim.purpose, tripId: claim.trip_id, status: claim.status,
      totalClaimed: Number(claim.total_claimed), totalApproved: claim.total_approved === null ? null : Number(claim.total_approved),
      verdict: claim.policy_verdict, submittedAt: claim.submitted_at, decidedAt: claim.decided_at,
      reimbursedAt: claim.reimbursed_at, reimbursementRef: claim.reimbursement_ref, reimbursementMode: claim.reimbursement_mode,
    },
    lines: items.map(employeeItem),
    trip,
  })
})
