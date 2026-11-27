import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as expenses from '@/app/lib/repositories/expenses'
import { canReimburse } from '@/app/lib/expenses/access'

// ── GET /api/expenses/nav ────────────────────────────────────────────────────
// What the corporate rail shows for expenses: "Expenses" for everyone at a
// company that has them on, "Expense review" for the expense chain's
// approvers and finance (user, 2026-11-26: only finance reviews; everyone
// else only submits). Always 200 for a signed-in person, so the rail never
// errors; TMC staff get nothing.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async () => {
  const user = await requireUser()
  const me = await expenses.callerRow(db, user.id)
  if (!me || !me.expenses_enabled) return Response.json({ enabled: false, canReview: false, canReimburse: false })
  const approver = await expenses.isExpenseApprover(db, me.client_id, me.id)
  return Response.json({
    enabled: true,
    canReview: approver || me.role === 'finance',
    canReimburse: canReimburse(me),
  })
})
