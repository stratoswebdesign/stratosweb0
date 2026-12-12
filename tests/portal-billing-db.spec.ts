import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

/**
 * Számlázz.hu phase 1 — the invoicing ledger (20261211000100_billing.sql)
 * against a real Postgres (PGlite). The point of the file: the issuer's own
 * account reads its invoices, and NOBODY else does — not the owner's named
 * delegate, who otherwise has the owner's rights, not another admin, not a
 * team member, not a client, not anon. Nobody writes them through the API.
 */

test.describe.configure({ mode: 'serial' });

const ROOT = process.cwd();
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const BILLING = '20261211000100_billing.sql';
const read = (f: string) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const U = { owner: id(1), delegate: id(2), admin: id(3), team: id(5), client: id(6) } as const;
type Who = keyof typeof U | 'anon';

const STANDIN = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub', '')::uuid
  $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables    to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  create schema storage;
  create table storage.buckets (
    id text primary key, name text not null, owner uuid, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[],
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
    name text not null, owner uuid, metadata jsonb, created_at timestamptz default now(),
    unique (bucket_id, name));
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated;
  grant select, insert, update, delete on storage.objects to anon, authenticated;
  grant select on storage.buckets to anon, authenticated;
`;

async function as(db: PGlite, who: Who, sql: string, params: unknown[] = []) {
  const claims = JSON.stringify(who === 'anon' ? { role: 'anon' } : { sub: U[who], role: 'authenticated' });
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  await db.exec(`set role ${who === 'anon' ? 'anon' : 'authenticated'}`);
  try {
    const r = await db.query<Record<string, unknown>>(sql, params);
    return { rows: r.rows, affected: r.affectedRows ?? 0, error: null as null | string };
  } catch (e) {
    return { rows: [], affected: 0, error: (e as Error).message };
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', '{}', false)`);
  }
}
const ok = async (db: PGlite, who: Who, sql: string, params: unknown[] = []) => {
  const r = await as(db, who, sql, params);
  if (r.error) throw new Error(`${who}: ${r.error}`);
  return r.rows;
};
/** The server key: no JWT, no RLS (netlify/functions/szamlazz*.mjs). */
const server = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Record<string, unknown>>(sql, params)).rows;

const doc = (over: Record<string, unknown> = {}) => ({
  number: 'E-STR-2026-1', tipus: 'SZ', e_invoice: true, issued_on: '2026-03-02', fulfilled_on: '2026-03-02', due_on: '2026-03-10',
  payment_method: 'átutalás', currency: 'HUF', cancelled: false,
  buyer: { name: 'Kiss Kft.', tax_number: '12345678-2-42', email: 'kiss@example.invalid', address: '1111 Budapest, Fő u. 1.' },
  totals: { net: 300000, vat: 0, gross: 300000 },
  items: [{ name: 'Weboldal', qty: 1, unit: 'db', unit_price: 300000, vat_rate: 'AAM', net: 300000, vat: 0, gross: 300000 }],
  payments: [],
  ...over,
});

let db: PGlite;
let issuer = '';

test.beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(STANDIN);
  const files = fs.readdirSync(MIGRATIONS).filter((f) => /^\d+_[a-z_]+\.sql$/.test(f)).sort();
  expect(files).toContain(BILLING);
  for (const file of files.filter((f) => f <= '20260928000200_owner_tracker.sql')) await db.exec(read(file));
  await db.exec(`
    insert into auth.users (id, email) values ('${U.owner}', 'owner@example.invalid'), ('${U.delegate}', 'delegate@example.invalid'),
      ('${U.admin}', 'admin@example.invalid'), ('${U.team}', 'team@example.invalid'), ('${U.client}', 'client@a.example');
    update profiles set role = 'super_admin' where id = '${U.owner}';
    update profiles set role = 'admin' where id in ('${U.delegate}', '${U.admin}');
    update profiles set role = 'team_member' where id = '${U.team}';
  `);
  await db.query(`select portal_set_owner('owner@example.invalid')`);
  for (const file of files.filter((f) => f > '20260928000200_owner_tracker.sql')) {
    await db.exec(read(file));
    if (file === '20261003000100_owner_delegates.sql') await db.query(`select portal_add_delegate('delegate@example.invalid')`);
  }
});

