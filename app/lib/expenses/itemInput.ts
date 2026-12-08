import { readGstin } from '@/app/lib/data/gstin'
import { normaliseInvoiceNo } from './receiptChecks'
import type { AlcoholAnswer } from './alcohol'
import type { ReceiptLine } from './receiptParser'

// ── An expense as the employee sends it ──────────────────────────────────────
// Pure validation of the add/edit body. Every refusal names the field and what
// to do, in plain words. Amounts arrive in rupees (two decimals at most).
// What is NOT decided here: whether the category is one the company uses, the
// trip and cost centre belong to the employee's company, or the receipt is
// theirs — the route checks those against the database.
// ─────────────────────────────────────────────────────────────────────────────

export const PAYMENT_MODES = ['personal_card', 'upi', 'cash', 'company_card', 'other'] as const

export interface ParsedItem {
  receiptId: string | null
  categoryCode: string
  merchant: string | null
  expenseDate: string
  amount: number
  originalCurrency: string | null
  originalAmount: number | null
  description: string | null
  paymentMode: (typeof PAYMENT_MODES)[number]
  tripId: string | null
  costCentreId: string | null
  billable: boolean
  vendorGstin: string | null
  invoiceNo: string | null
  invoiceNoNorm: string | null
  taxableValue: number | null
  cgst: number | null
  sgst: number | null
  igst: number | null
  cess: number | null
  noReceiptReason: string | null
  read: unknown
  billTime: string | null
  stateOnBill: string | null
  // The bill's lines as read, for the alcohol check (app/lib/expenses/alcohol),
  // and the employee's answer for each alcohol line found.
  billLines: ReceiptLine[] | null
  billSource: 'pdf' | 'ocr'
  alcoholAnswers: AlcoholAnswer[]
}

const MAX_LINES = 150
const MAX_LINE = 120

// The reader's lines, as kept in the snapshot: each line's text and how sure
// OCR was of it (so the server rates a line exactly as the browser did),
// size-capped.
function billLines(read: unknown): ReceiptLine[] | null {
  const lines = (read as { lines?: unknown } | null)?.lines
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_LINES) return null
  const out: ReceiptLine[] = []
  for (const l of lines as { text?: unknown; confidence?: unknown }[]) {
    if (!l || typeof l.text !== 'string' || l.text.length > MAX_LINE) return null
    const c = typeof l.confidence === 'number' && l.confidence >= 0 && l.confidence <= 100 ? l.confidence : undefined
    out.push(c === undefined ? { text: l.text } : { text: l.text, confidence: c })
  }
  return out
}

function alcoholAnswers(v: unknown): AlcoholAnswer[] | null {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 60) return null
  const out: AlcoholAnswer[] = []
  for (const a of v as Record<string, unknown>[]) {
    if (!a || !Number.isInteger(a.line) || (a.line as number) < 0 || (a.line as number) >= MAX_LINES || typeof a.alcohol !== 'boolean') return null
    const note = typeof a.note === 'string' ? a.note.trim().replace(/\s+/g, ' ') : ''
    if (note.length > 300) return null
    if (!a.alcohol && !note) return null
    out.push({ line: a.line as number, alcohol: a.alcohol, note: a.alcohol ? null : note })
  }
  return out
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const text = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') return undefined
  const t = v.trim().replace(/\s+/g, ' ')
  return t ? (t.length <= max ? t : undefined) : null
}

const money = (v: unknown, required = false): number | null | undefined => {
  if (v === undefined || v === null || v === '') return required ? undefined : null
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 10_00_000) return undefined
  if (Math.round(n * 100) !== n * 100 && Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return undefined
  return Math.round(n * 100) / 100
}

const id = (v: unknown): string | null | undefined => (v === undefined || v === null || v === '' ? null : typeof v === 'string' && UUID.test(v) ? v : undefined)

