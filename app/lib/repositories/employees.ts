import { sql, empty, json, join, many, maybeOne, one, exec, type Queryable, type Sql } from '@/app/lib/db/sql'
import { searchAcross, page, assignments } from '@/app/lib/db/fragments'
import type { Row } from '@/app/lib/db/types.generated'
import type { PageParams } from '@/app/lib/pagination'
import type { TravelerProfile } from '@/app/lib/book/types'

// ── Employees, bands and access ──────────────────────────────────────────────
// Owns: employees, bands, employee_permissions, employee_client_access.
//
// Everyone who signs in has an employees row -- corporate staff and TMC staff
// alike -- except platform admins, who live in tmcs.ts. Role, tenant and
// status on this row decide what every route will let a caller do.
// ─────────────────────────────────────────────────────────────────────────────

// ═══ Access checks ══════════════════════════════════════════════════════════
// Read on every TMC-side request by requireTmcPermission. Kept to the columns
// the check needs, and deliberately separate queries: a tmc_admin never needs
// the permission lookup, so it is not paid for.

export type AccessProfile = Pick<Row<'employees'>, 'role' | 'tmc_id' | 'status'>

export async function accessProfile(db: Queryable, employeeId: string): Promise<AccessProfile | null> {
  return maybeOne<AccessProfile>(db, sql`
    select role, tmc_id, status from employees where id = ${employeeId}`)
}

// The company and TMC an employee belongs to (a company employee's TMC is
// their company's). For audit entries written before anyone is signed in.
export async function tenantOf(db: Queryable, employeeId: string): Promise<{ client_id: string | null; tmc_id: string | null } | null> {
  return maybeOne(db, sql`
    select e.client_id, coalesce(e.tmc_id, c.tmc_id) as tmc_id
    from employees e left join clients c on c.id = e.client_id
    where e.id = ${employeeId}`)
}

export async function hasPermission(db: Queryable, employeeId: string, permissionKey: string): Promise<boolean> {
  const row = await maybeOne<{ ok: boolean }>(db, sql`
    select true as ok from employee_permissions
    where employee_id = ${employeeId} and permission_key = ${permissionKey}`)
  return row !== null
}

export async function hasClientAccess(db: Queryable, employeeId: string, clientId: string): Promise<boolean> {
  const row = await maybeOne<{ ok: boolean }>(db, sql`
    select true as ok from employee_client_access
    where employee_id = ${employeeId} and client_id = ${clientId}`)
  return row !== null
}

// The clients a TC has been granted. Empty is a real answer -- "sees nothing"
// -- and is different from the null that getAccessibleClientIds returns for a
// tmc_admin, who sees every client of their TMC.
export async function accessibleClientIds(db: Queryable, employeeId: string): Promise<string[]> {
  const rows = await many<{ client_id: string }>(db, sql`
    select client_id from employee_client_access
    where employee_id = ${employeeId}
    order by client_id`)
  return rows.map(r => r.client_id)
}

// ═══ Reporting chain ════════════════════════════════════════════════════════

export type ManagerCandidate = Pick<Row<'employees'>, 'id' | 'client_id' | 'manager_id'>

// An employee, only if they work at the given client -- a manager from another
// tenant must be indistinguishable from one who does not exist.
export async function findInClient(db: Queryable, employeeId: string, clientId: string): Promise<ManagerCandidate | null> {
  return maybeOne<ManagerCandidate>(db, sql`
    select id, client_id, manager_id from employees
    where id = ${employeeId} and client_id = ${clientId}`)
}

// Whether walking up the manager chain from `startId` (inclusive) reaches
// `targetId` within `maxDepth` steps.
//
// One query, where the loop it replaces issued one round trip PER LEVEL of the
// org chart -- up to 50. The depth bound is kept: a cycle that already exists
// in the data (from some other bug) must terminate rather than recurse forever,
// and WITH RECURSIVE over a cycle is exactly that without one.
export async function reportsUpTo(
  db: Queryable,
  startId: string,
  targetId: string,
  maxDepth: number
): Promise<boolean> {
  const row = await maybeOne<{ found: boolean }>(db, sql`
    with recursive chain (id, manager_id, depth) as (
      select id, manager_id, 1 from employees where id = ${startId}
      union all
      select e.id, e.manager_id, c.depth + 1
      from employees e
      join chain c on e.id = c.manager_id
      where c.depth < ${maxDepth}
    )
    select exists (select 1 from chain where id = ${targetId}) as found`)
  return row?.found === true
}

// ═══ Session routing ════════════════════════════════════════════════════════

export type SessionProfile = Pick<Row<'employees'>, 'role' | 'first_login_completed'>

// Read by proxy.ts to route a signed-in user to the right side of the product
// and to force first-login onboarding. Keyed by the id from a VERIFIED session;
// the proxy never passes an id it was handed by the browser.
export async function sessionProfile(db: Queryable, userId: string): Promise<SessionProfile | null> {
  return maybeOne<SessionProfile>(db, sql`
    select role, first_login_completed from employees where id = ${userId}`)
}

// ═══ Sign-in and activation ═════════════════════════════════════════════════

export type RoleAndStatus = Pick<Row<'employees'>, 'role' | 'status'>

export async function roleAndStatus(db: Queryable, employeeId: string): Promise<RoleAndStatus | null> {
  return maybeOne<RoleAndStatus>(db, sql`select role, status from employees where id = ${employeeId}`)
}

// First successful sign-in after an email invite: invited -> active. A no-op
// for anyone else, which is why the status is part of the WHERE rather than a
// read-then-write -- two tabs finishing an invite at once cannot race it.
export async function activateIfInvited(db: Queryable, employeeId: string): Promise<boolean> {
  const n = await exec(db, sql`
    update employees set status = 'active' where id = ${employeeId} and status = 'invited'`)
  return n > 0
}

// Whether the company this person belongs to is still in service. TMC staff
// carry no client_id and get { client_id: null, client_status: null }.
export interface ClientStanding {
  client_id: string | null
  client_status: string | null
}

export async function clientStanding(db: Queryable, employeeId: string): Promise<ClientStanding | null> {
  return maybeOne<ClientStanding>(db, sql`
    select e.client_id, c.status as client_status
    from employees e
    left join clients c on c.id = e.client_id
    where e.id = ${employeeId}`)
}

// ═══ Profile ════════════════════════════════════════════════════════════════

export type EmployeeProfile = Pick<Row<'employees'>,
  | 'id' | 'full_name' | 'email' | 'role' | 'status' | 'client_id' | 'tmc_id'
  | 'band_id' | 'band_code' | 'band_rank' | 'manager_id' | 'department' | 'cost_centre'
