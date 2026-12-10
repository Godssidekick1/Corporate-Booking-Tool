import { requireUser } from '@/app/lib/auth/session'
import { amadeus, AmadeusError, CustomerInfo } from '@/app/lib/amadeus/client'
import { recordStandalone } from '@/app/lib/audit/record'
import { providerFailure, failureKind, alreadyOnFlightMessage, outcomeUnknown } from '@/app/lib/book/providerErrors'
import * as employees from '@/app/lib/repositories/employees'
import { actingTraveller } from '@/app/lib/book/bookingActor'
import * as bookingsRepo from '@/app/lib/repositories/bookings'
import { route } from '@/app/lib/http/handler'
import { loadClientGates, SELF_BOOKING_OFF } from '@/app/lib/clients/clientGates'
import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import * as clientsRepo from '@/app/lib/repositories/clients'
import { extractPricingDetails } from '@/app/api/book/price/route'
import { priceAgain, fareRoseTooFar } from '@/app/lib/book/repriceBooking'
import { refindFare } from '@/app/lib/book/refindFare'
import { startApprovalForBooking } from '@/app/lib/approval-engine/resolveApprovalTier'

// ── POST /api/book/book ───────────────────────────────────────────────────────
// Fourth step (search → price → add-passenger → book → ticket). Commits the
// booking with the airline. BookingResponse has no PnrNo — the PNR only
// becomes available from the Ticket step, so bookings.pnr stays null here
// and is set in /api/book/ticket instead. This is the point of no easy
// return in the Amadeus flow — cancelBooking exists for after this, but
// there's no "undo AddPassenger" step.
//
// Takes bookingId (from add-passenger's response) rather than re-sending all
// booking details — this route loads what it needs from the bookings row
// itself, so the frontend only needs to carry the id forward from here on.
// ─────────────────────────────────────────────────────────────────────────────

interface BookBody {
  bookingId: string
}

// ── NO TRANSACTION HERE, DELIBERATELY ───────────────────────────────────────
// Every other multi-write route in this codebase has been wrapped in
// transaction(). This one has not, and should not be.
//
// The writes below are single-row status updates on `bookings`, and each is
// separated from the next by a network call to Amadeus — price, addPassenger,
// booking. Wrapping them would mean holding a PostgreSQL transaction open
// across a GDS round trip, taking a row lock hostage to a third party's
// latency and timeout behaviour. That is a well-known way to exhaust a
// connection pool.
//
// It would also not fix anything. The hazard on this path is not a torn write
// across several rows; it is "the airline confirmed and we failed to record
// it" — and no database transaction can roll back a booking that exists in the
// GDS. The compensations already here (mark the booking failed, log loudly,
// hand the traveller the airline's own reference) are the right shape for an
// action that reaches outside the database.
// ─────────────────────────────────────────────────────────────────────────────

