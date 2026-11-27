import { readGstin } from '@/app/lib/data/gstin'
import { stateForGstCode } from '@/app/lib/data/locations'
import type { Paise } from './money'

// ── Receipt checks ───────────────────────────────────────────────────────────
// Deterministic checks on an expense's figures. They do not depend on OCR, so
// they are the independent evidence that what was read (or typed) is right.
//
// Used twice: by the reader in the browser, to decide whether a field it read
// may be filled in, and by the server on what the employee submits, because the
// server never trusts the browser. Same code, same answers.
//
// A check returns ok: null when it cannot run (the figures it needs are
// missing). Missing is not wrong; only a contradiction is.
// ─────────────────────────────────────────────────────────────────────────────

export interface ReceiptFigures {
  total: Paise | null
  taxable?: Paise | null
  cgst?: Paise | null
  sgst?: Paise | null
  igst?: Paise | null
  cess?: Paise | null
  roundOff?: Paise | null
}

export type CheckCode =
  | 'arithmetic'
  | 'amount_in_words'
  | 'gst_rate'
  | 'cgst_sgst_equal'
  | 'gst_split'
  | 'gstin_checksum'
  | 'gstin_state'
  | 'date_future'
  | 'date_too_old'
  | 'weekday'

export interface CheckResult {
  code: CheckCode
  ok: boolean | null
  message: string
}

// Rounding on a bill is per line and per tax, so the parts can be a rupee off
// the printed total without anything being wrong. More than that is a real
// disagreement.
export const TOLERANCE: Paise = 100

const close = (a: Paise, b: Paise, within: Paise = TOLERANCE) => Math.abs(a - b) <= within

const rupees = (p: Paise) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Taxable value + taxes (+ cess, + round-off) should make the total.
export function checkArithmetic(f: ReceiptFigures): CheckResult {
  const taxes = [f.cgst, f.sgst, f.igst, f.cess].filter((x): x is Paise => typeof x === 'number')
  if (f.total === null || f.taxable == null || taxes.length === 0) {
    return { code: 'arithmetic', ok: null, message: 'Not enough figures to add up.' }
  }
  const sum = f.taxable + taxes.reduce((a, b) => a + b, 0) + (f.roundOff ?? 0)
  // Bills often print the round-off without a sign; accept it either way.
  const altSum = f.roundOff ? sum - 2 * f.roundOff : sum
  const ok = close(sum, f.total) || close(altSum, f.total)
  return {
    code: 'arithmetic',
    ok,
    message: ok
      ? `Figures add up: ${rupees(f.taxable)} + tax = ${rupees(f.total)}.`
      : `Figures don't add up: ${rupees(f.taxable)} + tax = ${rupees(sum)}, but the total is ${rupees(f.total)}.`,
  }
}

export function checkAmountInWords(total: Paise | null, inWords: Paise | null): CheckResult {
  if (total === null || inWords === null) return { code: 'amount_in_words', ok: null, message: 'No amount in words.' }
  const ok = close(total, inWords)
  return {
    code: 'amount_in_words',
    ok,
    message: ok ? 'The amount in words matches the total.' : `The amount in words says ${rupees(inWords)}, but the total is ${rupees(total)}.`,
  }
}

// GST slabs, old and GST 2.0 (from 22 Sep 2025), as total rates. A bill from
// before the change can still be claimed, so both sets stay valid.
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40] as const

// The effective total GST rate on the bill, or null when it can't be worked out.
export function gstRate(f: ReceiptFigures): number | null {
  if (!f.taxable || f.taxable <= 0) return null
  const tax = (f.cgst ?? 0) + (f.sgst ?? 0) + (f.igst ?? 0)
  if (tax <= 0) return null
  return (tax / f.taxable) * 100
}