export function parseItem(body: unknown, today: string): { ok: true; item: ParsedItem } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send the expense as JSON.' }
  const b = body as Record<string, unknown>
  const fail = (error: string) => ({ ok: false as const, error })

  const categoryCode = typeof b.categoryCode === 'string' && /^[a-z][a-z0-9_]{1,40}$/.test(b.categoryCode) ? b.categoryCode : null
  if (!categoryCode) return fail('Pick a category.')

  const expenseDate = typeof b.expenseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.expenseDate) && !Number.isNaN(Date.parse(b.expenseDate)) ? b.expenseDate : null
  if (!expenseDate) return fail('Enter the date on the bill.')
  if (expenseDate > today) return fail("The date can't be in the future.")

  const amount = money(b.amount, true)
  if (amount === undefined || amount === null || amount <= 0) return fail('Enter the amount you paid, in rupees (more than ₹0, at most two decimals).')

  const merchant = text(b.merchant, 120)
  if (merchant === undefined) return fail('The merchant can be at most 120 characters.')
  const description = text(b.description, 500)
  if (description === undefined) return fail('"What was it for?" can be at most 500 characters.')

  const paymentMode = (PAYMENT_MODES as readonly string[]).includes(b.paymentMode as string) ? (b.paymentMode as ParsedItem['paymentMode']) : b.paymentMode === undefined ? 'personal_card' : null
  if (!paymentMode) return fail('Pick how you paid.')

  const originalCurrency = text(b.originalCurrency, 3)
  if (originalCurrency === undefined || (originalCurrency && !/^[A-Z]{3}$/.test(originalCurrency))) return fail('The bill’s currency should be a 3-letter code, like USD.')
  const originalAmount = money(b.originalAmount)
  if (originalAmount === undefined) return fail('The amount on the foreign bill should be a number.')
  if ((originalCurrency === null) !== (originalAmount === null) || originalCurrency === 'INR') {
    return fail('For a bill in another currency, give both its currency and its amount; for a rupee bill, give neither.')
  }

  const receiptId = id(b.receiptId)
  const tripId = id(b.tripId)
  const costCentreId = id(b.costCentreId)
  if (receiptId === undefined || tripId === undefined || costCentreId === undefined) return fail('A receipt, trip or cost centre reference is not valid.')

  const noReceiptReason = text(b.noReceiptReason, 300)
  if (noReceiptReason === undefined) return fail('The reason for no receipt can be at most 300 characters.')

  // GST: optional, but what is given must be right.
  const gstinRaw = text(b.vendorGstin, 15)
  if (gstinRaw === undefined) return fail('A GSTIN has 15 characters.')
  const vendorGstin = gstinRaw ? gstinRaw.toUpperCase().replace(/\s/g, '') : null
  if (vendorGstin) {
    const r = readGstin(vendorGstin)
    if (!r.wellFormed) return fail('The GSTIN should be 15 characters, like 29ABCDE1234F1Z5.')
    if (!r.checksumValid) return fail("The GSTIN's last character doesn't match the rest: check it against the bill.")
  }
  const invoiceNo = text(b.invoiceNo, 40)
  if (invoiceNo === undefined) return fail('The invoice number can be at most 40 characters.')

  const taxes = { taxableValue: money(b.taxableValue), cgst: money(b.cgst), sgst: money(b.sgst), igst: money(b.igst), cess: money(b.cess) }
  if (Object.values(taxes).some(v => v === undefined)) return fail('Taxable value and taxes should be amounts in rupees.')
  const t = taxes as Record<keyof typeof taxes, number | null>
  if ((t.cgst !== null || t.sgst !== null) && t.igst !== null) return fail('A bill charges either CGST and SGST, or IGST, not both.')

  const billTime = typeof b.billTime === 'string' && /^\d{2}:\d{2}$/.test(b.billTime) ? b.billTime : null
  const stateOnBill = text(b.stateOnBill, 40) ?? null
  // The reader's snapshot: kept for audit, size-capped, never trusted.
  const read = b.read && typeof b.read === 'object' && JSON.stringify(b.read).length <= 40_000 ? b.read : null
  const answers = alcoholAnswers(b.alcoholAnswers)
  if (answers === null) return fail('Answer each line that looks like alcohol. When one isn’t, say what it was (at most 300 characters).')
  const source = (read as { source?: unknown } | null)?.source === 'pdf' ? 'pdf' : 'ocr'

  return {
    ok: true,
    item: {
      receiptId, categoryCode, merchant, expenseDate, amount, originalCurrency, originalAmount, description, paymentMode,
      tripId, costCentreId, billable: b.billable === true, vendorGstin, invoiceNo, invoiceNoNorm: normaliseInvoiceNo(invoiceNo),
      ...t, noReceiptReason, read, billTime, stateOnBill: typeof stateOnBill === 'string' ? stateOnBill : null,
      billLines: billLines(read), billSource: source, alcoholAnswers: answers,
    },
  }
}
