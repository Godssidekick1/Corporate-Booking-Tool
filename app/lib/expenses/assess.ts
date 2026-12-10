import type { Queryable } from '@/app/lib/db'
import * as expenses from '@/app/lib/repositories/expenses'
import { resolveEffectivePolicy } from '@/app/lib/rule-engine/resolveEffectivePolicy'
import { hammingHex, SAME_IMAGE_BITS } from './imageHash'
import { toPaise } from './money'
import { checkFigures, normaliseInvoiceNo, type CheckResult } from './receiptChecks'
import { checkExpense, type ExpenseLimits, type PolicyFlag, type Verdict } from './expensePolicy'
import { alcoholRule, assessAlcohol, type AlcoholAnswer, type AlcoholRecord } from './alcohol'
import { airportCodes, stateFromTerms, tripContext } from './tripContext'
import type { ReceiptLine } from './receiptParser'
import { riskLevel, riskSignals, type FileEvidence, type PriorItem, type RiskSignal } from './riskSignals'

// ── Assessing an expense on the server ───────────────────────────────────────
// Runs whenever an expense is saved. The browser's reading is a suggestion and
// is never trusted: the figures are checked again here, the policy limits are
// the employee's own group's, and the duplicate checks look across everyone
// at the client. What comes out is stored on the line for finance to see.
// ─────────────────────────────────────────────────────────────────────────────

export interface ItemFacts {
  itemId: string | null
  // The trip it belongs to, if any: its bookings give the trip checks their
  // dates, flights and states.
  tripId?: string | null
  clientId: string
  employeeId: string
  category: string
  merchant: string | null
  date: string
  amount: number // rupees
  hasReceipt: boolean
  noReceiptReason: string | null
  gstin: string | null
  invoiceNo: string | null
  taxable: number | null
  cgst: number | null
  sgst: number | null
  igst: number | null
  cess: number | null
  receipt: { id: string; sha256: string; phash: string | null; evidence: unknown; quality?: unknown } | null
  // From the reading, when there was one: time on the bill, the state named
  // in its address.
  billTime: string | null
  stateOnBill: string | null
  // The bill's lines as read and the employee's answers about alcohol on it.
  billLines?: ReceiptLine[] | null
  billSource?: 'pdf' | 'ocr'
  alcoholAnswers?: AlcoholAnswer[]
  foreignBill?: boolean
}

export interface Assessment {
  verdict: Verdict
  policyFlags: PolicyFlag[]
  checks: CheckResult[]
  risk: RiskSignal[]
  riskLevel: 'ok' | 'warn' | 'bad'
  alcohol: AlcoholRecord | null
}

// The employee's expense limits: numbers only, from their policy group.
// No group or no expense rules means no limits (the company's receipt and age
// rules still apply).
export async function expenseLimits(db: Queryable, employeeId: string): Promise<ExpenseLimits> {
  const resolved = await resolveEffectivePolicy(db, employeeId, 'expense')
  if (!resolved.ok) return {}
  const out: ExpenseLimits = {}
  for (const [k, v] of Object.entries(resolved.limits)) if (typeof v === 'number') out[k] = v
  return out
}

const paise = (n: number | null) => (n === null ? null : toPaise(n))

