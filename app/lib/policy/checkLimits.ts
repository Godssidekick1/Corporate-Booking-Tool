import { CATEGORIES, FIELD_BY_KEY, LIMIT_ORDER, type FieldDef } from './fields'

// ── Is a policy group's set of limits possible? ──────────────────────────────
// A TMC saved Expenses › Other as ₹10,000 per expense, ₹0 per day and ₹200 per
// month (2026-12-08; per day has since gone): each value fine alone, together
// impossible. This finds
// such sets before they are saved. The editor shows the problems in their
// sections and holds the save; the save route refuses them too, since the
// browser is not the only way in.
//
//   values      a number field is not negative; a whole-number field (days,
//               stars, bags) is whole; a grace counted as a % of the cap is
//               at most 100; a tier is one of its field's choices
//   order       limits declared in LIMIT_ORDER (fields.ts) rise: per expense
//               ≤ per month, among the ones set
//   zeros       ₹0 in such a group means nothing may be claimed there, a
//               fair way to rule a category out for a band, but then the
//               others must be 0 too (or empty), or they can never be used
//
// Empty means "no limit" and is never a problem. Pure: no I/O.
// ─────────────────────────────────────────────────────────────────────────────

export type LimitValue = number | boolean | string[] | null | undefined

export interface LimitProblem {
  keys: string[] // the fields at fault, to outline
  section?: string // the policy section they sit in
  message: string
}

const SECTION_OF: Record<string, string> = Object.fromEntries(CATEGORIES.flatMap(c => c.fields.map(f => [f.key, c.label])))

// A grace and the field saying how it is counted (tier 0 = % of the cap).
const GRACES: [grace: string, unit: string][] = [
  ['fare_grace', 'fare_grace_unit'],
  ['expense_grace', 'expense_grace_unit'],
]

const isNumber = (v: LimitValue): v is number => typeof v === 'number' && Number.isFinite(v)

function shown(f: FieldDef, v: number): string {
  const n = v.toLocaleString('en-IN', { maximumFractionDigits: 2 })
  if (f.unit === '₹') return `₹${n}`
  return f.unit ? `${n} ${f.unit}` : n
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export function checkLimits(values: Record<string, LimitValue>): LimitProblem[] {
  const problems: LimitProblem[] = []
  const bad = new Set<string>()
  const add = (keys: string[], message: string) => {
    keys.forEach(k => bad.add(k))
    problems.push({ keys, section: SECTION_OF[keys[0]], message })
  }

  // ── Each value on its own ──────────────────────────────────────────────────
  for (const [key, v] of Object.entries(values)) {
    const f = FIELD_BY_KEY[key]
    if (!f || v === null || v === undefined) continue
    const where = SECTION_OF[key] ? `${SECTION_OF[key]}: ` : ''
    if (f.kind === 'numeric') {
      if (!isNumber(v)) add([key], `${where}${f.label} should be a number.`)
      else if (v < 0) add([key], `${where}${f.label} can't be negative.`)
      else if (f.wholeNumber && !Number.isInteger(v)) add([key], `${where}${f.label} should be a whole number.`)
    } else if (f.kind === 'tier') {
      if (!(f.options ?? []).some(o => o.value === v)) add([key], `${where}${f.label} is not one of its choices. Pick one again.`)
    }
  }

  for (const [grace, unit] of GRACES) {
    const g = values[grace]
    const asPercent = values[unit] === null || values[unit] === undefined || values[unit] === 0
    if (isNumber(g) && asPercent && g > 100 && !bad.has(grace)) {
      add([grace], `${SECTION_OF[grace]}: a grace of ${g}% of the cap is more than the cap itself. Use at most 100%, or count the grace in ₹.`)
    }
  }

  // ── Limits that must rise ──────────────────────────────────────────────────
  for (const group of LIMIT_ORDER) {
    const set = group.keys.filter(k => isNumber(values[k]))
    if (set.length < 2 || set.some(k => bad.has(k))) continue
    const value = (k: string) => values[k] as number
    const label = (k: string) => lowerFirst(FIELD_BY_KEY[k]?.label ?? k)
    const text = (k: string) => `${label(k)} ${shown(FIELD_BY_KEY[k], value(k))}`

    const zeros = set.filter(k => value(k) === 0)
    if (zeros.length && zeros.length < set.length) {
      const others = set.filter(k => value(k) !== 0)
      add(set, `${group.section}: ${zeros.map(label).join(' and ')} ${zeros.length === 1 ? 'is' : 'are'} ₹0, which means nothing can be claimed ` +
        `in this category, so ${others.map(text).join(' and ')} can never be used. To rule the category out for this band, ` +
        `set ${set.length === 2 ? 'both' : 'each limit'} to 0; for no limit, leave a field empty.`)
      continue
    }

    const wrong: string[] = []
    for (let i = 0; i + 1 < set.length; i++) {
      const [a, b] = [set[i], set[i + 1]]
      if (value(a) > value(b)) wrong.push(`${text(a)} is more than ${text(b)}`)
    }
    if (wrong.length) {
      add(set, `${group.section}: ${wrong.join('; ')}. A limit for a longer period can't be lower than one for a shorter period. ` +
        'Lower the first, or raise the second.')
    }
  }

  return problems
}
