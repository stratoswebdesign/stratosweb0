-- =============================================================================
-- Számlázz.hu, phase 2: invoices meet the projects (supabase/BILLING.md)
--
-- The ledger stays the issuer's own. What crosses over is exactly what others
-- already see today:
--
--   1. the link        the issuer's owner — when they are also the portal owner
--                      (or a delegate) and so see the projects — ties an
--                      invoice to a project and, optionally, to one of its
--                      instalments. Three columns, granted to that update only;
--                      the rules run with the CALLER's rights, so a project
--                      they cannot see is "not found"
--   2. the mirror      a linked invoice's payments appear in the project's
--                      payment schedule as payments of origin 'szamlazz', with
--                      the day they arrived; a reversed invoice's disappear.
--                      Kept in step on every read of the invoice; the
--                      instalment is marked invoiced on the invoice's date.
--                      Nobody edits or removes a mirrored payment through the
--                      API — it is changed in Számlázz.hu
--   3. the client      client_portal_invoices(): the invoices of the caller's
--                      CURRENT projects — number, dates, amount, state. Not
--                      the buyer data, the items or anything of other invoices.
--                      The PDF comes through /api/szamlazz (op 'client_pdf'),
--                      which asks this function first
--
-- Run after 20261211000100_billing.sql. Re-runnable.
-- =============================================================================

do $$
begin
  if to_regclass('public.billing_invoices') is null then
    raise exception 'The ledger (20261211000100_billing.sql) is not applied.';
  end if;
  if to_regprocedure('public.client_has_project(uuid)') is null then
    raise exception 'The client portal (20261001000100) is not applied.';
  end if;
  if current_user in ('anon', 'authenticated') then
    raise exception 'Run this migration from the SQL editor, not as an API role.';
  end if;
end $$;


-- ###########################################################################
-- 1. THE LINK
-- ###########################################################################

