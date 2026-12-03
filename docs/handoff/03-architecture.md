# 03 · Architecture

## The stack

| Piece | What | Why it was chosen (more in [08](08-history-and-decisions.md)) |
|---|---|---|
| **Next.js 16** (App Router, Turbopack) | Pages *and* the API in one project | One language, one deploy, one repo. The API routes are the backend |
| **React 19** | The screens | Comes with Next |
| **TypeScript** | Everything | The type checker catches a renamed database column at every query that reads it (types are generated from the schema) |
| **PostgreSQL 15+** via **`pg`** (node-postgres) | The only data store | Real transactions, row-level security, constraint triggers. No ORM: SQL is written by hand in one folder |
| **@node-rs/argon2** | Password hashing | argon2id, OWASP parameters |
| **Web Crypto** (ECDH, HKDF, AES-GCM) | Sealing passwords in the browser | Built into every browser and Node; no library |
| **tesseract.js 7 + pdfjs-dist 6** | Reading receipts in the browser | Free, offline, nothing leaves the employee's computer |
| **sharp** | Image hashing on the server | Fast native image library |
| **nodemailer** | Email | SMTP, or `log` to print instead |
| **papaparse, qrcode** | CSV import/export, ticket QR codes | |
| **Vitest 5** | Tests | Fast, TypeScript-native |
| **Tailwind 4 / plain style objects** | Styling | Most screens use inline style objects; a few use CSS modules |

There is no Supabase any more (it was removed in September 2026), no ORM, no
Redux, no separate backend server.

## The four layers

```mermaid
flowchart LR
    B["Browser<br/>(pages, 'use client')"] -->|fetch /api/...| R["API route<br/>app/api/**/route.ts"]
    R --> L["Domain logic<br/>app/lib/** (pure where possible)"]
    L --> P["Repositories<br/>app/lib/repositories/*.ts<br/>(the only SQL)"]
    P --> D[("PostgreSQL<br/>row-level security")]
    R --> A["Amadeus flight API<br/>app/lib/amadeus/client.ts"]
```

1. **Route** (`app/api/**/route.ts`): parses the request, finds out who is
   calling (`requireUser()`), checks they may do this, calls domain code,
   writes the HTTP answer. No business rules and no SQL.
2. **Domain** (`app/lib/**`): the rules. Policy verdicts, approval routing,
   sell prices, refunds, receipt parsing. The money and policy decisions are
   **pure functions** (data in, decision out, no database), so they are unit
   tested without one: `evaluateBooking`, `composeSellPrice`,
   `resolveCommercials`, `resolveDealCodes`, `resolveFop`, `refunds/compute`,
   `parseReceipt`, `riskSignals`.
3. **Repositories** (`app/lib/repositories/*.ts`): every SQL statement in
   the app, one file per area (bookings, clients, employees …). Each function
   takes a `Queryable` (`db`, or a transaction) as its first argument and
   **throws** on a database error.
4. **Database**: PostgreSQL, which also enforces tenant isolation itself.

**These boundaries are enforced, not just agreed.** ESLint
([eslint.config.mjs](../../eslint.config.mjs)) refuses an import of `pg` or
the `sql` tag outside the repositories, any `@supabase/*` import, and a
repository that imports auth code or opens its own transaction.
[tests/architecture.test.ts](../../tests/architecture.test.ts) fails the
suite if the old query-builder style (`.from(...)`) or its deleted files come
back. The reason given in the config: "a convention is what let 537 call
sites build queries inline in the first place."

## How a request travels

### A page request (someone opens `/tmc/clients`)

```mermaid
sequenceDiagram
    participant Br as Browser
    participant Px as proxy.ts
    participant Db as PostgreSQL
    participant Pg as Page (React)
    Br->>Px: GET /tmc/clients (cookie cbt_session)
    Px->>Db: principalForToken: session → account → employee → client/TMC
    Db-->>Px: who it is, role, flags (or nobody)
    alt not signed in
        Px-->>Br: 307 → /login?next=/tmc/clients
    else must change password / first login / wrong side / missing permission
        Px-->>Br: 307 → the right page
    else allowed
        Px->>Pg: render
        Pg-->>Br: HTML + JS
        Br->>Br: page runs, fetches /api/tmc/clients
    end
```

