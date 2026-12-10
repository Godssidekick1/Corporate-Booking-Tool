import { sql, exec, json, many, maybeOne, type Queryable } from '@/app/lib/db/sql'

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
