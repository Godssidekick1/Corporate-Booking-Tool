import { lastAmountOnLine, parseAmountToken, type Paise } from './money'
import type { ReceiptLine } from './receiptParser'

// ── Alcohol on a bill ────────────────────────────────────────────────────────
// Many companies don't pay back alcohol (user, 2026-12-08). Each band's
// expense policy says which: reimbursable, only for client entertainment, or
// never (expense_alcohol, app/lib/policy/fields.ts). When it isn't, the
// alcohol on a bill comes out of what is claimed, with its tax and its share
// of the service charge and discount, and the employee sees which lines and
// why. They can appeal a line ("this isn't alcohol"); the claim's approver
// decides.
//
// Pure, so the browser (to show it) and the server (to check it: the browser
// is never trusted) run the very same code on the same lines.
//
// THE SAME RULE AS THE RECEIPT READER: nothing is taken away on a guess.
// Two independent kinds of evidence are weighed:
//
//   the words   a drink or a brand ("Kingfisher", "whisky"), a drinks measure
//               ("60 ml", "large peg"), the bar section of the bill ("BAR",
//               "BOT No."), with words that cancel them ("virgin", "mocktail",
//               "beer-battered", "rum & raisin")
//   the tax     alcohol is outside GST in India and carries state VAT, so a
//               VAT line on a restaurant bill is alcohol's own tax, and the
//               amount it was charged on says how much alcohol there was
//
//   certain     the words and the tax (or the section) agree: taken out
//   likely      one kind only: the employee is asked to confirm each line
//
// A line the employee says isn't alcohol stays in the claim, marked for
// the approver with their note.
// ─────────────────────────────────────────────────────────────────────────────

export type AlcoholRule = 'allowed' | 'entertainment_only' | 'never'

// expense_alcohol as stored (tier values, ALCOHOL_OPTIONS). Not set: allowed,
// so nothing changes for a company until its TMC decides.
export function alcoholRule(value: number | null | undefined): AlcoholRule {
  return value === 2 ? 'never' : value === 1 ? 'entertainment_only' : 'allowed'
}

// Does the rule take alcohol out of an expense of this category?
export function alcoholExcluded(rule: AlcoholRule, category: string): boolean {
  return rule === 'never' || (rule === 'entertainment_only' && category !== 'entertainment')
}

export const ALCOHOL_RULE_TEXT: Record<AlcoholRule, string> = {
  allowed: 'Alcohol is reimbursable.',
  entertainment_only: 'Alcohol is reimbursed only for client entertainment.',
  never: "Alcohol isn't reimbursed.",
}

// ── The bill's items and figures ─────────────────────────────────────────────
export interface BillItem {
  line: number // index into the lines
  name: string
  amount: Paise
  section: 'bar' | 'food' | null
}

export interface BillFacts {
  items: BillItem[]
  itemsTotal: Paise // the printed subtotal, else the items added up
  subtotal: Paise | null
  service: Paise
  discount: Paise // positive
  gst: Paise
  vat: Paise
  vatRate: number | null // percent
  vatBase: Paise | null // what the VAT was charged on (vat / rate)
  vatLine: number | null
  roundOff: Paise
  total: Paise | null
  // The items add up to the subtotal (or with the charges, to the total): the
  // amounts were read right.
  itemsAddUp: boolean
  barSignals: string[] // "BOT No." / a liquor licence / a bar total, in words
}

