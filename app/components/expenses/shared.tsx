'use client'

import type { CSSProperties } from 'react'

// ── Shared by the expense screens ────────────────────────────────────────────
// Category icons (drawn, not emoji: user, 2026-11-26), the shapes the expense
// APIs return, and plain formatting. Kept in the app's own tokens.
// ─────────────────────────────────────────────────────────────────────────────

export type IconName = 'cab' | 'meal' | 'cheers' | 'parking' | 'fuel' | 'phone' | 'box' | 'clip' | 'dots'

export interface Category { code: string; name: string; icon: IconName; hint: string }

export interface ExpenseRow {
  id: string
  claimId: string | null
  receiptId: string | null
  categoryCode: string
  merchant: string | null
  expenseDate: string
  amount: number
  originalCurrency: string | null
  originalAmount: number | null
  description: string | null
  paymentMode: string
  tripId: string | null
  costCentreId: string | null
  billable: boolean
  vendorGstin: string | null
  invoiceNo: string | null
  taxableValue: number | null
  cgst: number | null
  sgst: number | null
  igst: number | null
  cess: number | null
  noReceiptReason: string | null
  readFromReceipt: boolean
  verdict: 'green' | 'amber' | 'red'
  policyFlags: { code: string; verdict: string; message: string }[]
  warnings: { code: string; message: string }[]
  lineStatus: 'draft' | 'pending' | 'approved' | 'rejected'
  rejectReason: string | null
  approvedAmount: number | null
  alcohol: AlcoholView | null
}

// The alcohol found on a bill (app/lib/expenses/views.ts), amounts in rupees.
export interface AlcoholView {
  applies: boolean
  lines: { line: number; name: string; amount: number; tier: 'certain' | 'likely'; why: string[]; answer: 'alcohol' | 'not_alcohol' | null; note: string | null; unnamed: boolean }[]
  excluded: number
  summary: string | null
  disputed: number
  allowed: number | null
  appeal: 'accepted' | 'declined' | null
}

export interface ClaimRow {
  id: string
  claimNo: string
  title: string
  status: 'submitted' | 'approved' | 'partly_approved' | 'rejected' | 'withdrawn' | 'reimbursed'
  totalClaimed: number
  totalApproved: number | null
  verdict: 'green' | 'amber' | 'red' | null
  submittedAt: string
  decidedAt: string | null
  reimbursedAt: string | null
  reimbursementRef: string | null
  lines: number
  rejectedLines: number
}

export const rupees = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })

const DAY = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
export const dayLabel = (iso: string | null) => (iso ? DAY.format(new Date(iso.slice(0, 10) + 'T00:00:00Z')) : '—')

export const CLAIM_STATUS: Record<ClaimRow['status'], { label: string; bg: string; fg: string }> = {
  submitted: { label: 'With finance', bg: 'var(--color-info-bg)', fg: 'var(--color-info-fg)' },
  approved: { label: 'Approved', bg: 'var(--color-success-bg)', fg: 'var(--color-success-fg)' },
  partly_approved: { label: 'Partly approved', bg: 'var(--color-warn-bg)', fg: 'var(--color-warn-fg)' },
  rejected: { label: 'Rejected', bg: 'var(--color-danger-bg)', fg: 'var(--color-danger-fg)' },
  withdrawn: { label: 'Withdrawn', bg: '#f3f4f6', fg: 'var(--color-secondary)' },
  reimbursed: { label: 'Paid back', bg: 'var(--color-success-bg)', fg: 'var(--color-success-fg)' },
}

export const VERDICT_CHIP: Record<ExpenseRow['verdict'], { label: string; bg: string; fg: string }> = {
  green: { label: 'Within policy', bg: 'var(--color-success-bg)', fg: 'var(--color-success-fg)' },
  amber: { label: 'Needs approval', bg: 'var(--color-warn-bg)', fg: 'var(--color-warn-fg)' },
  red: { label: 'Out of policy', bg: 'var(--color-danger-bg)', fg: 'var(--color-danger-fg)' },
}

export function Chip({ bg, fg, children, title }: { bg: string; fg: string; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} style={{ display: 'inline-flex', alignItems: 'center', height: 22, padding: '0 9px', borderRadius: 999, fontSize: 11.5, fontWeight: 600, background: bg, color: fg, whiteSpace: 'nowrap' }}>
      {children}
    </span>
  )
}

export const PAYMENT_LABEL: Record<string, string> = {
  personal_card: 'Personal card', upi: 'UPI', cash: 'Cash', company_card: 'Company card', other: 'Other',
}

const PATHS: Record<IconName, React.ReactNode> = {
  cab: <><path d="M5 17h14M6 17v2M18 17v2M4 13l2-5a2 2 0 0 1 1.9-1.4h8.2A2 2 0 0 1 18 8l2 5v4H4z" /><circle cx="8" cy="14" r="1" /><circle cx="16" cy="14" r="1" /></>,
  meal: <><path d="M6 3v7a2 2 0 0 0 2 2v9M10 3v7M8 3v6" /><path d="M14 4h6l-1 7a2 2 0 0 1-2 1.7A2 2 0 0 1 15 11z" /><path d="M17 13v8M15 21h4" /></>,
  cheers: <><path d="M7 3h5l-.5 6a2 2 0 0 1-4 0z" /><path d="M9.5 11v8M7 21h5" /><path d="M14 6h5l-.5 5a2 2 0 0 1-4 0z" /><path d="M16.5 13v6M14.5 21h4" /></>,
  parking: <><rect x="4" y="3" width="16" height="18" rx="3" /><path d="M10 17V8h3a3 3 0 0 1 0 6h-3" /></>,
  fuel: <><path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M6 9h6" /><path d="M14 10h2a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0V8l-3-3" /></>,
  phone: <><rect x="7" y="2" width="10" height="20" rx="2" /><path d="M11 18h2" /></>,
  box: <><path d="M21 8l-9-5-9 5 9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8M12 13v8" /></>,
  clip: <><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" /></>,
  dots: <><circle cx="6" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="18" cy="12" r="1.3" /></>,
}

export function CategoryIcon({ icon, size = 36, style }: { icon: IconName; size?: number; style?: CSSProperties }) {
  return (
    <span aria-hidden="true" style={{ flex: 'none', width: size, height: size, borderRadius: 10, display: 'grid', placeItems: 'center', background: '#F1F3F8', color: 'var(--color-body)', ...style }}>
      <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        {PATHS[icon] ?? PATHS.dots}
      </svg>
    </span>
  )
}
