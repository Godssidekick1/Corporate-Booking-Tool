import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import { expenseCaller, canReimburse } from '@/app/lib/expenses/access'
import { reviewerItem } from '@/app/lib/expenses/views'
import { tripSummary } from '@/app/lib/expenses/tripSummary'

// ── GET /api/expense-review/claims/[id] ──────────────────────────────────────
// A claim for its reviewer: who claimed it, every line with what was read
// from its receipt beside what was submitted, every check and signal with its
// reason, the chain's steps, and the trip the claim is for, with its flights
// and whole cost (app/lib/expenses/tripSummary.ts). Open to the claim's approvers (a step of
// theirs, waiting or decided) and to the company's finance and admins.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const me = caller.me
  const { id } = await params
  const claim = isUuid(id) ? await expenses.reviewClaim(db, me.client_id, id) : null
  if (!claim) return Response.json({ error: 'Claim not found' }, { status: 404 })

  const steps = await expenses.claimSteps(db, id)
  const mine = steps.some(s => s.approver_id === me.id)
  if (!mine && !canReimburse(me)) return Response.json({ error: 'Claim not found' }, { status: 404 })

  const [lines, pending, live, trip] = await Promise.all([
    expenses.itemsOfClaim(db, me.client_id, id),
    expenses.myPendingStep(db, id, me.id),
    expenses.hasLiveSteps(db, id),
    tripSummary(db, me.client_id, claim.trip_id, claim.employee_id),
  ])
  const canDecide = claim.status === 'submitted' && (!!pending || (me.role === 'finance' && !live))

  return Response.json({
    claim: {
      id: claim.id, claimNo: claim.claim_no, title: claim.title, purpose: claim.purpose, status: claim.status,
      employeeName: claim.employee_name, employeeEmail: claim.employee_email, department: claim.department, band: claim.band_code,
      totalClaimed: Number(claim.total_claimed), totalApproved: claim.total_approved === null ? null : Number(claim.total_approved),
      verdict: claim.policy_verdict, submittedAt: claim.submitted_at, decidedAt: claim.decided_at, declaredAt: claim.declared_at,
      reimbursedAt: claim.reimbursed_at, reimbursementRef: claim.reimbursement_ref, reimbursementMode: claim.reimbursement_mode,
    },
    canDecide,
    steps: steps.map(s => ({ tier: s.tier, status: s.status, approverName: s.approver_name, note: s.decision_note, at: s.actioned_at, isMe: s.approver_id === me.id })),
    lines: lines.map(reviewerItem),
    trip,
  })
})
