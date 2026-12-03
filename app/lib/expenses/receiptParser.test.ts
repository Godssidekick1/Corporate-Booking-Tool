import { describe, it, expect } from 'vitest'
import { FILL_THRESHOLD, fillable, linesFromText, parseReceipt, type ReceiptLine, type ReceiptReading } from './receiptParser'

// Every receipt here is made up: synthetic GSTINs with valid check digits,
// invented shops, no real person's details.
const KA = '29AAACX1234A1ZT' // Karnataka
const MH = '27AAACY5678B1Z6' // Maharashtra
const OPTS = { today: '2026-11-27', maxAgeDays: 60 }

const pdf = (text: string, opts = {}) => parseReceipt({ lines: linesFromText(text), source: 'pdf' }, { ...OPTS, ...opts })
const ocr = (lines: [string, number][], opts = {}) =>
  parseReceipt({ lines: lines.map(([text, confidence]): ReceiptLine => ({ text, confidence })), source: 'ocr' }, { ...OPTS, ...opts })

// What the form would fill in: only fields at or above the threshold.
function filled(r: ReceiptReading) {
  const out: Record<string, unknown> = {}
  for (const key of ['merchant', 'date', 'total', 'currency', 'gstin', 'invoiceNo', 'taxable', 'cgst', 'sgst', 'igst'] as const) {
    const f: { value: unknown; confidence: number } | null = r[key]
    if (f && f.confidence >= FILL_THRESHOLD) out[key] = f.value
  }
  return out
}

const RESTAURANT = `
TOIT BREWPUB
100 Ft Rd, Indiranagar, Bengaluru, Karnataka 560038
GSTIN: ${KA}
Inv TB/24-25/88213      Date: 23/11/2026
Food items 1,086.00
Beverages 136.00
Sub Total 1,222.00
Taxable Value 1,222.86
CGST @ 2.5% 30.57
SGST @ 2.5% 30.57
GRAND TOTAL 1,284.00
Cash 1,500.00
Change 216.00
Thank you, visit again`

describe('a restaurant GST bill', () => {
  it('fills every field, confirmed by the arithmetic', () => {
    const r = pdf(RESTAURANT)
    expect(filled(r)).toEqual({
      merchant: 'Toit Brewpub', date: '2026-11-23', total: 128400, currency: 'INR', gstin: KA,
      invoiceNo: 'TB/24-25/88213', taxable: 122286, cgst: 3057, sgst: 3057,
    })
    expect(r.total?.confidence).toBeGreaterThanOrEqual(0.95)
    expect(r.checks.filter(c => c.ok === false)).toEqual([])
    expect(r.checks.map(c => c.code)).toEqual(expect.arrayContaining(['arithmetic', 'gst_rate', 'gstin_checksum', 'gstin_state']))
    expect(r.kind).toBe('bill')
  })

  it('takes the grand total, never cash tendered, change or the subtotal', () => {
    expect(pdf(RESTAURANT).total?.value).toBe(128400)
  })

  it('outlines the line each field came from', () => {
    const lines = linesFromText(RESTAURANT)
    const r = pdf(RESTAURANT)
    expect(lines[r.total!.line!].text).toMatch(/GRAND TOTAL/)
    expect(lines[r.gstin!.line!].text).toMatch(/GSTIN/)
  })
})

