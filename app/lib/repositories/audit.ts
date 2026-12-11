import { sql, exec, json, many, maybeOne, empty, join, type Queryable, type Sql } from '@/app/lib/db/sql'

// ── Audit trail ──────────────────────────────────────────────────────────────
// Owns: audit_log.
//
// Append-only, enforced by the database (20261210000000_audit_trail_foundation):
// the app may only read and add. Written ONLY through app/lib/audit/record.ts,
// which fills the actor, request, category, severity and visibility and strips
// secrets from metadata (an architecture test keeps it that way).
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditEntry {
  action: string
  entityType: string
  entityId: string
  // Who did it: the signed-in person, or null for an anonymous request.
  userId: string | null
  clientId?: string | null
  tmcId?: string | null
  metadata?: Record<string, unknown>
  // From app/lib/audit/record.ts.
  actorRole?: string | null
  subjectEmployeeId?: string | null
  requestId?: string | null
  category?: string
  severity?: string
  visibility?: string
  ip?: string | null
  userAgent?: string | null
}

// What happened to one record, oldest first, with who did it. For the TMC
// desk's booking page; metadata never carries a secret (see above).
export interface AuditLine {
  id: string
  action: string
  created_at: string
  user_name: string | null
  metadata: Record<string, unknown>
}

export async function forEntity(db: Queryable, entityType: string, entityId: string): Promise<AuditLine[]> {
  return many<AuditLine>(db, sql`
    select a.id, a.action, a.created_at, e.full_name as user_name, a.metadata
    from audit_log a left join employees e on e.id = a.user_id
    where a.entity_type = ${entityType} and a.entity_id = ${entityId}
    order by a.created_at, a.id`)
}

export async function append(db: Queryable, e: AuditEntry): Promise<void> {
  await exec(db, sql`
    insert into audit_log (client_id, tmc_id, user_id, action, entity_type, entity_id, metadata,
                           actor_role, subject_employee_id, request_id, category, severity, visibility, ip, user_agent)
    values (${e.clientId ?? null}, ${e.tmcId ?? null}, ${e.userId}, ${e.action}, ${e.entityType},
            ${e.entityId}, ${json(e.metadata ?? {})},
            ${e.actorRole ?? null}, ${e.subjectEmployeeId ?? null}, ${e.requestId ?? null}, ${e.category ?? 'other'},
            ${e.severity ?? 'info'}, ${e.visibility ?? 'client'}, ${e.ip ?? null}::inet, ${e.userAgent ?? null})`)
}

// An entry of this action for this record in the last few minutes: for events
// recorded at most once in a while (auth.locked_out).
export async function recentFor(db: Queryable, action: string, entityId: string, minutes: number): Promise<boolean> {
  return !!(await maybeOne(db, sql`
    select 1 from audit_log
    where action = ${action} and entity_id = ${entityId} and created_at > now() - make_interval(mins => ${minutes})
    limit 1`))
}

// Refused requests already recorded for this person and route in the last
// ten minutes (access.denied is aggregated: record.ts).
export async function recentDenial(db: Queryable, userId: string, route: string): Promise<boolean> {
  return !!(await maybeOne(db, sql`
    select 1 from audit_log
    where action = 'access.denied' and user_id = ${userId} and metadata->>'route' = ${route}
      and created_at > now() - interval '10 minutes'
    limit 1`))
}

// ── Reading the trail (the audit screens: app/components/audit) ──────────────
// What a caller may read is decided by the database's read policy
// (app_audit_read): a TMC's staff read their TMC's and its clients' client and
// tmc entries; the system scope (platform admins) reads everything. These
// queries add only the filters the screen asked for.

export interface AuditFilter {
  // Days in India's time, inclusive: yyyy-mm-dd.
  from: string
  to: string
  categories?: string[]
  action?: string | null
  severity?: string | null
  // An entry by this person (actor), about them (subject), or either.
  personId?: string | null
  personRole?: 'actor' | 'subject' | 'either'
  // The list as it stood when the reader opened it: entries up to this
  // sequence number, so numbered pages do not shift as new entries arrive.
  asOf?: string | null
  clientId?: string | null
  tmcId?: string | null
  requestId?: string | null
  // What a search resolved to (resolveSearch): entries about these records,
  // or by or about these people. An empty search result matches nothing.
  search?: { entityIds: string[]; personIds: string[] } | null
}

export interface AuditRow {
  id: string
  seq: string
  created_at: string
  // created_at to the microsecond, for the page cursor (a JavaScript date
  // keeps milliseconds only, which would skip same-click entries).
  cursor_at: string
  action: string
  category: string
  severity: string
  visibility: string
  entity_type: string
  entity_id: string
  user_id: string | null
  actor_role: string | null
  subject_employee_id: string | null
  client_id: string | null
  tmc_id: string | null
  request_id: string | null
  ip: string | null
  user_agent: string | null
  metadata: Record<string, unknown>
}

