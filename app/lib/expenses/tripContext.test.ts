import { describe, it, expect } from 'vitest'
import { airportCodes, flownLegs, stateFromTerms, tripContext } from './tripContext'
import { riskSignals, type ItemFacts } from './riskSignals'

// Itineraries shaped like the stored ones (bookings.itinerary).
const leg = (from: string, to: string, departs: string, arrives: string) => ({
  origin: { code: from, dateTime: departs }, destination: { code: to, dateTime: arrives },
})
const STATE: Record<string, string | null> = { DEL: 'Delhi', BLR: 'Karnataka', GOI: 'Goa', HYD: 'Telangana', DXB: null }
const stateOf = (code: string) => STATE[code] ?? null

describe('a trip from its bookings', () => {
  it('reads an airport’s state from its search terms', () => {
    expect(stateFromTerms('|bangalore|karnataka|')).toBe('Karnataka')
    expect(stateFromTerms('|mopa international|goa|')).toBe('Goa')
    expect(stateFromTerms('|palam air force station|delhi|')).toBe('Delhi')
    expect(stateFromTerms('|dubai international|')).toBeNull()
    expect(stateFromTerms(null)).toBeNull()
  })

  it('reads a round trip’s two journeys, or a one-way itinerary itself', () => {
    const round = { journeys: [leg('DEL', 'BLR', '2026-11-23T06:10:00', '2026-11-23T08:55:00'), leg('BLR', 'DEL', '2026-11-25T21:30:00', '2026-11-26T00:20:00')] }
    expect(flownLegs(round)).toHaveLength(2)
    expect(flownLegs(leg('DEL', 'BLR', '2026-10-23T18:15:50', '2026-10-23T20:25:50'))).toHaveLength(1)
    expect(flownLegs(null)).toEqual([])
    expect(airportCodes([{ status: 'ticketed', itinerary: round }])).toEqual(['DEL', 'BLR'])
  })

  it('runs from the first departure to the arrival home', () => {
    const trip = tripContext([
      { status: 'ticketed', itinerary: leg('DEL', 'BLR', '2026-11-23T06:10:00', '2026-11-23T08:55:00') },
      { status: 'ticketed', itinerary: leg('BLR', 'DEL', '2026-11-25T21:30:00', '2026-11-26T00:20:00') },
    ], stateOf)
    expect(trip).toEqual({
      startDate: '2026-11-23', endDate: '2026-11-26', destinationState: 'Karnataka', visitedStates: ['Karnataka'],
      flights: [
        { departsAt: '2026-11-23T06:10', fromState: 'Delhi', label: 'DEL → BLR 06:10' },
        { departsAt: '2026-11-25T21:30', fromState: 'Karnataka', label: 'BLR → DEL 21:30' },
      ],
    })
  })

  it('leaves the end open when the trip doesn’t fly home', () => {
    const trip = tripContext([{ status: 'ticketed', itinerary: leg('DEL', 'GOI', '2026-12-01T07:00:00', '2026-12-01T09:30:00') }], stateOf)
    expect(trip).toMatchObject({ startDate: '2026-12-01', endDate: null, visitedStates: ['Goa'] })
  })

  it('counts every place a multi-city trip went', () => {
    const trip = tripContext([
      { status: 'ticketed', itinerary: leg('DEL', 'BLR', '2026-12-01T07:00:00', '2026-12-01T09:45:00') },
      { status: 'ticketed', itinerary: leg('BLR', 'HYD', '2026-12-03T10:00:00', '2026-12-03T11:10:00') },
      { status: 'ticketed', itinerary: leg('HYD', 'DEL', '2026-12-05T19:00:00', '2026-12-05T21:15:00') },
    ], stateOf)
    expect(trip).toMatchObject({ endDate: '2026-12-05', visitedStates: ['Karnataka', 'Telangana'] })
  })

  it('ignores rejected and cancelled bookings, and has nothing to say without flights', () => {
    expect(tripContext([{ status: 'cancelled', itinerary: leg('DEL', 'BLR', '2026-11-23T06:10:00', '2026-11-23T08:55:00') }], stateOf)).toBeNull()
    expect(tripContext([], stateOf)).toBeNull()
  })
})

describe('the trip checks, fed from bookings', () => {
  const item = (over: Partial<ItemFacts> = {}): ItemFacts => ({
    employeeId: 'e1', merchant: 'Cafe', date: '2026-11-24', amount: 50000, category: 'meals',
    gstin: null, invoiceNo: null, sha256: null, phash: null, hasReceipt: true, ...over,
  })
  const codes = (trip: ReturnType<typeof tripContext>, over: Partial<ItemFacts>, stateOnBill?: string) =>
    riskSignals({ item: item(over), prior: [], trip, stateOnBill }).map(s => s.code)

  it('accepts the stay after a one-way flight, but not a bill before the trip', () => {
    const oneWay = tripContext([{ status: 'ticketed', itinerary: leg('DEL', 'GOI', '2026-11-23T07:00:00', '2026-11-23T09:30:00') }], stateOf)
    expect(codes(oneWay, { date: '2026-11-29' }, 'Goa')).not.toContain('outside_trip')
    expect(codes(oneWay, { date: '2026-11-20' })).toContain('outside_trip')
  })

  it('expects bills from every state a multi-city trip went to, and from home', () => {
    const multi = tripContext([
      { status: 'ticketed', itinerary: leg('DEL', 'BLR', '2026-11-23T07:00:00', '2026-11-23T09:45:00') },
      { status: 'ticketed', itinerary: leg('BLR', 'HYD', '2026-11-24T10:00:00', '2026-11-24T11:10:00') },
      { status: 'ticketed', itinerary: leg('HYD', 'DEL', '2026-11-25T19:00:00', '2026-11-25T21:15:00') },
    ], stateOf)
    expect(codes(multi, {}, 'Telangana')).not.toContain('other_state')
    expect(codes(multi, {}, 'Delhi')).not.toContain('other_state')
    expect(codes(multi, {}, 'Goa')).toContain('other_state')
  })
})

describe('the trip on a claim', async () => {
  const { summariseTrip } = await import('./tripSummary')
  it('adds up the flights that were flown and the expenses, and lists the rest', () => {
    const s = summariseTrip(
      { id: 't1', name: 'Bengaluru client visit', travel_date: '2026-11-23' },
      [
        { id: 'b2', pnr: 'XYZ789', status: 'cancelled', total_cost: 6100, itinerary: leg('DEL', 'BLR', '2026-11-20T06:10:00', '2026-11-20T08:55:00') },
        { id: 'b1', pnr: 'ABC123', status: 'ticketed', total_cost: 12450.5, itinerary: { journeys: [leg('DEL', 'BLR', '2026-11-23T06:10:00', '2026-11-23T08:55:00'), leg('BLR', 'DEL', '2026-11-25T21:30:00', '2026-11-26T00:20:00')] } },
      ],
      3820,
    )
    expect(s).toMatchObject({ name: 'Bengaluru client visit', startDate: '2026-11-23', endDate: '2026-11-26', flightsTotal: 12450.5, expensesTotal: 3820, total: 16270.5 })
    expect(s.flights.map(f => [f.pnr, f.route, f.counted])).toEqual([
      ['XYZ789', 'DEL → BLR', false],
      ['ABC123', 'DEL → BLR · BLR → DEL', true],
    ])
  })

  it('falls back to the trip’s date when it has no flights', () => {
    expect(summariseTrip({ id: 't2', name: null, travel_date: '2026-12-01' }, [], 500)).toMatchObject({ name: 'Trip', startDate: '2026-12-01', endDate: null, total: 500 })
  })
})
