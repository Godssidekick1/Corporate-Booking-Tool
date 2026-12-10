// ── Every action the audit trail records ─────────────────────────────────────
// One list, so an action is never a free-text string that a typo turns into a
// new "action" nobody looks for (user, 2026-12-10: audit trail, iteration 1).
// record() accepts only these codes, and takes each one's category, severity
// and visibility from here.
//
//   category    what a filter groups it under
//   severity    info (something happened), notice (setup or money changed),
//               alert (security: failed or refused sign-ins, denials)
//   visibility  who may read it, enforced by the database's read policy
//               (20261210000000_audit_trail_foundation):
//                 client    the company, its TMC and the platform
//                 tmc       the TMC and the platform: commercials, deal codes,
//                           desk internals
//                 platform  the operator only
//   label       a short name for screens and exports. Full sentences are
//               rendered when an entry is read, from current names, so no
//               personal name is written into the immutable row.
//
// Adding an action: add it here, then call record() with it. Renaming one
// would orphan the old entries: add a new code instead.
// ─────────────────────────────────────────────────────────────────────────────

export type AuditCategory =
  | 'auth' | 'access' | 'booking' | 'approval' | 'trip' | 'expense' | 'people' | 'policy' | 'money' | 'settings' | 'platform' | 'data'
export type AuditSeverity = 'info' | 'notice' | 'alert'
export type AuditVisibility = 'client' | 'tmc' | 'platform'

export interface ActionDef {
  category: AuditCategory
  severity: AuditSeverity
  visibility: AuditVisibility
  label: string
}

const def = (category: AuditCategory, severity: AuditSeverity, visibility: AuditVisibility, label: string): ActionDef =>
  ({ category, severity, visibility, label })

