import { readGstin } from '@/app/lib/data/gstin'
import { stateForGstCode } from '@/app/lib/data/locations'
import { amountInWords, lastAmountOnLine, type Paise } from './money'
import { checkFigures, TOLERANCE, type CheckResult } from './receiptChecks'

// ── Receipt parser ───────────────────────────────────────────────────────────
// Turns the text of a receipt (from a PDF's text layer, or from OCR) into the
// fields of an expense. Pure: no I/O, no clock (today is passed in).
//
// THE RULE THIS FILE EXISTS TO KEEP: a wrong value is never filled in
// silently. OCR cannot be made perfect, so every field carries a confidence,
// and the form fills only fields at or above FILL_THRESHOLD. Confidence comes
// from three places:
//   1. how sure the OCR was about that line (a PDF text layer is certain);
//   2. how clearly the line is labelled ("Grand total" beats a bare amount);
//   3. independent cross-checks (taxable + tax = total; the amount in words;
//      the GSTIN check digit). A field a check confirms goes up; a field a
//      check contradicts is capped below the threshold, so it is left blank.
// A blank field costs the employee a few keystrokes. A wrong one costs the
// company money and finance their trust in the tool.
// ─────────────────────────────────────────────────────────────────────────────

export interface ReceiptLine {
  text: string
  // OCR's confidence for the line, 0-100. Absent for a PDF text layer.
  confidence?: number
  // Height of the line's box in pixels, when known: the shop's name is
  // usually the biggest text near the top.
  height?: number
}

export interface ReceiptInput {
  lines: ReceiptLine[]
  source: 'pdf' | 'ocr'
}

export interface ParseOptions {
  today: string // yyyy-mm-dd
  maxAgeDays?: number | null
  // The client's own GSTINs: on a B2B invoice they are the buyer, never the seller.
  ownGstins?: string[]
  // GSTIN → merchant name, learned from lines finance has approved.
  knownMerchants?: Record<string, string>
}

export interface Field<T> {
  value: T
  confidence: number // 0-1
  line: number | null // index into the input lines, for outlining on the image
}

export type ReceiptKind = 'bill' | 'payment_proof' | 'card_slip'

export type ReadWarningCode =
  | 'unreadable'
  | 'no_total'
  | 'total_conflict'
  | 'date_conflict'
  | 'several_receipts'
  | 'gstin_invalid'
  | 'foreign_currency'

export interface ReadWarning {
  code: ReadWarningCode
  message: string
}

export interface ReceiptReading {
  kind: ReceiptKind
  merchant: Field<string> | null
  date: Field<string> | null
  total: Field<Paise> | null
  currency: Field<string> | null
  gstin: Field<string> | null
  invoiceNo: Field<string> | null
  taxable: Field<Paise> | null
  cgst: Field<Paise> | null
  sgst: Field<Paise> | null
  igst: Field<Paise> | null
  cess: Field<Paise> | null
  roundOff: Paise | null
  inWords: Paise | null
  stateOnBill: string | null
  checks: CheckResult[]
  warnings: ReadWarning[]
}

export const FILL_THRESHOLD = 0.8

export function fillable<T>(field: Field<T> | null): field is Field<T> {
  return !!field && field.confidence >= FILL_THRESHOLD
}

// A figure whose look-alike characters were corrected (1,2B4.0O → 1,284.00) is
// a guess: it lands below the threshold unless a cross-check confirms it.
const CORRECTED = 0.75

// Below the threshold, so the form leaves it blank.
const DOUBT = 0.5

const cap = <T>(f: Field<T> | null, max: number): Field<T> | null => (f ? { ...f, confidence: Math.min(f.confidence, max) } : f)
const lift = <T>(f: Field<T> | null, min: number): Field<T> | null => (f ? { ...f, confidence: Math.max(f.confidence, min) } : f)

// How far to trust a line, from OCR's own confidence. Clean print reads at
// 85-95; below 60 the characters themselves are doubtful.
function lineFactor(line: ReceiptLine, source: ReceiptInput['source']): number {
  if (source === 'pdf' || line.confidence === undefined) return 1
  const c = line.confidence
  if (c >= 80) return 1
  if (c < 60) return 0.3
  return 0.6 + ((c - 60) / 20) * 0.4
}

const lower = (s: string) => s.toLowerCase()