describe('the merchant is not always at the top', () => {
  it('finds a brand anywhere, a footer included', () => {
    const r = pdf(`Thanks for riding
23 November 2026
Total ₹412.00
Base fare 96.00
Distance 238.60
Uber India Systems Pvt Ltd`)
    expect(filled(r)).toMatchObject({ merchant: 'Uber', date: '2026-11-23', total: 41200 })
  })

  it('uses "Sold by" under a TAX INVOICE heading', () => {
    const r = pdf(`TAX INVOICE
Order No: 4087-2231
Sold by: SHARMA STATIONERS
Grand Total 640.00`)
    expect(filled(r)).toMatchObject({ merchant: 'Sharma Stationers', total: 64000, invoiceNo: '4087-2231' })
  })

  it('leaves the merchant blank when only a logo and an address are there', () => {
    const r = pdf(`Shop 4, MG Road, Pune 411001
Ph 020 2612 3456
Date: 20/11/2026
Total 250.00`)
    expect(fillable(r.merchant)).toBe(false)
  })

  it('prefers the name finance confirmed before for this GSTIN', () => {
    const r = pdf(`T.B. HOSPITALITY
GSTIN ${KA}
Grand Total 500.00`, { knownMerchants: { [KA]: 'Toit Brewpub' } })
    expect(r.merchant).toMatchObject({ value: 'Toit Brewpub' })
    expect(fillable(r.merchant)).toBe(true)
  })
})

describe('totals', () => {
  it('confirms a total with the amount in words', () => {
    const r = pdf(`Sri Sai Travels
Total 1,284.00
Rupees One Thousand Two Hundred Eighty Four Only`)
    expect(r.total?.confidence).toBeGreaterThanOrEqual(0.97)
  })

  it('leaves the total blank when the amount in words disagrees', () => {
    const r = pdf(`Sri Sai Travels
Total 1,284.00
Rupees Two Thousand Two Hundred Eighty Four Only`)
    expect(fillable(r.total)).toBe(false)
    expect(r.warnings.map(w => w.code)).toContain('total_conflict')
  })

  it('leaves the total blank when two equally strong totals disagree', () => {
    const r = pdf(`Corner Cafe
Grand Total 366.00
Grand Total 386.00`)
    expect(fillable(r.total)).toBe(false)
  })

  it('reads Indian digit grouping', () => {
    expect(pdf(`Kumar Motors\nGrand Total ₹1,23,456.50`).total?.value).toBe(12345650)
  })

  it('takes the figure from the next line when the label stands alone', () => {
    expect(pdf(`Corner Cafe\nGRAND TOTAL\nRs. 366.00`).total?.value).toBe(36600)
  })

  it('says so when no total is printed (a photo cut off before it)', () => {
    const r = pdf(`CAFE COFFEE DAY
Koramangala 5th Block
24/11/2026 13:40
Cappuccino 210.00`)
    expect(r.total).toBeNull()
    expect(r.warnings.map(w => w.code)).toContain('no_total')
  })
})

describe('OCR slips', () => {
  it('fills a corrected figure only when the arithmetic confirms it', () => {
    const confirmed = ocr([['Corner Cafe', 92], ['Taxable value 1,222.86', 90], ['CGST 2.5% 30.57', 90], ['SGST 2.5% 30.57', 90], ['GRAND TOTAL 1,2B4.0O', 88]])
    expect(filled(confirmed).total).toBe(128400)

    const alone = ocr([['Corner Cafe', 92], ['Paneer tikka', 90], ['Naan', 90], ['GRAND TOTAL 1,2B4.0O', 88]])
    expect(alone.total?.value).toBe(128400)
    expect(fillable(alone.total)).toBe(false)
  })

  it('corrects a GSTIN look-alike only where the position must be a digit, and re-checks it', () => {
    const r = ocr([['Corner Cafe', 92], ['GSTIN: 29AAACXI234A1ZT', 86], ['Grand Total 500.00', 90]])
    expect(r.gstin).toMatchObject({ value: KA })
    expect(fillable(r.gstin)).toBe(true)
  })

  it('trusts nothing on lines OCR was unsure of', () => {
    const r = ocr([['Corner Cafe', 45], ['Grand Total 500.00', 50], ['Date 20/11/2026', 40]])
    expect(filled(r)).toEqual({})
  })

  it('fills nothing from a mostly unreadable receipt, even its one clear line', () => {
    const r = ocr([['Corner Cafe', 90], ['Grand Total 500.00', 90], ['x7 ;; 4k', 30], ["'' .. 1", 25], ['~~ 33', 20]])
    expect(r.warnings.map(w => w.code)).toContain('unreadable')
    expect(filled(r)).toEqual({})
  })

  it('treats a handwritten bill as unreadable and fills nothing', () => {
    const r = ocr([['5hri Gancsh Bhojnalay', 38], ['2 thali 24O', 31], ['tot 36O', 29], ['21/11', 35]])
    expect(r.warnings.map(w => w.code)).toContain('unreadable')
    expect(filled(r)).toEqual({})
  })
})