>

// The signed-in person, as /api/me reports them. Null means there is no row --
// a real answer (a platform admin, or a broken account) -- never a failure,
// which now throws instead of arriving as null and reading as "not found".
export async function profile(db: Queryable, employeeId: string): Promise<EmployeeProfile | null> {
  return maybeOne<EmployeeProfile>(db, sql`
    select id, full_name, email, role, status, client_id, tmc_id,
           band_id, band_code, band_rank, manager_id, department, cost_centre
    from employees where id = ${employeeId}`)
}

export async function permissionKeys(db: Queryable, employeeId: string): Promise<string[]> {
  const rows = await many<{ permission_key: string }>(db, sql`
    select permission_key from employee_permissions
    where employee_id = ${employeeId}
    order by permission_key`)
  return rows.map(r => r.permission_key)
}

// Travellers across a set of clients -- anyone not deactivated, which includes
// people who have been invited but not yet signed in.
export async function countActiveInClients(db: Queryable, clientIds: readonly string[]): Promise<number> {
  if (clientIds.length === 0) return 0
  const row = await one<{ n: number }>(db, sql`
    select count(*)::int as n from employees
    where client_id = any(${[...clientIds]}) and status <> 'deactivated'`)
  return row.n
}

// ═══ TMC-side account (/api/tmc/profile) ════════════════════════════════════

export type TmcAccount = Pick<Row<'employees'>,
  'id' | 'full_name' | 'email' | 'role' | 'status' | 'tmc_id' | 'created_at'>

export async function tmcAccount(db: Queryable, employeeId: string): Promise<TmcAccount | null> {
  return maybeOne<TmcAccount>(db, sql`
    select id, full_name, email, role, status, tmc_id, created_at
    from employees where id = ${employeeId}`)
}

// Display name only -- see the route for why nothing else is self-editable.
export async function rename(
  db: Queryable,
  employeeId: string,
  fullName: string
): Promise<Pick<Row<'employees'>, 'id' | 'full_name'> | null> {
  return maybeOne(db, sql`
    update employees set full_name = ${fullName}
    where id = ${employeeId}
    returning id, full_name`)
}

// ═══ Traveller profile (/api/employees/me) ══════════════════════════════════

export interface TravellerRecord {
  id: string
  full_name: string
  email: string
  traveler_profile: TravelerProfile | null
  first_login_completed: boolean
}

export async function travellerRecord(db: Queryable, employeeId: string): Promise<TravellerRecord | null> {
  return maybeOne<TravellerRecord>(db, sql`
    select id, full_name, email, traveler_profile, first_login_completed
    from employees where id = ${employeeId}`)
}

// The person's place at work, as their company keeps it: shown read-only on
// their own profile page (user, 2026-12-09: name, department and band must be
// visible even though only the admin changes them).
export interface WorkDetails {
  full_name: string
  email: string
  role: string
  designation: string | null
  department: string | null
  band_code: string | null
  band_label: string | null
  cost_centre_code: string | null
  cost_centre_name: string | null
  manager_name: string | null
  company_name: string | null
}

export async function workDetails(db: Queryable, employeeId: string): Promise<WorkDetails | null> {
  return maybeOne<WorkDetails>(db, sql`
    select e.full_name, e.email, e.role, e.designation, e.department,
           coalesce(b.code, e.band_code) as band_code, b.label as band_label,
           e.cost_centre as cost_centre_code, cc.name as cost_centre_name,
           m.full_name as manager_name, c.name as company_name
    from employees e
    left join bands b on b.id = e.band_id
    left join cost_centres cc on cc.client_id = e.client_id and cc.code = e.cost_centre
    left join employees m on m.id = e.manager_id
    left join clients c on c.id = e.client_id
    where e.id = ${employeeId}`)
}

export type SavedTravellerProfile = Pick<TravellerRecord, 'id' | 'traveler_profile' | 'first_login_completed'>

// Saving the profile IS the end of first-login onboarding: proxy.ts keeps
// redirecting to /profile until first_login_completed is true.
export async function saveTravellerProfile(
  db: Queryable,
  employeeId: string,
  profile: TravelerProfile
): Promise<SavedTravellerProfile | null> {
  return maybeOne<SavedTravellerProfile>(db, sql`
    update employees
    set traveler_profile = ${json(profile)}, first_login_completed = true
    where id = ${employeeId}
    returning id, traveler_profile, first_login_completed`)
}

// ═══ Corporate admin: the company's people ══════════════════════════════════

export type ClientScope = Pick<Row<'employees'>, 'client_id' | 'role'>

// Which company the caller administers, and whether they may.
export async function clientScope(db: Queryable, employeeId: string): Promise<ClientScope | null> {
  return maybeOne<ClientScope>(db, sql`select client_id, role from employees where id = ${employeeId}`)
}

export type Band = Pick<Row<'bands'>, 'id' | 'code' | 'rank'>

// Codes are matched exactly; callers that accept free-typed input normalise
// the case themselves.
// Case-insensitive: clients name their own bands ("Band 3", "L2"), and a person
// typing "band 3" means the same band. An exact match wins should a client
// ever hold codes differing only in case.
export async function bandByCode(db: Queryable, clientId: string, code: string): Promise<Band | null> {
  return maybeOne<Band>(db, sql`
    select id, code, rank from bands
    where client_id = ${clientId} and lower(code) = lower(${code})
    order by (code = ${code}) desc, id
    limit 1`)
}

export async function findByEmailInClient(
  db: Queryable,
  clientId: string,
  email: string
): Promise<Pick<Row<'employees'>, 'id' | 'status'> | null> {
  return maybeOne(db, sql`
    select id, status from employees where client_id = ${clientId} and email = ${email}`)
}

export type NewEmployee = Pick<Row<'employees'>,
  | 'id' | 'auth_user_id' | 'client_id' | 'band_id' | 'band_code' | 'band_rank'
  | 'email' | 'full_name' | 'role' | 'status' | 'onboarding_method'
  | 'first_login_completed' | 'department' | 'cost_centre'
>

export async function insert(db: Queryable, e: NewEmployee): Promise<void> {
  await exec(db, sql`
    insert into employees (
      id, auth_user_id, client_id, band_id, band_code, band_rank, email, full_name,
      role, status, onboarding_method, first_login_completed, department, cost_centre
    ) values (
      ${e.id}, ${e.auth_user_id}, ${e.client_id}, ${e.band_id}, ${e.band_code}, ${e.band_rank},
      ${e.email}, ${e.full_name}, ${e.role}, ${e.status}, ${e.onboarding_method},
      ${e.first_login_completed}, ${e.department}, ${e.cost_centre}
    )`)
}

