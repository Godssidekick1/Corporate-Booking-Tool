import { requireUser } from '@/app/lib/auth/session'
import { NextRequest } from 'next/server'
import type { TravelerProfile } from '@/app/lib/book/types'
import { db } from '@/app/lib/db'
import * as employees from '@/app/lib/repositories/employees'
import { route } from '@/app/lib/http/handler'
import { normalisePlaces } from '@/app/lib/places/normalisePlaces'

// ── GET / PATCH /api/employees/me ─────────────────────────────────────────────
// Self-service profile endpoint — an employee reading/writing their OWN
// traveler_profile only. Not a general employee-management route (that's
// /api/employees, TMC/admin-facing); this is scoped to employees.id === the
// caller's auth user id (same convention as every other /api/book/* route),
// no client_id/role checks needed since it can never touch another row.
//
// GET also returns the person's work details (company, designation,
// department, band, cost centre, manager, role), read-only: the company admin
// keeps them, and the page shows them so the person can see them.
//
// GET returns the current profile (null if never filled in) plus
// first_login_completed, so /profile can decide whether to show a
// "welcome, let's set up your profile" framing vs. a normal edit form.
//
// PATCH validates the shape server-side (not just trusting the client) since
// this feeds directly into AddPassengerDetails later — a malformed
// traveler_profile wouldn't surface as an error until someone tries to book,
// which is a much worse place to catch it. Also sets first_login_completed
// to true on first successful save, closing the loop the proxy's redirect
// depends on.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async () => {
  const user = await requireUser()

  // A database failure throws (500) rather than reading as "not found".
  const [employee, work] = await Promise.all([employees.travellerRecord(db, user.id), employees.workDetails(db, user.id)])

  if (!employee) {
    return Response.json({ error: 'Employee record not found' }, { status: 404 })
  }

  return Response.json({
    ok: true,
    fullName: employee.full_name,
    email: employee.email,
    travelerProfile: employee.traveler_profile,
    firstLoginCompleted: employee.first_login_completed,
    work: work ? {
      company: work.company_name, designation: work.designation, department: work.department,
      band: work.band_code ? { code: work.band_code, label: work.band_label } : null,
      costCentre: work.cost_centre_code ? { code: work.cost_centre_code, name: work.cost_centre_name } : null,
      manager: work.manager_name, role: work.role,
    } : null,
  })
})

const VALID_TITLES = ['MR', 'MRS', 'MS', 'MSTR', 'MISS']
const VALID_GENDERS = ['Male', 'Female']
const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/  // DD/MM/YYYY, matches PassengerDetail's expected format
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MOBILE_RE = /^[6-9]\d{9}$/  // Indian mobile numbers: 10 digits, starting 6-9

function validateTravelerProfile(body: unknown): { profile?: TravelerProfile; error?: string } {
  if (!body || typeof body !== 'object') return { error: 'Invalid request body' }
  const b = body as Record<string, unknown>

  if (typeof b.title !== 'string' || !VALID_TITLES.includes(b.title)) {
    return { error: `title must be one of ${VALID_TITLES.join(', ')}` }
  }
  if (typeof b.gender !== 'string' || !VALID_GENDERS.includes(b.gender)) {
    return { error: `gender must be one of ${VALID_GENDERS.join(', ')}` }
  }
  if (typeof b.dateOfBirth !== 'string' || !DATE_RE.test(b.dateOfBirth)) {
    return { error: 'dateOfBirth must be in DD/MM/YYYY format' }
  }

  // Passport fields are optional as a set, but if any one is provided the
  // others should be too — a passport number with no expiry date isn't
  // useful data to have saved.
  const passportFields = ['passportNumber', 'issuingCountry', 'nationality', 'passportExpiryDate'] as const
  const providedPassportFields = passportFields.filter(f => b[f])
  if (providedPassportFields.length > 0 && providedPassportFields.length < passportFields.length) {
    return { error: 'If any passport field is provided, all of passportNumber, issuingCountry, nationality, and passportExpiryDate are required' }
  }
  if (b.passportExpiryDate && (typeof b.passportExpiryDate !== 'string' || !DATE_RE.test(b.passportExpiryDate))) {
    return { error: 'passportExpiryDate must be in DD/MM/YYYY format' }
  }

  // Contact details — required as a full set. These are the corporate
  // record of how to reach this person and are locked on the booking page
  // once saved here, so partial/missing contact info would leave someone
  // unable to complete a self-booking at all.
  if (typeof b.email !== 'string' || !EMAIL_RE.test(b.email)) {
    return { error: 'A valid email address is required' }
  }
  if (typeof b.mobile !== 'string' || !MOBILE_RE.test(b.mobile)) {
    return { error: 'A valid 10-digit mobile number is required' }
  }
  if (typeof b.address !== 'string' || !b.address.trim()) {
    return { error: 'Address is required' }
  }
  if (typeof b.city !== 'string' || !b.city.trim()) {
    return { error: 'City is required' }
  }
  if (typeof b.state !== 'string' || !b.state.trim()) {
    return { error: 'State is required' }
  }
  if (typeof b.zipCode !== 'string' || !b.zipCode.trim()) {
    return { error: 'ZIP code is required' }
  }

  return {
    profile: {
      title: b.title,
      gender: b.gender,
      dateOfBirth: b.dateOfBirth,
      passportNumber: (b.passportNumber as string) || undefined,
      issuingCountry: (b.issuingCountry as string) || undefined,
      nationality: (b.nationality as string) || undefined,
      passportExpiryDate: (b.passportExpiryDate as string) || undefined,
      mealPreference: b.mealPreference as 'Non-Veg' | 'Veg' | 'Vegan' | 'Eggetarian' | undefined,
      email: b.email,
      mobile: b.mobile,
      address: (b.address as string).trim(),
      city: (b.city as string).trim(),
      state: (b.state as string).trim(),
      zipCode: (b.zipCode as string).trim(),
      country: (b.country as string) || undefined,
    },
  }
}

export const PATCH = route(async (req: NextRequest) => {
  const user = await requireUser()

  const body = await req.json()
  const { profile, error: validationError } = validateTravelerProfile(body)

  if (validationError || !profile) {
    return Response.json({ error: validationError }, { status: 400 })
  }

  // Countries become ISO codes (what the airline takes), states and cities
  // their real names; a place that does not exist is refused.
  const { nationality, issuingCountry, country, state, city } = profile
  const places = await normalisePlaces(db, { nationality, issuingCountry, country, state, city })
  if (!places.ok) return Response.json({ error: places.error, field: places.field }, { status: 422 })
  Object.assign(profile, places.fields)

  let updated: employees.SavedTravellerProfile | null
  try {
    updated = await employees.saveTravellerProfile(db, user.id, profile)
  } catch (err) {
    console.error('Traveler profile update error:', err)
    updated = null
  }

  if (!updated) {
    return Response.json({ error: 'Could not save your profile' }, { status: 500 })
  }

  return Response.json({
    ok: true,
    travelerProfile: updated.traveler_profile,
    firstLoginCompleted: updated.first_login_completed,
  })
})