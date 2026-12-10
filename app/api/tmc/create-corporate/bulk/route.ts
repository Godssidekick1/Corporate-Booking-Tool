import { requireUser } from '@/app/lib/auth/session'
import { onboardClient, OnboardClientInput } from '@/app/lib/onboarding/onboardClient'
import { recordStandalone } from '@/app/lib/audit/record'
import { addEmployee, isEmployeeRole } from '@/app/lib/onboarding/addEmployee'
import { inviteFailure } from '@/app/lib/onboarding/onboardTmc'
import { requireTmcPermission } from '@/app/lib/permissions/requireTmcPermission'
import { NextRequest } from 'next/server'
import * as employees from '@/app/lib/repositories/employees'
import { route } from '@/app/lib/http/handler'
import { db, transaction, isConstraint } from '@/app/lib/db'

// ── POST /api/tmc/create-corporate/bulk ──────────────────────────────────────
// Creates ONE client (with admin invite), then its employee roster in the same
// request: rows typed into the onboarding form and rows from a CSV arrive here
// alike. Every row gets an account and an invite (addEmployee), whatever the
// booking mode. Failures are reported per row and never stop the rest.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_EMPLOYEES = 250

interface EmployeeCsvRow {
  email: string
  full_name: string
  role?: string
  band?: string
  department?: string
  cost_centre?: string
}

interface EmployeeResult {
  email: string
  status: 'created' | 'failed'
  error?: string
}

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()

  // manage_clients, not manage_users. This route's privileged act is bringing a
  // new client company into existence; the employee roster is a consequence of
  // that, not the point. manage_users governs people inside a client the TC has
  // already been given, which is a narrower thing and was the wrong gate here —
  // it let anyone who could edit travellers create tenants.
  const auth = await requireTmcPermission(db, user.id, 'manage_clients')
  if (!auth.authorized) {
    return Response.json({ error: auth.error }, { status: auth.status ?? 403 })
  }
  const tmcId = auth.tmcId!

  const body = await req.json()
  const client: OnboardClientInput = body.client
  const employeeRows: EmployeeCsvRow[] = body.employees ?? []

  if (!client) {
    return Response.json({ error: 'Client details are required' }, { status: 400 })
  }

  if (employeeRows.length > MAX_EMPLOYEES) {
    return Response.json(
      { error: `Maximum ${MAX_EMPLOYEES} employees per upload` },
      { status: 400 }
    )
  }

  // ── Step 1: create the client + admin ─────────────────────────────────────
  const clientResult = await onboardClient(tmcId, client)

  if (!clientResult.ok || !clientResult.clientId) {
    // 409 and the existing rows, not a flat 400: the caller is meant to show
    // these, ask, and retry with client.confirmDuplicateName — a plain error
    // string would leave the screen saying "already have a client named Acme"
    // with no way to proceed, which is a block rather than the warning intended.
    if (clientResult.duplicates) {
      return Response.json(
        { error: clientResult.error, duplicates: clientResult.duplicates },
        { status: 409 }
      )
    }
    return Response.json({ error: clientResult.error }, { status: 400 })
  }

  const clientId = clientResult.clientId

  if (employeeRows.length === 0) {
    return Response.json({
      ok: true,
      clientId,
      employeesCreated: 0,
      employeesFailed: 0,
      employeeResults: [],
    }, { status: 201 })
  }

  // ── Step 2: the bands just created for this client ────────────────────────
  // Matched case-insensitively against the client's OWN codes, and a blank
  // band means the least senior one. This used to uppercase the cell and
  // default to the literal 'L1' -- from before clients named their own bands,
  // so a client whose bands are "Band 1".."Band 4" failed every row.
  const bands = await employees.bandsForClient(db, clientId)
  const bandByCode = new Map(bands.map(b => [b.code.toLowerCase(), b]))
  const leastSenior = bands.reduce<typeof bands[number] | null>((low, b) => (!low || b.rank < low.rank ? b : low), null)

  // ── Step 3: create each employee, sequentially ──────────────────────────────
  // One at a time, each row its own transaction: one bad row (a duplicate
  // address, a refused email) must not take the rest of the file down with it,
  // and must not leave half of itself behind.
  const employeeResults: EmployeeResult[] = []

  for (const row of employeeRows) {
    const email = row.email?.trim().toLowerCase()
    const fullName = row.full_name?.trim()

    if (!email || !email.includes('@') || !fullName) {
      employeeResults.push({
        email: email || '(missing)',
        status: 'failed',
        error: 'Missing or invalid email/full_name',
      })
      continue
    }

    const role = row.role?.toLowerCase() || 'employee'
    if (!isEmployeeRole(role)) {
      employeeResults.push({ email, status: 'failed', error: `Invalid role: ${row.role}` })
      continue
    }

    const bandCell = row.band?.trim()
    const band = bandCell ? bandByCode.get(bandCell.toLowerCase()) : leastSenior
    if (!band) {
      employeeResults.push({ email, status: 'failed', error: `Unknown band: ${bandCell}` })
      continue
    }

    try {
      await transaction(tx => addEmployee(tx, {
        clientId,
        band,
        email,
        fullName,
        role,
        department: row.department?.trim() || null,
        costCentre: row.cost_centre?.trim() || null,
        setup: 'invite',
        createdBy: user.id,
      }), { tenantId: tmcId, userId: user.id })
      employeeResults.push({ email, status: 'created' })
    } catch (err) {
      employeeResults.push({ email, status: 'failed', error: inviteFailure(err)?.error ?? rowError(err) })
    }
  }

  const employeesCreated = employeeResults.filter(r => r.status === 'created').length
  const employeesFailed = employeeResults.filter(r => r.status === 'failed').length
  await recordStandalone('data.imported', {
    entityType: 'client', entityId: clientId, clientId,
    metadata: { import: 'new_client_with_employees', created: employeesCreated, failed: employeesFailed },
  })

  return Response.json({
    ok: true,
    clientId,
    employeesCreated,
    employeesFailed,
    employeeResults,
  }, { status: 201 })
})

// A row the database refused. The one a person can act on is a duplicate
// email; anything else is reported without the database's own wording.
function rowError(err: unknown): string {
  if (isConstraint(err, 'unique')) return 'Someone with this email already exists'
  console.error('[create-corporate] employee row failed', err)
  return 'Could not create this employee'
}