// How a people list is narrowed. Exactly one of the two: specific people
// (a picker resolving the ids it already shows), or a searched page.
export type ListScope =
  | { ids: readonly string[] }
  | { search: string; page: Pick<PageParams, 'from' | 'to'> }

export interface Listed<T> {
  rows: T[]
  // Matches before paging -- the paged envelope's `total`.
  total: number
}

// Shared by directory() and roster(): the same filter feeds the page and the
// count, so the total always describes the rows the pages are cut from.
async function listEmployees<T>(
  db: Queryable,
  columns: Sql,
  where: Sql,
  scope: ListScope,
  searchColumns: readonly Sql[]
): Promise<Listed<T>> {
  let filter = where
  let limit = empty
  if ('ids' in scope) {
    if (scope.ids.length === 0) return { rows: [], total: 0 }
    filter = sql`${where} and id = any(${[...scope.ids]})`
  } else {
    filter = sql`${where} ${searchAcross(searchColumns, scope.search)}`
    limit = page(scope.page)
  }

  const [rows, count] = await Promise.all([
    many<T>(db, sql`select ${columns} from employees where ${filter} order by full_name, id ${limit}`),
    one<{ n: number }>(db, sql`select count(*)::int as n from employees where ${filter}`),
  ])
  return { rows, total: count.n }
}

export type DirectoryRow = Pick<Row<'employees'>,
  | 'id' | 'full_name' | 'email' | 'role' | 'status' | 'band_code' | 'department'
  | 'cost_centre' | 'onboarding_method' | 'manager_id' | 'top_of_hierarchy'
>

// The corporate settings/users table.
// filters: one role and/or one status (the Users screen's filter row).
export async function directory(
  db: Queryable, clientId: string, scope: ListScope, filters: { role?: string; status?: string } = {}
): Promise<Listed<DirectoryRow>> {
  return listEmployees<DirectoryRow>(
    db,
    sql`id, full_name, email, role, status, band_code, department, cost_centre,
        onboarding_method, manager_id, top_of_hierarchy`,
    sql`client_id = ${clientId}
      ${filters.role ? sql`and role = ${filters.role}` : empty}
      ${filters.status ? sql`and status = ${filters.status}` : empty}`,
    scope,
    [sql`full_name`, sql`email`, sql`department`, sql`cost_centre`]
  )
}

export type HierarchyRow = Pick<Row<'employees'>,
  'id' | 'full_name' | 'email' | 'role' | 'status' | 'band_code' | 'department' | 'manager_id' | 'top_of_hierarchy'
> & { manager_name: string | null }

// The corporate reporting-lines view: a searched page of a client's people,
// each with their manager's name joined in -- so a page needs no other page to
// say who someone reports to (it used to load up to 1,000 people to resolve
// names in the browser).
export async function hierarchy(
  db: Queryable,
  clientId: string,
  scope: { search: string; page: Pick<PageParams, 'from' | 'to'> }
): Promise<Listed<HierarchyRow>> {
  const filter = sql`e.client_id = ${clientId}
    ${searchAcross([sql`e.full_name`, sql`e.email`, sql`e.department`], scope.search)}`
  const [rows, count] = await Promise.all([
    many<HierarchyRow>(db, sql`
      select e.id, e.full_name, e.email, e.role, e.status, e.band_code, e.department,
             e.manager_id, e.top_of_hierarchy, m.full_name as manager_name
      from employees e
      left join employees m on m.id = e.manager_id
      where ${filter}
      order by e.full_name, e.id
      ${page(scope.page)}`),
    one<{ n: number }>(db, sql`select count(*)::int as n from employees e where ${filter}`),
  ])
  return { rows, total: count.n }
}

// Active people with no reporting line who are not the top by design: a
// 'manager' approval step resolves to nobody for them.
export async function countMissingManager(db: Queryable, clientId: string): Promise<number> {
  const r = await one<{ n: number }>(db, sql`
    select count(*)::int as n from employees
    where client_id = ${clientId} and status = 'active'
      and manager_id is null and top_of_hierarchy is not true`)
  return r.n
}

export type RosterRow = Pick<Row<'employees'>,
  'id' | 'full_name' | 'email' | 'band_code' | 'band_rank' | 'status' | 'manager_id' | 'top_of_hierarchy'>

// A client's people as the TMC sees them. `missingManager` narrows to people
// with no reporting line who are not the top by design -- the ones a 'manager'
// approval step would resolve to nobody for. Ignored when resolving ids.
export async function roster(
  db: Queryable,
  clientId: string,
  scope: ListScope,
  options: { missingManager?: boolean } = {}
): Promise<Listed<RosterRow>> {
  const missing = options.missingManager && !('ids' in scope)
    ? sql`and manager_id is null and top_of_hierarchy is not true`
    : empty
  return listEmployees<RosterRow>(
    db,
    sql`id, full_name, email, band_code, band_rank, status, manager_id, top_of_hierarchy`,
    sql`client_id = ${clientId} ${missing}`,
    scope,
    [sql`full_name`, sql`email`]
  )
}

export async function findWithStatusInClient(
  db: Queryable,
  employeeId: string,
  clientId: string
): Promise<Pick<Row<'employees'>, 'id' | 'client_id' | 'status' | 'role'> | null> {
  return maybeOne(db, sql`
    select id, client_id, status, role from employees where id = ${employeeId} and client_id = ${clientId}`)
}

export type CorporateEdit = Partial<Pick<Row<'employees'>, 'role' | 'status'>>

export type CorporateEditResult = Pick<Row<'employees'>,
  'id' | 'full_name' | 'email' | 'role' | 'status' | 'band_code' | 'manager_id'>

const CORPORATE_EDITABLE = { role: sql`role`, status: sql`status` } as const

// What a corporate admin may change about someone: role and status. Bands and
// reporting lines are the TMC's (applyReportingEdit).
export async function applyCorporateEdit(
  db: Queryable,
  employeeId: string,
  patch: CorporateEdit
): Promise<CorporateEditResult> {
  return one<CorporateEditResult>(db, sql`
    update employees set ${assignments(CORPORATE_EDITABLE, patch)}
    where id = ${employeeId}
    returning id, full_name, email, role, status, band_code, manager_id`)
}

// ═══ TMC side: reporting lines and bands ════════════════════════════════════