test('the owner creates their issuer; it is theirs, by construction', async () => {
  const [row] = await ok(db, 'owner', `insert into billing_issuers (name, vat_status, prefixes, first_year)
                                         values ('Lukács Artúr EV', 'aam', '{E-STR}', 2025) returning *`);
  issuer = row.id as string;
  expect(row.owner_id).toBe(U.owner);
  // The delegate really has the owner's rights elsewhere — that is the point.
  expect((await ok(db, 'delegate', `select is_owner() as o`))[0].o).toBe(true);

  // Nobody makes an issuer in someone else's name, or hands one over.
  expect((await as(db, 'delegate', `insert into billing_issuers (owner_id, name) values ($1, 'x')`, [U.owner])).error).toContain('permission');
  expect((await as(db, 'owner', `update billing_issuers set owner_id = $1`, [U.delegate])).error).toContain('permission');
  // The server's columns are the server's.
  for (const col of ['tax_number', 'key_hint', 'connected_at', 'synced_at', 'last_error']) {
    expect((await as(db, 'owner', `update billing_issuers set ${col} = null`)).error, col).toContain('permission');
  }
  // Clients and team members make none.
  for (const who of ['team', 'client', 'anon'] as const) {
    expect((await as(db, who, `insert into billing_issuers (name) values ('x')`)).error, who).not.toBeNull();
  }
  // Prefixes are PREFIX parts only, no duplicates.
  expect((await as(db, 'owner', `update billing_issuers set prefixes = '{E-STR-2026}'`)).affected).toBe(1);
  expect((await as(db, 'owner', `update billing_issuers set prefixes = '{"E STR"}'`)).error).toContain('check');
  expect((await as(db, 'owner', `update billing_issuers set prefixes = '{E-STR,e-str}'`)).error).toContain('check');
  await ok(db, 'owner', `update billing_issuers set prefixes = '{E-STR}'`);
});

test('the sealed key is out of every API role\'s reach, the owner\'s included', async () => {
  await server(db, `insert into billing_issuer_keys (issuer_id, key_enc) values ($1, 'v1.a.b.c')`, [issuer]);
  for (const who of ['owner', 'delegate', 'admin', 'team', 'client', 'anon'] as const) {
    expect((await as(db, who, `select * from billing_issuer_keys`)).error, who).toContain('permission');
    expect((await as(db, who, `insert into billing_issuer_keys (issuer_id, key_enc) values ($1, 'v1.x')`, [issuer])).error, who).toContain('permission');
  }
});

test('the server stores an invoice; payments derive paid and the day it was paid', async () => {
  const [{ billing_store_invoice: inv }] = await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({
    payments: [
      { paid_on: '2026-03-12', method: 'átutalás', amount: 100000 },
      { paid_on: '2026-03-05', method: 'átutalás', amount: 100000 },
    ],
  }))]);
  let [b] = await server(db, `select * from (select b.*, billing_state(b) as state, greatest(b.gross - b.paid, 0) as outstanding,
           b.paid_on - b.issued_on as days_to_pay, b.paid_on - b.due_on as days_late from billing_invoices b) o where id = $1`, [inv]);
  expect(Number(b.paid)).toBe(200000);
  expect(b.paid_on).toBeNull();
  expect(b.kind).toBe('invoice');
  expect(['partial', 'overdue']).toContain(b.state); // due 2026-03-10: in the past by now
  expect(Number(b.outstanding)).toBe(100000);

  // State, not events: a later read replaces the payments wholesale.
  await server(db, `select billing_store_invoice($1, $2::jsonb, 'ipn')`, [issuer, JSON.stringify(doc({
    payments: [
      { paid_on: '2026-03-05', method: 'átutalás', amount: 100000 },
      { paid_on: '2026-03-12', method: 'átutalás', amount: 100000 },
      { paid_on: '2026-03-20', method: 'készpénz', amount: 100000 },
    ],
  }))]);
  [b] = await server(db, `select * from (select b.*, billing_state(b) as state, greatest(b.gross - b.paid, 0) as outstanding,
           b.paid_on - b.issued_on as days_to_pay, b.paid_on - b.due_on as days_late from billing_invoices b) o where id = $1`, [inv]);
  expect(Number(b.paid)).toBe(300000);
  expect(b.state).toBe('paid');
  expect(new Date(b.paid_on as string).toISOString().slice(0, 10)).toBe('2026-03-20');
  expect(b.days_to_pay).toBe(18);
  expect(b.days_late).toBe(10);
  expect(b.source).toBe('import'); // how it first arrived
  expect((await server(db, `select count(*)::int as n from billing_invoice_payments where invoice_id = $1`, [inv]))[0].n).toBe(3);
});

