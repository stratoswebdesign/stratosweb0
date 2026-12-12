-- =============================================================================
-- Undo 20261211000100_billing.sql — removes the invoicing ledger.
--
-- DESTRUCTIVE for the copies only: every invoice here is a copy of what
-- Számlázz.hu holds and is read again on the next import. The sealed Agent
-- keys are deleted too; enter them again in Settings after re-applying.
-- Nothing outside the billing_* objects is touched. If phase 2 is applied
-- (20261212000100), run billing-projects-rollback.sql first.
-- =============================================================================
begin;
drop function if exists billing_state(billing_invoices);
drop function if exists billing_store_invoice(uuid, jsonb, text);
drop table if exists billing_invoice_payments;
drop table if exists billing_invoices;
drop table if exists billing_series;
drop table if exists billing_issuer_keys;
drop table if exists billing_issuers;
drop function if exists billing_mine(uuid);
drop function if exists billing_prefixes_ok(text[]);
drop function if exists billing_prefix_ok(text);
commit;
