// =============================================================================
// Számlázz.hu — the Számla Agent client and the import walk
// (20261211000100_billing.sql, supabase/BILLING.md). Pure except for `__net`,
// which the tests replace.
//
//   sealKey / openKey   AES-256-GCM with BILLING_TOKEN_KEY (32 bytes, base64):
//                       the Agent key is never stored in clear
//   ipnToken            the secret in the payment-notice URL, per issuer (HMAC)
//   queryXml            one action-szamla_agent_xml call → found | missing | error
//   parseXml            a small XML reader (elements and text; no attributes)
//   parseInvoice        a <szamla> answer → the document billing_store_invoice() takes
//   splitNumber         "E-STR-2026-12" → { prefix: 'E-STR', year: 2026, n: 12 }
//   walk                read each PREFIX-YEAR-N series from where it stopped
//   refreshOpen         read again the unpaid invoices not read for a day
//   nudge               let the next walk ask for this year's next numbers now
//
// The Agent API has no "list invoices": a document is asked for by its number.
// Hungarian invoice numbers have no gaps, so the walk asks for N+1 until
// Számlázz.hu answers "unknown number" (error 7). Each number is asked for once
// per walk; the current year's next number at most once a day (or on "sync
// now", or after a payment notice names a number not yet read). Errors are not
// retried in a loop (the Agent documentation asks for that): the issuer's
// `last_error` is set and the next scheduled run tries again.
// =============================================================================
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export const AGENT_URL = 'https://www.szamlazz.hu/szamla/';
export const __net = { fetch: (...args) => globalThis.fetch(...args) };

const env = (k) => (typeof process !== 'undefined' ? process.env[k] : undefined);
const b64u = (buf) => Buffer.from(buf).toString('base64url');

/* ================================================================ secrets */

function secret() {
  const raw = env('BILLING_TOKEN_KEY');
  if (!raw) throw new Error('BILLING_TOKEN_KEY is not set');
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('BILLING_TOKEN_KEY must be 32 bytes, base64');
  return k;
}

