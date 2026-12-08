import { describe, it, expect } from 'vitest'
import { alcoholExcluded, alcoholRule, assessAlcohol, exclusion, exclusionText, findAlcohol, readBill, wordsIn } from './alcohol'
import type { ReceiptLine } from './receiptParser'

// Synthetic bills, shaped like Indian restaurant bills (no real business).
const bill = (text: string, confidence = 90): ReceiptLine[] =>
  text.trim().split('\n').map(t => ({ text: t.trim(), confidence }))

const goa = bill(`
  THE TIPSY TABLE
  MG Road, Panaji Goa 403001
  GSTIN: 30AAACX1234A1Z5
  Bill No: 1234   Date: 05/12/2026
  Table: 7   Covers: 2
  Item Qty Rate Amount
  Paneer Tikka 1 320.00 320.00
  Kingfisher Premium 650ml 2 225.00 450.00
  Sub Total 770.00
  Service Charge 5% 38.50
  CGST 2.5% 8.96
  SGST 2.5% 8.96
  VAT 20% 90.00
  Round Off 0.58
  Grand Total 917.00
`)

const taken = (f: ReturnType<typeof findAlcohol>) => new Set(f.lines.map(l => l.line))

describe('the rule', () => {
  it('reads the policy value, and takes alcohol out only where the rule says', () => {
    expect(alcoholRule(undefined)).toBe('allowed')
    expect(alcoholRule(0)).toBe('allowed')
    expect(alcoholRule(1)).toBe('entertainment_only')
    expect(alcoholRule(2)).toBe('never')
    expect(alcoholExcluded('allowed', 'meals')).toBe(false)
    expect(alcoholExcluded('entertainment_only', 'entertainment')).toBe(false)
    expect(alcoholExcluded('entertainment_only', 'meals')).toBe(true)
    expect(alcoholExcluded('never', 'entertainment')).toBe(true)
  })
})

describe('reading the bill', () => {
  it('finds the items between the header and the subtotal, and the charges below', () => {
    const b = readBill(goa)
    expect(b.items.map(i => [i.name, i.amount])).toEqual([['Paneer Tikka', 32000], ['Kingfisher Premium 650ml', 45000]])
    expect(b).toMatchObject({ subtotal: 77000, service: 3850, gst: 1792, vat: 9000, vatRate: 20, vatBase: 45000, total: 91700, itemsAddUp: true })
  })

  it('does not take the PIN code in the address for an item', () => {
    const b = readBill(bill(`
      Cafe Example
      Some Road Bengaluru 560001
      Masala Dosa 1 120.00 120.00
      Filter Coffee 1 60.00 60.00
      Total 180.00
    `))
    expect(b.items.map(i => i.name)).toEqual(['Masala Dosa', 'Filter Coffee'])
    expect(b.itemsAddUp).toBe(true)
  })

  it('joins an item whose figures are printed on the next line', () => {
    const b = readBill(bill(`
      Item Qty Amount
      KINGFISHER ULTRA LAGER BEER
      2 250.00 500.00
      Sub Total 500.00
    `))
    expect(b.items).toEqual([{ line: 1, name: 'KINGFISHER ULTRA LAGER BEER', amount: 50000, section: null }])
  })
})