export const AUDIT_ACTIONS = {
  // ── Sign-in (app/lib/auth/flows.ts) ──────────────────────────────────────
  'auth.signin': def('auth', 'info', 'client', 'Signed in'),
  'auth.signin_failed': def('auth', 'alert', 'client', 'Sign-in failed'),
  'auth.signin_refused': def('auth', 'alert', 'client', 'Sign-in refused'),
  'auth.signout': def('auth', 'info', 'client', 'Signed out'),
  'auth.signout_idle': def('auth', 'info', 'client', 'Signed out after being idle'),
  'auth.reset_requested': def('auth', 'info', 'client', 'Password reset requested'),
  'auth.reset_sent': def('auth', 'info', 'client', 'Password reset link sent'),
  'auth.invite_sent': def('auth', 'info', 'client', 'Invitation sent'),
  'auth.invite_accepted': def('auth', 'notice', 'client', 'Invitation accepted'),
  'auth.password_reset': def('auth', 'notice', 'client', 'Password reset'),
  'auth.password_change_failed': def('auth', 'alert', 'client', 'Password change failed'),
  'auth.password_changed': def('auth', 'notice', 'client', 'Password changed'),
  'auth.account_created': def('auth', 'notice', 'client', 'Account created'),
  'auth.sessions_revoked': def('auth', 'notice', 'client', 'Signed out everywhere'),
  'auth.locked_out': def('auth', 'alert', 'client', 'Locked out after repeated attempts'),

  // ── Access ───────────────────────────────────────────────────────────────
  // A refused request (403). Aggregated: one entry per person, route and ten
  // minutes, with a count (record.ts), so repeats show without flooding.
  'access.denied': def('access', 'alert', 'client', 'Access refused'),

  // ── Bookings ─────────────────────────────────────────────────────────────
  'booking.requested': def('booking', 'info', 'client', 'Booking requested'),
  'booking.fare_refreshed': def('booking', 'info', 'client', 'Fare refreshed'),
  'booking.returned_to_traveller': def('booking', 'notice', 'client', 'Sent back to the traveller'),
  'booking.booked': def('booking', 'info', 'client', 'Booked with the airline'),
  'booking.ticketed': def('booking', 'info', 'client', 'Ticketed'),
  'booking.withdrawn': def('booking', 'info', 'client', 'Withdrawn'),
  'booking.cancelled': def('booking', 'notice', 'client', 'Cancelled'),
  'booking.cancel_confirmed': def('booking', 'notice', 'client', 'Cancellation confirmed'),
  // The desk booked past the company's policy: the company should see that.
  'booking.desk_override': def('booking', 'notice', 'client', 'Policy overridden by the travel desk'),
  'booking.duplicate_prevented': def('booking', 'info', 'client', 'Second booking of the same fare prevented'),

  // ── Approvals ────────────────────────────────────────────────────────────
  'approval.decided': def('approval', 'notice', 'client', 'Approval decided'),
  'approval.escalated': def('approval', 'notice', 'client', 'Approval passed to the next manager'),
  'approval.escalation_kept': def('approval', 'info', 'client', 'Approval kept: no one to pass it to'),

  // ── Expenses ─────────────────────────────────────────────────────────────
  'expense_claim.submitted': def('expense', 'info', 'client', 'Claim submitted'),
  'expense_claim.decided': def('expense', 'notice', 'client', 'Claim decided'),
  'expense_claim.withdrawn': def('expense', 'info', 'client', 'Claim withdrawn'),
  'expense_claim.reimbursed': def('expense', 'notice', 'client', 'Claim paid back'),

  // ── Money ────────────────────────────────────────────────────────────────
  'refund.processed': def('money', 'notice', 'client', 'Refund processed'),
  'refund.rejected': def('money', 'notice', 'client', 'Refund rejected'),

  // ── People ───────────────────────────────────────────────────────────────
  'employee.role_changed': def('people', 'notice', 'client', 'Role changed'),

  // ── Platform ─────────────────────────────────────────────────────────────
  'platform.provider_credentials_saved': def('platform', 'notice', 'platform', 'Flight provider credentials saved'),
  'platform.provider_tested': def('platform', 'info', 'platform', 'Flight provider credentials tested'),

  // ── Policy ───────────────────────────────────────────────────────────────
  // A new version of a policy group's limits, with only the limits that
  // changed. Groups are the TMC's; a company reads its own policy's history
  // through the screens (iteration 3).
  'policy.rules_saved': def('policy', 'notice', 'tmc', 'Travel policy limits saved'),

  // ── Data leaving or entering in bulk ─────────────────────────────────────
  // Any CSV download (recorded by route()) and every CSV upload, with counts.
  'data.exported': def('data', 'notice', 'client', 'Data exported'),
  'data.imported': def('data', 'notice', 'client', 'Data imported'),
  'data.passport_revealed': def('data', 'notice', 'client', 'Passport number shown'),

  // ── Settings, people, trips and expense lines ────────────────────────────
  // Written by the database (20261210000100_audit_record_changes), never by
  // record(): the table's trigger gives the category and visibility, and
  // the entry lists the columns that changed.
  'record.created': def('settings', 'notice', 'client', 'Created'),
  'record.updated': def('settings', 'notice', 'client', 'Changed'),
  'record.deleted': def('settings', 'notice', 'client', 'Removed'),
} as const satisfies Record<string, ActionDef>

export type AuditAction = keyof typeof AUDIT_ACTIONS

export function isAuditAction(code: string): code is AuditAction {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTIONS, code)
}

// ── What never goes into an entry ────────────────────────────────────────────
// Secrets and the content of sensitive personal fields, at any depth. A change
// to such a field is recorded as "changed", never with its value.
const FORBIDDEN = /(password|passwd|secret|token|hash|otp|cvv|card_?number|passport_?number|pan_?number|aadhaar)/i

export function scrubMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(v => scrubMetadata(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN.test(k)) {
      // Booleans saying whether one changed are kept (password_changed: true).
      if (typeof v === 'boolean') out[k] = v
      continue
    }
    out[k] = scrubMetadata(v, depth + 1)
  }
  return out
}
