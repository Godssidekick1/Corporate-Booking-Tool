import { AsyncLocalStorage } from 'node:async_hooks'

// ── Whose data this request may touch ────────────────────────────────────────
// Row-level security (db/migrations/20261012000000_tenant_policies.sql) asks
// the DATABASE to enforce tenant isolation, not only the code: every tenant
// table answers only rows of the tenant named in three session settings,
//   app.scope      'tenant' | 'system' | '' (nothing)
//   app.tmc_id     the TMC
//   app.client_id  the client, for a corporate user; empty for TMC staff
// and every query is run with them set (app/lib/db/index.ts).
//
// Where they come from: route() starts each request with NO scope, and
// signing in decides it (currentUser() in app/lib/auth/session):
//   TMC staff        tenant, their TMC, any of its clients
//   corporate user   tenant, their client (and its TMC's shared masters)
//   platform admin   system
// The few paths that run before anyone is known -- the session lookup, sign-in,
// password links, the public ticket link, the internal provisioning hook --
// say so explicitly with asSystem().
//
// A query with no scope sees no tenant rows at all. Forgetting to establish
// one fails closed: an empty answer, never another tenant's data.
// ─────────────────────────────────────────────────────────────────────────────

export type Scope = 'none' | 'tenant' | 'system'

export interface DbContext {
  scope: Scope
  tmcId: string | null
  clientId: string | null
}

// ── Who is acting, in which request ──────────────────────────────────────────
// For the audit trail (app/lib/audit/record.ts) and for database triggers that
// record changes (app.user_id, app.actor_role, app.request_id). Set when a
// request starts (route(): request id, address, browser) and when someone signs
// in (currentUser(): the account and its role). Kept beside the tenant, so it
// ends with the request like the tenant does.
export interface RequestFacts {
  actorId: string | null
  actorRole: string | null
  requestId: string | null
  ip: string | null
  userAgent: string | null
}

const NO_FACTS: RequestFacts = { actorId: null, actorRole: null, requestId: null, ip: null, userAgent: null }

type Store = DbContext & { facts?: RequestFacts }

const NOBODY: DbContext = { scope: 'none', tmcId: null, clientId: null }
const SYSTEM: DbContext = { scope: 'system', tmcId: null, clientId: null }

const storage = new AsyncLocalStorage<Store>()

// Outside any request (scripts, and the test suite's own setup queries) there
// is no store; this is what applies then. Production leaves it at "nothing".
let outside: DbContext = NOBODY

export function setOutsideContext(scope: 'none' | 'system'): void {
  outside = scope === 'system' ? SYSTEM : NOBODY
}

export function currentContext(): DbContext {
  return storage.getStore() ?? outside
}

// Who is acting in this request, as far as is known (nothing outside one).
export function requestFacts(): RequestFacts {
  return storage.getStore()?.facts ?? NO_FACTS
}

// Adds to what is known about this request: route() at the start, the signed-in
// person once known. Outside a request there is nothing to add to.
export function setRequestFacts(next: Partial<RequestFacts>): void {
  const store = storage.getStore()
  if (!store) return
  store.facts = { ...(store.facts ?? NO_FACTS), ...next }
}

// A fresh request: nothing until someone signs in.
export function runAsRequest<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run({ ...NOBODY, facts: { ...NO_FACTS } }, fn)
}

// Work that must see across tenants, run before (or regardless of) who is
// signed in. Keep these few and obvious.
// The request's facts (who, which request) carry on inside: a system-scope
// step taken on someone's behalf is still theirs in the audit trail.
export function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  const facts = storage.getStore()?.facts
  return storage.run({ ...SYSTEM, ...(facts ? { facts: { ...facts } } : {}) }, fn)
}

// Narrows the current request to a signed-in person's tenant. Changes the
// request's own context object, so it holds for the rest of the request.
// Outside a request there is nothing to narrow.
export function enterContext(next: DbContext): void {
  const store = storage.getStore()
  if (!store) return
  store.scope = next.scope
  store.tmcId = next.tmcId
  store.clientId = next.clientId
}

// The three settings, in order: app.scope, app.tmc_id, app.client_id.
export function contextValues(c: DbContext): string[] {
  return [c.scope === 'none' ? '' : c.scope, c.tmcId ?? '', c.clientId ?? '']
}

// The actor's three settings, in order: app.user_id, app.actor_role,
// app.request_id. Empty strings when not known (a script, a scheduled job).
export function actorValues(c: DbContext): string[] {
  const f = (c as Store).facts ?? NO_FACTS
  return [f.actorId ?? '', f.actorRole ?? '', f.requestId ?? '']
}

// One string per distinct context, so a pooled connection that already
// carries it is not told again. The actor and request are part of it: a
// connection set for one person's request must never carry their identity
// into the next request it serves.
export function contextKey(c: DbContext): string {
  return [c.scope, c.tmcId ?? '', c.clientId ?? '', ...actorValues(c)].join('|')
}
