# 02 · Setup and running

Everything here was done for real on a fresh Windows 11 laptop on 2 and 3
December 2026, including the errors listed at the end.

## What you need installed

| Tool | Version | Why |
|---|---|---|
| **Node.js** | 20.9 or newer (`package.json` "engines"); 24 LTS on servers; 26 works | Runs Next.js, the scripts and the tests |
| **PostgreSQL** | 15 or newer (18 used locally) | The only data store. Its `bin` folder also gives `psql`/`pg_dump`, which some scripts call ([pg-tools.mjs](../../scripts/pg-tools.mjs) finds them under `C:\Program Files\PostgreSQL\<n>\bin` even when they are not on PATH) |
| **Git** | any recent | Source control; `npm run release` uses `git worktree` |
| VS Code | optional | Turn on File › Auto Save if you like |

### PowerShell and `npm`
Windows PowerShell blocks `npm.ps1` under its default execution policy
("running scripts is disabled on this system"). Either type **`npm.cmd`**
instead of `npm` (what this handbook does), or allow local scripts once for
your user:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

After installing Node, **open a new terminal**: an old window still has the
old PATH and says `npm` is not recognised.

## 1 · Install the packages

```powershell
npm.cmd ci
```

`ci` installs exactly what `package-lock.json` pins (unlike `npm install`,
which may update it). Takes a minute or two.

## 2 · Configure `.env.local`

`.env.local` sits in the project root, holds every secret, and is
**git-ignored** (`.gitignore` ignores `.env*`). Next.js loads it
automatically; the scripts read it themselves.

| Variable | Needed for | What to put |
|---|---|---|
| `MIGRATE_DATABASE_URL` | scripts, migrations, tests | The database **owner**, e.g. `postgresql://postgres:<password>@localhost:5432/cbt_local` |
| `DATABASE_URL` | the running app | Written for you by `npm run db:app-login` (step 4). Until then it may equal the owner URL |
| `NEXT_PUBLIC_APP_URL` | links in emails, the ticket QR | `http://localhost:3000` locally |
| `INTERNAL_API_SECRET` | `/api/internal/*` | Any long random string |
| `MAIL_TRANSPORT` | email | `log` locally: invite and reset links are printed in the server log instead of sent |
| `PROVIDER_CREDENTIALS_KEY` | the flight provider's password, stored encrypted in the database | 32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `AMADEUS_API_BASE_URL`, `AMADEUS_CLIENT_CODE`, `AMADEUS_USERNAME`, `AMADEUS_PASSWORD` | flight search | Old way; only used until a platform admin saves the credentials in `/platform` |

