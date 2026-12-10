import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { authoriseClient } from '../../route'
import * as employees from '@/app/lib/repositories/employees'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { recordStandalone } from '@/app/lib/audit/record'

// ── POST /api/tmc/traveler-profiles/[id]/passport ────────────────────────────
// The full passport number, for the desk person who clicked "Show" on the
// traveller's profile (app/lib/privacy/passport.ts). A POST, so a prefetch or
// a page load never reveals one, and each reveal is one audit entry. Same
// access as editing the profile.
// ─────────────────────────────────────────────────────────────────────────────

export const POST = route(async (
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) => {
  const { id } = await params
  const user = await requireUser()

  const target = await employees.profileTarget(db, id)
  if (!target?.client_id) return Response.json({ error: 'Employee not found' }, { status: 404 })

  const access = await authoriseClient(user.id, target.client_id)
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status })

  const number = (target.traveler_profile as Record<string, unknown> | null)?.passportNumber
  if (typeof number !== 'string' || !number.trim()) return Response.json({ error: 'No passport number on this profile' }, { status: 404 })

  await recordStandalone('data.passport_revealed', {
    entityType: 'employee', entityId: id, subjectEmployeeId: id, clientId: target.client_id,
  })
  return Response.json({ ok: true, passportNumber: number })
})