// ── Totals ───────────────────────────────────────────────────────────────────
// A receipt prints many amounts: items, subtotal, taxes, round-off, the total,
// cash tendered, change. Only a labelled total counts, and the label decides
// how much.
const NOT_A_TOTAL =
  /sub\s*-?\s*total|total\s*(tax|gst|cgst|sgst|igst|cess|discount|saving|savings|items?|qty|quantity|no\.? of)|tendered|change\s*(due|returned)?\s*$|\bchange\b|balance|you\s*saved|round\s*(ed)?\s*off|rounding|taxable|wallet\s*balance|points/
const TOTAL_LABELS: [RegExp, number][] = [
  [/grand\s*total|net\s*payable|amount\s*payable|total\s*payable|invoice\s*total|bill\s*total|total\s*bill|net\s*amount\s*payable|amount\s*to\s*pay/, 1],
  [/total\s*amount|bill\s*amount|amount\s*due|total\s*due|net\s*total|total\s*\(?\s*incl|total\s*value|total\s*fare|total\s*charged|amount\s*paid|total\s*paid/, 0.95],
  [/\btotal\b/, 0.8],
  [/net\s*amount|\bnet\b/, 0.65],
]
const PAYMENT_TOTAL_LABELS: [RegExp, number][] = [[/\b(paid|amount|debited|sent)\b/, 0.85]]

interface Candidate { paise: Paise; weight: number; confidence: number; line: number }

function totalCandidates(input: ReceiptInput, kind: ReceiptKind): Candidate[] {
  const proof = kind !== 'bill'
  const labels = proof ? [...TOTAL_LABELS, ...PAYMENT_TOTAL_LABELS] : TOTAL_LABELS
  const out: Candidate[] = []
  input.lines.forEach((line, i) => {
    const text = lower(line.text)
    if (NOT_A_TOTAL.test(text)) return
    // A UPI screenshot prints the amount alone, large, above "Paid to".
    if (proof && i < 5 && /^\s*(₹|rs\.?|inr)\s*[\d,]+(\.\d{1,2})?\s*$/i.test(line.text)) {
      const alone = lastAmountOnLine(line.text)
      if (alone && alone.paise > 0) {
        out.push({ paise: alone.paise, weight: 0.85, confidence: 0.85 * lineFactor(line, input.source), line: i })
        return
      }
    }
    const label = labels.find(([re]) => re.test(text))
    if (!label) return
    let amount = lastAmountOnLine(line.text)
    let at = i
    // "GRAND TOTAL" on one line, the figure alone on the next.
    if (!amount && input.lines[i + 1]) {
      const next = input.lines[i + 1].text.trim()
      const onlyAmount = lastAmountOnLine(next)
      if (onlyAmount && !/[a-z]{3,}/i.test(next.replace(/rs\.?|inr|only/gi, ''))) {
        amount = onlyAmount
        at = i + 1
      }
    }
    if (!amount || amount.paise <= 0) return
    const factor = Math.min(lineFactor(line, input.source), lineFactor(input.lines[at], input.source))
    out.push({ paise: amount.paise, weight: label[1], confidence: label[1] * factor * (amount.corrected ? CORRECTED : 1), line: at })
  })
  // Strongest label first; between equals, the later line (totals sit low).
  return out.sort((a, b) => b.weight - a.weight || b.line - a.line)
}

// ── Taxes ────────────────────────────────────────────────────────────────────
function sumField(parts: Field<Paise>[]): Field<Paise> | null {
  if (!parts.length) return null
  return {
    value: parts.reduce((a, p) => a + p.value, 0),
    confidence: Math.min(...parts.map(p => p.confidence)),
    line: parts[0].line,
  }
}

function readTaxes(input: ReceiptInput) {
  const found: Record<'cgst' | 'sgst' | 'igst' | 'cess', Field<Paise>[]> = { cgst: [], sgst: [], igst: [], cess: [] }
  let taxable: Field<Paise> | null = null
  let subtotal: Field<Paise> | null = null
  let roundOff: Paise | null = null

  for (const [i, line] of input.lines.entries()) {
    const text = lower(line.text)
    const factor = lineFactor(line, input.source)
    const amount = lastAmountOnLine(line.text)
    if (!amount) continue
    const field = (weight: number): Field<Paise> => ({ value: amount.paise, confidence: weight * factor * (amount.corrected ? CORRECTED : 1), line: i })

    if (/round\s*(ed)?\s*off|rounding/.test(text)) {
      roundOff = amount.paise
      continue
    }
    // "Total GST 61.14" is the sum of the lines above it, not another tax.
    if (/total\s*(tax|gst)|gst\s*total/.test(text)) continue
    const kinds = (['cgst', 'sgst', 'igst', 'cess'] as const).filter(k => new RegExp(`\\b${k}\\b`).test(text))
    if (/\butgst\b/.test(text)) kinds.push('sgst')
    if (kinds.length === 1) {
      found[kinds[0]].push(field(0.9))
      continue
    }
    if (/taxable\s*(value|amount|amt)?|basic\s*(amount|value)|amount\s*before\s*tax|value\s*before\s*tax/.test(text)) {
      taxable ??= field(0.9)
      continue
    }
    if (/sub\s*-?\s*total/.test(text)) subtotal ??= field(0.75)
  }

  return {
    taxable: taxable ?? subtotal,
    cgst: sumField(found.cgst),
    sgst: sumField(found.sgst),
    igst: sumField(found.igst),
    cess: sumField(found.cess),
    roundOff,
  }
}

// ── GSTIN ────────────────────────────────────────────────────────────────────
// Positions that must be a digit, and those that must be a letter. OCR's
// look-alikes are corrected only where the position leaves no doubt, and the
// result must still pass the check digit.
const DIGIT_AT = new Set([0, 1, 7, 8, 9, 10])
const LETTER_AT = new Set([2, 3, 4, 5, 6, 11, 13])
const TO_DIGIT: Record<string, string> = { O: '0', D: '0', Q: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' }
const TO_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '5': 'S', '8': 'B', '2': 'Z', '6': 'G' }
const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/

function correctGstin(w: string): string {
  return [...w].map((c, i) => (DIGIT_AT.has(i) ? TO_DIGIT[c] ?? c : LETTER_AT.has(i) ? TO_LETTER[c] ?? c : c)).join('')
}

const BUYER = /bill(ed)?\s*to|buyer|customer|recipient|ship(ped)?\s*to|consignee|purchaser|client\s*gst/

interface GstinHit { value: string; valid: boolean; corrected: boolean; buyer: boolean; line: number; factor: number }

function gstinHits(input: ReceiptInput): GstinHit[] {
  const hits = new Map<string, GstinHit>()
  input.lines.forEach((line, i) => {
    const upper = line.text.toUpperCase()
    const compact = upper.replace(/[\s:.\-]/g, '')
    const mentionsGst = /GST/.test(upper)
    const context = lower([input.lines[i - 1]?.text ?? '', input.lines[i - 2]?.text ?? '', line.text].join(' '))
    for (let s = 0; s + 15 <= compact.length; s++) {
      const raw = compact.slice(s, s + 15)
      const strict = GSTIN_SHAPE.test(raw)
      if (!strict && !mentionsGst) continue
      const value = strict ? raw : correctGstin(raw)
      if (!GSTIN_SHAPE.test(value)) continue
      const valid = readGstin(value).checksumValid === true
      // A corrected window that still fails the check digit is noise.
      if (!strict && !valid) continue
      const prev = hits.get(value)
      if (prev && (prev.valid || !valid)) continue
      hits.set(value, { value, valid, corrected: !strict, buyer: BUYER.test(context), line: i, factor: lineFactor(line, input.source) })
    }
  })
  return [...hits.values()]
}

// ── Dates ────────────────────────────────────────────────────────────────────
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

function isoDay(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}

// clean: read day-first, weekday consistent, not in the future.
interface DateHit { value: string; weight: number; confidence: number; line: number; clean: boolean }

function dateHits(input: ReceiptInput, today: string): DateHit[] {
  const out: DateHit[] = []
  const thisYear = Number(today.slice(0, 4))
  input.lines.forEach((line, i) => {
    const text = lower(line.text)
    // "W.e.f. 1 January 2022": the date a term or a price took effect, printed in
    // an app's terms and conditions. Never the date of this bill, and counting
    // it would clash with the real date and leave the field blank.
    if (/\bw\.?\s*e\.?\s*f\b|with\s*effect\s*from|effective\s*(from|date)/.test(text)) return
    const weight = /due|print|travel|journey|depart|arriv|valid|expir|birth|dob|check\s*-?\s*(in|out)|deliver|from\s*date|to\s*date|period/.test(text)
      ? 0.3
      // "Order Time: 24 November 2026, 06:24 PM" (food and shopping apps) and
      // "Ordered on" / "Placed on" label the bill's date as surely as "Bill date".
      : /(invoice|bill|receipt|txn|transaction|order|trip)\s*(date|dt)|order\s*(time|placed)|(ordered|placed)\s*on\b|\bdated?\b|\bdt\b/.test(text)
        ? 1
        : 0.75
    const factor = lineFactor(line, input.source)
    const found: { value: string; trust: number }[] = []

    for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?![\d/.-])/g)) {
      const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
      const dayFirst = isoDay(y, mo, d)
      if (dayFirst) found.push({ value: dayFirst, trust: 1 })
      else {
        // 11/23/2026 is not a day-first date; read month-first, and trust it less.
        const monthFirst = isoDay(y, d, mo)
        if (monthFirst) found.push({ value: monthFirst, trust: 0.7 })
      }
    }
    for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*${MONTH_RE}[\\s,'-]*(\\d{4}|\\d{2})\\b`, 'g'))) {
      const v = isoDay(Number(m[3]), MONTHS[m[2]], Number(m[1]))
      if (v) found.push({ value: v, trust: 1 })
    }
    for (const m of text.matchAll(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'g'))) {
      const v = isoDay(Number(m[3]), MONTHS[m[1]], Number(m[2]))
      if (v) found.push({ value: v, trust: 1 })
    }
    for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
      const v = isoDay(Number(m[1]), Number(m[2]), Number(m[3]))
      if (v) found.push({ value: v, trust: 1 })
    }

    for (const f of found) {
      const year = Number(f.value.slice(0, 4))
      if (year < thisYear - 5 || year > thisYear + 1) continue
      let trust = f.trust
      // "Mon 23/11/2026": a printed weekday that disagrees means a misread digit.
      const day = WEEKDAYS.find(w => new RegExp(`\\b${w}`).test(text))
      if (day && WEEKDAYS[new Date(f.value + 'T00:00:00Z').getUTCDay()] !== day) trust *= 0.5
      if (f.value > today) trust = Math.min(trust, 0.3)
      out.push({ value: f.value, weight, confidence: weight * factor * trust, line: i, clean: trust === 1 })
    }
  })
  return out.sort((a, b) => b.weight - a.weight || b.confidence - a.confidence || a.line - b.line)
}

