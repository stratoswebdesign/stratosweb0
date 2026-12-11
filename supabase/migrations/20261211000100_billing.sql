-- =============================================================================
-- Stratos — Számlázz.hu, phase 1: the invoicing ledger (supabase/BILLING.md)
--
-- Owner decisions of 2026-12-11:
--
--   * Invoicing data is the ISSUER'S OWNER'S ALONE. Not `is_owner()`: that one
--     also admits the named owner delegates (20261003000100), and they must
--     not see these figures. Every row here belongs to an issuer, every issuer
--     to ONE account (`owner_id`), and only that account — while it is still
--     an admin — reads it. Nobody writes the ledger through the API: the
--     server (netlify/functions/szamlazz*.mjs) fills it from Számlázz.hu.
--   * Several issuers by design (the owner's EV now; later a second company
--     and a Kft), each with its own Számla Agent key and VAT status.
--   * The Agent API cannot list invoices, so the server walks each invoice
--     number series (PREFIX-YEAR-N) and keeps probing for the next number;
--     Számlázz.hu's payment notice (IPN) refreshes an invoice when its paid
--     amount changes.
--
--   1. billing_issuers          who issues: name, VAT status, number prefixes
--   2. billing_issuer_keys      the Agent key, SEALED (AES-256-GCM, server key);
--                               no API role reaches this table at all
--   3. billing_series           how far each PREFIX-YEAR series has been read
--   4. billing_invoices         one row per Számlázz.hu document, as it last read
--      billing_invoice_payments  its credit entries (replaced on every read)
--   5. billing_store_invoice()  the server's one write path, atomic
--   6. billing_invoice_overview state (open / partial / paid / overdue /
--                               cancelled), days to pay, days overdue
--
-- Phase 2 links paid invoices to the project payment schedule (which the
-- delegates and the client see); nothing here touches it yet.
--
-- Run after 20261019000300_jarvis.sql. Re-runnable. Undo:
-- supabase/checks/billing-rollback.sql.
-- =============================================================================

do $$
begin
  if to_regprocedure('public.portal_today()') is null then
    raise exception 'The payment schedule (20261002000100) is not applied.';
  end if;
  if current_user in ('anon', 'authenticated') then
    raise exception 'Run this migration from the SQL editor, not as an API role.';
  end if;
end $$;


-- ###########################################################################
-- 1. ISSUERS
-- ###########################################################################

-- PREFIX of an invoice number "PREFIX-YEAR-N", as Számlázz.hu numbers them:
-- letters and digits in dash-separated parts ("E-STRAT", "STR").
create or replace function billing_prefix_ok(p text) returns boolean
  language sql immutable set search_path = public
as $$ select p ~ '^[A-Za-z0-9]{1,12}(-[A-Za-z0-9]{1,12}){0,3}$' and length(p) <= 30 $$;

create or replace function billing_prefixes_ok(ps text[]) returns boolean
  language sql immutable set search_path = public
as $$
  select coalesce(cardinality(ps), 0) <= 10
     and not exists (select 1 from unnest(ps) p where p is null or not billing_prefix_ok(p))
     and (select count(*) = count(distinct upper(p)) from unnest(ps) p)
$$;

