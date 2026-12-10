import { describe, it, expect } from 'vitest'
import { bulkRefusal } from './bulkDecision'
import { localIst, queueFilter } from './queueFilter'

const NOW = '2026-12-09T13:00:00'

describe('deciding several requests at once', () => {
  it('approves the routine ones only', () => {
    expect(bulkRefusal('approve', { verdict: 'green', departs: '2026-12-20T06:10:00' }, NOW)).toBeNull()
    expect(bulkRefusal('approve', { verdict: 'amber', departs: '2026-12-20T06:10:00' }, NOW)).toBeNull()
    expect(bulkRefusal('approve', { verdict: 'amber', departs: null }, NOW)).toBeNull()
    expect(bulkRefusal('approve', { verdict: 'red', departs: '2026-12-20T06:10:00' }, NOW)).toMatch(/Out of policy/)
    expect(bulkRefusal('approve', { verdict: 'amber', departs: '2026-12-01T06:10:00' }, NOW)).toMatch(/already left/)
  })

  it('rejects anything, the route asking for a note', () => {
    expect(bulkRefusal('reject', { verdict: 'red', departs: '2026-12-01T06:10:00' }, NOW)).toBeNull()
  })
})

describe('the queue as asked for', () => {
  it('reads the search, filters and sort, and ignores anything else', () => {
    const f = queueFilter(new URLSearchParams('q=  Reddy BLR &verdict=amber&kind=booking&when=soon&sort=departing'), Date.UTC(2026, 11, 9, 7, 30))
    expect(f).toEqual({ q: 'Reddy BLR', verdict: 'amber', kind: 'booking', when: 'soon', sort: 'departing', now: '2026-12-09T13:00:00', soon: '2026-12-11T13:00:00' })
    expect(queueFilter(new URLSearchParams('sort=newest')).sort).toBe('newest')
    expect(queueFilter(new URLSearchParams('verdict=purple&kind=x&when=later&sort=random'))).toMatchObject({ q: undefined, verdict: undefined, kind: undefined, when: undefined, sort: 'waiting' })
  })

  it('writes now in India’s time, the way departures are stored', () => {
    expect(localIst(Date.UTC(2026, 11, 9, 20, 0))).toBe('2026-12-10T01:30:00')
  })
})