describe('the words', () => {
  it('knows drinks and brands, also misread by one letter', () => {
    expect(wordsIn('Kingfisher Premium').strong).toBe('kingfisher')
    expect(wordsIn('KINGFSHER PREMIUM').strong).toBe('kingfisher')
    expect(wordsIn('K1NGFISHER').strong).toBe('kingfisher')
    expect(wordsIn('Old Monk 60ml').strong).toBe('old monk')
    expect(wordsIn('Old Monk 60ml').measure).toBe('60ml')
    expect(wordsIn('Large Peg Royal Stag').strong).toBe('royal stag')
    expect(wordsIn('Red Wine Glass').strong).toBe('wine')
    expect(wordsIn('LIIT').strong).toBe('liit')
  })

  it('leaves food, mocktails and soft drinks alone', () => {
    for (const food of ['Rumali Roti', 'Ginger Lemon Tea', 'Virgin Mojito', 'Beer Battered Fish', 'Ginger Ale', 'Rum & Raisin Ice Cream',
      'Penne in Vodka Sauce', 'Garlic Chives Dumpling', 'Margherita Pizza', 'Non-Alcoholic Beer', 'Mineral Water 500ml', 'Coke 330ml']) {
      const w = wordsIn(food)
      expect([food, !w.cancelled && !!(w.strong || w.measure)]).toEqual([food, false])
    }
  })

  it('takes "VAT 69" for the whisky, not the tax', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Veg Biryani 1 280.00 280.00
      VAT 69 60ML 1 350.00 350.00
      Sub Total 630.00
      CGST 2.5% 7.00
      SGST 2.5% 7.00
      VAT 20% 70.00
      Total 714.00
    `))
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['VAT 69 60ML', 'certain']])
  })
})

describe('finding the alcohol', () => {
  it('is certain when the drink and the VAT agree, and leaves the food in', () => {
    const f = findAlcohol(goa)
    expect(f.lines).toHaveLength(1)
    expect(f.lines[0]).toMatchObject({ name: 'Kingfisher Premium 650ml', amount: 45000, tier: 'certain' })
    expect(f.lines[0].why.join(' ')).toMatch(/Kingfisher.*drinks brand/)
    expect(f.lines[0].why.join(' ')).toMatch(/VAT \(20%\) was charged on it/)
  })

  it('takes out the alcohol with its VAT and its share of the service charge', () => {
    const f = findAlcohol(goa)
    const x = exclusion(f, taken(f))
    // 450 + 90 VAT + 38.50 × 450/770 service
    expect(x).toEqual({ alcohol: 45000, discountShare: 0, serviceShare: 2250, vat: 9000, excluded: 56250 })
    expect(exclusionText(x)).toBe('₹562.50 left out: ₹450 of alcohol, ₹90 VAT on it, ₹22.50 of the service charge.')
  })

  it('gives the alcohol its share of a discount', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Dal Makhani 1 300.00
      Heineken 330ml 2 500.00
      Sub Total 800.00
      Discount 10% 80.00
      VAT 20% 90.00
      CGST 2.5% 6.75
      SGST 2.5% 6.75
      Grand Total 823.50
    `))
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['Heineken 330ml', 'certain']])
    expect(exclusion(f, taken(f))).toEqual({ alcohol: 50000, discountShare: 5000, serviceShare: 0, vat: 9000, excluded: 54000 })
  })

  it('reads bar abbreviations under the bar section, confirmed by the VAT', () => {
    const f = findAlcohol(bill(`
      Table 4  KOT 31  BOT 12
      FOOD
      Chicken 65 1 260.00
      BAR
      OM 60ML 2 180.00
      JD 30ML 1 320.00
      Sub Total 760.00
      VAT 25% 125.00
      CGST 2.5% 6.50
      SGST 2.5% 6.50
      Total 898.00
    `))
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['OM 60ML', 'certain'], ['JD 30ML', 'certain']])
    expect(exclusion(f, taken(f)).excluded).toBe(50000 + 12500)
  })

  it('asks the employee about a line only the VAT points to', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Veg Thali 1 250.00
      House Special 1 400.00
      Sub Total 650.00
      VAT 20% 80.00
      CGST 2.5% 6.25
      SGST 2.5% 6.25
      Total 742.50
    `))
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['House Special', 'likely']])
  })

  it('asks rather than takes when there is a drink but nothing else says so', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Grilled Sandwich 1 220.00
      Sangria Glass 1 380.00
      Sub Total 600.00
      Total 600.00
    `))
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['Sangria Glass', 'likely']])
  })

  it('points to the one item the VAT fits, and only asks', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Veg Thali 1 250.00
      Paneer Butter Masala 1 300.00
      XQZ 1 400.00
      CKN 1 300.00
      Sub Total 1250.00
      VAT 20% 50.00
      Total 1300.00
    `))
    // ₹50 at 20% was charged on ₹250, and only one item is ₹250. Misread or
    // not, the employee is asked; finance sees the bill.
    expect(f.lines.map(l => [l.name, l.tier])).toEqual([['Veg Thali', 'likely']])
  })

  it('names the VAT-taxed amount when no item fits it', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Veg Thali 1 250.00
      Paneer Butter Masala 1 300.00
      Sub Total 550.00
      VAT 20% 70.00
      Total 620.00
    `))
    expect(f.lines).toEqual([expect.objectContaining({ name: 'Alcohol not named on the bill', amount: 35000, tier: 'likely', unnamed: true })])
  })

  it('flags nothing on a food bill', () => {
    const f = findAlcohol(bill(`
      Item Qty Amount
      Virgin Mojito 1 180.00
      Beer Battered Fish 1 420.00
      Rumali Roti 2 80.00
      Ginger Ale 1 120.00
      Sub Total 800.00
      CGST 2.5% 20.00
      SGST 2.5% 20.00
      Total 840.00
    `))
    expect(f.lines).toEqual([])
  })

  it('downgrades to asking when OCR misread the figures', () => {
    const shaky = goa.map((l, i) => (i === 8 ? { ...l, text: 'Sub Total 7O0.00' } : l))
    const f = findAlcohol(shaky, 'ocr')
    expect(f.lines[0].tier).toBe('likely')
    // A PDF's text is exact: no such doubt.
    expect(findAlcohol(goa, 'pdf').lines[0].tier).toBe('certain')
  })

  it('takes a whole bar bill out', () => {
    const f = findAlcohol(bill(`
      THE EXAMPLE BAR
      FL-III Licence No 1234
      BOT No: 88  Table 2
      Item Qty Amount
      Bira White Pint 2 400.00
      Smirnoff 60ml 1 300.00
      Sub Total 700.00
      VAT 20% 140.00
      Grand Total 840.00
    `))
    expect(f.lines.map(l => l.tier)).toEqual(['certain', 'certain'])
    expect(exclusion(f, taken(f)).excluded).toBe(84000)
  })
})

