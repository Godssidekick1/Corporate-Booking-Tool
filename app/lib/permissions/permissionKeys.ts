// ── Permission keys ──────────────────────────────────────────────────────────
// The canonical list. Previously duplicated verbatim in three files
// (api/tmc/tcs/route.ts, api/tmc/tcs/[id]/route.ts, and the users screen), which
// meant adding a key required remembering all three — and the UI list had
// already drifted to a different label style from the server lists.
//
// There is no DB-level enum on employee_permissions.permission_key, so this
// array is the only thing preventing an arbitrary string being granted.
// ─────────────────────────────────────────────────────────────────────────────

export const PERMISSION_KEYS = [
  'manage_policy',
  'manage_users',
  'manage_approvals',
  'manage_clients',
  'manage_client_groups',
  'manage_deal_codes',
  'manage_branches',
  'manage_fops',
  'manage_commercials',
  'view_reports',
  'book_on_behalf',
  'process_refunds',
  'view_audit',
] as const

export type PermissionKey = typeof PERMISSION_KEYS[number]

export interface PermissionDef {
  key: PermissionKey
  label: string
  desc: string
  // Grantable but not yet enforced anywhere. Surfaced so the UI can say so
  // rather than implying it does something.
  reserved?: boolean
  // Enforced, but held only by TMC admins for now: not offered on the
  // counsellor permission screen, refused by every grant route, and refused
  // to a counsellor by requireTmcPermission even if it were somehow granted.
  // Access stays a permission, not a hard-coded role, so when counsellor
  // roles (branch manager and so on) arrive, removing this flag makes it
  // grantable and nothing else changes.
  adminOnly?: boolean
}

export const PERMISSIONS: PermissionDef[] = [
  {
    key: 'manage_policy',
    label: 'Manage policy',
    desc: 'Create and edit policy groups, band ranks and travel rules',
  },
  {
    key: 'manage_users',
    label: 'Manage people',
    desc: 'Traveller profiles, bands, reporting lines, cost centres',
  },
  {
    key: 'manage_approvals',
    label: 'Manage approvals',
    desc: 'Build approval chains and decide who approves for whom',
  },
  {
    key: 'manage_clients',
    label: 'Manage clients',
    // Deliberately not 'manage_tcs'. A counsellor who could create counsellors
    // could mint an account holding permissions they do not hold themselves and
    // then use it, so that one stays tmc_admin-only.
    desc: 'Onboard new client companies and edit their details',
  },
  {
    key: 'manage_client_groups',
    label: 'Manage client groups',
    desc: 'Create and edit the groups clients are organised into',
  },
  {
    key: 'manage_deal_codes',
    label: 'Manage deal codes',
    desc: 'Negotiated airline codes, buckets, and which clients they reach',
  },
  {
    key: 'manage_branches',
    label: 'Manage branches',
    desc: 'The TMC’s own offices, their GST registration and which staff work there',
  },
  {
    key: 'manage_fops',
    label: 'Manage forms of payment',
    desc: 'Agency, corporate and traveller payment methods, and which clients they apply to',
  },
  {
    key: 'manage_commercials',
    label: 'Manage commercials',
    // Separate from manage_deal_codes and manage_fops deliberately: those decide
    // which negotiated codes and payment methods a client gets, and neither
    // changes a number. This one sets what the client is CHARGED, which is a
    // different thing to trust somebody with.
    desc: 'Markup, discounts and processing fees — what a client is charged above the airline fare',
  },
  {
    key: 'view_reports',
    label: 'View reports',
    desc: 'Cross-client spend, booking activity and compliance',
  },
  {
    key: 'book_on_behalf',
    label: 'Book for travellers',
    // Enforced by app/lib/book/bookingActor.ts, within the counsellor's own
    // client access. TMC admins book for any client of the TMC without it.
    desc: 'Search, price and book travel for anyone at the clients this TC can access',
  },
  {
    key: 'process_refunds',
    label: 'Process refunds',
    // Money going back to a client, and a credit note in the TMC's name:
    // its own permission, not part of booking or commercials.
    desc: 'Cancellation queues: process or reject refunds for cancelled tickets, and set each client’s refund rule',
  },
  {
    key: 'view_audit',
    label: 'View audit trail',
    // Who did what across the TMC and its clients, including commercials and
    // desk overrides (user, 2026-12-11: TMC admins only for now; roles later).
    desc: 'Read the audit trail of the TMC and its clients, and export it',
    adminOnly: true,
  },
]

const ADMIN_ONLY = new Set<string>(PERMISSIONS.filter(p => p.adminOnly).map(p => p.key))

// Permissions an admin may grant to a counsellor today.
export const GRANTABLE_PERMISSIONS: PermissionDef[] = PERMISSIONS.filter(p => !p.adminOnly)

export function isAdminOnlyPermission(key: string): boolean {
  return ADMIN_ONLY.has(key)
}

// A key that may be granted to a counsellor: known, and not admin-only.
export function isGrantablePermission(value: string): value is PermissionKey {
  return isPermissionKey(value) && !ADMIN_ONLY.has(value)
}

export function isPermissionKey(value: string): value is PermissionKey {
  return (PERMISSION_KEYS as readonly string[]).includes(value)
}
