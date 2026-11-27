import { requireUser } from '@/app/lib/auth/session'
import { requireTmcPermission } from '@/app/lib/permissions/requireTmcPermission'
import { PAYMENT_TYPES, type PaymentType } from '@/app/lib/fop/paymentTypes'
import { NextRequest } from 'next/server'
import { db, isConstraint } from '@/app/lib/db'
import * as employees from '@/app/lib/repositories/employees'
import * as clients from '@/app/lib/repositories/clients'
import * as tmcs from '@/app/lib/repositories/tmcs'
import { route } from '@/app/lib/http/handler'

// ── GET /api/tmc/clients/[id] ─────────────────────────────────────────────
// Full detail view of one client client. tmc_admin sees any of their
// clients; a TC needs explicit access to this specific client.
//
// ── PATCH /api/tmc/clients/[id] ───────────────────────────────────────────
// tmc_admin, or a TC holding `manage_clients` who also has access to this
// specific client. It used to be tmc_admin-only. Correcting a client's GST
// number or phone is exactly the kind of routine account work a senior
// counsellor does, and forcing it through an admin made the admin a bottleneck
// rather than a control.
//
// The client-id argument to requireTmcPermission is what keeps it honest: the
// permission alone is not enough, the TC must also be assigned to this client.
// ─────────────────────────────────────────────────────────────────────────────

const ALLOWED_CURRENCIES = ['INR'] as const
const ALLOWED_BOOKING_MODES = ['sbt', 'cbt', 'both'] as const

// Must match the CHECK constraint on clients.size. Validated here rather than
// trusted from the select, since a PATCH is just an HTTP call — sending an
// unlisted value would surface as a raw constraint violation and a 500.
const ALLOWED_SIZES = ['1-50', '51-200', '201-1000', '1001+'] as const

// setup_completed is deliberately absent: it is derived onboarding progress,
// not a setting someone toggles.
const ALLOWED_STATUSES = ['active', 'inactive'] as const

const ALLOWED_APPROVAL_MODES = ['before_booking', 'not_required'] as const
// The trip sign-off is asked for when a trip is submitted, not before booking.
const ALLOWED_TRIP_APPROVAL_MODES = ['not_required', 'on_submit'] as const
const ALLOWED_OUT_OF_POLICY = ['approve', 'block_red'] as const
const ALLOWED_DUPLICATE_CHECKS = ['off', 'warn', 'block'] as const
const ALLOWED_WITHIN_POLICY = ['auto', 'required'] as const
// Expense claims: every claim to the chain, only claims with a policy flag or
// a duplicate/authenticity warning, or none (approved on submit).
const ALLOWED_EXPENSE_APPROVAL_MODES = ['every_claim', 'flagged_only', 'not_required'] as const

// ── The Corporate Settings surface ───────────────────────────────────────────
// GET and PATCH return the same record (clients.ClientSettings, one column list
// in the repository), so they cannot disagree about what a client is. They
// once did: `size` was in the PATCH's returning select but NOT in the GET's, so
// the detail screen loaded the field blank and wrote that blank back on the
// next save.

// Free text: trimmed, empty becomes NULL. A blank contact should read as "not
// recorded", and every consumer already handles null.
const TEXT_FIELDS = [
  'registered_address', 'industry', 'primary_contact_phone',
  'client_code', 'sap_customer_code', 'sap_group_code', 'email', 'phone',
  'address_1', 'address_2', 'city', 'state', 'pincode',
  'collections_name', 'collections_email', 'collections_mobile',
] as const

// Uppercased on write. A client code is canonically uppercase, and a lowercase
// copy would not match anything searched for later. GSTINs used to be here too;
// they live on client_gst_registrations now, because a corporate bills through
// several of them and one column could hold one.
const UPPERCASE_FIELDS = ['client_code'] as const

