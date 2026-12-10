import { requireUser } from '@/app/lib/auth/session'
import { authoriseClient } from '../route'
import { maskPassport } from '@/app/lib/privacy/passport'
import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import * as employees from '@/app/lib/repositories/employees'
import * as clients from '@/app/lib/repositories/clients'
import { normalisePlaces } from '@/app/lib/places/normalisePlaces'
import { route } from '@/app/lib/http/handler'

// ── PATCH /api/tmc/traveler-profiles/[id] ────────────────────────────────────
// Edits one employee's corporate record and travel profile from the TMC side.
//
// Covers the fields a travel desk actually maintains on someone's behalf:
// their band, cost centre, department, designation, and the passport/contact
// details a booking needs. Role and status are NOT here — those are account
// permissions, and they stay with the corporate admin on /settings/users.
//
// traveler_profile is merged, not replaced. The employee edits the same jsonb
// on /profile, so a TMC saving the corporate half would otherwise wipe whatever
// the traveller had filled in themselves.
// ─────────────────────────────────────────────────────────────────────────────

// Mirrors TravelerProfile in app/lib/book/types.ts. Listed explicitly rather
// than spreading the request body, so a caller cannot write arbitrary keys into
// the jsonb.
const PROFILE_FIELDS = [
  'title', 'gender', 'dateOfBirth',
  'passportNumber', 'issuingCountry', 'nationality', 'passportExpiryDate',
  'mealPreference',
  'email', 'mobile', 'address', 'city', 'state', 'zipCode', 'country',
] as const

interface UpdateBody {
  band?: string
  costCentre?: string | null
  department?: string | null
  designation?: string | null
  fullName?: string
  profile?: Record<string, unknown>
}

export const PATCH = route(async (
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) => {
  const { id } = await params
  const user = await requireUser()

  const target = await employees.profileTarget(db, id)

  if (!target?.client_id) {
    return Response.json({ error: 'Employee not found' }, { status: 404 })
  }
  const clientId = target.client_id

  const access = await authoriseClient(user.id, clientId)
  if (!access.ok) {
    return Response.json({ error: access.error }, { status: access.status })
  }

  const body: UpdateBody = await req.json()
  const update: employees.TravellerEdit = {}

  if (body.fullName !== undefined) {
    if (!body.fullName.trim()) {
      return Response.json({ error: 'Name cannot be empty' }, { status: 400 })
    }
    update.full_name = body.fullName.trim()
  }

  if (body.department !== undefined) update.department = body.department?.trim() || null
  if (body.designation !== undefined) update.designation = body.designation?.trim() || null

  // The cost centre, the band and the places are independent checks: asked
  // together rather than each waiting on the last (on a pooled, distant
  // database every query here is several round trips). Refused in the same
  // order as before.
  const existing = target.traveler_profile ?? {}
  const incoming: employees.ProfileJson = {}
  if (body.profile !== undefined) {
    for (const field of PROFILE_FIELDS) {
      if (body.profile[field] === undefined) continue
      const value = body.profile[field]
      incoming[field] = typeof value === 'string' ? value.trim() : value
    }
  }
  const costCode = body.costCentre !== undefined ? body.costCentre?.trim() || null : null
  const [costCentreKnown, bandRow, places] = await Promise.all([
    costCode ? clients.hasCostCentre(db, clientId, costCode) : Promise.resolve(true),
    body.band !== undefined ? employees.bandByCode(db, clientId, body.band) : Promise.resolve(null),
    // Countries become ISO codes, states and cities their real names; a
    // place that does not exist is refused rather than stored.
    body.profile !== undefined
      ? normalisePlaces(db, incoming as Record<string, string>, existing as Record<string, string>)
      : Promise.resolve(null),
  ])

  if (body.costCentre !== undefined) {
    // Checked against the client's own list so a typo doesn't silently create a
    // cost centre that exists on exactly one person and matches nothing in a report.
    if (costCode && !costCentreKnown) {
      return Response.json({
        error: `"${costCode}" is not one of this client's cost centres. Add it under Cost centres first.`,
      }, { status: 422 })
    }

    update.cost_centre = costCode
  }

  if (body.band !== undefined) {
    if (!bandRow) {
      return Response.json(
        { error: `Band "${body.band}" is not configured for this client` },
        { status: 422 }
      )
    }

    // band_code and band_rank are denormalised alongside band_id the same way
    // every other writer sets them, so policy resolution stays consistent.
    update.band_id = bandRow.id
    update.band_code = bandRow.code
    update.band_rank = bandRow.rank
  }

  if (places) {
    if (!places.ok) return Response.json({ error: places.error, field: places.field }, { status: 422 })
    Object.assign(incoming, places.fields)
    update.traveler_profile = { ...existing, ...incoming }
  }

  if (Object.keys(update).length === 0) {
    return Response.json({ error: 'Nothing to update' }, { status: 400 })
  }

  const updated = await employees.applyTravellerEdit(db, id, update)

  return Response.json({ ok: true, employee: updated && maskPassport(updated) })
})
