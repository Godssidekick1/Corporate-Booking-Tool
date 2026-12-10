import { isIP } from 'node:net'
import { db, currentContext, requestFacts, type Queryable } from '@/app/lib/db'
import * as audit from '@/app/lib/repositories/audit'
import { AUDIT_ACTIONS, scrubMetadata, type AuditAction } from './actions'

// ── Writing the audit trail ──────────────────────────────────────────────────
// The only way into audit_log (an architecture test keeps it so). Two ways in:
//
//   record(tx, …)          inside the action's own transaction: the change and
//                          its entry commit together or not at all. For
//                          everything that changes something.
//   recordStandalone(…)    its own short write, committed whatever happens
//                          next: for refusals and failures (a failed sign-in, a
//                          denied request, a prevented duplicate) that must
//                          survive the rollback of the thing they describe, and
//                          later for reads and exports. Never throws: a log
//                          that cannot be written is reported, and the
//                          person's request is not failed for it.
//
// Both take who acted, in which role, from which request, address and browser
// from the request (app/lib/db/context.ts), and the tenant from the request
// when not given. The category, severity and visibility come from the list
// of actions (./actions.ts); secrets are stripped from metadata.
// ─────────────────────────────────────────────────────────────────────────────

export interface RecordInput {
  entityType: string
  entityId: string
  // Whom it was about, when that is not the actor: the traveller of a booking
  // someone else made or approved, the employee whose role was changed.
  subjectEmployeeId?: string | null
  clientId?: string | null
  tmcId?: string | null
  metadata?: Record<string, unknown>
  // Who acted, when it is not the signed-in person: the sign-in flows (the
  // account signing in), a scheduled job (null). Omitted: the request's actor.
  actorId?: string | null
  actorRole?: string | null
  // The address and browser, when the caller has them and the request may not
  // (the sign-in flows, also called outside a request by tests and scripts).
  ip?: string | null
  userAgent?: string | null
}

const validIp = (ip: string | null | undefined) => (ip && isIP(ip) ? ip : null)

function entry(action: AuditAction, input: RecordInput): audit.AuditEntry {
  const def = AUDIT_ACTIONS[action]
  const ctx = currentContext()
  const facts = requestFacts()
  const explicitActor = input.actorId !== undefined
  const tenant = ctx.scope === 'tenant'
  return {
    action,
    entityType: input.entityType,
    entityId: input.entityId,
    userId: explicitActor ? input.actorId ?? null : facts.actorId,
    actorRole: input.actorRole !== undefined ? input.actorRole : explicitActor && input.actorId !== facts.actorId ? null : facts.actorRole,
    subjectEmployeeId: input.subjectEmployeeId ?? null,
    // The request's own tenant when the caller names none: a tenant's request
    // may only add its own tenant's entries (the database insert policy).
    clientId: input.clientId !== undefined ? input.clientId : tenant ? ctx.clientId : null,
    tmcId: input.tmcId !== undefined ? input.tmcId : tenant ? ctx.tmcId : null,
    metadata: scrubMetadata(input.metadata ?? {}) as Record<string, unknown>,
    requestId: facts.requestId,
    category: def.category,
    severity: def.severity,
    visibility: def.visibility,
    // Only a real address: a malformed header must never fail the action.
    ip: validIp(input.ip !== undefined ? input.ip : facts.ip),
    userAgent: (input.userAgent !== undefined ? input.userAgent : facts.userAgent)?.slice(0, 400) ?? null,
  }
}

export async function record(q: Queryable, action: AuditAction, input: RecordInput): Promise<void> {
  await audit.append(q, entry(action, input))
}

export async function recordStandalone(action: AuditAction, input: RecordInput): Promise<void> {
  try {
    await audit.append(db, entry(action, input))
  } catch (err) {
    console.error(`[audit] could not record ${action}`, err)
  }
}

// Recorded at most once per record every `minutes`: an account locked out
// by the sign-in throttle, however many attempts keep arriving.
export async function recordOnceIn(minutes: number, action: AuditAction, input: RecordInput): Promise<void> {
  try {
    if (await audit.recentFor(db, action, input.entityId, minutes)) return
  } catch {
    return
  }
  await recordStandalone(action, input)
}

// A refused request (403), at most once per person, route and ten minutes:
// enough to see someone probing, never enough to flood the log.
export async function recordDenied(route: string, reason: string): Promise<void> {
  const { actorId } = requestFacts()
  if (!actorId) return
  try {
    if (await audit.recentDenial(db, actorId, route)) return
  } catch {
    return
  }
  await recordStandalone('access.denied', { entityType: 'route', entityId: actorId, metadata: { route, reason } })
}