test('a storno reverses its original', async () => {
  await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ number: 'E-STR-2026-2', due_on: '2026-04-01' }))]);
  await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({
    number: 'E-STR-2026-3', tipus: 'SS', ref_number: 'E-STR-2026-2', totals: { net: -300000, vat: 0, gross: -300000 },
  }))]);
  const rows = await server(db, `select number, billing_state(b) as state from billing_invoices b where number in ('E-STR-2026-2', 'E-STR-2026-3') order by number`);
  expect(rows.map((r) => r.state)).toEqual(['cancelled', 'cancelled']);
  // A later read of the original without the flag does not undo it.
  await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ number: 'E-STR-2026-2', cancelled: false }))]);
  expect((await server(db, `select cancelled from billing_invoices where number = 'E-STR-2026-2'`))[0].cancelled).toBe(true);
});

test('the issuer\'s own account reads it all; nobody else reads anything', async () => {
  expect((await ok(db, 'owner', `select number from billing_invoices order by number`)).map((r) => r.number))
    .toEqual(['E-STR-2026-1', 'E-STR-2026-2', 'E-STR-2026-3']);
  expect((await ok(db, 'owner', `select count(*)::int as n from billing_invoice_payments`))[0].n).toBe(3);
  expect((await ok(db, 'owner', `select count(*)::int as n from billing_invoices b where billing_state(b) is not null`))[0].n).toBe(3);
  expect((await ok(db, 'owner', `select count(*)::int as n from billing_issuers`))[0].n).toBe(1);

  for (const who of ['delegate', 'admin', 'team', 'client'] as const) {
    for (const t of ['billing_issuers', 'billing_series', 'billing_invoices', 'billing_invoice_payments']) {
      const r = await as(db, who, `select * from ${t}`);
      expect(r.error === null ? r.rows : [], `${who} ${t}`).toEqual([]);
    }
  }
  for (const t of ['billing_issuers', 'billing_invoices', 'billing_invoice_payments']) {
    expect((await as(db, 'anon', `select * from ${t}`)).error, t).toContain('permission');
  }
});

test('nobody writes the ledger through the API — the owner neither', async () => {
  for (const who of ['owner', 'delegate', 'admin'] as const) {
    expect((await as(db, who, `update billing_invoices set paid = 0`)).error, who).toContain('permission');
    expect((await as(db, who, `delete from billing_invoices`)).error, who).toContain('permission');
    expect((await as(db, who, `insert into billing_invoice_payments (invoice_id, position, paid_on, amount) select id, 9, '2026-01-01', 1 from billing_invoices limit 1`)).error, who).toContain('permission');
    expect((await as(db, who, `insert into billing_series (issuer_id, prefix, year) values ($1, 'X', 2026)`, [issuer])).error, who).toContain('permission');
    expect((await as(db, who, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ number: 'E-STR-2026-9' }))])).error, who).toContain('permission');
    expect((await as(db, who, `delete from billing_issuers`)).error, who).toContain('permission');
  }
});

test('a demoted owner loses the ledger; restored, it is back', async () => {
  await server(db, `update profiles set role = 'team_member' where id = $1`, [U.owner]);
  expect(await ok(db, 'owner', `select number from billing_invoices`)).toEqual([]);
  expect(await ok(db, 'owner', `select id from billing_issuers`)).toEqual([]);
  await server(db, `update profiles set role = 'super_admin' where id = $1`, [U.owner]);
  expect((await ok(db, 'owner', `select number from billing_invoices`)).length).toBe(3);
});