alter table billing_invoices add column if not exists project_id uuid references projects(id) on delete set null;
alter table billing_invoices add column if not exists instalment_id uuid;
alter table billing_invoices add column if not exists client_visible boolean not null default true;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_invoices_instalment_fk') then
    alter table billing_invoices add constraint billing_invoices_instalment_fk
      foreign key (instalment_id, project_id) references project_instalments (id, project_id) on delete set null (instalment_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_invoices_instalment_needs_project') then
    alter table billing_invoices add constraint billing_invoices_instalment_needs_project
      check (instalment_id is null or project_id is not null);
  end if;
end $$;
create index if not exists billing_invoices_project_idx on billing_invoices (project_id) where project_id is not null;

-- With the caller's rights: the projects are the owner's (RLS), so the
-- caller sees the project or gets "not found". The server's own reads of an
-- invoice never change the link, so they skip all of this.
create or replace function billing_invoice_link_rules() returns trigger
  language plpgsql security invoker set search_path = public
as $$
declare
  p record;
begin
  if new.project_id is not distinct from old.project_id and new.instalment_id is not distinct from old.instalment_id then
    return new;
  end if;
  if new.project_id is null then
    new.instalment_id := null;
    new.organization_id := null;
    return new;
  end if;
  if new.kind not in ('invoice', 'advance', 'final', 'corrective') then
    -- A pro forma's payment reappears on the invoice issued from it; linking
    -- both would count the money twice. A storno follows its original.
    raise exception 'stratos:billing_link_kind' using errcode = 'P0001',
      hint = 'Only invoices (advance, final, corrective included) are linked to a project.';
  end if;
  select id, currency, program, organization_id into p from projects where id = new.project_id;
  if p.id is null then
    raise exception 'stratos:billing_link_project' using errcode = 'P0001';
  end if;
  if p.program = 'impact' then
    raise exception 'stratos:payment_impact_free' using errcode = 'P0001';
  end if;
  if new.instalment_id is not null and p.currency is distinct from new.currency then
    raise exception 'stratos:billing_link_currency' using errcode = 'P0001',
      hint = 'The invoice and the project are in different currencies; its payments cannot go into this schedule.';
  end if;
  new.organization_id := p.organization_id;
  return new;
end $$;

drop trigger if exists billing_invoices_link_rules on billing_invoices;
create trigger billing_invoices_link_rules before update on billing_invoices
  for each row execute function billing_invoice_link_rules();


-- ###########################################################################
-- 2. THE MIRROR
-- ###########################################################################

alter table project_payments add column if not exists billing_invoice_id uuid references billing_invoices(id) on delete set null;
create index if not exists project_payments_billing_idx on project_payments (billing_invoice_id) where billing_invoice_id is not null;
alter table project_payments drop constraint if exists project_payments_origin_check;
alter table project_payments add constraint project_payments_origin_check check (origin in ('manual', 'legacy', 'szamlazz'));
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_payments_szamlazz_shape') then
    alter table project_payments add constraint project_payments_szamlazz_shape
      -- A payment that names an invoice is a mirrored one. (A mirrored payment
      -- whose invoice row is gone keeps its origin, with no invoice.)
      check (billing_invoice_id is null or origin = 'szamlazz');
  end if;
end $$;

-- A mirrored payment belongs to Számlázz.hu: no API caller writes, changes or
-- removes one. (The mirror below runs as the definer, not as an API role.)
create or replace function project_payment_szamlazz_guard() returns trigger
  language plpgsql security invoker set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if (tg_op in ('UPDATE', 'DELETE') and old.origin = 'szamlazz')
       or (tg_op in ('INSERT', 'UPDATE') and (new.origin = 'szamlazz' or new.billing_invoice_id is not null)) then
      raise exception 'stratos:payment_from_szamlazz' using errcode = 'P0001',
        hint = 'This payment comes from Számlázz.hu. Change it there; it follows within minutes.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists project_payments_szamlazz_guard on project_payments;
create trigger project_payments_szamlazz_guard before insert or update or delete on project_payments
  for each row execute function project_payment_szamlazz_guard();

-- The invoice's payments as the schedule should hold them, compared with what
-- it holds; rewritten only when they differ (each write is in the activity log).
create or replace function billing_invoice_mirror() returns trigger
  language plpgsql security definer set search_path = public
as $$
declare
  want jsonb;
  have jsonb;
begin
  if new.instalment_id is not null and not new.cancelled and new.kind in ('invoice', 'advance', 'final', 'corrective') then
    select coalesce(jsonb_agg(jsonb_build_object('i', new.instalment_id, 'd', x.paid_on, 'a', x.amount) order by x.position), '[]'::jsonb)
      into want
      from billing_invoice_payments x
     where x.invoice_id = new.id and x.amount > 0 and x.paid_on <= portal_today();
  else
    want := '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('i', y.instalment_id, 'd', y.paid_on, 'a', y.amount) order by y.paid_on, y.created_at, y.id), '[]'::jsonb)
    into have
    from project_payments y where y.billing_invoice_id = new.id;

  if want is distinct from have then
    delete from project_payments where billing_invoice_id = new.id;
    insert into project_payments (instalment_id, project_id, amount, paid_on, note, origin, billing_invoice_id, created_by)
    select new.instalment_id, new.project_id, (e->>'a')::numeric, (e->>'d')::date,
           'Számlázz.hu · ' || new.number, 'szamlazz', new.id, null
      from jsonb_array_elements(want) e;
  end if;

  -- Linked to an instalment: that instalment is invoiced, on the invoice's date.
  if new.instalment_id is not null and not new.cancelled
     and (tg_op = 'INSERT' or new.instalment_id is distinct from old.instalment_id) then
    update project_instalments set invoiced = true, invoiced_on = coalesce(invoiced_on, new.issued_on)
     where id = new.instalment_id and not invoiced;
  end if;
  return null;
end $$;

drop trigger if exists billing_invoices_mirror on billing_invoices;
create trigger billing_invoices_mirror after update of paid, paid_on, cancelled, project_id, instalment_id on billing_invoices
  for each row execute function billing_invoice_mirror();


-- A payment dated ahead is not in the schedule until its day (a payment is
-- recorded on the day it arrived). The scheduled sync calls this so that it
-- enters on that day without a new read of the invoice. Server key only, and
-- with the CALLER's rights: no definer function reads the payment schedule
-- (payment-schedule-verify.sql). It only touches the invoice; the trigger
-- above does the rest.
create or replace function billing_mirror_due() returns integer
  language plpgsql security invoker set search_path = public
as $$
declare n integer;
begin
  update billing_invoices b set paid = b.paid
   where b.instalment_id is not null and not b.cancelled
     and (select count(*) from billing_invoice_payments x where x.invoice_id = b.id and x.amount > 0 and x.paid_on <= portal_today())
         <> (select count(*) from project_payments y where y.billing_invoice_id = b.id);
  get diagnostics n = row_count;
  return n;
end $$;


-- ###########################################################################
-- 3. THE CLIENT
-- ###########################################################################
-- No project row is read here (the rule "no API-reachable definer reads
-- projects" stands): the client's own project list names the projects.

create or replace function client_portal_invoices()
returns table (invoice_id uuid, project_id uuid, number text, issued_on date, due_on date,
               currency text, gross numeric, paid numeric, paid_on date, state text)
  language sql stable security definer set search_path = public
as $$
  select b.id, b.project_id, b.number, b.issued_on, b.due_on, b.currency, b.gross, b.paid, b.paid_on, billing_state(b)
  from billing_invoices b
  where b.project_id is not null and b.client_visible and not b.test
    and b.kind in ('invoice', 'advance', 'final', 'corrective', 'storno')
    and client_has_project(b.project_id)
  order by b.issued_on desc, b.number desc
$$;

comment on function client_portal_invoices is
  'The invoices linked to the caller''s CURRENT projects: number, dates, amounts, state. Client accounts only.';

-- A storno follows its original into the project (and so to the client).
create or replace function billing_storno_follows() returns trigger
  language plpgsql security definer set search_path = public
as $$
begin
  if new.kind = 'storno' and new.ref_number is not null and new.project_id is null then
    select o.project_id, o.organization_id into new.project_id, new.organization_id
      from billing_invoices o where o.issuer_id = new.issuer_id and o.number = new.ref_number;
  end if;
  return new;
end $$;

drop trigger if exists billing_invoices_storno_follows on billing_invoices;
create trigger billing_invoices_storno_follows before insert on billing_invoices
  for each row execute function billing_storno_follows();


-- ###########################################################################
-- ACCESS
-- ###########################################################################

drop policy if exists billing_invoices_own_link on billing_invoices;
create policy billing_invoices_own_link on billing_invoices for update to authenticated
  using (billing_mine(issuer_id) and (select is_owner()))
  with check (billing_mine(issuer_id) and (select is_owner()));

do $$
declare f text;
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant update (project_id, instalment_id, client_visible) on billing_invoices to authenticated';
  end if;
  foreach f in array array['billing_invoice_link_rules()', 'billing_invoice_mirror()', 'project_payment_szamlazz_guard()', 'billing_storno_follows()', 'billing_mirror_due()'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function billing_mirror_due() to service_role';
  end if;
  execute 'revoke all on function client_portal_invoices() from public';
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function client_portal_invoices() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function client_portal_invoices() to authenticated';
  end if;
end $$;
