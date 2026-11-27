// ── Expense categories ───────────────────────────────────────────────────────
// The default categories every client starts with. Their codes are fixed:
// policy limits are keyed by them (app/lib/policy/fields.ts), and a client's
// own row in client_expense_categories only adds a GL code or switches one off.
// A client's own categories use codes starting 'own_' and have no band limits.
// ─────────────────────────────────────────────────────────────────────────────

export interface ExpenseCategory {
  code: string
  name: string
  icon: 'cab' | 'meal' | 'cheers' | 'parking' | 'fuel' | 'phone' | 'box' | 'clip' | 'dots'
  hint: string
}

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  { code: 'conveyance', name: 'Local conveyance', icon: 'cab', hint: 'Taxi, auto, metro, cab apps' },
  { code: 'meals', name: 'Meals', icon: 'meal', hint: 'Your own meals while working' },
  { code: 'entertainment', name: 'Client entertainment', icon: 'cheers', hint: 'Meals or events with clients' },
  { code: 'parking', name: 'Parking & tolls', icon: 'parking', hint: 'Parking, FASTag, tolls' },
  { code: 'fuel', name: 'Fuel', icon: 'fuel', hint: 'Fuel for your own vehicle on work' },
  { code: 'phone', name: 'Internet & phone', icon: 'phone', hint: 'Data packs, Wi-Fi, phone bills' },
  { code: 'courier', name: 'Courier & postage', icon: 'box', hint: 'Couriers, speed post' },
  { code: 'office', name: 'Office supplies', icon: 'clip', hint: 'Stationery, printing, small items' },
  { code: 'other', name: 'Other', icon: 'dots', hint: 'Anything else, with a description' },
]

export const DEFAULT_CATEGORY_CODES = EXPENSE_CATEGORIES.map(c => c.code)

export function isDefaultCategory(code: string): boolean {
  return DEFAULT_CATEGORY_CODES.includes(code)
}

// ── Suggesting a category ────────────────────────────────────────────────────
// The "category model": plain keyword rules on the merchant and the receipt's
// text, then what this client's finance approved before for the same merchant
// (learned: merchant → category counts). A suggestion only; the employee picks.
const RULES: [RegExp, string][] = [
  [/\b(uber|ola|rapido|meru|blusmart|namma\s*yatri|metro|auto\s*rickshaw|taxi|cab)\b/, 'conveyance'],
  [/\b(fastag|toll|parking|nhai)\b/, 'parking'],
  [/\b(indian\s*oil|iocl?|bharat\s*petroleum|bpcl|hindustan\s*petroleum|hpcl|shell|petrol|diesel|fuel|filling\s*station)\b/, 'fuel'],
  [/\b(airtel|jio|vodafone|vi\s*postpaid|bsnl|act\s*fibernet|broadband|recharge|data\s*pack)\b/, 'phone'],
  [/\b(blue\s*dart|dtdc|delhivery|india\s*post|speed\s*post|courier|fedex|dhl)\b/, 'courier'],
  [/\b(stationer|xerox|printing|office\s*supplies|staples)\b/, 'office'],
  [/\b(brewpub|brewery|\bbar\b|lounge|pub)\b/, 'entertainment'],
  [/\b(swiggy|zomato|restaurant|cafe|café|coffee|dhaba|bakery|kitchen|bistro|food|meal|starbucks|mcdonald|domino|kfc|haldiram)\b/, 'meals'],
]

export function suggestCategory(
  merchant: string | null,
  text: string,
  learned?: Record<string, Record<string, number>>,
): { code: string; why: 'learned' | 'keywords' } | null {
  const key = (merchant ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const seen = key ? learned?.[key] : undefined
  if (seen) {
    const [best, count] = Object.entries(seen).sort((a, b) => b[1] - a[1])[0] ?? []
    // Two or more approved lines agreeing outrank the keyword rules.
    if (best && (count ?? 0) >= 2) return { code: best, why: 'learned' }
  }
  const haystack = `${merchant ?? ''}\n${text}`.toLowerCase()
  const rule = RULES.find(([re]) => re.test(haystack))
  return rule ? { code: rule[1], why: 'keywords' } : null
}