test('a second issuer is its own account\'s alone — the owner does not see it either', async () => {
  const [row] = await ok(db, 'admin', `insert into billing_issuers (name, vat_status) values ('Másik Kft.', 'vat') returning id`);
  await server(db, `select billing_store_invoice($1, $2::jsonb)`, [row.id, JSON.stringify(doc({ number: 'M-2026-1' }))]);
  expect((await ok(db, 'admin', `select number from billing_invoices`)).map((r) => r.number)).toEqual(['M-2026-1']);
  expect((await ok(db, 'owner', `select number from billing_invoices order by number`)).map((r) => r.number))
    .toEqual(['E-STR-2026-1', 'E-STR-2026-2', 'E-STR-2026-3']);
  expect(await ok(db, 'delegate', `select number from billing_invoices`)).toEqual([]);
});

test('the store refuses an unknown issuer and a document without number or date', async () => {
  await expect(server(db, `select billing_store_invoice($1, $2::jsonb)`, [id(999), JSON.stringify(doc())])).rejects.toThrow('billing_unknown_issuer');
  await expect(server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ number: '' }))])).rejects.toThrow('billing_bad_document');
  await expect(server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ issued_on: null }))])).rejects.toThrow('billing_bad_document');
});

/* ======================================================= phase 2: projects */
// 20261212000100_billing_projects.sql: the link, the mirror into the payment
// schedule, the client's view. What crosses over is what the others already
// see today — a payment on an instalment — and nothing of the ledger itself.

const ORG = { a: id(201), b: id(202) };
const P = { a: id(301), b: id(302), eur: id(303) };
let i1 = '';
let i2 = '';
let inv1 = '';
const linkErr = async (who: Who, number: string, project: string | null, instalment: string | null) =>
  (await as(db, who, `update billing_invoices set project_id = $1, instalment_id = $2 where number = $3`, [project, instalment, number]));
const mirrored = async (project: string) =>
  server(db, `select amount::float as amount, paid_on::text as paid_on, note, origin from project_payments where project_id = $1 order by paid_on`, [project]);