[proxy.ts](../../proxy.ts) (Next 16's new name for "middleware") runs before
every **page** request, never before `/api` or static files (see its
`matcher`). It only decides *where the browser should be*:

- signed out on a protected page → `/login?next=…`;
- an admin-set password not replaced yet → `/auth/set-password`;
- a corporate user's first-login profile not done → `/profile?first=1`;
- a corporate user on `/tmc` → `/dashboard`; TMC staff on a corporate page →
  `/tmc/dashboard`;
- a counsellor on a TMC page their permissions do not open → elsewhere
  ([tmcAccess.ts](../../app/lib/navigation/tmcAccess.ts)).

It is **navigation, not security**. Every page gets its data from API routes
that check for themselves. The list of protected pages is one explicit
allow-list, [protectedPaths.ts](../../app/lib/navigation/protectedPaths.ts),
shared with the idle sign-out so the two never disagree. **A new page is not
protected until it is added there.**

### An API request (the page fetches `/api/tmc/clients`)

Every handler is wrapped in `route()` from
[app/lib/http/handler.ts](../../app/lib/http/handler.ts):

```ts
// app/api/tmc/clients/route.ts, shortened
export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()                        // 401 if no session
  const caller = await employees.accessProfile(db, user.id)
  if (!caller || (caller.role !== 'tmc_admin' && caller.role !== 'tc')) {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }
  // a counsellor sees only their portfolio: getAccessibleClientIds(...)
  const page = await clients.listForTmc(db, { ... })      // SQL lives in the repository
  return Response.json(pagedResponse(page, ...))
})
```

What `route()` does around every handler:

1. **Refuses cross-site writes.** A POST/PUT/PATCH/DELETE whose
   `Sec-Fetch-Site` (or `Origin`) is another site gets 403 before the handler
   runs. The cookie is `SameSite=Lax` too; this is the second lock (CSRF).
2. **Starts the request seeing no tenant at all** (`runAsRequest`). Calling
   `requireUser()` looks up the session and narrows the request to that
   person's TMC/client (`enterContext`). Routes that serve people before
   anyone is known (sign-in, password links, the public ticket, the
   provisioning hook) are declared `route(handler, { scope: 'system' })`.
3. **Turns `Unauthenticated` into 401**, and any other throw into a logged,
   generic JSON 500. PostgreSQL's own error text never reaches the browser.

Then every query a repository runs goes through `db.query`
([app/lib/db/index.ts](../../app/lib/db/index.ts)), which first sets three
PostgreSQL session settings on the connection (`app.scope`, `app.tmc_id`,
`app.client_id`) from the request's context. **Row-level security policies
in the database read those settings**, so even a query that forgot its
`where tmc_id = …` cannot return another tenant's rows. Details:
[Tenants and database](05-features/02-tenants-and-database.md).

The request context is carried with Node's `AsyncLocalStorage`
([context.ts](../../app/lib/db/context.ts)), so it follows the request through
every `await` without being passed by hand.

## What runs where

| In the browser | On the server |
|---|---|
| Almost every page: they are client components (`'use client'`) that fetch `/api/...` | Every API route, `proxy.ts`, the few server layouts (e.g. `/platform`'s gate) |
| The booking flow's state before a booking exists: search results and the priced fare, in `sessionStorage` ([flowStorage.ts](../../app/lib/book/flowStorage.ts)). Dies with the tab, on purpose: fares go stale | Sessions, passwords, every SQL query, the Amadeus credentials and session |
| Sealing a password before it is sent ([sealClient.ts](../../app/lib/auth/sealClient.ts)) | Opening the seal, hashing, verifying |
| Reading a receipt: pdf.js and Tesseract OCR ([readReceipt.ts](../../app/lib/expenses/readReceipt.ts)) | Re-checking everything the browser read; hashing and inspecting the uploaded file |
| Idle sign-out clock ([IdleSignOut.tsx](../../app/components/IdleSignOut.tsx)) | The same 10-minute limit on the session row |

The browser never receives: the provider's credentials or session id, raw
provider responses, passport numbers of other people, the TMC's markup or
margin (unless TMC staff), or authenticity signals on expenses (finance only).

## The background job

One thing runs without a request: **approval escalation**. When a server
starts, Next calls `register()` in [instrumentation.ts](../../instrumentation.ts),
which starts a timer ([escalationTimer.ts](../../app/lib/approval-engine/escalationTimer.ts)):
first sweep 30 s after start, then every 5 minutes
(`ESCALATION_SWEEP_MINUTES`). Several servers on one database are safe: each
approval is claimed by one conditional update. `npm run escalate` and
`POST /api/internal/escalate` still exist for a manual run.

## Cross-cutting rules you will meet everywhere

- **Repositories throw; absence is in the return type** (`T | null`, `T[]`).
  A failed query can never look like "no rows". This rule exists because
  "214 call sites destructured `data` and discarded `error`" in the old
  Supabase code, which caused real outages ([errors.ts](../../app/lib/db/errors.ts)).
- **Transactions** with `transaction(async tx => { ... })`
  ([transaction.ts](../../app/lib/db/transaction.ts)): any throw inside rolls
  everything back.
- **Money is numbers, dates are strings.** `numeric` columns arrive as
  JavaScript numbers, `timestamptz` as ISO strings, `date` as `"YYYY-MM-DD"`
  ([typeParsers.ts](../../app/lib/db/typeParsers.ts)). Receipt maths uses
  integer **paise** to avoid floating-point error.
- **Plain words for people, details for the log.** A provider failure shows
  the traveller a sentence and a short reference; the log gets the full
  request id and the provider's text ([providerErrors.ts](../../app/lib/book/providerErrors.ts)).
- **Logs never hold passwords, session ids or passport details**
  (`sanitizeAmadeusDiagnostic` in the Amadeus client redacts them).
- **Rate limits** on the expensive or public endpoints: search 30/min,
  coverage 120/min, CSV 10/min, public ticket 60/min per IP, sign-in
  challenge 30/min per IP ([rateLimit.ts](../../app/lib/http/rateLimit.ts));
  the stricter sign-in limits are in [throttle.ts](../../app/lib/auth/throttle.ts).
- **Security headers on every response** ([next.config.ts](../../next.config.ts)):
  no framing, `nosniff`, a strict referrer policy, no camera/mic/location,
  HSTS in production, and a partial CSP (`object-src 'none'` etc.).
- **Work after the response** with Next's `after()`: e.g. the search route
  records new airline names after the results have been sent.
- **Fail open or fail closed, chosen per case and written down.** Navigation
  and commercial switches fail open (a database blip must not stop a company
  travelling; the API still refuses); a counsellor's permissions, form of
  payment booking classes and anything about tenancy fail closed.

## Folder overview

```
app/
  (corporate)/   pages for a client's people (route group: not in the URL)
  tmc/           pages for TMC staff
  platform/      the platform admin console
  book/          the booking flow (shared by travellers and the desk)
  login/ auth/   sign-in, invite and reset links
  t/[token]/     the public ticket page (no sign-in)
  api/           140 API routes
  components/    shared React components
  hooks/         shared React hooks
  lib/           ALL the logic: domain + repositories + db
db/migrations/   49 SQL migrations, applied in filename order
schema/          baseline.sql: the whole schema, for a new database
scripts/         15 Node scripts: database, demo data, release, OCR assets
tests/           route, security, schema, scale tests + the test harness
deploy/          IIS and Windows-service files for a server
docs/            design notes; this handbook is docs/handoff/
proxy.ts         the page gate
instrumentation.ts  starts the escalation timer
```

Every folder and the important files in it: [04 · The codebase](04-codebase-map.md).