export type ReportingTarget = Pick<Row<'employees'>, 'id' | 'client_id' | 'full_name' | 'email' | 'role' | 'status' | 'top_of_hierarchy'>

export async function reportingTarget(db: Queryable, employeeId: string): Promise<ReportingTarget | null> {
  return maybeOne<ReportingTarget>(db, sql`
    select id, client_id, full_name, email, role, status, top_of_hierarchy from employees where id = ${employeeId}`)
}

// The client's active corporate admins, LOCKED until the transaction ends.
// Taken before demoting one: two desks removing the last two admins at the
// same moment would each see the other still there, and leave none.
export async function lockActiveAdmins(db: Queryable, clientId: string): Promise<string[]> {
  const rows = await many<{ id: string }>(db, sql`
    select id from employees where client_id = ${clientId} and role = 'admin' and status = 'active'
    order by id for update`)
  return rows.map(r => r.id)
}

export async function setRole(db: Queryable, employeeId: string, role: string): Promise<{ id: string; role: string }> {
  return one(db, sql`
    update employees set role = ${role} where id = ${employeeId} returning id, role`)
}

export type ReportingEdit = Partial<Pick<Row<'employees'>,
  'manager_id' | 'top_of_hierarchy' | 'band_id' | 'band_code' | 'band_rank'>>

export type ReportingEditResult = Pick<Row<'employees'>,
  'id' | 'full_name' | 'manager_id' | 'top_of_hierarchy' | 'band_code' | 'band_rank'>

const REPORTING_EDITABLE = {
  manager_id: sql`manager_id`,
  top_of_hierarchy: sql`top_of_hierarchy`,
  band_id: sql`band_id`,
  band_code: sql`band_code`,
  band_rank: sql`band_rank`,
} as const

// band_code and band_rank travel with band_id: they are denormalised onto the
// employee so policy resolution needs no join, and must never disagree with it.
export async function applyReportingEdit(
  db: Queryable,
  employeeId: string,
  patch: ReportingEdit
): Promise<ReportingEditResult> {
  return one<ReportingEditResult>(db, sql`
    update employees set ${assignments(REPORTING_EDITABLE, patch)}
    where id = ${employeeId}
    returning id, full_name, manager_id, top_of_hierarchy, band_code, band_rank`)
}

// ═══ Travel counsellors (TMC staff) ═════════════════════════════════════════

export type CounsellorRow = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'status' | 'created_at' | 'branch_id'>

export async function counsellors(db: Queryable, tmcId: string, scope: ListScope): Promise<Listed<CounsellorRow>> {
  return listEmployees<CounsellorRow>(
    db,
    sql`id, full_name, email, status, created_at, branch_id`,
    sql`tmc_id = ${tmcId} and role = 'tc'`,
    scope,
    [sql`full_name`, sql`email`]
  )
}

export async function findCounsellorInTmc(
  db: Queryable,
  employeeId: string,
  tmcId: string
): Promise<Pick<Row<'employees'>, 'id'> | null> {
  return maybeOne(db, sql`
    select id from employees where id = ${employeeId} and tmc_id = ${tmcId} and role = 'tc'`)
}

export async function findByEmailInTmc(
  db: Queryable,
  tmcId: string,
  email: string
): Promise<Pick<Row<'employees'>, 'id'> | null> {
  return maybeOne(db, sql`select id from employees where tmc_id = ${tmcId} and email = ${email}`)
}

export interface NewCounsellor {
  id: string
  tmc_id: string
  full_name: string
  email: string
}

// A counsellor starts 'invited' with no client of their own; what they can
// reach is granted separately (grantPermissions, grantClientAccess).
export async function insertCounsellor(db: Queryable, c: NewCounsellor): Promise<void> {
  await exec(db, sql`
    insert into employees (id, auth_user_id, tmc_id, client_id, full_name, email, role, status)
    values (${c.id}, ${c.id}, ${c.tmc_id}, null, ${c.full_name}, ${c.email}, 'tc', 'invited')`)
}

export async function setStatus(db: Queryable, employeeId: string, status: string): Promise<void> {
  await exec(db, sql`update employees set status = ${status} where id = ${employeeId}`)
}

// Organisational only -- a branch grants nothing.
export async function setBranch(db: Queryable, employeeId: string, branchId: string | null): Promise<void> {
  await exec(db, sql`update employees set branch_id = ${branchId} where id = ${employeeId}`)
}

// ═══ Grants: permissions and client access ══════════════════════════════════

export interface PermissionGrant { employee_id: string; permission_key: string }
export interface ClientGrant { employee_id: string; client_id: string }

export async function permissionsFor(db: Queryable, employeeIds: readonly string[]): Promise<PermissionGrant[]> {
  if (employeeIds.length === 0) return []
  return many<PermissionGrant>(db, sql`
    select employee_id, permission_key from employee_permissions
    where employee_id = any(${[...employeeIds]})
    order by employee_id, permission_key`)
}

export async function clientAccessFor(db: Queryable, employeeIds: readonly string[]): Promise<ClientGrant[]> {
  if (employeeIds.length === 0) return []
  return many<ClientGrant>(db, sql`
    select employee_id, client_id from employee_client_access
    where employee_id = any(${[...employeeIds]})
    order by employee_id, client_id`)
}

// One statement for the whole set. A repeated key violates the primary key and
// fails the statement -- inside a transaction, the whole replacement.
export async function grantPermissions(
  db: Queryable,
  employeeId: string,
  keys: readonly string[],
  // Null when the grantor has no employees row (a platform admin).
  grantedBy: string | null
): Promise<void> {
  if (keys.length === 0) return
  await exec(db, sql`
    insert into employee_permissions (employee_id, permission_key, granted_by)
    select ${employeeId}, k, ${grantedBy} from unnest(${[...keys]}::text[]) as k`)
}

export async function grantClientAccess(
  db: Queryable,
  employeeId: string,
  clientIds: readonly string[],
  grantedBy: string
): Promise<void> {
  if (clientIds.length === 0) return
  await exec(db, sql`
    insert into employee_client_access (employee_id, client_id, granted_by)
    select ${employeeId}, c, ${grantedBy} from unnest(${[...clientIds]}::uuid[]) as c`)
}

export async function revokeAllPermissions(db: Queryable, employeeId: string): Promise<void> {
  await exec(db, sql`delete from employee_permissions where employee_id = ${employeeId}`)
}

export async function revokeAllClientAccess(db: Queryable, employeeId: string): Promise<void> {
  await exec(db, sql`delete from employee_client_access where employee_id = ${employeeId}`)
}