// Newest first. The cursor is the last row's (created_at, seq): every entry
// of one bulk click shares a time, so the sequence number keeps a page break
// from repeating or skipping one.
export interface AuditCursor { at: string; seq: string }

function conditions(f: AuditFilter, skipCategory = false): Sql {
  const parts: Sql[] = [
    sql`a.created_at >= (${f.from}::date)::timestamp at time zone 'Asia/Kolkata'`,
    sql`a.created_at < (${f.to}::date + 1)::timestamp at time zone 'Asia/Kolkata'`,
  ]
  if (!skipCategory && f.categories?.length) parts.push(sql`a.category = any(${f.categories})`)
  if (f.action) parts.push(sql`a.action = ${f.action}`)
  if (f.severity) parts.push(sql`a.severity = ${f.severity}`)
  if (f.personId) {
    parts.push(f.personRole === 'actor' ? sql`a.user_id = ${f.personId}`
      : f.personRole === 'subject' ? sql`a.subject_employee_id = ${f.personId}`
      : sql`(a.user_id = ${f.personId} or a.subject_employee_id = ${f.personId})`)
  }
  if (f.asOf) parts.push(sql`a.seq <= ${f.asOf}::bigint`)
  if (f.clientId) parts.push(sql`a.client_id = ${f.clientId}`)
  if (f.tmcId) parts.push(sql`(a.tmc_id = ${f.tmcId} or a.client_id in (select id from clients where tmc_id = ${f.tmcId}))`)
  if (f.requestId) parts.push(sql`a.request_id = ${f.requestId}`)
  if (f.search) {
    const { entityIds, personIds } = f.search
    if (!entityIds.length && !personIds.length) parts.push(sql`false`)
    else parts.push(sql`(a.entity_id = any(${entityIds}::uuid[]) or a.user_id = any(${personIds}::uuid[])
                        or a.subject_employee_id = any(${personIds}::uuid[]))`)
  }
  return join(parts, sql` and `)
}

// ipOfStaffOf: show the address and browser only for actions by this TMC's own
// staff (a TMC must not see a company user's or the operator's network
// details). Null: show them all (the platform).
// Read either after a cursor (the export, in batches) or at an offset (the
// screen's numbered pages, over a frozen snapshot: f.asOf).
export async function browse(
  db: Queryable, f: AuditFilter, at: { cursor?: AuditCursor | null; offset?: number }, limit: number, ipOfStaffOf: string | null,
): Promise<AuditRow[]> {
  const cursor = at.cursor ?? null
  const ipShown = ipOfStaffOf
    ? sql`exists (select 1 from employees se where se.id = a.user_id and se.tmc_id = ${ipOfStaffOf})`
    : sql`true`
  return many<AuditRow>(db, sql`
    select a.id, a.seq::text as seq, a.created_at,
           to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at, a.action, a.category, a.severity, a.visibility,
           a.entity_type, a.entity_id, a.user_id, a.actor_role, a.subject_employee_id, a.client_id, a.tmc_id,
           a.request_id,
           case when ${ipShown} then host(a.ip) end as ip,
           case when ${ipShown} then a.user_agent end as user_agent,
           a.metadata
    from audit_log a
    where ${conditions(f)}
      ${cursor ? sql`and (a.created_at, a.seq) < (${cursor.at}::timestamptz, ${cursor.seq}::bigint)` : empty}
    order by a.created_at desc, a.seq desc
    limit ${limit}
    ${at.offset ? sql`offset ${at.offset}` : empty}`)
}

// How many entries match (the page count), and how many arrived after the
// snapshot was taken (the "new entries" note).
export async function countEntries(db: Queryable, f: AuditFilter): Promise<number> {
  return (await many<{ n: number }>(db, sql`select count(*)::int as n from audit_log a where ${conditions(f)}`))[0]?.n ?? 0
}
export async function countNewer(db: Queryable, f: AuditFilter, asOf: string): Promise<number> {
  return (await many<{ n: number }>(db, sql`
    select count(*)::int as n from audit_log a where ${conditions({ ...f, asOf: null })} and a.seq > ${asOf}::bigint`))[0]?.n ?? 0
}

// The newest sequence number the reader can see: the snapshot to page over.
export async function latestSeq(db: Queryable): Promise<string | null> {
  return (await many<{ s: string | null }>(db, sql`select max(seq)::text as s from audit_log`))[0]?.s ?? null
}