// The Corporate Settings toggles. Booleans only — anything not a boolean is
// ignored rather than coerced, so a stray "false" string cannot switch booking
// off for a whole company.
const BOOLEAN_FIELDS = [
  'booking_activation', 'hold_activation', 'dom_ticketing', 'intl_ticketing',
  'hold_auto_issue', 'sbt_ticketing', 'policy_controlling', 'personal_bookings_allowed',
  'guest_bookings_allowed', 'out_of_policy_reason_required',
  'agency_fop_allowed', 'corporate_fop_allowed',
  // "Traveller pays" splits in two: bta_cta is their card already stored here,
  // bta_cta_manual is them typing it at the gateway. See app/lib/fop/paymentTypes.ts
  // — in this product those letters mean the traveller's card, not a corporate
  // lodged account.
  'bta_cta_allowed', 'bta_cta_manual_allowed',
  // The commercial switches. discount_active and processing_fee_active were
  // recorded-only until the commercial rules engine landed; all three now decide
  // whether a rule of that kind is applied to this client's fares.
  'markup_active', 'discount_active', 'processing_fee_active',
] as const

const REFUND_RULE_FIELDS = ['refund_markup', 'refund_processing_fee', 'tmc_cancellation_fee', 'tmc_cancellation_fee_unit', 'gst_rate'] as const

type UpdateClientBody = {
  name?: string
  timezone?: string
  currency?: string
  country?: string
  booking_mode?: string
  client_group_id?: string | null
  size?: string | null
  // Preference order over the four payment types. Always all four — the
  // booleans above say which are in play, this says which wins when several are.
  fop_priority?: string[]
  status?: string
  // Which of the TMC's own staff owns this client — the KAM on the old screen.
  managed_by?: string | null
  // The TMC branch servicing this client. Drives which branch-scoped form of
  // payment applies to their bookings, and is the Sales Office / Branch Location
  // the old screen shows three separate ways.
  branch_id?: string | null
  air_approval_mode?: string
  hotel_approval_mode?: string
  trip_approval_mode?: string
  out_of_policy_handling?: string
  duplicate_booking_check?: string
  // Null: follow the traveller's policy group.
  within_policy_approval?: string | null
  // A re-priced fare rising by more than this (% of the approved fare, or ₹)
  // goes back for approval. Null: never.
  fare_rise_reapproval?: number | null
  fare_rise_reapproval_unit?: string
  // A waiting approval passes to the approver's manager after this. Null: never.
  approval_escalation_hours?: number | null
  ticket_footer_text?: string | null
  // The refund rule for this client's cancelled tickets (app/lib/refunds).
  refund_markup?: boolean
  refund_processing_fee?: boolean
  tmc_cancellation_fee?: number
  tmc_cancellation_fee_unit?: string
  gst_rate?: number
  // Expenses (app/lib/expenses): on or off, how old an expense may be, the
  // receipt limit, and who must approve claims.
  expenses_enabled?: boolean
  expense_max_age_days?: number
  expense_receipt_required_above?: number
  expense_approval_mode?: string
} & Partial<Record<typeof TEXT_FIELDS[number], string | null>>
  & Partial<Record<typeof BOOLEAN_FIELDS[number], boolean>>

type Ctx = { params: Promise<{ id: string }> }