export function checkGstRate(f: ReceiptFigures): CheckResult {
  const rate = gstRate(f)
  if (rate === null) return { code: 'gst_rate', ok: null, message: 'No GST to check.' }
  // A rate is "on a slab" when the tax is within a rupee of slab × taxable value.
  const slab = GST_RATES.find(r => close(Math.round((f.taxable as Paise) * r / 100), (f.cgst ?? 0) + (f.sgst ?? 0) + (f.igst ?? 0)))
  return slab === undefined
    ? { code: 'gst_rate', ok: false, message: `The tax works out to ${rate.toFixed(2)}%, which is not a GST rate.` }
    : { code: 'gst_rate', ok: true, message: `GST at ${slab}%.` }
}

// Within a state, GST is split evenly into CGST and SGST (or UTGST). Across
// states it is IGST alone. A bill with both, or an uneven split, is wrong.
export function checkGstSplit(f: ReceiptFigures): CheckResult[] {
  const out: CheckResult[] = []
  const hasSplit = f.cgst != null || f.sgst != null
  if (hasSplit && f.igst) {
    out.push({ code: 'gst_split', ok: false, message: 'The bill charges both IGST and CGST/SGST.' })
  }
  if (f.cgst != null && f.sgst != null) {
    const ok = close(f.cgst, f.sgst, 1)
    out.push({ code: 'cgst_sgst_equal', ok, message: ok ? 'CGST and SGST match.' : 'CGST and SGST should be equal, and are not.' })
  }
  return out
}

export function checkGstin(gstin: string | null | undefined, stateOnBill?: string | null): CheckResult[] {
  if (!gstin) return []
  const reading = readGstin(gstin)
  const out: CheckResult[] = []
  if (!reading.wellFormed || !reading.checksumValid) {
    out.push({ code: 'gstin_checksum', ok: false, message: `${gstin.toUpperCase()} is not a valid GSTIN: its check digit is wrong.` })
    return out
  }
  out.push({ code: 'gstin_checksum', ok: true, message: 'GSTIN check digit valid.' })
  if (stateOnBill) {
    const implied = stateForGstCode(reading.stateCode as string)
    const ok = !!implied && implied.toLowerCase() === stateOnBill.toLowerCase()
    out.push({
      code: 'gstin_state',
      ok,
      message: ok
        ? `GSTIN state ${reading.stateCode} (${implied}) matches the address.`
        : `The GSTIN is registered in ${implied ?? 'state ' + reading.stateCode}, but the address is in ${stateOnBill}.`,
    })
  }
  return out
}

// Dates are ISO day strings (yyyy-mm-dd), compared as text.
function addDays(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function checkDate(date: string | null, today: string, maxAgeDays: number | null): CheckResult[] {
  if (!date) return []
  const out: CheckResult[] = []
  if (date > today) {
    out.push({ code: 'date_future', ok: false, message: 'The date is in the future.' })
  }
  if (maxAgeDays !== null && date < addDays(today, -maxAgeDays)) {
    out.push({ code: 'date_too_old', ok: false, message: `The expense is older than ${maxAgeDays} days.` })
  }
  return out
}

// Every check that applies to a set of figures, in one list.
export function checkFigures(
  f: ReceiptFigures,
  extra: { inWords?: Paise | null; gstin?: string | null; stateOnBill?: string | null; date?: string | null; today: string; maxAgeDays?: number | null },
): CheckResult[] {
  return [
    checkArithmetic(f),
    checkAmountInWords(f.total, extra.inWords ?? null),
    checkGstRate(f),
    ...checkGstSplit(f),
    ...checkGstin(extra.gstin, extra.stateOnBill),
    ...checkDate(extra.date ?? null, extra.today, extra.maxAgeDays ?? null),
  ].filter(c => c.ok !== null)
}

// Invoice numbers compared for duplicates: case, spaces and punctuation
// don't make a different invoice ("TB/24-25/0088" = "tb 24 25 0088").
export function normaliseInvoiceNo(raw: string | null | undefined): string | null {
  const value = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return value.length >= 2 ? value : null
}
