import { resolveActor, refuse } from '@/app/lib/book/bookingActor'
import { POLICY_REASONS, reasonProblem } from '@/app/lib/book/policyReasons'
import { record, recordStandalone } from '@/app/lib/audit/record'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import * as trips from '@/app/lib/repositories/trips'
import * as bookings from '@/app/lib/repositories/bookings'
import { choiceContext, type ChoiceContext } from '@/app/lib/policy/lowestLogicalFare'
import { route } from '@/app/lib/http/handler'
import { amadeus, AmadeusError, CustomerInfo } from '@/app/lib/amadeus/client'
import { providerFailure, alreadyOnFlightQuestion } from '@/app/lib/book/providerErrors'
import { NextRequest } from 'next/server'
import { checkBookingAgainstPolicy, type RuleEngineResult } from '@/app/lib/rule-engine/checkBookingAgainstPolicy'
import { buildPolicyInputsFromFlight } from '@/app/lib/rule-engine/buildPolicyInputs'
import { policyListsFor } from '@/app/lib/rule-engine/policyLists'
import { refusalFor } from '@/app/lib/policy/searchFilter'
import { startApprovalForBooking, buildReason } from '@/app/lib/approval-engine/resolveApprovalTier'
import { stampDealCodes } from '@/app/lib/deal-codes/stampBooking'
import { stampFop } from '@/app/lib/fop/stampFop'
import { loadClientGates } from '@/app/lib/clients/clientGates'
import { bookingRightsFor } from '@/app/lib/rule-engine/bookingRights'
import { QUOTE_EXPIRED_MESSAGE } from '@/app/lib/book/quoteHold'
import { passengerProblems } from '@/app/lib/book/passengerChecks'
import type { FlatFlightResult } from '@/app/lib/book/types'
import { rulesForQuote } from '@/app/lib/book/quoteFareRules'

// add-passenger's own try at the fare rules runs beside the airline's passenger
// call (a few seconds); this caps it so it can never hold a booking up long.
const ADD_PASSENGER_RULES_WAIT_MS = 12_000

// ── POST /api/book/add-passenger ─────────────────────────────────────────────
// Third step in the booking chain (search → price → add-passenger → book →
// ticket). This is where a `bookings` row is first created — everything
// before this point (search results, pricing) lives only in the frontend's
// state, since nothing has committed yet.
//
// Booking for someone else: employee_id is the TRAVELLER (their policy, their
// approval chain, their client's commercials) and booked_by is whoever made it
// (app/lib/book/bookingActor.ts).
//
// Policy + Approval Engine: right after the bookings row is inserted, we run
// checkBookingAgainstPolicy to get a verdict (green/amber/red), then hand
// that to startApprovalForBooking to see whether the employee's assigned
// approval_chain requires a human tier before Book (/api/book/booking) is
// allowed to fire. The booking lands in one of:
//   - 'approved'         — no chain assigned, or the verdict didn't meet any
//                          tier's threshold. Employee can call Book right away.
//   - 'pending_approval' — a tier-1 approvals row was created; employee must
//                          wait for approver_id to act before Book is allowed.
// /api/book/booking's gate (status must be 'approved') enforces this
// server-side regardless of what the frontend does.
// ─────────────────────────────────────────────────────────────────────────────

interface AddPassengerBody {
  // Carried forward from /book/price and the original search result —
  // the frontend is the source of truth for these until this call succeeds.
  key: string              // Key from the Pricing response (/api/book/price) — a
                            // distinct UUID, NOT the search result's FlightKey.
                            // Each step (Availability -> Pricing -> AddPassenger)
                            // hands back its own Key for the next step to use;
                            // they are never the same value.
  pricingKey: string
  provider: string
  resultIndex: string      // ResultIndex from /book/price — needed later to
                            // silently re-run Pricing if this booking's
                            // amadeus_key/session has expired by the time
                            // approval comes through and Booking is called.
  referenceNo: string      // ReferenceNo from /book/price
  totalFare: number        // Grand total from /book/details — priced fare
                            // PLUS any seat selection fees, already summed
                            // client-side. Becomes bookings.total_cost, and
                            // is what's actually charged/policy-checked.
  seatFees?: number        // Just the seat-fee portion of totalFare above,
                            // kept separately so the fare breakdown can
                            // show it as its own line item rather than
                            // silently folding it into a bigger fare number.
  currency: string
  isRefundable: boolean
  fareType: string
  passengerBreakup: unknown
  isNdc?: boolean
  searchKey?: string       // availabilityKey from /book/search, for traceability only
  tripId?: string          // trip this booking belongs to, if started from a trip's workspace
  itinerary: unknown       // the FlatFlightResult the traveler selected, for bookings.itinerary

