-- ── trip_expenses retires ────────────────────────────────────────────────────
-- A placeholder from before expense management: never written by any screen,
-- empty everywhere. A trip's expenses are now expense_items.trip_id
-- (20261127000000_expenses), claimed and approved like any other.
--
-- The client-move function loses it from its list. Safe to apply twice.
-- ─────────────────────────────────────────────────────────────────────────────

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'trip_expenses') then
    if exists (select 1 from public.trip_expenses) then
      raise exception 'trip_expenses has rows; move them to expense_items before dropping it';
    end if;
  end if;
end $$;

drop table if exists public.trip_expenses;

create or replace function public.client_moved_tmc() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  foreach t in array array[
    'approval_tier_approvers', 'approvals', 'band_approval_templates', 'bands', 'bookings', 'bucket_clients',
    'client_default_approval_templates', 'client_gst_registrations', 'client_mandatory_info',
    'client_policy_groups', 'cost_centres', 'employee_client_access', 'price_quotes', 'trips',
    'search_fares', 'refunds', 'refund_attachments',
    'client_expense_categories', 'expense_receipts', 'expense_claims', 'expense_items', 'expense_claim_counters'] loop
    execute format('update public.%I set tmc_id = $1 where client_id = $2', t) using new.tmc_id, new.id;
  end loop;
  update public.employees set tenant_tmc_id = new.tmc_id where client_id = new.id;
  return null;
end $$;