// ═══ Branch staff ═══════════════════════════════════════════════════════════
// Who works out of which branch. Branches themselves are tmcs.ts's; the
// question "who is there" is about employees.

export async function staffCountsByBranch(db: Queryable, branchIds: readonly string[]): Promise<Map<string, number>> {
  if (branchIds.length === 0) return new Map()
  const rows = await many<{ branch_id: string; n: number }>(db, sql`
    select branch_id, count(*)::int as n from employees
    where branch_id = any(${[...branchIds]})
    group by branch_id`)
  return new Map(rows.map(r => [r.branch_id, r.n]))
}

export type BranchStaff = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'role' | 'status'>

export async function staffAtBranch(db: Queryable, branchId: string): Promise<BranchStaff[]> {
  return many<BranchStaff>(db, sql`
    select id, full_name, email, role, status from employees
    where branch_id = ${branchId}
    order by full_name, id`)
}

export async function countAtBranch(db: Queryable, branchId: string): Promise<number> {
  return (await one<{ n: number }>(db, sql`
    select count(*)::int as n from employees where branch_id = ${branchId}`)).n
}

// ═══ Bands ══════════════════════════════════════════════════════════════════
// A client's own grading vocabulary. `rank` is the structural part policy
// groups match on; code and label are whatever the client calls them.
//
// Renames reach employees through the bands_sync_employees trigger, in the
// same statement -- nothing here copies band_code/band_rank on a band edit.

export type BandRow = Pick<Row<'bands'>, 'id' | 'code' | 'label' | 'rank'>
export type BandRecord = BandRow & Pick<Row<'bands'>, 'client_id'>

export async function bandsForClient(db: Queryable, clientId: string): Promise<BandRow[]> {
  return many<BandRow>(db, sql`
    select id, code, label, rank from bands where client_id = ${clientId} order by rank, id`)
}

export async function band(db: Queryable, bandId: string): Promise<BandRecord | null> {
  return maybeOne<BandRecord>(db, sql`
    select id, client_id, code, label, rank from bands where id = ${bandId}`)
}

// The band already holding a rank, if any. `limit 1` rather than expecting
// one: rank is unique by convention, not by constraint, and a client that
// already has a clash must still get a clear 409 here rather than a 500.
export async function bandAtRank(
  db: Queryable,
  clientId: string,
  rank: number,
  exceptBandId?: string
): Promise<Pick<Row<'bands'>, 'code'> | null> {
  return maybeOne(db, sql`
    select code from bands
    where client_id = ${clientId} and rank = ${rank}
    ${exceptBandId ? sql`and id <> ${exceptBandId}` : empty}
    order by code
    limit 1`)
}

export async function insertBand(
  db: Queryable,
  b: Pick<Row<'bands'>, 'client_id' | 'code' | 'label' | 'rank'>
): Promise<BandRow> {
  return one<BandRow>(db, sql`
    insert into bands (client_id, code, label, rank)
    values (${b.client_id}, ${b.code}, ${b.label}, ${b.rank})
    returning id, code, label, rank`)
}

export type BandEdit = Partial<Pick<Row<'bands'>, 'code' | 'label' | 'rank'>>

const BAND_EDITABLE = { code: sql`code`, label: sql`label`, rank: sql`rank` } as const

export async function updateBand(db: Queryable, bandId: string, patch: BandEdit): Promise<BandRow> {
  return one<BandRow>(db, sql`
    update bands set ${assignments(BAND_EDITABLE, patch)}
    where id = ${bandId}
    returning id, code, label, rank`)
}

export async function deleteBand(db: Queryable, bandId: string): Promise<void> {
  await exec(db, sql`delete from bands where id = ${bandId}`)
}

// People per band code at a client -- what a rename touches and what blocks a
// delete.
export async function headcountByBandCode(db: Queryable, clientId: string): Promise<Map<string, number>> {
  const rows = await many<{ band_code: string; n: number }>(db, sql`
    select band_code, count(*)::int as n from employees
    where client_id = ${clientId} and band_code is not null
    group by band_code`)
  return new Map(rows.map(r => [r.band_code, r.n]))
}

export async function countOnBandCode(db: Queryable, clientId: string, code: string): Promise<number> {
  return (await one<{ n: number }>(db, sql`
    select count(*)::int as n from employees where client_id = ${clientId} and band_code = ${code}`)).n
}

// ═══ Traveller profiles, TMC side ═══════════════════════════════════════════
// The travel desk maintains the corporate half of a traveller's record (band,
// cost centre, department) and the travel document half on their behalf.
//
// traveler_profile is typed loosely here on purpose: the TMC side MERGES into
// it, and must carry through whatever keys the traveller saved themselves.

export type ProfileJson = Record<string, unknown>

export type TravellerRosterRow = Pick<Row<'employees'>,
  | 'id' | 'full_name' | 'email' | 'role' | 'status' | 'band_code' | 'band_rank' | 'department'
  | 'cost_centre' | 'designation' | 'manager_id' | 'top_of_hierarchy' | 'first_login_completed'
> & {
  traveler_profile: ProfileJson | null
  // Whether they have set a password, i.e. can sign in today. Someone invited
  // and never accepted, or added before everyone got credentials, cannot.
  can_sign_in: boolean
}

// roles narrows the list ('admin' for the "Admins only" filter); absent: everyone.
export async function travellerRoster(
  db: Queryable,
  clientId: string,
  scope: ListScope,
  roles?: readonly string[]
): Promise<Listed<TravellerRosterRow>> {
  return listEmployees<TravellerRosterRow>(
    db,
    sql`id, full_name, email, role, status, band_code, band_rank, department, cost_centre,
        designation, manager_id, top_of_hierarchy, traveler_profile, first_login_completed,
        public.account_can_sign_in(id) as can_sign_in`,
    roles?.length ? sql`client_id = ${clientId} and role = any(${[...roles]})` : sql`client_id = ${clientId}`,
    scope,
    [sql`full_name`, sql`email`, sql`department`, sql`designation`, sql`cost_centre`]
  )
}