// The person filter's picker: people the reader can see (the database decides:
// a TMC's staff and its clients' employees; everyone for the platform), and
// platform admins for the platform. ids: the selected person's own row.
export async function searchPeople(
  db: Queryable, search: string, ids: string[], withPlatformAdmins: boolean,
): Promise<{ id: string; name: string; email: string | null }[]> {
  const term = `%${search.trim().toLowerCase()}%`
  const byIds = ids.length > 0
  return many(db, sql`
    select * from (
      select e.id, e.full_name as name, e.email from employees e
      where ${byIds ? sql`e.id = any(${ids}::uuid[])` : sql`(lower(e.full_name) like ${term} or lower(e.email) like ${term})`}
      ${withPlatformAdmins ? sql`
      union all
      select p.user_id, coalesce(p.note, 'Platform admin'), p.email from platform_admins p
      where ${byIds ? sql`p.user_id = any(${ids}::uuid[])` : sql`lower(p.email) like ${term}`}` : empty}
    ) people
    order by name, id
    limit 20`)
}

// How many entries each category has under the other filters (the chips).
export async function categoryCounts(db: Queryable, f: AuditFilter): Promise<Record<string, number>> {
  const rows = await many<{ category: string; n: number }>(db, sql`
    select a.category, count(*)::int as n from audit_log a where ${conditions(f, true)} group by a.category`)
  return Object.fromEntries(rows.map(r => [r.category, r.n]))
}

// The search box takes identifiers, not free text: a PNR or provider
// reference, a claim number, an email, or an id (record or request). Free
// text inside the stored details would scan the whole log.
export async function resolveSearch(db: Queryable, q: string): Promise<{ entityIds: string[]; personIds: string[] }> {
  const term = q.trim()
  if (!term) return { entityIds: [], personIds: [] }
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(term)
  const rows = await many<{ kind: 'entity' | 'person'; id: string }>(db, sql`
    select 'entity' as kind, id from bookings
      where upper(pnr) = upper(${term}) or upper(airline_pnr) = upper(${term}) or upper(provider_order_id) = upper(${term})
    union all
    select 'entity', id from expense_claims where upper(claim_no) = upper(${term})
    union all
    select 'person', id from employees where lower(email) = lower(${term})
    union all
    select 'person', user_id from platform_admins where lower(email) = lower(${term})
    ${isUuid ? sql`union all select 'entity', ${term}::uuid union all select 'person', ${term}::uuid` : empty}
    limit 200`)
  return {
    entityIds: rows.filter(r => r.kind === 'entity').map(r => r.id),
    personIds: rows.filter(r => r.kind === 'person').map(r => r.id),
  }
}

// Names for the sentences, read when the page is drawn (no name is stored in
// the permanent log). People the reader cannot see, or who were deleted,
// come back missing and are shown as "a former user".
export interface AuditNames {
  people: Record<string, string>
  clients: Record<string, string>
  tmcs: Record<string, string>
}

export async function namesFor(
  db: Queryable, ids: { people: string[]; clients: string[]; tmcs: string[] }, withPlatformAdmins: boolean,
): Promise<AuditNames> {
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))]
  const [people, admins, clients, tmcs] = await Promise.all([
    ids.people.length ? many<{ id: string; name: string }>(db, sql`
      select id, full_name as name from employees where id = any(${uniq(ids.people)}::uuid[])`) : [],
    withPlatformAdmins && ids.people.length ? many<{ id: string; name: string }>(db, sql`
      select user_id as id, email as name from platform_admins where user_id = any(${uniq(ids.people)}::uuid[])`) : [],
    ids.clients.length ? many<{ id: string; name: string }>(db, sql`
      select id, name from clients where id = any(${uniq(ids.clients)}::uuid[])`) : [],
    ids.tmcs.length ? many<{ id: string; name: string }>(db, sql`
      select id, name from tmcs where id = any(${uniq(ids.tmcs)}::uuid[])`) : [],
  ])
  const map = (rows: { id: string; name: string }[]) => Object.fromEntries(rows.map(r => [r.id, r.name]))
  return { people: { ...map(admins), ...map(people) }, clients: map(clients), tmcs: map(tmcs) }
}

// The platform's TMC filter: every TMC, by name.
export async function tmcOptions(db: Queryable): Promise<{ id: string; name: string }[]> {
  return many(db, sql`select id, name from tmcs order by name, id`)
}

// ── Seals (20261211000000_audit_checkpoints) ─────────────────────────────────
// Each complete India day of the log sealed with a hash chained to the day
// before; audit_verify() recomputes them. Both run in the database, so the
// hash is made one way only. Owns: audit_checkpoints (append-only).

// Seals every complete day not yet sealed; returns how many.
export async function sealDue(db: Queryable): Promise<number> {
  return (await many<{ d: string }>(db, sql`select audit_seal() as d`)).length
}

export interface SealCheck { day: string; ok: boolean; row_count: number; reason: string | null }

export async function verifySeals(db: Queryable): Promise<SealCheck[]> {
  return many<SealCheck>(db, sql`select day::text as day, ok, row_count, reason from audit_verify()`)
}
