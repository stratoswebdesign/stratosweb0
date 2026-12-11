import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import * as lib from '../netlify/functions/szamlazz-lib.mjs';
import handler, { __clients as apiClients, ipnUrl } from '../netlify/functions/szamlazz.mjs';
import ipn, { __clients as ipnClients } from '../netlify/functions/szamlazz-ipn.mjs';
import { run as syncRun } from '../netlify/functions/szamlazz-sync.mjs';

/**
 * Számlázz.hu phase 1 — the Agent client, the import walk, /api/szamlazz and
 * the payment notice, with Számlázz.hu and Supabase answered by the suite.
 * The database rules themselves are tests/portal-billing-db.spec.ts.
 */

test.describe.configure({ mode: 'serial' });

const ISSUER = '00000000-0000-4000-8000-000000000101';
const KEY = 'abcdefghijklmnopqrstuvwxyz0123456789abcd';

/* ----------------------------------------------------------- Számlázz.hu */

const szamla = (number: string, over: { tipus?: string; payments?: [string, number][]; gross?: number; extra?: string } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<szamla xmlns="http://www.szamlazz.hu/szamla" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <szallito><id>1</id><nev>Lukács Artúr EV</nev><cim><irsz>1111</irsz><telepules>Budapest</telepules><cim>Fő u. 1.</cim></cim><adoszam>11111111-1-41</adoszam></szallito>
  <alap><id>9</id><szamlaszam>${number}</szamlaszam><gazdEsemAzon>1</gazdEsemAzon><tipus>${over.tipus ?? 'SZ'}</tipus><eszamla>3</eszamla>
    <kelt>2026-03-02</kelt><telj>2026-03-02</telj><fizh>2026-03-10</fizh><fizmod>Átutalás</fizmod><fizmodunified>átutalás</fizmodunified>
    <keszpenz>false</keszpenz><nyelv>hu</nyelv><devizanem>Ft</devizanem><megjegyzes>Köszönjük &amp; viszlát</megjegyzes>
    <penzforg>false</penzforg><kata>false</kata><katafokonyv>false</katafokonyv><email>kiss@example.invalid</email><teszt>false</teszt>${over.extra ?? ''}</alap>
  <vevo><id>77</id><nev><![CDATA[Kiss & Társa Kft.]]></nev><cim><irsz>6720</irsz><telepules>Szeged</telepules><cim>Kárász u. 2.</cim></cim>
    <email>kiss@example.invalid</email><adoszam>12345678-2-06</adoszam><lokacio>1</lokacio><privatePersonIndicator>false</privatePersonIndicator></vevo>
  <tetelek><tetel><nev>Weboldal</nev><mennyiseg>1.0</mennyiseg><mennyisegiegyseg>db</mennyisegiegyseg><nettoegysegar>300000.0</nettoegysegar>
    <afatipus>AAM</afatipus><afakulcs>0</afakulcs><netto>300000.0</netto><afa>0.0</afa><brutto>${over.gross ?? 300000}.0</brutto><sztetordering>1</sztetordering></tetel></tetelek>
  <osszegek><afakulcsossz><afakulcs>0</afakulcs><netto>300000</netto><afa>0</afa><brutto>${over.gross ?? 300000}</brutto></afakulcsossz>
    <totalossz><netto>${over.gross ?? 300000}</netto><afa>0</afa><brutto>${over.gross ?? 300000}</brutto></totalossz></osszegek>
  ${over.payments?.length ? `<kifizetesek>${over.payments.map(([d, a]) => `<kifizetes><datum>${d}</datum><jogcim>átutalás</jogcim><osszeg>${a}</osszeg></kifizetes>`).join('')}</kifizetesek>` : ''}
  <pdf>JVBERi0x
  LjQ=</pdf>
</szamla>`;

const notFound = `<?xml version="1.0" encoding="UTF-8"?><xmlszamlavalasz xmlns="http://www.szamlazz.hu/xmlszamlavalasz"><sikeres>false</sikeres><hibakod>7</hibakod><hibauzenet>Ismeretlen számlaszám</hibauzenet></xmlszamlavalasz>`;

/** Számlázz.hu as the suite: invoices by number; every request recorded. */
function agent(invoices: Record<string, string>, opts: { refuse?: boolean } = {}) {
  const asked: { number: string; key: string; pdf: boolean }[] = [];
  lib.__net.fetch = async (_url: string, init: { body: FormData }) => {
    const file = init.body.get('action-szamla_agent_xml') as Blob;
    const xml = await file.text();
    const number = xml.match(/<szamlaszam>(.*?)<\/szamlaszam>/)?.[1] ?? '';
    const key = xml.match(/<szamlaagentkulcs>(.*?)<\/szamlaagentkulcs>/)?.[1] ?? '';
    asked.push({ number, key, pdf: xml.includes('<pdf>true</pdf>') });
    if (opts.refuse) return new Response('xmlagentresponse=DONE;[ERR] Sikertelen bejelentkezés. ----------', { status: 200, headers: { szlahu_error_code: '3', szlahu_error: 'Sikertelen%20bejelentkez%C3%A9s' } });
    const doc = invoices[number];
    return new Response(doc ?? notFound, { status: 200, headers: { 'content-type': 'application/xml' } });
  };
  return asked;
}

/* ---------------------------------------------------------- a tiny Supabase */

type Row = Record<string, unknown>;
/** Enough of supabase-js for the billing code: filters, order, limit, update, upsert, delete, rpc. */
function fakeDb(tables: Record<string, Row[]>, opts: { userSees?: (t: string, r: Row) => boolean; clientInvoices?: Row[] } = {}) {
  const stored: { issuer: string; doc: Row; source: string }[] = [];
  function q(table: string) {
    const rows = (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let mode: 'select' | 'update' | 'delete' = 'select';
    let patch: Row = {};
    let lim = Infinity;
    let orderBy: string | null = null;
    const api = {
      select: () => api,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return api; },
      is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return api; },
      not: (k: string, _op: string, _v: unknown) => { filters.push((r) => r[k] != null); return api; },
      gt: (k: string, v: number) => { filters.push((r) => Number(r[k]) > v); return api; },
      lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return api; },
      in: (k: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[k])); return api; },
      order: (k: string) => { orderBy = k; return api; },
      limit: (n: number) => { lim = n; return api; },
      update: (p: Row) => { mode = 'update'; patch = p; return api; },
      delete: () => { mode = 'delete'; return api; },
      upsert: async (row: Row, o: { ignoreDuplicates?: boolean } = {}) => {
        const keyCols = table === 'billing_series' ? ['issuer_id', 'prefix', 'year'] : ['issuer_id'];
        const hit = rows.find((r) => keyCols.every((k) => r[k] === row[k]));
        if (hit && !o.ignoreDuplicates) Object.assign(hit, row);
        if (!hit) rows.push({ ...row });
        return { error: null };
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok, ko),
    };
    function run() {
      let hits = rows.filter((r) => filters.every((f) => f(r)) && (!opts.userSees || opts.userSees(table, r)));
      if (mode === 'update') { hits.forEach((r) => Object.assign(r, patch)); return hits; }
      if (mode === 'delete') { tables[table] = rows.filter((r) => !hits.includes(r)); return hits; }
      if (orderBy) hits = [...hits].sort((a, b) => String(a[orderBy!] ?? '').localeCompare(String(b[orderBy!] ?? '')));
      return hits.slice(0, lim);
    }
    return api;
  }
  return {
    stored,
    tables,
    from: q,
    rpc: async (fn: string, args: { p_issuer: string; p_doc: Row; p_source: string }) => {
      if (fn === 'client_portal_invoices' && opts.clientInvoices) return { data: opts.clientInvoices, error: null };
      if (fn !== 'billing_store_invoice') return { error: { code: '42883' } };
      stored.push({ issuer: args.p_issuer, doc: args.p_doc, source: args.p_source });
      const inv = (tables.billing_invoices ??= []);
      const existing = inv.find((r) => r.number === args.p_doc.number);
      const paid = ((args.p_doc.payments as { amount: number }[]) ?? []).reduce((s, p) => s + p.amount, 0);
      const row = { issuer_id: args.p_issuer, number: args.p_doc.number, paid_on: paid >= Number((args.p_doc.totals as Row).gross) ? '2026-03-09' : null, cancelled: false, gross: (args.p_doc.totals as Row).gross, kind: 'invoice', fetched_at: new Date().toISOString() };
      if (existing) Object.assign(existing, row); else inv.push({ id: `inv-${inv.length + 1}`, ...row });
      return { data: 'x', error: null };
    },
  };
}

const realFetch = lib.__net.fetch;
const savedEnv = { ...process.env };
test.beforeEach(() => {
  process.env.BILLING_TOKEN_KEY = randomBytes(32).toString('base64');
  process.env.SUPABASE_URL = 'https://db.example.invalid';
  process.env.SUPABASE_ANON_KEY = 'public';
  process.env.SUPABASE_SECRET_KEY = 'server';
  process.env.PORTAL_ORIGIN = 'https://stratosweb.hu';
});
test.afterEach(() => {
  lib.__net.fetch = realFetch;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

/* ================================================================= tests */

test('the reader takes a <szamla> answer apart', () => {
  const d = lib.parseInvoice(szamla('E-STR-2026-1', { payments: [['2026-03-05', 100000], ['2026-03-09', 200000]], extra: '<hivszamlaszam>E-STR-2026-0</hivszamlaszam><sztornozott>true</sztornozott>' }));
  expect(d).toMatchObject({
    number: 'E-STR-2026-1', tipus: 'SZ', e_invoice: true, issued_on: '2026-03-02', due_on: '2026-03-10',
    payment_method: 'átutalás', currency: 'HUF', note: 'Köszönjük & viszlát', cancelled: true, ref_number: 'E-STR-2026-0',
    seller_tax_number: '11111111-1-41',
    buyer: { name: 'Kiss & Társa Kft.', tax_number: '12345678-2-06', address: '6720 Szeged, Kárász u. 2.', ref: '77' },
    totals: { net: 300000, vat: 0, gross: 300000 },
  });
  expect(d.items).toEqual([{ name: 'Weboldal', qty: 1, unit: 'db', unit_price: 300000, vat_rate: 'AAM', net: 300000, vat: 0, gross: 300000 }]);
  expect(d.payments.map((p: { paid_on: string; amount: number }) => [p.paid_on, p.amount])).toEqual([['2026-03-05', 100000], ['2026-03-09', 200000]]);
  expect(() => lib.parseXml('<a><b></a>')).toThrow();
  expect(() => lib.parseInvoice('<xmlszamlavalasz/>')).toThrow();
});

test('every shape of an Agent error is recognised; "unknown number" is not an error but "missing"', async () => {
  expect(lib.agentError(new Headers({ szlahu_error_code: '3', szlahu_error: 'Rossz%20kulcs' }), '')).toEqual({ code: 3, message: 'Rossz kulcs' });
  expect(lib.agentError(new Headers(), notFound)).toEqual({ code: 7, message: 'Ismeretlen számlaszám' });
  expect(lib.agentError(new Headers(), 'xmlagentresponse=DONE;[ERR] Hibakód: 57 XML hiba ----------')).toMatchObject({ code: 57 });
  expect(lib.agentError(new Headers(), szamla('E-STR-2026-1'))).toBeNull();

  agent({ 'E-STR-2026-1': szamla('E-STR-2026-1') });
  expect((await lib.queryXml(KEY, 'E-STR-2026-1')).kind).toBe('found');
  expect(await lib.queryXml(KEY, 'E-STR-2026-2')).toEqual({ kind: 'missing' });
  const withPdf = await lib.queryXml(KEY, 'E-STR-2026-1', { pdf: true });
  expect(withPdf.pdf).toBe('JVBERi0xLjQ=');
  agent({}, { refuse: true });
  expect(await lib.queryXml(KEY, 'E-STR-2026-1')).toMatchObject({ kind: 'error', code: 3 });
  lib.__net.fetch = async () => { throw new Error('down'); };
  expect(await lib.queryXml(KEY, 'E-STR-2026-1')).toMatchObject({ kind: 'error', message: 'network' });
});

test('the request escapes what it carries; keys are sealed, and the notice token is per issuer', () => {
  expect(lib.queryXmlRequest('k<&>', 'A-2026-1')).toContain('<szamlaagentkulcs>k&lt;&amp;&gt;</szamlaagentkulcs>');
  const sealed = lib.sealKey(KEY);
  expect(sealed).not.toContain(KEY);
  expect(lib.openKey(sealed)).toBe(KEY);
  expect(lib.ipnToken(ISSUER)).toBe(lib.ipnToken(ISSUER));
  expect(lib.ipnToken(ISSUER)).not.toBe(lib.ipnToken('00000000-0000-4000-8000-000000000102'));
  expect(lib.splitNumber('E-STR-2026-12')).toEqual({ prefix: 'E-STR', year: 2026, n: 12 });
  expect(lib.splitNumber('STR-2025-3')).toEqual({ prefix: 'STR', year: 2025, n: 3 });
  expect(lib.splitNumber('2026/12')).toBeNull();
  expect(lib.keyLooksRight(KEY)).toBe(true);
  expect(lib.keyLooksRight('ABC')).toBe(false);
});

test('the walk reads each series from where it stopped, closes past years, probes this year once a day', async () => {
  const docs: Record<string, string> = {};
  for (let n = 1; n <= 3; n++) docs[`E-STR-2025-${n}`] = szamla(`E-STR-2025-${n}`);
  for (let n = 1; n <= 2; n++) docs[`E-STR-2026-${n}`] = szamla(`E-STR-2026-${n}`);
  const asked = agent(docs);
  const db = fakeDb({ billing_series: [] });
  const issuer = { id: ISSUER, prefixes: ['E-STR'], first_year: 2025 };
  const now = new Date('2026-06-01T10:00:00Z');

  const r = await lib.walk(db, issuer, KEY, { deadline: Date.now() + 5000, now });
  expect(r).toEqual({ read: 5, done: true, error: null });
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2025-1', 'E-STR-2025-2', 'E-STR-2025-3', 'E-STR-2025-4', 'E-STR-2026-1', 'E-STR-2026-2', 'E-STR-2026-3']);
  expect(asked.every((a) => a.key === KEY && !a.pdf)).toBe(true);
  expect(db.tables.billing_series.map((s) => [s.year, s.last_n, s.complete])).toEqual([[2025, 3, true], [2026, 2, undefined]]);

  // The same day again: nothing is asked for.
  asked.length = 0;
  await lib.walk(db, issuer, KEY, { deadline: Date.now() + 5000, now: new Date('2026-06-01T15:00:00Z') });
  expect(asked).toEqual([]);
  // "Sync now" asks for this year's next number; a new invoice is read.
  docs['E-STR-2026-3'] = szamla('E-STR-2026-3');
  await lib.walk(db, issuer, KEY, { deadline: Date.now() + 5000, now: new Date('2026-06-01T15:00:00Z'), force: true });
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-3', 'E-STR-2026-4']);
  // The next day, it asks by itself.
  asked.length = 0;
  await lib.walk(db, issuer, KEY, { deadline: Date.now() + 5000, now: new Date('2026-06-02T12:00:00Z') });
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-4']);
});

test('an Agent error stops the walk without retrying and is written on the issuer', async () => {
  const asked = agent({}, { refuse: true });
  const db = fakeDb({ billing_series: [], billing_issuers: [{ id: ISSUER, last_error: null }] });
  const r = await lib.walk(db, { id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }, KEY, { deadline: Date.now() + 5000, now: new Date('2026-06-01T10:00:00Z') });
  expect(r.error).toBeTruthy();
  expect(asked.length).toBe(1);
  expect(String(db.tables.billing_issuers[0].last_error)).toContain('E-STR-2026-1');
});

test('the time budget is respected: the walk stops and continues next time', async () => {
  const docs: Record<string, string> = {};
  for (let n = 1; n <= 50; n++) docs[`E-STR-2026-${n}`] = szamla(`E-STR-2026-${n}`);
  agent(docs);
  const db = fakeDb({ billing_series: [] });
  const r = await lib.walk(db, { id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }, KEY, { deadline: Date.now() - 1, now: new Date('2026-06-01T10:00:00Z') });
  expect(r).toEqual({ read: 0, done: false, error: null });
});

test('the scheduled run syncs connected issuers and reads stale unpaid invoices again', async () => {
  const docs = { 'E-STR-2026-1': szamla('E-STR-2026-1', { payments: [['2026-05-30', 300000]] }) };
  const asked = agent(docs);
  const db = fakeDb({
    billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026, connected_at: '2026-05-01T00:00:00Z' }, { id: 'other', prefixes: ['X'], first_year: 2026, connected_at: null }],
    billing_issuer_keys: [{ issuer_id: ISSUER, key_enc: lib.sealKey(KEY) }],
    billing_series: [{ issuer_id: ISSUER, prefix: 'E-STR', year: 2026, last_n: 1, complete: false, probed_at: '2026-06-01T08:00:00Z' }],
    billing_invoices: [{ id: 'inv-1', issuer_id: ISSUER, number: 'E-STR-2026-1', paid_on: null, cancelled: false, gross: 300000, kind: 'invoice', fetched_at: '2026-05-20T00:00:00Z' }],
  });
  const out = await syncRun(db, { now: new Date('2026-06-01T10:00:00Z') });
  expect(out).toEqual({ issuers: 1, read: 0, refreshed: 1 });
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-1']);
  expect(db.tables.billing_invoices[0].paid_on).toBe('2026-03-09');
  expect(db.tables.billing_issuers[0].synced_at).toBeTruthy();
});

/* ------------------------------------------------------- /api/szamlazz */

const post = (body: unknown, token = 'session') => new Request('https://stratosweb.hu/api/szamlazz', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});

function wire(tables: Record<string, Row[]>, mine: boolean, clientInvoices?: Row[]) {
  const server = fakeDb(tables);
  // The person's session sees the issuer only when row security says it is theirs.
  const user = fakeDb(tables, { userSees: () => mine, clientInvoices });
  apiClients.user = () => user as never;
  apiClients.server = () => server as never;
  return server;
}

test('/api/szamlazz: someone else\'s issuer is "not found", whoever asks', async () => {
  wire({ billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }] }, false);
  for (const op of ['status', 'connect', 'disconnect', 'sync']) {
    const res = await handler(post({ op, issuer_id: ISSUER, key: KEY }));
    expect(res.status, op).toBe(404);
  }
  expect((await handler(post({ op: 'pdf', invoice_id: ISSUER }))).status).toBe(404);
  expect((await handler(post({ op: 'status', issuer_id: ISSUER }, '')))).toMatchObject({ status: 401 });
  delete process.env.BILLING_TOKEN_KEY;
  expect((await handler(post({ op: 'status', issuer_id: ISSUER }))).status).toBe(503);
});

test('/api/szamlazz connect: a refused key is not stored; an accepted one is stored sealed, never returned', async () => {
  const tables: Record<string, Row[]> = { billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }] };
  const server = wire(tables, true);
  agent({}, { refuse: true });
  let res = await handler(post({ op: 'connect', issuer_id: ISSUER, key: KEY }));
  expect(res.status).toBe(422);
  expect(tables.billing_issuer_keys ?? []).toEqual([]);
  expect((await handler(post({ op: 'connect', issuer_id: ISSUER, key: 'NOT A KEY' }))).status).toBe(400);

  const asked = agent({ 'E-STR-2026-1': szamla('E-STR-2026-1') });
  res = await handler(post({ op: 'connect', issuer_id: ISSUER, key: KEY }));
  const body = await res.json();
  expect(res.status).toBe(200);
  expect(JSON.stringify(body)).not.toContain(KEY);
  expect(body).toMatchObject({ ok: true, connected: true, key_hint: KEY.slice(-4), first: 'E-STR-2026-1' });
  expect(body.ipn_url).toBe(ipnUrl('https://stratosweb.hu', ISSUER));
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-1']);
  expect(tables.billing_issuer_keys).toHaveLength(1);
  expect(String(tables.billing_issuer_keys[0].key_enc)).not.toContain(KEY);
  expect(lib.openKey(String(tables.billing_issuer_keys[0].key_enc))).toBe(KEY);
  expect(tables.billing_issuers[0]).toMatchObject({ tax_number: '11111111-1-41', key_hint: KEY.slice(-4) });
  expect(server.stored.map((s) => s.doc.number)).toEqual(['E-STR-2026-1']);

  res = await handler(post({ op: 'disconnect', issuer_id: ISSUER }));
  expect(res.status).toBe(200);
  expect(tables.billing_issuer_keys).toEqual([]);
  expect(tables.billing_issuers[0].connected_at).toBeNull();
});

test('/api/szamlazz pdf: the person\'s own invoice, straight from Számlázz.hu', async () => {
  const tables: Record<string, Row[]> = {
    billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }],
    billing_issuer_keys: [{ issuer_id: ISSUER, key_enc: lib.sealKey(KEY) }],
    billing_invoices: [{ id: '00000000-0000-4000-8000-000000000201', issuer_id: ISSUER, number: 'E-STR-2026-1' }],
  };
  wire(tables, true);
  const asked = agent({ 'E-STR-2026-1': szamla('E-STR-2026-1') });
  const res = await handler(post({ op: 'pdf', invoice_id: '00000000-0000-4000-8000-000000000201' }));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe('%PDF-1.4');
  expect(asked[0].pdf).toBe(true);
});

test('/api/szamlazz pdf for a client: only an invoice their client API lists', async () => {
  const INV = '00000000-0000-4000-8000-000000000201';
  const tables: Record<string, Row[]> = {
    billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }],
    billing_issuer_keys: [{ issuer_id: ISSUER, key_enc: lib.sealKey(KEY) }],
    billing_invoices: [{ id: INV, issuer_id: ISSUER, number: 'E-STR-2026-1' }, { id: '00000000-0000-4000-8000-000000000202', issuer_id: ISSUER, number: 'E-STR-2026-2' }],
  };
  // Row security hides the ledger from the client; their function lists one invoice.
  wire(tables, false, [{ invoice_id: INV, number: 'E-STR-2026-1' }]);
  const asked = agent({ 'E-STR-2026-1': szamla('E-STR-2026-1'), 'E-STR-2026-2': szamla('E-STR-2026-2') });
  const res = await handler(post({ op: 'pdf', invoice_id: INV }));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect((await handler(post({ op: 'pdf', invoice_id: '00000000-0000-4000-8000-000000000202' }))).status).toBe(404);
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-1']);
  // A client never reaches the issuer's operations.
  expect((await handler(post({ op: 'sync', issuer_id: ISSUER }))).status).toBe(404);
});

/* ---------------------------------------------------- the payment notice */

const notice = (query: string, number = 'E-STR-2026-1') => new Request(`https://stratosweb.hu/api/szamlazz-ipn?${query}`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ szlahu_szamlaszam: number, szlahu_kifizetettbrutto: '300000' }).toString(),
});

