// ── audit-seal.mjs ───────────────────────────────────────────────────────────
// Seal and check the audit trail by hand (the server also seals by itself:
// app/lib/audit/sealTimer.ts). Both run in the database
// (20261211000000_audit_checkpoints), as the owner.
//
//   npm run audit:seal      seal every complete day not yet sealed
//   npm run audit:verify    recompute every seal; exit 1 if any day differs
// ─────────────────────────────────────────────────────────────────────────────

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

const mode = process.argv[2]
const url = process.argv[3] ?? envValue('MIGRATE_DATABASE_URL') ?? envValue('DATABASE_URL')
if (!['seal', 'verify'].includes(mode) || !url) {
  console.error('Usage: npm run audit:seal | npm run audit:verify')
  process.exit(1)
}

const client = new pg.Client({ connectionString: url, ssl: sslFor(url) })
await client.connect()
try {
  if (mode === 'seal') {
    const { rows } = await client.query('select audit_seal()::text as day')
    console.log(rows.length ? `Sealed ${rows.length} day(s): ${rows[0].day} to ${rows[rows.length - 1].day}` : 'Nothing to seal: every complete day is sealed.')
  } else {
    const { rows } = await client.query('select day::text as day, ok, row_count, reason from audit_verify()')
    const bad = rows.filter(r => !r.ok)
    for (const r of bad) console.error(`  ${r.day}: ${r.reason}`)
    if (!rows.length) console.log('No sealed days yet.')
    else if (bad.length) { console.error(`${bad.length} of ${rows.length} sealed days do not match. The log was changed after sealing.`); process.exitCode = 1 }
    else console.log(`All ${rows.length} sealed days match (${rows[0].day} to ${rows[rows.length - 1].day}, ${rows.reduce((a, r) => a + r.row_count, 0)} entries).`)
  }
} finally {
  await client.end()
}
