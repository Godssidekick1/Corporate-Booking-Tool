import type { ExpenseItem } from '@/app/lib/repositories/expenses'
import type { RiskSignal } from './riskSignals'

// ── What each side sees of an expense ────────────────────────────────────────
// The employee sees the policy flags and any duplicate warning, so an honest
// mistake (the same receipt added twice) is fixed before it is submitted. The
// authenticity signals (an editor or AI generator in the file, behaviour
// patterns, figures that don't add up) are finance's: showing them to the
// claimant would only teach how to get past them.
// ─────────────────────────────────────────────────────────────────────────────

const EMPLOYEE_SIGNALS = new Set(['duplicate_file', 'duplicate_image', 'duplicate_invoice', 'same_bill', 'split_bill', 'incomplete_receipt'])

export function employeeItem(i: ExpenseItem) {
  const risk = (i.risk as { signals?: RiskSignal[] } | null)?.signals ?? []
  const policy = (i.policy_flags as { verdict?: string; flags?: unknown[] } | null) ?? null
  return {
    id: i.id, claimId: i.claim_id, receiptId: i.receipt_id, categoryCode: i.category_code, merchant: i.merchant,
    expenseDate: i.expense_date, amount: Number(i.amount), originalCurrency: i.original_currency,
    originalAmount: i.original_amount === null ? null : Number(i.original_amount), description: i.description,
    paymentMode: i.payment_mode, tripId: i.trip_id, costCentreId: i.cost_centre_id, billable: i.billable,
    vendorGstin: i.vendor_gstin, invoiceNo: i.invoice_no, taxableValue: num(i.taxable_value), cgst: num(i.cgst), sgst: num(i.sgst),
    igst: num(i.igst), cess: num(i.cess), noReceiptReason: i.no_receipt_reason,
    readFromReceipt: !!i.read,
    verdict: policy?.verdict ?? 'green',
    policyFlags: policy?.flags ?? [],
    warnings: risk.filter(s => EMPLOYEE_SIGNALS.has(s.code)).map(s => ({ code: s.code, message: s.message })),
    lineStatus: i.line_status, rejectReason: i.reject_reason,
  }
}

// Finance sees everything that was stored: what was read, every check and
// every signal with its reason.
export function reviewerItem(i: ExpenseItem) {
  return {
    ...employeeItem(i),
    read: i.read,
    checks: (i.policy_flags as { checks?: unknown[] } | null)?.checks ?? [],
    risk: i.risk,
  }
}

const num = (v: number | null) => (v === null ? null : Number(v))