// ── Merchant ─────────────────────────────────────────────────────────────────
// The shop's name is NOT always at the top: some receipts have only a logo
// there, e-receipts put the brand in a footer, and a B2B invoice may start with
// "TAX INVOICE". Several sources are scored and the best one taken.
const BRANDS: [RegExp, string][] = [
  [/\buber\b/, 'Uber'], [/\bola\s*(cabs|money)?\b|ani\s*technologies/, 'Ola'], [/\brapido\b/, 'Rapido'],
  [/\bswiggy\b/, 'Swiggy'], [/\bzomato\b/, 'Zomato'], [/\bblinkit\b/, 'Blinkit'], [/\bzepto\b/, 'Zepto'],
  [/\bindigo\b|interglobe\s*aviation/, 'IndiGo'], [/\bair\s*india\b/, 'Air India'], [/\bakasa\b/, 'Akasa Air'], [/\bspicejet\b/, 'SpiceJet'],
  [/\birctc\b/, 'IRCTC'], [/\bmakemytrip\b/, 'MakeMyTrip'],
  [/\bairtel\b|bharti\s*airtel/, 'Airtel'], [/\breliance\s*jio\b|\bjio\b/, 'Jio'], [/\bvodafone\s*idea\b|\bvi\s*postpaid\b/, 'Vi'], [/\bbsnl\b/, 'BSNL'],
  [/\bblue\s*dart\b/, 'Blue Dart'], [/\bdtdc\b/, 'DTDC'], [/\bdelhivery\b/, 'Delhivery'], [/\bindia\s*post\b|speed\s*post/, 'India Post'],
  [/\bstarbucks\b|tata\s*starbucks/, 'Starbucks'], [/caf[eé]\s*coffee\s*day|\bccd\b/, 'Café Coffee Day'], [/mc\s*donald/, "McDonald's"],
  [/\bdomino'?s\b/, "Domino's"], [/\bkfc\b/, 'KFC'], [/\bpizza\s*hut\b/, 'Pizza Hut'], [/\bhaldiram/, "Haldiram's"],
  [/\bfastag\b|\bnhai\b/, 'FASTag toll'], [/indian\s*oil|\biocl?\b/, 'Indian Oil'], [/bharat\s*petroleum|\bbpcl\b/, 'Bharat Petroleum'],
  [/hindustan\s*petroleum|\bhpcl\b/, 'Hindustan Petroleum'], [/apollo\s*pharmacy/, 'Apollo Pharmacy'], [/\bmedplus\b/, 'MedPlus'],
  [/\bamazon\b/, 'Amazon'], [/\bflipkart\b/, 'Flipkart'], [/\bd\s*-?mart\b|avenue\s*supermarts/, 'DMart'],
]
const BUSINESS_SUFFIX =
  /\b(pvt|private|ltd|limited|llp|inc|co\.?|company|enterprises?|traders?|stores?|mart|restaurant|resto|caf[eé]|bar|brewpub|brewery|bistro|kitchen|dhaba|bakery|bakers|sweets|hotel|inn|residency|pharmacy|medicals?|chemists?|motors|fuels?|petroleum|services|solutions|technologies|travels|tours|cabs|logistics|couriers?|stationers?|xerox|printers)\b/
const NOT_A_NAME =
  /tax\s*invoice|\binvoice\b|\bbill\b|receipt|cash\s*memo|original|duplicate|copy|welcome|gstin|\bgst\b|\bfssai\b|phone|\bph\b|\btel\b|\bmob|e-?mail|www\.|\bdate\b|\btime\b|table|\border\b|\bkot\b|\broad\b|\brd\b|street|\bst\b|nagar|layout|sector|floor|near|\bopp\b|\bpin\b|\bcin\b|\d{6}/
const PAYMENT_APPS = /\b(paytm|phonepe|google\s*pay|gpay|bhim|upi)\b/

const titleCase = (s: string) =>
  s === s.toUpperCase()
    ? s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Llp|Pvt|Ltd|Kfc|Ccd|Gst)\b/g, w => (w === 'Pvt' || w === 'Ltd' ? w : w.toUpperCase()))
    : s

