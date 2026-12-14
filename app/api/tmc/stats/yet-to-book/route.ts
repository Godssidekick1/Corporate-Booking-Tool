import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { requireTmcPermission, getAccessibleClientIds } from '@/app/lib/permissions/requireTmcPermission'
import { db } from '@/app/lib/db'
import * as clientsRepo from '@/app/lib/repositories/clients'
import * as accounts from '@/app/lib/repositories/accounts'
import { route } from '@/app/lib/http/handler'
import { parsePageParams } from '@/app/lib/pagination'

// ── GET /api/tmc/stats/yet-to-book?tab=never|quiet&page= ─────────────────────
// The clients behind the dashboard's "Yet to book" tile, for nudging:
//   never  no booking at all (the tile's count);
//   quiet  booked before, nothing in the last QUIET_DAYS days.
// Each with its company admins to write to, and when anyone there last signed
// in ("never signed in" and "signed in, never booked" need different words).
// Same permission and client scope as the dashboard (/api/tmc/stats).
// ─────────────────────────────────────────────────────────────────────────────

const QUIET_DAYS = 60

export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const auth = await requireTmcPermission(db, user.id, 'view_reports')
  if (!auth.authorized || !auth.tmcId) {
    return Response.json({ error: auth.error ?? 'Forbidden' }, { status: auth.status ?? 403 })
  }

  const tab: clientsRepo.NudgeTab = req.nextUrl.searchParams.get('tab') === 'quiet' ? 'quiet' : 'never'
  const params = parsePageParams(req.nextUrl.searchParams, 25)
  const accessibleIds = await getAccessibleClientIds(db, user.id, auth.role ?? 'tc')
  if (accessibleIds !== null && accessibleIds.length === 0) {
    return Response.json({ ok: true, tab, quietDays: QUIET_DAYS, counts: { never: 0, quiet: 0 }, items: [], page: 1, pageSize: params.pageSize, total: 0 })
  }

  const quietSince = new Date(Date.now() - QUIET_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { counts, clients } = await clientsRepo.yetToBook(db, auth.tmcId, accessibleIds, tab, quietSince, params)
  const signIns = await accounts.lastSignIns(db, clients.flatMap(c => c.people))

  const items = clients.map(({ people, ...c }) => {
    const latest = people.map(id => signIns.get(id)).filter((t): t is string => !!t)
      .reduce<string | null>((a, t) => (a === null || Date.parse(t) > Date.parse(a) ? t : a), null)
    return { ...c, lastSignInAt: latest }
  })
  return Response.json({ ok: true, tab, quietDays: QUIET_DAYS, counts, items, page: params.page, pageSize: params.pageSize, total: counts[tab] })
})
