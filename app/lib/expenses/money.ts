// ── Amounts on receipts ──────────────────────────────────────────────────────
// Everything here works in PAISE (integers). Receipt checks compare sums such
// as 1222.86 + 30.57 + 30.57 against 1284.00; in floating point those are not
// exactly equal, and a check that fails a genuine bill by 0.0000001 would be
// worse than no check at all.
// ─────────────────────────────────────────────────────────────────────────────

export type Paise = number

export function toPaise(rupees: number): Paise {
  return Math.round(rupees * 100)
}

export function toRupees(paise: Paise): number {
  return paise / 100
}

export interface AmountToken {
  paise: Paise
  // True when an OCR look-alike was corrected (O→0, l→1, S→5, B→8). Such a
  // value is a guess until a cross-check agrees with it.
  corrected: boolean
}

// Look-alikes OCR produces inside numbers. Applied only to a token that
// already contains a real digit, so the word "Bill" never becomes "8111".
const LOOK_ALIKES: Record<string, string> = { O: '0', o: '0', D: '0', l: '1', I: '1', '|': '1', i: '1', S: '5', s: '5', B: '8', Z: '2' }

const CURRENCY_PREFIX = /^(?:₹|rs\.?|inr|r\$)\s*/i
const NUMBER = /^-?\(?\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?\)?$|^-?\(?\d+(?:\.\d{1,2})?\)?$/

// One whitespace-free token, e.g. "₹1,284.00", "1,23,456.50/-", "(0.40)".
// Returns null for anything that is not plainly an amount: rates ("2.5%"),
// quantities ("x2"), dates, phone numbers and words.
export function parseAmountToken(raw: string): AmountToken | null {
  let token = raw.trim().replace(/\/-$/, '').replace(CURRENCY_PREFIX, '')
  if (!token || token.includes('%') || !/\d/.test(token)) return null
  // Dates and times are not amounts.
  if (/\d[/:]\d/.test(token) || /\d-\d/.test(token.replace(/^-/, ''))) return null

  let corrected = false
  if (!NUMBER.test(token)) {
    const fixed = token.replace(/[OoDlIi|SsBZ]/g, c => LOOK_ALIKES[c] ?? c)
    if (fixed === token || !NUMBER.test(fixed)) return null
    token = fixed
    corrected = true
  }

  const negative = token.startsWith('-') || token.startsWith('(')
  const digits = token.replace(/[-(),]/g, '')
  // Phone numbers, PINs and long reference numbers: 7+ digits with no decimal
  // point. No expense in this tool is ₹10,00,000 or more without paise shown.
  if (!digits.includes('.') && digits.length >= 7) return null

  const value = Number(digits)
  if (!Number.isFinite(value)) return null
  const paise = toPaise(value)
  return { paise: negative ? -paise : paise, corrected }
}

// The amount at the end of a line: receipts right-align their figures.
// "CGST @ 2.5% 30.57" → 30.57. "Rs. 1,284.00" (split tokens) → 1284.00.
export function lastAmountOnLine(line: string): AmountToken | null {
  const tokens = line.trim().split(/\s+/)
  for (let i = tokens.length - 1; i >= 0; i--) {
    const found = parseAmountToken(tokens[i])
    if (found) return found
    // Stop at the first word: an amount is the trailing figure, not one buried
    // earlier in a description ("2 x Masala Dosa 180").
    if (/[a-z]{3,}/i.test(tokens[i]) && !CURRENCY_PREFIX.test(tokens[i]) && !/^(only|\/-)$/i.test(tokens[i])) return null
  }
  return null
}

// ── Amount in words ──────────────────────────────────────────────────────────
// GST invoices often print "Rupees One Thousand Two Hundred Eighty Four Only".
// It is an independent second statement of the total, so it confirms (or
// contradicts) whatever the figure says.
// ─────────────────────────────────────────────────────────────────────────────
const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40,
  fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
const SCALES: Record<string, number> = { thousand: 1_000, lakh: 1_00_000, lakhs: 1_00_000, lac: 1_00_000, lacs: 1_00_000, crore: 1_00_00_000, crores: 1_00_00_000 }

function wordsToNumber(words: string[]): number | null {
  let total = 0
  let current = 0
  let seen = false
  for (const w of words) {
    if (w === 'and') continue
    if (w in UNITS) { current += UNITS[w]; seen = true; continue }
    if (w === 'hundred') { current = (current || 1) * 100; seen = true; continue }
    if (w in SCALES) { total += (current || 1) * SCALES[w]; current = 0; seen = true; continue }
    return null
  }
  return seen ? total + current : null
}

// Finds "rupees … only" (or "INR … only") in the text and returns paise, or
// null when there is no such phrase or a word in it is not a number word.
export function amountInWords(text: string): Paise | null {
  const flat = text.toLowerCase().replace(/[-,.:]/g, ' ').replace(/\s+/g, ' ')
  const match = flat.match(/(?:rupees|rs|inr)\s+((?:[a-z]+\s+){0,20}?)only\b/)
  if (!match) return null
  const words = match[1].trim().split(' ').filter(Boolean)
  const paiseAt = words.indexOf('paise')
  let rupeeWords = words
  let paise = 0
  if (paiseAt >= 0) {
    // "… four and paise fifty" or "… four and fifty paise"
    const before = words.slice(0, paiseAt)
    const after = words.slice(paiseAt + 1)
    const andAt = before.lastIndexOf('and')
    if (after.length) {
      rupeeWords = before
      paise = wordsToNumber(after) ?? NaN
    } else if (andAt >= 0) {
      rupeeWords = before.slice(0, andAt)
      paise = wordsToNumber(before.slice(andAt + 1)) ?? NaN
    } else {
      return null
    }
    if (rupeeWords[rupeeWords.length - 1] === 'and') rupeeWords = rupeeWords.slice(0, -1)
  }
  const rupees = wordsToNumber(rupeeWords)
  if (rupees === null || !Number.isFinite(paise) || paise > 99) return null
  return rupees * 100 + paise
}
