import type { ShellItem } from '@/app/components/AppShell'

// ── Corporate navigation ─────────────────────────────────────────────────────
// The rail's entries for a client's people, by what they may do. Moved from the
// dashboard page, which was the only page that had a rail at all; now every
// corporate page shares it (CorporateShell). The travel profile is not here:
// it is the person's own entry at the rail's foot.
//
//   everyone            Dashboard, My trips, Organization; Expenses when on
//   expense approvers   Expense review (finance, the Expense claims chain)
//   self-booking        Book travel (a CBT-only client's travel desk books)
//   approvers           Approvals: admins, finance, and anyone with reports
//   admin, finance      Reports
//   admin               Settings
// ─────────────────────────────────────────────────────────────────────────────

export function corporateNav(
  role: string,
  { canSelfBook, isApprover, pendingApprovals = 0, expenses }: {
    canSelfBook: boolean
    isApprover: boolean
    pendingApprovals?: number
    // Expenses, when the company has them on; review for finance and the
    // expense chain's approvers (app/api/expenses/nav).
    expenses?: { enabled: boolean; canReview: boolean }
  }
): ShellItem[] {
  const items: ShellItem[] = [{ label: 'Dashboard', href: '/dashboard', icon: 'dashboard' }]
  if (canSelfBook) items.push({ label: 'Book travel', href: '/book/flights', icon: 'flight' })
  items.push({ label: 'My trips', href: '/bookings', icon: 'trips' })
  if (expenses?.enabled) items.push({ label: 'Expenses', href: '/expenses', icon: 'receipt' })
  if (expenses?.enabled && expenses.canReview) items.push({ label: 'Expense review', href: '/expense-review', icon: 'review' })
  // Everyone: who reports to whom, Teams-style (/organization).
  items.push({ label: 'Organization', href: '/organization', icon: 'org' })
  if (isApprover) items.push({ label: 'Approvals', href: '/approvals', icon: 'check', badge: pendingApprovals })
  if (role === 'admin' || role === 'finance') items.push({ label: 'Reports', href: '/reports', icon: 'assessment' })
  if (role === 'admin') items.push({ label: 'Settings', href: '/settings', icon: 'settings' })
  return items
}
