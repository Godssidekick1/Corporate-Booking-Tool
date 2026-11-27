-- ── Expense management v1 ────────────────────────────────────────────────────
-- Employees spend their own money on small business costs (taxis, meals with
-- a client, courier, parking). They add each expense with its receipt, then
-- submit several together as one claim; the client's "Expense claims"
-- approval chain (finance, by default) approves it, line by line if needed;
-- finance marks it paid back with a reference.
--
--   expense_receipts          one uploaded file (PDF/JPG/PNG, at most 5 MB),
--                             kept in the database like refund attachments,
--                             with its SHA-256 and perceptual hash (duplicate
--                             checks across the whole client) and what the
--                             file says about itself (evidence) and the photo
--                             quality gate's result
--   expense_items             one expense; claim_id is null until submitted
--   expense_claims            a submitted set of expenses, numbered per client
--                             and financial year (EXP/2026-27/00042)
--   expense_claim_counters    the last claim number, taken inside the submit
--                             transaction: no gaps, no duplicates
--   client_expense_categories a client's GL codes, switches and its own
--                             categories; the default categories live in code
--   approvals.claim_id        a claim is a third approval subject, beside a
--                             booking and a trip
--   clients.expense_*         whether expenses are on, the receipt limit, how
--                             old an expense may be, and the approval switch
--                             (Corporate settings › Approvals)
--
-- Expense LIMITS are policy rules of the band's policy group (travel_type
-- 'expense', keys in app/lib/policy/fields.ts): no table here.
--
-- Tenant rows as refunds: tmc_id filled from the client, the same app_access
-- rule, moved with the client. Safe to apply twice.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.clients
  add column if not exists expenses_enabled boolean not null default false,
  add column if not exists expense_max_age_days integer not null default 60,
  add column if not exists expense_receipt_required_above numeric(12,2) not null default 500,
  add column if not exists expense_approval_mode text not null default 'every_claim';

alter table public.clients drop constraint if exists clients_expense_settings_check;
alter table public.clients add constraint clients_expense_settings_check check (
  expense_max_age_days between 1 and 365
  and expense_receipt_required_above >= 0
  and expense_approval_mode in ('every_claim', 'flagged_only', 'not_required'));

create table if not exists public.client_expense_categories (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tmc_id uuid,
  -- A default category's code (app/lib/expenses/categories.ts), or the
  -- client's own: 'own_' + a slug.
  code text not null check (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text check (name is null or char_length(name) between 1 and 60),
  gl_code text check (gl_code is null or char_length(gl_code) <= 30),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, code),
  check (code not like 'own\_%' or name is not null)
);

create table if not exists public.expense_receipts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tmc_id uuid,
  employee_id uuid not null references public.employees(id) on delete cascade,
  filename text not null check (char_length(filename) between 1 and 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size integer not null check (size > 0 and size <= 5242880),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  phash text check (phash is null or phash ~ '^[0-9a-f]{16}$'),
  bytes bytea not null,
  evidence jsonb,
  quality jsonb,
  uploaded_at timestamptz not null default now()
);

create index if not exists expense_receipts_sha_idx on public.expense_receipts (client_id, sha256);
create index if not exists expense_receipts_phash_idx on public.expense_receipts (client_id, phash) where phash is not null;
create index if not exists expense_receipts_employee_id_fk_idx on public.expense_receipts (employee_id);
create index if not exists expense_receipts_tmc_idx on public.expense_receipts (tmc_id);

