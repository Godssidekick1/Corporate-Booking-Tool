import { INDIAN_STATE_NAMES } from '@/app/lib/data/locations'
import type { TripContext, TripFlight } from './riskSignals'

// ── A trip, as the expense checks see it ─────────────────────────────────────
// The trip checks in riskSignals.ts (a bill dated outside the trip, from a
// state the trip didn't go to, timed after the flight had left) need the
// trip's dates, its flights and the states they touched. They come from the
// trip's bookings, all made through the tool. Pure: the repository supplies
// the bookings and each airport's search terms.
//
//   dates     first departure to last arrival. A trip that doesn't fly back
//             to where it started has an open end: the nights after a
//             one-way flight are part of the trip.
//   states    from the airports' search terms, which name an Indian airport's
//             state as the GST state list spells it ("|bangalore|karnataka|").
//             A foreign airport has none, and the state checks then skip it.
//   bookings  rejected and cancelled ones don't count: the traveller didn't go.
// ─────────────────────────────────────────────────────────────────────────────

interface Place { code?: string; dateTime?: string }
interface Leg { origin?: Place; destination?: Place }

export interface TripBookingFacts {
  status: string
  itinerary: unknown
}

const NOT_TRAVELLED = new Set(['rejected', 'cancelled'])
const STATES = INDIAN_STATE_NAMES.map(name => ({ name, term: `|${name.toLowerCase()}|` }))

// An airport's state, from its search terms; null when none is named.
export function stateFromTerms(terms: string | null | undefined): string | null {
  if (!terms) return null
  const t = terms.toLowerCase()
  return STATES.find(s => t.includes(s.term))?.name ?? null
}

// The directions a booking flies: its journeys (a round trip has two), or
// the itinerary itself for a one-way stored before journeys existed.
export function flownLegs(itinerary: unknown): Leg[] {
  const it = itinerary as (Leg & { journeys?: Leg[] }) | null
  if (!it || typeof it !== 'object') return []
  const legs = Array.isArray(it.journeys) && it.journeys.length ? it.journeys : [it]
  return legs.filter(l => l.origin?.code && l.destination?.code && l.origin.dateTime && l.destination.dateTime)
}

// Every airport code the trip's bookings touch, for the state lookup.
export function airportCodes(bookings: TripBookingFacts[]): string[] {
  const codes = new Set<string>()
  for (const b of bookings) for (const l of flownLegs(b.itinerary)) { codes.add(l.origin!.code!); codes.add(l.destination!.code!) }
  return [...codes]
}

export function tripContext(bookings: TripBookingFacts[], stateOf: (code: string) => string | null): TripContext | null {
  const legs = bookings
    .filter(b => !NOT_TRAVELLED.has(b.status))
    .flatMap(b => flownLegs(b.itinerary))
    .sort((a, b) => a.origin!.dateTime!.localeCompare(b.origin!.dateTime!))
  if (legs.length === 0) return null

  const first = legs[0]
  const last = legs[legs.length - 1]
  const home = first.origin!.code!
  const flewHome = last.destination!.code === home
  const flights: TripFlight[] = legs.map(l => ({
    departsAt: l.origin!.dateTime!.slice(0, 16),
    fromState: stateOf(l.origin!.code!),
    label: `${l.origin!.code} → ${l.destination!.code} ${l.origin!.dateTime!.slice(11, 16)}`,
  }))
  // Where the trip went: every arrival except the flight home.
  const arrivals = (flewHome ? legs.slice(0, -1) : legs).map(l => stateOf(l.destination!.code!)).filter((s): s is string => !!s)
  const homeState = stateOf(home)
  const visitedStates = [...new Set(arrivals)].filter(s => s !== homeState || arrivals.every(a => a === homeState))

  return {
    startDate: first.origin!.dateTime!.slice(0, 10),
    endDate: flewHome ? last.destination!.dateTime!.slice(0, 10) : null,
    destinationState: visitedStates[0] ?? null,
    visitedStates,
    flights,
  }
}
