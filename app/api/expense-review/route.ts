import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as expenses from '@/app/lib/repositories/expenses'
import { expenseCaller, canReimburse } from '@/app/lib/expenses/access'
import { todayIst } from '@/app/lib/expenses/today'

// ── GET /api/expense-review?tab=approve|reimburse|history ────────────────────
// Finance's side (user, 2026-11-26: only finance reviews; everyone else only
// submits). Three lists:
//   approve    claims waiting on this person (their step in the Expense
//              claims chain; for finance also a claim with no chain at all)
//   reimburse  approved claims not yet paid back (finance and admins)
//   history    decided and paid claims
// Someone who is neither an expense approver nor finance gets 403.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const me = caller.me
  const approver = me.role === 'finance' || (await expenses.isExpenseApprover(db, me.client_id, me.id))
  if (!approver && !canReimburse(me)) return Response.json({ error: 'Expense review is for finance and the expense approvers.' }, { status: 403 })

  const tab = req.nextUrl.searchParams.get('tab') ?? 'approve'
  const [toApprove, toReimburse, done] = await Promise.all([
    expenses.toApprove(db, me.client_id, me),
    canReimburse(me) ? expenses.toReimburse(db, me.client_id) : Promise.resolve([]),
    tab === 'history' ? expenses.history(db, me.client_id, me) : Promise.resolve([]),
  ])
  const rows = tab === 'reimburse' ? toReimburse : tab === 'history' ? done : toApprove
  return Response.json({
    today: todayIst(),
    canReimburse: canReimburse(me),
    counts: { approve: toApprove.length, reimburse: toReimburse.length },
    claims: rows.map(c => ({
      id: c.id, claimNo: c.claim_no, title: c.title, status: c.status, employeeName: c.employee_name,
      employeeEmail: c.employee_email, department: 'department' in c ? c.department : null,
      totalClaimed: Number(c.total_claimed), totalApproved: c.total_approved === null ? null : Number(c.total_approved),
      verdict: c.policy_verdict, submittedAt: c.submitted_at, decidedAt: c.decided_at, reimbursedAt: c.reimbursed_at,
      reimbursementRef: c.reimbursement_ref, lines: 'lines' in c ? c.lines : null, flaggedLines: 'flagged_lines' in c ? c.flagged_lines : null,
    })),
  })
})