export const GET = route(async (req: NextRequest, { params }: Ctx) => {
  const { id } = await params
  const user = await requireUser()

  const caller = await employees.accessProfile(db, user.id)

  if (!caller || !caller.tmc_id || (caller.role !== 'tmc_admin' && caller.role !== 'tc')) {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (caller.role === 'tc' && !(await employees.hasClientAccess(db, user.id, id))) {
    return Response.json({ error: 'No access to this client' }, { status: 403 })
  }

  const client = await clients.settings(db, id, caller.tmc_id)

  if (!client) {
    return Response.json({ error: 'Client not found' }, { status: 404 })
  }

  return Response.json({ ok: true, client })
})

export const PATCH = route(async (req: NextRequest, { params }: Ctx) => {
  const { id } = await params
  const user = await requireUser()

  const parsed: unknown = await req.json().catch(() => null)
  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  const body = (isObject ? parsed : {}) as UpdateClientBody

  // The refund rule alone may also be set by whoever processes refunds: it is
  // edited from the Cancellation queues as well as from Corporate Settings.
  // Anything else needs manage_clients.
  const refundRuleOnly = Object.keys(body).length > 0 && Object.keys(body).every(k => (REFUND_RULE_FIELDS as readonly string[]).includes(k))
  let auth = await requireTmcPermission(db, user.id, 'manage_clients', id)
  if (!auth.authorized && refundRuleOnly) auth = await requireTmcPermission(db, user.id, 'process_refunds', id)
  if (!auth.authorized) {
    return Response.json({ error: auth.error }, { status: auth.status ?? 403 })
  }
  const tmcId = auth.tmcId!

  if (!(await clients.statusInTmc(db, id, tmcId))) {
    return Response.json({ error: 'Client not found' }, { status: 404 })
  }
  if (!isObject) return Response.json({ error: 'The request body must be a JSON object.' }, { status: 400 })

  const { name, timezone, currency, country, booking_mode, client_group_id } = body

  const update: clients.ClientSettingsEdit = {}

  // Free text, uniformly. Empty clears rather than storing '' — a blank GST
  // field should read as "not recorded", and every consumer already handles
  // null. GST and client code are uppercased; neither is format-validated,
  // because this is a TMC recording what a client told them and rejecting an
  // unusual-but-real identifier is worse than storing one that needs fixing.
  for (const field of TEXT_FIELDS) {
    if (body[field] === undefined) continue
    update[field] = body[field]?.trim() || null
  }

  // Booleans only. A stray "false" string would be truthy, and switching
  // booking off for a whole company on a type coercion is not a failure mode
  // worth allowing.
  for (const field of BOOLEAN_FIELDS) {
    const value = body[field]
    if (typeof value === 'boolean') update[field] = value
  }

  if (name !== undefined) {
    const trimmed = name.trim()
    if (!trimmed) {
      return Response.json({ error: 'Client name cannot be empty' }, { status: 400 })
    }
    update.name = trimmed
  }

  if (timezone !== undefined) {
    if (!timezone.trim()) {
      return Response.json({ error: 'Timezone cannot be empty' }, { status: 400 })
    }
    update.timezone = timezone
  }

  if (currency !== undefined) {
    const upper = currency.trim().toUpperCase()
    if (!ALLOWED_CURRENCIES.includes(upper as typeof ALLOWED_CURRENCIES[number])) {
      return Response.json({ error: `Unsupported currency: ${currency}` }, { status: 400 })
    }
    update.currency = upper
  }

  if (country !== undefined) {
    update.country = country.trim()
  }

  for (const field of UPPERCASE_FIELDS) {
    const value: unknown = body[field]
    if (value === undefined) continue
    update[field] = (typeof value === 'string' ? value.trim().toUpperCase() : '') || null
  }

  for (const mode of ['air_approval_mode', 'hotel_approval_mode'] as const) {
    const value = body[mode]
    if (value === undefined) continue
    if (!ALLOWED_APPROVAL_MODES.includes(value as typeof ALLOWED_APPROVAL_MODES[number])) {
      return Response.json({ error: `Invalid ${mode}: ${value}` }, { status: 400 })
    }
    update[mode] = value
  }

  if (body.trip_approval_mode !== undefined) {
    const value = body.trip_approval_mode
    if (!ALLOWED_TRIP_APPROVAL_MODES.includes(value as typeof ALLOWED_TRIP_APPROVAL_MODES[number])) {
      return Response.json({ error: `Invalid trip_approval_mode: ${value}` }, { status: 400 })
    }
    update.trip_approval_mode = value
  }

  if (body.out_of_policy_handling !== undefined) {
    const value = body.out_of_policy_handling
    if (!ALLOWED_OUT_OF_POLICY.includes(value as typeof ALLOWED_OUT_OF_POLICY[number])) {
      return Response.json({ error: `Invalid out_of_policy_handling: ${value}` }, { status: 400 })
    }
    update.out_of_policy_handling = value
  }

  if (body.duplicate_booking_check !== undefined) {
    const value = body.duplicate_booking_check
    if (!ALLOWED_DUPLICATE_CHECKS.includes(value as typeof ALLOWED_DUPLICATE_CHECKS[number])) {
      return Response.json({ error: `Invalid duplicate_booking_check: ${value}` }, { status: 400 })
    }
    update.duplicate_booking_check = value
  }

  if (body.within_policy_approval !== undefined) {
    const value = body.within_policy_approval
    if (value !== null && !ALLOWED_WITHIN_POLICY.includes(value as typeof ALLOWED_WITHIN_POLICY[number])) {
      return Response.json({ error: `Invalid within_policy_approval: ${value}` }, { status: 400 })
    }
    update.within_policy_approval = value
  }

  if (body.fare_rise_reapproval !== undefined) {
    const v = body.fare_rise_reapproval
    if (v !== null && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
      return Response.json({ error: 'fare_rise_reapproval must be a number of 0 or more, or null' }, { status: 400 })
    }
    update.fare_rise_reapproval = v
  }
  if (body.fare_rise_reapproval_unit !== undefined) {
    if (body.fare_rise_reapproval_unit !== 'pct' && body.fare_rise_reapproval_unit !== 'inr') {
      return Response.json({ error: `Invalid fare_rise_reapproval_unit: ${body.fare_rise_reapproval_unit}` }, { status: 400 })
    }
    update.fare_rise_reapproval_unit = body.fare_rise_reapproval_unit
  }
  if (body.approval_escalation_hours !== undefined) {
    const v = body.approval_escalation_hours
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 720)) {
      return Response.json({ error: 'approval_escalation_hours must be a whole number of hours from 1 to 720, or null' }, { status: 400 })
    }
    update.approval_escalation_hours = v
  }
  if (body.ticket_footer_text !== undefined) {
    const text = typeof body.ticket_footer_text === 'string' ? body.ticket_footer_text.trim() : null
    if (text && text.length > 500) {
      return Response.json({ error: 'The ticket footer can be at most 500 characters' }, { status: 400 })
    }
    update.ticket_footer_text = text || null
  }

  // ── The refund rule ──────────────────────────────────────────────────────
  for (const field of ['refund_markup', 'refund_processing_fee'] as const) {
    if (body[field] === undefined) continue
    if (typeof body[field] !== 'boolean') return Response.json({ error: `${field} must be true or false` }, { status: 400 })
    update[field] = body[field]
  }
  if (body.tmc_cancellation_fee_unit !== undefined) {
    if (body.tmc_cancellation_fee_unit !== 'amount' && body.tmc_cancellation_fee_unit !== 'percent') {
      return Response.json({ error: 'tmc_cancellation_fee_unit must be amount or percent' }, { status: 400 })
    }
    update.tmc_cancellation_fee_unit = body.tmc_cancellation_fee_unit
  }
  if (body.tmc_cancellation_fee !== undefined || body.tmc_cancellation_fee_unit !== undefined) {
    const current = await clients.settings(db, id, tmcId)
    const fee = body.tmc_cancellation_fee ?? Number(current?.tmc_cancellation_fee ?? 0)
    const unit = body.tmc_cancellation_fee_unit ?? current?.tmc_cancellation_fee_unit ?? 'amount'
    if (typeof fee !== 'number' || !Number.isFinite(fee) || fee < 0 || fee > (unit === 'percent' ? 100 : 1_000_000)) {
      return Response.json({
        error: unit === 'percent' ? 'The TMC cancellation fee must be a percentage from 0 to 100.' : 'The TMC cancellation fee must be an amount from 0 to 10,00,000.',
      }, { status: 400 })
    }
    if (body.tmc_cancellation_fee !== undefined) update.tmc_cancellation_fee = Math.round(fee * 100) / 100
  }
  if (body.gst_rate !== undefined) {
    const v = body.gst_rate
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
      return Response.json({ error: 'The GST rate must be a percentage from 0 to 100.' }, { status: 400 })
    }
    update.gst_rate = v
  }

  // ── Expenses ─────────────────────────────────────────────────────────────
  if (body.expenses_enabled !== undefined) {
    if (typeof body.expenses_enabled !== 'boolean') return Response.json({ error: 'expenses_enabled must be true or false' }, { status: 400 })
    update.expenses_enabled = body.expenses_enabled
  }
  if (body.expense_max_age_days !== undefined) {
    const v = body.expense_max_age_days
    if (!(Number.isInteger(v) && v >= 1 && v <= 365)) {
      return Response.json({ error: 'The oldest expense that can be claimed must be a whole number of days from 1 to 365.' }, { status: 400 })
    }
    update.expense_max_age_days = v
  }
  if (body.expense_receipt_required_above !== undefined) {
    const v = body.expense_receipt_required_above
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000) {
      return Response.json({ error: 'The receipt limit must be an amount from 0 to 10,00,000 (0 means every expense needs a receipt).' }, { status: 400 })
    }
    update.expense_receipt_required_above = Math.round(v * 100) / 100
  }
  if (body.expense_approval_mode !== undefined) {
    const value = body.expense_approval_mode
    if (!ALLOWED_EXPENSE_APPROVAL_MODES.includes(value as typeof ALLOWED_EXPENSE_APPROVAL_MODES[number])) {
      return Response.json({ error: `Invalid expense_approval_mode: ${value}` }, { status: 400 })
    }
    update.expense_approval_mode = value
  }

  if (body.size !== undefined) {
    const size = body.size?.trim() || null
    if (size && !ALLOWED_SIZES.includes(size as typeof ALLOWED_SIZES[number])) {
      return Response.json(
        { error: `Invalid size: ${size}. Must be one of ${ALLOWED_SIZES.join(', ')}` },
        { status: 400 }
      )
    }
    update.size = size
  }

  if (body.status !== undefined) {
    if (!ALLOWED_STATUSES.includes(body.status as typeof ALLOWED_STATUSES[number])) {
      return Response.json(
        { error: `Invalid status: ${body.status}. Must be one of ${ALLOWED_STATUSES.join(', ')}` },
        { status: 400 }
      )
    }
    update.status = body.status
  }

  // The same four values, each exactly once. Validated here as well as by the
  // CHECK constraint so a bad payload reads as a 400 explaining itself rather
  // than a 500 quoting a constraint name.
  //
  // Buckets used to be set from this route — three columns naming one bucket
  // each. They are gone: bucket membership is the mechanism the resolvers
  // actually read, and it is edited at PUT /api/tmc/clients/[id]/buckets.
  if (body.fop_priority !== undefined) {
    const order = body.fop_priority
    const valid =
      Array.isArray(order) &&
      order.length === PAYMENT_TYPES.length &&
      new Set(order).size === PAYMENT_TYPES.length &&
      order.every(t => PAYMENT_TYPES.includes(t as PaymentType))

    if (!valid) {
      return Response.json(
        { error: `fop_priority must list each of ${PAYMENT_TYPES.join(', ')} exactly once` },
        { status: 400 }
      )
    }
    update.fop_priority = order
  }

  if (body.managed_by !== undefined) {
    if (!body.managed_by) {
      update.managed_by = null
    } else {
      // Restricted to TMC-side staff at THIS TMC. managed_by is a plain FK to
      // employees, so a corporate employee's id would satisfy the constraint
      // and produce an account manager who doesn't work for the TMC.
      if (!(await employees.isTmcStaff(db, body.managed_by, tmcId))) {
        return Response.json(
          { error: 'Account manager must be a member of your TMC' },
          { status: 422 }
        )
      }
      update.managed_by = body.managed_by
    }
  }

  if (body.branch_id !== undefined) {
    if (!body.branch_id) {
      update.branch_id = null
    } else {
      // Verified against this TMC: branch_id is a plain FK, so another tenant's
      // branch would satisfy the constraint and silently drive this client's
      // form-of-payment resolution.
      if (!(await tmcs.branchInTmc(db, body.branch_id, tmcId))) {
        return Response.json({ error: 'Branch not found for this TMC' }, { status: 422 })
      }
      update.branch_id = body.branch_id
    }
  }

  if (client_group_id !== undefined) {
    if (client_group_id === null || client_group_id === '') {
      update.client_group_id = null
    } else {
      if (!(await clients.groupInTmc(db, client_group_id, tmcId))) {
        return Response.json({ error: 'Client group not found for this TMC' }, { status: 404 })
      }
      update.client_group_id = client_group_id
    }
  }

  if (booking_mode !== undefined) {
    if (!ALLOWED_BOOKING_MODES.includes(booking_mode as typeof ALLOWED_BOOKING_MODES[number])) {
      return Response.json(
        { error: `Invalid booking_mode: ${booking_mode}. Must be one of ${ALLOWED_BOOKING_MODES.join(', ')}` },
        { status: 400 }
      )
    }
    update.booking_mode = booking_mode
  }

  if (Object.keys(update).length === 0) {
    return Response.json({ error: 'No fields to update' }, { status: 400 })
  }

  let updated: clients.ClientSettings | null
  try {
    // Scoped to the TMC in the write itself, not only by the check above: the
    // two are separate statements.
    updated = await clients.updateSettings(db, id, tmcId, update)
  } catch (err) {
    // The partial unique index on (tmc_id, client_code) surfaces as a raw
    // constraint name otherwise, which says nothing about what to fix.
    if (isConstraint(err, 'unique')) {
      return Response.json(
        { error: `Client code "${body.client_code}" is already used by another client.` },
        { status: 409 }
      )
    }
    throw err
  }

  if (!updated) {
    return Response.json({ error: 'Client not found' }, { status: 404 })
  }

  return Response.json({ ok: true, client: updated })
})

