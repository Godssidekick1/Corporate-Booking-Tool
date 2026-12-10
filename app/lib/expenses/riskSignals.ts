import type { Paise } from './money'
import type { CheckResult } from './receiptChecks'
import { normaliseInvoiceNo } from './receiptChecks'
import { hammingHex, SAME_IMAGE_BITS } from './imageHash'

// ── Duplicate and fake-receipt signals ───────────────────────────────────────
// No image check can prove a receipt is genuine: an AI-made bill can have
// correct arithmetic and a real GSTIN. So this module gathers EVIDENCE, each
// piece with its reason, and finance decides. Nothing here rejects anything.
//
// The layers, strongest first:
//   1. duplicates, against every earlier expense at the client (hard facts);
//   2. the file's own history (an editor or an AI generator named in it);
//   3. the bill's figures (checks that failed);
//   4. context we already hold: the trip's dates, places and flights;
//   5. behaviour: amounts unusual for this person, patterns over time.
// ─────────────────────────────────────────────────────────────────────────────

export interface ItemFacts {
  employeeId: string
  merchant: string | null
  date: string | null // yyyy-mm-dd
  time?: string | null // HH:MM, from the bill
  amount: Paise
  category: string
  gstin: string | null
  invoiceNo: string | null
  sha256: string | null
  phash: string | null
  hasReceipt: boolean
}

export interface PriorItem extends ItemFacts {
  id: string
  claimNo: string | null
  rejected: boolean
}

export interface FileEvidence {
  kind: 'image' | 'pdf'
  software?: string | null // EXIF Software
  producer?: string | null // PDF Producer
  creator?: string | null // PDF Creator
  cameraMake?: string | null
  capturedAt?: string | null // yyyy-mm-dd
  modifiedAfterCreation?: boolean
  revisions?: number
  aiGenerated?: boolean // a C2PA manifest says so
  aiGenerator?: string | null
  screenshot?: boolean
}

export interface TripFlight {
  departsAt: string // yyyy-mm-ddTHH:MM, local time
  fromState: string | null
  label: string // "BLR → DEL 21:30"
}

// Built from the trip's bookings (app/lib/expenses/tripContext.ts).
export interface TripContext {
  startDate: string
  // Null when the trip doesn't fly home: the stay after a one-way flight is
  // not "outside the trip".
  endDate: string | null
  destinationState: string | null
  // Every state the trip flew to. A bill from any of them, or from a state a
  // flight left, is expected.
  visitedStates?: string[]
  flights: TripFlight[]
}

export interface RiskInput {
  item: ItemFacts
  prior: PriorItem[] // the client's earlier expenses, any employee
  evidence?: FileEvidence | null
  checks?: CheckResult[]
  stateOnBill?: string | null
  trip?: TripContext | null
  // This employee's usual amount in the category (median of approved lines).
  usual?: { median: Paise; count: number } | null
  capPerItem?: Paise | null
  receiptThreshold?: Paise | null
}

export type SignalLevel = 'ok' | 'info' | 'warn' | 'bad'

export type SignalCode =
  | 'duplicate_file' | 'duplicate_image' | 'duplicate_invoice' | 'same_bill' | 'colleague_same_bill' | 'split_bill'
  | 'ai_generated' | 'edited_file' | 'pdf_modified' | 'no_camera_data' | 'captured_before_spend' | 'captured_long_after'
  | 'figures_wrong' | 'gstin_invalid' | 'gstin_other_state'
  | 'outside_trip' | 'other_state' | 'after_flight'
  | 'unusual_amount' | 'just_under_threshold' | 'sequential_invoices' | 'incomplete_receipt'
  | 'not_seen_before'

export interface RiskSignal {
  code: SignalCode
  level: SignalLevel
  message: string
  // The earlier expense this one matches, for "open it".
  priorId?: string
}

const rupees = (p: Paise) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })
const key = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const where = (p: PriorItem) => (p.claimNo ? `in ${p.claimNo}` : 'in an earlier expense')

const EDITORS =
  /photoshop|lightroom|gimp|canva|picsart|snapseed|pixlr|affinity|paint\.net|illustrator|inkscape|ilovepdf|smallpdf|sejda|pdfescape|pdf-?xchange|foxit\s*phantom|acrobat\s*(pro|dc)|libreoffice|microsoft\s*word|google\s*docs|wps/i

function days(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000)
}

