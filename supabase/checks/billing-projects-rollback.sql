-- =============================================================================
-- Undo 20261212000100_billing_projects.sql — invoices leave the projects.
--
-- Run BEFORE billing-rollback.sql if the whole ledger goes. Removes the links
-- and the payments mirrored from Számlázz.hu invoices (origin 'szamlazz'): the
-- affected projects' paid amounts fall back to what was recorded by hand.
-- Instalments keep their "invoiced" mark. The ledger itself is not touched.
-- =============================================================================
begin;
drop trigger if exists billing_invoices_mirror on billing_invoices;
drop trigger if exists billing_invoices_link_rules on billing_invoices;
drop trigger if exists billing_invoices_storno_follows on billing_invoices;
drop trigger if exists project_payments_szamlazz_guard on project_payments;

delete from project_payments where origin = 'szamlazz';
alter table project_payments drop constraint if exists project_payments_szamlazz_shape;
alter table project_payments drop column if exists billing_invoice_id;
alter table project_payments drop constraint if exists project_payments_origin_check;
alter table project_payments add constraint project_payments_origin_check check (origin in ('manual', 'legacy'));

drop function if exists client_portal_invoices();
drop function if exists billing_mirror_due();
drop function if exists billing_invoice_mirror();
drop function if exists billing_invoice_link_rules();
drop function if exists billing_storno_follows();
drop function if exists project_payment_szamlazz_guard();

drop policy if exists billing_invoices_own_link on billing_invoices;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke update (project_id, instalment_id, client_visible) on billing_invoices from authenticated';
  end if;
end $$;
alter table billing_invoices drop constraint if exists billing_invoices_instalment_needs_project;
alter table billing_invoices drop constraint if exists billing_invoices_instalment_fk;
alter table billing_invoices drop column if exists instalment_id;
alter table billing_invoices drop column if exists project_id;
alter table billing_invoices drop column if exists client_visible;
commit;