// ── DELETE /api/tmc/clients/[id] ─────────────────────────────────────────────
// Deactivates a client. It does NOT remove the row, and the method name is the
// only thing about this that says "delete".
//
// A client owns bookings with real PNRs, tickets that have been paid for, GST
// registrations a finance team reconciles against, and commercial assignments
// that explain what past bookings were charged. Hard-deleting cascades through
// all of it — `bookings` alone would either be orphaned or destroyed — so what a
// TMC means by "remove this client" is: their people stop getting in, they stop
// appearing in the lists, and the history stays. That is a status change.
//
// Same reasoning, and the same shape, as DELETE /api/trips/[tripId], which
// soft-deletes for exactly this reason: "a trip can have real bookings (PNRs,
// money already spent with an airline)".
//
// Reversible by design: PATCH { status: 'active' } puts them back, and nothing
// about the client was altered in the meantime. The clients list offers that as
// Reactivate.
//
// WHAT ACTUALLY ENFORCES IT lives in two places, because the status column had
// never been read by anything before this:
//   • app/api/auth/signin — their people can no longer sign in
//   • app/lib/clients/clientGates — booking, hold and ticketing all close, which
//     covers any session still open when the switch was thrown
// ─────────────────────────────────────────────────────────────────────────────

export const DELETE = route(async (req: NextRequest, { params }: Ctx) => {
  const { id } = await params
  const user = await requireUser()

  // manage_clients, matching PATCH. Deactivating a client is a bigger act than
  // editing one, so anything narrower would be wrong.
  const auth = await requireTmcPermission(db, user.id, 'manage_clients', id)
  if (!auth.authorized) {
    return Response.json({ error: auth.error }, { status: auth.status ?? 403 })
  }
  const tmcId = auth.tmcId!

  const existing = await clients.statusInTmc(db, id, tmcId)

  if (!existing) {
    return Response.json({ error: 'Client not found' }, { status: 404 })
  }

  // Idempotent. Deactivating an already-inactive client is not an error — it is
  // someone clicking twice, or two people clicking at once.
  if (existing.status === 'inactive') {
    return Response.json({ ok: true, client: { id: existing.id, status: 'inactive' } })
  }

  const updated = await clients.setStatus(db, id, tmcId, 'inactive')

  if (!updated) {
    return Response.json({ error: 'Client not found' }, { status: 404 })
  }

  return Response.json({ ok: true, client: updated })
})
