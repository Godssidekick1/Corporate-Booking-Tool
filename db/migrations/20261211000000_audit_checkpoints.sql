-- ── Audit trail, iteration 4: proving the log is untouched ───────────────────
-- (user, 2026-12-11: audit trail plan, iteration 4)
--
-- The log is append-only (20261210000000), but its owner can still switch the
-- guard off. This makes any later change DETECTABLE: each day of the log (an
-- India day) is sealed with a SHA-256 over that day's entries, chained to the
-- previous day's seal, so changing, adding or removing an old entry breaks
-- that day and every day after it. audit_verify() (npm run audit:verify)
-- recomputes every sealed day and names the first that no longer matches.
--
-- ONE FUNCTION MAKES THE HASH (audit_day_digest), used by sealing and by
-- verifying alike, so they cannot compute it two ways. It hashes an explicit,
-- ordered list of columns turned into text the same way every time, never
-- row::text (which can change between PostgreSQL versions). hash_version 1 is
-- this function; a different recipe would be version 2, the old days kept.
--
-- A DAY IS SEALED ONLY WHEN IT IS COMPLETE. created_at is the time a
-- transaction STARTED, so an entry can still arrive for a day after midnight.
-- A day waits (a) 15 minutes past its end and (b) until no transaction that
-- began before its end is still open. The app's login cannot hold one open for
-- long anyway (15 s statement and 30 s idle-in-transaction limits).
--
-- Nothing is ever pruned: removing old entries would break the chain. Keep
-- everything (the plan: at least eight years).
--
-- A paid option for the mentor, not built: copy each day's seal (about 200
-- bytes) to write-once cloud storage, so that even the database owner could
-- not rewrite history and its seals together unnoticed.
-- ─────────────────────────────────────────────────────────────────────────────

create table public.audit_checkpoints (
  day          date primary key,
  from_seq     bigint,
  to_seq       bigint,
  row_count    integer not null,
  hash         text not null check (hash ~ '^[0-9a-f]{64}$'),
  prev_hash    text check (prev_hash is null or prev_hash ~ '^[0-9a-f]{64}$'),
  hash_version smallint not null default 1,
  sealed_at    timestamptz not null default now()
);

comment on table public.audit_checkpoints is
  'One seal per India day of audit_log: SHA-256 over the day''s entries (audit_day_digest), chained to the previous day. Append-only. Checked by audit_verify().';