create table if not exists public.expense_claims (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tmc_id uuid,
  employee_id uuid not null references public.employees(id) on delete cascade,
  claim_no text not null,
  title text not null check (char_length(title) between 1 and 120),
  purpose text check (purpose is null or char_length(purpose) <= 500),
  trip_id uuid references public.trips(id) on delete set null,
  status text not null default 'submitted'
    check (status in ('submitted', 'approved', 'partly_approved', 'rejected', 'withdrawn', 'reimbursed')),
  total_claimed numeric(12,2) not null check (total_claimed >= 0),
  total_approved numeric(12,2) check (total_approved is null or total_approved >= 0),
  policy_verdict text check (policy_verdict is null or policy_verdict in ('green', 'amber', 'red')),
  declared_at timestamptz not null,
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  reimbursed_at date,
  reimbursed_by uuid references public.employees(id) on delete set null,
  reimbursement_ref text check (reimbursement_ref is null or char_length(reimbursement_ref) <= 60),
  reimbursement_mode text check (reimbursement_mode is null or reimbursement_mode in ('bank_transfer', 'payroll', 'cash', 'other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, claim_no),
  check (status <> 'reimbursed' or (reimbursed_at is not null and total_approved is not null))
);

create index if not exists expense_claims_queue_idx on public.expense_claims (client_id, status, submitted_at);
create index if not exists expense_claims_employee_idx on public.expense_claims (employee_id, submitted_at desc);
create index if not exists expense_claims_trip_id_fk_idx on public.expense_claims (trip_id);
create index if not exists expense_claims_reimbursed_by_fk_idx on public.expense_claims (reimbursed_by);
create index if not exists expense_claims_tmc_idx on public.expense_claims (tmc_id);

create table if not exists public.expense_items (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  tmc_id uuid,
  employee_id uuid not null references public.employees(id) on delete cascade,
  claim_id uuid references public.expense_claims(id) on delete set null,
  receipt_id uuid references public.expense_receipts(id) on delete set null,
  category_code text not null check (category_code ~ '^[a-z][a-z0-9_]{1,40}$'),
  merchant text check (merchant is null or char_length(merchant) <= 120),
  expense_date date not null,
  -- What is claimed, in rupees. A bill in another currency keeps its own
  -- amount and currency beside it.
  amount numeric(12,2) not null check (amount > 0),
  original_currency text check (original_currency is null or original_currency ~ '^[A-Z]{3}$'),
  original_amount numeric(12,2) check (original_amount is null or original_amount > 0),
  description text check (description is null or char_length(description) <= 500),
  payment_mode text not null default 'personal_card'
    check (payment_mode in ('personal_card', 'upi', 'cash', 'company_card', 'other')),
  trip_id uuid references public.trips(id) on delete set null,
  cost_centre_id uuid references public.cost_centres(id) on delete set null,
  billable boolean not null default false,
  vendor_gstin text check (vendor_gstin is null or vendor_gstin ~ '^[0-9A-Z]{15}$'),
  invoice_no text check (invoice_no is null or char_length(invoice_no) <= 40),
  invoice_no_norm text,
  taxable_value numeric(12,2),
  cgst numeric(12,2),
  sgst numeric(12,2),
  igst numeric(12,2),
  cess numeric(12,2),
  no_receipt_reason text check (no_receipt_reason is null or char_length(no_receipt_reason) <= 300),
  -- What the reader found (with confidence), what failed the checks, and the
  -- duplicate and authenticity signals: kept so finance sees why, and so the
  -- fields the employee changed can be shown.
  read jsonb,
  policy_flags jsonb,
  risk jsonb,
  line_status text not null default 'draft' check (line_status in ('draft', 'pending', 'approved', 'rejected')),
  reject_reason text check (reject_reason is null or char_length(reject_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((claim_id is null) = (line_status = 'draft')),
  check (line_status <> 'rejected' or reject_reason is not null),
  check ((original_currency is null) = (original_amount is null))
);

create index if not exists expense_items_employee_idx on public.expense_items (employee_id, claim_id, expense_date desc);
create index if not exists expense_items_claim_id_fk_idx on public.expense_items (claim_id);
create index if not exists expense_items_receipt_id_fk_idx on public.expense_items (receipt_id);
create index if not exists expense_items_trip_id_fk_idx on public.expense_items (trip_id);
create index if not exists expense_items_cost_centre_id_fk_idx on public.expense_items (cost_centre_id);
create index if not exists expense_items_tmc_idx on public.expense_items (tmc_id);
-- Duplicate checks: one GST invoice number per seller, and the same
-- merchant, day and amount, across everyone at the client.
create index if not exists expense_items_invoice_idx on public.expense_items (client_id, vendor_gstin, invoice_no_norm)
  where vendor_gstin is not null and invoice_no_norm is not null;
create index if not exists expense_items_same_bill_idx on public.expense_items (client_id, expense_date, amount);

create table if not exists public.expense_claim_counters (
  client_id uuid not null references public.clients(id) on delete cascade,
  tmc_id uuid,
  financial_year text not null check (financial_year ~ '^\d{4}-\d{2}$'),
  last_no integer not null default 0 check (last_no >= 0),
  primary key (client_id, financial_year)
);

create index if not exists expense_claim_counters_tmc_idx on public.expense_claim_counters (tmc_id);

-- ── approvals: a booking's, a trip's or a claim's ───────────────────────────
alter table public.approvals
  add column if not exists claim_id uuid references public.expense_claims (id) on delete cascade;

alter table public.approvals drop constraint if exists approvals_one_subject_check;
alter table public.approvals add constraint approvals_one_subject_check
  check (num_nonnulls(booking_id, trip_id, claim_id) = 1);

create index if not exists approvals_claim_tier_idx
  on public.approvals (claim_id, tier) where claim_id is not null;

-- ── Tenancy ─────────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['client_expense_categories', 'expense_receipts', 'expense_claims', 'expense_items', 'expense_claim_counters'] loop
    execute format('drop trigger if exists fill_tmc on public.%I', t);
    execute format('create trigger fill_tmc before insert or update of client_id, tmc_id on public.%I
      for each row execute function public.fill_tmc_from_client()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists app_access on public.%I', t);
    execute format($p$create policy app_access on public.%I to cbt_app
      using ((select public.app_scope()) = 'system'
        or (((select public.app_client()) is not null and client_id = (select public.app_client()))
          or ((select public.app_client()) is null and tmc_id = (select public.app_tmc()))))
      with check ((select public.app_scope()) = 'system'
        or (((select public.app_client()) is not null and client_id = (select public.app_client()))
          or ((select public.app_client()) is null and tmc_id = (select public.app_tmc()))))$p$, t);
    execute format('grant select, insert, update, delete on public.%I to cbt_app', t);
  end loop;
end $$;

create or replace function public.client_moved_tmc() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text;
begin
  foreach t in array array[
    'approval_tier_approvers', 'approvals', 'band_approval_templates', 'bands', 'bookings', 'bucket_clients',
    'client_default_approval_templates', 'client_gst_registrations', 'client_mandatory_info',
    'client_policy_groups', 'cost_centres', 'employee_client_access', 'price_quotes', 'trip_expenses', 'trips',
    'search_fares', 'refunds', 'refund_attachments',
    'client_expense_categories', 'expense_receipts', 'expense_claims', 'expense_items', 'expense_claim_counters'] loop
    execute format('update public.%I set tmc_id = $1 where client_id = $2', t) using new.tmc_id, new.id;
  end loop;
  update public.employees set tenant_tmc_id = new.tmc_id where client_id = new.id;
  return null;
end $$;
