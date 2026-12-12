import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import * as lib from '../netlify/functions/szamlazz-lib.mjs';
import * as w from '../netlify/functions/szamlazz-writes.mjs';
import handler, { __clients as apiClients } from '../netlify/functions/szamlazz.mjs';
import { amounts } from '../portal/src/lib/invoiceMath';

/**
 * Számlázz.hu phase 4 — issuing (netlify/functions/szamlazz-writes.mjs,
 * supabase/BILLING.md). Számlázz.hu and Supabase are played by the suite, so
 * no document is created anywhere. What is proved: nothing is issued unseen
 * (the hash), nothing is issued twice (the claim, the external id, the read
 * before a payment), a preview creates nothing, and a reversal, a deletion
 * and a payment name their document.
 */

test.describe.configure({ mode: 'serial' });

const ISSUER = '00000000-0000-4000-8000-000000000101';
const PROJECT = '00000000-0000-4000-8000-000000000301';
const INSTALMENT = '00000000-0000-4000-8000-000000000302';
const KEY = 'abcdefghijklmnopqrstuvwxyz0123456789abcd';
const TODAY = w.budapestDay();
const plus = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const issuer = { id: ISSUER, name: 'Lukács Artúr EV', vat_status: 'aam', prefixes: ['E-STR'], first_year: 2026, connected_at: '2026-01-01T00:00:00Z' };

const form = (over: Record<string, unknown> = {}) => ({
  kind: 'invoice', prefix: 'STR', fulfilled_on: TODAY, due_on: plus(8), payment_method: 'Átutalás', currency: 'HUF', language: 'hu',
  buyer: { name: 'Kiss & Társa Kft.', zip: '6720', city: 'Szeged', address: 'Kárász u. 2.', tax_subject: 'company', tax_number: '12345678206', email: 'kiss@example.invalid', send_email: false },
  items: [{ name: 'Weboldal <készítés>', qty: 1, unit: 'db', unit_price: 300000, vat: 'AAM' }],
  ...over,
});

/* ----------------------------------------------------------- Számlázz.hu */

type Doc = { number: string; tipus: string; gross: number; buyer: string; payments: [string, number][]; cancelled: boolean; ref?: string; external?: string };
const szamla = (d: Doc) => `<?xml version="1.0" encoding="UTF-8"?>
<szamla xmlns="http://www.szamlazz.hu/szamla">
  <szallito><nev>Lukács Artúr EV</nev><adoszam>11111111-1-41</adoszam></szallito>
  <alap><szamlaszam>${d.number}</szamlaszam><tipus>${d.tipus}</tipus><eszamla>3</eszamla><kelt>${TODAY}</kelt><telj>${TODAY}</telj><fizh>${plus(8)}</fizh>
    <fizmod>Átutalás</fizmod><devizanem>Ft</devizanem><teszt>false</teszt><sztornozott>${d.cancelled}</sztornozott>${d.ref ? `<hivszamlaszam>${d.ref}</hivszamlaszam>` : ''}</alap>
  <vevo><nev><![CDATA[${d.buyer}]]></nev><cim><irsz>6720</irsz><telepules>Szeged</telepules><cim>Kárász u. 2.</cim></cim><adoszam>12345678-2-06</adoszam></vevo>
  <tetelek><tetel><nev>Weboldal</nev><mennyiseg>1</mennyiseg><mennyisegiegyseg>db</mennyisegiegyseg><nettoegysegar>${d.gross}</nettoegysegar><afatipus>AAM</afatipus><netto>${d.gross}</netto><afa>0</afa><brutto>${d.gross}</brutto></tetel></tetelek>
  <osszegek><totalossz><netto>${d.gross}</netto><afa>0</afa><brutto>${d.gross}</brutto></totalossz></osszegek>
  ${d.payments.length ? `<kifizetesek>${d.payments.map(([day, a]) => `<kifizetes><datum>${day}</datum><jogcim>átutalás</jogcim><osszeg>${a}</osszeg></kifizetes>`).join('')}</kifizetesek>` : ''}
</szamla>`;
const valasz = (inner: string, root = 'xmlszamlavalasz') => `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="http://www.szamlazz.hu/${root}">${inner}</${root}>`;
const refuse = (code: number, message: string, root?: string) => valasz(`<sikeres>false</sikeres><hibakod>${code}</hibakod><hibauzenet><![CDATA[${message}]]></hibauzenet>`, root);
const PDF = Buffer.from('%PDF-1.4 preview');

/**
 * Számlázz.hu as the suite. `docs` is what it holds; every request is kept in
 * `sent`. `mood` scripts the next create: 'refuse' (error 202), 'lose' (the
 * document IS created, the answer never arrives), 'drop' (nothing happens, no
 * answer), 'preview-issues' (a preview that wrongly creates a document).
 */