const cleanName = (s: string) => titleCase(s.replace(/[|*_~=]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s:,.-]+|[\s:,.-]+$/g, ''))

function readMerchant(input: ReceiptInput, gstin: string | null, opts: ParseOptions): Field<string> | null {
  const candidates: Field<string>[] = []

  if (gstin && opts.knownMerchants?.[gstin]) {
    const line = input.lines.findIndex(l => l.text.toUpperCase().replace(/\s/g, '').includes(gstin))
    candidates.push({ value: opts.knownMerchants[gstin], confidence: 0.97, line: line >= 0 ? line : null })
  }

  const brandHits: Field<string>[] = []
  input.lines.forEach((line, i) => {
    const text = lower(line.text)
    if (PAYMENT_APPS.test(text) && /\b(via|using|through|paid|upi)\b/.test(text)) return
    const brand = BRANDS.find(([re]) => re.test(text))
    if (brand && !brandHits.some(b => b.value === brand[1])) {
      brandHits.push({ value: brand[1], confidence: 0.95 * lineFactor(line, input.source), line: i })
    }
  })
  if (brandHits.length) {
    // Two brands (an Uber receipt mentioning "IndiGo flight") — the first is
    // usually the issuer, but the doubt is real.
    candidates.push(brandHits.length === 1 ? brandHits[0] : { ...brandHits[0], confidence: Math.min(brandHits[0].confidence, 0.85) })
  }

  input.lines.forEach((line, i) => {
    const m = line.text.match(/\b(?:sold\s*by|billed\s*by|seller|issued\s*by|paid\s*to)\s*[:\-]?\s*(.+)$/i)
    if (m && /[a-z]{3,}/i.test(m[1])) candidates.push({ value: cleanName(m[1]), confidence: 0.85 * lineFactor(line, input.source), line: i })
  })

  // The first line near the top that looks like a name, not an address,
  // a heading or a number.
  const top = input.lines.slice(0, 6)
  const tallest = Math.max(0, ...top.map(l => l.height ?? 0))
  for (let i = 0; i < top.length; i++) {
    const text = top[i].text.trim()
    const letters = text.replace(/[^a-z]/gi, '').length
    if (letters < 3 || letters < text.replace(/\s/g, '').length * 0.6 || NOT_A_NAME.test(lower(text))) continue
    let score = 0.6
    if (BUSINESS_SUFFIX.test(lower(text))) score += 0.2
    if (tallest > 0 && top[i].height === tallest) score += 0.1
    if (top[i + 1] && /\d{6}|\broad\b|\brd\b|street|nagar|layout|sector|floor|market|complex|lane|marg/i.test(top[i + 1].text)) score += 0.05
    candidates.push({ value: cleanName(text), confidence: Math.min(score, 0.9) * lineFactor(top[i], input.source), line: i })
    break
  }

  input.lines.forEach((line, i) => {
    const m = lower(line.text).match(/(?:www\.|@)([a-z0-9-]{3,})\.(?:com|in|co\.in|net|org)/)
    if (m && !/^(gmail|yahoo|outlook|hotmail|rediffmail|icloud)$/.test(m[1])) {
      candidates.push({ value: m[1].replace(/-/g, ' ').replace(/\b([a-z])/g, c => c.toUpperCase()), confidence: 0.5, line: i })
    }
  })

  return candidates.sort((a, b) => b.confidence - a.confidence)[0] ?? null
}

