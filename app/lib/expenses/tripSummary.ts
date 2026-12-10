import type { Queryable } from '@/app/lib/db'
import * as tripsRepo from '@/app/lib/repositories/trips'
import * as bookingsRepo from '@/app/lib/repositories/bookings'
import * as expensesRepo from '@/app/lib/repositories/expenses'
import { flownLegs } from './tripContext'

// ── The trip a claim belongs to ──────────────────────────────────────────────
// One claim, one trip (user, 2026-12-08). The claim's pages show the trip
// beside its expenses, so the employee and the approver see the whole trip:
// its dates, its flights and what it cost in all.
//
// Flights are booked through the tool and, until a credit-limit ledger exists,
// paid by the company: shown, never paid back. When the ledger arrives, a
// flight the employee paid for becomes a line to pay back here.
//
//   counted    a flight that was or will be flown: not rejected, not
//              cancelled. Only these add to the cost; the others are listed
//              so the approver sees what happened.
//   expenses   every expense on the trip that isn't rejected, in this claim
//              and in any other claim for the trip.
// ─────────────────────────────────────────────────────────────────────────────

export interface TripFlightLine {
  id: string
  pnr: string | null
  status: string
  route: string // "DEL → BLR · BLR → DEL"
  departs: string | null // the first departure, yyyy-mm-ddTHH:MM
  fare: number // rupees, what the company pays
  counted: boolean
}

export interface TripSummary {
  id: string
  name: string
  startDate: string | null
  endDate: string | null
  flights: TripFlightLine[]
  flightsTotal: number
  expensesTotal: number
  total: number
}

const NOT_FLOWN = new Set(['rejected', 'cancelled'])

export function summariseTrip(
  trip: { id: string; name: string | null; travel_date: string | null },
  bookings: { id: string; pnr: string | null; status: string; total_cost: number; itinerary: unknown }[],
  expensesTotal: number,
): TripSummary {
  const flights: TripFlightLine[] = bookings.map(b => {
    const legs = flownLegs(b.itinerary)
    return {
      id: b.id,
      pnr: b.pnr,
      status: b.status,
      route: legs.map(l => `${l.origin!.code} → ${l.destination!.code}`).join(' · ') || 'Flight',
      departs: legs[0]?.origin?.dateTime?.slice(0, 16) ?? null,
      fare: Number(b.total_cost) || 0,
      counted: !NOT_FLOWN.has(b.status),
    }
  })
  const flown = bookings.filter(b => !NOT_FLOWN.has(b.status)).flatMap(b => flownLegs(b.itinerary))
  const departures = flown.map(l => l.origin!.dateTime!).sort()
  const arrivals = flown.map(l => l.destination!.dateTime!).sort()
  const flightsTotal = round2(flights.filter(f => f.counted).reduce((a, f) => a + f.fare, 0))
  return {
    id: trip.id,
    name: trip.name || 'Trip',
    startDate: departures[0]?.slice(0, 10) ?? trip.travel_date,
    endDate: arrivals.length ? arrivals[arrivals.length - 1].slice(0, 10) : null,
    flights: flights.sort((a, b) => (a.departs ?? '').localeCompare(b.departs ?? '')),
    flightsTotal,
    expensesTotal: round2(expensesTotal),
    total: round2(flightsTotal + expensesTotal),
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100

// For a claim's pages. Null when the claim has no trip, or the trip is gone.
export async function tripSummary(db: Queryable, clientId: string, tripId: string | null, travellerId: string): Promise<TripSummary | null> {
  if (!tripId) return null
  const trip = await tripsRepo.trip(db, tripId)
  if (!trip || trip.client_id !== clientId) return null
  const [bookings, expenses] = await Promise.all([
    bookingsRepo.forTrip(db, tripId),
    expensesRepo.forTrip(db, clientId, tripId, travellerId),
  ])
  const expensesTotal = expenses.filter(e => e.line_status !== 'rejected').reduce((a, e) => a + Number(e.amount), 0)
  return summariseTrip(trip, bookings, expensesTotal)
}
