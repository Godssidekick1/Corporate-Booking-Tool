-- ── Audit trail, iteration 1: a record nobody can rewrite ───────────────────
-- The audit log was append-only in name only: the app login could UPDATE and
-- DELETE it, its tenant policy covered every command, any request could add a
-- row naming any tenant, and its foreign keys rewrote old rows (ON DELETE SET
-- NULL is an UPDATE) whenever a client, TMC or account was deleted. Plan:
-- docs/handoff (audit trail), reviewed 2026-12-10.
--
--   no foreign keys   user_id, client_id and tmc_id are plain uuids, like
--                     entity_id: an entry keeps the ids it was written with
--                     forever, even after their subject is deleted (deleting
--                     a client no longer touches its history, and a hash of
--                     the day's entries never changes under it)
--   new columns       seq (insert order, for paging and later checkpoints),
--                     actor_role, subject_employee_id (whom it was about, when
--                     that is not the actor), request_id (one click's entries
--                     together), category, severity, visibility, ip, user_agent
--   visibility        'client' (the company may see it), 'tmc' (the TMC only:
--                     commercials, deal codes, desk internals), 'platform'
--                     (the operator only). Enforced HERE, in the read policy,
--                     not only by screens
--   append-only       the app login keeps SELECT and INSERT only; a trigger
--                     refuses UPDATE, DELETE and TRUNCATE for everyone,
--                     owner included. An owner-run maintenance script (removing
--                     the demo TMC, scrubbing the test copy) says so first:
--                     set local cbt.audit_maintenance = 'on'
--   insert policy     a request may add rows only for its own tenant (system
--                     scope: sign-in, the platform: any)
--
-- Safe to apply twice.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Ids kept as written: no foreign keys ────────────────────────────────────
alter table public.audit_log drop constraint if exists audit_log_user_id_fkey;
alter table public.audit_log drop constraint if exists audit_log_client_id_fkey;
alter table public.audit_log drop constraint if exists audit_log_tmc_id_fkey;
alter table public.audit_log drop constraint if exists audit_log_company_id_fkey;

-- ── New columns ─────────────────────────────────────────────────────────────
alter table public.audit_log
  add column if not exists seq bigint generated always as identity,
  add column if not exists actor_role text,
  add column if not exists subject_employee_id uuid,
  add column if not exists request_id uuid,
  add column if not exists category text,
  add column if not exists severity text not null default 'info',
  add column if not exists visibility text not null default 'client',
  add column if not exists ip inet,
  add column if not exists user_agent text;

alter table public.audit_log drop constraint if exists audit_log_severity_check;
alter table public.audit_log add constraint audit_log_severity_check check (severity in ('info', 'notice', 'alert'));
alter table public.audit_log drop constraint if exists audit_log_visibility_check;
alter table public.audit_log add constraint audit_log_visibility_check check (visibility in ('client', 'tmc', 'platform'));

-- ── The rows already there (before the trigger below exists) ────────────────
update public.audit_log set category = case split_part(action, '.', 1)
    when 'auth' then 'auth'
    when 'booking' then 'booking'
    when 'approval' then 'approval'
    when 'expense_claim' then 'expense'
    when 'refund' then 'money'
    when 'employee' then 'people'
    when 'platform' then 'platform'
    else 'other' end
  where category is null;

update public.audit_log set visibility = 'platform', severity = 'notice'
  where action like 'platform.%' and visibility <> 'platform';

update public.audit_log set severity = 'notice'
  where action in ('employee.role_changed', 'booking.desk_override', 'refund.processed', 'refund.rejected', 'expense_claim.reimbursed')
    and severity = 'info';

update public.audit_log set severity = 'alert'
  where action in ('auth.signin_failed', 'auth.signin_refused', 'auth.password_change_failed') and severity = 'info';

-- Sign-in entries carried the address in metadata: copied into its columns
-- where it is a valid address (the metadata is left as written).
do $$
declare r record;
begin
  for r in select id, metadata->>'ip' as ip from public.audit_log where ip is null and coalesce(metadata->>'ip', '') <> '' loop
    begin
      update public.audit_log set ip = r.ip::inet where id = r.id;
    exception when invalid_text_representation then
      null; -- not an address: left in metadata only
    end;
  end loop;
end $$;
update public.audit_log
   set user_agent = left(metadata->>'user_agent', 400)
 where user_agent is null and metadata ? 'user_agent';

alter table public.audit_log alter column category set not null;

-- ── Indexes for reading by time ─────────────────────────────────────────────
create index if not exists audit_log_client_time_idx on public.audit_log (client_id, created_at desc, seq desc);
create index if not exists audit_log_tmc_time_idx on public.audit_log (tmc_id, created_at desc, seq desc);
create index if not exists audit_log_user_time_idx on public.audit_log (user_id, created_at desc);
create index if not exists audit_log_subject_time_idx on public.audit_log (subject_employee_id, created_at desc)
  where subject_employee_id is not null;
create index if not exists audit_log_category_time_idx on public.audit_log (category, created_at desc);
create index if not exists audit_log_request_idx on public.audit_log (request_id) where request_id is not null;
create unique index if not exists audit_log_seq_key on public.audit_log (seq);

-- ── Append-only, for everyone ───────────────────────────────────────────────
create or replace function public.audit_log_append_only() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('cbt.audit_maintenance', true), '') = 'on' then
    return case tg_op when 'DELETE' then old when 'UPDATE' then new else null end;
  end if;
  raise exception 'audit_log is append-only: % refused', tg_op
    using errcode = 'insufficient_privilege',
          hint = 'An owner-run maintenance script may set cbt.audit_maintenance = on for its own transaction.';
end $$;

drop trigger if exists audit_log_append_only on public.audit_log;
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function public.audit_log_append_only();

drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.audit_log_append_only();

-- ── The app login: read and add, never change ───────────────────────────────
revoke update, delete, truncate on public.audit_log from cbt_app;
grant select, insert on public.audit_log to cbt_app;

-- ── Who reads which rows ────────────────────────────────────────────────────
-- The tenant rule of every other table (20261012000000_tenant_policies), plus
-- visibility: a corporate user sees 'client' rows of their company; TMC staff
-- see 'client' and 'tmc' rows of their TMC and its clients; 'platform' rows
-- only in system scope.
drop policy if exists app_access on public.audit_log;
drop policy if exists app_audit_read on public.audit_log;
create policy app_audit_read on public.audit_log for select to cbt_app
  using (
    (select public.app_scope()) = 'system'
    or (
      (case when client_id is not null then client_id in (select id from public.clients)
            else tmc_id = (select public.app_tmc()) end)
      and (visibility = 'client' or (visibility = 'tmc' and (select public.app_client()) is null))
    ));

-- A request adds rows only for its own tenant; system scope (sign-in, the
-- platform, scheduled jobs) may add any.
drop policy if exists app_audit_append on public.audit_log;
create policy app_audit_append on public.audit_log for insert to cbt_app
  with check (
    (select public.app_scope()) = 'system'
    or (case when client_id is not null then client_id in (select id from public.clients)
             else tmc_id = (select public.app_tmc()) end));
