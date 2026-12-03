# 05·2 · Tenants, permissions and the database layer

**Files:** [app/lib/db/](../../../app/lib/db/), [app/lib/repositories/](../../../app/lib/repositories/),
[app/lib/permissions/](../../../app/lib/permissions/), [app/lib/http/handler.ts](../../../app/lib/http/handler.ts),
[scripts/migrate.mjs](../../../scripts/migrate.mjs), [db/migrations/](../../../db/migrations/),
[docs/database-roles.md](../../database-roles.md).
**Tests:** [tests/security/rowLevelSecurity.test.ts](../../../tests/security/rowLevelSecurity.test.ts),
[tests/security/tenantLeaks.test.ts](../../../tests/security/tenantLeaks.test.ts),
[tests/schema.test.ts](../../../tests/schema.test.ts),
[app/lib/db/*.test.ts](../../../app/lib/db/).

## Isolation, in two layers

The worst bug this product could have is one company seeing another's
bookings or passports. So tenant isolation is enforced **twice**:

1. **In the code.** Every query a route makes filters by the caller's TMC or
   client; a counsellor's queries also filter by their portfolio
   (`getAccessibleClientIds`). Checked by the **leak sweep**
   ([tenantLeaks.test.ts](../../../tests/security/tenantLeaks.test.ts)), which
   finds every API route on disk and calls it as another TMC's admin and as
   another client's admin, asserting no foreign id ever comes back and no
   foreign row is changed.
2. **In the database**, by **row-level security (RLS)**, so a query that
   *forgets* its filter still cannot see another tenant. Checked by
   [rowLevelSecurity.test.ts](../../../tests/security/rowLevelSecurity.test.ts),
   which runs deliberately unfiltered queries under each context.

### How the database knows who is asking

Each request carries a context (`app/lib/db/context.ts`), and before any
query on a connection `db.query` runs:

```sql
select set_config('app.scope', $1, false),      -- 'tenant' | 'system' | ''
       set_config('app.tmc_id', $2, false),
       set_config('app.client_id', $3, false)
```

| Caller | `app.scope` | `app.tmc_id` | `app.client_id` | Sees |
|---|---|---|---|---|
| Nobody yet (start of every request) | `''` | | | **No tenant rows at all** (fails closed) |
| TMC staff | `tenant` | their TMC | empty | Their TMC's rows and all its clients' rows |
| Corporate user | `tenant` | their client's TMC | their client | Their client's rows, plus the TMC's shared rows that name no client (policy groups, templates) |
| Platform admin, sign-in, public ticket, provisioning | `system` | | | Everything |

Every tenant table has one policy, `app_access`, for the role `cbt_app`,
generated in [20261012000100_tenant_columns.sql](../../../db/migrations/20261012000100_tenant_columns.sql).
For a client's table it reads:

```sql
using ( app_scope() = 'system'
     or (app_client() is not null and client_id = app_client())
     or (app_client() is null     and tmc_id    = app_tmc()) )
```

The connection remembers which context it last carried, so the three
settings are only sent again when the tenant changes. Behind a
**transaction pooler** (serverless hosting, `DB_POOL_MODE=transaction`) a
setting could land on a different server connection, so each query instead
runs in its own transaction with the settings `LOCAL` to it.

### Two database roles

| Role | Used by | Can |
|---|---|---|
| **owner** (`postgres` locally) | `npm run migrate`, scripts, tests' setup | Everything; **bypasses RLS** |
| **`cbt_app`** (no login) and its login **`cbt_app_login`** | the running app | Read and write rows. No DDL, owns nothing, **cannot bypass RLS**. 15 s statement timeout, 30 s idle-in-transaction timeout |

Created by `20261009000300_app_role.sql`; the app is switched to it by
`npm run db:app-login`. **Until an environment is switched, the app connects
as the owner and RLS is not in force there** (it is still proven by the
tests, which always connect as a `cbt_app` login). See
[docs/database-roles.md](../../database-roles.md).

### Tables outside tenancy

- **Reference data** (airlines, airports, countries, regions, cities): open
  to every request.
- **Sign-in tables** (accounts, sessions, auth_tokens, auth_attempts,
  platform_admins, rate_limits, signin_challenges): **system scope only**.
  Their repositories wrap every statement in the system scope
  ([systemScope.ts](../../../app/lib/db/systemScope.ts)), even inside a
  tenant's transaction.
- **`audit_log`**: any request may *insert* (a sign-in belongs to no
  tenant); *reading* is tenant-scoped.

[tests/schema.test.ts](../../../tests/schema.test.ts) lists these; any other
table whose policy admits everything fails it. **A new tenant table needs
its `app_access` policy in the same migration** (copy the pattern from
`20261012000100_tenant_columns.sql`, and give a client-scoped table the
`fill_tmc` trigger that fills `tmc_id` from its client).

## Permissions on the TMC side

- `tmc_admin`: every permission at their TMC.
- `tc` (counsellor): only the keys granted in `employee_permissions`
  ([permissionKeys.ts](../../../app/lib/permissions/permissionKeys.ts) is the
  only allow-list: there is no database enum), and only for clients in
  `employee_client_access`.
- [requireTmcPermission(user, key, clientId?)](../../../app/lib/permissions/requireTmcPermission.ts)
  checks both, fresh from the database every time. It **throws** on a
  database failure (it used to answer "not found", which hid outages).
- [tmcAccess.ts](../../../app/lib/navigation/tmcAccess.ts) decides which TMC
  pages a counsellor may open at all, and `proxy.ts` enforces it on
  navigation.

On the corporate side the role (`admin`, `finance`, `employee`) and the
reporting line (`manager_id`) decide; each route checks what it needs.

## The data layer

### Writing a query
SQL is written **only** in `app/lib/repositories/*.ts`, with the `sql`
tagged template ([sql.ts](../../../app/lib/db/sql.ts)):

```ts
// app/lib/repositories/clients.ts (shape)
export async function byId(db: Queryable, id: string): Promise<ClientRow | null> {
  return maybeOne<ClientRow>(db, sql`
    select id, name, status from clients where id = ${id}
  `)
}
```

- Every `${value}` becomes a `$1, $2 …` placeholder and travels separately
  from the SQL text. **SQL injection is impossible by construction**, and on
  purpose there is no "raw" escape hatch (measured need: zero dynamic table
  or column names).
- `many` (rows), `maybeOne` (row or null), `one` (exactly one, else throws),
  `exec` (row count). `join` and `empty` compose optional filters. `json(v)`
  for a jsonb column (node-postgres would otherwise send a JavaScript array
  as a PostgreSQL array: a real booking insert failed with `22P02` that way,
  after the passenger had already reached the airline).
- The first argument is always the `Queryable` (`db` or a transaction), so
  which connection a query runs on is visible at every call site.
- Return types come from [types.generated.ts](../../../app/lib/db/types.generated.ts)
  (`Pick<Row<'bookings'>, 'id' | 'total_cost'>`), so renaming a column breaks
  `tsc` at every query that reads it. Regenerate with
  `node scripts/generate-db-types.mjs` after a schema change.

### Errors
**Repositories throw.** "Not found" is expressed in the return type, never
as an error. A route catches only what is the user's fault:

```ts
try { await clients.insert(tx, {...}) }
catch (err) { if (isConstraint(err, 'unique')) return Response.json({ error: 'That name is taken' }, { status: 409 }); throw err }
```

Everything else propagates to `route()`, which logs it and answers a generic
500 ([errors.ts](../../../app/lib/db/errors.ts)).

### Transactions
```ts
await transaction(async (tx) => {
  const client = await clients.insert(tx, { name })
  await employees.insertAdmin(tx, { clientId: client.id, ... })
})   // any throw inside → ROLLBACK
```
Repositories never open a transaction themselves (ESLint forbids it): the
caller decides what must happen together.

### Values
[typeParsers.ts](../../../app/lib/db/typeParsers.ts) makes values arrive the
way the code expects:

| PostgreSQL | JavaScript | Why it matters |
|---|---|---|
| `numeric` | number | Left as a string, `"100.00" + 5` is `"100.005"`, and `"9" > "10"` is true: a spend limit compared as text passes the wrong bookings |
| `bigint` | number | `count(*)` comes back as int8 |
| `timestamptz` | ISO string | The money resolvers break ties with `created_at.localeCompare(...)`; a `Date` has no `localeCompare` |
| `date` | `"YYYY-MM-DD"` | A `Date` at local midnight is a different day in IST and UTC: travel dates would move |

The parsers are registered through the `pg` package itself, not `pg-types`:
the bundler once gave the file its own copy of `pg-types`, the parsers
registered on an object nobody read, the tests passed, and a live route
returned `sell_total` as the string `"10717.00"`.

### Connections
One lazy pool per process ([pool.ts](../../../app/lib/db/pool.ts)): a build
needs no database. TLS to anything but localhost; the server certificate is
verified when `DATABASE_CA_CERT` is set, and the log warns when it is not.

## Migrations

[scripts/migrate.mjs](../../../scripts/migrate.mjs):

- applies `db/migrations/*.sql` in filename order, **one transaction per
  file** (a file must not contain its own `BEGIN`/`COMMIT`);
- records each in `schema_migrations` with its **SHA-256**; a changed
  applied file stops the run;
- takes an advisory lock so two deploys cannot apply the same file at once;
- uses `MIGRATE_DATABASE_URL` (the owner) before `DATABASE_URL`.

Name a new file `YYYYMMDDHHMMSS_what_it_does.sql`, start it with a comment
block saying the problem and the change (every existing one does), make it
safe to run twice where possible, add the RLS policy for any new tenant
table, apply it locally, then `npm run db:baseline` and
`node scripts/generate-db-types.mjs`.

Why the runner exists: migrations used to be pasted into pgAdmin by hand,
and nothing recorded what had run where. That is how two identical unique
indexes ended up on `policy_groups` with no file creating the second.

## Things that went wrong, and what they taught

- **RLS was decorative under Supabase.** Every table had RLS on with no
  policies, and the app used the service key, which bypasses it. A missing
  `.eq('tmc_id', …)` would have leaked across tenants with nothing
  underneath. Today's design (a restricted role, policies on every table,
  tests as that role) is the answer.
- **The `employees` recursion incident** (3 Sep 2026, Supabase era): a
  policy on `employees` asked "who am I?" by querying `employees`, so
  PostgreSQL refused with `42P17 infinite recursion`. It was silent: the page
  gate discarded the error, `firstLoginCompleted` came back `undefined`, and
  new users were never sent to complete their profile. A security bug that
  looked like a missing feature. Fixed with `SECURITY DEFINER` helper
  functions (with `search_path` pinned, which matters: without it a
  definer function can be tricked into reading an attacker's table).
- **The first RLS policies were correct and slow** (12 Oct): measured as the
  app's login at 10,000 clients, a buckets list went from 20 ms to 2.8 s.
  Causes: `client_id in (select id from clients)` built the whole client list
  per query; the setting functions ran once per row; a `CASE` stopped the
  planner estimating rows. Fix: every client table carries its own `tmc_id`
  (filled by trigger), plain equality, and `(select app_tmc())` so each
  setting is read once per query.
- **"214 call sites destructured `data` and discarded `error`"** under
  Supabase's client, so a failed query looked like "no rows": the cause of
  the `bands:band_code` outage and a `/api/me` 404. Hence "repositories
  throw".