export async function assessItem(db: Queryable, f: ItemFacts, today: string): Promise<Assessment> {
  const settings = await expenses.clientExpenseSettings(db, f.clientId)
  const [limits, spent, candidates, phashes, tripBookings, usual] = await Promise.all([
    expenseLimits(db, f.employeeId),
    expenses.spentInCategory(db, f.clientId, f.employeeId, f.category, f.date, f.itemId),
    expenses.priorCandidates(db, f.clientId, {
      excludeId: f.itemId, sha256: f.receipt?.sha256 ?? null, gstin: f.gstin, invoiceNoNorm: normaliseInvoiceNo(f.invoiceNo),
      date: f.date, amount: f.amount, employeeId: f.employeeId,
    }),
    f.receipt?.phash ? expenses.recentPhashes(db, f.clientId, f.receipt.id) : Promise.resolve([]),
    f.tripId ? expenses.tripBookingsForChecks(db, f.clientId, f.tripId) : Promise.resolve([]),
    expenses.usualInCategory(db, f.clientId, f.employeeId, f.category, f.itemId),
  ])
  const terms = tripBookings.length ? await expenses.airportTerms(db, airportCodes(tripBookings)) : []
  const stateOfAirport = new Map(terms.map(t => [t.code, stateFromTerms(t.terms_search)]))
  const trip = tripContext(tripBookings, code => stateOfAirport.get(code) ?? null)

  const policy = checkExpense(
    {
      category: f.category, amount: toPaise(f.amount), date: f.date, hasReceipt: f.hasReceipt,
      noReceiptReason: f.noReceiptReason, sameMonth: toPaise(Number(spent.month)),
    },
    limits,
    { receiptRequiredAbove: toPaise(Number(settings?.expense_receipt_required_above ?? 500)), maxAgeDays: settings?.expense_max_age_days ?? 60, today },
  )

  const checks = checkFigures(
    { total: toPaise(f.amount), taxable: paise(f.taxable), cgst: paise(f.cgst), sgst: paise(f.sgst), igst: paise(f.igst), cess: paise(f.cess) },
    { gstin: f.gstin, stateOnBill: f.stateOnBill, date: f.date, today, maxAgeDays: null },
  )

  // A perceptual match found in code; its expense joins the candidates.
  const similar = f.receipt?.phash
    ? phashes.filter(p => p.item_id && hammingHex(p.phash, f.receipt!.phash as string) <= SAME_IMAGE_BITS).map(p => p.item_id as string)
    : []
  const extra = similar.length
    ? (await Promise.all(similar.filter(id => !candidates.some(c => c.id === id)).map(id => expenses.priorById(db, f.clientId, id)))).filter(
        (p): p is expenses.PriorRow => !!p,
      )
    : []

  const prior: PriorItem[] = [...candidates, ...extra].map(p => ({
    id: p.id, claimNo: p.claim_no, rejected: p.rejected, employeeId: p.employee_id, merchant: p.merchant, date: p.expense_date,
    amount: toPaise(Number(p.amount)), category: p.category_code, gstin: p.vendor_gstin, invoiceNo: p.invoice_no,
    sha256: p.sha256, phash: p.phash, hasReceipt: p.has_receipt,
  }))

  const capKey = limits[`expense_${f.category}_item`]
  const risk = riskSignals({
    item: {
      employeeId: f.employeeId, merchant: f.merchant, date: f.date, time: f.billTime, amount: toPaise(f.amount), category: f.category,
      gstin: f.gstin, invoiceNo: f.invoiceNo, sha256: f.receipt?.sha256 ?? null, phash: f.receipt?.phash ?? null, hasReceipt: f.hasReceipt,
    },
    prior,
    evidence: (f.receipt?.evidence as FileEvidence | null) ?? null,
    checks,
    stateOnBill: f.stateOnBill,
    capPerItem: typeof capKey === 'number' ? toPaise(capKey) : null,
    trip,
    usual: usual.median !== null ? { median: toPaise(usual.median), count: usual.count } : null,
    receiptThreshold: toPaise(Number(settings?.expense_receipt_required_above ?? 500)),
  })

  // The photo gate's findings (stored with the receipt at upload): a receipt
  // cut off, blurred, dark or glared is worth finance's look.
  const q = f.receipt?.quality as { cutOff?: string[] | null; sharp?: boolean; tooDark?: boolean; glare?: boolean } | null | undefined
  if (q) {
    const problems = [
      q.cutOff?.length ? `runs off the picture at the ${q.cutOff.join(' and ')}` : null,
      q.sharp === false ? 'blurred' : null,
      q.tooDark ? 'too dark' : null,
      q.glare ? 'glare on the text' : null,
    ].filter(Boolean)
    if (problems.length) risk.push({ code: 'incomplete_receipt', level: 'warn', message: `Incomplete or unclear photo: ${problems.join(', ')}.` })
  }

  // Alcohol on the bill, against the band's rule (expense_alcohol): found
  // again here on the lines read, never taken from the browser's word.
  const alcohol = f.billLines?.length
    ? assessAlcohol({
        lines: f.billLines, source: f.billSource ?? 'ocr', rule: alcoholRule(limits.expense_alcohol), category: f.category,
        answers: f.alcoholAnswers ?? [], amount: toPaise(f.amount), foreignBill: !!f.foreignBill,
      })
    : { record: null, flags: [] }
  const flags = [...policy.flags, ...alcohol.flags]
  const verdict: Verdict = flags.some(x => x.verdict === 'red') ? 'red' : flags.length ? 'amber' : 'green'

  return { verdict, policyFlags: flags, checks, risk, riskLevel: riskLevel(risk), alcohol: alcohol.record }
}
