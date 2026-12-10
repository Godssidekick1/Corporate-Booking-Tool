import { requireUser } from '@/app/lib/auth/session'
import { NextRequest } from 'next/server'
import { travellerItinerary } from '@/app/lib/book/travellerView'
import { db } from '@/app/lib/db'
import * as approvals from '@/app/lib/repositories/approvals'
import * as bookings from '@/app/lib/repositories/bookings'
import * as trips from '@/app/lib/repositories/trips'
import * as employees from '@/app/lib/repositories/employees'
import { route } from '@/app/lib/http/handler'
import { parsePageParams } from '@/app/lib/pagination'
import { queueFilter } from '@/app/lib/approval-engine/queueFilter'

// ── GET /api/approvals ───────────────────────────────────────────────────
// Returns everything the logged-in employee needs to act on their approval
// queue: pending rows where they're the assigned approver (no time limit —
// these need action regardless of age), plus a 30-day history of decisions
// they've already made (approved/rejected), each enriched with the
// traveler's name and the booking's route/cost/dates so the manager isn't
// staring at a bare bookingId.
//
// The pending list can be searched, filtered and sorted (?q, verdict, kind,
// when, sort: app/lib/approval-engine/queueFilter.ts), across every page, and
// comes with each filter's count for the chips (user, 2026-12-09: a manager
// with hundreds waiting could not find one person). Each request says when
// it departs and whether that has passed.
//
// An approver signs off what the COMPANY spends, which is the sell total —
// and it is the figure policy was evaluated against, so showing the airline
// figure here would put a number next to a verdict that was not computed from
// it. bookings.approvalSummaries returns the sell total as total_cost and never
// selects the airline figure: an approver is an ordinary employee, and a markup
// they could read out of a network response is not hidden.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (req: NextRequest) => {
  const summaryOnly = req.nextUrl.searchParams.get('summary') === '1'

  const user = await requireUser()

  const caller = await employees.traveller(db, user.id)

  if (!caller) {
    return Response.json({ error: 'Employee record not found' }, { status: 404 })
  }

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  // Both lists are paged, each with its own page number, so the tabs page
  // independently. The dashboard summary needs counts and the oldest three,
  // not the queue: those are counted in SQL.
  const sp = req.nextUrl.searchParams
  const pendingParams = parsePageParams(new URLSearchParams({ page: sp.get('pendingPage') ?? '1' }))
  const historyParams = parsePageParams(new URLSearchParams({ page: sp.get('historyPage') ?? '1' }))
  const NONE = { rows: [] as approvals.QueueRow[], total: 0 }
  // Waiting ten hours or more: flagged on the dashboard and the queue alike.
  const URGENT_MS = 10 * 60 * 60 * 1000
  const urgentBefore = new Date(Date.now() - URGENT_MS).toISOString()

  // The dashboard summary always takes the plain queue, oldest first.
  const filter = queueFilter(summaryOnly ? new URLSearchParams() : sp)
  const [pendingPage, historyPage, facets] = await Promise.all([
    // Oldest-waiting first unless sorted by newest or by departure.
    approvals.pendingFor(db, caller.id, summaryOnly ? { from: 0, to: 2 } : pendingParams, filter),
    // History is only needed for the full page, not the dashboard summary —
    // skip the query entirely rather than fetch and discard it.
    summaryOnly ? Promise.resolve(NONE) : approvals.decidedSince(db, caller.id, thirtyDaysAgo, historyParams),
    summaryOnly ? Promise.resolve(null) : approvals.pendingFacets(db, caller.id, filter),
  ])
  const pending = pendingPage.rows
  const history = historyPage.rows

  const allApprovals = [...pending, ...history]

  if (allApprovals.length === 0) {
    return Response.json(summaryOnly
      ? { ok: true, pendingCount: 0, oldestNames: [] }
      : { ok: true, pending: [], history: [], pendingTotal: 0, historyTotal: 0, urgentCount: 0, pageSize: pendingParams.pageSize, facets })
  }

  // A row approves a booking (air approval) or a trip (its sign-off).
  const bookingIds = Array.from(new Set(allApprovals.flatMap(a => a.booking_id ? [a.booking_id] : [])))
  const summaries = await bookings.approvalSummaries(db, bookingIds)
  const bookingById = new Map(summaries.map(b => [b.id, b]))

  // Trip sign-offs: the trip as a card, and its bookings (each one already
  // through its own air approval, if it needed it, when it was booked).
  const tripIds = Array.from(new Set(allApprovals.flatMap(a => a.trip_id ? [a.trip_id] : [])))
  const [tripCards, tripBookings] = summaryOnly
    ? [await trips.cards(db, tripIds), []]
    : await Promise.all([trips.cards(db, tripIds), bookings.forTrips(db, tripIds)])
  const tripById = new Map(tripCards.map(t => [t.id, t]))
  const bookingsByTrip = new Map<string, typeof tripBookings>()
  for (const b of tripBookings) bookingsByTrip.set(b.trip_id, [...(bookingsByTrip.get(b.trip_id) ?? []), b])

  const travellers = await employees.travellerCards(db, Array.from(new Set([
    ...summaries.map(b => b.employee_id), ...tripCards.map(t => t.traveller_id),
  ])))
  const travelerById = new Map(travellers.map(t => [t.id, t]))

  if (summaryOnly) {
    // Oldest 3 — pending is already ordered by created_at, so this is just the
    // first 3 traveler names, not a re-sort.
    const oldestNames = pending
      .slice(0, 3)
      .map(a => {
        const booking = a.booking_id ? bookingById.get(a.booking_id) : undefined
        const tripCard = a.trip_id ? tripById.get(a.trip_id) : undefined
        const travellerId = booking?.employee_id ?? tripCard?.traveller_id
        const traveler = travellerId ? travelerById.get(travellerId) : undefined
        return traveler?.full_name ?? 'Unknown traveler'
      })

    // Same 10-hour urgency threshold as the full approvals page — surfaced
    // here too so the dashboard summary can flag it before the approver
    // even opens the queue.
    const counts = await approvals.pendingCounts(db, caller.id, urgentBefore)

    return Response.json({
      ok: true,
      pendingCount: counts.pending,
      urgentCount: counts.urgent,
      oldestNames,
    })
  }

  function enrich(a: approvals.QueueRow & { departs?: string | null }) {
    const booking = a.booking_id ? bookingById.get(a.booking_id) : undefined
    const tripCard = a.trip_id ? tripById.get(a.trip_id) : undefined
    const travellerId = booking?.employee_id ?? tripCard?.traveller_id
    const traveler = travellerId ? travelerById.get(travellerId) : undefined
    return {
      approvalId: a.id,
      kind: a.trip_id ? 'trip' as const : 'booking' as const,
      bookingId: a.booking_id,
      tripId: a.trip_id,
      tier: a.tier,
      status: a.status,
      reason: a.reason,
      decisionNote: a.decision_note,
      verdict: a.verdict,
      createdAt: a.created_at,
      actionedAt: a.actioned_at,
      // Passed on to this approver after waiting too long (escalation).
      escalatedFromName: a.escalated_from_name,
      // The first departure (local time), and whether it has gone: a flight
      // that has left is never approved in bulk.
      departs: a.departs ?? null,
      departed: !!a.departs && a.departs < filter.now,
      booking: booking ? {
        bookingType: booking.booking_type,
        totalCost: booking.total_cost,
        // Projected like every other employee-facing booking read: no
        // provider session keys or stored fare options.
        itinerary: travellerItinerary(booking.itinerary),
        policyVerdict: booking.policy_verdict,
        status: booking.status,
        // "Requested by … for …" when someone booked it on the traveller's behalf.
        bookedByName: booking.booked_by_name,
        // A guest's booking is tagged; personal trips never reach approval.
        forGuest: booking.for_guest,
        // What the fare was chosen from (sell-side search figures), when the
        // search was kept: the cheapest fare on the flight and that day.
        ...(booking.choice_context ? { choice: booking.choice_context } : {}),
        // The price approval was asked at, only when a refresh has moved the
        // fare since: the card shows "requested at ₹X · up ₹Y (+Z%)".
        ...(booking.requested_total != null && Math.abs(Number(booking.requested_total) - Number(booking.total_cost)) >= 0.5
          ? { requestedTotal: Number(booking.requested_total) } : {}),
      } : null,
      // A trip sign-off: the trip and what is in it, sell-side.
      trip: tripCard ? {
        ...tripCard,
        bookings: (bookingsByTrip.get(tripCard.id) ?? []).map(b => ({
          id: b.id, bookingType: b.booking_type, status: b.status, pnr: b.pnr, totalCost: b.total_cost,
          itinerary: travellerItinerary(b.itinerary),
        })),
      } : null,
      traveler: traveler ? {
        fullName: traveler.full_name,
        email: traveler.email,
        department: traveler.department,
      } : null,
    }
  }

  return Response.json({
    ok: true,
    pending: pending.map(enrich),
    history: history.map(enrich),
    pendingTotal: pendingPage.total,
    urgentCount: (await approvals.pendingCounts(db, caller.id, urgentBefore)).urgent,
    historyTotal: historyPage.total,
    pageSize: pendingParams.pageSize,
    facets,
  })
})
