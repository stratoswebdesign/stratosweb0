-- =============================================================================
-- Undo 20261213000100_billing_issue.sql — issuing from the Portal.
--
-- Run BEFORE billing-projects-rollback.sql and billing-rollback.sql if the
-- whole ledger goes. Removes the drafts and the record of what was issued from
-- the Portal. The documents themselves are in Számlázz.hu and in the ledger
-- (billing_invoices): nothing issued is undone by this.
-- =============================================================================
begin;
drop table if exists billing_drafts;
drop function if exists billing_draft_guard();
commit;