function duplicates(input: RiskInput): RiskSignal[] {
  const { item } = input
  const out: RiskSignal[] = []
  const live = input.prior.filter(p => !p.rejected)

  const sameFile = item.sha256 ? live.find(p => p.sha256 === item.sha256) : undefined
  if (sameFile) out.push({ code: 'duplicate_file', level: 'bad', message: `Same file as ${where(sameFile)}.`, priorId: sameFile.id })

  const sameImage = !sameFile && item.phash ? live.find(p => p.phash && hammingHex(p.phash, item.phash as string) <= SAME_IMAGE_BITS) : undefined
  if (sameImage) out.push({ code: 'duplicate_image', level: 'bad', message: `The same bill, photographed again, as ${where(sameImage)}.`, priorId: sameImage.id })

  const invoice = normaliseInvoiceNo(item.invoiceNo)
  const sameInvoice = item.gstin && invoice ? live.find(p => p.gstin === item.gstin && normaliseInvoiceNo(p.invoiceNo) === invoice) : undefined
  if (sameInvoice) {
    out.push({ code: 'duplicate_invoice', level: 'bad', message: `Same GSTIN and invoice number as ${where(sameInvoice)}: a GST invoice number is used once.`, priorId: sameInvoice.id })
  }

  if (item.merchant && item.date) {
    const twins = live.filter(p => key(p.merchant) === key(item.merchant) && p.date === item.date && Math.abs(p.amount - item.amount) <= 100)
    const mine = twins.find(p => p.employeeId === item.employeeId)
    const theirs = twins.find(p => p.employeeId !== item.employeeId)
    if (mine && !sameFile && !sameImage && !sameInvoice) {
      out.push({ code: 'same_bill', level: 'bad', message: `Same merchant, date and amount as ${where(mine)}.`, priorId: mine.id })
    }
    if (theirs) {
      out.push({ code: 'colleague_same_bill', level: 'warn', message: `A colleague claimed the same merchant, date and amount ${where(theirs)}: a shared bill claimed twice?`, priorId: theirs.id })
    }

    // Several bills from one place on one day, each under the cap, together over it.
    if (input.capPerItem && item.amount <= input.capPerItem) {
      const sameDay = live.filter(p => p.employeeId === item.employeeId && key(p.merchant) === key(item.merchant) && p.date === item.date && p.amount <= (input.capPerItem as Paise))
      const sum = sameDay.reduce((a, p) => a + p.amount, item.amount)
      if (sameDay.length && sum > input.capPerItem) {
        out.push({ code: 'split_bill', level: 'warn', message: `${sameDay.length + 1} bills from ${item.merchant} on one day, each under the ${rupees(input.capPerItem)} cap, ${rupees(sum)} together.` })
      }
    }
  }
  return out
}

function fileHistory(e: FileEvidence | null | undefined, item: ItemFacts): RiskSignal[] {
  if (!e) return []
  const out: RiskSignal[] = []
  if (e.aiGenerated) {
    out.push({ code: 'ai_generated', level: 'bad', message: `The file's content credentials say it was made by AI${e.aiGenerator ? ` (${e.aiGenerator})` : ''}.` })
  }
  const tool = [e.software, e.producer, e.creator].find(t => t && EDITORS.test(t))
  if (tool) {
    out.push({ code: 'edited_file', level: 'warn', message: `${e.kind === 'pdf' ? 'PDF' : 'Image'} last saved by ${tool.trim()}, an editor, not the shop's or app's own system.` })
  } else if (e.kind === 'pdf' && (e.modifiedAfterCreation || (e.revisions ?? 1) > 1)) {
    out.push({ code: 'pdf_modified', level: 'warn', message: 'The PDF was changed after it was first made.' })
  }
  if (e.kind === 'image' && !e.cameraMake && !e.screenshot) {
    // WhatsApp and many apps strip camera data, so on its own this means little.
    out.push({ code: 'no_camera_data', level: 'info', message: 'The image carries no camera details (common for forwarded photos).' })
  }
  if (e.capturedAt && item.date) {
    const gap = days(item.date, e.capturedAt)
    if (gap < -1) out.push({ code: 'captured_before_spend', level: 'warn', message: `The photo was taken on ${e.capturedAt}, before the bill's date.` })
    else if (gap > 30) out.push({ code: 'captured_long_after', level: 'info', message: `The photo was taken ${gap} days after the bill's date.` })
  }
  return out
}

function figures(checks: CheckResult[] | undefined): RiskSignal[] {
  const out: RiskSignal[] = []
  for (const c of checks ?? []) {
    if (c.ok !== false) continue
    if (c.code === 'gstin_checksum') out.push({ code: 'gstin_invalid', level: 'warn', message: c.message })
    else if (c.code === 'gstin_state') out.push({ code: 'gstin_other_state', level: 'warn', message: c.message })
    else if (['arithmetic', 'amount_in_words', 'gst_rate', 'cgst_sgst_equal', 'gst_split'].includes(c.code)) {
      out.push({ code: 'figures_wrong', level: 'warn', message: c.message })
    }
  }
  return out
}

