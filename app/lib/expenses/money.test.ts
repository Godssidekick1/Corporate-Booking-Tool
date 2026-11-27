import { describe, it, expect } from 'vitest'
import { amountInWords, lastAmountOnLine, parseAmountToken } from './money'

describe('amount tokens', () => {
  it('reads rupee figures in the forms bills print them', () => {
    expect(parseAmountToken('1,284.00')).toEqual({ paise: 128400, corrected: false })
    expect(parseAmountToken('₹1,284')).toEqual({ paise: 128400, corrected: false })
    expect(parseAmountToken('Rs.412.50')).toEqual({ paise: 41250, corrected: false })
    expect(parseAmountToken('1,23,456.50/-')).toEqual({ paise: 12345650, corrected: false })
    expect(parseAmountToken('(0.40)')).toEqual({ paise: -40, corrected: false })
    expect(parseAmountToken('-0.14')).toEqual({ paise: -14, corrected: false })
  })

  it('corrects OCR look-alikes only inside a figure, and says so', () => {
    expect(parseAmountToken('1,2B4.0O')).toEqual({ paise: 128400, corrected: true })
    expect(parseAmountToken('Bill')).toBeNull()
    expect(parseAmountToken('SOS')).toBeNull()
  })

  it('refuses things that are not amounts', () => {
    for (const token of ['2.5%', 'x2', '23/11/2026', '13:40', '9876543210', '432112345678', 'GSTIN', '24-25']) {
      expect(parseAmountToken(token), token).toBeNull()
    }
  })

  it('takes the figure at the end of a line', () => {
    expect(lastAmountOnLine('CGST @ 2.5% 30.57')?.paise).toBe(3057)
    expect(lastAmountOnLine('GRAND TOTAL Rs. 1,284.00')?.paise).toBe(128400)
    expect(lastAmountOnLine('Total 1,284.00 INR')?.paise).toBe(128400)
    expect(lastAmountOnLine('Thank you, visit again')).toBeNull()
    // A number inside the description is not the line's amount.
    expect(lastAmountOnLine('Paid 2 items by card')).toBeNull()
  })
})

describe('amount in words', () => {
  it('reads Indian amounts in words, lakh and crore included', () => {
    expect(amountInWords('Rupees One Thousand Two Hundred Eighty Four Only')).toBe(128400)
    expect(amountInWords('Amount in words: INR Twelve Hundred Only')).toBe(120000)
    expect(amountInWords('Rupees One Lakh Twenty-Three Thousand Four Hundred Fifty Six and Paise Fifty Only')).toBe(12345650)
    expect(amountInWords('Rs. Two Crore Only')).toBe(2_00_00_000 * 100)
    expect(amountInWords('rupees four hundred twelve and fifty paise only')).toBe(41250)
  })

  it('gives nothing rather than a guess when a word is not a number', () => {
    expect(amountInWords('Rupees One Thousand Tw0 Hundred Only')).toBeNull()
    expect(amountInWords('Thank you, visit again')).toBeNull()
  })
})