describe('dates', () => {
  it('reads day first, as Indian bills print it', () => {
    expect(pdf('Corner Cafe\nBill Date: 03/11/2026\nTotal 100.00').date?.value).toBe('2026-11-03')
    expect(pdf('Corner Cafe\nDate 23-11-26\nTotal 100.00').date?.value).toBe('2026-11-23')
    expect(pdf('Corner Cafe\nNov 23, 2026\nTotal 100.00').date?.value).toBe('2026-11-23')
  })

  it('reads a month-first date but does not fill it', () => {
    const r = pdf('Corner Cafe\n11/23/2026\nTotal 100.00')
    expect(r.date?.value).toBe('2026-11-23')
    expect(fillable(r.date)).toBe(false)
  })

  it('prefers the invoice date over a due or travel date', () => {
    expect(pdf('Sri Sai Travels\nTravel date: 30/11/2026\nInvoice Date: 21/11/2026\nTotal 100.00').date?.value).toBe('2026-11-21')
  })

  it('distrusts a date whose printed weekday disagrees (23 Nov 2026 is a Monday)', () => {
    expect(fillable(pdf('Corner Cafe\nMon 23/11/2026\nTotal 100.00').date)).toBe(true)
    expect(fillable(pdf('Corner Cafe\nTue 23/11/2026\nTotal 100.00').date)).toBe(false)
  })

  it('never fills a future date, and flags one older than the client allows', () => {
    const future = pdf('Corner Cafe\nDate: 29/11/2026\nTotal 100.00')
    expect(fillable(future.date)).toBe(false)
    expect(future.checks.map(c => c.code)).toContain('date_future')
    expect(pdf('Corner Cafe\nDate: 01/08/2026\nTotal 100.00').checks.map(c => c.code)).toContain('date_too_old')
  })

  it('leaves the date blank when two plain dates disagree', () => {
    const r = pdf('Corner Cafe\n20/11/2026\n22/11/2026\nTotal 100.00')
    expect(fillable(r.date)).toBe(false)
    expect(r.warnings.map(w => w.code)).toContain('date_conflict')
  })

  // A food app's order summary: the order time is the bill's date, and the
  // "w.e.f." dates in its terms are not dates on the bill at all.
  it("reads an app's order time and ignores the w.e.f. dates in its terms", () => {
    const r = pdf(`Zomato Food Order: Summary and Receipt
Order ID: 1234567890
Order Time: 24 November 2026, 06:24 PM
Restaurant Name: Corner Cafe
Paneer Wrap 1 ₹250 ₹250
Total ₹250
1. W.e.f. 1 January 2022, for items ordered where the platform raises a tax invoice
2. The delivery charges are collected on behalf of the delivery partner. W.e.f. 22nd
September 2025, for delivery charges collected on behalf of partners`, { today: '2026-12-03' })
    expect(filled(r)).toMatchObject({ merchant: 'Zomato', date: '2026-11-24', total: 25000 })
    expect(r.warnings.map(w => w.code)).not.toContain('date_conflict')
  })
})

