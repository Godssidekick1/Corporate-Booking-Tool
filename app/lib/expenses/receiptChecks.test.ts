import { describe, it, expect } from 'vitest'
import { checkArithmetic, checkDate, checkGstin, checkGstRate, checkGstSplit, normaliseInvoiceNo } from './receiptChecks'

// Synthetic GSTINs with valid check digits (no real business's number).
const KA = '29AAACX1234A1ZT'

describe('receipt checks', () => {
  it('adds up taxable value, taxes and round-off, whichever sign the round-off is printed with', () => {
    expect(checkArithmetic({ total: 128400, taxable: 122286, cgst: 3057, sgst: 3057 }).ok).toBe(true)
    expect(checkArithmetic({ total: 128400, taxable: 122246, cgst: 3057, sgst: 3057, roundOff: 40 }).ok).toBe(true)
    expect(checkArithmetic({ total: 128400, taxable: 122326, cgst: 3057, sgst: 3057, roundOff: 40 }).ok).toBe(true)
    expect(checkArithmetic({ total: 138400, taxable: 122286, cgst: 3057, sgst: 3057 }).ok).toBe(false)
    expect(checkArithmetic({ total: 128400 }).ok).toBeNull()
  })

  it('accepts only real GST slabs, old and new', () => {
    expect(checkGstRate({ total: 0, taxable: 122286, cgst: 3057, sgst: 3057 })).toMatchObject({ ok: true, message: 'GST at 5%.' })
    expect(checkGstRate({ total: 0, taxable: 100000, igst: 18000 })).toMatchObject({ ok: true })
    expect(checkGstRate({ total: 0, taxable: 100000, igst: 40000 })).toMatchObject({ ok: true })
    expect(checkGstRate({ total: 0, taxable: 100000, cgst: 3500, sgst: 3500 }).ok).toBe(false)
  })

  it('wants CGST equal to SGST, and never IGST beside them', () => {
    expect(checkGstSplit({ total: 0, cgst: 3057, sgst: 3057 })).toEqual([expect.objectContaining({ code: 'cgst_sgst_equal', ok: true })])
    expect(checkGstSplit({ total: 0, cgst: 3057, sgst: 3157 })[0].ok).toBe(false)
    expect(checkGstSplit({ total: 0, cgst: 900, sgst: 900, igst: 1800 }).map(c => c.code)).toContain('gst_split')
  })

  it('checks the GSTIN check digit and its state against the address', () => {
    expect(checkGstin(KA, 'Karnataka').map(c => c.ok)).toEqual([true, true])
    expect(checkGstin(KA, 'Maharashtra')[1]).toMatchObject({ code: 'gstin_state', ok: false })
    expect(checkGstin('29AAACX1234A1ZA')[0]).toMatchObject({ code: 'gstin_checksum', ok: false })
  })

  it('flags dates in the future and older than the client allows', () => {
    expect(checkDate('2026-11-28', '2026-11-27', 60).map(c => c.code)).toEqual(['date_future'])
    expect(checkDate('2026-09-01', '2026-11-27', 60).map(c => c.code)).toEqual(['date_too_old'])
    expect(checkDate('2026-11-23', '2026-11-27', 60)).toEqual([])
  })

  it('compares invoice numbers without case, spaces or punctuation', () => {
    expect(normaliseInvoiceNo('TB/24-25/0088')).toBe(normaliseInvoiceNo('tb 24 25 0088'))
    expect(normaliseInvoiceNo(' - ')).toBeNull()
  })
})
