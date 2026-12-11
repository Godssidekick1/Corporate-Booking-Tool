import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as audit from '@/app/lib/repositories/audit'
import { auditViewer } from '@/app/lib/audit/view'
import { parseAuditQuery, CATEGORIES } from '@/app/lib/audit/query'
import { readPage, filterFor } from '@/app/lib/audit/read'

// ── GET /api/audit ───────────────────────────────────────────────────────────
// The audit screens' list (app/components/audit/AuditTrail.tsx), for both
// readers: a TMC admin (/tmc/audit) and a platform admin (/platform/audit).
// The caller's own scope decides what comes back (the database's read
// policy); this route decides only whether they may open the trail at all.
//
//   ?from&to (India days; last 7 by default, at most a year)
//   &category=a,b &action &severity &person &role (actor|subject|either)
//   &client &tmc (platform only) &request (everything from one click)
//   &q (PNR, claim no., email, id)
//   &page (1-based, 100 a page) &asof (the snapshot: see below)
//
// Numbered pages over a frozen list: the first answer carries asOf, the
// newest entry the reader could see then, and later pages send it back, so
// page 2 stays page 2 while new entries arrive. They are counted instead
// (newer), for a "new entries since you opened this" note.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE = 100

export const GET = route(async (req: NextRequest) => {
  const viewer = await auditViewer()
  if (!viewer) return Response.json({ error: 'You do not have access to the audit trail' }, { status: 403 })

  const q = parseAuditQuery(req.nextUrl.searchParams)
  const asOf = q.filter.asOf ?? await audit.latestSeq(db)
  const filter = { ...(await filterFor(viewer, q)), asOf }
  const [{ entries }, total, newer, counts, tmcs] = await Promise.all([
    readPage(viewer, q, PAGE, filter),
    audit.countEntries(db, filter),
    q.filter.asOf ? audit.countNewer(db, filter, q.filter.asOf) : Promise.resolve(0),
    audit.categoryCounts(db, filter),
    viewer.kind === 'platform' ? audit.tmcOptions(db) : Promise.resolve(null),
  ])

  return Response.json({
    ok: true,
    viewer: viewer.kind,
    range: { from: q.filter.from, to: q.filter.to },
    note: q.error,
    categories: CATEGORIES,
    counts,
    tmcs,
    entries,
    page: q.page,
    pageSize: PAGE,
    total,
    asOf,
    newer,
  })
})