const ALC_SECTION = /^\W*(bar|bar\s*menu|liquor|liquors|beers?|wines?|spirits|whisk(e)?ys?|vodkas?|rums?|gins?|cocktails?|alcoholic\s*beverages?|imfl|bar\s*items?|liquor\s*items?)\W*$/
const FOOD_SECTION = /^\W*(food|kitchen|starters?|appeti[sz]ers?|main\s*course|mains|desserts?|soups?|salads?|breads?|rice|beverages|soft\s*drinks|mocktails?|non[\s-]?alcoholic.*|hot\s*beverages?)\W*$/
const SECTION_TOTAL = /(bar|liquor|beverages?\s*\(?\s*alc\w*\)?|wines?|beers?|spirits|food|kitchen)\s*(sub\s*-?\s*)?(total|amount|amt)\b/
const BAR_TOTAL = /^(bar|liquor|beverages?\s*\(?\s*alc|wines?|beers?|spirits)/
const HEADER = /\b(item|items|description|particulars|qty|quantity)\b/
const META = /gstin|fssai|\bph(one)?\b|\btel\b|\bmob|\bdate\b|\btime\b|\btable\b|\btbl\b|\bcovers?\b|\bpax\b|\bk\.?o\.?t\b|\bb\.?o\.?t\b|bill\s*(no|#)|invoice|steward|waiter|captain|cashier|\bserver\b|\bguest\b|order\s*(no|#)|\bcin\b|www\.|e-?mail/
const VAT_ITEM = /\bvat\s*-?\s*69\b/ // a whisky, not the tax
const END = /sub\s*-?\s*total|\btotal\b|service\s*(charge|chg|chrg|tax|fee)|\bs\.?\s*c\.?\s*[@(%]|discount|\bdisc\b|\bvat\b|\b(c|s|i|ut)\s*gst\b|\bgst\b|\bcess\b|round\s*(ed)?\s*off|rounding|net\s*amount|amount\s*payable|taxable/
const BOT = /\bb\.?\s?o\.?\s?t\.?\s*(no|#|:|\d)/
const LICENCE = /\bfl\s*-?\s*(iii|ii|iv|i|\d)\b|liquor\s*licen[cs]e|bar\s*licen[cs]e|excise\s*licen[cs]e|\bimfl\b/

const lower = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
const amountOn = (text: string) => lastAmountOnLine(text)?.paise ?? null
const letters = (s: string) => s.replace(/[^a-z]/gi, '').length

// An item's amount: a PIN code (6 digits, no decimals) is not one.
function itemAmount(text: string): Paise | null {
  const tokens = text.trim().split(/\s+/)
  const last = tokens[tokens.length - 1] ?? ''
  if (/^\d{6,}$/.test(last.replace(/[^\d]/g, '')) && !/[.,]/.test(last)) return null
  const a = amountOn(text)
  return a !== null && a > 0 ? a : null
}

// "2 x Paneer Tikka 1 320.00 640.00" → "Paneer Tikka".
function itemName(text: string): string {
  const tokens = text.trim().split(/\s+/)
  while (tokens.length > 1 && (parseAmountToken(tokens[tokens.length - 1]) || /^[x×*@]$/i.test(tokens[tokens.length - 1]))) tokens.pop()
  return tokens.join(' ').replace(/^\d{1,2}\s*[x×*]\s*/i, '').replace(/^[\s\-–.:#*]+|[\s\-–.:#*]+$/g, '').trim()
}

export function readBill(lines: ReceiptLine[]): BillFacts {
  const texts = lines.map(l => lower(l.text))
  const isEnd = (t: string) => !VAT_ITEM.test(t) && !SECTION_TOTAL.test(t) && END.test(t)
  const firstEnd = texts.findIndex(isEnd)
  const stop = firstEnd >= 0 ? firstEnd : texts.length

  // Where the items start: after the column header, else after the last
  // line of bill details (table, KOT, date) above the first total.
  let start = 0
  for (let i = 0; i < stop; i++) if (HEADER.test(texts[i]) && !itemAmount(texts[i])) start = i + 1
  if (start === 0) for (let i = 0; i < stop; i++) if (META.test(texts[i])) start = i + 1

  const barSignals: string[] = []
  if (texts.some(t => BOT.test(t))) barSignals.push('a bar order (BOT) on the bill')
  if (texts.some(t => LICENCE.test(t))) barSignals.push('a liquor licence on the bill')

  const items: BillItem[] = []
  let section: BillItem['section'] = null
  for (let i = start; i < stop; i++) {
    const t = texts[i]
    if (ALC_SECTION.test(t) || (BOT.test(t) && !itemAmount(t))) { section = 'bar'; continue }
    if (FOOD_SECTION.test(t) || (/\bk\.?\s?o\.?\s?t\b/.test(t) && !itemAmount(t))) { section = 'food'; continue }
    if (SECTION_TOTAL.test(t)) {
      const a = amountOn(t)
      if (a && BAR_TOTAL.test(t)) barSignals.push(`a bar total of ${rupees(a)}`)
      continue
    }
    if (META.test(t) && !VAT_ITEM.test(t)) continue
    const at = i
    let amount = itemAmount(lines[i].text)
    let name = amount ? itemName(lines[i].text) : ''
    // The name on one line, its figures alone on the next.
    if (!amount && letters(t) >= 3 && i + 1 < stop && letters(texts[i + 1]) < 2) {
      const next = itemAmount(lines[i + 1].text)
      if (next) { amount = next; name = itemName(lines[i].text); i++ }
    }
    if (!amount || letters(name) < 2) continue
    items.push({ line: at, name, amount, section })
  }

  // The figures below the items.
  let subtotal: Paise | null = null
  let service = 0, discount = 0, gst = 0, vat = 0, roundOff = 0
  let vatRate: number | null = null
  let vatLine: number | null = null
  const totals: Paise[] = []
  for (let i = stop; i < texts.length; i++) {
    const t = texts[i]
    const a = amountOn(lines[i].text)
    if (a === null) continue
    if (SECTION_TOTAL.test(t)) {
      if (BAR_TOTAL.test(t)) barSignals.push(`a bar total of ${rupees(Math.abs(a))}`)
      continue
    }
    if (/sub\s*-?\s*total|gross\s*(amount|total)|item\s*total/.test(t)) { subtotal ??= Math.abs(a); continue }
    if (/round\s*(ed)?\s*off|rounding/.test(t)) { roundOff += a; continue }
    if (/discount|\bdisc\b|\bless\b|coupon|promo|offer/.test(t)) { discount += Math.abs(a); continue }
    if (/service\s*(charge|chg|chrg|fee)|\bs\.?\s*c\.?\s*[@(%]/.test(t) && !/gst|tax\s*on/.test(t)) { service += Math.abs(a); continue }
    if (/\bvat\b/.test(t) && !VAT_ITEM.test(t) && !/gst/.test(t)) {
      vat += Math.abs(a)
      vatLine ??= i
      const rate = t.match(/(\d{1,2}(?:\.\d{1,2})?)\s*%/)
      if (rate) vatRate = Number(rate[1])
      continue
    }
    if (/total\s*(tax|gst)|gst\s*total/.test(t)) continue
    if (/\b(c|s|i|ut)\s*gst\b|\bgst\b|\bcess\b/.test(t)) { gst += Math.abs(a); continue }
    if (/total|payable|net\s*amount|bill\s*amount|amount\s*due/.test(t) && !/total\s*(qty|quantity|items?|discount|saving)/.test(t)) totals.push(a)
  }
  const total = totals.length ? Math.max(...totals) : null
  const sum = items.reduce((s, i) => s + i.amount, 0)
  const tol = 100 + items.length * 2
  const itemsAddUp = items.length > 0 && (
    subtotal !== null ? Math.abs(sum - subtotal) <= tol
      : total !== null ? Math.abs(sum - discount + service + gst + vat + roundOff - total) <= tol + 100
        : false)
  const vatBase = vat > 0 && vatRate ? Math.round((vat * 100) / vatRate) : null

  return {
    items, itemsTotal: subtotal ?? sum, subtotal, service, discount, gst, vat, vatRate, vatBase, vatLine, roundOff, total, itemsAddUp,
    barSignals: [...new Set(barSignals)],
  }
}

// ── The words ────────────────────────────────────────────────────────────────
// Unambiguous drinks. Matched as whole words, so "gin" is not "ginger" and
// "rum" is not "rumali roti".
const DRINKS = [
  'beer', 'beers', 'lager', 'stout', 'ale', 'ales', 'ipa', 'pilsner', 'hefeweizen', 'witbier', 'weissbier', 'craft beer', 'draught beer', 'draft beer',
  'whisky', 'whiskey', 'whiskies', 'scotch', 'bourbon', 'single malt', 'malt whisky', 'vodka', 'rum', 'gin', 'tequila', 'mezcal', 'brandy', 'cognac',
  'wine', 'wines', 'champagne', 'prosecco', 'sangria', 'cocktail', 'cocktails', 'martini', 'margarita', 'mojito', 'cosmopolitan', 'daiquiri',
  'negroni', 'mimosa', 'spritz', 'liqueur', 'sake', 'soju', 'cider', 'breezer', 'imfl', 'liquor', 'alcohol', 'alcoholic',
  'long island', 'liit', 'bloody mary', 'cuba libre', 'pina colada', 'whiskey sour', 'whisky sour', 'old fashioned', 'irish coffee', 'hot toddy',
  'gin and tonic', 'g&t', 'rum and coke', 'tom collins', 'jagerbomb',
  'shiraz', 'cabernet', 'merlot', 'chardonnay', 'sauvignon', 'pinot', 'chenin', 'zinfandel', 'riesling', 'moscato', 'malbec', 'tempranillo',
]

// Brands sold in India. One-word brands of seven letters or more also match
// with one character misread ("Kingfsher", "Budwiser"), except those one
// letter away from food or a common word ("Chivas"/"chives").
const BRANDS = [
  'kingfisher', 'budweiser', 'heineken', 'tuborg', 'carlsberg', 'corona', 'hoegaarden', 'bira', 'simba', 'haywards', 'kotsberg', 'fosters',
  "foster's", 'stella artois', 'asahi', 'erdinger', 'paulaner', 'leffe', 'duvel', 'guinness', 'white owl', 'knock out', 'bud light', 'bud magnum',
  'kf premium', 'kf ultra', 'kf strong', 'kf blue', 'kf prm', 'kf strng',
  'smirnoff', 'absolut', 'ketel one', 'belvedere', 'grey goose', 'magic moments', 'romanov',
  'bacardi', 'old monk', 'captain morgan', 'malibu', 'hennessy', 'martell', 'remy martin', 'mansion house',
  'glenfiddich', 'glenlivet', 'glenmorangie', 'macallan', 'laphroaig', 'talisker', 'lagavulin', 'jameson', 'ballantines', "ballantine's", 'chivas',
  'chivas regal', 'dewars', "dewar's", 'johnnie walker', 'johnny walker', 'black label', 'double black', 'jack daniels', "jack daniel's", 'jim beam',
  'monkey shoulder', 'bulleit', 'makers mark', "maker's mark", 'wild turkey', 'royal stag', 'blenders pride', "blender's pride", 'imperial blue',
  'officers choice', "officer's choice", 'mcdowells', "mcdowell's", 'antiquity', '100 pipers', 'teachers', "teacher's", 'black dog', 'vat 69',
  'directors special', "director's special", 'amrut', 'paul john', 'indri', 'rampur', 'godawan',
  'tanqueray', 'beefeater', 'bombay sapphire', 'hendricks', "hendrick's", 'gordons', "gordon's", 'greater than', 'hapusa', 'stranger and sons',
  'jagermeister', 'jägermeister', 'kahlua', 'baileys', "bailey's", 'cointreau', 'campari', 'aperol', 'patron silver', 'patron anejo', 'jose cuervo',
  'sula', 'grover zampa', 'fratelli', "jacob's creek", 'jacobs creek', 'big banyan', 'kati patang', 'toit', 'geist', 'arbor',
]

// Short forms printed on thermal bills. On their own they prove nothing;
// with a measure, the bar section or the VAT they do.
const WEAK = ['kf', 'bud', 'om', 'jd', 'jw', 'mcd', 'shot', 'shots', 'pitcher', 'tower', 'draught', 'draft', 'pint', 'signature', 'red label', '8pm', 'btl']

// Words that cancel a drink: mocktails, food cooked with alcohol, soft drinks
// named after one.
const NOT_ALCOHOL = [
  'virgin', 'mocktail', 'mocktails', 'non alcoholic', 'non-alcoholic', 'nonalcoholic', 'non alc', 'alcohol free', 'alcohol-free', 'zero alcohol',
  '0.0%', 'zero proof', 'nojito', 'ginger ale', 'ginger beer', 'root beer', 'battered', 'batter', 'sauce', 'glaze', 'glazed', 'marinated', 'flambe', 'flambé',
  'cake', 'ice cream', 'icecream', 'sundae', 'pudding', 'tiramisu', 'truffle', 'brownie', 'chocolate', 'risotto', 'pasta', 'penne', 'chicken',
  'mutton', 'lamb', 'fish', 'prawn', 'prawns', 'paneer', 'fries', 'bread', 'soup', 'raisin', 'rum ball', 'rum baba', 'vinegar', 'dressing',
  'pizza', 'burger', 'sandwich', 'kebab', 'tikka', 'biryani', 'curry', 'gravy', 'mousse', 'tart', 'pie',
]

// A drinks measure. "500 ml" is beer, but also water: not with a soft drink.
const MEASURE = /\b(30|45|60|90|180|275|330|500|650|750)\s*ml\b|\b(large|small|lg|sm|patiala)?\s*pegs?\b|\b(pint|pitcher|bucket)\b/
const SOFT = /\b(water|soda|coke|cola|pepsi|sprite|fanta|thums|7\s*up|limca|maaza|juice|lassi|milk|tea|coffee|shake|mineral|bisleri|kinley|aquafina|red\s*bull|tonic\s*water)\b/

const OCR_FIX: Record<string, string> = { '0': 'o', '1': 'i', '5': 's', '8': 'b', '3': 'e', '|': 'l' }

// Lower case, punctuation as spaces, and digits inside words read as the
// letters OCR mistook them for ("k1ngfisher").
function normalise(name: string): string {
  return lower(name)
    .replace(/[^a-z0-9&'|. ]/g, ' ')
    .split(/\s+/)
    .map(w => (/[a-z]/.test(w) && /[a-z]{2}/.test(w) && w.replace(/[^0-9|]/g, '').length <= 2 ? w.replace(/[0-9|]/g, c => OCR_FIX[c] ?? c) : w))
    .join(' ')
}

const phrase = (p: string) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')}($|[^a-z])`)
const DRINK_RE = DRINKS.map(d => [d, phrase(d)] as const)
const BRAND_RE = BRANDS.map(b => [b, phrase(b)] as const)
const WEAK_RE = WEAK.map(w => [w, phrase(w)] as const)
const NOT_RE = NOT_ALCOHOL.map(n => phrase(n))
const NO_FUZZY = new Set(['chivas', 'bulleit', 'teachers', 'gordons', 'fosters', 'corona', 'rampur', 'antiquity'])
const FUZZY_BRANDS = BRANDS.filter(b => !/[\s']/.test(b) && b.length >= 7 && !NO_FUZZY.has(b))

function within1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

interface Words { strong: string | null; weak: string | null; measure: string | null; cancelled: boolean }

export function wordsIn(name: string): Words {
  const n = normalise(name)
  const cancelled = NOT_RE.some(re => re.test(n))
  const brand = BRAND_RE.find(([, re]) => re.test(n))?.[0]
    ?? n.split(' ').map(w => w.replace(/[^a-z]/g, '')).find(w => w.length >= 7 && FUZZY_BRANDS.some(b => within1(w, b)))
    ?? null
  const fuzzy = brand && !BRANDS.includes(brand) ? FUZZY_BRANDS.find(b => within1(brand, b)) ?? brand : brand
  const drink = DRINK_RE.find(([, re]) => re.test(n))?.[0] ?? null
  // "Ginger ale" cancels "ale"; but "ale" alone stays a drink.
  const measureMatch = !SOFT.test(n) ? lower(name).match(MEASURE) : null
  return {
    strong: fuzzy ?? drink,
    weak: WEAK_RE.find(([, re]) => re.test(n))?.[0] ?? null,
    measure: measureMatch ? measureMatch[0].trim() : null,
    cancelled,
  }
}

// ── Finding the alcohol ──────────────────────────────────────────────────────
export type AlcoholTier = 'certain' | 'likely'

export interface AlcoholLine {
  line: number // index into the lines; for the bill's VAT with no item named, the VAT line
  name: string
  amount: Paise
  tier: AlcoholTier
  why: string[]
  unnamed?: boolean // the VAT says there was alcohol, no item says which
}

export interface AlcoholFinding {
  bill: BillFacts
  lines: AlcoholLine[]
}

const rupees = (p: Paise) => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 })

// The one set of items whose amounts make up what the VAT was charged on,
// within the rounding of the bill; null when no set or several sets do.
function itemsMakingUp(items: BillItem[], target: Paise): Set<number> | null {
  const rs = items.map(i => Math.round(i.amount / 100))
  const goal = Math.round(target / 100)
  const slack = Math.max(1, Math.round(goal * 0.01))
  const max = goal + slack
  if (items.length === 0 || items.length > 40 || max > 50_000) return null
  // count[k][s]: how many subsets of the first k items add up to s (capped at 2).
  const count = Array.from({ length: rs.length + 1 }, () => new Uint8Array(max + 1))
  count[0][0] = 1
  for (let k = 1; k <= rs.length; k++) {
    const a = rs[k - 1]
    for (let s = 0; s <= max; s++) {
      const c = count[k - 1][s] + (s >= a ? count[k - 1][s - a] : 0)
      count[k][s] = Math.min(2, c)
    }
  }
  let hit = -1
  let found = 0
  for (let s = Math.max(1, goal - slack); s <= max; s++) {
    found += count[rs.length][s]
    if (count[rs.length][s]) hit = s
    if (found > 1) return null
  }
  if (found !== 1) return null
  const chosen = new Set<number>()
  let s = hit
  for (let k = rs.length; k >= 1; k--) {
    if (count[k - 1][s]) continue
    chosen.add(items[k - 1].line)
    s -= rs[k - 1]
  }
  return chosen
}

export function findAlcohol(lines: ReceiptLine[], source: 'pdf' | 'ocr' = 'ocr'): AlcoholFinding {
  const bill = readBill(lines)
  const vat = bill.vat > 0
  const words = new Map(bill.items.map(i => [i.line, wordsIn(i.name)]))
  const named = bill.items.filter(i => {
    const w = words.get(i.line)!
    return !w.cancelled && (w.strong || w.weak || w.measure || i.section === 'bar')
  })

  // Does the VAT confirm which items it was charged on?
  let vatItems: Set<number> | null = null
  if (bill.vatBase) {
    const namedSum = named.reduce((s, i) => s + i.amount, 0)
    if (named.length && Math.abs(namedSum - bill.vatBase) <= Math.max(200, bill.vatBase * 0.02)) vatItems = new Set(named.map(i => i.line))
    else vatItems = itemsMakingUp(bill.items.filter(i => !words.get(i.line)!.cancelled), bill.vatBase)
  }

  const out: AlcoholLine[] = []
  for (const item of bill.items) {
    const w = words.get(item.line)!
    if (w.cancelled) continue
    const why: string[] = []
    if (w.strong) why.push(BRANDS.includes(w.strong) || FUZZY_BRANDS.includes(w.strong) ? `“${title(w.strong)}” is a drinks brand` : `“${w.strong}” is a drink`)
    else if (w.weak) why.push(`“${w.weak.toUpperCase()}” is a bar abbreviation`)
    if (w.measure) why.push(`${w.measure} is a drinks measure`)
    if (item.section === 'bar') why.push('listed in the bar section')
    const taxed = !!vatItems?.has(item.line)
    if (taxed) why.push(`the bill's VAT${bill.vatRate ? ` (${bill.vatRate}%)` : ''} was charged on it: alcohol carries VAT, food carries GST`)

    // A drink's name is one kind of evidence; the tax or the bar section is the
    // other. An abbreviation or a measure counts for less than a name.
    const bar = item.section === 'bar'
    const billSays = vat || bill.barSignals.length > 0
    let tier: AlcoholTier | null = null
    if (w.strong) {
      tier = taxed || bar || w.measure || billSays ? 'certain' : 'likely'
      if (tier === 'certain' && !taxed && !bar && !w.measure) {
        why.push(vat ? 'the bill charges VAT, the tax on alcohol' : `the bill shows ${bill.barSignals[0]}`)
      }
    } else if (w.weak || w.measure) {
      const support = [taxed, bar, !!(w.weak && w.measure)].filter(Boolean).length
      tier = support >= 2 ? 'certain' : support === 1 || billSays ? 'likely' : null
    } else if (taxed || bar) {
      tier = taxed && bar ? 'certain' : 'likely'
    }
    if (!tier) continue
    // Amounts that can't be checked against the bill's own subtotal, or a line
    // OCR was unsure of: the employee confirms.
    const shaky = source === 'ocr' && (!bill.itemsAddUp || (lines[item.line]?.confidence ?? 100) < 70)
    if (tier === 'certain' && shaky) {
      tier = 'likely'
      why.push("the bill's figures couldn't all be checked, so please confirm")
    }
    out.push({ line: item.line, name: item.name, amount: item.amount, tier, why })
  }

  // VAT charged, and nothing on the bill named as alcohol: the VAT itself says
  // how much there was ("OM 60" misread past recognition).
  if (vat && out.length === 0 && bill.vatBase && bill.vatLine !== null) {
    out.push({
      line: bill.vatLine, name: 'Alcohol not named on the bill', amount: bill.vatBase, tier: 'likely', unnamed: true,
      why: [`the bill charges ${rupees(bill.vat)} VAT${bill.vatRate ? ` at ${bill.vatRate}%` : ''}, the tax on alcohol, on ${rupees(bill.vatBase)}`],
    })
  }
  return { bill, lines: out }
}

const title = (s: string) => s.replace(/\b([a-z])/g, c => c.toUpperCase())

// ── What comes out ───────────────────────────────────────────────────────────
// The alcohol, less its share of the discount, plus its share of the service
// charge and the VAT charged on it. GST stays: alcohol carries none.
export interface Exclusion {
  alcohol: Paise
  discountShare: Paise
  serviceShare: Paise
  vat: Paise
  excluded: Paise
}

export function exclusion(f: AlcoholFinding, taken: Set<number>): Exclusion {
  const out = f.lines.filter(l => taken.has(l.line))
  const alcohol = out.reduce((s, l) => s + l.amount, 0)
  if (alcohol === 0) return { alcohol: 0, discountShare: 0, serviceShare: 0, vat: 0, excluded: 0 }
  const b = f.bill
  const base = Math.max(b.itemsTotal, alcohol)
  const discountShare = Math.round((b.discount * alcohol) / base)
  const serviceShare = Math.round((b.service * alcohol) / base)
  // The VAT belongs to all the alcohol on the bill; this part's share of it.
  const allAlcohol = Math.max(f.lines.reduce((s, l) => s + l.amount, 0), b.vatBase ?? 0)
  const vat = b.vat > 0 ? Math.min(b.vat, Math.round((b.vat * alcohol) / Math.max(allAlcohol, alcohol))) : 0
  const excluded = Math.max(0, alcohol - discountShare + serviceShare + vat)
  return { alcohol, discountShare, serviceShare, vat, excluded }
}

export function exclusionText(x: Exclusion): string {
  const parts = [`${rupees(x.alcohol)} of alcohol`]
  if (x.vat) parts.push(`${rupees(x.vat)} VAT on it`)
  if (x.serviceShare) parts.push(`${rupees(x.serviceShare)} of the service charge`)
  if (x.discountShare) parts.push(`less ${rupees(x.discountShare)} of the discount`)
  return `${rupees(x.excluded)} left out: ${parts.join(', ')}.`
}

export { rupees as alcoholRupees }

// ── On the server: the employee's answers, checked ───────────────────────────
// The browser sends the bill's lines and the employee's answer for each line
// found (alcohol or not, with a note when not). The server finds the alcohol
// again on those lines, so a line the employee left out of their answers is
// still found, and works out what may be claimed. Finance sees the image
// beside it all, so a bill's lines can't be quietly rewritten either.
export interface AlcoholAnswer {
  line: number
  alcohol: boolean
  note: string | null
}

export type AlcoholFlagCode = 'alcohol_included' | 'alcohol_disputed' | 'alcohol_unanswered' | 'alcohol_unchecked'

export interface AlcoholFlag {
  code: AlcoholFlagCode
  verdict: 'amber' | 'red'
  message: string
}

export interface AlcoholRecord {
  rule: AlcoholRule
  applies: boolean // the rule takes alcohol out of this category
  lines: (AlcoholLine & { answer: 'alcohol' | 'not_alcohol' | null; note: string | null })[]
  taken: Exclusion // what the employee's answers leave out
  disputed: Exclusion // what would also come out if the approver turns the appeals down
  billTotal: Paise | null
  // At most this may be claimed: the bill less what was taken out. Null when
  // the bill's total couldn't be read.
  allowed: Paise | null
  // What the approver would take off the claimed amount to leave out ALL the
  // alcohol (appeals turned down, anything still in the amount). 0: nothing.
  cut: Paise
  decision?: { appeal: 'accepted' | 'declined'; at: string }
}

export function assessAlcohol(input: {
  lines: ReceiptLine[]
  source: 'pdf' | 'ocr'
  rule: AlcoholRule
  category: string
  answers: AlcoholAnswer[]
  amount: Paise // claimed
  foreignBill: boolean
}): { record: AlcoholRecord | null; flags: AlcoholFlag[] } {
  const f = findAlcohol(input.lines, input.source)
  if (f.lines.length === 0) return { record: null, flags: [] }
  const applies = alcoholExcluded(input.rule, input.category)
  const byLine = new Map(input.answers.map(a => [a.line, a]))
  const lines = f.lines.map(l => {
    const a = byLine.get(l.line)
    return { ...l, answer: a ? (a.alcohol ? 'alcohol' as const : 'not_alcohol' as const) : null, note: a && !a.alcohol ? a.note : null }
  })
  // Out: a certain line unless the employee appeals it; a likely line the
  // employee confirmed. Disputed: appealed, and likely lines left unanswered.
  const takenSet = new Set(lines.filter(l => l.answer === 'alcohol' || (l.tier === 'certain' && l.answer === null)).map(l => l.line))
  const disputedSet = new Set(lines.filter(l => !takenSet.has(l.line)).map(l => l.line))
  const taken = exclusion(f, takenSet)
  const all = exclusion(f, new Set([...takenSet, ...disputedSet]))
  const disputed = { ...all, alcohol: all.alcohol - taken.alcohol, discountShare: all.discountShare - taken.discountShare,
    serviceShare: all.serviceShare - taken.serviceShare, vat: all.vat - taken.vat, excluded: all.excluded - taken.excluded }
  const billTotal = input.foreignBill ? null : f.bill.total
  const allowed = billTotal !== null ? Math.max(0, billTotal - taken.excluded) : null
  const cut = billTotal !== null ? Math.max(0, input.amount - Math.max(0, billTotal - all.excluded)) : 0
  const record: AlcoholRecord = { rule: input.rule, applies, lines, taken, disputed, billTotal, allowed, cut: applies ? cut : 0 }
  if (!applies) return { record, flags: [] }

  const flags: AlcoholFlag[] = []
  const appealed = lines.filter(l => l.answer === 'not_alcohol')
  if (appealed.length) {
    flags.push({
      code: 'alcohol_disputed', verdict: 'amber',
      message: `Says ${appealed.map(l => `“${l.name}”`).join(', ')} ${appealed.length === 1 ? "isn't" : "aren't"} alcohol` +
        `${appealed.some(l => l.note) ? `: ${appealed.filter(l => l.note).map(l => `“${l.note}”`).join(' ')}` : ''}. The approver decides.`,
    })
  }
  const open = lines.filter(l => l.answer === null && l.tier === 'likely')
  if (open.length) {
    flags.push({ code: 'alcohol_unanswered', verdict: 'amber', message: `${open.map(l => `“${l.name}”`).join(', ')} may be alcohol; not confirmed either way.` })
  }
  if (allowed !== null && input.amount > allowed + 100) {
    flags.push({
      code: 'alcohol_included', verdict: 'red',
      message: `${rupees(input.amount)} claimed on a ${rupees(billTotal as Paise)} bill with ${rupees(taken.excluded)} of alcohol, which isn't reimbursed: at most ${rupees(allowed)}.`,
    })
  } else if (billTotal === null && taken.excluded > 0) {
    flags.push({
      code: 'alcohol_unchecked', verdict: 'amber',
      message: `${rupees(taken.excluded)} of alcohol is on this bill; its total couldn't be read to check it was left out.`,
    })
  }
  return { record, flags }
}
