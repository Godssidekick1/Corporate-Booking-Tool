import { describe, it, expect, afterAll } from 'vitest'
import { transaction } from '@/app/lib/db/transaction'
import { closePool } from '@/app/lib/db/pool'
import pg from 'pg'
import { testOwnerUrl } from './harness/testDatabase'

// ── The schema, as a test ────────────────────────────────────────────────────
// Runs against cbt_test, which globalSetup has brought up to date with
// db/migrations. Keeps the schema free of any outside auth schema, and keeps
// the tables closed to every role but the owner.
// ─────────────────────────────────────────────────────────────────────────────

const HAS_DB = Boolean(process.env.DATABASE_URL)
const d = HAS_DB ? describe : describe.skip

async function rows<T>(text: string): Promise<T[]> {
  return transaction(async tx => (await tx.query(text)).rows as T[])
}

d('schema', () => {
  afterAll(async () => { await closePool() })

  it('no policy, function or view in public refers to the auth schema', async () => {
    const found = await rows<{ what: string }>(`
      select 'policy ' || tablename || '.' || policyname as what from pg_policies
       where schemaname = 'public' and (coalesce(qual, '') || coalesce(with_check, '')) ~ '\\mauth\\.'
      union all
      select 'function ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosrc ~ '\\mauth\\.'
      union all
      select 'view ' || viewname from pg_views where schemaname = 'public' and definition ~ '\\mauth\\.'`)
    expect(found.map(r => r.what)).toEqual([])
  })

  // 20261103000000_drop_auth_stub: sign-in lives in public (accounts,
  // sessions); no second, outside one.
  it('there is no auth schema', async () => {
    expect(await rows(`select nspname from pg_namespace where nspname = 'auth'`)).toEqual([])
  })

  it('no foreign key reaches into the auth schema', async () => {
    // A local restore never had these (auth.users does not exist there); this
    // is what stops one coming back.
    const found = await rows<{ fk: string }>(`
      select conrelid::regclass || '.' || conname as fk from pg_constraint
       where contype = 'f' and confrelid::regclass::text like 'auth.%'`)
    expect(found.map(r => r.fk)).toEqual([])
  })

  it('every table in public has row level security enabled', async () => {
    // With no policies, that is deny-by-default for any role but the owner.
    const open = await rows<{ t: string }>(`
      select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
       order by 1`)
    expect(open.map(r => r.t)).toEqual([])
  })

  it('the app role can reach every table: each has its app_access policy', async () => {
    // Row-level security denies by default, so a new table without the policy
    // would be invisible to the application (which connects as cbt_app).
    // audit_log has a read policy and an add policy instead (tested below).
    const missing = await rows<{ t: string }>(`
      select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
         and c.relname <> 'audit_log'
         and not exists (select 1 from pg_policies p
                          where p.schemaname = 'public' and p.tablename = c.relname
                            and p.policyname = 'app_access' and 'cbt_app' = any(p.roles))
       order by 1`)
    expect(missing.map(r => r.t)).toEqual([])
  })

  // Tenant isolation is enforced by the database (20261012000000_tenant_policies).
  // Only these tables -- reference data, which holds no tenant's rows -- may
  // admit every row; the sign-in tables admit the system scope only (below),
  // and every other table's policy must be tenant-scoped. A new table arrives with RLS on and no policy (the test
  // above fails until it has one); this one fails if that policy is `true`.
  it('only the shared tables admit every row; every tenant table is scoped', async () => {
    const open = await rows<{ table: string }>(`
      select tablename as table from pg_policies
       where schemaname = 'public' and policyname = 'app_access' and qual = 'true'
       order by 1`)
    expect(open.map(r => r.table)).toEqual([
      'airlines', 'airports', 'amadeus_session', 'cities', 'countries', 'regions', 'schema_migrations',
    ])
  })

  // 20261102000000_sign_in_tables_system_only: password hashes, sessions and
  // links are the system's alone (app/lib/db/systemScope.ts).
  it('the sign-in tables admit the system scope only', async () => {
    const policies = await rows<{ table: string; qual: string; check: string }>(`
      select tablename as table, qual, with_check as check from pg_policies
       where schemaname = 'public' and policyname = 'app_access'
         and tablename in ('accounts', 'sessions', 'auth_tokens', 'auth_attempts', 'platform_admins', 'rate_limits', 'signin_challenges', 'provider_credentials')
       order by 1`)
    expect(policies.map(p => p.table)).toEqual(['accounts', 'auth_attempts', 'auth_tokens', 'platform_admins', 'provider_credentials', 'rate_limits', 'sessions', 'signin_challenges'])
    for (const p of policies) {
      expect(p.qual, p.table).toBe(`(app_scope() = 'system'::text)`)
      expect(p.check, p.table).toBe(`(app_scope() = 'system'::text)`)
    }
  })

  // 20261102000100_foreign_key_indexes: a delete checks every table that
  // refers to the row; without an index on the referring columns, it reads
  // that table whole.
  it('every foreign key has an index on its columns', async () => {
    const bare = await rows<{ fk: string }>(`
      select c.conrelid::regclass::text || ' (' || c.conname || ')' as fk
        from pg_constraint c
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace
         and not exists (
           select 1 from pg_index i
            where i.indrelid = c.conrelid
              and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] @> c.conkey
              and (i.indkey::int2[])[0:array_length(c.conkey, 1) - 1] <@ c.conkey)
       order by 1`)
    expect(bare.map(r => r.fk)).toEqual([])
  })

  // The stored coverage reports go stale unless every table they are computed
  // from bumps their counter (app/lib/coverage reads exactly these). A builder
  // that starts reading another table needs a trigger there and a line here.
  it('every table the coverage reports read invalidates them on write', async () => {
    const found = await rows<{ table: string; feeds: string }>(`
      select c.relname as table, encode(t.tgargs, 'escape') as feeds
        from pg_trigger t join pg_class c on c.oid = t.tgrelid
       where t.tgname = 'coverage_touch' and not t.tgisinternal
       order by 1`)
    expect(found.map(r => `${r.table}: ${r.feeds.replace(/\\000$/, '')}`)).toEqual([
      'bucket_clients: both',
      'buckets: both',
      'client_groups: both',
      'clients: both',
      'commercial_rule_assignments: commercials',
      'commercial_rules: commercials',
      'deal_code_assignments: deal_codes',
      'deal_codes: deal_codes',
    ])
  })

  it('the suite really runs as the restricted role, which cannot create a table', async () => {
    expect(await rows<{ u: string }>('select current_user as u')).toEqual([{ u: 'cbt_app_test' }])
    await expect(rows('create table should_not_exist (x int)')).rejects.toThrow(/permission denied/)
  })

  it('a runaway query or an abandoned transaction is cut off, not left holding a connection', async () => {
    expect(await rows('show statement_timeout')).toEqual([{ statement_timeout: '15s' }])
    expect(await rows('show idle_in_transaction_session_timeout')).toEqual([{ idle_in_transaction_session_timeout: '30s' }])
    await expect(rows(`set local statement_timeout = '100ms'; select pg_sleep(1)`))
      .rejects.toThrow(/statement timeout/)
  })

  it('the app role cannot change the schema or the migration history', async () => {
    const powers = await rows<{ super: boolean; bypass: boolean; createrole: boolean; createdb: boolean }>(`
      select rolsuper as super, rolbypassrls as bypass, rolcreaterole as createrole, rolcreatedb as createdb
        from pg_roles where rolname = 'cbt_app'`)
    expect(powers).toEqual([{ super: false, bypass: false, createrole: false, createdb: false }])
    const owns = await rows<{ t: string }>(`
      select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and pg_get_userbyid(c.relowner) = 'cbt_app'`)
    expect(owns).toEqual([])
    const writes = await rows<{ p: string }>(`
      select privilege_type as p from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'schema_migrations' and grantee = 'cbt_app'
       order by 1`)
    expect(writes.map(r => r.p)).toEqual(['SELECT'])
  })

  // 20261013000000_book_on_behalf: employee_id is the traveller, booked_by the
  // booker. A booking with no booker, or the old requested_for column beside
  // employee_id, would bring back two ideas of who travels.
  it('every booking names its booker, and there is one traveller column', async () => {
    const cols = await rows<{ c: string; nullable: string }>(`
      select column_name as c, is_nullable as nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'bookings' and column_name in ('booked_by', 'requested_for')`)
    expect(cols).toEqual([{ c: 'booked_by', nullable: 'NO' }])
    const quote = await rows<{ nullable: string }>(`
      select is_nullable as nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'price_quotes' and column_name = 'priced_by'`)
    expect(quote).toEqual([{ nullable: 'NO' }])
  })

  // A booking's air approval and a trip's sign-off share one table: each row
  // approves exactly one of the two, never both, never neither.
  it('an approval approves exactly one thing: a booking, a trip or an expense claim', async () => {
    const [check] = await rows<{ def: string }>(`
      select pg_get_constraintdef(oid) as def from pg_constraint
       where conrelid = 'public.approvals'::regclass and conname = 'approvals_one_subject_check'`)
    expect(check?.def).toMatch(/num_nonnulls\(booking_id, trip_id, claim_id\) = 1/)
    const [status] = await rows<{ def: string }>(`
      select pg_get_constraintdef(oid) as def from pg_constraint
       where conrelid = 'public.approvals'::regclass and conname = 'approvals_status_check'`)
    expect(status?.def).toContain('superseded')
  })

  // ── The audit trail (20261210000000_audit_trail_foundation) ───────────────
  // Append-only for everyone; the app may read and add, within its tenant;
  // a company never reads the TMC's or the platform's entries.

  it('the audit trail: the app may only read and add', async () => {
    const grants = await rows<{ p: string }>(`
      select privilege_type as p from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'audit_log' and grantee = 'cbt_app' order by 1`)
    expect(grants.map(r => r.p)).toEqual(['INSERT', 'SELECT'])
    const policies = await rows<{ name: string; cmd: string }>(`
      select policyname as name, cmd from pg_policies where schemaname = 'public' and tablename = 'audit_log' order by 1`)
    expect(policies).toEqual([{ name: 'app_audit_append', cmd: 'INSERT' }, { name: 'app_audit_read', cmd: 'SELECT' }])
  })

  it('the audit trail: no foreign keys, so a deleted subject leaves its entries unchanged', async () => {
    const fks = await rows<{ n: string }>(`
      select conname as n from pg_constraint where conrelid = 'public.audit_log'::regclass and contype = 'f'`)
    expect(fks).toEqual([])
  })

  it('the audit trail: even the owner cannot change, delete or empty it', async () => {
    const owner = new pg.Client({ connectionString: testOwnerUrl() })
    await owner.connect()
    try {
      await owner.query('begin')
      const { rows: [row] } = await owner.query(`
        insert into audit_log (action, category, entity_type, entity_id) values ('auth.signin', 'auth', 'account', gen_random_uuid())
        returning id`)
      for (const stmt of [`update audit_log set action = 'x' where id = '${row.id}'`, `delete from audit_log where id = '${row.id}'`, 'truncate audit_log']) {
        await owner.query('savepoint s')
        await expect(owner.query(stmt), stmt).rejects.toThrow(/append-only/)
        await owner.query('rollback to savepoint s')
      }
    } finally {
      await owner.query('rollback').catch(() => {})
      await owner.end()
    }
  })

  it('the audit trail: a company reads its own client entries, never the TMC\'s, the platform\'s or another company\'s', async () => {
    const owner = new pg.Client({ connectionString: testOwnerUrl() })
    await owner.connect()
    try {
      await owner.query('begin')
      const { rows: [tmc] } = await owner.query(`insert into tmcs (name) values ('Audit test TMC') returning id`)
      const { rows: [a] } = await owner.query(`insert into clients (name, tmc_id) values ('Audit A', $1) returning id`, [tmc.id])
      const { rows: [b] } = await owner.query(`insert into clients (name, tmc_id) values ('Audit B', $1) returning id`, [tmc.id])
      const add = (client: string | null, visibility: string, action: string) => owner.query(`
        insert into audit_log (client_id, tmc_id, action, category, visibility, entity_type, entity_id)
        values ($1, $2, $3, 'booking', $4, 'booking', gen_random_uuid())`, [client, tmc.id, action, visibility])
      await add(a.id, 'client', 'a.client')
      await add(a.id, 'tmc', 'a.tmc')
      await add(a.id, 'platform', 'a.platform')
      await add(b.id, 'client', 'b.client')
      await add(null, 'tmc', 'tmc.own')

      const as = async (scope: string, tmcId: string, clientId: string) => {
        await owner.query('set local role cbt_app')
        await owner.query(`select set_config('app.scope', $1, true), set_config('app.tmc_id', $2, true), set_config('app.client_id', $3, true)`, [scope, tmcId, clientId])
        const { rows } = await owner.query(`select action from audit_log where tmc_id = $1 order by action`, [tmc.id])
        await owner.query('reset role')
        return rows.map((r: { action: string }) => r.action)
      }
      expect(await as('tenant', tmc.id, a.id)).toEqual(['a.client'])
      expect(await as('tenant', tmc.id, '')).toEqual(['a.client', 'a.tmc', 'b.client', 'tmc.own'])

      // Adding: only within its own tenant.
      await owner.query('set local role cbt_app')
      await owner.query(`select set_config('app.scope', 'tenant', true), set_config('app.tmc_id', $1, true), set_config('app.client_id', $2, true)`, [tmc.id, a.id])
      await owner.query('savepoint s')
      await expect(owner.query(`insert into audit_log (client_id, action, category, entity_type, entity_id)
        values ($1, 'x', 'booking', 'booking', gen_random_uuid())`, [b.id])).rejects.toThrow(/row-level security/)
      await owner.query('rollback to savepoint s')
      await owner.query(`insert into audit_log (client_id, action, category, entity_type, entity_id)
        values ($1, 'x', 'booking', 'booking', gen_random_uuid())`, [a.id])
    } finally {
      await owner.query('rollback').catch(() => {})
      await owner.end()
    }
  })

  // ── Every table's changes recorded, or deliberately not (20261210000100) ──
  // A new table fails this until someone decides: a trigger and a column list,
  // or a line here saying why not.
  const EXEMPT_FROM_RECORDING: Record<string, string> = {
    // Reference data and caches, the same for everyone
    airlines: 'reference', airports: 'reference', cities: 'reference', countries: 'reference', regions: 'reference',
    search_fares: 'cache', amadeus_session: 'cache', commercial_coverage: 'derived', deal_code_coverage: 'derived', coverage_state: 'derived',
    schema_migrations: 'migrations', rate_limits: 'counters', credit_note_counters: 'counters', expense_claim_counters: 'counters',
    // Sign-in: recorded as auth.* events (app/lib/auth/flows.ts), never with the secrets these hold
    accounts: 'auth events', sessions: 'auth events', auth_tokens: 'auth events', auth_attempts: 'auth events',
    signin_challenges: 'auth events', provider_credentials: 'platform.provider_credentials_saved',
    // Business records with their own events and reasons (app/lib/audit/actions.ts)
    bookings: 'booking.* events', approvals: 'approval.* events', price_quotes: 'part of booking.requested',
    expense_claims: 'expense_claim.* events', expense_receipts: 'part of the expense line', refunds: 'refund.* events',
    refund_attachments: 'part of refund.*', policy_rules: 'policy.rules_saved (one entry per version)',
    // The log and its own settings
    audit_log: 'the log itself', audit_config_columns: 'changed only by migrations',
    audit_checkpoints: 'the seals of the log',
  }

  it('every table either records its changes or says why not', async () => {
    const tables = await rows<{ t: string; recorded: boolean }>(`
      select c.relname as t,
             exists (select 1 from pg_trigger g where g.tgrelid = c.oid and g.tgname = 'audit_record_change') as recorded
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`)
    const undecided = tables.filter(x => !x.recorded && !(x.t in EXEMPT_FROM_RECORDING)).map(x => x.t)
    const both = tables.filter(x => x.recorded && x.t in EXEMPT_FROM_RECORDING).map(x => x.t)
    expect(undecided).toEqual([])
    expect(both).toEqual([])
    // A recorded table with no listed columns would record only that rows came and went.
    const unlisted = await rows<{ t: string }>(`
      select c.relname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid
       where g.tgname = 'audit_record_change'
         and not exists (select 1 from audit_config_columns a where a.table_name = c.relname and a.mode <> 'key')
         and c.relname not in ('employee_permissions')`)
    expect(unlisted).toEqual([])
  })

  it('a change is recorded with only its listed columns, personal ones as "changed", the TMC\'s apart', async () => {
    const owner = new pg.Client({ connectionString: testOwnerUrl() })
    await owner.connect()
    try {
      await owner.query('begin')
      const { rows: [tmc] } = await owner.query(`insert into tmcs (name) values ('Recording test TMC') returning id`)
      const { rows: [client] } = await owner.query(`insert into clients (name, tmc_id) values ('Recording test', $1) returning id`, [tmc.id])
      const { rows: [{ s }] } = await owner.query(`select coalesce(max(seq), 0) as s from audit_log`)
      await owner.query(`select set_config('app.actor_role', 'tmc_admin', true), set_config('app.request_id', gen_random_uuid()::text, true)`)
      const { rows: [was] } = await owner.query(`select markup_active as m, guest_bookings_allowed as g from clients where id = $1`, [client.id])
      await owner.query(`update clients set markup_active = not coalesce(markup_active, false), guest_bookings_allowed = not coalesce(guest_bookings_allowed, false),
                         email = 'a@b.test', created_at = created_at where id = $1`, [client.id])
      await owner.query(`update clients set created_at = created_at where id = $1`, [client.id])
      const { rows: entries } = await owner.query(`
        select action, category, visibility, actor_role, request_id is not null as has_request, metadata->'changes' as changes
          from audit_log where seq > $1 and entity_id = $2 order by visibility`, [s, client.id])
      expect(entries).toEqual([
        { action: 'record.updated', category: 'settings', visibility: 'client', actor_role: 'tmc_admin', has_request: true,
          changes: { guest_bookings_allowed: { from: was.g, to: !was.g }, email: 'changed' } },
        { action: 'record.updated', category: 'settings', visibility: 'tmc', actor_role: 'tmc_admin', has_request: true,
          changes: { markup_active: { from: was.m, to: !was.m } } },
      ])

      // Housekeeping is not recorded: still the creation (its company part and
      // its TMC part, both with defaults set) and the two above.
      await owner.query(`set local cbt.audit_maintenance = 'on'`)
      await owner.query(`update clients set guest_bookings_allowed = false where id = $1`, [client.id])
      const { rows: [{ n }] } = await owner.query(`select count(*)::int as n from audit_log where entity_id = $1`, [client.id])
      expect(n).toBe(4)
    } finally {
      await owner.query('rollback').catch(() => {})
      await owner.end()
    }
  })

  // ── Seals (20261211000000_audit_checkpoints) ──────────────────────────────
  it('the audit trail: a sealed day that is changed afterwards fails verification, and names the day', async () => {
    const owner = new pg.Client({ connectionString: testOwnerUrl() })
    await owner.connect()
    try {
      await owner.query('begin')
      // An entry three days ago, then seal (days end 15 minutes after midnight, India time).
      const { rows: [e] } = await owner.query(`
        insert into audit_log (action, category, entity_type, entity_id, created_at)
        values ('auth.signin', 'auth', 'account', gen_random_uuid(), now() - interval '3 days') returning id`)
      await owner.query(`set local cbt.audit_maintenance = 'on'`)
      await owner.query(`delete from audit_checkpoints`)
      await owner.query(`set local cbt.audit_maintenance = 'off'`)
      const sealed = await owner.query(`select audit_seal()`)
      expect(sealed.rows.length).toBeGreaterThan(0)
      expect((await owner.query(`select count(*)::int as n from audit_verify() where not ok`)).rows[0].n).toBe(0)

      // Changed behind the guard's back: verification names that day.
      await owner.query(`set local cbt.audit_maintenance = 'on'`)
      await owner.query(`update audit_log set action = 'auth.signout' where id = $1`, [e.id])
      const bad = await owner.query(`select day::text, reason from audit_verify() where not ok`)
      expect(bad.rows).toHaveLength(1)
      expect(bad.rows[0].reason).toMatch(/changed since sealing/)

      // And a seal itself cannot be changed.
      await owner.query(`set local cbt.audit_maintenance = 'off'`)
      await owner.query('savepoint s')
      await expect(owner.query(`update audit_checkpoints set hash = hash`)).rejects.toThrow(/append-only/)
      await owner.query('rollback to savepoint s')
    } finally {
      await owner.query('rollback').catch(() => {})
      await owner.end()
    }
  })
})
