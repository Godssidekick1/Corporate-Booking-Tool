import type { PermissionKey } from '@/app/lib/permissions/permissionKeys'

// ── TMC navigation ───────────────────────────────────────────────────────────
// One definition, read by both columns of the shell.
//
// Kept as data rather than JSX so the permission filter, the active-route match
// and the "does this group have any visible children" check are all plain
// functions over the same structure — and so adding a section is one entry here
// rather than an edit in three components.
// ─────────────────────────────────────────────────────────────────────────────

export interface NavItem {
  label: string
  href: string
  // Omitted = visible to any TMC user who can see the section at all.
  permission?: PermissionKey
  // Rendered but not clickable. The section is planned and the entry exists so
  // the shape of the product is legible; hiding it would make the roadmap
  // invisible and the nav feel like it keeps changing shape.
  soon?: boolean
  icon?: string
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

// Primary rail. Operational surfaces — the things a desk is in all day.
export const PRIMARY_NAV: NavItem[] = [
  { label: 'Dashboard',      href: '/tmc/dashboard',      icon: 'dashboard' },
  { label: 'Clients',        href: '/tmc/clients',      icon: 'groups' },
  // Booking for travellers is what a desk does all day, so it sits on the rail
  // rather than under Configurations. TMC admins always see it.
  { label: 'Book travel',    href: '/tmc/book',         icon: 'flight', permission: 'book_on_behalf' },
  { label: 'Reports',        href: '/tmc/reports',        icon: 'assessment', permission: 'view_reports' },
  // Who did what, across the TMC and its clients. TMC admins only for now
  // (view_audit is adminOnly in permissionKeys.ts).
  { label: 'Audit trail',    href: '/tmc/audit',          icon: 'history', permission: 'view_audit' },
  { label: 'Configurations', href: '/tmc/configurations', icon: 'settings' },
]

// Second column, shown when inside /tmc/configurations.
//
// Grouping rationale: Master is reference data the TMC defines once and reuses
// across clients. Profiles is people and organisations. Commercials is money.
// System is tooling that isn't really configuration but has nowhere better.
export const CONFIG_GROUPS: NavGroup[] = [
  {
    label: 'Master',
    items: [
      { label: 'Policy',           href: '/tmc/configurations/policy',    permission: 'manage_policy' },
      { label: 'Approvals',        href: '/tmc/configurations/approvals', permission: 'manage_approvals' },
      { label: 'Deal codes',       href: '/tmc/configurations/deal-codes', permission: 'manage_deal_codes' },
      // Buckets are sets of clients, and they sit here rather than under
      // Profiles because they are reference data reused across masters — deal
      // codes today, forms of payment and markup next — not a description of
      // who someone is.
      { label: 'Buckets',          href: '/tmc/configurations/buckets',    permission: 'manage_deal_codes' },
      { label: 'Branches',         href: '/tmc/configurations/branches',   permission: 'manage_branches' },
      { label: 'Forms of payment', href: '/tmc/configurations/forms-of-payment', permission: 'manage_fops' },
    ],
  },
  {
    label: 'Profiles',
    items: [
      { label: 'Traveller profiles', href: '/tmc/configurations/traveller-profiles', permission: 'manage_users' },
      { label: 'Users (TCs)',        href: '/tmc/configurations/users',              permission: 'manage_users' },
      { label: 'Client groups',      href: '/tmc/configurations/client-groups',      permission: 'manage_client_groups' },
      { label: 'Cost centres',       href: '/tmc/configurations/cost-centres',       permission: 'manage_users' },
      // A door onto /tmc/clients/[id], not a second editor. Corporate Settings
      // IS the client detail page — two screens storing one fact is how they
      // drift, and this section had already been through that with policy.
      //
      // It sat under Commercials, on the reasoning that "somebody looking for
      // the settings for a corporate reasonably looks under Commercials". It
      // belongs here instead, by this file's own rule: Commercials is money,
      // and four of Corporate Settings' six tabs — Identity, GST, Contacts,
      // Policy & approvals — contain none. Profiles is "people and
      // organisations", and a client IS the organisation. The same test that
      // put Buckets under Master ("reference data reused across masters, not a
      // description of who someone is") puts this here, since it is precisely a
      // description of who someone is.
      { label: 'Corporate settings', href: '/tmc/configurations/corporate-settings', permission: 'manage_clients' },
    ],
  },
  {
    label: 'Commercials',
    items: [
      // Three entries, one screen. They are three different jobs to a desk —
      // "what do we add", "what do we give back", "what do we charge for
      // handling" — so they stay separate here, but all three render
      // CommercialRulesPage with a different `kind`. They share a table because
      // they must compose, in a fixed order, into one sell price.
      { label: 'Markup',          href: '/tmc/configurations/markup',          permission: 'manage_commercials' },
      { label: 'Discounts',       href: '/tmc/configurations/discounts',       permission: 'manage_commercials' },
      { label: 'Processing fees', href: '/tmc/configurations/processing-fees', permission: 'manage_commercials' },
    ],
  },
  {
    // Work waiting on the desk. Cancelled tickets and their refunds today;
    // later queues (ticketing failures, schedule changes) join this group.
    label: 'Queues',
    items: [
      { label: 'Cancellation queues', href: '/tmc/configurations/cancellation-queues', permission: 'process_refunds' },
    ],
  },
  {
    label: 'System',
    items: [
      { label: 'Integrations',     href: '/tmc/configurations/integrations',     },
      { label: 'Rule engine test', href: '/tmc/configurations/rule-engine-test', permission: 'manage_policy' },
    ],
  },
]

// ── isActive ─────────────────────────────────────────────────────────────────
// Exact match, or a child segment. `startsWith` alone would light up
// /tmc/clients for /tmc/clients-archive, so the boundary is explicit.
//
// This replaces the old `activeLabel` prop — a typed union that had to be
// widened by hand every time a section was added, and passed correctly by every
// page that rendered the shell.
// ─────────────────────────────────────────────────────────────────────────────
export function isActive(pathname: string, href: string): boolean {
  if (href === '#') return false
  return pathname === href || pathname.startsWith(href + '/')
}

// Which group contains the current route — used to auto-open the right group on
// first paint, so landing deep in Configurations doesn't show everything closed.
export function groupContaining(pathname: string): string | null {
  for (const group of CONFIG_GROUPS) {
    if (group.items.some(item => isActive(pathname, item.href))) return group.label
  }
  return null
}
