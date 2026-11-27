import { describe, it, expect } from 'vitest'
import { dHash, hammingHex, SAME_IMAGE_BITS, type Pixels } from './imageHash'
import { riskLevel, riskSignals, type ItemFacts, type PriorItem, type RiskInput } from './riskSignals'

const KA = '29AAACX1234A1ZT'

const item = (over: Partial<ItemFacts> = {}): ItemFacts => ({
  employeeId: 'e1', merchant: 'Toit Brewpub', date: '2026-11-23', amount: 128400, category: 'Meals',
  gstin: KA, invoiceNo: 'TB/24-25/88213', sha256: 'aaa', phash: 'f0f0f0f0f0f0f0f0', hasReceipt: true, ...over,
})
const prior = (over: Partial<PriorItem> = {}): PriorItem => ({
  ...item({ sha256: 'zzz', phash: '0123456789abcdef', invoiceNo: 'X-1', date: '2026-10-01', amount: 50000, merchant: 'Other Place' }),
  id: 'p1', claimNo: 'EXP/2026-27/00033', rejected: false, ...over,
})
const codes = (input: RiskInput) => riskSignals(input).map(s => s.code)

// A synthetic "photo": a gradient with a dark block; the same scene
// brightened and resized (a re-photograph), or laid out differently (another bill).
function scene(width: number, height: number, lift = 0, mirror = false): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fx = mirror ? width - 1 - x : x
      const inBlock = fx > width * 0.3 && fx < width * 0.6 && y > height * 0.4 && y < height * 0.7
      const v = Math.min(255, (inBlock ? 30 : (fx / width) * 200 + (y / height) * 40) + lift)
      data.set([v, v, v, 255], (y * width + x) * 4)
    }
  }
  return { width, height, data }
}

describe('perceptual hash', () => {
  it('matches a re-photographed bill and tells different bills apart', () => {
    const original = dHash(scene(180, 240))
    expect(hammingHex(original, dHash(scene(360, 480, 12)))).toBeLessThanOrEqual(SAME_IMAGE_BITS)
    expect(hammingHex(original, dHash(scene(180, 240, 0, true)))).toBeGreaterThan(SAME_IMAGE_BITS)
  })
})

describe('duplicates', () => {
  it('catches the same file, the same image, and the same GST invoice', () => {
    expect(codes({ item: item(), prior: [prior({ sha256: 'aaa' })] })).toContain('duplicate_file')
    expect(codes({ item: item(), prior: [prior({ phash: 'f0f0f0f0f0f0f0f1' })] })).toContain('duplicate_image')
    expect(codes({ item: item(), prior: [prior({ invoiceNo: 'tb 24 25 88213', gstin: KA })] })).toContain('duplicate_invoice')
  })

  it('catches the same merchant, date and amount, and tells a colleague apart', () => {
    const twin = { merchant: 'TOIT BREWPUB', date: '2026-11-23', amount: 128400, invoiceNo: null }
    expect(codes({ item: item({ invoiceNo: null }), prior: [prior(twin)] })).toContain('same_bill')
    const colleague = riskSignals({ item: item({ invoiceNo: null }), prior: [prior({ ...twin, employeeId: 'e2' })] })
    expect(colleague.find(s => s.code === 'colleague_same_bill')?.level).toBe('warn')
  })

  it('ignores a rejected earlier expense', () => {
    expect(codes({ item: item(), prior: [prior({ sha256: 'aaa', rejected: true })] })).not.toContain('duplicate_file')
  })

  it('notices one bill split into several under the cap', () => {
    const today = { merchant: 'Toit Brewpub', date: '2026-11-23', amount: 90000, sha256: 'b', phash: null, invoiceNo: null }
    expect(codes({ item: item({ amount: 80000, invoiceNo: null }), prior: [prior(today)], capPerItem: 100000 })).toContain('split_bill')
  })

  it('says when a receipt has not been seen before', () => {
    expect(codes({ item: item(), prior: [prior()] })).toEqual(['not_seen_before'])
  })
})

describe("the file's own history", () => {
  it('flags AI content credentials and editing software', () => {
    expect(riskSignals({ item: item(), prior: [], evidence: { kind: 'image', aiGenerated: true, aiGenerator: 'an image model' } })[0])
      .toMatchObject({ code: 'ai_generated', level: 'bad' })
    expect(codes({ item: item(), prior: [], evidence: { kind: 'pdf', producer: 'iLovePDF' } })).toContain('edited_file')
    expect(codes({ item: item(), prior: [], evidence: { kind: 'pdf', producer: 'Uber Receipts', revisions: 3 } })).toContain('pdf_modified')
  })

  it('treats missing camera data as information only', () => {
    const signals = riskSignals({ item: item(), prior: [], evidence: { kind: 'image' } })
    expect(signals.find(s => s.code === 'no_camera_data')?.level).toBe('info')
    expect(riskLevel(signals)).toBe('ok')
  })

  it('flags a photo taken before the bill was dated', () => {
    expect(codes({ item: item(), prior: [], evidence: { kind: 'image', cameraMake: 'Phone', capturedAt: '2026-11-10' } })).toContain('captured_before_spend')
  })
})

describe('context from the trip', () => {
  const trip = {
    startDate: '2026-11-23', endDate: '2026-11-25', destinationState: 'Karnataka',
    flights: [
      { departsAt: '2026-11-23T06:10', fromState: 'Delhi', label: 'DEL → BLR 06:10' },
      { departsAt: '2026-11-25T21:30', fromState: 'Karnataka', label: 'BLR → DEL 21:30' },
    ],
  }

  it('flags a ride timed after the flight home had left', () => {
    const late = riskSignals({ item: item({ date: '2026-11-25', time: '22:05' }), prior: [], trip, stateOnBill: 'Karnataka' })
    expect(late.find(s => s.code === 'after_flight')?.message).toMatch(/BLR → DEL 21:30/)
    expect(codes({ item: item({ date: '2026-11-25', time: '19:40' }), prior: [], trip, stateOnBill: 'Karnataka' })).not.toContain('after_flight')
  })

  it('flags a bill outside the trip dates or from another state, but not from home', () => {
    expect(codes({ item: item({ date: '2026-11-28' }), prior: [], trip })).toContain('outside_trip')
    expect(codes({ item: item(), prior: [], trip, stateOnBill: 'Goa' })).toContain('other_state')
    expect(codes({ item: item(), prior: [], trip, stateOnBill: 'Delhi' })).not.toContain('other_state')
  })
})

describe('behaviour', () => {
  it('flags an amount far above the usual, and repeated just-under-the-limit claims', () => {
    expect(codes({ item: item({ amount: 240000 }), prior: [], usual: { median: 78000, count: 9 } })).toContain('unusual_amount')
    const under = (id: string) => prior({ id, hasReceipt: false, amount: 49900, sha256: id, phash: null })
    expect(codes({ item: item({ hasReceipt: false, amount: 49500, sha256: null, phash: null }), prior: [under('a'), under('b')], receiptThreshold: 50000 }))
      .toContain('just_under_threshold')
  })

  it('flags invoice numbers in sequence across weeks from one seller', () => {
    expect(codes({ item: item({ invoiceNo: 'INV-1042' }), prior: [prior({ invoiceNo: 'INV-1041', gstin: KA, date: '2026-11-02' })] })).toContain('sequential_invoices')
  })

  it('summarises: any bad signal outranks warnings', () => {
    expect(riskLevel(riskSignals({ item: item(), prior: [prior({ sha256: 'aaa' })], evidence: { kind: 'pdf', producer: 'Canva' } }))).toBe('bad')
  })
})
