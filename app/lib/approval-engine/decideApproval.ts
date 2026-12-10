import { advanceApprovalChain } from '@/app/lib/approval-engine/resolveApprovalTier'
import { db, transaction } from '@/app/lib/db'
import * as approvals from '@/app/lib/repositories/approvals'
import * as bookings from '@/app/lib/repositories/bookings'
import * as trips from '@/app/lib/repositories/trips'
import type { Verdict } from '@/app/lib/rule-engine/evaluateBooking'
import { record } from '@/app/lib/audit/record'

// ── Deciding one approval ────────────────────────────────────────────────────
// The only way an approval actually gets decided, shared by the single
// decision (PATCH /api/approvals/[approvalId]) and the bulk one
// (POST /api/approvals/bulk), so both follow the same rules: the caller must
// be the row's assigned approver (never a client-passed approver id), then
//   - reject  -> approvals row -> 'rejected', bookings row -> 'rejected'.
//     Terminal: no further tiers are created even if the chain has more, since
//     a rejection at any tier ends the booking.
//   - approve -> approvals row -> 'approved', then advanceApprovalChain
//     decides what's next: either the next tier's row is created (the
//     booking stays 'pending_approval', the next approver is asked) or there
//     is no next tier and the booking becomes 'approved' (the employee can
//     now book it).
//
// A trip's sign-off (approvals.trip_id, startApprovalForTrip) is decided the
// same way, with the trip's approval_status in the booking status's place:
// reject -> 'rejected' (the trip can be edited and resubmitted), the last step
// approved -> 'approved'. Its bookings are not touched: each was approved, if
// it needed to be, when it was booked.
//
// Returns the HTTP status and body the route sends, so a bulk decision can
// report each request's own outcome.
// ─────────────────────────────────────────────────────────────────────────────

export interface DecisionResult {
  status: number
  body: { ok: boolean; error?: string; [k: string]: unknown }
}

const fail = (status: number, error: string): DecisionResult => ({ status, body: { ok: false, error } })

// bulk: the number of requests decided together, when this one is part of a
// bulk decision (POST /api/approvals/bulk). Recorded with the decision, whose
// entries share the request's id.
export async function decideApproval(
  callerId: string, approvalId: string, decision: 'approve' | 'reject', note: string | null, userId: string, bulk?: number,
): Promise<DecisionResult> {
  const approval = await approvals.forDecision(db, approvalId)
  if (!approval) return fail(404, 'Approval not found')
  if (approval.approver_id !== callerId) return fail(403, 'You are not the assigned approver for this request')
  if (approval.status !== 'pending') return fail(409, `This approval has already been ${approval.status}`)
  if (approval.claim_id) return fail(409, 'Expense claims are decided in Expense review, line by line.')
  if (approval.trip_id) return decideTrip(approval, approval.trip_id, decision, note, userId, bulk)

  const booking = approval.booking_id ? await bookings.approvalTarget(db, approval.booking_id) : null
  if (!booking) return fail(404, 'Booking for this approval was not found')

  // Someone else may have already acted on this booking through a different
  // path (e.g. it was cancelled): approving or rejecting a booking that's no
  // longer 'pending_approval' would be acting on stale state.
  if (booking.status !== 'pending_approval') {
    return fail(409, `This booking is no longer awaiting approval (current status: "${booking.status}"). No action taken.`)
  }

  // ── The decision, the booking status and the next tier, atomically ────────
  // Each branch below used to be its own HTTP call, and a failure between them
  // left the approval saying approved and the booking still pending_approval,
  // with no way to retry (the approval was already decided).
  // advanceApprovalChain runs on the SAME connection, so the next tier's row
  // is part of the same commit. If raising it fails, the decision is undone
  // too and the approver can simply try again.
  try {
    const outcome = await transaction(async (tx) => {
      await approvals.decide(tx, approvalId, decision === 'approve' ? 'approved' : 'rejected', note)
      // The decision, in the same transaction as the decision itself.
      await record(tx, 'approval.decided', {
        entityType: 'booking', entityId: booking.id, subjectEmployeeId: booking.employee_id, clientId: approval.client_id,
        metadata: { approval_id: approvalId, decision, tier: approval.tier, verdict: approval.verdict, note, ...(bulk ? { bulk } : {}) },
      })

      // A round trip's two bookings share one approval (raised on the first):
      // the decision reaches the other while it waits on it too.
      const setBooking = async (status: string) => {
        await bookings.setStatus(tx, booking.id, status)
        await bookings.setPairStatus(tx, booking.id, status)
        return status
      }

      if (decision === 'reject') return { bookingStatus: await setBooking('rejected') }

      // Shouldn't happen in practice (every approval the engine creates sets
      // chain_template_id), but fail toward finalising rather than leaving the
      // booking stuck if it somehow does.
      if (!approval.chain_template_id) return { bookingStatus: await setBooking('approved') }

      const next = await advanceApprovalChain(tx, {
        subject: { booking: booking.id },
        clientId: approval.client_id,
        employeeId: booking.employee_id,
        chainTemplateId: approval.chain_template_id,
        completedTier: approval.tier,
        verdict: (approval.verdict as Verdict) ?? 'green',
        reason: approval.reason ?? 'Within policy',
      })

      if (!next.requiresApproval) return { bookingStatus: await setBooking('approved') }
      // Parallel 'all': this one is in, the rest are still deciding.
      if (next.awaitingOthers) return { bookingStatus: 'pending_approval' }
      if (!next.approverId) return { bookingStatus: await setBooking('approval_misconfigured') }
      // The next tier's row was created: the booking stays pending_approval.
      return { bookingStatus: 'pending_approval', nextTier: next.tier }
    }, { userId })
    return { status: 200, body: { ok: true, ...outcome } }
  } catch (writeError) {
    console.error('Approval decision rolled back', writeError, { approvalId, bookingId: booking.id })
    // Nothing was recorded, so retrying is safe.
    return fail(500, 'Your decision could not be recorded. Nothing was changed — please try again.')
  }
}