// Every client's people at once, for the Traveller profiles list before a
// client is chosen: the TMC's clients (clientIds null) or a counsellor's
// portfolio. Each row says whose client it is.
export async function travellerRosterAcross(
  db: Queryable,
  reach: { tmcId: string; clientIds: readonly string[] | null },
  scope: ListScope,
  roles?: readonly string[]
): Promise<Listed<TravellerRosterRow & { client_id: string; client_name: string | null }>> {
  const inReach = reach.clientIds === null
    ? sql`client_id in (select id from clients where tmc_id = ${reach.tmcId})`
    : sql`client_id = any(${[...reach.clientIds]}) and client_id in (select id from clients where tmc_id = ${reach.tmcId})`
  return listEmployees(
    db,
    sql`id, client_id, (select c.name from clients c where c.id = employees.client_id) as client_name,
        full_name, email, role, status, band_code, band_rank, department, cost_centre,
        designation, manager_id, top_of_hierarchy, traveler_profile, first_login_completed,
        public.account_can_sign_in(id) as can_sign_in`,
    roles?.length ? sql`${inReach} and role = any(${[...roles]})` : inReach,
    scope,
    [sql`full_name`, sql`email`, sql`department`, sql`designation`, sql`cost_centre`]
  )
}

// ═══ The company's people, counted (Settings → Company) ═════════════════════

export interface CompanyPeople {
  active: number
  invited: number
  deactivated: number
  admins: number
  finance: number
  // Active people with no reporting line who are not at the top.
  noManager: number
  departments: number
  bands: { code: string; label: string; rank: number; people: number }[]
}

export async function companyPeople(db: Queryable, clientId: string): Promise<CompanyPeople> {
  const [counts, bands] = await Promise.all([
    one<Omit<CompanyPeople, 'bands'>>(db, sql`
      select count(*) filter (where status = 'active')::int as active,
             count(*) filter (where status = 'invited')::int as invited,
             count(*) filter (where status = 'deactivated')::int as deactivated,
             count(*) filter (where status = 'active' and role = 'admin')::int as admins,
             count(*) filter (where status = 'active' and role = 'finance')::int as finance,
             count(*) filter (where status = 'active' and manager_id is null and not top_of_hierarchy)::int as "noManager",
             count(distinct nullif(trim(department), '')) filter (where status <> 'deactivated')::int as departments
      from employees where client_id = ${clientId}`),
    many<CompanyPeople['bands'][number]>(db, sql`
      select b.code, b.label, b.rank,
             (select count(*)::int from employees e where e.client_id = b.client_id and e.band_code = b.code and e.status <> 'deactivated') as people
      from bands b where b.client_id = ${clientId} order by b.rank, b.id`),
  ])
  return { ...counts, bands }
}

export interface ProfileTarget {
  id: string
  client_id: string | null
  traveler_profile: ProfileJson | null
}

export async function profileTarget(db: Queryable, employeeId: string): Promise<ProfileTarget | null> {
  return maybeOne<ProfileTarget>(db, sql`
    select id, client_id, traveler_profile from employees where id = ${employeeId}`)
}

// The profile keyed by email, for matching an uploaded roster to people.
export async function profilesByEmail(
  db: Queryable,
  clientId: string
): Promise<(ProfileTarget & Pick<Row<'employees'>, 'email'>)[]> {
  return many(db, sql`
    select id, client_id, email, traveler_profile from employees
    where client_id = ${clientId}
    order by email, id`)
}

export type RosterExportRow = Pick<Row<'employees'>,
  'email' | 'full_name' | 'band_code' | 'cost_centre' | 'department' | 'designation'
> & { traveler_profile: ProfileJson | null }

export async function rosterForExport(db: Queryable, clientId: string): Promise<RosterExportRow[]> {
  return many<RosterExportRow>(db, sql`
    select email, full_name, band_code, cost_centre, department, designation, traveler_profile
    from employees where client_id = ${clientId}
    order by full_name, id`)
}

export type TravellerEdit = Partial<Pick<Row<'employees'>,
  'full_name' | 'department' | 'designation' | 'cost_centre' | 'band_id' | 'band_code' | 'band_rank'
>> & { traveler_profile?: ProfileJson }

export type TravellerEditResult = Pick<Row<'employees'>,
  'id' | 'full_name' | 'email' | 'band_code' | 'band_rank' | 'department' | 'cost_centre' | 'designation'
> & { traveler_profile: ProfileJson | null }

const TRAVELLER_EDITABLE = {
  full_name: sql`full_name`,
  department: sql`department`,
  designation: sql`designation`,
  cost_centre: sql`cost_centre`,
  band_id: sql`band_id`,
  band_code: sql`band_code`,
  band_rank: sql`band_rank`,
  traveler_profile: sql`traveler_profile`,
} as const

// The caller has already merged traveler_profile with what was there; this
// writes the result whole.
export async function applyTravellerEdit(
  db: Queryable,
  employeeId: string,
  patch: TravellerEdit
): Promise<TravellerEditResult> {
  const values = {
    ...patch,
    traveler_profile: patch.traveler_profile === undefined ? undefined : json(patch.traveler_profile),
  }
  return one<TravellerEditResult>(db, sql`
    update employees set ${assignments(TRAVELLER_EDITABLE, values)}
    where id = ${employeeId}
    returning id, full_name, email, band_code, band_rank, department, cost_centre, designation, traveler_profile`)
}

// ═══ People, as the client screens count them ═══════════════════════════════

// People per client, excluding deactivated -- "how big is this client", not
// how many rows exist.
export async function activeHeadcounts(db: Queryable, clientIds: readonly string[]): Promise<Map<string, number>> {
  if (clientIds.length === 0) return new Map()
  const rows = await many<{ client_id: string; n: number }>(db, sql`
    select client_id, count(*)::int as n from employees
    where client_id = any(${[...clientIds]}) and status <> 'deactivated'
    group by client_id`)
  return new Map(rows.map(r => [r.client_id, r.n]))
}

// TMC-side staff (tmc_admin or tc) at this TMC -- who may be a client's
// account manager. A corporate employee's id satisfies the foreign key too.
export async function isTmcStaff(db: Queryable, employeeId: string, tmcId: string): Promise<boolean> {
  const row = await maybeOne<{ ok: boolean }>(db, sql`
    select true as ok from employees
    where id = ${employeeId} and tmc_id = ${tmcId} and role in ('tmc_admin', 'tc')`)
  return row !== null
}

export type CorporateAdmin = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'status' | 'created_at'>

export async function corporateAdmins(db: Queryable, clientId: string): Promise<CorporateAdmin[]> {
  return many<CorporateAdmin>(db, sql`
    select id, full_name, email, status, created_at from employees
    where client_id = ${clientId} and role = 'admin'
    order by full_name, id`)
}