test('the payment notice: a wrong token is refused; a right one reads the invoice from Számlázz.hu', async () => {
  const tables: Record<string, Row[]> = {
    billing_issuers: [{ id: ISSUER, prefixes: ['E-STR'], first_year: 2026 }],
    billing_issuer_keys: [{ issuer_id: ISSUER, key_enc: lib.sealKey(KEY) }],
    billing_series: [{ issuer_id: ISSUER, prefix: 'E-STR', year: 2026, last_n: 1, probed_at: '2026-06-01T08:00:00Z' }],
  };
  const db = fakeDb(tables);
  ipnClients.server = () => db as never;
  const asked = agent({ 'E-STR-2026-2': szamla('E-STR-2026-2', { payments: [['2026-06-01', 300000]] }) });

  expect((await ipn(notice(`i=${ISSUER}&t=wrong`))).status).toBe(404);
  expect((await ipn(notice(`i=${ISSUER}`))).status).toBe(404);
  expect(asked).toEqual([]);

  const res = await ipn(notice(`i=${ISSUER}&t=${lib.ipnToken(ISSUER)}`, 'E-STR-2026-2'));
  expect(res.status).toBe(200);
  expect(asked.map((a) => a.number)).toEqual(['E-STR-2026-2']);
  expect(db.stored).toHaveLength(1);
  expect(db.stored[0]).toMatchObject({ issuer: ISSUER, source: 'ipn' });
  // The walk looks again at that series on its next run.
  expect(tables.billing_series[0].probed_at).toBeNull();

  // A notice naming something that is not an invoice number reads nothing.
  asked.length = 0;
  expect((await ipn(notice(`i=${ISSUER}&t=${lib.ipnToken(ISSUER)}`, '<script>'))).status).toBe(200);
  expect(asked).toEqual([]);
});
