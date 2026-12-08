import type { Paise } from './money'
import { toPaise } from './money'
import type { AlcoholFlagCode } from './alcohol'

// ── Checking an expense against its policy ───────────────────────────────────
// The limits come from the employee's policy group (travel_type 'expense',
// keys in app/lib/policy/fields.ts). Outcomes use the flight labels:
//
//   green  within every limit
//   amber  over a limit but within the group's grace: needs approval
//   red    beyond the grace, or a receipt missing above the limit, or older
//          than the company allows: out of policy
//
// Never a block. The flags travel to the approver with their reasons, and the
// claim takes its worst line.
// ─────────────────────────────────────────────────────────────────────────────

export type Verdict = 'green' | 'amber' | 'red'

// Limits as stored: rupees, keyed by limit_key; absent = not set.
export type ExpenseLimits = Record<string, number | null | undefined>

export interface ExpenseToCheck {
  category: string
  amount: Paise
  date: string // yyyy-mm-dd
  hasReceipt: boolean
  noReceiptReason?: string | null
  // The employee's other expenses in the same category, not rejected, for
  // the day and month limits (this one excluded).
  sameMonth: Paise
}

export interface CompanyRules {
  receiptRequiredAbove: Paise // the company's own limit
  maxAgeDays: number
  today: string
}

// The alcohol flags come from app/lib/expenses/alcohol.ts, added on the server.
export type PolicyFlagCode = 'over_item' | 'over_month' | 'no_receipt' | 'too_old' | AlcoholFlagCode

export interface PolicyFlag {
  code: PolicyFlagCode
  verdict: Verdict
  message: string
}

const rupees = (p: Paise) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })

function graceLimit(cap: Paise, limits: ExpenseLimits): Paise {
  const grace = limits.expense_grace ?? 0
  if (!grace) return cap
  // Unit 0 = % of the limit, 1 = rupees (GRACE_UNIT_OPTIONS).
  return limits.expense_grace_unit === 1 ? cap + toPaise(grace) : Math.round(cap * (1 + grace / 100))
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000)
}

export function checkExpense(e: ExpenseToCheck, limits: ExpenseLimits, company: CompanyRules): { verdict: Verdict; flags: PolicyFlag[] } {
  const flags: PolicyFlag[] = []
  const caps: [PolicyFlagCode, string, Paise, string][] = [
    ['over_item', `expense_${e.category}_item`, e.amount, 'per expense'],
    ['over_month', `expense_${e.category}_month`, e.sameMonth + e.amount, 'a month'],
  ]
  for (const [code, key, spent, per] of caps) {
    const set = limits[key]
    if (set === null || set === undefined) continue
    const cap = toPaise(set)
    if (spent <= cap) continue
    const grace = graceLimit(cap, limits)
    const within = spent <= grace
    flags.push({
      code,
      verdict: within ? 'amber' : 'red',
      message: within
        ? `${rupees(spent)} is over the ${rupees(cap)} limit ${per}, within the grace: needs approval.`
        : `${rupees(spent)} is over the ${rupees(cap)} limit ${per}${grace > cap ? ` and its ${rupees(grace)} grace` : ''}: out of policy.`,
    })
  }

  const receiptAbove = limits.expense_receipt_above
  const threshold = receiptAbove === null || receiptAbove === undefined ? company.receiptRequiredAbove : toPaise(receiptAbove)
  if (!e.hasReceipt && e.amount > threshold) {
    flags.push({
      code: 'no_receipt',
      verdict: 'red',
      message: `No receipt for ${rupees(e.amount)}; one is needed above ${rupees(threshold)}.${e.noReceiptReason ? ` Reason given: “${e.noReceiptReason}”.` : ''}`,
    })
  }

  const age = daysBetween(e.date, company.today)
  if (age > company.maxAgeDays) {
    flags.push({ code: 'too_old', verdict: 'red', message: `${age} days old; expenses can be claimed for ${company.maxAgeDays} days.` })
  }

  const verdict: Verdict = flags.some(f => f.verdict === 'red') ? 'red' : flags.length ? 'amber' : 'green'
  return { verdict, flags }
}

// A claim is as good as its worst line.
export function worstVerdict(verdicts: Verdict[]): Verdict {
  return verdicts.includes('red') ? 'red' : verdicts.includes('amber') ? 'amber' : 'green'
}