The full list, including the optional ones (`SMTP_URL`, `MAIL_FROM`,
`DATABASE_CA_CERT`, `DB_POOL_MODE`, `TRUSTED_PROXY_HOPS`,
`ESCALATION_SWEEP_MINUTES`), is in the [appendix](appendix.md#environment-variables).

A password containing `? # / @ : %` or spaces must be percent-encoded inside
a URL (`@` is `%40`).

For the test suite, a second file **`.env.test.local`** may hold
`TEST_OWNER_DATABASE_URL`: the owner of a *local* PostgreSQL where the tests
may create and drop databases ([06 · Testing](06-testing.md)).

## 3 · Create the database

```powershell
npm.cmd run db:create
```

[create-database.mjs](../../scripts/create-database.mjs), as the owner in
`MIGRATE_DATABASE_URL`:
1. creates the role `cbt_app` (no login) if missing;
2. creates the database named in the URL (refuses one that exists);
3. loads [schema/baseline.sql](../../schema/baseline.sql) in one transaction:
   every table, plus countries, regions, airports and airlines;
4. applies any migration newer than the baseline.

The result has **no clients, people or bookings**. Those come from a dump of
a real database (the mentor's server) or from the demo seed (step 6).

## 4 · Give the app its restricted login

```powershell
npm.cmd run db:app-login
```

[create-app-login.mjs](../../scripts/create-app-login.mjs) creates
`cbt_app_login` (a member of `cbt_app`, with a 15 s statement timeout),
rewrites `DATABASE_URL` in `.env.local` to it, and checks what it can and
cannot do. The app then cannot change the schema and cannot see past
row-level security. Run it again any time to rotate the password. Why this
matters: [Tenants and database](05-features/02-tenants-and-database.md).

## 5 · Load the city list

```powershell
node scripts/load-cities.mjs
```

About 225,000 places from GeoNames, for the place pickers. Kept out of the
baseline because it is 14 MB.

## 6 · Some data to click through

```powershell
npm.cmd run demo:seed                    # 2,000 clients (default)
npm.cmd run demo:seed -- --size small    # 300 clients, quicker
```

[demo-tmc.mjs](../../scripts/demo-tmc.mjs) builds **"Demo Scale TMC"**,
entirely made up (every email ends `.example.test`). It writes the sign-ins to
**`demo-logins.txt`** (git-ignored): one shared password, a TMC admin, 20
counsellors, and an admin, finance, manager and traveller at each of six
showcase clients ("Demo Large Corp", "Demo Approvals Co" …). Remove it all
with `npm.cmd run demo:remove`; get a new password with
`npm.cmd run demo:seed -- --logins`.

## 7 · Run it

```powershell
npm.cmd run dev        # development, hot reload, http://localhost:3000
```

`predev` first runs [copy-ocr-assets.mjs](../../scripts/copy-ocr-assets.mjs),
which copies the OCR engine (Tesseract, pdf.js worker, the English language
data) into `public/ocr/`, so the browser loads it from this server and never
from a CDN.

For a production build on your machine:

```powershell
npm.cmd run build      # type-checks and produces .next/standalone (Next 16 no longer lints here: run npm run lint)
npm.cmd run start      # serves the build on port 3000
```

A build takes a few minutes. Deploying to a server is a different command
(`npm run release`): [07 · Debugging and operations](07-debugging-and-operations.md#deploying).

## 8 · The flight provider

Searching needs Amadeus credentials (the UAT test system, never production,
while developing). Sign in as a platform admin, open `/platform` → "Flight
provider", enter base URL, client code, user name and password, press **Test
the connection**, then save. The password is stored encrypted with
`PROVIDER_CREDENTIALS_KEY` and never shown again. Until then the
`AMADEUS_*` lines in `.env.local` are used, with a warning in the log.

A platform admin with no password yet can be given a one-time link:
`node scripts/invite-link.mjs someone@example.com`.

## The commands you will use every day

| Command | Does |
|---|---|
| `npm.cmd run dev` | The app, with hot reload |
| `npx vitest run` | Every test (needs the test database, see 06) |
| `npx vitest run app/lib/expenses` | Tests in one folder |
| `npm.cmd run lint` | ESLint, including the architecture import rules |
| `npx tsc --noEmit` | Type-check without building |
| `npm.cmd run migrate` | Apply new migrations; `node scripts/migrate.mjs --status` lists them |

Every script is in the [appendix](appendix.md#npm-scripts).

## Errors met on this laptop, and their fixes

| What you see | Why | Fix |
|---|---|---|
| `npm : File ...npm.ps1 cannot be loaded because running scripts is disabled` | PowerShell execution policy | Use `npm.cmd`, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `npm : The term 'npm' is not recognized` | Terminal opened before Node was installed | Open a new terminal |
| winget install exits with code 1602 | The Windows admin (UAC) prompt was cancelled | Run the install again and accept the prompt |
| Build fails: `TS2307 Cannot find module ... cbt/instrumentation.ts` | A stray old copy of the project sat in `cbt/`; TypeScript checked it | Excluded in commit `25dbbe6`; the folder was deleted on 3 Dec 2026. Keep copies of the project outside this folder |
| `ECONNREFUSED 127.0.0.1:5432` | No PostgreSQL running locally (or the URL points at a server whose port is closed) | Install/start PostgreSQL, fix the URL. The mentor's server `10.10.61.66` answers ping but its port 5432 was closed to this network |
| `password authentication failed for user "postgres"` | A new machine has a new PostgreSQL password | Put the new one in `MIGRATE_DATABASE_URL` |
| Browser console: "A tree hydrated but some attributes ... didn't match" (`data-gr-*`) | The Grammarly extension edits `<body>` before React loads | `suppressHydrationWarning` on `<body>` in [layout.tsx](../../app/layout.tsx) |
| A `307` in the dev log on every page | Not an error: `proxy.ts` redirecting a signed-out visitor to `/login` | Sign in |
| `[tests] cbt_template does not exist` | The test template database has not been built on this machine | See [06 · Testing](06-testing.md#the-test-database) |
| `git push`: "Cannot prompt because user interactivity has been disabled" | Git Credential Manager needs a sign-in window, which a tool's terminal cannot show | Push once from your own terminal and sign in to GitHub; it is remembered |

## Ports and URLs

| URL | What |
|---|---|
| `http://localhost:3000` | The app (`npm run dev` or `start`) |
| `http://localhost:3000/login` | Sign in |
| `http://localhost:3000/api/health` | 200 when sign-in can work: database reachable, auth tables present, password hashing loads, email transport and app URL set; 503 with the failing item otherwise (codes only, never secrets) |
| `localhost:5432` | PostgreSQL |
