import { NextRequest } from 'next/server'
import { route } from '@/app/lib/http/handler'
import { csvResponse } from '@/app/lib/reports/csv'
import { auditViewer } from '@/app/lib/audit/view'
import { parseAuditQuery } from '@/app/lib/audit/query'
import { readPage, filterFor, type AuditView } from '@/app/lib/audit/read'

// ── GET /api/audit/export ────────────────────────────────────────────────────
// The audit screen's current filters as a CSV, read in pages of 1,000 so a
// large range never sits in one query. At most a year (the query's own cap)
// and 20,000 rows; past that the file says so and the reader narrows the
// filters. Formula-like text is neutralised by csvResponse, and the export is
// itself recorded in the audit trail by route() (data.exported).
// ─────────────────────────────────────────────────────────────────────────────

const BATCH = 1000
const MAX_ROWS = 20000

const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})

export const GET = route(async (req: NextRequest) => {
  const viewer = await auditViewer()
  if (!viewer) return Response.json({ error: 'You do not have access to the audit trail' }, { status: 403 })

  const q = parseAuditQuery(req.nextUrl.searchParams)
  const filter = await filterFor(viewer, q)
  const all: AuditView[] = []
  let cursor = q.cursor
  for (;;) {
    const { entries, nextCursor } = await readPage(viewer, { ...q, cursor }, BATCH, filter)
    all.push(...entries)
    if (!nextCursor || all.length >= MAX_ROWS) break
    const [at, seq] = nextCursor.split('|'); cursor = { at, seq }
  }
  const rows = all.slice(0, MAX_ROWS)

  return csvResponse({
    key: 'audit',
    title: 'Audit trail',
    note: all.length > MAX_ROWS ? `First ${MAX_ROWS} entries only: narrow the filters for the rest.` : undefined,
    columns: [
      { key: 'time', label: 'Time (IST)', kind: 'text' },
      { key: 'category', label: 'Category', kind: 'text' },
      { key: 'severity', label: 'Severity', kind: 'text' },
      { key: 'what', label: 'What happened', kind: 'text' },
      { key: 'action', label: 'Action code', kind: 'text' },
      { key: 'actor', label: 'Who', kind: 'text' },
      { key: 'role', label: 'Role', kind: 'text' },
      { key: 'subject', label: 'About', kind: 'text' },
      { key: 'company', label: 'Company', kind: 'text' },
      { key: 'tmc', label: 'TMC', kind: 'text' },
      { key: 'record', label: 'Record', kind: 'text' },
      { key: 'record_id', label: 'Record id', kind: 'text' },
      { key: 'request', label: 'Request id', kind: 'text' },
      { key: 'ip', label: 'IP address', kind: 'text' },
      { key: 'browser', label: 'Browser', kind: 'text' },
      { key: 'details', label: 'Details', kind: 'text' },
    ],
    rows: rows.map(e => ({
      time: ist.format(new Date(e.created_at)),
      category: e.category, severity: e.severity, what: e.sentence, action: e.action,
      actor: e.actor, role: e.actor_role, subject: e.subject,
      company: e.client_name, tmc: e.tmc_name,
      record: e.entity_type, record_id: e.entity_id, request: e.request_id,
      ip: e.ip, browser: e.user_agent,
      details: JSON.stringify(e.metadata),
    })),
  }, `audit-trail-${q.filter.from}-to-${q.filter.to}`)
})