  // Passenger details for this booking
  customerInfo: CustomerInfo

  // Booking for someone else; absent = oneself.
  travellerId?: string
  // Why an amber or red fare goes ahead: the travel desk at a CBT-only client
  // always, everyone else when their company asks for it.
  policyReasonCode?: string
  policyReasonNote?: string
  // A personal trip (when the company allows them); absent = business.
  purpose?: 'business' | 'personal'
  // Booked for a guest, someone who is not an employee (when allowed).
  forGuest?: boolean
  // Booking anyway, after being told the traveller already holds a booking on
  // the same route and day (when the company warns rather than blocks).
  confirmDuplicate?: boolean
  // A domestic round trip booked as two one-way fares. 'first' is the onward:
  // created, then left waiting (not sent for approval) for its return.
  // 'second' is the return, naming the onward: the two are linked and ONE
  // approval is raised for the pair, judged by the worse of the two verdicts.
  pair?: { role: 'first' } | { role: 'second'; withBookingId: string }
}

// How long an onward waits for its return before it can no longer be paired.
const PAIR_WINDOW_MS = 3 * 60 * 60 * 1000
const VERDICT_RANK: Record<string, number> = { green: 0, amber: 1, red: 2 }

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()

  const body: AddPassengerBody = await req.json()

  // Who travels. Booking for oneself keeps its refusals: a CBT-only client's
  // people are refused here, since their travel desk books for them.
  const actor = await resolveActor(db, user, body.travellerId)
  if (!actor.ok) return refuse(actor)
  const employee = actor.actor.traveller
  const {
    key, pricingKey, provider, resultIndex, referenceNo, totalFare, seatFees, currency, isRefundable, fareType,
    passengerBreakup, isNdc, searchKey, tripId, itinerary, customerInfo,
  } = body

  if (!key || !pricingKey || !provider || !referenceNo || totalFare === undefined) {
    return Response.json(
      { error: 'key, pricingKey, provider, referenceNo, and totalFare are required' },
      { status: 400 }
    )
  }

  if (!customerInfo?.PassengerDetails?.length) {
    return Response.json({ error: 'customerInfo.PassengerDetails must include at least one passenger' }, { status: 400 })
  }

  // Before anything reaches the airline: names, ages on the travel date,
  // infants against adults, the same person twice, passport expiry and the
  // contact details -- each of which the airline refuses later, often with no
  // reason given (app/lib/book/passengerChecks.ts).
  const firstFlight = (itinerary as FlatFlightResult | undefined)?.journeys?.[0] ?? (itinerary as FlatFlightResult | undefined)
  const problem = passengerProblems(customerInfo.PassengerDetails, customerInfo, {
    travelDate: firstFlight?.origin?.dateTime?.slice(0, 10),
  })[0]
  if (problem) {
    return Response.json({
      // kind is internal: the answer keeps its shape (passenger, field, error, code).
      passenger: problem.passenger, field: problem.field, error: problem.error,
      code: problem.kind === 'name' ? 'INVALID_PASSENGER_NAME' : 'INVALID_PASSENGER',
    }, { status: 400 })
  }

  // ── How this company books (Corporate Settings) ───────────────────────────
  // Each refused here, before the airline sees a passenger.
  // Personal trips and guests: the company allows them at all, and the
  // traveller's policy group allows them for their band (bookingRights).
  const gates = await loadClientGates(db, employee.client_id)
  const personal = body.purpose === 'personal'
  const forGuest = body.forGuest === true
  const rights = personal || forGuest ? await bookingRightsFor(db, employee.id, gates) : null
  const whosePolicy = actor.actor.via === 'self' ? 'Your travel policy' : "The traveller's travel policy"
  if (personal && rights && !rights.personal.allowed) {
    const error = rights.personal.by === 'company'
      ? 'Your company does not allow personal trips to be booked here.'
      : `${whosePolicy} does not allow personal trips.`
    return Response.json({ error, code: 'PERSONAL_NOT_ALLOWED' }, { status: 403 })
  }
  if (personal && tripId) {
    return Response.json({ error: 'A personal trip cannot go into a business trip.' }, { status: 400 })
  }
  if (forGuest && rights && !rights.guest.allowed) {
    const error = rights.guest.by === 'company'
      ? 'Your company does not allow bookings for guests.'
      : `${whosePolicy} does not allow bookings for guests.`
    return Response.json({ error, code: 'GUEST_NOT_ALLOWED' }, { status: 403 })
  }

  // If this booking is being made under a trip, confirm the trip actually
  // belongs to the TRAVELLER before tagging the booking with it — otherwise
  // a crafted tripId could attach a booking (and its cost) to someone else's
  // trip.
  if (tripId) {
    const trip = await trips.trip(db, tripId)

    if (!trip || trip.created_by !== employee.id) {
      return Response.json({ error: 'Trip not found or not owned by you' }, { status: 403 })
    }

    // A trip sent for sign-off is what the approver is looking at; one signed
    // off is closed. Neither takes another booking -- refused here, before the
    // airline is asked for anything. A rejected trip can take more and be
    // submitted again.
    if (trip.approval_status === 'pending' || trip.approval_status === 'approved') {
      return Response.json({
        error: trip.approval_status === 'pending'
          ? 'This trip is awaiting sign-off, so it cannot take another booking until it is decided.'
          : 'This trip is signed off and cannot take another booking.',
      }, { status: 409 })
    }
  }

  // ── A round trip's return: its onward must still be waiting for it ──────────
  // Checked before the airline sees anyone. The onward must be this
  // traveller's, made by this booker, marked as a pair's first, with no
  // partner yet and nothing sent for approval, and recent.
  const pair = body.pair
  if (pair && pair.role !== 'first' && pair.role !== 'second') {
    return Response.json({ error: 'pair.role must be "first" or "second"' }, { status: 400 })
  }
  const opening = pair?.role === 'second' ? await bookings.pairOpening(db, pair.withBookingId) : null
  if (pair?.role === 'second') {
    const waiting = opening
      && opening.employee_id === employee.id
      && opening.booked_by === user.id
      && opening.pair_id === opening.id
      && opening.partners === 0
      && (opening.status === 'approved' || (opening.status === 'pending_approval' && opening.approval_rows === 0))
      && opening.age_seconds * 1000 < PAIR_WINDOW_MS
    if (!waiting) {
      return Response.json({
        error: 'The onward flight of this round trip can no longer be paired with a return. Search again to book the return.',
        code: 'PAIR_NOT_OPEN',
      }, { status: 409 })
    }
  }

  // ── The quote ──────────────────────────────────────────────────────────────
  // The browser is no longer the source of truth for price, and cannot be: with
  // markup embedded in the fare it holds an inflated figure, and sending that to
  // the airline would quote our own markup to them. The server persisted the
  // airline-side numbers at /api/book/price; this recovers them.
  //
  // `totalFare` still arrives in the body and is deliberately IGNORED for money.
  // It is left in the payload rather than removed so an older client does not
  // 400 mid-deploy, and so the log below can show when the two disagree — which
  // is exactly the signal that markup is working.
  const quote = await bookings.heldQuote(db, key, referenceNo)

  // No client, no quote: /api/book/price only holds one for a company's
  // traveller. Checked here, BEFORE the airline sees the passenger. It must be
  // held for this traveller AND priced by this caller: someone else's quote is
  // not one to book from.
  const clientId = employee.client_id
  if (quote?.expires_at && new Date(quote.expires_at).getTime() < Date.now()) {
    return Response.json({ error: QUOTE_EXPIRED_MESSAGE, code: 'QUOTE_EXPIRED' }, { status: 409 })
  }
  if (!quote || quote.employee_id !== employee.id || quote.priced_by !== user.id || !clientId) {
    // Refused rather than falling back to the browser's number. The fallback is
    // the bug: it would send a marked-up fare to the airline. Re-pricing is one
    // click and always correct.
    return Response.json({
      error: 'This price is no longer held. Please go back and price this flight again.',
      code: 'QUOTE_EXPIRED',
    }, { status: 409 })
  }

  // ── One priced fare, one booking (user, 2026-12-09) ─────────────────────────
  // The passengers page submitted again (Back from the confirm page) sent the
  // same fare a second time: the airline got the passengers twice and a second
  // booking was made, without the trip (cleared after the first). A fare that
  // already has a live booking for this traveller returns THAT booking; nothing
  // is sent to the airline again.
  // A round trip's return is sent as its own request and is not checked here.
  const already = (body as { pair?: { role?: string } }).pair?.role === 'second' ? null : await bookings.liveForReference(db, employee.id, referenceNo)
  if (already) {
    await recordStandalone('booking.duplicate_prevented', {
      entityType: 'booking', entityId: already.id, subjectEmployeeId: employee.id, clientId,
      metadata: { reference_no: referenceNo },
    })
    return Response.json({ ok: true, bookingId: already.id, alreadyBooked: true })
  }

  // What the airline said about this fare when it was priced. The request's
  // own isRefundable only for a quote priced before these were kept.
  const conditions = quote.fare_conditions
  const refundable = conditions?.refundable ?? isRefundable

  // The traveller's blocked airlines and allowed fare types. A held quote means
  // /api/book/price already passed this; checked again because the policy may
  // have changed since, and nothing reaches the airline that it would refuse.
  const refusal = itinerary
    ? refusalFor(itinerary as FlatFlightResult, { fareType, isNdc }, await policyListsFor(db, employee.id))
    : null
  if (refusal) {
    return Response.json({ error: refusal, code: 'POLICY_DISALLOWED' }, { status: 422 })
  }

  // ── The same trip, booked twice ─────────────────────────────────────────────
  // The outbound's route and day against the traveller's live bookings. 'warn'
  // asks once (the screen offers "Book anyway"); 'block' refuses.
  const outbound = (itinerary as FlatFlightResult | undefined)?.journeys?.[0] ?? (itinerary as FlatFlightResult | undefined)
  const day = outbound?.origin?.dateTime?.slice(0, 10)
  if (gates.duplicateCheck !== 'off' && outbound?.origin?.code && outbound.destination?.code && day
      && !(gates.duplicateCheck === 'warn' && body.confirmDuplicate === true)) {
    const existing = await bookings.sameTripBooking(db, employee.id, outbound.origin.code, outbound.destination.code, day)
    if (existing) {
      const what = `${outbound.origin.code} to ${outbound.destination.code} on ${day}${existing.pnr ? ` (PNR ${existing.pnr})` : ''}`
      return Response.json(gates.duplicateCheck === 'block'
        ? { error: `This traveller already has a booking from ${what}. Your company does not allow a second one.`, code: 'DUPLICATE_BOOKING', existingBookingId: existing.id }
        : { error: `This traveller already has a booking from ${what}. Book this one as well?`, code: 'DUPLICATE_WARNING', existingBookingId: existing.id },
      { status: 409 })
    }
  }

  // ── The traveller already on this flight ────────────────────────────────────
  // Whatever the company's own duplicate setting (that one is about the same
  // route and day): the airline itself usually refuses a further booking of a
  // person already on a flight, at confirmation, with no reason given. Asked
  // once, before the airline sees the passenger (the same "Book anyway" as the
  // duplicate warning); confirming goes ahead.
  if (day && body.confirmDuplicate !== true) {
    const flights = ((itinerary as FlatFlightResult | undefined)?.legs ?? [])
      .map(l => `${l.airlineCode ?? ''}${l.flightNumber ?? ''}`.toUpperCase())
      .filter(f => f.length > 2)
    const held = await bookings.sameFlightBookings(db, employee.id, flights, day)
    if (held.length) {
      return Response.json({
        error: alreadyOnFlightQuestion({ flight: flights[0], day, others: held }),
        code: 'DUPLICATE_WARNING', existingBookingId: held[0].id,
      }, { status: 409 })
    }
  }

  const airlineComponents = quote.airline_components as { total?: number } | null
  const airlineTotal = Number(airlineComponents?.total ?? 0)
  const seatFeeTotal = Number(seatFees ?? 0)

  // What the airline is owed, and what the corporate is invoiced. Seat fees are
  // an airline charge, so they land on both sides unmarked-up.
  const airlineGrandTotal = airlineTotal + seatFeeTotal
  const sellGrandTotal = Number(quote.sell_total ?? airlineTotal) + seatFeeTotal

  if (Math.abs(Number(totalFare) - sellGrandTotal) > 1) {
    // Not an error — a search can be minutes old and rules are date-windowed.
    // Logged because a persistent gap means the two are computing differently.
    console.info('[add-passenger] browser total differs from the held quote', {
      browser: totalFare, quoted: sellGrandTotal,
    })
  }

  try {
    // Run the Rule Engine BEFORE the airline call and the insert: the verdict
    // is written in the same insert rather than a follow-up update, and the
    // travel desk at a CBT-only client must give a reason for an amber or red
    // fare before any passenger reaches the airline (below). checkBookingAgainstPolicy
    // never throws for a normal policy pass/fail — only a missing/unconfigured
    // policy comes back as ok:false, which we treat as "not evaluated" rather
    // than blocking the booking outright (a TMC config gap shouldn't strand
    // an employee mid-flow).
    const flight = itinerary as FlatFlightResult | undefined
    let policyStatus = 'not_evaluated'
    let policyVerdict: string | null = null
    let policyVerdictDetail: unknown = null
    // What the fare was chosen from, for the approver (bookings.choice_context).
    let choice: ChoiceContext | null = null
    let reason = 'Policy could not be evaluated for this booking.'
    // Needed later for startApprovalForBooking's chain lookup (chains are
    // scoped by band + travel_type) — declared here so it's in scope
    // outside the `if (flight)` block below. Falls back to
    // 'flight_domestic' if itinerary is somehow missing, since chains still
    // need SOME travel_type to look up against; a missing itinerary is
    // already an edge case checkBookingAgainstPolicy can't evaluate either.
    let travelTypeForApproval: string = 'flight_domestic'

    if (flight && personal) {
      // A personal trip is the traveller's own: not judged by company policy.
      // Recorded as not evaluated, which is exactly what it is.
      reason = 'Personal trip: not checked against company policy.'
    } else if (flight) {
      // customerInfo.PassengerDetails[].SeatListDetails is the final, real
      // seat selection at submit time (flat array per passenger, already
      // stripped of legIndex by the frontend — see toSeatListDetails in the
      // details page). Flattened across all passengers here since only the
      // total fee matters for max_seat_selection_fee.
      const selectedSeatFees = customerInfo.PassengerDetails
        .flatMap(p => p.SeatListDetails ?? [])
        .map(seat => seat.SeatFee)

      // Policy is checked against the SELL total — what the company actually
      // spends — not the airline figure. A markup the traveller cannot see is
      // still money leaving the corporate's budget, and a limit that ignored it
      // would approve trips the company never agreed to fund.
      const inputs = buildPolicyInputsFromFlight({
        flight, totalFare: sellGrandTotal, isRefundable: refundable, selectedSeatFees,
        cancelPenalties: conditions?.cancelPenalties,
      })
      travelTypeForApproval = inputs.travelType

      // A failure to check policy must not stop the booking: it is treated as
      // "not evaluated", exactly as an unconfigured policy is. (This ran after
      // the airline call once, where escaping to the catch below would have
      // stranded the passenger at the airline with no record on our side.)
      let ruleResult: RuleEngineResult | null = null
      try {
        // What this traveller's search showed, for the lowest logical fare.
        const shown = searchKey ? await bookings.searchFares(db, searchKey, employee.id) : null
        if (shown) {
          const option = flight.fareOptions?.find(o => o.pricingKey === pricingKey)
          choice = choiceContext(shown, flight.flightKey, pricingKey, {
            name: option?.brandedFareName || option?.brandedFareDescription || fareType || null,
            refundable,
          })
        }
        ruleResult = await checkBookingAgainstPolicy(db, {
          employeeId: employee.id,
          travelType: inputs.travelType,
          totalCost: inputs.totalCost,
          fareFlights: inputs.fareFlights,
          numericValues: inputs.numericValues,
          booleanValues: inputs.booleanValues,
          tierValues: inputs.tierValues,
          search: shown ? { flights: shown, flightKey: flight.flightKey, pricingKey } : undefined,
        })
      } catch (policyErr) {
        console.error('[add-passenger] policy check failed; booking recorded as not evaluated', policyErr)
      }

      if (!ruleResult) {
        // Left as 'not_evaluated' with the default reason.
      } else if (ruleResult.ok) {
        policyStatus = 'evaluated'
        policyVerdict = ruleResult.verdict
        policyVerdictDetail = { breaches: ruleResult.breaches }
        reason = buildReason(ruleResult.breaches)
      } else {
        // no_band / no_policy_group / overlapping_policy_groups /
        // no_policy_rules — leave policyStatus as 'not_evaluated', but
        // still let the booking proceed to the approval step below, which
        // will find no chain outcome to route to and fall back to
        // auto-approved. This matches checkBookingAgainstPolicy's own doc
        // comment: an unconfigured policy blocks Rule Engine feedback,
        // never the booking itself.
        reason = ruleResult.message
      }
    }

    // ── The travel desk at a CBT-only client ─────────────────────────────────
    // Its people cannot book for themselves, so the desk books for them, and
    // policy there is guidance: the verdict is recorded and shown, no approval
    // chain runs, and an amber or red fare needs a reason. Asked for here,
    // before the airline has seen anyone, so a refusal strands nothing.
    // Everywhere else -- SBT and hybrid clients, whoever books -- the
    // traveller's own approval chain decides, below.
    const deskGuidance = actor.actor.via === 'tmc' && actor.actor.bookingMode === 'cbt'
    const outsidePolicy = policyVerdict === 'amber' || policyVerdict === 'red'

    // A company that does not book red fares at all: refused for whoever books,
    // the desk included -- it is the company's rule, not the traveller's.
    if (policyVerdict === 'red' && gates.blockRed) {
      return Response.json({
        error: 'This fare is outside your company\'s travel policy, and your company does not allow those to be booked. Please choose another fare.',
        code: 'POLICY_BLOCKED', verdict: policyVerdict,
      }, { status: 409 })
    }

    // Why an amber or red fare goes ahead. Always asked of the desk at a
    // CBT-only client (no approver will look at it); asked of everyone when
    // the company says so, and then it rides along to the approver as well.
    const policyReason = outsidePolicy && (deskGuidance || gates.outOfPolicyReasonRequired)
      ? { code: body.policyReasonCode, note: body.policyReasonNote?.trim() || null }
      : null
    if (policyReason) {
      const problem = reasonProblem(policyReason.code, policyReason.note)
      if (problem) {
        return Response.json({
          error: problem, code: 'POLICY_REASON_REQUIRED', verdict: policyVerdict, reasons: POLICY_REASONS,
        }, { status: 400 })
      }
    }
    const deskReason = deskGuidance ? policyReason : null
    // The approver reads the reason beside the breach.
    if (policyReason && !deskGuidance) {
      const label = POLICY_REASONS.find(r => r.code === policyReason.code)?.label ?? String(policyReason.code)
      reason = `${reason}. Reason given: ${policyReason.code === 'other' ? policyReason.note : label}${policyReason.code !== 'other' && policyReason.note ? ` (${policyReason.note})` : ''}`
    }

    // The fare's rules, if the fare page did not get them (the airline was
    // slow): asked once more, alongside the passenger call so most of the wait
    // is hidden behind it (12 s at most), and copied onto the booking below. The TMC's booking page and the
    // refund penalty depend on them. Never fails the booking.
    const rulesPending = rulesForQuote(db, quote, ADD_PASSENGER_RULES_WAIT_MS)

    const result = await amadeus.addPassenger(
      key,
      referenceNo,
      customerInfo,
      // THE AIRLINE FIGURE, never the sell price. This is the line the whole
      // price_quotes table exists to make correct.
      String(airlineGrandTotal),
      String(airlineGrandTotal),
      String(seatFeeTotal)
    )

    // Which negotiated codes applied, frozen at booking time. Never throws and
    // never blocks: deal codes are advisory today, since the aggregator API has
    // no field to carry one. Recorded so a counsellor can key it into the GDS
    // and finance can reconcile the rate.
    // Both are advisory and neither can block: the aggregator has no field for
    // a tour code, and its Payment object's contract is undocumented. Resolved
    // in parallel since neither depends on the other.
    const [resolvedDealCodes, resolvedFop] = await Promise.all([
      stampDealCodes(db, clientId, flight ?? null),
      stampFop(db, clientId, flight ?? null, { travellerId: employee.id, travellerPays: personal }),
    ])

    // Insert immediately after a successful AddPassenger call — this is the
    // first point in the flow where we have a real ReferenceNo tied to real
    // passenger data, so it's the right moment to start persisting state.
    // Booking/Ticket steps update this same row rather than inserting again.
    let booking: { id: string }
    try {
      booking = await bookings.insert(db, {
        resolved_deal_codes: resolvedDealCodes,
        resolved_fop: resolvedFop,
        client_id: clientId,
        employee_id: employee.id,
        booked_by: user.id,
        booking_type: 'flight',
        status: 'pending_approval',
        // total_cost keeps its existing meaning — what the AIRLINE charges — so
        // /api/tmc/stats and every other reader of it stay correct. sell_total
        // is the new number: what the corporate is invoiced.
        total_cost: airlineGrandTotal,
        sell_total: sellGrandTotal,
        commercials: quote.commercials,
        provider,
        provider_order_id: referenceNo,
        amadeus_key: key,
        pricing_key: pricingKey,
        result_index: resultIndex ?? null,
        search_key: searchKey ?? null,
        trip_id: tripId ?? null,
        is_ndc: isNdc ?? null,
        itinerary: itinerary ?? null,
        traveler_snapshot: customerInfo,
        fare_breakdown: { currency, isRefundable: refundable, fareType, passengerBreakup, seatFees: seatFees ?? 0 },
        policy_status: policyStatus,
        policy_verdict: policyVerdict,
        policy_verdict_detail: policyVerdictDetail,
        policy_reason_code: policyReason?.code ?? null,
        policy_reason_note: policyReason?.note ?? null,
        purpose: personal ? 'personal' : 'business',
        for_guest: forGuest,
        // The airline's rules as priced: the traveller's booking shows them,
        // and the TMC prices a refund's airline penalty from them.
        fare_rules: (await rulesPending).rules,
        choice_context: choice,
      })
    } catch (insertError) {
      // The airline has the passenger data and we do not have a booking row.
      // This is the only failure in the flow where the two sides disagree about
      // whether something happened, and the reference number is the only thread
      // back to it — so it is returned as its own field rather than buried in a
      // sentence the UI renders as one line of red text, and the client gives
      // it a screen of its own.
      console.error('Failed to persist booking after AddPassenger', insertError, { referenceNo })
      return Response.json({
        ok: false,
        code: 'ORPHANED_PNR',
        referenceNo,
        error:
          'Your passenger details reached the airline, but we could not save the booking on our side. ' +
          'Nothing has been ticketed and you have not been charged. Please quote the reference below to your travel desk.',
      }, { status: 500 })
    }

    // The request, in the audit trail: what was asked for, how policy judged it,
    // who booked it for whom. Its own write: the booking already stands.
    {
      const first = (itinerary as FlatFlightResult | undefined)?.journeys?.[0] ?? (itinerary as FlatFlightResult | undefined)
      await recordStandalone('booking.requested', {
        entityType: 'booking', entityId: booking.id, subjectEmployeeId: employee.id, clientId,
        metadata: {
          route: first?.origin?.code && first?.destination?.code ? `${first.origin.code}-${first.destination.code}` : null,
          departs: first?.origin?.dateTime ?? null,
          sell_total: sellGrandTotal,
          verdict: policyVerdict,
          reason_code: policyReason?.code ?? null,
          reason_note: policyReason?.note ?? null,
          booked_via: actor.actor.via,
          trip_id: tripId ?? null,
          purpose: personal ? 'personal' : 'business',
          for_guest: forGuest,
          pair: pair?.role ?? null,
        },
      })
    }

    // Resolve whether a human approval tier is required. If not, flip the
    // booking straight to 'approved' so /api/book/booking's gate lets it
    // through immediately. requiresApproval is false for three distinct
    // reasons, all handled the same way here: no chain assigned to this
    // employee for this category, the verdict didn't meet any tier's
    // min_verdict threshold, or the first eligible tier was approver_type
    // 'self' (exempt from approval — startApprovalForBooking already
    // logged that as its own approvals row with status 'approved').
    let finalStatus = 'pending_approval'
    // Linked first: a pair's status updates below reach both rows. Not fatal:
    // an unlinked booking still stands on its own and can be cancelled.
    try {
      if (pair?.role === 'first') await bookings.markPairFirst(db, booking.id)
      if (pair?.role === 'second' && opening) await bookings.linkToPair(db, booking.id, opening.id)
    } catch (linkErr) {
      console.error('[add-passenger] could not link the round trip pair', linkErr)
    }
    // The approval subject for a pair is its first booking.
    const chainSubject = pair?.role === 'second' && opening ? opening.id : booking.id
    const setBoth = async (status: string) => {
      await bookings.setStatus(db, booking.id, status)
      if (chainSubject !== booking.id) await bookings.setStatus(db, chainSubject, status)
    }

    if (personal) {
      // The traveller's own trip: no company approval to ask for.
      finalStatus = 'approved'
      await bookings.setStatus(db, booking.id, 'approved')
    } else if (deskGuidance) {
      // No chain at a CBT-only client (above). Going ahead outside policy is
      // the decision an approval would have recorded, so it is recorded here.
      finalStatus = 'approved'
      await bookings.setStatus(db, booking.id, 'approved')
      if (deskReason) {
        try {
          await record(db, 'booking.desk_override', {
            entityType: 'booking', entityId: booking.id, subjectEmployeeId: employee.id, clientId, tmcId: user.employee?.tmcId ?? null,
            metadata: { verdict: policyVerdict, reason_code: deskReason.code, reason_note: deskReason.note },
          })
        } catch (auditErr) {
          // The booking stands either way; the reason is on the row itself.
          console.error('[add-passenger] could not audit a desk override', auditErr)
        }
      }
    } else if (pair?.role === 'first') {
      // The onward of a round trip waits for its return: one approval is raised
      // for both once the return's passengers are in. It stays
      // pending_approval with nothing sent; cancelling it withdraws it.
      finalStatus = 'pending_approval'
    } else {
      // A pair's return: judged with its onward, as one request. The worse of
      // the two verdicts decides which steps run; the approver reads both.
      const onwardVerdict = opening?.policy_verdict ?? null
      const verdictForChain = pair?.role === 'second' && onwardVerdict
        && (VERDICT_RANK[onwardVerdict] ?? 0) > (VERDICT_RANK[policyVerdict ?? 'green'] ?? 0)
        ? onwardVerdict : policyVerdict
      const reasonForChain = pair?.role === 'second' && opening
        ? `Onward flight: ${buildReason((opening.policy_verdict_detail?.breaches ?? []) as Parameters<typeof buildReason>[0])}. Return flight: ${reason}`
        : reason
      try {
        const outcome = await startApprovalForBooking(db, {
          bookingId: chainSubject,
          clientId,
          employeeId: employee.id,
          travelType: travelTypeForApproval,
          verdict: (verdictForChain as 'green' | 'amber' | 'red') ?? 'green',
          reason: reasonForChain,
        })

        if (!outcome.requiresApproval) {
          finalStatus = 'approved'
          await setBoth('approved')
        } else if (!outcome.approverId) {
          // Chain exists but couldn't resolve a real approver (no manager_id
          // set, or no finance-role employee in the client). Surface this as
          // its own status rather than silently stalling in 'pending_approval'
          // with no approvals row ever created for anyone to act on.
          finalStatus = 'approval_misconfigured'
          await setBoth('approval_misconfigured')
        }
      } catch (approvalErr) {
        console.error('Approval chain resolution failed after booking insert', approvalErr)
        // Booking row already exists at 'pending_approval' — fail safe by
        // leaving it there rather than auto-approving on an internal error.
      }
    }

    return Response.json({
      ok: true,
      bookingId: booking.id,
      referenceNo: result.ReferenceNo,
      status: finalStatus,
      policyVerdict,
      policyVerdictDetail,
      // A round trip: the onward waiting for its return, or the pair it joined.
      ...(pair?.role === 'first' ? { awaitingPair: true } : {}),
      ...(pair?.role === 'second' && opening ? { pairedWith: opening.id } : {}),
    })
  } catch (err) {
    if (err instanceof AmadeusError) return providerFailure(err, 'passenger', user)

    console.error('AddPassenger error:', err)
    return Response.json({ error: 'Could not add passenger details' }, { status: 500 })
  }
})