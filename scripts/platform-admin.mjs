// ── platform-admin.mjs ───────────────────────────────────────────────────────
// Makes a platform admin: Amadeus staff above every tenant, who onboard TMCs,
// hold the flight provider's credentials and read the whole audit trail.
// There is no screen for this on purpose (platform_admins: "seeded by hand
// only"); this is the hand, for operators with database access.
//
//   npm run platform:admin -- someone@example.com "Why they have access"
//   node scripts/platform-admin.mjs someone@example.com "note" [database url]
//
// One transaction: an account with no password, and its platform_admins row.
// Refuses an email that already has an account (an employee of a company or
// TMC must not quietly become a platform admin). The database records the new
// row in the audit trail itself (audit_record_change on platform_admins,
// platform-only). Then it prints a one-time link (scripts/invite-link.mjs) for
// the person to choose their own password: nobody else ever knows it.
// ─────────────────────────────────────────────────────────────────────────────

import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { sslFor } from './migrate.mjs'

function envValue(name) {
  if (process.env[name]) return process.env[name]
  const envPath = join(process.cwd(), '.env.local')
  if (!existsSync(envPath)) return undefined
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)\\s*$`))
    if (m) return m[1].replace(/^["']|["']$/g, '')
  }
  return undefined
}

const email = process.argv[2]?.trim().toLowerCase()
const note = process.argv[3]?.trim() || null
const url = process.argv[4] ?? envValue('MIGRATE_DATABASE_URL') ?? envValue('DATABASE_URL')

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !url) {
  console.error('Usage: npm run platform:admin -- someone@example.com "Why they have access"')
  process.exit(1)
}
try { new URL(url) } catch {
  console.error('The database URL is not valid (special characters in the password must be percent-encoded).')
  process.exit(1)
}

const client = new pg.Client({ connectionString: url, ssl: sslFor(url) })
await client.connect()
try {
  await client.query('begin')
  const taken = await client.query(
    `select a.id, exists (select 1 from employees e where e.id = a.id) as employee,
            exists (select 1 from platform_admins p where p.user_id = a.id) as platform
       from accounts a where a.email = $1`, [email])
  if (taken.rows.length) {
    const t = taken.rows[0]
    console.error(t.platform ? `${email} is already a platform admin.`
      : t.employee ? `${email} belongs to a company or TMC employee. Use a separate email for platform access.`
      : `${email} already has an account. Not changed.`)
    await client.query('rollback')
    process.exit(1)
  }
  const { rows: [account] } = await client.query(
    `insert into accounts (id, email) values (gen_random_uuid(), $1) returning id`, [email])
  await client.query(
    `insert into platform_admins (user_id, email, note) values ($1, $2, $3)`, [account.id, email, note])
  await client.query('commit')
  console.log(`Platform admin created: ${email}${note ? ` (${note})` : ''}`)
} catch (err) {
  await client.query('rollback').catch(() => {})
  console.error(`Failed: ${err.message}`)
  process.exit(1)
} finally {
  await client.end()
}

// The one-time link to choose a password (prints it; nothing is emailed).
execFileSync(process.execPath, [join(process.cwd(), 'scripts', 'invite-link.mjs'), email, url], { stdio: 'inherit' })
