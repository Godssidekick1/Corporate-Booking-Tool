import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as audit from '@/app/lib/repositories/audit'
import { auditViewer } from '@/app/lib/audit/view'

// ── GET /api/audit/people ────────────────────────────────────────────────────
// The audit screen's person filter (useLookup protocol): ?search= for matches,
// ?ids= for the selected person's name. Only for readers of the audit trail,
// and only people they may see: the database limits a TMC to its staff and its
// clients' employees; the platform also finds platform admins.
// ─────────────────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GET = route(async (req: NextRequest) => {
  const viewer = await auditViewer()
  if (!viewer) return Response.json({ error: 'You do not have access to the audit trail' }, { status: 403 })
  const search = (req.nextUrl.searchParams.get('search') ?? '').slice(0, 80)
  const ids = (req.nextUrl.searchParams.get('ids') ?? '').split(',').filter(id => UUID.test(id)).slice(0, 20)
  const items = await audit.searchPeople(db, search, ids, viewer.kind === 'platform')
  return Response.json({ ok: true, items })
})