// An admin of THIS client, re-read so a reset is only ever sent to the address
// on file -- never to one a caller supplied.
export async function corporateAdmin(
  db: Queryable,
  employeeId: string,
  clientId: string
): Promise<Pick<Row<'employees'>, 'id' | 'full_name' | 'email'> | null> {
  return maybeOne(db, sql`
    select id, full_name, email from employees
    where id = ${employeeId} and client_id = ${clientId} and role = 'admin'`)
}

// ═══ Cost centres, as employees carry them ══════════════════════════════════
// employees.cost_centre is the code as text, not a foreign key.

export type CostCentreUsage = Pick<Row<'employees'>, 'cost_centre' | 'department'>

export async function costCentreUsage(db: Queryable, clientId: string): Promise<CostCentreUsage[]> {
  return many<CostCentreUsage>(db, sql`
    select cost_centre, department from employees where client_id = ${clientId} order by id`)
}

export async function countOnCostCentre(db: Queryable, clientId: string, code: string): Promise<number> {
  return (await one<{ n: number }>(db, sql`
    select count(*)::int as n from employees where client_id = ${clientId} and cost_centre = ${code}`)).n
}

// Carries everyone on `from` to `to`; returns how many moved.
export async function moveCostCentre(db: Queryable, clientId: string, from: string, to: string): Promise<number> {
  return exec(db, sql`
    update employees set cost_centre = ${to} where client_id = ${clientId} and cost_centre = ${from}`)
}

// ═══ Policy subject ═════════════════════════════════════════════════════════

// The traveller as the policy check sees them: their client and band code.
// The band's RANK is read from the client's own bands row (bandByCode), not
// from the denormalised band_rank here -- that is the lookup the policy has
// always used.
export async function policySubject(
  db: Queryable,
  employeeId: string
): Promise<Pick<Row<'employees'>, 'client_id' | 'band_code'> | null> {
  return maybeOne(db, sql`select client_id, band_code from employees where id = ${employeeId}`)
}

// ═══ Whose bookings a person may see ════════════════════════════════════════

export type EmployeeScope = Pick<Row<'employees'>, 'id' | 'role' | 'client_id'>

export async function scope(db: Queryable, employeeId: string): Promise<EmployeeScope | null> {
  return maybeOne<EmployeeScope>(db, sql`select id, role, client_id from employees where id = ${employeeId}`)
}

export async function idsInClient(db: Queryable, clientId: string | null): Promise<string[]> {
  if (!clientId) return []
  const rows = await many<{ id: string }>(db, sql`
    select id from employees where client_id = ${clientId} order by id`)
  return rows.map(r => r.id)
}

export async function namesByIds(db: Queryable, employeeIds: readonly string[]): Promise<Map<string, string>> {
  if (employeeIds.length === 0) return new Map()
  const rows = await many<{ id: string; full_name: string }>(db, sql`
    select id, full_name from employees where id = any(${[...employeeIds]})`)
  return new Map(rows.map(r => [r.id, r.full_name]))
}

export async function fullName(db: Queryable, employeeId: string): Promise<string | null> {
  return (await maybeOne<{ full_name: string }>(db, sql`
    select full_name from employees where id = ${employeeId}`))?.full_name ?? null
}

// The signed-in traveller: their id and company. Null when they have no
// employees row.
export async function traveller(db: Queryable, employeeId: string): Promise<Pick<Row<'employees'>, 'id' | 'client_id'> | null> {
  return maybeOne(db, sql`select id, client_id from employees where id = ${employeeId}`)
}

// Someone a booker might book for: what decides whether they may
// (app/lib/book/bookingActor.ts). Only people at a client can travel; TMC
// staff have no client and are never returned.
export interface BookableTraveller {
  id: string
  client_id: string
  status: string
  tmc_id: string
  client_status: string
  booking_mode: string
}

// The people a booker may pick from (GET /api/book/travellers): one client,
// or a TMC's clients (all of them, or a counsellor's portfolio), never the
// deactivated nor anyone at a removed client. Readiness is reported as flags:
// the profile values themselves are only read for the one person chosen.
export interface BookableRow {
  id: string
  full_name: string
  email: string | null
  band_code: string | null
  department: string | null
  designation: string | null
  status: string
  client_id: string
  client_name: string
  booking_mode: string
  profile_ready: boolean
  has_passport: boolean
}

export type BookableScope =
  | { clientId: string }
  | { tmcId: string; clientIds: readonly string[] | null; clientId?: string | null }

export async function bookableList(db: Queryable, within: BookableScope, scope: ListScope): Promise<Listed<BookableRow>> {
  const where = 'tmcId' in within
    ? sql`client_id in (select id from clients where tmc_id = ${within.tmcId} and status <> 'inactive'
                         ${within.clientIds ? sql`and id = any(${[...within.clientIds]})` : empty}
                         ${within.clientId ? sql`and id = ${within.clientId}` : empty})`
    : sql`client_id = ${within.clientId}`
  return listEmployees<BookableRow>(
    db,
    sql`id, full_name, email, band_code, department, designation, status, client_id,
        (select c.name from clients c where c.id = employees.client_id) as client_name,
        (select c.booking_mode from clients c where c.id = employees.client_id) as booking_mode,
        coalesce(traveler_profile->>'dateOfBirth', '') <> '' and coalesce(traveler_profile->>'mobile', '') <> '' as profile_ready,
        coalesce(traveler_profile->>'passportNumber', '') <> '' as has_passport`,
    sql`${where} and status <> 'deactivated'`,
    scope,
    [sql`full_name`, sql`email`, sql`department`, sql`designation`]
  )
}

export async function bookableTraveller(db: Queryable, employeeId: string): Promise<BookableTraveller | null> {
  return maybeOne<BookableTraveller>(db, sql`
    select e.id, e.client_id, e.status, c.tmc_id, c.status as client_status, c.booking_mode
    from employees e join clients c on c.id = e.client_id
    where e.id = ${employeeId}`)
}

// ═══ Approver candidates ════════════════════════════════════════════════════
// The raw facts pickApprover (app/lib/approval-engine) chooses from. Which
// rows count as candidates lives HERE, in SQL: active, at this client, in the
// right role. The ranking does not.

export type ReportingLine = Pick<Row<'employees'>, 'manager_id' | 'top_of_hierarchy'>

export async function reportingLine(db: Queryable, employeeId: string): Promise<ReportingLine | null> {
  return maybeOne<ReportingLine>(db, sql`
    select manager_id, top_of_hierarchy from employees where id = ${employeeId}`)
}

export type RankedCandidate = Pick<Row<'employees'>, 'id' | 'band_code' | 'created_at'>