// ── Invoice number ───────────────────────────────────────────────────────────
function readInvoiceNo(input: ReceiptInput): Field<string> | null {
  for (let i = 0; i < input.lines.length; i++) {
    const line = input.lines[i]
    const m =
      line.text.match(/\b(?:invoice|inv|bill|receipt|order|booking|cash\s*memo|challan|awb|ticket|folio)\s*(?:no\.?|number|num|#|id)\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9/\-]{1,30})/i) ??
      line.text.match(/\b(?:inv|invoice|bill)\s*[:#]\s*([A-Z0-9][A-Z0-9/\-]{1,30})/i) ??
      line.text.match(/\binv(?:oice)?\.?\s+([A-Z0-9][A-Z0-9/\-]{1,30})/i)
    if (m && /\d/.test(m[1])) return { value: m[1].toUpperCase(), confidence: 0.9 * lineFactor(line, input.source), line: i }
  }
  return null
}

// ── Currency ─────────────────────────────────────────────────────────────────
const FOREIGN: [RegExp, string, number][] = [
  [/\bs\$|\bsgd\b/, 'SGD', 0.9], [/\busd\b|\bus\$/, 'USD', 0.9], [/\beur\b|€/, 'EUR', 0.85], [/\bgbp\b|£/, 'GBP', 0.85],
  [/\baed\b|\bdhs?\b|\bdirhams?\b/, 'AED', 0.9], [/\bthb\b|฿/, 'THB', 0.85], [/\bjpy\b|¥/, 'JPY', 0.8], [/\$/, 'USD', 0.7],
]

function readCurrency(text: string, hasGstin: boolean): Field<string> | null {
  if (hasGstin || /₹|\brs\.?\s*\d|\binr\b|rupees/.test(text)) return { value: 'INR', confidence: 0.95, line: null }
  const foreign = FOREIGN.find(([re]) => re.test(text))
  return foreign ? { value: foreign[1], confidence: foreign[2], line: null } : null
}

function stateOnBill(text: string): string | null {
  const states = new Set<string>()
  for (let code = 1; code <= 38; code++) {
    const name = stateForGstCode(String(code).padStart(2, '0'))
    if (name && new RegExp(`\\b${name.toLowerCase().replace(/[^a-z ]/g, '.')}\\b`).test(text)) states.add(name)
  }
  return states.size === 1 ? [...states][0] : null
}

// ── The whole reading ────────────────────────────────────────────────────────
export function parseReceipt(input: ReceiptInput, opts: ParseOptions): ReceiptReading {
  const text = lower(input.lines.map(l => l.text).join('\n'))
  const warnings: ReadWarning[] = []

  // Unreadable: OCR unsure of most lines, or almost no words at all. A
  // handwritten bill lands here; so does a blurred photo.
  const wordy = input.lines.filter(l => /[a-z]{3,}/i.test(l.text)).length
  const confs = input.lines.map(l => l.confidence).filter((c): c is number => c !== undefined).sort((a, b) => a - b)
  const median = confs.length ? confs[Math.floor(confs.length / 2)] : 100
  const unreadable = input.source === 'ocr' && (median < 55 || wordy < 3)
  if (unreadable) {
    warnings.push({ code: 'unreadable', message: "This receipt couldn't be read clearly (handwritten, faded or blurred). Type the details yourself." })
  }

  const taxes = readTaxes(input)
  const hits = gstinHits(input)
  const own = new Set((opts.ownGstins ?? []).map(g => g.toUpperCase()))
  const sellerHits = hits.filter(h => !h.buyer && !own.has(h.value))
  const seller = sellerHits.find(h => h.valid) ?? sellerHits[0] ?? null
  let gstin: Field<string> | null = seller
    ? { value: seller.value, confidence: (seller.valid ? (seller.corrected ? 0.9 : 0.98) : 0.3) * seller.factor, line: seller.line }
    : null
  if (seller && !seller.valid) {
    warnings.push({ code: 'gstin_invalid', message: `The GSTIN on the bill (${seller.value}) fails its check digit: either misread, or not a real GSTIN.` })
  }

  const hasTaxLines = !!(taxes.cgst || taxes.sgst || taxes.igst)
  let kind: ReceiptKind = 'bill'
  if (!gstin && !hasTaxLines) {
    if (/upi\s*(transaction|txn|ref)|\butr\b|paid\s*to\b|google\s*pay|\bgpay\b|phonepe|paytm|payment\s*successful|transaction\s*successful|money\s*sent/.test(text)) kind = 'payment_proof'
    else if (/approval\s*code|auth(ori[sz]ation)?\s*code|batch\s*no|\btid\b|\bmid\b|card\s*no|x{4}\s*x{4}|charge\s*slip/.test(text)) kind = 'card_slip'
  }

  const inWords = amountInWords(text)
  const candidates = totalCandidates(input, kind)
  const sumParts = [taxes.cgst, taxes.sgst, taxes.igst, taxes.cess].filter(Boolean) as Field<Paise>[]
  const computed = taxes.taxable && sumParts.length ? taxes.taxable.value + sumParts.reduce((a, p) => a + p.value, 0) + (taxes.roundOff ?? 0) : null
  const computedAlt = computed !== null && taxes.roundOff ? computed - 2 * taxes.roundOff : null
  const matchesComputed = (p: Paise) => computed !== null && (Math.abs(p - computed) <= TOLERANCE || (computedAlt !== null && Math.abs(p - computedAlt) <= TOLERANCE))
  const matchesWords = (p: Paise) => inWords !== null && Math.abs(p - inWords) <= TOLERANCE

  let total: Field<Paise> | null = null
  let totalConfirmedByWords = false
  const byWords = candidates.find(c => matchesWords(c.paise))
  const bySum = candidates.find(c => c.weight >= 0.8 && matchesComputed(c.paise))
  if (byWords) {
    total = { value: byWords.paise, confidence: Math.max(byWords.confidence, 0.97), line: byWords.line }
    totalConfirmedByWords = true
  } else if (bySum) {
    total = { value: bySum.paise, confidence: Math.max(bySum.confidence, 0.95), line: bySum.line }
  } else if (candidates.length) {
    const best = candidates[0]
    total = { value: best.paise, confidence: best.confidence, line: best.line }
    const rivals = candidates.filter(c => c.weight === best.weight && c.paise !== best.paise)
    if (computed !== null || inWords !== null || rivals.length) {
      // A check exists and disagrees, or two equally strong totals disagree.
      total = cap(total, DOUBT)
      warnings.push({ code: 'total_conflict', message: 'The bill shows more than one total, or its figures disagree. Type the amount you paid.' })
    }
  } else if (computed !== null) {
    // No labelled total, but taxable + tax is printed somewhere as a figure.
    const at = input.lines.findIndex(l => {
      const a = lastAmountOnLine(l.text)
      return a && matchesComputed(a.paise)
    })
    if (at >= 0) total = { value: computed, confidence: 0.85 * lineFactor(input.lines[at], input.source), line: at }
  }
  if (!total) {
    warnings.push({ code: 'no_total', message: "No total was found. If the photo is cut off, upload the whole receipt; otherwise type the amount." })
  }

  const dates = dateHits(input, opts.today)
  let date: Field<string> | null = dates[0] ? { value: dates[0].value, confidence: dates[0].confidence, line: dates[0].line } : null
  if (dates[0] && dates.some(d => d.weight === dates[0].weight && d.value !== dates[0].value)) {
    date = cap(date, DOUBT)
    warnings.push({ code: 'date_conflict', message: 'The bill shows different dates. Pick the date you spent the money.' })
  } else if (dates[0]?.clean && dates[0].weight < 1 && new Set(dates.map(d => d.value)).size === 1) {
    // An unlabelled date that is the only date on the bill, read cleanly, is
    // the bill's date. (Labelled dates already score full weight.)
    date = lift(date, 0.85 * lineFactor(input.lines[dates[0].line], input.source))
  }

  const merchant = readMerchant(input, gstin?.value ?? null, opts)
  const invoiceNo = readInvoiceNo(input)
  const currency = readCurrency(text, !!gstin)
  if (currency && currency.value !== 'INR') {
    warnings.push({ code: 'foreign_currency', message: `This bill is in ${currency.value}. Enter the amount in rupees as charged to you.` })
  }

  let { taxable, cgst, sgst, igst, cess } = taxes
  const state = stateOnBill(text)
  const checks = checkFigures(
    { total: total?.value ?? null, taxable: taxable?.value, cgst: cgst?.value, sgst: sgst?.value, igst: igst?.value, cess: cess?.value, roundOff: taxes.roundOff },
    { inWords, gstin: gstin?.value, stateOnBill: state, date: date?.value ?? null, today: opts.today, maxAgeDays: opts.maxAgeDays },
  )
  const failed = (code: CheckResult['code']) => checks.some(c => c.code === code && c.ok === false)
  const passed = (code: CheckResult['code']) => checks.some(c => c.code === code && c.ok === true)

  if (passed('arithmetic')) {
    ;[taxable, cgst, sgst, igst, cess] = [taxable, cgst, sgst, igst, cess].map(f => lift(f, 0.95))
  }
  if (failed('arithmetic')) {
    ;[taxable, cgst, sgst, igst, cess] = [taxable, cgst, sgst, igst, cess].map(f => cap(f, DOUBT))
    if (!totalConfirmedByWords) total = cap(total, DOUBT)
  }
  if (failed('gst_rate') || failed('gst_split')) {
    ;[cgst, sgst, igst] = [cgst, sgst, igst].map(f => cap(f, DOUBT))
  }
  if (failed('cgst_sgst_equal')) {
    ;[cgst, sgst] = [cgst, sgst].map(f => cap(f, DOUBT))
  }
  if (failed('gstin_state')) gstin = cap(gstin, 0.75)

  // Two sellers and two different totals on one image: two receipts were
  // photographed together. Nothing can be filled with confidence.
  const strongTotals = new Set(candidates.filter(c => c.weight >= 0.95).map(c => c.paise))
  const several = new Set(sellerHits.filter(h => h.valid).map(h => h.value)).size > 1 && strongTotals.size > 1

  let reading: ReceiptReading = {
    kind, merchant, date, total, currency, gstin, invoiceNo, taxable, cgst, sgst, igst, cess,
    roundOff: taxes.roundOff, inWords, stateOnBill: state, checks, warnings,
  }

  if (several) {
    warnings.push({ code: 'several_receipts', message: 'This looks like more than one receipt. Upload one receipt per file.' })
  }
  if (unreadable || several) {
    reading = capAll(reading, DOUBT)
  }
  return reading
}

function capAll(r: ReceiptReading, max: number): ReceiptReading {
  return {
    ...r,
    merchant: cap(r.merchant, max), date: cap(r.date, max), total: cap(r.total, max), currency: cap(r.currency, max),
    gstin: cap(r.gstin, max), invoiceNo: cap(r.invoiceNo, max), taxable: cap(r.taxable, max),
    cgst: cap(r.cgst, max), sgst: cap(r.sgst, max), igst: cap(r.igst, max), cess: cap(r.cess, max),
  }
}

// Plain text in, lines out: what a PDF text layer gives.
export function linesFromText(text: string): ReceiptLine[] {
  return text.split(/\r?\n/).map(t => t.trim()).filter(Boolean).map(text => ({ text }))
}