function szamlazz(seed: Doc[] = []) {
  const world = { docs: new Map(seed.map((d) => [d.number, d])), sent: [] as { field: string; xml: string }[], next: 8, mood: 'ok' as string };
  const x = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? null;
  const ok = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } });
  lib.__net.fetch = async (_url: string, init: { body: FormData }) => {
    const field = [...init.body.keys()][0];
    const xml = await (init.body.get(field) as Blob).text();
    world.sent.push({ field, xml });
    if (field === 'action-szamla_agent_xml') {
      const ext = x(xml, 'szamlaKulsoAzon');
      const d = ext ? [...world.docs.values()].find((v) => v.external === ext) : world.docs.get(x(xml, 'szamlaszam') ?? '');
      return ok(d ? szamla(d) : refuse(7, 'Ismeretlen számlaszám'));
    }
    if (field === 'action-xmlagentxmlfile') {
      const preview = xml.includes('<elonezetpdf>true</elonezetpdf>');
      if (world.mood === 'drop') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      if (world.mood === 'refuse') return ok(refuse(202, 'A megadott előtag nem létezik.'));
      if (preview && world.mood !== 'preview-issues') return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });
      const proforma = xml.includes('<dijbekero>true</dijbekero>');
      const number = proforma ? `D-STR-${world.next++}` : `E-STR-2026-${world.next++}`;
      const gross = [...xml.matchAll(/<bruttoErtek>([^<]+)</g)].reduce((n, m) => n + Number(m[1]), 0);
      world.docs.set(number, { number, tipus: proforma ? 'D' : 'SZ', gross, buyer: (x(xml, 'nev') ?? '').replace(/&amp;/g, '&'), payments: [], cancelled: false, external: x(xml, 'szamlaKulsoAzon') ?? undefined });
      if (world.mood === 'lose') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      return ok(valasz(`<sikeres>true</sikeres><szamlaszam>${number}</szamlaszam><szamlanetto>${gross}</szamlanetto><szamlabrutto>${gross}</szamlabrutto>${preview ? `<pdf>${PDF.toString('base64')}</pdf>` : ''}`));
    }
    if (field === 'action-szamla_agent_st') {
      const orig = world.docs.get(x(xml, 'szamlaszam') ?? '');
      if (!orig || orig.cancelled) return ok(refuse(7, 'Nincs ilyen számla, vagy már sztornózott.'));
      const number = `E-STR-2026-${world.next++}`;
      orig.cancelled = true;
      world.docs.set(number, { number, tipus: 'SS', gross: -orig.gross, buyer: orig.buyer, payments: [], cancelled: false, ref: orig.number });
      if (world.mood === 'lose') throw new Error('socket hang up');
      return ok(valasz(`<sikeres>true</sikeres><szamlaszam>${number}</szamlaszam>`));
    }
    if (field === 'action-szamla_agent_kifiz') {
      const d = world.docs.get(x(xml, 'szamlaszam') ?? '');
      if (!d) return ok(refuse(7, 'Ismeretlen számlaszám'));
      d.payments.push([x(xml, 'datum') ?? '', Number(x(xml, 'osszeg'))]);
      // Számlázz.hu's default: a paid pro forma becomes an invoice and is deleted.
      if (d.tipus === 'D') { world.docs.delete(d.number); const n = `E-STR-2026-${world.next++}`; world.docs.set(n, { ...d, number: n, tipus: 'SZ' }); }
      return new Response('xmlagentresponse=DONE', { status: 200 });
    }
    if (field === 'action-szamla_agent_dijbekero_torlese') {
      const n = x(xml, 'szamlaszam') ?? '';
      if (!world.docs.delete(n)) return ok(refuse(335, 'nincs ilyen díjbekérő a rendszerben', 'xmlszamladbkdelvalasz'));
      return ok(valasz('<sikeres>true</sikeres>', 'xmlszamladbkdelvalasz'));
    }
    return new Response('?', { status: 500 });
  };
  const of = (field: string) => world.sent.filter((s) => s.field === field);
  return { ...world, world, of, creates: () => of('action-xmlagentxmlfile').filter((s) => !s.xml.includes('<elonezetpdf>')) };
}

/* ---------------------------------------------------------- a tiny Supabase */

