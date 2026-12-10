// ── What may be decided in bulk ──────────────────────────────────────────────
// Approving several requests at once is for the routine ones (user,
// 2026-12-09). Pure, so the page (which offers the checkbox) and the server
// (which decides) apply the same rule.
//
//   approve  within policy, or needing approval within the grace. Never out
//            of policy: those need looking at one by one. Never a flight that
//            has already left: nothing can be booked any more.
//   reject   anything (the route insists on a note the travellers read).
//
// Returns why a request can't be decided this way, or null when it can.
// ─────────────────────────────────────────────────────────────────────────────

export const BULK_APPROVE_VERDICTS = ['green', 'amber'] as const

export function bulkRefusal(
  decision: 'approve' | 'reject',
  r: { verdict: string | null; departs: string | null },
  now: string, // local yyyy-mm-ddTHH:MM:SS, as itineraries store departures
): string | null {
  if (decision === 'reject') return null
  if (r.verdict === 'red') return 'Out of policy: approve it on its own, after a look.'
  if (r.departs && r.departs < now) return 'The flight has already left.'
  return null
}