test.describe('phase 2', () => {
  test.beforeAll(async () => {
    await server(db, `insert into organizations (id, name, slug, status) values ($1, 'Kiss Kft.', 'kiss', 'active'), ($2, 'Nagy Bt.', 'nagy', 'active')`, [ORG.a, ORG.b]);
    await server(db, `insert into projects (id, organization_id, name, slug, status, value, currency) values
      ($1, $4, 'Kiss weboldal', 'kiss-web', 'active', 600000, 'HUF'),
      ($2, $5, 'Nagy arculat', 'nagy-brand', 'active', 400000, 'HUF'),
      ($3, $4, 'Kiss EU', 'kiss-eu', 'active', 1000, 'EUR')`, [P.a, P.b, P.eur, ORG.a, ORG.b]);
    [{ id: i1 }, { id: i2 }] = (await ok(db, 'owner', `insert into project_instalments (project_id, label, amount, due_on) values
      ($1, 'Előleg', 300000, '2026-03-10'), ($1, 'Végszámla', 300000, '2026-04-30') returning id`, [P.a])) as { id: string }[];
    await ok(db, 'owner', `insert into project_instalments (project_id, label, amount, due_on) values ($1, 'Előleg', 500, '2026-06-01')`, [P.eur]);
    inv1 = (await server(db, `select id from billing_invoices where number = 'E-STR-2026-1'`))[0].id as string;
  });

  test('only the issuer\'s owner who also holds the projects links; only the three link columns', async () => {
    expect((await linkErr('delegate', 'E-STR-2026-1', P.a, i1)).affected).toBe(0);
    expect((await linkErr('team', 'E-STR-2026-1', P.a, i1)).affected).toBe(0);
    // The other issuer's owner sees their invoice, but not the projects: no link.
    expect((await linkErr('admin', 'M-2026-1', P.a, null)).affected).toBe(0);
    expect((await as(db, 'owner', `update billing_invoices set gross = 1 where id = $1`, [inv1])).error).toContain('permission');
    expect((await as(db, 'owner', `update billing_invoices set organization_id = $1 where id = $2`, [ORG.b, inv1])).error).toContain('permission');

    // An instalment of another project is refused by the key itself.
    expect((await linkErr('owner', 'E-STR-2026-1', P.b, i1)).error).toContain('foreign key');
    // A storno or pro forma is not linked; nor across currencies.
    expect((await linkErr('owner', 'E-STR-2026-3', P.a, null)).error).toContain('billing_link_kind');
    const eurInst = (await ok(db, 'owner', `select id from project_instalments where project_id = $1`, [P.eur]))[0].id as string;
    expect((await linkErr('owner', 'E-STR-2026-1', P.eur, eurInst)).error).toContain('billing_link_currency');
  });

  test('linked: the payments appear in the schedule with their days, and the instalment is invoiced', async () => {
    expect((await linkErr('owner', 'E-STR-2026-1', P.a, i1)).affected).toBe(1);
    expect(await mirrored(P.a)).toEqual([
      { amount: 100000, paid_on: '2026-03-05', note: 'Számlázz.hu · E-STR-2026-1', origin: 'szamlazz' },
      { amount: 100000, paid_on: '2026-03-12', note: 'Számlázz.hu · E-STR-2026-1', origin: 'szamlazz' },
      { amount: 100000, paid_on: '2026-03-20', note: 'Számlázz.hu · E-STR-2026-1', origin: 'szamlazz' },
    ]);
    const [inst] = await server(db, `select invoiced, invoiced_on::text as on from project_instalments where id = $1`, [i1]);
    expect(inst).toEqual({ invoiced: true, on: '2026-03-02' });
    const [proj] = await server(db, `select payment_state::text as s, paid_amount::float as paid from projects where id = $1`, [P.a]);
    expect(proj).toEqual({ s: 'partially_paid', paid: 300000 });
    expect((await server(db, `select organization_id from billing_invoices where id = $1`, [inv1]))[0].organization_id).toBe(ORG.a);

    // The delegate sees the payments, as any schedule — and still nothing of the ledger.
    expect((await ok(db, 'delegate', `select count(*)::int as n from project_payments where project_id = $1`, [P.a]))[0].n).toBe(3);
    expect(await ok(db, 'delegate', `select id from billing_invoices`)).toEqual([]);
  });

  test('a mirrored payment is Számlázz.hu\'s: nobody edits, removes or fakes one', async () => {
    const [p] = await ok(db, 'owner', `select id from project_payments where project_id = $1 limit 1`, [P.a]);
    for (const who of ['owner', 'delegate'] as const) {
      expect((await as(db, who, `update project_payments set amount = 1 where id = $1`, [p.id])).error, who).toContain('payment_from_szamlazz');
      expect((await as(db, who, `delete from project_payments where id = $1`, [p.id])).error, who).toContain('payment_from_szamlazz');
      expect((await as(db, who, `insert into project_payments (instalment_id, project_id, amount, paid_on, origin) values ($1, $2, 5, '2026-03-01', 'szamlazz')`, [i2, P.a])).error, who)
        .toContain('payment_from_szamlazz');
      expect((await as(db, who, `insert into project_payments (instalment_id, project_id, amount, paid_on, billing_invoice_id) values ($1, $2, 5, '2026-03-01', $3)`, [i2, P.a, inv1])).error, who)
        .toContain('payment_from_szamlazz');
    }
    // A hand-recorded payment is still the owner's to write.
    const [m] = await ok(db, 'owner', `insert into project_payments (instalment_id, project_id, amount, paid_on) values ($1, $2, 1000, '2026-04-02') returning id`, [i2, P.a]);
    await ok(db, 'owner', `delete from project_payments where id = $1`, [m.id]);
  });

  test('every read keeps the schedule in step, without rewriting what did not change', async () => {
    const logged = async () => (await server(db, `select count(*)::int as n from activity_logs where action like 'project.payment_%' and entity_id = $1`, [P.a]))[0].n as number;
    const before = await logged();
    const payments = [
      { paid_on: '2026-03-05', method: 'átutalás', amount: 100000 },
      { paid_on: '2026-03-12', method: 'átutalás', amount: 100000 },
      { paid_on: '2026-03-20', method: 'készpénz', amount: 100000 },
    ];
    await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ payments }))]);
    expect(await logged()).toBe(before);

    // Számlázz.hu now holds two payments: the schedule follows.
    await server(db, `select billing_store_invoice($1, $2::jsonb, 'ipn')`, [issuer, JSON.stringify(doc({
      payments: [{ paid_on: '2026-03-05', amount: 150000 }, { paid_on: '2026-03-25', amount: 150000 }],
    }))]);
    expect((await mirrored(P.a)).map((r) => [r.paid_on, r.amount])).toEqual([['2026-03-05', 150000], ['2026-03-25', 150000]]);
    // A payment dated in the future waits for its day.
    await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({
      payments: [{ paid_on: '2026-03-05', amount: 150000 }, { paid_on: '2099-01-01', amount: 150000 }],
    }))]);
    expect((await mirrored(P.a)).map((r) => r.paid_on)).toEqual(['2026-03-05']);
    // …and enters on it, without a new read: the scheduled sync's catch-up. Nothing to do otherwise.
    expect((await server(db, `select billing_mirror_due() as n`))[0].n).toBe(0);
    await server(db, `update billing_invoice_payments set paid_on = '2026-03-28' where paid_on = '2099-01-01'`);
    expect((await server(db, `select billing_mirror_due() as n`))[0].n).toBe(1);
    expect((await mirrored(P.a)).map((r) => r.paid_on)).toEqual(['2026-03-05', '2026-03-28']);
    expect((await as(db, 'owner', `select billing_mirror_due()`)).error).toContain('permission');
    await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({ payments }))]);
  });

  test('a reversed invoice takes its payments out; the storno follows it into the project', async () => {
    await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({
      number: 'E-STR-2026-4', due_on: '2026-05-10', payments: [{ paid_on: '2026-05-02', amount: 300000 }],
    }))]);
    await ok(db, 'owner', `update billing_invoices set project_id = $1, instalment_id = $2 where number = 'E-STR-2026-4'`, [P.a, i2]);
    expect((await mirrored(P.a)).length).toBe(4);
    await server(db, `select billing_store_invoice($1, $2::jsonb)`, [issuer, JSON.stringify(doc({
      number: 'E-STR-2026-5', tipus: 'SS', ref_number: 'E-STR-2026-4', totals: { net: -300000, vat: 0, gross: -300000 },
    }))]);
    expect((await mirrored(P.a)).map((r) => r.note)).toEqual(Array(3).fill('Számlázz.hu · E-STR-2026-1'));
    const [storno] = await server(db, `select project_id, organization_id from billing_invoices where number = 'E-STR-2026-5'`);
    expect(storno).toEqual({ project_id: P.a, organization_id: ORG.a });
  });

  test('the client sees the invoices of their current projects — and nothing else', async () => {
    const [acct] = await ok(db, 'owner', `select * from client_invite_prepare($1, null, 'Kiss Anna', 'client@a.example', $2::uuid[])`, [ORG.a, [P.a]]);
    await ok(db, 'owner', `select client_invite_attach($1, $2)`, [acct.account_id, U.client]);

    const seen = await ok(db, 'client', `select number, state, gross::float as gross, paid::float as paid from client_portal_invoices()`);
    expect(seen).toEqual([
      { number: 'E-STR-2026-5', state: 'cancelled', gross: -300000, paid: 0 },
      { number: 'E-STR-2026-4', state: 'cancelled', gross: 300000, paid: 300000 },
      { number: 'E-STR-2026-1', state: 'paid', gross: 300000, paid: 300000 },
    ]);
    // Fixed columns: no buyer data, no items, no issuer.
    const [cols] = await server(db, `select proargnames[pronargs + 1:] as c from pg_proc where proname = 'client_portal_invoices'`);
    expect(cols.c).toEqual(['invoice_id', 'project_id', 'number', 'issued_on', 'due_on', 'currency', 'gross', 'paid', 'paid_on', 'state']);
    // Staff get nothing from it; anon may not call it.
    for (const who of ['owner', 'delegate', 'team'] as const) expect(await ok(db, who, `select * from client_portal_invoices()`), who).toEqual([]);
    expect((await as(db, 'anon', `select * from client_portal_invoices()`)).error).toContain('permission');
    // The ledger itself stays closed to the client.
    expect(await ok(db, 'client', `select id from billing_invoices`)).toEqual([]);

    // Hidden from the client, or unlinked: gone from their list; unlinked also from the schedule.
    await ok(db, 'owner', `update billing_invoices set client_visible = false where number = 'E-STR-2026-4'`);
    expect((await ok(db, 'client', `select number from client_portal_invoices()`)).map((r) => r.number)).toEqual(['E-STR-2026-5', 'E-STR-2026-1']);
    await ok(db, 'owner', `update billing_invoices set project_id = null where number = 'E-STR-2026-1'`);
    expect((await ok(db, 'client', `select number from client_portal_invoices()`)).map((r) => r.number)).toEqual(['E-STR-2026-5']);
    expect(await mirrored(P.a)).toEqual([]);
    expect((await server(db, `select instalment_id, organization_id from billing_invoices where id = $1`, [inv1]))[0]).toEqual({ instalment_id: null, organization_id: null });

    // Access revoked: nothing.
    await server(db, `update client_project_access set revoked_at = now() where project_id = $1`, [P.a]);
    expect(await ok(db, 'client', `select number from client_portal_invoices()`)).toEqual([]);
  });

  test('no API-reachable definer function of the billing files reads the projects', async () => {
    const r = await db.query<{ proname: string }>(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef and p.prorettype <> 'trigger'::regtype
        and p.proname ~ '^(billing_|client_portal_invoices)' and p.prosrc ~* '\\mprojects\\M'`);
    expect(r.rows).toEqual([]);
  });
});

/* ------------------------------------------------- phase 4: the drafts */

test.describe('phase 4', () => {
  const HASH = 'a'.repeat(64);
  let draft = '';

  test('the issuer\'s own account reads its drafts; nobody writes them through the API', async () => {
    const [row] = await server(db, `insert into billing_drafts (issuer_id, doc, hash) values ($1, '{"kind":"invoice"}', $2) returning id, state, origin`, [issuer, HASH]);
    draft = String(row.id);
    expect(row).toMatchObject({ state: 'draft', origin: 'portal' });
    expect((await ok(db, 'owner', `select id from billing_drafts`)).map((r) => r.id)).toEqual([draft]);
    for (const who of ['delegate', 'admin', 'team', 'client'] as const) {
      const r = await as(db, who, `select * from billing_drafts`);
      expect(r.error === null ? r.rows : [], who).toEqual([]);
    }
    expect((await as(db, 'anon', `select * from billing_drafts`)).error).toContain('permission');
    for (const who of ['owner', 'delegate', 'admin'] as const) {
      expect((await as(db, who, `insert into billing_drafts (issuer_id, doc, hash) values ($1, '{}', $2)`, [issuer, HASH])).error, who).toContain('permission');
      expect((await as(db, who, `update billing_drafts set state = 'issued', number = 'X-1'`)).error, who).toContain('permission');
      expect((await as(db, who, `delete from billing_drafts`)).error, who).toContain('permission');
    }
  });

  test('the claim is one conditional update: the second caller gets nothing', async () => {
    const claim = `update billing_drafts set state = 'issuing', attempts = attempts + 1 where id = $1 and hash = $2 and state in ('draft', 'failed') returning id`;
    expect(await server(db, claim, [draft, HASH])).toHaveLength(1);
    expect(await server(db, claim, [draft, HASH])).toHaveLength(0);
  });

  test('what was sent stays what was sent — for the server too', async () => {
    // In flight: the content is frozen and the row is kept.
    await expect(server(db, `update billing_drafts set doc = '{"kind":"proforma"}' where id = $1`, [draft])).rejects.toThrow('billing_draft_sent');
    await expect(server(db, `delete from billing_drafts where id = $1`, [draft])).rejects.toThrow('billing_draft_kept');
    // Outcome unknown: still kept, still frozen.
    await server(db, `update billing_drafts set state = 'unknown', error = 'timeout' where id = $1`, [draft]);
    await expect(server(db, `update billing_drafts set hash = $2 where id = $1`, [draft, 'b'.repeat(64)])).rejects.toThrow('billing_draft_sent');
    await expect(server(db, `delete from billing_drafts where id = $1`, [draft])).rejects.toThrow('billing_draft_kept');
    // Issued needs a number; once issued it keeps it, and is never removed.
    await expect(server(db, `update billing_drafts set state = 'issued' where id = $1`, [draft])).rejects.toThrow('billing_drafts_issued_shape');
    await server(db, `update billing_drafts set state = 'issued', number = 'E-STR-2026-7', issued_at = now(), error = null where id = $1`, [draft]);
    await expect(server(db, `update billing_drafts set number = 'E-STR-2026-8' where id = $1`, [draft])).rejects.toThrow('billing_draft_issued');
    await expect(server(db, `update billing_drafts set state = 'draft', number = null where id = $1`, [draft])).rejects.toThrow('billing_draft_issued');
    await expect(server(db, `delete from billing_drafts where id = $1`, [draft])).rejects.toThrow('billing_draft_kept');
    // The invoice row it points at may be linked later.
    await server(db, `update billing_drafts set invoice_id = (select id from billing_invoices order by number limit 1) where id = $1`, [draft]);
  });

  test('a refused draft is edited and tried again, or thrown away', async () => {
    const [row] = await server(db, `insert into billing_drafts (issuer_id, doc, hash, state, error) values ($1, '{}', $2, 'failed', '202 előtag') returning id`, [issuer, HASH]);
    await server(db, `update billing_drafts set doc = '{"kind":"invoice"}', hash = $2, state = 'draft', error = null where id = $1`, [row.id, 'c'.repeat(64)]);
    expect(await server(db, `delete from billing_drafts where id = $1 returning id`, [row.id])).toHaveLength(1);
    await expect(server(db, `insert into billing_drafts (issuer_id, doc, hash) values ($1, '{}', 'short')`, [issuer])).rejects.toThrow('billing_drafts_hash_check');
  });
});

test('phases 4 and 2 roll back cleanly, then the ledger; the migrations apply again', async () => {
  const sql = (f: string) => fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8');
  await db.exec(sql('checks/billing-issue-rollback.sql'));
  expect((await server(db, `select count(*)::int as n from pg_class where relname = 'billing_drafts'`))[0].n).toBe(0);
  await server(db, `update client_project_access set revoked_at = null`).catch(() => null);
  await db.exec(sql('checks/billing-projects-rollback.sql'));
  expect((await server(db, `select count(*)::int as n from project_payments where origin = 'szamlazz'`))[0].n).toBe(0);
  expect((await server(db, `select count(*)::int as n from information_schema.columns where table_name = 'billing_invoices' and column_name in ('project_id', 'instalment_id', 'client_visible')`))[0].n).toBe(0);
  expect((await server(db, `select count(*)::int as n from billing_invoices`))[0].n).toBeGreaterThan(0);
  await db.exec(sql('checks/billing-rollback.sql'));
  expect((await server(db, `select count(*)::int as n from pg_class where relname like 'billing_%'`))[0].n).toBe(0);
  await db.exec(sql('migrations/20261211000100_billing.sql'));
  await db.exec(sql('migrations/20261212000100_billing_projects.sql'));
  await db.exec(sql('migrations/20261212000100_billing_projects.sql'));
  await db.exec(sql('migrations/20261213000100_billing_issue.sql'));
  await db.exec(sql('migrations/20261213000100_billing_issue.sql'));
});
