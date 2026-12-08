import { describe, it, expect } from 'vitest'
import { parseItem } from './itemInput'

const today = '2026-11-27'
const base = { categoryCode: 'meals', expenseDate: '2026-11-23', amount: 366 }
const err = (b: object) => {
  const r = parseItem({ ...base, ...b }, today)
  return r.ok ? null : r.error
}

describe('expense input', () => {
  it('accepts a minimal expense and fills sensible defaults', () => {
    const r = parseItem(base, today)
    expect(r).toMatchObject({ ok: true, item: { amount: 366, paymentMode: 'personal_card', billable: false, receiptId: null, vendorGstin: null } })
  })

  it('refuses each bad field with a plain reason', () => {
    expect(err({ categoryCode: '' })).toBe('Pick a category.')
    expect(err({ expenseDate: '23/11/2026' })).toBe('Enter the date on the bill.')
    expect(err({ expenseDate: '2026-11-28' })).toBe("The date can't be in the future.")
    expect(err({ amount: 0 })).toMatch(/more than ₹0/)
    expect(err({ amount: 12.345 })).toMatch(/two decimals/)
    expect(err({ paymentMode: 'cheque' })).toBe('Pick how you paid.')
    expect(err({ receiptId: 'abc' })).toMatch(/not valid/)
    expect(err({ vendorGstin: '29AAACX1234A1ZA' })).toMatch(/last character/)
    expect(err({ vendorGstin: 'ABC' })).toMatch(/15 characters/)
    expect(err({ cgst: 10, sgst: 10, igst: 20 })).toMatch(/not both/)
    expect(err({ originalCurrency: 'USD' })).toMatch(/both its currency and its amount/)
    expect(err({ originalCurrency: 'INR', originalAmount: 10 })).toMatch(/for a rupee bill, give neither/)
  })

  it('normalises the GSTIN and invoice number', () => {
    const r = parseItem({ ...base, vendorGstin: '29aaacx1234a1zt', invoiceNo: ' TB/24-25/88213 ' }, today)
    expect(r).toMatchObject({ ok: true, item: { vendorGstin: '29AAACX1234A1ZT', invoiceNo: 'TB/24-25/88213', invoiceNoNorm: 'TB242588213' } })
  })

  it("keeps the reader's snapshot only when it is small", () => {
    expect(parseItem({ ...base, read: { total: 1 } }, today)).toMatchObject({ ok: true, item: { read: { total: 1 } } })
    expect(parseItem({ ...base, read: { blob: 'x'.repeat(45_000) } }, today)).toMatchObject({ ok: true, item: { read: null } })
  })

  it("keeps the bill's lines for the alcohol check, and the employee's answers", () => {
    const read = { source: 'pdf', lines: [{ text: 'Kingfisher 650ml 450.00', confidence: 91 }, { text: 'Total 450.00' }] }
    const r = parseItem({ ...base, read, alcoholAnswers: [{ line: 0, alcohol: false, note: 'Fresh lime soda' }] }, today)
    expect(r).toMatchObject({
      ok: true,
      item: { billSource: 'pdf', billLines: [{ text: 'Kingfisher 650ml 450.00', confidence: 91 }, { text: 'Total 450.00' }], alcoholAnswers: [{ line: 0, alcohol: false, note: 'Fresh lime soda' }] },
    })
    // "Not alcohol" needs a note: finance reads it.
    expect(parseItem({ ...base, read, alcoholAnswers: [{ line: 0, alcohol: false }] }, today).ok).toBe(false)
    // Lines out of shape are not used for the check.
    expect(parseItem({ ...base, read: { lines: [{ text: 'x'.repeat(200) }] } }, today)).toMatchObject({ ok: true, item: { billLines: null } })
  })
})
