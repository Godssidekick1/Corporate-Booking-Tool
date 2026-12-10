-- ── Audit trail, iteration 2: every settings change, recorded by the database ──
-- (user, 2026-12-10: audit trail plan, iteration 2)
--
-- A trigger on each settings table writes one audit_log entry per changed row,
-- with the columns that changed, before and after. A new screen, a CSV import
-- or a script cannot forget to record: the database does it.
--
-- WHAT IS RECORDED is decided per column, in audit_config_columns:
--   key      identifies the row (a composite key's parts); always included
--   diff     its value before and after
--   changed  only that it changed: personal data (names, emails, phones,
--            the travel profile with passports) and card details. Names never
--            go into this permanent record (DPDP erasure)
-- A column not listed is ignored, so a new column, secret or not, is never
-- copied until someone decides how it is recorded. An update that changes only
-- unlisted columns (updated_at, OCR read-outs) writes nothing.
--
-- WHO SEES IT: each table has a default visibility (the trigger's second
-- argument), and a column may override it: the client row's markup and fees
-- are the TMC's business, so they go in a separate, TMC-only entry.
--
-- WHO DID IT: app.user_id, app.actor_role and app.request_id, which the app
-- sets for every query (app/lib/db/context.ts). None set (a migration, an ops
-- script): the actor is empty and the role 'system'.
--
-- Not recorded: cbt.audit_maintenance = 'on' (the test template's scrub, owner
-- housekeeping), and session_replication_role = replica (demo TMC load).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. The column list ───────────────────────────────────────────────────────
create table public.audit_config_columns (
  table_name  text not null,
  column_name text not null,
  mode        text not null check (mode in ('key', 'diff', 'changed')),
  visibility  text check (visibility in ('client', 'tmc', 'platform')),
  primary key (table_name, column_name)
);
alter table public.audit_config_columns enable row level security;
create policy app_access on public.audit_config_columns for all to cbt_app
  using ((select public.app_scope()) = 'system') with check ((select public.app_scope()) = 'system');
revoke insert, update, delete, truncate on public.audit_config_columns from cbt_app;

insert into public.audit_config_columns (table_name, column_name, mode, visibility)
select t, c, m, v from (values
  -- Approvals
  ('approval_chain_templates', 'diff', null, array['name', 'code', 'description', 'mode', 'quorum', 'tiers', 'version']),
  ('approval_tier_approvers', 'key', null, array['template_id', 'tier']),
  ('approval_tier_approvers', 'diff', null, array['approver_type', 'approver_user_id', 'min_band_rank']),
  ('band_approval_templates', 'key', null, array['band_code', 'category']),
  ('band_approval_templates', 'diff', null, array['template_id']),
  ('client_default_approval_templates', 'key', null, array['category']),
  ('client_default_approval_templates', 'diff', null, array['template_id']),
  ('employee_approval_templates', 'key', null, array['category']),
  ('employee_approval_templates', 'diff', null, array['template_id']),
  -- Money: the TMC's commercials, deal codes and forms of payment
  ('commercial_rules', 'diff', null, array['kind', 'category_id', 'airline_code', 'cabin', 'rbd_spec', 'fare_type', 'calc_type', 'calc_on',
     'rate', 'calc_basis', 'exclude_tax_codes', 'include_ssr', 'valid_from', 'valid_to', 'active', 'notes']),
  ('commercial_rule_assignments', 'diff', null, array['rule_id', 'kind', 'client_id', 'client_group_id', 'bucket_id']),
  ('deal_codes', 'diff', null, array['category_id', 'airline_code', 'code', 'code_type', 'flight_spec', 'sales_from', 'sales_to',
     'travel_from', 'travel_to', 'active', 'notes']),
  ('deal_code_assignments', 'diff', null, array['deal_code_id', 'kind', 'client_id', 'client_group_id', 'bucket_id']),
  ('deal_code_categories', 'diff', null, array['code', 'label', 'active']),
  ('deal_code_category_types', 'key', null, array['code_type']),
  ('deal_code_category_types', 'diff', null, array['allowed']),
  ('forms_of_payment', 'diff', null, array['label', 'fop_type', 'payer', 'card_type', 'gds_alias', 'branch_id', 'owner_client_id',
     'owner_employee_id', 'airline_code', 'rbd_spec', 'active', 'notes', 'fop_code', 'gds_entry_id', 'payment_type_id', 'is_default']),
  ('forms_of_payment', 'changed', null, array['last4', 'expiry_month', 'expiry_year']),
  ('fop_assignments', 'diff', null, array['fop_id', 'kind', 'client_id', 'client_group_id', 'bucket_id', 'is_active']),
  ('fop_gds_entries', 'diff', null, array['code', 'label', 'active']),
  ('fop_payment_types', 'diff', null, array['code', 'label', 'requires_card', 'active']),
  -- Company setup
  ('bands', 'diff', null, array['code', 'label', 'rank']),
  ('cost_centres', 'diff', null, array['code', 'name']),
  ('client_expense_categories', 'diff', null, array['code', 'name', 'gl_code', 'active']),
  ('client_gst_registrations', 'diff', null, array['gstin', 'gst_holder', 'address_1', 'address_2', 'city', 'state', 'country', 'zip',
     'registration_date', 'valid_from', 'valid_to', 'cost_centre_id', 'is_primary']),
  ('client_gst_registrations', 'changed', null, array['email', 'contact']),
  ('client_mandatory_info', 'diff', null, array['code', 'description', 'type', 'gds_entry', 'value_prefix', 'is_mandatory']),
  ('clients', 'diff', null, array['name', 'status', 'size', 'currency', 'country', 'timezone', 'booking_mode', 'client_group_id',
     'managed_by', 'industry', 'branch_id', 'client_code', 'city', 'state', 'pincode', 'registered_address', 'address_1', 'address_2',
     'booking_activation', 'hold_activation', 'dom_ticketing', 'intl_ticketing', 'hold_auto_issue', 'sbt_ticketing',
     'policy_controlling', 'personal_bookings_allowed', 'air_approval_mode', 'hotel_approval_mode', 'bta_cta_allowed',
     'bta_cta_manual_allowed', 'trip_approval_mode', 'guest_bookings_allowed', 'out_of_policy_reason_required',
     'out_of_policy_handling', 'duplicate_booking_check', 'within_policy_approval', 'fare_rise_reapproval',
     'fare_rise_reapproval_unit', 'approval_escalation_hours', 'ticket_footer_text', 'expenses_enabled', 'expense_max_age_days',
     'expense_receipt_required_above', 'expense_approval_mode', 'setup_completed']),
  ('clients', 'changed', null, array['settings', 'email', 'phone', 'primary_contact_phone', 'collections_name', 'collections_email',
     'collections_mobile']),
  -- The client row's commercial switches: the TMC's business only.
  ('clients', 'diff', 'tmc', array['sap_customer_code', 'sap_group_code', 'agency_fop_allowed', 'corporate_fop_allowed',
     'discount_active', 'processing_fee_active', 'fop_priority', 'markup_active', 'refund_markup', 'refund_processing_fee',
     'tmc_cancellation_fee', 'tmc_cancellation_fee_unit', 'gst_rate']),
  ('branches', 'diff', null, array['name', 'branch_no', 'profit_centre_code', 'gst_number', 'gst_name', 'gst_address_1', 'gst_address_2',
     'country', 'gst_state', 'gst_city', 'gst_zip', 'iata_number', 'office_id', 'is_head_office', 'status']),
  ('branches', 'changed', null, array['gst_email', 'gst_contact']),
  ('client_groups', 'diff', null, array['name', 'city', 'country', 'group_code', 'bill_to_address_1', 'bill_to_address_2',
     'bill_to_state', 'bill_to_pincode']),
  ('client_groups', 'changed', null, array['contact_first_name', 'contact_last_name', 'contact_email', 'contact_mobile']),
  ('buckets', 'diff', null, array['name', 'code', 'description']),
  ('bucket_clients', 'diff', null, array['client_id']),
  ('tmcs', 'diff', null, array['name', 'status']),
  ('tmcs', 'changed', null, array['settings']),
  -- Policy (the limits themselves: policy.rules_saved, recorded by the save route)
  ('policy_groups', 'diff', null, array['name', 'code', 'description']),
  ('client_policy_groups', 'diff', null, array['policy_group_id']),
  ('policy_group_band_ranks', 'diff', null, array['band_rank']),
  -- People and access
  ('employees', 'diff', null, array['role', 'department', 'cost_centre', 'band_id', 'band_code', 'band_rank', 'manager_id', 'status',
     'top_of_hierarchy', 'branch_id', 'client_group_id', 'onboarding_method']),
  ('employees', 'changed', null, array['full_name', 'email', 'designation', 'traveler_profile']),
  ('employee_permissions', 'key', null, array['permission_key']),
  ('employee_client_access', 'diff', null, array['client_id']),
  ('platform_admins', 'diff', null, array['note']),
  ('platform_admins', 'changed', null, array['email']),
  -- Trips and expense lines: every screen and import that changes them
  ('trips', 'diff', null, array['travel_date', 'status', 'travel_type', 'billable', 'project', 'currency', 'budget_amount',
     'cost_centre_id', 'approval_status', 'submitted_at', 'arranged_by']),
  ('trips', 'changed', null, array['name', 'description']),
  ('expense_items', 'diff', null, array['claim_id', 'category_code', 'merchant', 'expense_date', 'amount', 'original_currency',
     'original_amount', 'payment_mode', 'trip_id', 'cost_centre_id', 'billable', 'vendor_gstin', 'invoice_no', 'taxable_value',
     'cgst', 'sgst', 'igst', 'cess', 'line_status', 'reject_reason', 'approved_amount', 'alcohol', 'no_receipt_reason']),
  ('expense_items', 'changed', null, array['description'])
) as x(t, m, v, cols), unnest(cols) as c;

-- ── 2. The trigger ───────────────────────────────────────────────────────────
-- Arguments: category, default visibility, the column naming the entity
-- (default id), the column naming whom it is about (optional).
-- SECURITY DEFINER: it reads the column list and the employee's company
-- whatever the caller's tenant, and writes only entries describing the row
-- that the caller's own (row-level-security checked) change touched.
create or replace function public.audit_record_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  new_j   jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  old_j   jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  row_j   jsonb := coalesce(new_j, old_j);
  cat     text  := tg_argv[0];
  vis_def text  := tg_argv[1];
  ent_col text  := coalesce(nullif(tg_argv[2], ''), 'id');
  sub_col text  := nullif(tg_argv[3], '');
  col     record;
  keys    jsonb := '{}';
  groups  jsonb := '{}';
  v_from  jsonb;
  v_to    jsonb;
  grp     record;
  client  uuid;
  tmc     uuid;
  subject uuid;
  vis     text;
begin
  if current_setting('cbt.audit_maintenance', true) = 'on' then return null; end if;

  for col in
    select column_name, mode, coalesce(visibility, vis_def) as vis
    from audit_config_columns where table_name = tg_table_name
  loop
    v_from := coalesce(old_j -> col.column_name, 'null');
    v_to   := coalesce(new_j -> col.column_name, 'null');
    if col.mode = 'key' then
      keys := keys || jsonb_build_object(col.column_name, row_j -> col.column_name);
      continue;
    end if;
    if tg_op = 'UPDATE' and v_from = v_to then continue; end if;
    if tg_op = 'INSERT' and v_to = 'null' then continue; end if;
    if tg_op = 'DELETE' and v_from = 'null' then continue; end if;
    groups := jsonb_set(groups, array[col.vis],
      coalesce(groups -> col.vis, '{}') || jsonb_build_object(col.column_name,
        case when col.mode = 'changed' then '"changed"'::jsonb
             else jsonb_build_object('from', v_from, 'to', v_to) end));
  end loop;

  -- An update of unlisted columns only: nothing to record. A row created or
  -- removed is itself the fact, even with nothing listed set.
  if groups = '{}' then
    if tg_op = 'UPDATE' then return null; end if;
    groups := jsonb_build_object(vis_def, '{}'::jsonb);
  end if;

  client  := coalesce(nullif(row_j ->> 'client_id', '')::uuid,
                      case when tg_table_name = 'clients' then (row_j ->> 'id')::uuid end);
  tmc     := coalesce(nullif(row_j ->> 'tmc_id', '')::uuid,
                      case when tg_table_name = 'tmcs' then (row_j ->> 'id')::uuid end);
  subject := case when tg_table_name = 'employees' then (row_j ->> 'id')::uuid
                  when sub_col is not null then nullif(row_j ->> sub_col, '')::uuid end;
  if (client is null or tmc is null) and subject is not null then
    select coalesce(client, e.client_id), coalesce(tmc, e.tmc_id) into client, tmc from employees e where e.id = subject;
  end if;

  for grp in select key, value from jsonb_each(groups) loop
    -- An entry not tied to a company is never the companies' to read.
    vis := case when grp.key = 'client' and client is null then 'tmc' else grp.key end;
    insert into audit_log (client_id, tmc_id, user_id, actor_role, request_id, subject_employee_id,
                           action, category, severity, visibility, entity_type, entity_id, metadata)
    values (client, tmc,
            nullif(current_setting('app.user_id', true), '')::uuid,
            coalesce(nullif(current_setting('app.actor_role', true), ''), 'system'),
            nullif(current_setting('app.request_id', true), '')::uuid,
            subject,
            'record.' || case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end,
            cat,
            case when cat in ('trip', 'expense') then 'info' else 'notice' end,
            vis, tg_table_name,
            -- Never null (the entry would fail, and the change with it).
            coalesce(nullif(row_j ->> ent_col, '')::uuid, client, tmc, '00000000-0000-0000-0000-000000000000'),
            jsonb_build_object('key', keys, 'changes', grp.value));
  end loop;
  return null;
end $$;

-- ── 3. Attached: table, category, visibility, entity column, subject column ─
do $$
declare t record;
begin
  for t in select * from (values
    ('approval_chain_templates', 'approval', 'client', 'id', null),
    ('approval_tier_approvers', 'approval', 'client', 'template_id', null),
    ('band_approval_templates', 'approval', 'client', 'template_id', null),
    ('client_default_approval_templates', 'approval', 'client', 'client_id', null),
    ('employee_approval_templates', 'approval', 'client', 'employee_id', 'employee_id'),
    ('commercial_rules', 'money', 'tmc', 'id', null),
    ('commercial_rule_assignments', 'money', 'tmc', 'id', null),
    ('deal_codes', 'money', 'tmc', 'id', null),
    ('deal_code_assignments', 'money', 'tmc', 'id', null),
    ('deal_code_categories', 'money', 'tmc', 'id', null),
    ('deal_code_category_types', 'money', 'tmc', 'category_id', null),
    ('forms_of_payment', 'money', 'tmc', 'id', null),
    ('fop_assignments', 'money', 'tmc', 'id', null),
    ('fop_gds_entries', 'money', 'tmc', 'id', null),
    ('fop_payment_types', 'money', 'tmc', 'id', null),
    ('bands', 'settings', 'client', 'id', null),
    ('cost_centres', 'settings', 'client', 'id', null),
    ('client_expense_categories', 'settings', 'client', 'id', null),
    ('client_gst_registrations', 'settings', 'client', 'id', null),
    ('client_mandatory_info', 'settings', 'client', 'id', null),
    ('clients', 'settings', 'client', 'id', null),
    ('branches', 'settings', 'tmc', 'id', null),
    ('client_groups', 'settings', 'tmc', 'id', null),
    ('buckets', 'settings', 'tmc', 'id', null),
    ('bucket_clients', 'settings', 'tmc', 'bucket_id', null),
    ('tmcs', 'settings', 'tmc', 'id', null),
    ('policy_groups', 'policy', 'tmc', 'id', null),
    ('client_policy_groups', 'policy', 'client', 'client_id', null),
    ('policy_group_band_ranks', 'policy', 'tmc', 'policy_group_id', null),
    ('employees', 'people', 'client', 'id', null),
    ('employee_permissions', 'people', 'client', 'employee_id', 'employee_id'),
    ('employee_client_access', 'people', 'tmc', 'employee_id', 'employee_id'),
    ('platform_admins', 'platform', 'platform', 'user_id', null),
    ('trips', 'trip', 'client', 'id', 'created_by'),
    ('expense_items', 'expense', 'client', 'id', 'employee_id')
  ) as x(tbl, cat, vis, ent, sub)
  loop
    execute format('drop trigger if exists audit_record_change on public.%I', t.tbl);
    execute format(
      'create trigger audit_record_change after insert or update or delete on public.%I
         for each row execute function public.audit_record_change(%L, %L, %L, %L)',
      t.tbl, t.cat, t.vis, t.ent, coalesce(t.sub, ''));
  end loop;
end $$;

-- ── 4. A company never reads an entry not tied to a company ──────────────────
-- Before: an entry with no client_id was readable by anyone whose session
-- named its TMC, a company's people included. Now only the TMC's own staff
-- (no client in the session) read those.
drop policy app_audit_read on public.audit_log;
create policy app_audit_read on public.audit_log for select to cbt_app
  using (
    (select public.app_scope()) = 'system'
    or (
      (case when client_id is not null then client_id in (select id from public.clients)
            else tmc_id = (select public.app_tmc()) and (select public.app_client()) is null end)
      and (visibility = 'client' or (visibility = 'tmc' and (select public.app_client()) is null))
    ));
