# 05·1 · Sign-in and sessions

**Files:** [app/lib/auth/](../../../app/lib/auth/), [app/api/auth/](../../../app/api/auth/),
[app/login/](../../../app/login/), [app/auth/](../../../app/auth/),
[proxy.ts](../../../proxy.ts), [app/components/IdleSignOut.tsx](../../../app/components/IdleSignOut.tsx),
repository [accounts.ts](../../../app/lib/repositories/accounts.ts).
**Tables:** `accounts`, `sessions`, `auth_tokens`, `auth_attempts`,
`signin_challenges`, `platform_admins`, `audit_log`.
**Tests:** [tests/auth/flows.test.ts](../../../tests/auth/flows.test.ts),
[tests/routes/auth.test.ts](../../../tests/routes/auth.test.ts),
[tests/routes/sealedSignin.test.ts](../../../tests/routes/sealedSignin.test.ts),
[sealProtocol.test.ts](../../../app/lib/auth/sealProtocol.test.ts),
[idle.test.ts](../../../app/lib/auth/idle.test.ts).

## The short version

- The app has **its own sign-in**, built in September 2026 to replace
  Supabase's (GoTrue).
- **Passwords**: argon2id hashes. Rules are length (8 to 256) and a blocklist
  of common passwords, not "one symbol, one capital".
- **Sessions**: a random 256-bit token in an `httpOnly` cookie. The database
  stores only its SHA-256. Who you are, your role and your flags are read
  from the database **on every request**; nothing in the cookie can be edited
  to gain anything.
- **Passwords never travel as plain text.** The browser encrypts ("seals")
  them to a one-off key from the server, so even a logged request body is
  useless.
- **Limits**: 10 idle minutes; 14 days maximum. Throttling per email and per
  IP. Deactivated people are thrown out on their very next request.

## Signing in, step by step

```mermaid
sequenceDiagram
    participant B as Browser (/login)
    participant C as POST /api/auth/signin/challenge
    participant S as POST /api/auth/signin
    participant DB as PostgreSQL
    B->>C: give me a key
    C->>DB: new ECDH key pair; private half stored for 2 min (signin_challenges)
    C-->>B: challengeId + server public key
    B->>B: own one-off ECDH key, shared secret → HKDF → AES-256-GCM key<br/>encrypt {email, password} padded to 2,048 bytes
    B->>S: { sealed: { v, challengeId, clientKey, iv, data } }
    S->>DB: take (DELETE ... RETURNING) the private key: one use only
    S->>S: decrypt; associated data must say "v3:signin:<challengeId>"
    S->>DB: throttle check, account by email, argon2 verify
    S->>DB: standing (deactivated? client/TMC inactive?), new session row
    S-->>B: Set-Cookie cbt_session=<token>; where to go next
```

1. **The page asks for a challenge.** The server makes an ECDH P-256 key
   pair, keeps the private half in `signin_challenges` for two minutes, and
   sends the public half.
2. **The browser seals the form** ([sealClient.ts](../../../app/lib/auth/sealClient.ts)):
   its own one-off key pair, the shared secret through HKDF (the challenge id
   as salt) into an AES-256-GCM key, and the email and password together,
   **padded to exactly 2,048 bytes** so the length leaks nothing. The
   version, the form's **purpose** and the challenge id are the "associated
   data": a seal opens only at the form it was made for.
3. **The server opens it once** ([sealed.ts](../../../app/lib/auth/sealed.ts)).
   It *deletes* the challenge row to read its key, in one statement, so a
   captured request can never be replayed and two requests cannot both open
   it. A plain-text `password` in the body is refused outright.
4. **The real checks** ([flows.ts](../../../app/lib/auth/flows.ts) `signIn`):
   - throttled: 5 failures per email and 30 per IP in 15 minutes;
   - the account by email; argon2id verify. For an unknown email the server
     still runs a dummy verify (`burnVerifyTime`) so the response time does
     not reveal which emails have accounts;
   - the same message ("Invalid login credentials") for an unknown email and
     a wrong password;
   - refused (403) if the employee, their client or (for TMC staff) their TMC
     is deactivated;
   - a session row and the cookie; an audit entry.
5. **Where you land**: TMC staff → `/tmc/dashboard`; corporate →
   `/dashboard`; platform admin → `/platform`; anyone whose admin chose
   their password → `/auth/set-password` first.

Sealing needs Web Crypto, which browsers only allow on **HTTPS or
localhost**. On plain `http://` to another host the form says it needs a
secure connection. That is why the server must be on HTTPS.