// Active managers and admins at the client, for a rank-scoped step. A manager
// is whoever has an active direct report -- the reporting line, not a role
// (there is no 'manager' role; see 20261006000000_no_manager_role).
export async function rankedApprovers(db: Queryable, clientId: string): Promise<RankedCandidate[]> {
  return many<RankedCandidate>(db, sql`
    select e.id, e.band_code, e.created_at from employees e
    where e.client_id = ${clientId} and e.status = 'active'
      and (e.role = 'admin' or exists (
        select 1 from employees r where r.manager_id = e.id and r.status = 'active'))
    order by e.created_at, e.id`)
}

// Whether anyone active reports to this person -- what makes them a manager.
export async function hasDirectReports(db: Queryable, employeeId: string): Promise<boolean> {
  return (await one<{ yes: boolean }>(db, sql`
    select exists (select 1 from employees where manager_id = ${employeeId} and status = 'active') as yes`)).yes
}

// The longest-serving active person in a role -- a finance or admin step.
export async function longestServing(db: Queryable, clientId: string, role: string): Promise<string | null> {
  return (await maybeOne<{ id: string }>(db, sql`
    select id from employees
    where client_id = ${clientId} and role = ${role} and status = 'active'
    order by created_at, id
    limit 1`))?.id ?? null
}

// Band code -> rank at this client.
export async function bandRanks(db: Queryable, clientId: string): Promise<Map<string, number>> {
  const rows = await many<{ code: string; rank: number }>(db, sql`
    select code, rank from bands where client_id = ${clientId}`)
  return new Map(rows.map(r => [r.code, r.rank]))
}

export type BandLabel = Pick<Row<'bands'>, 'code' | 'label' | 'rank'>

export async function bandLabels(db: Queryable, clientId: string): Promise<BandLabel[]> {
  return many<BandLabel>(db, sql`
    select code, label, rank from bands where client_id = ${clientId} order by rank, id`)
}

export async function bandCode(db: Queryable, employeeId: string): Promise<string | null> {
  return (await maybeOne<{ band_code: string | null }>(db, sql`
    select band_code from employees where id = ${employeeId}`))?.band_code ?? null
}

export type RoutingRow = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'band_code' | 'status'>

// A client's people for the approval-routing roster.
export async function routingRoster(db: Queryable, clientId: string): Promise<RoutingRow[]> {
  return many<RoutingRow>(db, sql`
    select id, full_name, email, band_code, status from employees
    where client_id = ${clientId} order by full_name, id`)
}

export async function idsInClientAmong(
  db: Queryable,
  clientId: string,
  employeeIds: readonly string[]
): Promise<string[]> {
  if (employeeIds.length === 0) return []
  const rows = await many<{ id: string }>(db, sql`
    select id from employees where client_id = ${clientId} and id = any(${[...employeeIds]}) order by id`)
  return rows.map(r => r.id)
}

export type TravellerCard = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'department'>

export async function travellerCards(db: Queryable, employeeIds: readonly string[]): Promise<TravellerCard[]> {
  if (employeeIds.length === 0) return []
  return many<TravellerCard>(db, sql`
    select id, full_name, email, department from employees where id = any(${[...employeeIds]}) order by id`)
}

// ═══ Forms of payment ═══════════════════════════════════════════════════════

export type Identity = Pick<Row<'employees'>, 'id' | 'role' | 'tmc_id' | 'client_id' | 'status'>

// Who is asking, on both sides of the TMC/corporate line.
export async function identity(db: Queryable, employeeId: string): Promise<Identity | null> {
  return maybeOne<Identity>(db, sql`select id, role, tmc_id, client_id, status from employees where id = ${employeeId}`)
}

// The TMC a traveller belongs to, through their client. Null for someone at no
// client -- or for no one at all.
export async function tmcOfTraveller(db: Queryable, employeeId: string): Promise<string | null> {
  return (await maybeOne<{ tmc_id: string }>(db, sql`
    select c.tmc_id from employees e join clients c on c.id = e.client_id where e.id = ${employeeId}`))?.tmc_id ?? null
}

// ═══ Onboarding ═════════════════════════════════════════════════════════════

export type StaffMember = Pick<Row<'employees'>, 'id' | 'full_name' | 'email' | 'role' | 'status' | 'created_at'>

// A TMC's own desk: admins and counsellors, never its clients' travellers.
// Grouped by role for the screen; by name alone for the spreadsheet.
export async function staffOfTmc(db: Queryable, tmcId: string, order: 'role' | 'name' = 'role'): Promise<StaffMember[]> {
  return many<StaffMember>(db, sql`
    select id, full_name, email, role, status, created_at from employees
    where tmc_id = ${tmcId} and role in ('tmc_admin', 'tc')
    order by ${order === 'role' ? sql`role, full_name, id` : sql`full_name, id`}`)
}

export interface NewTmcAdmin {
  id: string
  tmc_id: string
  full_name: string
  email: string
}

// Invited, so the account exists: auth_user_id is set, as it is for a TC.
export async function insertTmcAdmin(db: Queryable, a: NewTmcAdmin): Promise<void> {
  await exec(db, sql`
    insert into employees (id, auth_user_id, tmc_id, client_id, full_name, email, role, status)
    values (${a.id}, ${a.id}, ${a.tmc_id}, null, ${a.full_name}, ${a.email}, 'tmc_admin', 'invited')`)
}

export type NewBand = Pick<Row<'bands'>, 'code' | 'label' | 'rank'>

// A client's whole ladder in one statement.
export async function insertBands(db: Queryable, clientId: string, bands: readonly NewBand[]): Promise<BandRow[]> {
  if (bands.length === 0) return []
  return many<BandRow>(db, sql`
    insert into bands (client_id, code, label, rank)
    values ${join(bands.map(b => sql`(${clientId}, ${b.code}, ${b.label}, ${b.rank})`))}
    returning id, code, label, rank`)
}

export interface NewClientAdmin {
  id: string
  client_id: string
  band: BandRow
  full_name: string
  email: string
}

// A client's first admin, invited at onboarding. band_code and band_rank are
// denormalised from bands so profile reads need no join.
export async function insertClientAdmin(db: Queryable, a: NewClientAdmin): Promise<void> {
  await exec(db, sql`
    insert into employees (id, auth_user_id, client_id, tmc_id, band_id, band_code, band_rank,
                           full_name, email, role, status, onboarding_method)
    values (${a.id}, ${a.id}, ${a.client_id}, null, ${a.band.id}, ${a.band.code}, ${a.band.rank},
            ${a.full_name}, ${a.email}, 'admin', 'invited', 'invite')`)
}