export function sealKey(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secret(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1.${b64u(iv)}.${b64u(c.getAuthTag())}.${b64u(body)}`;
}

export function openKey(sealed) {
  const [v, iv, tag, body] = String(sealed).split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('not a sealed key');
  const d = createDecipheriv('aes-256-gcm', secret(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

/** The secret part of an issuer's payment-notice URL. Stable; changes only with BILLING_TOKEN_KEY. */
export function ipnToken(issuerId) {
  return createHmac('sha256', secret()).update(`szamlazz-ipn:${issuerId}`).digest('base64url').slice(0, 32);
}

/** An Agent key as Számlázz.hu issues them: lowercase letters, digits and a few separators. */
export function keyLooksRight(key) {
  return typeof key === 'string' && /^[a-z0-9_-]{20,200}$/.test(key);
}

/* ============================================================ XML reading */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

/**
 * Elements and their text, namespaces dropped, attributes ignored — all the
 * Agent's answers need. Returns the root { name, children, text }.
 */
export function parseXml(xml) {
  const src = String(xml);
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { stack.at(-1).text += decode(src.slice(i)); break; }
    if (lt > i) stack.at(-1).text += decode(src.slice(i, lt));
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt);
      if (end === -1) throw new Error('xml: open CDATA');
      stack.at(-1).text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (src.startsWith('<!--', lt)) { const end = src.indexOf('-->', lt); i = end === -1 ? src.length : end + 3; continue; }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') { const end = src.indexOf('>', lt); i = end === -1 ? src.length : end + 1; continue; }
    const gt = src.indexOf('>', lt);
    if (gt === -1) throw new Error('xml: open tag');
    const raw = src.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (raw[0] === '/') {
      const name = raw.slice(1).trim().replace(/^.*:/, '');
      const top = stack.pop();
      if (!top || top.name !== name) throw new Error(`xml: </${name}> does not close <${top?.name}>`);
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const name = raw.replace(/\/$/, '').split(/\s/)[0].replace(/^.*:/, '');
    const node = { name, children: [], text: '' };
    stack.at(-1).children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1) throw new Error('xml: unclosed element');
  return root;
}

export const el = (node, name) => node?.children.find((c) => c.name === name) ?? null;
export const els = (node, name) => node?.children.filter((c) => c.name === name) ?? [];
const txt = (node, name) => { const v = el(node, name)?.text.trim(); return v ? v : null; };
const num = (node, name) => {
  const v = txt(node, name);
  if (v === null) return null;
  const n = Number(v.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const bool = (node, name) => txt(node, name) === 'true';
const date = (node, name) => { const v = txt(node, name); return v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null; };

const address = (c) => (c ? [txt(c, 'irsz'), txt(c, 'telepules')].filter(Boolean).join(' ') + (txt(c, 'cim') ? `, ${txt(c, 'cim')}` : '') : null) || null;
const currency = (v) => { const c = String(v ?? '').trim().toUpperCase(); return c === 'FT' || c === '' ? 'HUF' : (/^[A-Z]{3}$/.test(c) ? c : 'HUF'); };

/** A <szamla> answer → the document billing_store_invoice() stores. */
export function parseInvoice(xml) {
  const root = typeof xml === 'string' ? parseXml(xml) : xml;
  const sz = el(root, 'szamla');
  if (!sz) throw new Error('not a szamla document');
  const alap = el(sz, 'alap');
  const vevo = el(sz, 'vevo');
  const total = el(el(sz, 'osszegek'), 'totalossz');
  if (!alap || !txt(alap, 'szamlaszam')) throw new Error('szamla without a number');
  return {
    number: txt(alap, 'szamlaszam'),
    tipus: txt(alap, 'tipus'),
    e_invoice: num(alap, 'eszamla') === 3 || num(alap, 'eszamla') === 2,
    issued_on: date(alap, 'kelt'),
    fulfilled_on: date(alap, 'telj'),
    due_on: date(alap, 'fizh'),
    payment_method: txt(alap, 'fizmodunified') ?? txt(alap, 'fizmod'),
    currency: currency(txt(alap, 'devizanem')),
    exchange_rate: num(alap, 'devizaarf'),
    note: txt(alap, 'megjegyzes'),
    test: bool(alap, 'teszt'),
    cancelled: bool(alap, 'sztornozott'),
    ref_number: txt(alap, 'hivszamlaszam'),
    proforma_number: txt(alap, 'hivdijbekszam'),
    order_number: txt(alap, 'rendelesszam'),
    seller_tax_number: txt(el(sz, 'szallito'), 'adoszam'),
    buyer: {
      name: txt(vevo, 'nev') ?? '',
      tax_number: txt(vevo, 'adoszam'),
      email: txt(vevo, 'email'),
      address: address(el(vevo, 'cim')),
      ref: txt(vevo, 'azonosito') ?? txt(vevo, 'id'),
    },
    totals: { net: num(total, 'netto') ?? 0, vat: num(total, 'afa') ?? 0, gross: num(total, 'brutto') ?? 0 },
    items: els(el(sz, 'tetelek'), 'tetel').map((t) => ({
      name: txt(t, 'nev') ?? '',
      qty: num(t, 'mennyiseg'),
      unit: txt(t, 'mennyisegiegyseg'),
      unit_price: num(t, 'nettoegysegar'),
      vat_rate: txt(t, 'afatipus') ?? txt(t, 'afakulcs'),
      net: num(t, 'netto'),
      vat: num(t, 'afa'),
      gross: num(t, 'brutto'),
    })),
    payments: els(el(sz, 'kifizetesek'), 'kifizetes').map((k) => ({
      paid_on: date(k, 'datum'),
      method: txt(k, 'jogcim'),
      amount: num(k, 'osszeg'),
      note: txt(k, 'megjegyzes'),
      bank_account: txt(k, 'bankszamlaszam'),
    })),
  };
}

/* ============================================================ the Agent */

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A document by its number — or, with `externalId`, by the id the Portal gave
 * it when it asked for it to be issued (<szamlaKulsoAzon>, szamlazz-writes.mjs):
 * how a lost answer is settled without issuing twice.
 */
export function queryXmlRequest(key, number, { pdf = false, externalId = null } = {}) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<xmlszamlaxml xmlns="http://www.szamlazz.hu/xmlszamlaxml" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'
    + ' xsi:schemaLocation="http://www.szamlazz.hu/xmlszamlaxml https://www.szamlazz.hu/szamla/docs/xsds/agentxml/xmlszamlaxml.xsd">\n'
    + `  <szamlaagentkulcs>${esc(key)}</szamlaagentkulcs>\n`
    + (externalId ? '' : `  <szamlaszam>${esc(number)}</szamlaszam>\n`)
    + `  <pdf>${pdf ? 'true' : 'false'}</pdf>\n`
    + (externalId ? `  <szamlaKulsoAzon>${esc(externalId)}</szamlaKulsoAzon>\n` : '')
    + '</xmlszamlaxml>\n';
}

/** An error answer in any of the Agent's shapes → { code, message } (or null when it is not one). */
export function agentError(headers, body) {
  const h = (k) => headers?.get?.(k) ?? null;
  const hc = h('szlahu_error_code');
  if (hc) return { code: Number(hc) || null, message: decodeURIComponent(String(h('szlahu_error') ?? '')).slice(0, 300) || null };
  const text = String(body ?? '');
  if (text.includes('<xmlszamlavalasz') || text.includes('<hibakod')) {
    try {
      const r = parseXml(text);
      const v = el(r, 'xmlszamlavalasz') ?? r;
      if (txt(v, 'sikeres') === 'true') return null;
      return { code: num(v, 'hibakod'), message: (txt(v, 'hibauzenet') ?? '').slice(0, 300) || null };
    } catch { /* fall through */ }
  }
  const m = text.match(/\[ERR\]([\s\S]*?)(-{4,}|$)/);
  if (m) {
    const code = text.match(/(?:hibak[oó]d|error code)\D{0,5}(\d+)/i);
    return { code: code ? Number(code[1]) : null, message: m[1].trim().slice(0, 300) || null };
  }
  return null;
}

export const NOT_FOUND = 7;

/**
 * One document by its number. → { kind: 'found', doc, pdf? } | { kind: 'missing' }
 * | { kind: 'error', code, message }. Never throws for an Agent or network error.
 */
export async function queryXml(key, number, { pdf = false, externalId = null } = {}) {
  const form = new FormData();
  form.append('action-szamla_agent_xml', new Blob([queryXmlRequest(key, number, { pdf, externalId })], { type: 'text/xml' }), 'request.xml');
  let res;
  let text;
  try {
    res = await __net.fetch(AGENT_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(15_000) });
    text = await res.text();
  } catch (e) {
    return { kind: 'error', code: null, message: e?.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  const err = agentError(res.headers, text);
  if (err) return err.code === NOT_FOUND ? { kind: 'missing' } : { kind: 'error', ...err };
  if (!res.ok) return { kind: 'error', code: null, message: `http ${res.status}` };
  try {
    const root = parseXml(text);
    const doc = parseInvoice(root);
    const out = { kind: 'found', doc };
    if (pdf) out.pdf = (el(el(root, 'szamla'), 'pdf')?.text ?? '').replace(/\s/g, '') || null;
    return out;
  } catch {
    return { kind: 'error', code: null, message: 'unreadable answer' };
  }
}

/** "E-STR-2026-12" → { prefix: 'E-STR', year: 2026, n: 12 }; null for anything else. */
export function splitNumber(number) {
  const m = String(number ?? '').trim().match(/^([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)-(\d{4})-(\d{1,7})$/);
  return m ? { prefix: m[1], year: Number(m[2]), n: Number(m[3]) } : null;
}

/* ============================================================== the walk */

const DAY_MS = 24 * 3600_000;
const PROBE_EVERY_MS = 20 * 3600_000;
const budapestYear = (now) => Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Budapest', year: 'numeric' }).format(now));

/** → the invoice row's id. */
export async function store(db, issuerId, doc, source) {
  const { data, error } = await db.rpc('billing_store_invoice', { p_issuer: issuerId, p_doc: doc, p_source: source });
  if (error) throw new Error(`store ${error.code ?? ''} ${error.message ?? ''}`.trim());
  return typeof data === 'string' ? data : null;
}

async function fail(db, issuerId, message) {
  await db.from('billing_issuers').update({ last_error: String(message).slice(0, 300) }).eq('id', issuerId);
}

/**
 * Read every series of one issuer forward from where it stopped, until the
 * time budget runs out. `force` asks for the current year's next number even
 * if it was asked for within the last day.
 * → { read, done, error }
 */
export async function walk(db, issuer, key, { deadline, now = new Date(), force = false } = {}) {
  const thisYear = budapestYear(now);
  const { data: rows, error } = await db.from('billing_series').select('prefix, year, last_n, complete, probed_at').eq('issuer_id', issuer.id);
  if (error) return { read: 0, done: false, error: `series ${error.code}` };
  const known = new Map((rows ?? []).map((r) => [`${r.prefix}|${r.year}`, r]));
  let read = 0;
  let done = true;
  for (const prefix of issuer.prefixes ?? []) {
    for (let year = Math.max(2000, issuer.first_year); year <= thisYear; year++) {
      let s = known.get(`${prefix}|${year}`);
      if (!s) {
        s = { prefix, year, last_n: 0, complete: false, probed_at: null };
        const { error: e } = await db.from('billing_series').upsert({ issuer_id: issuer.id, prefix, year, last_n: 0 }, { onConflict: 'issuer_id,prefix,year', ignoreDuplicates: true });
        if (e) return { read, done: false, error: `series ${e.code}` };
      }
      if (s.complete) continue;
      if (year === thisYear && !force && s.probed_at && now - new Date(s.probed_at) < PROBE_EVERY_MS) continue;
      for (;;) {
        if (Date.now() >= deadline) return { read, done: false, error: null };
        const number = `${prefix}-${year}-${s.last_n + 1}`;
        const r = await queryXml(key, number);
        if (r.kind === 'error') {
          await fail(db, issuer.id, `${number}: ${r.code ?? ''} ${r.message ?? ''}`.trim());
          return { read, done: false, error: r.message ?? 'agent' };
        }
        if (r.kind === 'missing') {
          const patch = year < thisYear ? { complete: true, probed_at: now.toISOString() } : { probed_at: now.toISOString() };
          await db.from('billing_series').update(patch).eq('issuer_id', issuer.id).eq('prefix', prefix).eq('year', year);
          break;
        }
        await store(db, issuer.id, r.doc, 'import');
        s.last_n += 1;
        read += 1;
        await db.from('billing_series').update({ last_n: s.last_n }).eq('issuer_id', issuer.id).eq('prefix', prefix).eq('year', year);
      }
    }
  }
  return { read, done, error: null };
}

/** Read again the unpaid invoices that were last read more than a day ago (a missed payment notice). */
export async function refreshOpen(db, issuer, key, { deadline, now = new Date(), limit = 15 } = {}) {
  const { data, error } = await db.from('billing_invoices').select('number')
    .eq('issuer_id', issuer.id).is('paid_on', null).eq('cancelled', false).gt('gross', 0)
    .in('kind', ['invoice', 'advance', 'final', 'corrective'])
    .lt('fetched_at', new Date(now.getTime() - DAY_MS).toISOString())
    .order('fetched_at', { ascending: true }).limit(limit);
  if (error) return { refreshed: 0 };
  let refreshed = 0;
  for (const { number } of data ?? []) {
    if (Date.now() >= deadline) break;
    const r = await queryXml(key, number);
    if (r.kind === 'found') { await store(db, issuer.id, r.doc, 'import'); refreshed += 1; }
    else if (r.kind === 'error') { await fail(db, issuer.id, `${number}: ${r.code ?? ''} ${r.message ?? ''}`.trim()); break; }
  }
  return { refreshed };
}

/** The sealed key of an issuer, opened; null when not connected. Server key only. */
export async function issuerKey(db, issuerId) {
  const { data, error } = await db.from('billing_issuer_keys').select('key_enc').eq('issuer_id', issuerId).maybeSingle();
  if (error || !data) return null;
  try { return openKey(data.key_enc); } catch { return null; }
}

/** One issuer's step: the walk, then the safety-net refresh; the outcome on the issuer row. */
export async function syncIssuer(db, issuer, { deadline, now = new Date(), force = false } = {}) {
  const key = await issuerKey(db, issuer.id);
  if (!key) return { read: 0, refreshed: 0, done: false, error: 'not connected' };
  const w = await walk(db, issuer, key, { deadline, now, force });
  const f = w.error ? { refreshed: 0 } : await refreshOpen(db, issuer, key, { deadline, now });
  const patch = { synced_at: now.toISOString() };
  if (!w.error) patch.last_error = null;
  await db.from('billing_issuers').update(patch).eq('id', issuer.id);
  return { read: w.read, refreshed: f.refreshed, done: w.done, error: w.error };
}

/** A payment notice or a portal action named this number: read it now, and let the walk look again. */
export async function readOne(db, issuer, key, number, source) {
  const r = await queryXml(key, number);
  if (r.kind !== 'found') return r;
  r.id = await store(db, issuer.id, r.doc, source);
  const p = splitNumber(number);
  if (p) await db.from('billing_series').update({ probed_at: null }).eq('issuer_id', issuer.id).eq('prefix', p.prefix).eq('year', p.year);
  return r;
}

/**
 * Something was just issued in Számlázz.hu that the ledger has not read (a
 * storno, the invoice Számlázz.hu makes of a paid pro forma): the next walk
 * asks for this year's next numbers at once instead of once a day.
 */
export async function nudge(db, issuerId, now = new Date()) {
  await db.from('billing_series').update({ probed_at: null }).eq('issuer_id', issuerId).eq('year', budapestYear(now));
}