Every form that carries a password is sealed the same way: `signin`,
`set-password` (invite/reset link: the token is sealed too), `change-password`
and `starting-password` (an admin setting someone's first password).

## Sessions

[session.ts](../../../app/lib/auth/session.ts):

| | |
|---|---|
| Cookie | `__Host-cbt_session` in production (the `__Host-` prefix forces Secure, host-only, Path=/); `cbt_session` in development. `httpOnly`, `SameSite=Lax` |
| Token | 32 random bytes, base64url; the database keeps `sha256(token)` as the row id ([tokens.ts](../../../app/lib/auth/tokens.ts)) |
| Idle limit | 10 minutes (`IDLE_SECONDS`). The row's `last_seen_at` is touched at most every 30 s |
| Absolute limit | 14 days (`ABSOLUTE_SECONDS`) |
| Lookup | **One query** per request: session → account → employee → client and TMC standing → platform admin (`accounts.principalBySession`) |

`currentUser()` returns the `Principal` (id, email, employee with role,
client and TMC, platform admin flag, and the database **context**), and
narrows the request to that person's tenant. `requireUser()` is the same but
throws `Unauthenticated`, which `route()` turns into a 401.

**Deactivation takes effect on the next request**, everywhere: the lookup
itself refuses (and revokes) a session whose employee, client or TMC is
inactive. No route has to remember to check.

**Idle sign-out in the browser** ([IdleSignOut.tsx](../../../app/components/IdleSignOut.tsx),
timing in [idle.ts](../../../app/lib/auth/idle.ts)): only a *person's* input
counts (pointer, keys, scroll, touch), never the page's own polling. A warning
appears in the last minute. Activity in one tab keeps all tabs signed in and a
sign-out in one signs out all (via `localStorage`). A laptop that slept past
the limit signs out the moment it wakes. `POST /api/auth/keepalive` moves the
server's clock for someone active on a page that makes no requests.

## Invites, resets and password changes

| Flow | How |
|---|---|
| **Invite** | An admin adds someone → an account with no password and a one-time link (`auth_tokens`, valid 7 days) emailed to them. `node scripts/invite-link.mjs <email>` prints one instead |
| **Forgot password** | `POST /api/auth/password/forgot` always says "sent" (never reveals whether the email exists); the link is valid 30 minutes; 3 per email and 10 per IP per 15 minutes |
| **Using a link** | `/auth/confirm` checks it (`/api/auth/verify`), then the new password is sealed with the token. Single use (`consumed_at`) |
| **Change password** | Current and new password sealed together; 5 wrong attempts per account per 15 minutes |
| **Admin-set starting password** | Sealed; the account gets `must_change_password`, and `proxy.ts` sends them to `/auth/set-password` before anything else |

**Every flow that changes a password ends every session of that account.**

With `MAIL_TRANSPORT=log` (local, or before SMTP exists) the link is printed
in the server log instead of emailed.

## The page gate: [proxy.ts](../../../proxy.ts)

Covered in [03 · Architecture](../03-architecture.md#a-page-request-someone-opens-tmcclients).
Remember: it decides *where you should be*, the API decides *what you may
do*. If its database lookup fails it lets the page render (the API still
refuses); if a counsellor's permissions cannot be read it fails **closed**
(dashboard only).

## The platform admin

A row in `platform_admins`, no `employees` row. `/platform`'s layout is a
server component that calls `requirePlatformAdmin()` and answers **404**
(not 403) to anyone else, so probing learns nothing. Every
`/api/platform/*` route checks again.

## Why it is built this way

- **Why leave Supabase Auth?** Its JWT carried `user_metadata`, which a user
  could rewrite on themselves: a self-granted `tmc_admin` role opened the
  TMC pages, and clearing `must_set_password` skipped the forced change. Now
  nothing about authority lives in the cookie. It also removed a second
  vendor and let sessions be revoked instantly.
- **Why sealed passwords if there is HTTPS?** Requested on 19 to 25 November
  2026, citing PCI DSS 8.3.2. HTTPS protects the wire, but a password still
  appears in plain text wherever request bodies are logged or inspected
  (proxies, load balancers, error trackers). A sealed body is a fixed-size
  blob that opens once, within two minutes, at one form.
- **Why argon2id?** It is memory-hard (19 MiB per hash, OWASP's minimum),
  which makes guessing a stolen hash expensive on GPUs. About 30 ms per
  sign-in.
- **Why no composition rules?** NIST SP 800-63B: forced symbols produce
  "Password1!"; a blocklist of the passwords people actually choose does more.
- **Why store only token hashes?** A leaked backup of `sessions` or
  `auth_tokens` then contains nothing that can be used as a cookie or link.

## Things that went wrong, and what they taught

- **Supabase's passwords were bcrypt.** The accounts migration
  (`20260926000100`) copied them across so people kept their passwords. For a
  while sign-in accepted bcrypt **verify-only** and replaced the hash with
  argon2id on the first successful sign-in, so the old scheme emptied itself.
  On 3 November 2026 the bcrypt path was removed (commit `7c368e2`); any
  account still on bcrypt now needs a reset.
- **The sign-in tables were readable by any tenant query** (allow-all policy,
  because they hold no tenant's rows). Fixed in
  `20261102000000_sign_in_tables_system_only`: only the system scope sees
  them, and their repository always runs as the system.
- **Sealed sign-in went through three versions** (19 to 25 Nov): v1 sealed
  the password; v2 sealed email and password together at a fixed size and
  deleted each key on use; v3 bound each seal to its form and sealed the link
  token too. A page left open across a release gets "This page is out of
  date. Please refresh it."
