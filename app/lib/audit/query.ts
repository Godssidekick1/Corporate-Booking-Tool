import type { AuditFilter, AuditCursor } from '@/app/lib/repositories/audit'
import { AUDIT_ACTIONS } from './actions'

// ── The audit screen's query string, checked ─────────────────────────────────
// Pure (query.test.ts). Used by GET /api/audit and its export.
// ─────────────────────────────────────────────────────────────────────────────

export const CATEGORIES = [
  { key: 'auth', label: 'Sign-in' }, { key: 'access', label: 'Refused' }, { key: 'booking', label: 'Bookings' },
  { key: 'approval', label: 'Approvals' }, { key: 'trip', label: 'Trips' }, { key: 'expense', label: 'Expenses' },
  { key: 'money', label: 'Money' }, { key: 'settings', label: 'Settings' }, { key: 'policy', label: 'Policy' },
  { key: 'people', label: 'People' }, { key: 'data', label: 'Data' }, { key: 'platform', label: 'Platform' },
] as const

const DAY = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_DAYS = 366

// India's today, yyyy-mm-dd.
function todayIst(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)
}
function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10)
}

export interface ParsedQuery {
  filter: AuditFilter
  search: string
  cursor: AuditCursor | null
  // 1-based page of the screen's numbered pages.
  page: number
  error: string | null
}

// The screen's query string, checked: dates (last 7 days by default, at most a
// year), categories and action from the known lists, ids that look like ids.
// Anything else is dropped rather than passed to SQL.
export function parseAuditQuery(p: URLSearchParams, now = new Date()): ParsedQuery {
  const today = todayIst(now)
  let to = p.get('to') ?? ''; let from = p.get('from') ?? ''
  if (!DAY.test(to)) to = today
  if (!DAY.test(from)) from = addDays(to, -6)
  let error: string | null = null
  if (from > to) [from, to] = [to, from]
  if (addDays(from, MAX_DAYS) <= to) { from = addDays(to, -(MAX_DAYS - 1)); error = 'At most a year at a time: the start date was moved.' }

  const known = new Set<string>(CATEGORIES.map(c => c.key))
  const categories = (p.get('category') ?? '').split(',').filter(c => known.has(c))
  const action = p.get('action') ?? ''
  const id = (k: string) => { const v = p.get(k) ?? ''; return UUID.test(v) ? v : null }
  const severity = p.get('severity') ?? ''
  const role = p.get('role') ?? ''
  const asOf = p.get('asof') ?? ''
  const page = Math.min(Math.max(parseInt(p.get('page') ?? '1', 10) || 1, 1), 10000)
  const rawCursor = p.get('cursor') ?? ''
  const [at, seq] = rawCursor.split('|')
  const cursor = at && /^\d+$/.test(seq ?? '') && !Number.isNaN(Date.parse(at)) ? { at, seq } : null

  return {
    filter: {
      from, to,
      categories,
      action: action in AUDIT_ACTIONS || action.startsWith('record.') ? action : null,
      severity: ['info', 'notice', 'alert'].includes(severity) ? severity : null,
      personId: id('person'), clientId: id('client'), tmcId: id('tmc'), requestId: id('request'),
      personRole: role === 'actor' || role === 'subject' ? role : 'either',
      asOf: /^\d{1,18}$/.test(asOf) ? asOf : null,
    },
    search: (p.get('q') ?? '').trim().slice(0, 120),
    cursor,
    page,
    error,
  }
}
