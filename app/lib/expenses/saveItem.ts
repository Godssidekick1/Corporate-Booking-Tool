import type { Queryable } from '@/app/lib/db'
import * as expenses from '@/app/lib/repositories/expenses'
import * as clients from '@/app/lib/repositories/clients'
import { todayIst } from './today'
import { assessItem } from './assess'
import { isDefaultCategory } from './categories'
import type { ParsedItem } from './itemInput'
import type { AlcoholRecord } from './alcohol'

// ── Saving an expense ────────────────────────────────────────────────────────
// Shared by add and edit: the references are checked against the database
// (a category the company uses, the employee's own trip, the company's cost
// centre, a receipt the employee uploaded and nobody else's expense holds),
// then the expense is assessed (policy, figures, duplicates, authenticity) and
// stored with the result. Returns the plain-words reason when something is off.
// ─────────────────────────────────────────────────────────────────────────────

export type SaveResult = { ok: true; item: expenses.ExpenseItem } | { ok: false; status: number; error: string }

export async function saveItem(
  db: Queryable,
  me: expenses.ExpenseCallerRow,
  p: ParsedItem,
  existing: expenses.ExpenseItem | null,
): Promise<SaveResult> {
  const fail = (status: number, error: string): SaveResult => ({ ok: false, status, error })

  // Category: a default one the company hasn't switched off, or its own.
  const own = await expenses.clientCategories(db, me.client_id)
  const row = own.find(c => c.code === p.categoryCode)
  const usable = row ? row.active : isDefaultCategory(p.categoryCode)
  if (!usable) return fail(422, 'That category is not used at your company. Pick another.')

  if (p.tripId && !(await expenses.ownTrip(db, me.client_id, me.id, p.tripId))) return fail(422, 'That trip is not one of yours.')
  if (p.costCentreId && !(await clients.costCentreBelongs(db, p.costCentreId, me.client_id))) return fail(422, 'That cost centre is not at your company.')

  let receipt: expenses.ReceiptMeta | null = null
  if (p.receiptId) {
    const keepsSame = existing?.receipt_id === p.receiptId
    if (!keepsSame && !(await expenses.ownFreeReceipt(db, me.client_id, me.id, p.receiptId))) {
      return fail(422, 'That receipt is not available. Upload it again.')
    }
    receipt = await expenses.receipt(db, me.client_id, p.receiptId)
    if (!receipt) return fail(422, 'That receipt is not available. Upload it again.')
  }

  // Edited without reading the receipt again: the bill as read last time,
  // and the employee's answers about alcohol on it, still stand.
  const sameReceipt = !!existing && !!receipt && existing.receipt_id === receipt.id
  if (sameReceipt && !p.read && existing.read) {
    const read = existing.read as { lines?: { text: string; confidence?: number }[]; source?: string }
    p = { ...p, read: existing.read, billLines: Array.isArray(read.lines) ? read.lines : null, billSource: read.source === 'pdf' ? 'pdf' : 'ocr' }
  }
  if (sameReceipt && p.alcoholAnswers.length === 0 && existing.alcohol) {
    const before = existing.alcohol as unknown as AlcoholRecord
    p = { ...p, alcoholAnswers: before.lines.filter(l => l.answer).map(l => ({ line: l.line, alcohol: l.answer === 'alcohol', note: l.note })) }
  }

  const assessment = await assessItem(db, {
    itemId: existing?.id ?? null, tripId: p.tripId, clientId: me.client_id, employeeId: me.id, category: p.categoryCode, merchant: p.merchant,
    date: p.expenseDate, amount: p.amount, hasReceipt: !!receipt, noReceiptReason: p.noReceiptReason, gstin: p.vendorGstin,
    invoiceNo: p.invoiceNo, taxable: p.taxableValue, cgst: p.cgst, sgst: p.sgst, igst: p.igst, cess: p.cess,
    receipt: receipt ? { id: receipt.id, sha256: receipt.sha256, phash: receipt.phash, evidence: receipt.evidence, quality: receipt.quality } : null,
    billTime: p.billTime, stateOnBill: p.stateOnBill,
    billLines: receipt ? p.billLines : null, billSource: p.billSource, alcoholAnswers: p.alcoholAnswers, foreignBill: !!p.originalCurrency,
  }, todayIst())

  const input: expenses.ItemInput = {
    receiptId: p.receiptId, categoryCode: p.categoryCode, merchant: p.merchant, expenseDate: p.expenseDate, amount: p.amount,
    originalCurrency: p.originalCurrency, originalAmount: p.originalAmount, description: p.description, paymentMode: p.paymentMode,
    tripId: p.tripId, costCentreId: p.costCentreId, billable: p.billable, vendorGstin: p.vendorGstin, invoiceNo: p.invoiceNo,
    invoiceNoNorm: p.invoiceNoNorm, taxableValue: p.taxableValue, cgst: p.cgst, sgst: p.sgst, igst: p.igst, cess: p.cess,
    noReceiptReason: p.noReceiptReason, read: p.read,
    policyFlags: { verdict: assessment.verdict, flags: assessment.policyFlags, checks: assessment.checks },
    risk: { level: assessment.riskLevel, signals: assessment.risk },
    alcohol: assessment.alcohol,
  }

  if (existing) {
    const updated = await expenses.updateDraft(db, me.client_id, me.id, existing.id, input)
    if (!updated) return fail(409, 'This expense is already in a claim and can no longer be changed.')
    return { ok: true, item: updated }
  }
  return { ok: true, item: await expenses.createItem(db, me.client_id, me.id, input) }
}