describe('checking a claim on the server', () => {
  const base = { lines: goa, source: 'pdf' as const, rule: 'never' as const, category: 'meals', answers: [], foreignBill: false }
  const kf = 7 // the Kingfisher line in the Goa bill

  it('accepts a claim with the alcohol left out', () => {
    const { record, flags } = assessAlcohol({ ...base, amount: 91700 - 56250 })
    expect(flags).toEqual([])
    expect(record).toMatchObject({ applies: true, allowed: 35450, cut: 0, taken: { excluded: 56250 } })
  })

  it('flags a claim for the whole bill, and tells finance how much to cut', () => {
    const { record, flags } = assessAlcohol({ ...base, amount: 91700 })
    expect(flags.map(f => [f.code, f.verdict])).toEqual([['alcohol_included', 'red']])
    expect(record?.cut).toBe(56250)
  })

  it('keeps an appealed line in, for finance to decide', () => {
    const { record, flags } = assessAlcohol({ ...base, amount: 91700, answers: [{ line: kf, alcohol: false, note: 'It was a soft drink' }] })
    expect(flags.map(f => f.code)).toEqual(['alcohol_disputed'])
    expect(flags[0].message).toContain('“It was a soft drink”')
    expect(record).toMatchObject({ taken: { excluded: 0 }, disputed: { excluded: 56250 }, allowed: 91700, cut: 56250 })
  })

  it('changes nothing where the rule allows alcohol, but still records it', () => {
    const { record, flags } = assessAlcohol({ ...base, rule: 'entertainment_only', category: 'entertainment', amount: 91700 })
    expect(flags).toEqual([])
    expect(record).toMatchObject({ applies: false, cut: 0 })
  })

  it('does not check the amount of a bill in another currency', () => {
    const { flags } = assessAlcohol({ ...base, amount: 91700, foreignBill: true })
    expect(flags.map(f => f.code)).toEqual(['alcohol_unchecked'])
  })
})