// The trip sign-off's decision: the same chain walk, the trip's approval_status
// as the thing it settles. One transaction, like the booking path.
async function decideTrip(
  approval: approvals.ApprovalForDecision, tripId: string, decision: 'approve' | 'reject', note: string | null, userId: string, bulk?: number,
): Promise<DecisionResult> {
  const trip = await trips.approvalTarget(db, tripId)
  if (!trip) return fail(404, 'Trip for this approval was not found')
  if (trip.approval_status !== 'pending') {
    return fail(409, `This trip is no longer awaiting sign-off (it is "${trip.approval_status}"). No action taken.`)
  }

  try {
    const result = await transaction(async (tx) => {
      await approvals.decide(tx, approval.id, decision === 'approve' ? 'approved' : 'rejected', note)
      await record(tx, 'approval.decided', {
        entityType: 'trip', entityId: tripId, subjectEmployeeId: trip.created_by, clientId: approval.client_id,
        metadata: { approval_id: approval.id, decision, tier: approval.tier, verdict: approval.verdict, note, sign_off: true, ...(bulk ? { bulk } : {}) },
      })
      const settle = async (status: 'approved' | 'rejected') => {
        await trips.setApprovalStatus(tx, tripId, status)
        return { tripApprovalStatus: status }
      }
      if (decision === 'reject') return settle('rejected')
      if (!approval.chain_template_id) return settle('approved')

      const outcome = await advanceApprovalChain(tx, {
        subject: { trip: tripId },
        clientId: approval.client_id,
        employeeId: trip.created_by,
        chainTemplateId: approval.chain_template_id,
        completedTier: approval.tier,
        verdict: (approval.verdict as Verdict) ?? 'green',
        reason: approval.reason ?? 'Trip sign-off',
      })
      if (!outcome.requiresApproval) return settle('approved')
      if (outcome.awaitingOthers || outcome.approverId) {
        return { tripApprovalStatus: 'pending' as const, nextTier: outcome.awaitingOthers ? undefined : outcome.tier }
      }
      // The next step has nobody to ask. Approving anyway would skip a step
      // the company configured, so it is flagged, as a booking would be.
      await trips.setApprovalStatus(tx, tripId, 'misconfigured')
      return { tripApprovalStatus: 'misconfigured' as const }
    }, { userId })
    return { status: 200, body: { ok: true, ...result } }
  } catch (writeError) {
    console.error('Trip approval decision rolled back', writeError, { approvalId: approval.id, tripId })
    return fail(500, 'Your decision could not be recorded. Nothing was changed — please try again.')
  }
}
