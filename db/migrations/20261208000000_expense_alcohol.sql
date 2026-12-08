-- ── Alcohol on expense bills; finance approves part of a line ───────────────
-- A band's expense policy may say alcohol is not paid back, or only for
-- client entertainment (expense_alcohol, a policy rule: no column here). The
-- receipt reader then takes the alcohol, its VAT and its share of the service
-- charge out of what is claimed (app/lib/expenses/alcohol.ts).
--
--   expense_items.alcohol          what the SERVER found on the bill: each
--                                  alcohol line, how sure, why, the employee's
--                                  answer (and their note when they say a line
--                                  isn't alcohol), the amount left out, and
--                                  finance's decision on any appeal
--   expense_items.approved_amount  what finance approved when it is less than
--                                  claimed: an appeal turned down leaves the
--                                  alcohol out. Null: the line's amount.
--
-- Approved totals and reports read coalesce(approved_amount, amount).
-- Safe to apply twice.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.expense_items
  add column if not exists alcohol jsonb,
  add column if not exists approved_amount numeric(12,2);

alter table public.expense_items drop constraint if exists expense_items_approved_amount_check;
alter table public.expense_items add constraint expense_items_approved_amount_check check (
  approved_amount is null
  or (line_status = 'approved' and approved_amount > 0 and approved_amount <= amount));