create table if not exists billing_issuers (
  id           uuid primary key default gen_random_uuid(),
  -- The ONE account that sees this issuer's invoices. Set to the creator,
  -- never changeable through the API.
  owner_id     uuid not null default auth.uid() references profiles(id) on delete restrict,
  name         text not null check (length(btrim(name)) between 1 and 120),
  -- aam = alanyi adómentes (no VAT on the invoice); vat = áfakörös.
  vat_status   text not null default 'aam' check (vat_status in ('aam', 'vat')),
  prefixes     text[] not null default '{}' check (billing_prefixes_ok(prefixes)),
  -- The first year whose series the import reads.
  first_year   smallint not null default extract(year from portal_today())::smallint
               check (first_year between 2000 and 2100),
  -- Written by the server only (column grants below):
  tax_number   text check (tax_number is null or length(tax_number) <= 30),
  key_hint     text check (key_hint is null or length(key_hint) <= 8),
  connected_at timestamptz,
  synced_at    timestamptz,
  last_error   text check (last_error is null or length(last_error) <= 300),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists billing_issuers_owner_idx on billing_issuers (owner_id);

drop trigger if exists billing_issuers_updated_at on billing_issuers;
create trigger billing_issuers_updated_at before update on billing_issuers
  for each row execute function set_updated_at();

comment on table billing_issuers is
  'Invoice issuers (Számlázz.hu accounts). Visible to their owner_id account only — not to owner delegates.';

-- The one access rule of this file: the issuer's own account, while an admin.
-- SECURITY DEFINER so the policies below do not recurse through RLS.
create or replace function billing_mine(p_issuer uuid) returns boolean
  language sql stable security definer set search_path = public
as $$
  select auth.uid() is not null
     and is_admin()
     and exists (select 1 from billing_issuers i where i.id = p_issuer and i.owner_id = auth.uid())
$$;
comment on function billing_mine is
  'True when the caller is the issuer''s own account and still an admin. Delegates are NOT included.';


-- ###########################################################################
-- 2. KEYS — sealed, server only
-- ###########################################################################

create table if not exists billing_issuer_keys (
  issuer_id  uuid primary key references billing_issuers(id) on delete cascade,
  -- v1.<iv>.<tag>.<body>, AES-256-GCM with BILLING_TOKEN_KEY (szamlazz-lib.mjs).
  key_enc    text not null check (key_enc like 'v1.%' and length(key_enc) <= 600),
  set_by     uuid references profiles(id) on delete set null,
  set_at     timestamptz not null default now()
);
comment on table billing_issuer_keys is
  'Sealed Számla Agent keys. No policy and no grant: only the server key reaches it.';


-- ###########################################################################
-- 3. SERIES — how far each PREFIX-YEAR numbering has been read
-- ###########################################################################

create table if not exists billing_series (
  issuer_id  uuid not null references billing_issuers(id) on delete cascade,
  prefix     text not null check (billing_prefix_ok(prefix)),
  year       smallint not null check (year between 2000 and 2100),
  -- The highest N read so far (0 = none yet).
  last_n     integer not null default 0 check (last_n >= 0),
  -- A past year whose next number does not exist: never read again.
  complete   boolean not null default false,
  -- When the next number was last asked for and not found.
  probed_at  timestamptz,
  primary key (issuer_id, prefix, year)
);


-- ###########################################################################
-- 4. INVOICES AND THEIR PAYMENTS
-- ###########################################################################

create table if not exists billing_invoices (
  id              uuid primary key default gen_random_uuid(),
  issuer_id       uuid not null references billing_issuers(id) on delete restrict,
  number          text not null check (length(number) between 1 and 60),
  -- Számlázz.hu <tipus>: SZ invoice, ES advance, VS final, HS corrective,
  -- SS storno (reversal), JS credit, D pro forma, SL delivery note.
  kind            text not null check (kind in ('invoice', 'advance', 'final', 'corrective', 'storno', 'credit', 'proforma', 'delivery_note', 'other')),
  tipus           text check (tipus is null or length(tipus) <= 10),
  e_invoice       boolean not null default false,
  issued_on       date not null,
  fulfilled_on    date,
  due_on          date,
  payment_method  text check (payment_method is null or length(payment_method) <= 60),
  currency        text not null default 'HUF' check (currency ~ '^[A-Z]{3}$'),
  exchange_rate   numeric(14, 4),
  net             numeric(14, 2) not null,
  vat             numeric(14, 2) not null default 0,
  gross           numeric(14, 2) not null,
  -- Derived from the payments on every store (billing_store_invoice):
  paid            numeric(14, 2) not null default 0,
  -- The day the payments first covered the gross amount; null while not.
  paid_on         date,
  -- Reversed: Számlázz.hu's <sztornozott>, or a storno invoice naming it.
  cancelled       boolean not null default false,
  -- <hivszamlaszam>: the document this one refers to (a storno's original).
  ref_number      text check (ref_number is null or length(ref_number) <= 60),
  proforma_number text check (proforma_number is null or length(proforma_number) <= 60),
  order_number    text check (order_number is null or length(order_number) <= 100),
  buyer_name      text not null check (length(buyer_name) <= 300),
  buyer_tax_number text check (buyer_tax_number is null or length(buyer_tax_number) <= 30),
  buyer_email     text check (buyer_email is null or length(buyer_email) <= 320),
  buyer_address   text check (buyer_address is null or length(buyer_address) <= 400),
  buyer_ref       text check (buyer_ref is null or length(buyer_ref) <= 60),
  items           jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  note            text check (note is null or length(note) <= 4000),
  test            boolean not null default false,
  -- Phase 2: the client and the payment-schedule instalment it settles.
  organization_id uuid references organizations(id) on delete set null,
  source          text not null default 'import' check (source in ('import', 'ipn', 'portal')),
  fetched_at      timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (issuer_id, number)
);
create index if not exists billing_invoices_issued_idx on billing_invoices (issuer_id, issued_on desc);
create index if not exists billing_invoices_open_idx on billing_invoices (issuer_id, due_on) where paid_on is null and not cancelled;

drop trigger if exists billing_invoices_updated_at on billing_invoices;
create trigger billing_invoices_updated_at before update on billing_invoices
  for each row execute function set_updated_at();

create table if not exists billing_invoice_payments (
  id           uuid primary key default gen_random_uuid(),
  invoice_id   uuid not null references billing_invoices(id) on delete cascade,
  position     smallint not null,
  paid_on      date not null,
  method       text check (method is null or length(method) <= 60),
  amount       numeric(14, 2) not null,
  note         text check (note is null or length(note) <= 1000),
  bank_account text check (bank_account is null or length(bank_account) <= 60),
  unique (invoice_id, position)
);
create index if not exists billing_invoice_payments_day_idx on billing_invoice_payments (paid_on);

comment on table billing_invoices is
  'Számlázz.hu documents as last read. Written only by billing_store_invoice() (server). Visible to the issuer''s owner only.';


-- ###########################################################################
-- 5. THE SERVER'S WRITE PATH
-- ###########################################################################
-- `p_doc` is what szamlazz-lib.mjs → parseInvoice() makes of a query-XML
-- answer. Replaces the invoice's fields and ALL its payments with what
-- Számlázz.hu holds now: the IPN and every read send state, not events.

create or replace function billing_store_invoice(p_issuer uuid, p_doc jsonb, p_source text default 'import')
returns uuid
  language plpgsql security definer set search_path = public
as $$
declare
  v_id     uuid;
  v_kind   text;
  v_gross  numeric(14, 2);
  v_paid   numeric(14, 2);
  v_paidon date;
begin
  if not exists (select 1 from billing_issuers where id = p_issuer) then
    raise exception 'stratos:billing_unknown_issuer' using errcode = 'P0001';
  end if;
  if coalesce(p_doc->>'number', '') = '' or coalesce(p_doc->>'issued_on', '') = '' then
    raise exception 'stratos:billing_bad_document' using errcode = 'P0001';
  end if;
  v_kind := case p_doc->>'tipus'
    when 'SZ' then 'invoice' when 'ES' then 'advance' when 'VS' then 'final' when 'HS' then 'corrective'
    when 'SS' then 'storno'  when 'JS' then 'credit'  when 'D'  then 'proforma' when 'SL' then 'delivery_note'
    else 'other' end;
  v_gross := coalesce((p_doc#>>'{totals,gross}')::numeric, 0);

  insert into billing_invoices as b (
    issuer_id, number, kind, tipus, e_invoice, issued_on, fulfilled_on, due_on, payment_method, currency, exchange_rate,
    net, vat, gross, cancelled, ref_number, proforma_number, order_number,
    buyer_name, buyer_tax_number, buyer_email, buyer_address, buyer_ref, items, note, test, source, fetched_at)
  values (
    p_issuer, p_doc->>'number', v_kind, nullif(p_doc->>'tipus', ''), coalesce((p_doc->>'e_invoice')::boolean, false),
    (p_doc->>'issued_on')::date, nullif(p_doc->>'fulfilled_on', '')::date, nullif(p_doc->>'due_on', '')::date,
    nullif(p_doc->>'payment_method', ''), coalesce(nullif(p_doc->>'currency', ''), 'HUF'), nullif(p_doc->>'exchange_rate', '')::numeric,
    coalesce((p_doc#>>'{totals,net}')::numeric, 0), coalesce((p_doc#>>'{totals,vat}')::numeric, 0), v_gross,
    coalesce((p_doc->>'cancelled')::boolean, false),
    nullif(p_doc->>'ref_number', ''), nullif(p_doc->>'proforma_number', ''), nullif(p_doc->>'order_number', ''),
    coalesce(p_doc#>>'{buyer,name}', ''), nullif(p_doc#>>'{buyer,tax_number}', ''), nullif(p_doc#>>'{buyer,email}', ''),
    nullif(p_doc#>>'{buyer,address}', ''), nullif(p_doc#>>'{buyer,ref}', ''),
    coalesce(p_doc->'items', '[]'::jsonb), nullif(p_doc->>'note', ''), coalesce((p_doc->>'test')::boolean, false),
    p_source, now())
  on conflict (issuer_id, number) do update set
    kind = excluded.kind, tipus = excluded.tipus, e_invoice = excluded.e_invoice, issued_on = excluded.issued_on,
    fulfilled_on = excluded.fulfilled_on, due_on = excluded.due_on, payment_method = excluded.payment_method,
    currency = excluded.currency, exchange_rate = excluded.exchange_rate, net = excluded.net, vat = excluded.vat,
    gross = excluded.gross,
    -- Once reversed, stays reversed: the original's own flag may lag the storno.
    cancelled = b.cancelled or excluded.cancelled,
    ref_number = excluded.ref_number, proforma_number = excluded.proforma_number, order_number = excluded.order_number,
    buyer_name = excluded.buyer_name, buyer_tax_number = excluded.buyer_tax_number, buyer_email = excluded.buyer_email,
    buyer_address = excluded.buyer_address, buyer_ref = excluded.buyer_ref, items = excluded.items, note = excluded.note,
    test = excluded.test, fetched_at = now()
    -- `source` keeps how the invoice first arrived.
  returning id into v_id;

  delete from billing_invoice_payments where invoice_id = v_id;
  insert into billing_invoice_payments (invoice_id, position, paid_on, method, amount, note, bank_account)
  select v_id, (row_number() over (order by (e->>'paid_on')::date, ord))::smallint,
         (e->>'paid_on')::date, nullif(e->>'method', ''), (e->>'amount')::numeric(14, 2),
         nullif(e->>'note', ''), nullif(e->>'bank_account', '')
    from jsonb_array_elements(coalesce(p_doc->'payments', '[]'::jsonb)) with ordinality as x(e, ord)
   where coalesce(e->>'paid_on', '') <> '' and coalesce((e->>'amount')::numeric, 0) <> 0;

  -- Paid, and since when: the day the running total first reached the gross.
  select coalesce(sum(amount), 0) into v_paid from billing_invoice_payments where invoice_id = v_id;
  select min(paid_on) into v_paidon from (
    select paid_on, sum(amount) over (order by position) as running
      from billing_invoice_payments where invoice_id = v_id
  ) r where v_gross > 0 and r.running >= v_gross;
  update billing_invoices set paid = v_paid, paid_on = v_paidon where id = v_id;

  -- A storno names its original: that one is reversed from now on.
  if v_kind = 'storno' and coalesce(p_doc->>'ref_number', '') <> '' then
    update billing_invoices set cancelled = true
     where issuer_id = p_issuer and number = p_doc->>'ref_number' and not cancelled;
  end if;
  return v_id;
end $$;

comment on function billing_store_invoice is
  'Server only. Upserts one Számlázz.hu document and replaces its payments; derives paid / paid_on.';


-- ###########################################################################
-- 6. THE OVERVIEW
-- ###########################################################################
-- security_invoker: the caller's RLS applies, so it shows the issuer's owner
-- their own invoices and everyone else nothing.

drop view if exists billing_invoice_overview;
create view billing_invoice_overview with (security_invoker = true) as
select b.*,
  case
    when b.cancelled or b.kind = 'storno'             then 'cancelled'
    when b.kind in ('proforma', 'delivery_note')       then 'document'
    when b.gross <= 0                                  then 'settled'
    when b.paid_on is not null                         then 'paid'
    when b.due_on is not null and b.due_on < portal_today() then 'overdue'
    when b.paid > 0                                    then 'partial'
    else 'open'
  end as state,
  greatest(b.gross - b.paid, 0)::numeric(14, 2) as outstanding,
  case when b.paid_on is not null then b.paid_on - b.issued_on end as days_to_pay,
  case when b.paid_on is not null and b.due_on is not null then b.paid_on - b.due_on end as days_late,
  case when b.paid_on is null and not b.cancelled and b.due_on < portal_today() then portal_today() - b.due_on end as days_overdue
from billing_invoices b;

comment on view billing_invoice_overview is
  'billing_invoices with state (open/partial/paid/overdue/cancelled/settled/document), outstanding and day counts. Caller''s RLS.';


-- ###########################################################################
-- ROW SECURITY AND GRANTS
-- ###########################################################################

alter table billing_issuers          enable row level security;
alter table billing_issuers          force  row level security;
alter table billing_issuer_keys      enable row level security;
alter table billing_issuer_keys      force  row level security;
alter table billing_series           enable row level security;
alter table billing_series           force  row level security;
alter table billing_invoices         enable row level security;
alter table billing_invoices         force  row level security;
alter table billing_invoice_payments enable row level security;
alter table billing_invoice_payments force  row level security;

drop policy if exists billing_issuers_own_read on billing_issuers;
create policy billing_issuers_own_read on billing_issuers for select to authenticated
  using (owner_id = (select auth.uid()) and (select is_admin()));
drop policy if exists billing_issuers_own_insert on billing_issuers;
create policy billing_issuers_own_insert on billing_issuers for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select is_admin()));
drop policy if exists billing_issuers_own_update on billing_issuers;
create policy billing_issuers_own_update on billing_issuers for update to authenticated
  using (owner_id = (select auth.uid()) and (select is_admin()))
  with check (owner_id = (select auth.uid()));

drop policy if exists billing_series_own_read on billing_series;
create policy billing_series_own_read on billing_series for select to authenticated
  using (billing_mine(issuer_id));
drop policy if exists billing_invoices_own_read on billing_invoices;
create policy billing_invoices_own_read on billing_invoices for select to authenticated
  using (billing_mine(issuer_id));
drop policy if exists billing_invoice_payments_own_read on billing_invoice_payments;
create policy billing_invoice_payments_own_read on billing_invoice_payments for select to authenticated
  using (exists (select 1 from billing_invoices b where b.id = invoice_id and billing_mine(b.issuer_id)));
-- billing_issuer_keys: no policy at all.

do $$
declare
  t text := 'billing_issuers, billing_issuer_keys, billing_series, billing_invoices, billing_invoice_payments, billing_invoice_overview';
  f text;
begin
  execute format('revoke all on table %s from public', t);
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute format('revoke all on table %s from anon', t);
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute format('revoke all on table %s from authenticated', t);
    execute 'grant select on table billing_issuers, billing_series, billing_invoices, billing_invoice_payments,
               billing_invoice_overview to authenticated';
    execute 'grant insert (name, vat_status, prefixes, first_year), update (name, vat_status, prefixes, first_year)
               on billing_issuers to authenticated';
  end if;

  -- The server's write path: not for the browser.
  foreach f in array array['billing_store_invoice(uuid, jsonb, text)'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f);
    end if;
  end loop;
end $$;