describe('GSTINs', () => {
  it("takes the seller's GSTIN on a B2B invoice, not the buyer's", () => {
    const r = pdf(`Kumar Logistics Pvt Ltd
GSTIN: ${MH}
Bill to: Demo Large Corp
GSTIN: ${KA}
Taxable value 1,000.00
IGST 18% 180.00
Grand Total 1,180.00`)
    expect(r.gstin?.value).toBe(MH)
    expect(filled(r)).toMatchObject({ total: 118000, igst: 18000, taxable: 100000 })
  })

  it("skips the buyer's GSTIN even when the buyer block comes first", () => {
    const r = pdf(`TAX INVOICE
Bill to: Demo Large Corp
GSTIN: ${KA}
Seller: Kumar Logistics Pvt Ltd
GSTIN: ${MH}
Grand Total 1,180.00`)
    expect(r.gstin?.value).toBe(MH)
  })

  it("never takes the client's own GSTIN as the seller's", () => {
    const r = pdf(`Kumar Logistics Pvt Ltd\nGSTIN ${KA}\nGSTIN ${MH}\nGrand Total 1,180.00`, { ownGstins: [KA] })
    expect(r.gstin?.value).toBe(MH)
  })

  it('reports a GSTIN that fails its check digit and does not fill it', () => {
    const r = pdf(`Corner Cafe\nGSTIN: 29AAACX1234A1ZA\nGrand Total 500.00`)
    expect(fillable(r.gstin)).toBe(false)
    expect(r.warnings.map(w => w.code)).toContain('gstin_invalid')
  })

  it("doubts a GSTIN registered in another state than the bill's address", () => {
    const r = pdf(`Corner Cafe\nFC Road, Pune, Maharashtra\nGSTIN: ${KA}\nGrand Total 500.00`)
    expect(r.checks).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'gstin_state', ok: false })]))
    expect(fillable(r.gstin)).toBe(false)
  })
})

describe('taxes that do not add up', () => {
  it('leaves the taxes blank when CGST and SGST differ', () => {
    const r = pdf(`Corner Cafe\nTaxable value 1,000.00\nCGST 25.00\nSGST 35.00\nGrand Total 1,060.00`)
    expect(fillable(r.cgst)).toBe(false)
    expect(fillable(r.sgst)).toBe(false)
  })

  it('leaves taxes and total blank when taxable + tax is not the total', () => {
    const r = pdf(`Corner Cafe\nTaxable value 1,000.00\nCGST 25.00\nSGST 25.00\nGrand Total 1,150.00`)
    expect(filled(r)).not.toHaveProperty('total')
    expect(filled(r)).not.toHaveProperty('taxable')
  })
})

describe('not a bill', () => {
  it('recognises a UPI payment screenshot and reads payee and amount', () => {
    const r = pdf(`₹60
Paid to Ramesh Tea Stall
23 Nov 2026, 1:42 pm
UPI transaction ID 432112345678`)
    expect(r.kind).toBe('payment_proof')
    expect(filled(r)).toMatchObject({ merchant: 'Ramesh Tea Stall', total: 6000, date: '2026-11-23' })
  })

  it('recognises a card charge slip', () => {
    const r = pdf(`HDFC BANK
SALE
Card No XXXX XXXX XXXX 1234
Batch No 000123  Approval Code 654321
Amount Paid Rs 1,284.00`)
    expect(r.kind).toBe('card_slip')
    expect(r.total?.value).toBe(128400)
  })
})

describe('other edge cases', () => {
  it('asks for one receipt per file when two bills share an image', () => {
    const r = pdf(`Corner Cafe\nGSTIN ${KA}\nGrand Total 366.00\nKumar Motors\nGSTIN ${MH}\nGrand Total 1,180.00`)
    expect(r.warnings.map(w => w.code)).toContain('several_receipts')
    expect(filled(r)).toEqual({})
  })

  it('notices another currency and does not pretend it is rupees', () => {
    const r = pdf(`Changi Kopi\nTotal SGD 24.50`)
    expect(r.currency?.value).toBe('SGD')
    expect(r.warnings.map(w => w.code)).toContain('foreign_currency')
  })

  it('invents nothing that is not on the bill', () => {
    const r = pdf(`Corner Cafe\nTotal 100.00`)
    expect(r.gstin).toBeNull()
    expect(r.invoiceNo).toBeNull()
    expect(r.taxable).toBeNull()
    expect(r.date).toBeNull()
  })
})