type Row = Record<string, unknown>;
let seq = 0;
const uuid = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, '0')}`;
/** Enough of supabase-js for the issuing code; `sees` is row security for the person's session. */
function fakeDb(tables: Record<string, Row[]>, sees: (table: string, row: Row) => boolean = () => true) {
  function q(table: string) {
    const rows = (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let mode: 'select' | 'update' | 'delete' | 'insert' = 'select';
    let patch: Row = {};
    let fresh: Row | null = null;
    let lim = Infinity;
    const run = () => {
      if (mode === 'insert') { rows.push(fresh!); return [fresh!]; }
      const hits = rows.filter((r) => filters.every((f) => f(r)) && sees(table, r));
      if (mode === 'update') { hits.forEach((r) => Object.assign(r, patch, { updated_at: patch.updated_at ?? new Date().toISOString() })); return hits; }
      if (mode === 'delete') { tables[table] = rows.filter((r) => !hits.includes(r)); return hits; }
      return hits.slice(0, lim);
    };
    const api = {
      select: () => api,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return api; },
      in: (k: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[k])); return api; },
      gte: (k: string, v: string) => { filters.push((r) => String(r[k]) >= v); return api; },
      is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return api; },
      limit: (n: number) => { lim = n; return api; },
      order: () => api,
      update: (p: Row) => { mode = 'update'; patch = p; return api; },
      delete: () => { mode = 'delete'; return api; },
      insert: (row: Row) => { mode = 'insert'; fresh = { id: uuid(), state: 'draft', attempts: 0, number: null, invoice_id: null, error: null, updated_at: new Date().toISOString(), ...row }; return api; },
      upsert: async () => ({ error: null }),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => { const r = run(); return r[0] ? { data: r[0], error: null } : { data: null, error: { code: 'PGRST116' } }; },
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok, ko),
    };
    return api;
  }
  return {
    tables,
    from: q,
    rpc: async (fn: string, args: { p_issuer: string; p_doc: Row & { number: string; payments: { amount: number }[]; totals: { gross: number } }; p_source: string }) => {
      if (fn !== 'billing_store_invoice') return { data: null, error: { code: '42883' } };
      const inv = (tables.billing_invoices ??= []);
      const d = args.p_doc;
      const kind = ({ SZ: 'invoice', SS: 'storno', D: 'proforma' } as Record<string, string>)[String(d.tipus)] ?? 'other';
      const row = { issuer_id: args.p_issuer, number: d.number, kind, gross: d.totals.gross, paid: d.payments.reduce((n, p) => n + p.amount, 0), currency: 'HUF',
        buyer_name: (d.buyer as Row).name, buyer_tax_number: (d.buyer as Row).tax_number, issued_on: d.issued_on, test: false, e_invoice: true, buyer_email: 'kiss@example.invalid' };
      let hit = inv.find((r) => r.number === d.number);
      if (hit) Object.assign(hit, row, { cancelled: Boolean(hit.cancelled) || Boolean(d.cancelled) });
      else { hit = { id: uuid(), source: args.p_source, cancelled: Boolean(d.cancelled), project_id: null, instalment_id: null, ...row }; inv.push(hit); }
      if (kind === 'storno' && d.ref_number) inv.filter((r) => r.number === d.ref_number).forEach((r) => { r.cancelled = true; });
      return { data: hit.id, error: null };
    },
  };
}

const post = (body: unknown, token = 'session') => new Request('https://stratosweb.hu/api/szamlazz', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});
const call = async (body: unknown) => { const res = await handler(post(body)); return { status: res.status, res, body: res.headers.get('content-type')?.includes('json') ? await res.json() : null }; };

/** The issuer's own account by default; `mine: false` is anybody else. */
function wire(extra: Record<string, Row[]> = {}, { mine = true, ownsProjects = true } = {}) {
  const tables: Record<string, Row[]> = {
    billing_issuers: [{ ...issuer }],
    billing_issuer_keys: [{ issuer_id: ISSUER, key_enc: lib.sealKey(KEY) }],
    billing_series: [{ issuer_id: ISSUER, prefix: 'E-STR', year: Number(TODAY.slice(0, 4)), last_n: 7, probed_at: '2026-06-01T08:00:00Z' }],
    billing_invoices: [], billing_drafts: [],
    projects: [{ id: PROJECT, currency: 'HUF', program: 'standard' }],
    project_instalments: [{ id: INSTALMENT, project_id: PROJECT }],
    ...extra,
  };
  const server = fakeDb(tables);
  const user = fakeDb(tables, (table) => (table.startsWith('billing_') ? mine : ownsProjects));
  apiClients.user = () => user as never;
  apiClients.server = () => server as never;
  return tables;
}

const realFetch = lib.__net.fetch;
const savedEnv = { ...process.env };
test.beforeEach(() => {
  process.env.BILLING_TOKEN_KEY = randomBytes(32).toString('base64');
  process.env.SUPABASE_URL = 'https://db.example.invalid';
  process.env.SUPABASE_ANON_KEY = 'public';
  process.env.SUPABASE_SECRET_KEY = 'server';
});
test.afterEach(() => {
  lib.__net.fetch = realFetch;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

/* ============================================================ the document */

test('a form becomes the document that will be issued, with its amounts', () => {
  const { doc, errors } = w.normalizeDoc(form({ note: '  Köszönjük!\r\nViszlát  ', items: [
    { name: 'Weboldal', qty: 1, unit_price: 300000 },
    { name: 'Tárhely', qty: 12, unit: 'hó', unit_price: 2499.5, vat: 'AAM' },
  ] }), issuer, { today: TODAY });
  expect(errors).toEqual([]);
  expect(doc.buyer).toMatchObject({ name: 'Kiss & Társa Kft.', tax_number: '12345678-2-06', tax_subject: 'company', send_email: false });
  expect(doc.note).toBe('Köszönjük!\nViszlát');
  expect(doc.items.map((i: Row) => [i.unit, i.vat, i.net, i.vat_amount, i.gross])).toEqual([['db', 'AAM', 300000, 0, 300000], ['hó', 'AAM', 29994, 0, 29994]]);
  expect(doc.totals).toEqual({ net: 329994, vat: 0, gross: 329994 });
  expect(doc.email).toBeNull();
  // Nothing of the issue date: an invoice is dated the day it is issued.
  expect(JSON.stringify(doc)).not.toContain('issued_on');
});

test('amounts follow the Agent\'s rounding: whole forints, cents elsewhere, VAT on the rounded net', () => {
  expect(w.lineAmounts(500, 3, 27, 'HUF')).toEqual({ net: 1500, vat: 405, gross: 1905 });
  expect(w.lineAmounts(393.66, 3, 27, 'HUF')).toEqual({ net: 1181, vat: 319, gross: 1500 });
  expect(w.lineAmounts(0.5, 1, 27, 'HUF')).toEqual({ net: 1, vat: 0, gross: 1 });
  expect(w.lineAmounts(19.99, 1.5, 27, 'EUR')).toEqual({ net: 29.99, vat: 8.1, gross: 38.09 });
  expect(w.lineAmounts(-1000, 1, 0, 'HUF')).toEqual({ net: -1000, vat: 0, gross: -1000 });
  expect(w.lineAmounts(999_999_999.99, 999_999.9999, 27, 'EUR').gross).toBeGreaterThan(1e15);
  // The form's running total (portal/src/lib/invoiceMath.ts) is the same arithmetic.
  for (const [price, qty, rate, cur] of [[500, 3, 27, 'HUF'], [393.66, 3, 27, 'HUF'], [2499.5, 12, 0, 'HUF'], [19.99, 1.5, 27, 'EUR'], [0.01, 0.0001, 5, 'EUR'], [1234.56, 7.25, 18, 'HUF']] as const) {
    expect(amounts(price, qty, rate, cur), `${price} × ${qty}`).toEqual(w.lineAmounts(price, qty, rate, cur));
  }
});

test('what cannot go on an invoice is refused, field by field', () => {
  const errs = (over: Record<string, unknown>, iss = issuer) => w.normalizeDoc(form(over), iss, { today: TODAY }).errors.map((e: { field: string; code: string }) => `${e.field}:${e.code}`);
  expect(errs({ prefix: '' })).toEqual(['prefix:required']);
  expect(errs({ prefix: 'E STR' })).toEqual(['prefix:invalid']);
  expect(errs({ due_on: plus(-1) })).toEqual(['due_on:due_before_today']);
  expect(errs({ fulfilled_on: '2026-02-30' })).toEqual(['fulfilled_on:date']);
  expect(errs({ currency: 'XXX' })).toEqual(['currency:invalid']);
  expect(errs({ items: [] })).toEqual(['items:required']);
  expect(errs({ items: [{ name: '', qty: 0, unit_price: '' }] })).toEqual(['items.0.name:required', 'items.0.qty:invalid', 'items.0.unit_price:required']);
  expect(errs({ items: [{ name: 'x', qty: 1, unit_price: 1.005 }] })).toEqual(['items.0.unit_price:invalid']);
  expect(errs({ items: [{ name: 'Jóváírás', qty: 1, unit_price: -5 }] })).toEqual(['items:total_not_positive']);
  // An issuer outside VAT charges none; one inside it does not write AAM.
  expect(errs({ items: [{ name: 'x', qty: 1, unit_price: 100, vat: '27' }] })).toEqual(['items.0.vat:not_allowed']);
  expect(errs({ items: [{ name: 'x', qty: 1, unit_price: 100, vat: 'AAM' }] }, { ...issuer, vat_status: 'vat' })).toEqual(['items.0.vat:not_allowed']);
  expect(errs({ items: [{ name: 'x', qty: 1, unit_price: 100, vat: '27' }] }, { ...issuer, vat_status: 'vat' })).toEqual([]);
  // The buyer: a company needs its tax number, a private person has none, an e-mail is sent only to an address.
  const buyer = form().buyer;
  expect(errs({ buyer: { ...buyer, tax_number: '' } })).toEqual(['buyer.tax_number:required']);
  expect(errs({ buyer: { ...buyer, tax_number: '1234' } })).toEqual(['buyer.tax_number:invalid']);
  expect(errs({ buyer: { ...buyer, tax_subject: 'person' } })).toEqual(['buyer.tax_number:not_allowed']);
  expect(errs({ buyer: { ...buyer, tax_subject: 'eu', eu_tax_number: 'de 123456789' } })).toEqual([]);
  expect(errs({ buyer: { ...buyer, email: 'nem cím', send_email: true } })).toEqual(['buyer.email:invalid']);
  expect(errs({ buyer: { ...buyer, email: '', send_email: true } })).toEqual(['buyer.email:required']);
  expect(errs({ buyer: { ...buyer, name: ' ', zip: '', city: '', address: '' } })).toEqual(['buyer.name:required', 'buyer.zip:required', 'buyer.city:required', 'buyer.address:required']);
  // A pro forma is not linked to a project (its payment reappears on the invoice).
  expect(errs({ kind: 'proforma', link: { project_id: PROJECT } })).toEqual(['link:not_allowed']);
});

test('the hash is the document: the same content gives the same hash, any change another', () => {
  const a = w.normalizeDoc(form(), issuer, { today: TODAY }).doc;
  const b = w.normalizeDoc({ ...form(), extra: 'ignored' }, issuer, { today: TODAY }).doc;
  const c = w.normalizeDoc(form({ items: [{ name: 'Weboldal <készítés>', qty: 1, unit: 'db', unit_price: 300001, vat: 'AAM' }] }), issuer, { today: TODAY }).doc;
  expect(w.hashDoc(ISSUER, a)).toBe(w.hashDoc(ISSUER, b));
  expect(w.hashDoc(ISSUER, a)).not.toBe(w.hashDoc(ISSUER, c));
  expect(w.hashDoc(ISSUER, a)).not.toBe(w.hashDoc('other', a));
  expect(w.hashDoc(ISSUER, a)).toMatch(/^[0-9a-f]{64}$/);
});

/* ================================================================= the XML */

const order = (xml: string, block: string) => [...(xml.match(new RegExp(`<${block}>([\\s\\S]*?)</${block}>`))?.[1] ?? '').matchAll(/<([A-Za-z]+)>/g)].map((m) => m[1]);

test('the create request follows the schema\'s order, escapes what it carries, and e-mails only when asked', () => {
  const doc = w.normalizeDoc(form({ order_number: 'R-1', note: 'a < b' }), issuer, { today: TODAY }).doc;
  const xml = w.createXml(KEY, doc, { today: TODAY, externalId: 'draft-1' });
  expect(order(xml, 'beallitasok')).toEqual(['szamlaagentkulcs', 'eszamla', 'szamlaLetoltes', 'valaszVerzio', 'szamlaKulsoAzon']);
  expect(order(xml, 'fejlec')).toEqual(['keltDatum', 'teljesitesDatum', 'fizetesiHataridoDatum', 'fizmod', 'penznem', 'szamlaNyelve', 'megjegyzes', 'rendelesSzam',
    'elolegszamla', 'vegszamla', 'helyesbitoszamla', 'dijbekero', 'szamlaszamElotag']);
  expect(order(xml, 'vevo')).toEqual(['nev', 'irsz', 'telepules', 'cim', 'email', 'sendEmail', 'adoalany', 'adoszam']);
  expect(order(xml, 'tetel')).toEqual(['megnevezes', 'mennyiseg', 'mennyisegiEgyseg', 'nettoEgysegar', 'afakulcs', 'nettoErtek', 'afaErtek', 'bruttoErtek']);
  expect(xml).toContain('<nev>Kiss &amp; Társa Kft.</nev>');
  expect(xml).toContain('<megnevezes>Weboldal &lt;készítés&gt;</megnevezes>');
  expect(xml).toContain('<megjegyzes>a &lt; b</megjegyzes>');
  expect(xml).toContain(`<keltDatum>${TODAY}</keltDatum>`);
  expect(xml).toContain('<szamlaKulsoAzon>draft-1</szamlaKulsoAzon>');
  expect(xml).toContain('<dijbekero>false</dijbekero>');
  expect(xml).toContain('<adoalany>1</adoalany>');
  // The address is on the invoice, and Számlázz.hu is told NOT to write to it.
  expect(xml).toContain('<sendEmail>false</sendEmail>');
  expect(xml).not.toContain('elonezetpdf');

  const mailed = w.normalizeDoc(form({ buyer: { ...form().buyer, send_email: true }, email: { subject: 'Számla', body: 'Kedves Ügyfelünk!\nMellékelve.', reply_to: 'hello@example.invalid' } }), issuer, { today: TODAY }).doc;
  const m = w.createXml(KEY, mailed, { today: TODAY, externalId: 'draft-2' });
  expect(m).toContain('<sendEmail>true</sendEmail>');
  expect(order(m, 'elado')).toEqual(['emailReplyto', 'emailTargy', 'emailSzoveg']);

  const eur = w.normalizeDoc(form({ kind: 'proforma', currency: 'EUR', items: [{ name: 'Design', qty: 2, unit_price: 99.5, vat: 'AAM' }] }), issuer, { today: TODAY }).doc;
  const e = w.createXml(KEY, eur, { today: TODAY, externalId: 'draft-3' });
  expect(e).toContain('<dijbekero>true</dijbekero>');
  expect(e).toContain('<penznem>EUR</penznem>');
  expect(e).toContain('<arfolyamBank>MNB</arfolyamBank>');
  expect(e).toContain('<bruttoErtek>199</bruttoErtek>');
});

test('a preview asks for the PDF and no document: no e-mail, no address, no external id', () => {
  const doc = w.normalizeDoc(form({ buyer: { ...form().buyer, send_email: true } }), issuer, { today: TODAY }).doc;
  const xml = w.createXml(KEY, doc, { today: TODAY, externalId: 'draft-1', preview: true });
  expect(xml).toContain('<elonezetpdf>true</elonezetpdf>');
  expect(order(xml, 'fejlec').at(-1)).toBe('elonezetpdf');
  expect(xml).toContain('<szamlaLetoltes>true</szamlaLetoltes>');
  expect(xml).toContain('<sendEmail>false</sendEmail>');
  expect(xml).not.toContain('example.invalid');
  expect(xml).not.toContain('szamlaKulsoAzon');
  expect(order(xml, 'elado')).toEqual([]);
});

test('every shape of the Agent\'s answer to a write is told apart: done, refused, or lost', async () => {
  const answer = (res: Response | Error) => { lib.__net.fetch = async () => { if (res instanceof Error) throw res; return res; }; return w.agentPost('action-xmlagentxmlfile', '<x/>'); };
  expect(await answer(new Response(valasz('<sikeres>true</sikeres><szamlaszam>E-STR-2026-8</szamlaszam>')))).toMatchObject({ kind: 'ok', number: 'E-STR-2026-8', pdf: null });
  expect(await answer(new Response('xmlagentresponse=DONE;E-STR-2026-9'))).toMatchObject({ kind: 'ok', number: 'E-STR-2026-9' });
  expect(await answer(new Response(PDF, { headers: { 'content-type': 'application/pdf', szlahu_szamlaszam: 'E-STR-2026-10' } }))).toMatchObject({ kind: 'ok', number: 'E-STR-2026-10' });
  expect((await answer(new Response(valasz(`<sikeres>true</sikeres><pdf>${PDF.toString('base64')}</pdf>`)))).pdf?.toString()).toBe('%PDF-1.4 preview');
  expect(await answer(new Response(refuse(202, 'Rossz előtag')))).toEqual({ kind: 'error', code: 202, message: 'Rossz előtag' });
  expect(await answer(new Response('x', { headers: { szlahu_error_code: '57', szlahu_error: 'XML%20hiba' } }))).toEqual({ kind: 'error', code: 57, message: 'XML hiba' });
  expect(await answer(new Response('[ERR] Hibakód: 259 Hibás tétel ----------'))).toMatchObject({ kind: 'error', code: 259 });
  expect(await answer(new Response(refuse(335, 'nincs ilyen díjbekérő', 'xmlszamladbkdelvalasz')))).toMatchObject({ kind: 'error', code: 335 });
  // No readable answer: it MAY have happened — never "refused".
  expect(await answer(new Response('<html>Bad gateway</html>', { status: 502 }))).toEqual({ kind: 'lost', message: 'http 502' });
  expect(await answer(new Response('???'))).toEqual({ kind: 'lost', message: 'unreadable answer' });
  expect(await answer(Object.assign(new Error('t'), { name: 'TimeoutError' }))).toEqual({ kind: 'lost', message: 'timeout' });
  expect(await answer(new Error('ECONNRESET'))).toEqual({ kind: 'lost', message: 'network' });
});

/* =============================================================== the draft */

test('a draft: someone else\'s issuer is "not found"; a bad form is refused with its fields; a good one is stored with its hash', async () => {
  wire({}, { mine: false });
  expect((await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).status).toBe(404);

  const tables = wire();
  const sz = szamlazz();
  let r = await call({ op: 'draft', issuer_id: ISSUER, doc: form({ due_on: plus(-3), buyer: { ...form().buyer, name: '' } }) });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ code: 'INVALID', errors: [{ field: 'due_on', code: 'due_before_today' }, { field: 'buyer.name', code: 'required' }] });
  expect(tables.billing_drafts).toEqual([]);

  r = await call({ op: 'draft', issuer_id: ISSUER, doc: form({ link: { project_id: PROJECT, instalment_id: INSTALMENT } }) });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, today: TODAY, warnings: [], doc: { totals: { gross: 300000 }, link: { project_id: PROJECT, instalment_id: INSTALMENT } } });
  expect(tables.billing_drafts).toHaveLength(1);
  expect(tables.billing_drafts[0]).toMatchObject({ id: r.body.draft_id, issuer_id: ISSUER, origin: 'portal', state: 'draft', hash: r.body.hash });
  expect(r.body.hash).toBe(w.hashDoc(ISSUER, r.body.doc));

  // Saved again with a change: the same row, another hash.
  const again = await call({ op: 'draft', issuer_id: ISSUER, draft_id: r.body.draft_id, doc: form({ note: 'Módosítva' }) });
  expect(again.body.draft_id).toBe(r.body.draft_id);
  expect(again.body.hash).not.toBe(r.body.hash);
  expect(tables.billing_drafts).toHaveLength(1);
  // Preparing a document says nothing to Számlázz.hu.
  expect(sz.sent).toEqual([]);
  // Thrown away.
  expect((await call({ op: 'discard', draft_id: r.body.draft_id })).status).toBe(200);
  expect(tables.billing_drafts).toEqual([]);
});

test('a draft names only what its author may see: the project, the pro forma; and it warns of a twin', async () => {
  // The issuer's own account that does not hold the projects (a second issuer's owner).
  wire({}, { ownsProjects: false });
  let r = await call({ op: 'draft', issuer_id: ISSUER, doc: form({ link: { project_id: PROJECT } }) });
  expect(r.body).toMatchObject({ code: 'INVALID', errors: [{ field: 'link', code: 'project' }] });

  wire({ projects: [{ id: PROJECT, currency: 'EUR', program: 'standard' }] });
  r = await call({ op: 'draft', issuer_id: ISSUER, doc: form({ link: { project_id: PROJECT, instalment_id: INSTALMENT } }) });
  expect(r.body.errors).toEqual([{ field: 'link', code: 'currency' }]);

  wire({ billing_invoices: [
    { id: uuid(), issuer_id: ISSUER, number: 'D-STR-3', kind: 'proforma', cancelled: false },
    { id: uuid(), issuer_id: ISSUER, number: 'E-STR-2026-7', kind: 'invoice', cancelled: false, gross: 300000, currency: 'HUF', issued_on: plus(-2), buyer_name: 'Más néven Kft.', buyer_tax_number: '12345678-2-06' },
  ] });
  expect((await call({ op: 'draft', issuer_id: ISSUER, doc: form({ from_proforma: 'D-STR-9' }) })).body.errors).toEqual([{ field: 'from_proforma', code: 'invalid' }]);
  r = await call({ op: 'draft', issuer_id: ISSUER, doc: form({ from_proforma: 'D-STR-3' }) });
  expect(r.status).toBe(200);
  // The same buyer and amount within two weeks: said, not forbidden.
  expect(r.body.warnings).toEqual([{ code: 'possible_duplicate', number: 'E-STR-2026-7', issued_on: plus(-2) }]);
  expect(w.createXml(KEY, r.body.doc, { today: TODAY })).toContain('<dijbekeroSzamlaszam>D-STR-3</dijbekeroSzamlaszam>');
});

/* ================================================================ issuing */

test('issue: only what was shown. A changed draft is refused and nothing is sent; the right hash issues once', async () => {
  const tables = wire();
  const sz = szamlazz();
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form({ link: { project_id: PROJECT, instalment_id: INSTALMENT } }) })).body;

  expect((await call({ op: 'issue', draft_id: d.draft_id })).body.code).toBe('CHANGED');
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: 'f'.repeat(64) })).body.code).toBe('CHANGED');
  // Edited after it was shown: the hash the person holds no longer fits.
  await call({ op: 'draft', issuer_id: ISSUER, draft_id: d.draft_id, doc: form({ note: 'más' }) });
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).status).toBe(409);
  expect(sz.sent).toEqual([]);

  const shown = (await call({ op: 'draft', issuer_id: ISSUER, draft_id: d.draft_id, doc: form({ link: { project_id: PROJECT, instalment_id: INSTALMENT } }) })).body;
  const r = await call({ op: 'issue', draft_id: d.draft_id, hash: shown.hash });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, state: 'issued', number: 'E-STR-2026-8', kind: 'invoice', emailed: null, link: 'linked' });
  expect(sz.creates()).toHaveLength(1);
  // The draft's id travelled with it; the key was the issuer's.
  expect(sz.creates()[0].xml).toContain(`<szamlaKulsoAzon>${d.draft_id}</szamlaKulsoAzon>`);
  expect(sz.creates()[0].xml).toContain(`<szamlaagentkulcs>${KEY}</szamlaagentkulcs>`);
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'issued', number: 'E-STR-2026-8', attempts: 1, invoice_id: r.body.invoice_id });
  // Read back from Számlázz.hu into the ledger, and linked with the person's own rights.
  expect(tables.billing_invoices).toHaveLength(1);
  expect(tables.billing_invoices[0]).toMatchObject({ number: 'E-STR-2026-8', source: 'portal', gross: 300000, project_id: PROJECT, instalment_id: INSTALMENT });
  expect(tables.billing_series[0].probed_at).toBeNull();
  expect(JSON.stringify(r.body)).not.toContain(KEY);

  // Pressed again: the same answer, and nothing is sent a second time.
  const twice = await call({ op: 'issue', draft_id: d.draft_id, hash: shown.hash });
  expect(twice.body).toMatchObject({ ok: true, number: 'E-STR-2026-8', again: true });
  expect(sz.creates()).toHaveLength(1);
  // Issued is final: not editable, not discardable.
  expect((await call({ op: 'draft', issuer_id: ISSUER, draft_id: d.draft_id, doc: form() })).body.code).toBe('LOCKED');
  expect((await call({ op: 'discard', draft_id: d.draft_id })).body.code).toBe('LOCKED');
});

test('issue: a draft already in flight is not sent again; nobody else\'s draft is reachable', async () => {
  const tables = wire();
  const sz = szamlazz();
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).body;
  tables.billing_drafts[0].state = 'issuing';
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).body.code).toBe('UNSETTLED');
  expect((await call({ op: 'preview_pdf', draft_id: d.draft_id })).body.code).toBe('LOCKED');
  tables.billing_drafts[0].state = 'draft';

  wire({ billing_drafts: tables.billing_drafts }, { mine: false });
  for (const op of ['issue', 'preview_pdf', 'settle', 'discard']) expect((await call({ op, draft_id: d.draft_id, hash: d.hash })).status, op).toBe(404);
  expect(sz.sent).toEqual([]);
});

test('issue: a refusal leaves a failed draft that can be corrected; nothing was created', async () => {
  const tables = wire();
  const sz = szamlazz();
  sz.world.mood = 'refuse';
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form({ prefix: 'ROSSZ' }) })).body;
  const r = await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ code: 'AGENT', agent_code: 202, message: 'A megadott előtag nem létezik.' });
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'failed', number: null });
  expect(String(tables.billing_drafts[0].error)).toContain('202');
  expect(tables.billing_invoices).toEqual([]);
  // Not sent again by itself.
  expect(sz.creates()).toHaveLength(1);

  sz.world.mood = 'ok';
  const fixed = (await call({ op: 'draft', issuer_id: ISSUER, draft_id: d.draft_id, doc: form() })).body;
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: fixed.hash })).body).toMatchObject({ ok: true, number: 'E-STR-2026-8' });
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'issued', attempts: 2, error: null });
});

test('a lost answer never becomes a second invoice: the draft is unknown until Számlázz.hu is asked', async () => {
  const tables = wire();
  const sz = szamlazz();
  sz.world.mood = 'lose'; // created at Számlázz.hu, the answer never arrives
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).body;
  const r = await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash });
  expect(r.status).toBe(202);
  expect(r.body).toMatchObject({ ok: false, code: 'UNKNOWN' });
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'unknown', error: 'timeout' });
  sz.world.mood = 'ok';

  // Issue cannot be pressed again, the draft cannot be edited or thrown away.
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).body.code).toBe('UNSETTLED');
  expect((await call({ op: 'draft', issuer_id: ISSUER, draft_id: d.draft_id, doc: form() })).body.code).toBe('LOCKED');
  expect((await call({ op: 'discard', draft_id: d.draft_id })).body.code).toBe('LOCKED');
  expect(sz.creates()).toHaveLength(1);

  // Settled by a read: the document carrying the draft's id is there.
  const s = await call({ op: 'settle', draft_id: d.draft_id });
  expect(s.body).toMatchObject({ ok: true, state: 'issued', number: 'E-STR-2026-8' });
  expect(sz.of('action-szamla_agent_xml')[0].xml).toContain(`<szamlaKulsoAzon>${d.draft_id}</szamlaKulsoAzon>`);
  expect(sz.of('action-szamla_agent_xml')[0].xml).not.toContain('<szamlaszam>');
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'issued', number: 'E-STR-2026-8' });
  expect(tables.billing_invoices.map((i) => i.number)).toEqual(['E-STR-2026-8']);
  expect(sz.creates()).toHaveLength(1);
});

test('a lost request that never arrived: still unknown for a minute, then a draft again — and only then can it be issued', async () => {
  const tables = wire();
  const sz = szamlazz();
  sz.world.mood = 'drop';
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).body;
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).status).toBe(202);
  sz.world.mood = 'ok';

  // Too soon to say it did not land: a slow request may still arrive.
  let s = await call({ op: 'settle', draft_id: d.draft_id });
  expect(s.body).toMatchObject({ ok: true, state: 'unknown' });
  expect(s.body.wait_ms).toBeGreaterThan(0);
  expect(tables.billing_drafts[0].state).toBe('unknown');

  tables.billing_drafts[0].updated_at = new Date(Date.now() - 61_000).toISOString();
  s = await call({ op: 'settle', draft_id: d.draft_id });
  expect(s.body).toMatchObject({ ok: true, state: 'draft', landed: false });
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).body).toMatchObject({ ok: true, number: 'E-STR-2026-8' });
  expect(sz.creates()).toHaveLength(2); // the dropped one and this one: one document
  expect(sz.world.docs.size).toBe(1);

  // A function that died mid-issue leaves "issuing": after a while it is settled the same way.
  const tables2 = wire();
  const d2 = (await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).body;
  Object.assign(tables2.billing_drafts[0], { state: 'issuing', updated_at: new Date(Date.now() - 5_000).toISOString() });
  expect((await call({ op: 'settle', draft_id: d2.draft_id })).body).toMatchObject({ state: 'issuing' });
  tables2.billing_drafts[0].updated_at = new Date(Date.now() - 90_000).toISOString();
  expect((await call({ op: 'settle', draft_id: d2.draft_id })).body).toMatchObject({ state: 'draft', landed: false });
});

/* =============================================================== a preview */

test('a preview is Számlázz.hu\'s own PDF and creates nothing', async () => {
  const tables = wire();
  const sz = szamlazz();
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form({ buyer: { ...form().buyer, send_email: true } }) })).body;
  const r = await call({ op: 'preview_pdf', draft_id: d.draft_id });
  expect(r.status).toBe(200);
  expect(r.res.headers.get('content-type')).toBe('application/pdf');
  expect(Buffer.from(await r.res.arrayBuffer()).toString()).toBe('%PDF-1.4 preview');
  expect(sz.sent).toHaveLength(1);
  expect(sz.sent[0].xml).toContain('<elonezetpdf>true</elonezetpdf>');
  expect(sz.sent[0].xml).toContain('<sendEmail>false</sendEmail>');
  expect(sz.world.docs.size).toBe(0);
  expect(tables.billing_drafts[0].state).toBe('draft');
  expect(tables.billing_invoices).toEqual([]);

  // A refusal (a wrong prefix, say) is shown before anything is issued.
  sz.world.mood = 'refuse';
  expect((await call({ op: 'preview_pdf', draft_id: d.draft_id })).body).toMatchObject({ code: 'AGENT', agent_code: 202 });
  expect(tables.billing_drafts[0].state).toBe('draft');
});

test('should a preview ever create a document, it is not hidden: the ledger reads it and the draft is closed', async () => {
  const tables = wire();
  const sz = szamlazz();
  sz.world.mood = 'preview-issues';
  const d = (await call({ op: 'draft', issuer_id: ISSUER, doc: form() })).body;
  const r = await call({ op: 'preview_pdf', draft_id: d.draft_id });
  expect(r.status).toBe(409);
  expect(r.body).toMatchObject({ ok: false, code: 'PREVIEW_ISSUED', number: 'E-STR-2026-8' });
  expect(tables.billing_invoices.map((i) => i.number)).toEqual(['E-STR-2026-8']);
  expect(tables.billing_drafts[0]).toMatchObject({ state: 'issued', number: 'E-STR-2026-8' });
  sz.world.mood = 'ok';
  // It cannot now be issued a second time from the same draft.
  expect((await call({ op: 'issue', draft_id: d.draft_id, hash: d.hash })).body).toMatchObject({ again: true, number: 'E-STR-2026-8' });
  expect(sz.creates()).toHaveLength(0);
});

/* ================================================== reversal and deletion */

const ledgerRow = (number: string, over: Row = {}) => ({ id: uuid(), issuer_id: ISSUER, number, kind: 'invoice', cancelled: false, test: false, e_invoice: true, currency: 'HUF', gross: 300000, paid: 0, buyer_email: 'kiss@example.invalid', ...over });
const held = (number: string, over: Partial<Doc> = {}): Doc => ({ number, tipus: 'SZ', gross: 300000, buyer: 'Kiss Kft.', payments: [], cancelled: false, ...over });

test('a reversal names its invoice; the storno is read into the ledger and the original is reversed', async () => {
  const inv = ledgerRow('E-STR-2026-5');
  const pro = ledgerRow('D-STR-2', { kind: 'proforma' });
  const tables = wire({ billing_invoices: [inv, pro] });
  const sz = szamlazz([held('E-STR-2026-5'), held('D-STR-2', { tipus: 'D' })]);

  expect((await call({ op: 'storno', invoice_id: inv.id })).body.code).toBe('CONFIRM');
  expect((await call({ op: 'storno', invoice_id: inv.id, confirm: 'E-STR-2026-6' })).status).toBe(400);
  expect((await call({ op: 'storno', invoice_id: pro.id, confirm: 'D-STR-2' })).body.code).toBe('NOT_REVERSIBLE');
  expect(sz.sent).toEqual([]);

  const r = await call({ op: 'storno', invoice_id: inv.id, confirm: 'E-STR-2026-5', reason: 'Téves összeg' });
  expect(r.body).toMatchObject({ ok: true, number: 'E-STR-2026-8', emailed: null });
  const xml = sz.of('action-szamla_agent_st')[0].xml;
  expect(order(xml, 'fejlec')).toEqual(['szamlaszam', 'keltDatum', 'megjegyzes', 'tipus']);
  expect(xml).toContain('<szamlaszam>E-STR-2026-5</szamlaszam>');
  expect(xml).toContain('<megjegyzes>Téves összeg</megjegyzes>');
  // Not asked to: the buyer gets no e-mail about it.
  expect(xml).not.toContain('<vevo>');
  expect(tables.billing_invoices.find((i) => i.number === 'E-STR-2026-8')).toMatchObject({ kind: 'storno', source: 'portal' });
  expect(inv.cancelled).toBe(true);
  // A reversed invoice is not reversed again.
  expect((await call({ op: 'storno', invoice_id: inv.id, confirm: 'E-STR-2026-5' })).body.code).toBe('NOT_REVERSIBLE');
  expect(sz.of('action-szamla_agent_st')).toHaveLength(1);
});

test('a reversal can e-mail the buyer; an unknown outcome is said, and the next sync looks for the storno', async () => {
  const a = ledgerRow('E-STR-2026-5');
  const b = ledgerRow('E-STR-2026-6');
  const tables = wire({ billing_invoices: [a, b] });
  const sz = szamlazz([held('E-STR-2026-5'), held('E-STR-2026-6')]);
  const r = await call({ op: 'storno', invoice_id: a.id, confirm: 'E-STR-2026-5', send_email: true });
  expect(r.body).toMatchObject({ ok: true, emailed: 'kiss@example.invalid' });
  expect(sz.of('action-szamla_agent_st')[0].xml).toContain('<vevo><email>kiss@example.invalid</email></vevo>');

  sz.world.mood = 'lose';
  tables.billing_series[0].probed_at = '2026-06-01T08:00:00Z';
  const lost = await call({ op: 'storno', invoice_id: b.id, confirm: 'E-STR-2026-6' });
  expect(lost.status).toBe(202);
  expect(lost.body.code).toBe('UNKNOWN');
  expect(tables.billing_series[0].probed_at).toBeNull();
  // Reading the invoice again shows what happened.
  expect((await call({ op: 'refresh', invoice_id: b.id })).body).toMatchObject({ ok: true, gone: false });
  expect(b.cancelled).toBe(true);
});

test('a pro forma is deleted, not reversed — and "already gone" is the same good news', async () => {
  const pro = ledgerRow('D-STR-2', { kind: 'proforma' });
  const inv = ledgerRow('E-STR-2026-5');
  wire({ billing_invoices: [pro, inv] });
  const sz = szamlazz([held('D-STR-2', { tipus: 'D' })]);
  expect((await call({ op: 'delete_proforma', invoice_id: inv.id, confirm: 'E-STR-2026-5' })).body.code).toBe('NOT_PROFORMA');
  expect((await call({ op: 'delete_proforma', invoice_id: pro.id, confirm: 'nem az' })).body.code).toBe('CONFIRM');
  expect(sz.sent).toEqual([]);
  expect((await call({ op: 'delete_proforma', invoice_id: pro.id, confirm: 'D-STR-2' })).body).toEqual({ ok: true });
  expect(sz.world.docs.has('D-STR-2')).toBe(false);
  expect(pro.cancelled).toBe(true);

  const other = ledgerRow('D-STR-3', { kind: 'proforma' });
  wire({ billing_invoices: [other] });
  szamlazz([]);
  expect((await call({ op: 'delete_proforma', invoice_id: other.id, confirm: 'D-STR-3' })).body).toEqual({ ok: true });
  expect(other.cancelled).toBe(true);
});

/* ================================================================ payments */

test('a payment: read first — never more than is owed, never the same one twice', async () => {
  const inv = ledgerRow('E-STR-2026-5');
  const tables = wire({ billing_invoices: [inv] });
  const sz = szamlazz([held('E-STR-2026-5', { payments: [[plus(-3), 100000]] })]);
  const pay = (over: Row) => call({ op: 'pay', invoice_id: inv.id, confirm: 'E-STR-2026-5', date: TODAY, amount: 200000, ...over });

  expect((await pay({ confirm: 'más' })).body.code).toBe('CONFIRM');
  expect((await pay({ date: plus(1) })).body.errors).toEqual([{ field: 'date', code: 'date' }]);
  expect((await pay({ amount: 0 })).body.errors).toEqual([{ field: 'amount', code: 'invalid' }]);
  expect((await pay({ amount: 1000.5 })).body.errors).toEqual([{ field: 'amount', code: 'invalid' }]);
  expect(sz.sent).toEqual([]);

  // The ledger thought nothing was paid; Számlázz.hu knows of 100 000.
  let r = await pay({ amount: 250000 });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ code: 'OVER', owed: 200000 });
  expect(inv.paid).toBe(100000); // the ledger caught up on the way
  r = await pay({ date: plus(-3), amount: 100000 });
  expect(r.body.code).toBe('DUPLICATE');
  expect(sz.of('action-szamla_agent_kifiz')).toEqual([]);

  r = await pay({ title: 'készpénz', note: 'pénztár' });
  expect(r.body).toMatchObject({ ok: true, owed: 0, became_invoice: false });
  const xml = sz.of('action-szamla_agent_kifiz')[0].xml;
  expect(order(xml, 'beallitasok')).toEqual(['szamlaagentkulcs', 'szamlaszam', 'additiv', 'valaszVerzio']);
  expect(xml).toContain('<additiv>true</additiv>');
  expect(order(xml, 'kifizetes')).toEqual(['datum', 'jogcim', 'osszeg', 'leiras']);
  expect(xml).toContain(`<datum>${TODAY}</datum><jogcim>készpénz</jogcim><osszeg>200000</osszeg><leiras>pénztár</leiras>`);
  expect(inv.paid).toBe(300000);
  // Sent again (a retry after a lost answer): refused as a duplicate, nothing recorded twice.
  expect((await pay({})).body.code).toMatch(/OVER|DUPLICATE/);
  expect(sz.of('action-szamla_agent_kifiz')).toHaveLength(1);
  expect(tables.billing_invoices).toHaveLength(1);
});

test('a second identical payment on purpose needs saying so; a reversed invoice takes none', async () => {
  const inv = ledgerRow('E-STR-2026-5');
  const dead = ledgerRow('E-STR-2026-6');
  wire({ billing_invoices: [inv, dead] });
  const sz = szamlazz([held('E-STR-2026-5', { payments: [[TODAY, 100000]] }), held('E-STR-2026-6', { cancelled: true })]);
  expect((await call({ op: 'pay', invoice_id: inv.id, confirm: 'E-STR-2026-5', date: TODAY, amount: 100000 })).body.code).toBe('DUPLICATE');
  expect((await call({ op: 'pay', invoice_id: inv.id, confirm: 'E-STR-2026-5', date: TODAY, amount: 100000, again: true })).body).toMatchObject({ ok: true, owed: 100000 });
  // Reversed in Számlázz.hu since the ledger last looked.
  expect((await call({ op: 'pay', invoice_id: dead.id, confirm: 'E-STR-2026-6', date: TODAY, amount: 1 })).body.code).toBe('NOT_PAYABLE');
  expect(dead.cancelled).toBe(true);
  expect(sz.of('action-szamla_agent_kifiz')).toHaveLength(1);
});

test('a paid pro forma becomes an invoice in Számlázz.hu: the pro forma is closed and the invoice is read', async () => {
  const pro = ledgerRow('D-STR-2', { kind: 'proforma' });
  const tables = wire({ billing_invoices: [pro] });
  const sz = szamlazz([held('D-STR-2', { tipus: 'D' })]);
  const r = await call({ op: 'pay', invoice_id: pro.id, confirm: 'D-STR-2', date: TODAY, amount: 300000 });
  expect(r.body).toMatchObject({ ok: true, became_invoice: true });
  expect(pro.cancelled).toBe(true);
  // The walk was sent to look at once: the new invoice is in the ledger.
  expect(sz.world.docs.has('E-STR-2026-8')).toBe(true);
  expect(tables.billing_invoices.map((i) => i.number).sort()).toEqual(['D-STR-2', 'E-STR-2026-8']);
});

test('every issuing operation is the issuer\'s own account\'s alone, and needs a connected key', async () => {
  const inv = ledgerRow('E-STR-2026-5');
  wire({ billing_invoices: [inv] }, { mine: false });
  const sz = szamlazz([held('E-STR-2026-5')]);
  for (const op of ['storno', 'delete_proforma', 'pay', 'refresh']) {
    expect((await call({ op, invoice_id: inv.id, confirm: 'E-STR-2026-5', date: TODAY, amount: 1 })).status, op).toBe(404);
  }
  expect((await call({ op: 'storno', invoice_id: 'nem-uuid', confirm: 'x' })).status).toBe(404);
  wire({ billing_invoices: [inv], billing_issuer_keys: [] });
  expect((await call({ op: 'storno', invoice_id: inv.id, confirm: 'E-STR-2026-5' })).body.code).toBe('NOT_CONNECTED');
  expect(sz.sent).toEqual([]);
});
