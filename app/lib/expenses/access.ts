import type { Queryable } from '@/app/lib/db'
import * as expenses from '@/app/lib/repositories/expenses'

// ── Who may use expenses ─────────────────────────────────────────────────────
// Any active employee of a company that has expenses turned on (Corporate
// settings › Controls) may add expenses and submit claims: their own only.
// Reviewing claims is for the expense chain's approvers (expense review
// routes check isExpenseApprover); paying them back, for the client's finance
// and admins. TMC staff configure, they never claim.
// ─────────────────────────────────────────────────────────────────────────────

export type ExpenseCaller =
  | { ok: true; me: expenses.ExpenseCallerRow }
  | { ok: false; status: number; error: string }

export async function expenseCaller(db: Queryable, userId: string): Promise<ExpenseCaller> {
  const me = await expenses.callerRow(db, userId)
  if (!me) return { ok: false, status: 403, error: 'Expenses are for employees of a company.' }
  if (!me.expenses_enabled) {
    return { ok: false, status: 403, error: "Expenses aren't turned on for your company. Ask your travel desk to switch them on." }
  }
  return { ok: true, me }
}

// Finance and admins pay claims back and see every claim at the company.
export function canReimburse(me: expenses.ExpenseCallerRow): boolean {
  return me.role === 'finance' || me.role === 'admin'
}