-- Append-only, like the log it seals (maintenance mode for housekeeping on a
-- throwaway copy: the demo TMC's removal, the test template).
create or replace function public.audit_checkpoints_append_only() returns trigger
language plpgsql as $$
begin
  if current_setting('cbt.audit_maintenance', true) = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'audit_checkpoints is append-only: % refused', tg_op using errcode = 'insufficient_privilege';
end $$;

create trigger audit_checkpoints_append_only before update or delete on public.audit_checkpoints
  for each row execute function public.audit_checkpoints_append_only();
create trigger audit_checkpoints_no_truncate before truncate on public.audit_checkpoints
  for each statement execute function public.audit_checkpoints_append_only();

alter table public.audit_checkpoints enable row level security;
create policy app_access on public.audit_checkpoints for all to cbt_app
  using ((select public.app_scope()) = 'system') with check ((select public.app_scope()) = 'system');
revoke update, delete, truncate on public.audit_checkpoints from cbt_app;
grant select, insert on public.audit_checkpoints to cbt_app;

-- ── The hash of one day ──────────────────────────────────────────────────────
-- Every column of every entry of the day, in sequence order, each turned into
-- text explicitly, joined with the unit separator (a null is an empty field),
-- one line per entry; then the version, the day and the previous seal.
create or replace function public.audit_day_digest(p_day date, p_prev text)
returns table (row_count integer, from_seq bigint, to_seq bigint, hash text)
language sql stable security definer set search_path = public, pg_temp as $$
  with r as (
    select a.seq, concat_ws(chr(31),
      a.seq::text, a.id::text,
      to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
      coalesce(a.user_id::text, ''), coalesce(a.actor_role, ''), coalesce(a.subject_employee_id::text, ''),
      coalesce(a.client_id::text, ''), coalesce(a.tmc_id::text, ''), coalesce(a.request_id::text, ''),
      a.action, a.category, a.severity, a.visibility, a.entity_type, a.entity_id::text,
      coalesce(host(a.ip), ''), coalesce(a.user_agent, ''), coalesce(a.metadata::text, '')
    ) as line
    from audit_log a
    where a.created_at >= p_day::timestamp at time zone 'Asia/Kolkata'
      and a.created_at < (p_day + 1)::timestamp at time zone 'Asia/Kolkata'
  )
  select count(*)::int, min(r.seq), max(r.seq),
         encode(sha256(convert_to(concat_ws(chr(10), 'v1', p_day::text, coalesce(p_prev, ''),
                coalesce(string_agg(r.line, chr(10) order by r.seq), '')), 'UTF8')), 'hex')
  from r
$$;

-- ── Sealing every complete day not yet sealed ────────────────────────────────
-- From the day after the last seal (or the log's first day) up to yesterday,
-- in order, each chained to the one before; stops at the first day that is
-- not yet complete. One sealer at a time (advisory lock). Returns the days
-- sealed. SECURITY DEFINER: it reads the whole log and every session's open
-- transactions, whoever calls it, and only ever appends.
create or replace function public.audit_seal() returns setof date
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d         date;
  last_day  date;
  last_hash text;
  until_day date := (now() at time zone 'Asia/Kolkata')::date - 1;
  day_end   timestamptz;
  dg        record;
begin
  perform pg_advisory_xact_lock(hashtext('audit_seal'));
  select c.day, c.hash into last_day, last_hash from audit_checkpoints c order by c.day desc limit 1;
  d := coalesce(last_day + 1, (select (min(created_at) at time zone 'Asia/Kolkata')::date from audit_log));
  if d is null then return; end if;

  while d <= until_day loop
    day_end := (d + 1)::timestamp at time zone 'Asia/Kolkata';
    -- (a) a quarter of an hour past the day's end
    exit when now() < day_end + interval '15 minutes';
    -- (b) no transaction that began before the day's end is still open
    exit when exists (
      select 1 from pg_stat_activity s
      where s.pid <> pg_backend_pid() and s.xact_start is not null and s.xact_start < day_end);

    select * into dg from audit_day_digest(d, last_hash);
    insert into audit_checkpoints (day, from_seq, to_seq, row_count, hash, prev_hash, hash_version)
    values (d, dg.from_seq, dg.to_seq, dg.row_count, dg.hash, last_hash, 1);
    last_hash := dg.hash;
    return next d;
    d := d + 1;
  end loop;
end $$;

-- ── Checking every sealed day ────────────────────────────────────────────────
-- For each seal: does today's log still give the same hash, and does it chain
-- to the seal before it? ok = false names the day and why.
create or replace function public.audit_verify()
returns table (day date, ok boolean, row_count integer, reason text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  c       record;
  prev    text := null;
  first   boolean := true;
  dg      record;
begin
  for c in select * from audit_checkpoints order by audit_checkpoints.day loop
    day := c.day; row_count := c.row_count;
    if c.hash_version <> 1 then
      ok := false; reason := format('unknown hash version %s', c.hash_version);
    elsif not first and c.prev_hash is distinct from prev then
      ok := false; reason := 'the chain is broken: this seal does not follow the one before';
    else
      select * into dg from audit_day_digest(c.day, c.prev_hash);
      if dg.hash = c.hash then
        ok := true; reason := null;
      else
        ok := false;
        reason := format('entries changed since sealing: %s then, %s now (sequence %s to %s then)',
                         c.row_count, dg.row_count, coalesce(c.from_seq::text, '-'), coalesce(c.to_seq::text, '-'));
      end if;
    end if;
    return next;
    prev := c.hash; first := false;
  end loop;
end $$;

revoke all on function public.audit_day_digest(date, text) from public;
revoke all on function public.audit_seal() from public;
revoke all on function public.audit_verify() from public;
grant execute on function public.audit_seal() to cbt_app;
grant execute on function public.audit_verify() to cbt_app;