// Shared by both the initial Booking attempt and the retry after a
// silent re-price/re-AddPassenger recovery (see the session-expiry catch
// below) — same persistence logic either way.
async function finalizeHeld(
  bookingId: string,
  confirmedBy: string,
  result: Awaited<ReturnType<typeof amadeus.booking>>
) {
  // BookingResponse itself has no top-level PNR — it only appears nested
  // inside AirBookingResponse[0] once the airline confirms. bookings.pnr
  // is also set again in /api/book/ticket (Ticket's response is the
  // authoritative source), so this is a best-effort early capture.
  const pnr = result.AirBookingResponse?.[0]?.PNR ?? null

  let updateError: unknown = null
  try {
    await bookingsRepo.markHeld(db, bookingId, pnr, confirmedBy)
  } catch (err) {
    updateError = err
  }

  if (!updateError) {
    await recordStandalone('booking.booked', { entityType: 'booking', entityId: bookingId, metadata: { pnr, reference_no: result.ReferenceNo ?? null } })
  }

  if (updateError) {
    // The airline has confirmed the booking — this is a persistence
    // failure on our side, not a booking failure. There's no PNR at this
    // stage (BookingResponse doesn't return one — only Ticket does), so
    // there's nothing further to surface beyond the reference itself.
    console.error('Booking confirmed by airline but failed to save status', updateError, { bookingId, referenceNo: result.ReferenceNo })
    return Response.json({
      ok: true,
      bookingId,
      referenceNo: result.ReferenceNo,
      status: 'held',
      warning: 'Booking confirmed but there was an issue saving it — contact support with this reference if it does not appear in your bookings shortly.',
    })
  }

  return Response.json({
    ok: true,
    bookingId,
    referenceNo: result.ReferenceNo,
    status: 'held',
  })
}

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()

  // Body first, so the booking id is available to overlap its read with the
  // employee lookup. The two are independent and each costs a round trip to a
  // remote database; running them back to back simply added the two together.
  const { bookingId }: BookBody = await req.json()

  if (!bookingId) {
    return Response.json({ error: 'bookingId is required' }, { status: 400 })
  }

  const [me, booking] = await Promise.all([
    employees.traveller(db, user.id),
    bookingsRepo.holdTarget(db, bookingId),
  ])

  if (!me) {
    return Response.json({ error: 'Employee record not found' }, { status: 404 })
  }

  // Corporate Settings gates. Still checked before anything is concluded about
  // the booking row — a client who cannot book should get a clear refusal, not a
  // 404 chase — even though the row is now fetched alongside the employee rather
  // than after these checks. Fetching it earlier is not the same as acting on it
  // earlier, and the refusal order a caller sees is unchanged.
  //
  // This route creates the PNR, which in this app IS the hold: booking and
  // ticketing are separate routes, so a confirmed-but-unticketed booking is
  // exactly what "hold" means. Both switches therefore land here.
  //
  // Whose booking it is: the traveller's, acted on by them or by someone who
  // may book for them (the booker or traveller may confirm). Anyone else is
  // treated as themself, and refused below exactly as before.
  const { traveller: employee, onBehalf } = await actingTraveller(db, user, me, booking)
  const gates = await loadClientGates(db, employee.client_id)

  // Self-booking off (a CBT-only client) refuses a traveller's OWN bookings.
  // One their travel desk made for them may still be confirmed, by either.
  const deskMade = booking !== null && booking.booked_by !== booking.employee_id
  if (!gates.selfBooking && !onBehalf && !deskMade) {
    return Response.json({ error: SELF_BOOKING_OFF }, { status: 403 })
  }
  if (!gates.bookingActivation) {
    return Response.json(
      { error: 'Booking is switched off for this account. Contact your travel desk.' },
      { status: 403 }
    )
  }
  if (!gates.holdActivation) {
    return Response.json(
      { error: 'Holding a booking is switched off for this account. Contact your travel desk.' },
      { status: 403 }
    )
  }

  if (!booking) {
    return Response.json({ error: 'Booking not found' }, { status: 404 })
  }

  // The traveller, or someone who may book for them (actingTraveller above).
  if (booking.employee_id !== employee.id) {
    return Response.json({ error: 'Not authorized to act on this booking' }, { status: 403 })
  }

  // Status gate: only 'approved' may proceed to the real airline Book call —
  // NOT 'passenger_added' (that status no longer exists in the flow at all).
  // add-passenger now inserts bookings at 'pending_approval', then the
  // Approval Engine (see resolveApprovalTier.ts) either flips it straight to
  // 'approved' (no chain assigned, or verdict didn't meet any tier's
  // threshold) or leaves it pending a human approver. This gate is what
  // actually enforces that server-side — the frontend's confirm page only
  // shows the Confirm button once status is 'approved', but that's a UX
  // nicety, not the real enforcement. Someone hitting this endpoint directly
  // with a pending/misconfigured/rejected bookingId must still be blocked here.
  if (booking.status !== 'approved') {
    return Response.json({
      error: booking.status === 'pending_approval'
        ? 'This booking is still awaiting approval. It cannot be confirmed with the airline until an approver signs off.'
        : booking.status === 'approval_misconfigured'
        ? 'This booking needs approval but no approver could be found (e.g. no manager is assigned). Contact your TMC or corporate admin to fix the reporting hierarchy, then try again.'
        : booking.status === 'rejected'
        ? 'This booking was rejected during approval and cannot be confirmed with the airline.'
        : `This booking is at status "${booking.status}" — expected "approved" before calling Book. It may have already been booked, rejected, or passenger details haven't been submitted yet.`,
    }, { status: 409 })
  }

  if (!booking.amadeus_key || !booking.provider_order_id || !booking.provider) {
    // Shouldn't happen for a booking that reached 'approved' (both are set
    // at AddPassenger time, before pending_approval/approved is possible),
    // but fail with a clear message rather than calling Booking with a
    // missing key.
    console.error('Booking is approved but missing amadeus_key/provider_order_id', { bookingId })
    return Response.json({
      error: 'This booking is missing required data and cannot be confirmed with the airline. Please contact support.',
    }, { status: 500 })
  }

  const provider = booking.provider

  // ── An earlier attempt the airline never answered ─────────────────────────
  // The airline may have made the booking anyway. Ask it first, and record
  // what it says; book again only if it says the booking failed. If it still
  // can't say, refuse rather than risk a second PNR.
  if (booking.provider_unconfirmed === 'booking') {
    const { state, response } = await amadeus.bookingStatus(booking.provider_order_id, provider)
    if ((state === 'held' || state === 'ticketed') && response) {
      await bookingsRepo.clearUnconfirmed(db, bookingId)
      return finalizeHeld(bookingId, user.id, response)
    }
    if (state === 'unknown') {
      return Response.json({
        error: 'We still can’t tell from the airline whether this booking went through, so it hasn’t been sent again. Please try again in a few minutes, or contact your travel desk.',
        code: 'OUTCOME_UNKNOWN',
      }, { status: 409 })
    }
    // Failed or cancelled at the airline: nothing was made, so booking again is safe.
    await bookingsRepo.clearUnconfirmed(db, bookingId)
  }

  try {
    let bookingKey: string = booking.amadeus_key
    let bookingReferenceNo: string = booking.provider_order_id

    try {
      const result = await amadeus.booking(bookingKey, bookingReferenceNo, provider)
      return await finalizeHeld(bookingId, user.id, result)
    } catch (err) {
      // A booking that sat in pending_approval for a while can outlive the
      // GDS-side session tied to its stored amadeus_key/provider_order_id —
      // by the time an approver acts, "Result Session Expired" (or similar)
      // comes back from Booking even though withSession already re-auths
      // and retries once internally. That internal retry only refreshes
      // SessionID; it replays the SAME Key, which is itself scoped to the
      // now-dead session and can't be revived by re-authenticating alone.
      //
      // Recovery: replay Pricing -> AddPassengerDetails from what's already
      // stored on this row (search_key, pricing_key, result_index,
      // total_cost, traveler_snapshot) to mint a fresh Key/ReferenceNo under
      // the current session, save those onto the booking, then retry
      // Booking exactly once more. Only attempted for a session/key-expiry
      // style failure — any other Booking failure (fare bust, seat gone,
      // etc.) falls straight through to the normal error path below rather
      // than masking a real failure behind a confusing re-price attempt.
      const isStaleKey =
        err instanceof AmadeusError &&
        /session/i.test(err.message)

      if (!isStaleKey) throw err

      if (!booking.search_key || !booking.pricing_key || !booking.result_index || !booking.traveler_snapshot) {
        // Can't recover without the original pricing inputs — surface the
        // original error rather than a confusing "missing data" one.
        console.error('Booking session expired and this booking is missing data needed to auto-recover', {
          bookingId,
          hasSearchKey: !!booking.search_key,
          hasPricingKey: !!booking.pricing_key,
          hasResultIndex: !!booking.result_index,
          hasTravelerSnapshot: !!booking.traveler_snapshot,
        })
        throw err
      }

      console.info('[book/booking] session/key expired — re-pricing and re-submitting passenger details before retrying Booking', { bookingId })

      let freshPricing
      try {
        freshPricing = await amadeus.pricing(
          booking.search_key,
          booking.pricing_key,
          provider,
          booking.result_index
        )
      } catch (pricingErr) {
        // If Pricing ITSELF fails with a session/expiry-style error even
        // right after a fresh Authenticate, the problem isn't the
        // SessionID — it's that the original Availability/search_key is
        // too old to reuse at all. Availability results appear to have
        // their own expiry, separate from (and possibly shorter-lived
        // relative to how long this booking sat waiting for approval
        // than) the session TTL — Amadeus reuses the same generic
        // "Result Session Expired" message for both cases, so there's no
        // way to distinguish them from the error text alone. Once we're
        // here, replaying with the same search_key can't succeed no
        // matter how many times we re-authenticate — the only real fix
        // is a brand new search. Surface that plainly instead of letting
        // a raw GDS error reach the traveler.
        const isAlsoStale = pricingErr instanceof AmadeusError && /session/i.test(pricingErr.message)
        // A brand new search, then: the same flight and fare found again
        // (app/lib/book/refindFare.ts), and the rest of this recovery carries
        // on with its keys -- the fare-rise check, passengers, Booking.
        if (isAlsoStale) {
          try {
            const target = await bookingsRepo.refreshTarget(db, bookingId)
            const again = target ? await refindFare(target) : null
            if (again?.found) {
              freshPricing = again.pricing
              await bookingsRepo.applyRefoundKeys(db, bookingId, again)
              console.info('[book/booking] the stale fare was found again in a fresh search', { bookingId })
            } else if (again) {
              try {
                await bookingsRepo.markFailed(db, bookingId)
              } catch (goneUpdateError) {
                console.error('Failed to mark booking as failed after its fare was gone', goneUpdateError, { bookingId })
              }
              return Response.json({
                error: again.reason === 'flight_gone'
                  ? 'This flight is no longer offered on that day, so the booking can’t be confirmed. Please search again and choose another flight.'
                  : 'This fare is no longer sold on this flight, so the booking can’t be confirmed. Please search again and choose another fare.',
                code: 'FARE_UNAVAILABLE',
              }, { status: 409 })
            }
          } catch (refindError) {
            console.error('[book/booking] could not find the fare again', refindError, { bookingId })
          }
        }
        if (isAlsoStale && !freshPricing) {
          console.error('Recovery re-pricing also failed with a session/expiry error — search_key itself is stale, not just the session', {
            bookingId,
            searchKey: booking.search_key,
            bookingCreatedRelativeToNow: 'unknown — check bookings.created_at for this bookingId',
          })
          try {
            await bookingsRepo.markFailed(db, bookingId)
          } catch (staleUpdateError) {
            console.error('Failed to mark booking as failed after unrecoverable stale search', staleUpdateError, { bookingId })
          }
          return Response.json({
            error: 'This search has expired — it was priced too long ago to confirm with the airline now. Please search for this flight again and re-book.',
            code: 'SEARCH_EXPIRED',
          }, { status: 409 })
        }
        // Found again: carry on below with the fresh price.
        if (!freshPricing) throw pricingErr
      }

      // ── The fare rose after it was approved ────────────────────────────
      // Past the company's threshold (Corporate Settings), the new price is
      // saved and the booking goes back for approval instead of being booked:
      // the approver signed off a price, not "whatever the airline asks now".
      // Measured on the sell total, the figure the approver saw.
      // Whatever the outcome, the booking carries the price it is booked at:
      // the airline's new fare, with commercials and policy worked out again.
      let passengerTotal = String(booking.total_cost)
      const details = extractPricingDetails(freshPricing)
      const target = details ? await bookingsRepo.refreshTarget(db, bookingId) : null
      if (details && target && booking.client_id) {
        const [modes, repriced] = await Promise.all([
          clientsRepo.approvalModes(db, booking.client_id),
          priceAgain(db, target, details),
        ])
        const approvedSell = Number(booking.sell_total ?? booking.total_cost)
        if (modes?.fare_rise_reapproval == null
          || !fareRoseTooFar(approvedSell, repriced.sellTotal, Number(modes.fare_rise_reapproval), modes.fare_rise_reapproval_unit)) {
          await bookingsRepo.applyRefreshedFare(db, bookingId, repriced.fare)
          passengerTotal = String(repriced.totalCost)
        } else {
          const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`
          await bookingsRepo.applyRefreshedFare(db, bookingId, repriced.fare)
          // A new round asks at the new price: refreshes measure from here.
          await bookingsRepo.setRequestedTotal(db, bookingId, repriced.sellTotal)
          await bookingsRepo.setStatus(db, bookingId, 'pending_approval')
          const outcome = await startApprovalForBooking(db, {
            bookingId, clientId: booking.client_id, employeeId: booking.employee_id, travelType: 'flight',
            verdict: (repriced.verdict as 'green' | 'amber' | 'red' | null) ?? 'green',
            reason: `Fare rose from ${inr(approvedSell)} to ${inr(repriced.sellTotal)} after it was approved; ${repriced.reason}`,
            alwaysSend: true,
          })
          if (outcome.requiresApproval) {
            if (!outcome.approverId) await bookingsRepo.setStatus(db, bookingId, 'approval_misconfigured')
            return Response.json({
              error: `The fare rose from ${inr(approvedSell)} to ${inr(repriced.sellTotal)} since it was approved, so it has gone back for approval.`,
              code: 'FARE_ROSE', approvedTotal: approvedSell, newTotal: repriced.sellTotal,
            }, { status: 409 })
          }
          // No chain to send it to (the documented no-chain rule): booked at
          // the new price, which is now on the booking.
          await bookingsRepo.setStatus(db, bookingId, 'approved')
          passengerTotal = String(repriced.totalCost)
        }
      }

      const freshAddPassenger = await amadeus.addPassenger(
        freshPricing.Key,
        freshPricing.ReferenceNo,
        booking.traveler_snapshot as unknown as CustomerInfo,
        passengerTotal,
        passengerTotal
      )

      bookingKey = freshPricing.Key
      bookingReferenceNo = freshAddPassenger.ReferenceNo ?? freshPricing.ReferenceNo

      try {
        await bookingsRepo.refreshProviderSession(db, bookingId, bookingKey, bookingReferenceNo)
      } catch (refreshError) {
        console.error('Re-priced booking successfully but failed to save refreshed key/reference', refreshError, { bookingId })
      }

      const retryResult = await amadeus.booking(bookingKey, bookingReferenceNo, provider)
      return await finalizeHeld(bookingId, user.id, retryResult)
    }
  } catch (err) {
    // No answer (or a dropped connection): the airline may have made the
    // booking. Ask it now; record a booking it has; never call it failed on a
    // guess. Still unknown: marked, so the next attempt asks before booking.
    if (err instanceof AmadeusError && outcomeUnknown(err, 'booking')) {
      const latest = await bookingsRepo.holdTarget(db, bookingId)
      const { state, response } = await amadeus.bookingStatus(latest?.provider_order_id ?? booking.provider_order_id, provider)
      if ((state === 'held' || state === 'ticketed') && response) return finalizeHeld(bookingId, user.id, response)
      if (state === 'unknown') {
        try {
          await bookingsRepo.markUnconfirmed(db, bookingId, 'booking')
        } catch (markError) {
          console.error('[book/booking] could not mark the booking as unconfirmed', markError, { bookingId })
        }
        return providerFailure(err, 'booking', user, { status: 'unconfirmed' })
      }
    }
    if (err instanceof AmadeusError) {
      // Recording the failure must not replace the airline's answer with ours.
      try {
        await bookingsRepo.markFailed(db, bookingId)
      } catch (failError) {
        console.error('Failed to mark booking as failed after an airline error', failError, { bookingId })
      }
      // The airline often gives no reason. One we can see: the traveller is
      // already booked on this flight, and airlines refuse a further booking of
      // the same person on one flight. Said plainly (trying again would fail
      // the same way); never fatal to the answer.
      let explained: { message: string; code: string } | undefined
      if (!err.code && failureKind(err) !== 'fare_gone') {
        try {
          const same = await bookingsRepo.sameFlightAsBooking(db, bookingId)
          if (same) explained = { code: 'ALREADY_ON_FLIGHT', message: alreadyOnFlightMessage(same) }
        } catch (lookupError) {
          console.error('[book/booking] could not check for bookings on the same flight', lookupError, { bookingId })
        }
      }
      return providerFailure(err, 'booking', user, {}, explained)
    }

    console.error('Booking error:', err)
    return Response.json({ error: 'Could not complete booking' }, { status: 500 })
  }
})