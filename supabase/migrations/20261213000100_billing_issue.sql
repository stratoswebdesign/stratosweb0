-- =============================================================================
-- Számlázz.hu, phase 4: issuing from the Portal (supabase/BILLING.md)
--
-- An issued invoice cannot be deleted, only reversed — so nothing is issued
-- unseen and nothing is issued twice. This file is the memory that makes both
-- true (the rules themselves run in netlify/functions/szamlazz-writes.mjs):
--
--   billing_drafts    a document as it WILL be issued — validated and computed
--                     by the server, with the hash of exactly that content —
--                     and what became of it:
--
--                       draft ──► issuing ──► issued      (number, invoice)
--                                    │   └──► failed      Számlázz.hu refused;
--                                    │                    nothing was created
--                                    └──────► unknown     no answer arrived: the
--                                                         server asks Számlázz.hu
--                                                         for the document that
--                                                         carries this row's id
--                                                         before it sends again
--
--                     The row's id travels to Számlázz.hu as the document's
--                     external id; `draft → issuing` is one conditional UPDATE,
--                     so two clicks send once.
--
-- Like the ledger: the issuer's own account READS its drafts (so the Portal
-- can show an unfinished one and the log of what was issued from here);
-- nobody writes them through the API — only the server, after it has checked
-- the document. What was sent is kept as it was sent.
--
-- Run after 20261212000100_billing_projects.sql. Re-runnable. Undo:
-- supabase/checks/billing-issue-rollback.sql.
-- =============================================================================

do $$
begin
  if to_regprocedure('public.billing_mine(uuid)') is null then
    raise exception 'The ledger (20261211000100_billing.sql) is not applied.';
  end if;
  if current_user in ('anon', 'authenticated') then
    raise exception 'Run this migration from the SQL editor, not as an API role.';
  end if;
end $$;

create table if not exists billing_drafts (
  id          uuid primary key default gen_random_uuid(),
  issuer_id   uuid not null references billing_issuers(id) on delete restrict,
  -- Who prepared it. Whoever it was, the issuer's own account approves it.
  origin      text not null default 'portal' check (origin in ('portal', 'jarvis', 'connector')),
  -- normalizeDoc()'s output: kind, buyer, items with their amounts, totals, link.
  doc         jsonb not null check (jsonb_typeof(doc) = 'object'),
  -- sha256 of (issuer, doc): what the person was shown is what is issued.
  hash        text not null check (hash ~ '^[0-9a-f]{64}$'),
  state       text not null default 'draft' check (state in ('draft', 'issuing', 'issued', 'failed', 'unknown')),
  attempts    smallint not null default 0 check (attempts >= 0),
  -- Once issued:
  number      text check (number is null or length(number) between 1 and 60),
  invoice_id  uuid references billing_invoices(id) on delete set null,
  issued_at   timestamptz,
  -- Why it failed, or why its outcome is not known.
  error       text check (error is null or length(error) <= 300),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint billing_drafts_issued_shape check ((state = 'issued') = (number is not null))
);
create index if not exists billing_drafts_issuer_idx on billing_drafts (issuer_id, state, updated_at desc);

comment on table billing_drafts is
  'Documents prepared for issuing, and what became of them. Read by the issuer''s own account; written by the server only.';

drop trigger if exists billing_drafts_updated_at on billing_drafts;
create trigger billing_drafts_updated_at before update on billing_drafts
  for each row execute function set_updated_at();

-- What was sent stays what was sent, for every role — the server included:
--   * the content changes only while nothing is in flight (draft / failed);
--   * an issued row keeps its number and is never removed;
--   * a row in flight, or one whose outcome is not known, is not removed.
create or replace function billing_draft_guard() returns trigger
  language plpgsql security invoker set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.state not in ('draft', 'failed') then
      raise exception 'stratos:billing_draft_kept' using errcode = 'P0001',
        hint = 'An issued document, or one whose outcome is not known yet, stays on record.';
    end if;
    return old;
  end if;
  if (new.doc is distinct from old.doc or new.hash is distinct from old.hash or new.issuer_id is distinct from old.issuer_id)
     and old.state not in ('draft', 'failed') then
    raise exception 'stratos:billing_draft_sent' using errcode = 'P0001',
      hint = 'This document has been sent to Számlázz.hu; its content no longer changes.';
  end if;
  if old.state = 'issued' and (new.state <> 'issued' or new.number is distinct from old.number) then
    raise exception 'stratos:billing_draft_issued' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists billing_drafts_guard on billing_drafts;
create trigger billing_drafts_guard before update or delete on billing_drafts
  for each row execute function billing_draft_guard();


-- ###########################################################################
-- ROW SECURITY AND GRANTS
-- ###########################################################################

alter table billing_drafts enable row level security;
alter table billing_drafts force  row level security;

drop policy if exists billing_drafts_own_read on billing_drafts;
create policy billing_drafts_own_read on billing_drafts for select to authenticated
  using (billing_mine(issuer_id));

do $$
begin
  revoke all on table billing_drafts from public;
  revoke all on function billing_draft_guard() from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table billing_drafts from anon;
    revoke all on function billing_draft_guard() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table billing_drafts from authenticated;
    grant select on table billing_drafts to authenticated;
    revoke all on function billing_draft_guard() from authenticated;
  end if;
end $$;