function context(input: RiskInput): RiskSignal[] {
  const { item, trip } = input
  if (!trip || !item.date) return []
  const out: RiskSignal[] = []
  const before = days(trip.startDate, item.date) < -1
  const after = trip.endDate !== null && days(item.date, trip.endDate) < -1
  if (before || after) {
    const span = trip.endDate ? `${trip.startDate} to ${trip.endDate}` : `from ${trip.startDate}`
    out.push({ code: 'outside_trip', level: 'warn', message: `Dated ${item.date}, outside the trip (${span}).` })
  }
  const visited = trip.visitedStates ?? (trip.destinationState ? [trip.destinationState] : [])
  if (visited.length && input.stateOnBill && !visited.includes(input.stateOnBill)) {
    // A bill from home (the airport ride out) is normal; anywhere else is worth a look.
    const flewFrom = trip.flights.some(f => f.fromState === input.stateOnBill)
    if (!flewFrom) out.push({ code: 'other_state', level: 'warn', message: `The bill is from ${input.stateOnBill}; the trip went to ${visited.join(', ')}.` })
  }
  if (item.time && input.stateOnBill) {
    // Where was the traveller at the bill's time? After the last flight that
    // had left by then, they were no longer in its departure state.
    const at = `${item.date}T${item.time}`
    const left = trip.flights.filter(f => f.departsAt <= at).sort((a, b) => b.departsAt.localeCompare(a.departsAt))[0]
    if (left && left.fromState === input.stateOnBill && left.departsAt.slice(0, 10) === item.date) {
      out.push({ code: 'after_flight', level: 'warn', message: `Timed ${item.time} in ${input.stateOnBill}, but the flight ${left.label} had already left.` })
    }
  }
  return out
}

function behaviour(input: RiskInput): RiskSignal[] {
  const { item } = input
  const out: RiskSignal[] = []
  if (input.usual && input.usual.count >= 5 && item.amount >= input.usual.median * 3) {
    out.push({ code: 'unusual_amount', level: 'warn', message: `${Math.round(item.amount / input.usual.median)} times this person's usual ${item.category.toLowerCase()} (${rupees(input.usual.median)}).` })
  }
  if (input.receiptThreshold && !item.hasReceipt) {
    const t = input.receiptThreshold
    const justUnder = (a: Paise) => a < t && a >= t * 0.95
    const pattern = input.prior.filter(p => p.employeeId === item.employeeId && !p.hasReceipt && justUnder(p.amount))
    if (justUnder(item.amount) && pattern.length >= 2) {
      out.push({ code: 'just_under_threshold', level: 'warn', message: `${pattern.length + 1} expenses without a receipt just under the ${rupees(t)} receipt limit.` })
    }
  }
  // Invoice numbers from one seller that run in sequence across weeks: one bill pad.
  const n = Number(normaliseInvoiceNo(item.invoiceNo)?.match(/(\d+)$/)?.[1])
  if (item.gstin && Number.isFinite(n) && item.date) {
    const close = input.prior.filter(p => {
      const m = Number(normaliseInvoiceNo(p.invoiceNo)?.match(/(\d+)$/)?.[1])
      return p.employeeId === item.employeeId && p.gstin === item.gstin && Number.isFinite(m) && m !== n && Math.abs(m - n) <= 3 && p.date && Math.abs(days(p.date, item.date as string)) >= 7
    })
    if (close.length) out.push({ code: 'sequential_invoices', level: 'warn', message: 'Invoice numbers from this seller run in sequence across different weeks, as if from one bill pad.' })
  }
  return out
}

export function riskSignals(input: RiskInput): RiskSignal[] {
  const signals = [...duplicates(input), ...fileHistory(input.evidence, input.item), ...figures(input.checks), ...context(input), ...behaviour(input)]
  if (!signals.some(s => s.code.startsWith('duplicate') || s.code === 'same_bill')) {
    signals.push({ code: 'not_seen_before', level: 'ok', message: 'Not claimed before by anyone at the company.' })
  }
  return signals
}

// The summary chip finance sees first. Information-only signals never raise it.
export function riskLevel(signals: RiskSignal[]): 'ok' | 'warn' | 'bad' {
  if (signals.some(s => s.level === 'bad')) return 'bad'
  if (signals.some(s => s.level === 'warn')) return 'warn'
  return 'ok'
}
