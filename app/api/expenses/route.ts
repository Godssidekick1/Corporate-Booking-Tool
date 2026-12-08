import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as expenses from '@/app/lib/repositories/expenses'
import * as clients from '@/app/lib/repositories/clients'
import { expenseCaller, canReimburse } from '@/app/lib/expenses/access'
import { EXPENSE_CATEGORIES } from '@/app/lib/expenses/categories'
import { parseItem } from '@/app/lib/expenses/itemInput'
import { saveItem } from '@/app/lib/expenses/saveItem'
import { todayIst } from '@/app/lib/expenses/today'
import { employeeItem } from '@/app/lib/expenses/views'
import { expenseLimits } from '@/app/lib/expenses/assess'
import { alcoholRule } from '@/app/lib/expenses/alcohol'

// ── GET /api/expenses ────────────────────────────────────────────────────────
// Everything the employee's Expenses page needs in one go: their unsubmitted
// expenses, their claims, the categories, trips and cost centres they can
// pick, the company's receipt and age rules, and whether Expense review is
// theirs (an approver in the expense chain) or reimbursement (finance, admin).
//
// ── POST /api/expenses ───────────────────────────────────────────────────────
// Adds an expense (a draft until it is put in a claim). Checked and assessed
// on the server: app/lib/expenses/saveItem.ts.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async () => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const me = caller.me

  const [drafts, claims, own, trips, costCentres, isApprover, limits] = await Promise.all([
    expenses.drafts(db, me.client_id, me.id),
    expenses.claimsOfEmployee(db, me.client_id, me.id),
    expenses.clientCategories(db, me.client_id),
    expenses.tripsForPicker(db, me.client_id, me.id),
    clients.costCentres(db, me.client_id),
    expenses.isExpenseApprover(db, me.client_id, me.id),
    expenseLimits(db, me.id),
  ])

  const off = new Set(own.filter(c => !c.active).map(c => c.code))
  const categories = [
    ...EXPENSE_CATEGORIES.filter(c => !off.has(c.code)).map(c => ({ code: c.code, name: c.name, icon: c.icon, hint: c.hint })),
    ...own.filter(c => c.active && c.code.startsWith('own_')).map(c => ({ code: c.code, name: c.name ?? c.code, icon: 'dots' as const, hint: '' })),
  ]

  return Response.json({
    me: { name: me.full_name, canReview: isApprover, canReimburse: canReimburse(me) },
    rules: {
      receiptRequiredAbove: Number(me.expense_receipt_required_above), maxAgeDays: me.expense_max_age_days, today: todayIst(),
      // Alcohol on a bill, from the employee's band policy (expense_alcohol).
      alcohol: alcoholRule(limits.expense_alcohol),
    },
    categories,
    trips: trips.map(t => ({ id: t.id, name: t.name, status: t.status })),
    costCentres,
    drafts: drafts.map(employeeItem),
    claims: claims.map(c => ({
      id: c.id, claimNo: c.claim_no, title: c.title, status: c.status, totalClaimed: Number(c.total_claimed),
      totalApproved: c.total_approved === null ? null : Number(c.total_approved), verdict: c.policy_verdict,
      submittedAt: c.submitted_at, decidedAt: c.decided_at, reimbursedAt: c.reimbursed_at, reimbursementRef: c.reimbursement_ref,
      lines: c.lines, rejectedLines: c.rejected_lines,
    })),
  })
})

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })

  const parsed = parseItem(await req.json().catch(() => null), todayIst())
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

  const saved = await saveItem(db, caller.me, parsed.item, null)
  if (!saved.ok) return Response.json({ error: saved.error }, { status: saved.status })
  return Response.json({ item: employeeItem(saved.item) }, { status: 201 })
})
