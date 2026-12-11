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
