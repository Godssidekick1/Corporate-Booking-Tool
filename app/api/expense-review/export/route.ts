import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as expenses from '@/app/lib/repositories/expenses'
import { expenseCaller, canReimburse } from '@/app/lib/expenses/access'
import { EXPENSE_CATEGORIES } from '@/app/lib/expenses/categories'
import { csvResponse } from '@/app/lib/reports/csv'
import { todayIst } from '@/app/lib/expenses/today'

// ── GET /api/expense-review/export?type=payroll|accounting ───────────────────
// The claims waiting to be paid back, as CSV (finance and admins):
//   payroll     one row per claim: who to pay and how much, for a bank upload
//               or the payroll run
//   accounting  one row per approved line, with its GL code and GST figures,
//               for the books and input tax credit
// The reports CSV helper guards against spreadsheet formulas in typed text.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  if (!canReimburse(caller.me)) return Response.json({ error: 'Only finance and admins download claims for payment.' }, { status: 403 })
  const type = req.nextUrl.searchParams.get('type')
  const today = todayIst()

  if (type === 'payroll') {
    const claims = await expenses.toReimburse(db, caller.me.client_id)
    return csvResponse({
      key: 'payroll', title: 'Expense claims to pay',
      columns: [
        { key: 'claim', label: 'Claim no.', kind: 'text' }, { key: 'employee', label: 'Employee', kind: 'text' },
        { key: 'email', label: 'Email', kind: 'text' }, { key: 'title', label: 'Claim', kind: 'text' },
        { key: 'amount', label: 'Amount to pay (INR)', kind: 'money' }, { key: 'approved', label: 'Approved on', kind: 'date' },
      ],
      rows: claims.map(c => ({
        claim: c.claim_no, employee: c.employee_name, email: c.employee_email, title: c.title,
        amount: Number(c.total_approved ?? 0), approved: c.decided_at ? c.decided_at.slice(0, 10) : null,
      })),
    }, `expense-claims-to-pay-${today}`)
  }

  if (type === 'accounting') {
    const lines = await expenses.approvedLinesToReimburse(db, caller.me.client_id)
    const name = new Map(EXPENSE_CATEGORIES.map(c => [c.code, c.name]))
    return csvResponse({
      key: 'accounting', title: 'Approved expense lines',
      columns: [
        { key: 'claim', label: 'Claim no.', kind: 'text' }, { key: 'employee', label: 'Employee', kind: 'text' },
        { key: 'date', label: 'Bill date', kind: 'date' }, { key: 'category', label: 'Category', kind: 'text' },
        { key: 'gl', label: 'GL code', kind: 'text' }, { key: 'merchant', label: 'Merchant', kind: 'text' },
        { key: 'gstin', label: 'Vendor GSTIN', kind: 'text' }, { key: 'invoice', label: 'Invoice no.', kind: 'text' },
        { key: 'taxable', label: 'Taxable value', kind: 'money' }, { key: 'cgst', label: 'CGST', kind: 'money' },
        { key: 'sgst', label: 'SGST', kind: 'money' }, { key: 'igst', label: 'IGST', kind: 'money' }, { key: 'cess', label: 'Cess', kind: 'money' },
        { key: 'amount', label: 'Amount (INR)', kind: 'money' }, { key: 'costCentre', label: 'Cost centre', kind: 'text' },
        { key: 'billable', label: 'Billable', kind: 'text' },
      ],
      rows: lines.map(l => ({
        claim: l.claim_no, employee: l.employee_name, date: l.expense_date, category: name.get(l.category_code) ?? l.category_code,
        gl: l.gl_code, merchant: l.merchant, gstin: l.vendor_gstin, invoice: l.invoice_no,
        taxable: l.taxable_value === null ? null : Number(l.taxable_value), cgst: l.cgst === null ? null : Number(l.cgst),
        sgst: l.sgst === null ? null : Number(l.sgst), igst: l.igst === null ? null : Number(l.igst), cess: l.cess === null ? null : Number(l.cess),
        amount: Number(l.amount), costCentre: l.cost_centre, billable: l.billable ? 'Yes' : 'No',
      })),
    }, `expense-lines-${today}`)
  }

  return Response.json({ error: 'Ask for type=payroll or type=accounting.' }, { status: 400 })
})
