// =============================================================================
// Számlázz.hu — issuing (supabase/BILLING.md, phase 4;
// 20261213000100_billing_issue.sql). Everything here CHANGES the bookkeeping:
// an issued invoice cannot be deleted, only reversed. So:
//
//   * NOTHING IS ISSUED UNSEEN. A document is first stored as a draft
//     (saveDraft): validated, its amounts computed here, and hashed. Issuing
//     (issueDraft) takes the draft's id AND the hash of what the person was
//     shown; a draft changed since then is refused. The Portal, Jarvis and the
//     Claude connector all come through these two steps.
//   * A PREVIEW IS NOT A TEST INVOICE. previewPdf asks Számlázz.hu for its own
//     PDF with <elonezetpdf>: no document is created, no e-mail is sent.
//   * NOTHING IS ISSUED TWICE. The draft's id travels as <szamlaKulsoAzon>;
//     when an answer is lost (timeout, the function killed), the draft is
//     "unknown" and settleDraft asks Számlázz.hu for the document with that
//     id before anything can be sent again. The claim draft → issuing is one
//     conditional UPDATE, so a double click sends once.
//   * A REVERSAL, A DELETION AND A PAYMENT NAME THEIR DOCUMENT: `confirm` must
//     be the document's number, as the person saw it.
//
// Not retried in a loop (the Agent documentation asks for that): each call is
// made once; an error is shown, an unknown outcome is settled by a read.
//
//   normalizeDoc     a form → the document as it will be issued, or errors
//   createXml / stornoXml / paymentXml / deleteProformaXml   the Agent's XML
//   agentPost        one write → ok | error (refused, nothing happened) | lost
//   saveDraft, discardDraft, previewPdf, issueDraft, settleDraft
//   reverseInvoice, deleteProforma, recordPayment, refreshInvoice
// =============================================================================
import { createHash } from 'node:crypto';
import { AGENT_URL, __net, agentError, el, esc, nudge, parseXml, queryXml, readOne, store, walk } from './szamlazz-lib.mjs';

/* ============================================================ the document */

/** <afakulcs> → the rate in percent. The Agent's own list (vat-rates); the common numeric rates only. */
export const VAT_CODES = {
  AAM: 0, TAM: 0, TAHK: 0, EUT: 0, EUKT: 0, 'F.AFA': 0, 'K.AFA': 0, HO: 0, EUE: 0, EUFADE: 0, EUFAD37: 0, ATK: 0, NAM: 0, EAM: 0,
  0: 0, 5: 5, 18: 18, 27: 27,
};
/** An issuer outside VAT (alanyi adómentes) charges none: AAM, or a code that says why Hungarian VAT does not apply. */
const AAM_CODES = ['AAM', 'TAHK', 'EUE', 'EUFADE', 'EUFAD37', 'HO', 'ATK'];
export const vatCodesFor = (issuer) => (issuer?.vat_status === 'vat' ? Object.keys(VAT_CODES).filter((c) => c !== 'AAM') : AAM_CODES);

export const CURRENCIES = ['HUF', 'EUR', 'USD', 'GBP', 'CHF'];
export const LANGUAGES = ['hu', 'en', 'de', 'it', 'ro', 'sk', 'hr', 'fr', 'es', 'cz', 'pl'];
/** <adoalany>: 1 has a Hungarian tax number · -1 has none (a private person) · 6 EU company · 7 company outside the EU · 0 not known. */
export const TAX_SUBJECT = { company: 1, person: -1, eu: 6, foreign: 7, unknown: 0 };
export const PAYMENT_TITLES = ['átutalás', 'készpénz', 'bankkártya', 'egyéb'];
const INVOICE_KINDS = ['invoice', 'advance', 'final', 'corrective'];
const MAX_ITEMS = 40;
const MAX_OPEN_DRAFTS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

export const budapestDay = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest' }).format(now);
const dayOk = (s) => typeof s === 'string' && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Text as it goes on a document: no control characters; one line unless it is a note.
const line = (v) => String(v ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
const lines = (v) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]+/g, ' ').trim();

const minorDigits = (currency) => (currency === 'HUF' ? 0 : 2);
const roundDiv = (n, d) => { const a = n < 0n ? -n : n; const q = (a + d / 2n) / d; return n < 0n ? -q : q; };
const decimalsOk = (v, digits) => Math.abs(v * 10 ** digits - Math.round(v * 10 ** digits)) < 1e-6;

/**
 * One line's amounts, the way the Agent checks them (rounding rules): net =
 * unit price × quantity, VAT = net × rate, gross = net + VAT — whole forints
 * for HUF, two decimals otherwise. Exact integer arithmetic, half away from zero.
 */
export function lineAmounts(unitPrice, qty, rate, currency) {
  const digits = minorDigits(currency);
  const raw = BigInt(Math.round(unitPrice * 100)) * BigInt(Math.round(qty * 10_000)); // in 1e-6
  const net = roundDiv(raw, 10n ** BigInt(6 - digits));
  const vat = roundDiv(net * BigInt(Math.round(rate * 10)), 1000n);
  const out = (n) => Number(n) / 10 ** digits;
  return { net: out(net), vat: out(vat), gross: out(net + vat) };
}

const sum = (list, digits) => Math.round(list.reduce((n, v) => n + v, 0) * 10 ** digits) / 10 ** digits;

/** "12345678-1-42" from that, or from eleven digits; null when it is neither. */
export function huTaxNumber(v) {
  const s = line(v).replace(/\s/g, '');
  const m = s.match(/^(\d{8})-?(\d)-?(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * A form (the Portal's, Jarvis's, the connector's) → the document exactly as
 * it will be issued, with its amounts. `errors` is [{ field, code }]; when it
 * is not empty there is no document. The issue date is not part of it: an
 * invoice is dated the day it is issued.
 */
export function normalizeDoc(input, issuer, { today = budapestDay() } = {}) {
  const errors = [];
  const bad = (field, code) => { errors.push({ field, code }); return null; };
  const src = input && typeof input === 'object' ? input : {};
  const text = (field, value, max, { required = false, multi = false } = {}) => {
    const s = multi ? lines(value) : line(value);
    if (!s) return required ? bad(field, 'required') : null;
    return s.length > max ? bad(field, 'too_long') : s;
  };

  const kind = src.kind === 'proforma' ? 'proforma' : src.kind === 'invoice' || src.kind === undefined ? 'invoice' : bad('kind', 'invalid');
  const prefix = /^[A-Za-z0-9]{1,12}(-[A-Za-z0-9]{1,12}){0,2}$/.test(line(src.prefix)) ? line(src.prefix) : bad('prefix', line(src.prefix) ? 'invalid' : 'required');
  const currency = CURRENCIES.includes(src.currency ?? 'HUF') ? (src.currency ?? 'HUF') : bad('currency', 'invalid');
  const language = LANGUAGES.includes(src.language ?? 'hu') ? (src.language ?? 'hu') : bad('language', 'invalid');
  const digits = minorDigits(currency ?? 'HUF');

  let fulfilled_on = dayOk(src.fulfilled_on) ? src.fulfilled_on : bad('fulfilled_on', src.fulfilled_on ? 'date' : 'required');
  if (fulfilled_on && Math.abs(dayDiff(today, fulfilled_on)) > 366) fulfilled_on = bad('fulfilled_on', 'date_far');
  let due_on = dayOk(src.due_on) ? src.due_on : bad('due_on', src.due_on ? 'date' : 'required');
  if (due_on && due_on < today) due_on = bad('due_on', 'due_before_today');
  if (due_on && dayDiff(today, due_on) > 366) due_on = bad('due_on', 'date_far');

  const b = src.buyer && typeof src.buyer === 'object' ? src.buyer : {};
  const tax_subject = Object.hasOwn(TAX_SUBJECT, b.tax_subject) ? b.tax_subject : bad('buyer.tax_subject', b.tax_subject ? 'invalid' : 'required');
  let tax_number = null;
  let eu_tax_number = null;
  if (tax_subject === 'company') {
    tax_number = huTaxNumber(b.tax_number) ?? bad('buyer.tax_number', line(b.tax_number) ? 'invalid' : 'required');
  } else if (tax_subject === 'eu') {
    const eu = line(b.eu_tax_number).replace(/\s/g, '').toUpperCase();
    eu_tax_number = /^[A-Z]{2}[A-Z0-9+*]{2,13}$/.test(eu) ? eu : bad('buyer.eu_tax_number', eu ? 'invalid' : 'required');
  } else if (tax_subject === 'foreign') {
    tax_number = text('buyer.tax_number', b.tax_number, 30);
  } else if (tax_subject === 'person' && (line(b.tax_number) || line(b.eu_tax_number))) {
    bad('buyer.tax_number', 'not_allowed');
  }
  let email = null;
  if (line(b.email)) {
    const list = line(b.email).split(/[,;]\s*/).map((s) => s.trim()).filter(Boolean);
    email = list.length <= 5 && list.every((a) => EMAIL.test(a) && a.length <= 120) ? list.join(',') : bad('buyer.email', 'invalid');
  }
  const send_email = Boolean(b.send_email);
  if (send_email && !email && !errors.some((e) => e.field === 'buyer.email')) bad('buyer.email', 'required');
  const buyer = {
    name: text('buyer.name', b.name, 200, { required: true }),
    country: text('buyer.country', b.country, 60),
    zip: text('buyer.zip', b.zip, 20, { required: true }),
    city: text('buyer.city', b.city, 80, { required: true }),
    address: text('buyer.address', b.address, 200, { required: true }),
    email, send_email, tax_subject, tax_number, eu_tax_number,
  };

  const m = src.email && typeof src.email === 'object' ? src.email : {};
  let reply_to = null;
  if (line(m.reply_to)) reply_to = EMAIL.test(line(m.reply_to)) && line(m.reply_to).length <= 120 ? line(m.reply_to) : bad('email.reply_to', 'invalid');
  const mail = send_email
    ? { subject: text('email.subject', m.subject, 200), body: text('email.body', m.body, 4000, { multi: true }), reply_to }
    : null;

  const allowed = vatCodesFor(issuer);
  const rawItems = Array.isArray(src.items) ? src.items : [];
  if (rawItems.length === 0) bad('items', 'required');
  if (rawItems.length > MAX_ITEMS) bad('items', 'too_many');
  const items = rawItems.slice(0, MAX_ITEMS).map((it, i) => {
    const f = (k) => `items.${i}.${k}`;
    const row = it && typeof it === 'object' ? it : {};
    const name = text(f('name'), row.name, 300, { required: true });
    const unit = text(f('unit'), row.unit ?? 'db', 20, { required: true });
    const note = text(f('note'), row.note, 500, { multi: true });
    const qty = Number(row.qty);
    const unit_price = Number(row.unit_price);
    const vat = String(row.vat ?? allowed[0]);
    const priceGiven = row.unit_price !== '' && row.unit_price !== null && row.unit_price !== undefined;
    let fine = true;
    if (!(Number.isFinite(qty) && qty > 0 && qty <= 1_000_000 && decimalsOk(qty, 4))) { bad(f('qty'), 'invalid'); fine = false; }
    if (!priceGiven) { bad(f('unit_price'), 'required'); fine = false; }
    else if (!(Number.isFinite(unit_price) && Math.abs(unit_price) <= 1_000_000_000 && decimalsOk(unit_price, 2))) { bad(f('unit_price'), 'invalid'); fine = false; }
    if (!allowed.includes(vat)) { bad(f('vat'), 'not_allowed'); fine = false; }
    const a = fine ? lineAmounts(unit_price, qty, VAT_CODES[vat], currency ?? 'HUF') : { net: 0, vat: 0, gross: 0 };
    return { name, qty, unit, unit_price, vat, note, net: a.net, vat_amount: a.vat, gross: a.gross };
  });
  const totals = {
    net: sum(items.map((i) => i.net), digits), vat: sum(items.map((i) => i.vat_amount), digits), gross: sum(items.map((i) => i.gross), digits),
  };
  if (errors.length === 0 && !(totals.gross > 0)) bad('items', 'total_not_positive');

  let link = null;
  const l = src.link && typeof src.link === 'object' ? src.link : null;
  if (l?.project_id) {
    if (kind === 'proforma') bad('link', 'not_allowed');
    else if (!UUID.test(String(l.project_id)) || (l.instalment_id && !UUID.test(String(l.instalment_id)))) bad('link', 'invalid');
    else link = { project_id: String(l.project_id).toLowerCase(), instalment_id: l.instalment_id ? String(l.instalment_id).toLowerCase() : null };
  }
  const from_proforma = kind === 'invoice' ? text('from_proforma', src.from_proforma, 60) : null;
  if (from_proforma && !/^[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(from_proforma)) bad('from_proforma', 'invalid');

  const doc = {
    kind, prefix, e_invoice: src.e_invoice !== false, fulfilled_on, due_on,
    payment_method: text('payment_method', src.payment_method ?? 'Átutalás', 40, { required: true }),
    currency, language,
    note: text('note', src.note, 2000, { multi: true }),
    order_number: text('order_number', src.order_number, 60),
    from_proforma, buyer, email: mail, items, totals, link,
  };
  return errors.length ? { doc: null, errors } : { doc, errors };
}

/** What the person is shown and what is issued are the same bytes: this is the proof asked for at issue. */
export const hashDoc = (issuerId, doc) => createHash('sha256').update(JSON.stringify([issuerId, doc])).digest('hex');

/* ================================================================= the XML */

const tag = (name, value) => (value === null || value === undefined || value === '' ? '' : `<${name}>${esc(value)}</${name}>`);
const head = (root, xsd) => '<?xml version="1.0" encoding="UTF-8"?>\n'
  + `<${root} xmlns="http://www.szamlazz.hu/${root}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`
  + ` xsi:schemaLocation="http://www.szamlazz.hu/${root} https://www.szamlazz.hu/szamla/docs/xsds/${xsd}">`;

/**
 * action-xmlagentxmlfile. The elements are in the schema's order (xmlszamla.xsd);
 * what is left out takes the account's own setting. `preview`: Számlázz.hu
 * makes the PDF and NO document (<elonezetpdf>), and no e-mail is sent.
 */
export function createXml(key, doc, { today, externalId = null, preview = false }) {
  const b = doc.buyer;
  const sends = !preview && b.send_email && Boolean(b.email);
  return `${head('xmlszamla', 'agent/xmlszamla.xsd')}
<beallitasok>${tag('szamlaagentkulcs', key)}<eszamla>${doc.e_invoice}</eszamla><szamlaLetoltes>${preview}</szamlaLetoltes><valaszVerzio>2</valaszVerzio>${preview ? '' : tag('szamlaKulsoAzon', externalId)}</beallitasok>
<fejlec>${tag('keltDatum', today)}${tag('teljesitesDatum', doc.fulfilled_on)}${tag('fizetesiHataridoDatum', doc.due_on)}${tag('fizmod', doc.payment_method)}${tag('penznem', doc.currency)}${tag('szamlaNyelve', doc.language)}${tag('megjegyzes', doc.note)}${doc.currency === 'HUF' ? '' : '<arfolyamBank>MNB</arfolyamBank>'}${tag('rendelesSzam', doc.order_number)}${tag('dijbekeroSzamlaszam', doc.from_proforma)}<elolegszamla>false</elolegszamla><vegszamla>false</vegszamla><helyesbitoszamla>false</helyesbitoszamla><dijbekero>${doc.kind === 'proforma'}</dijbekero>${tag('szamlaszamElotag', doc.prefix)}${preview ? '<elonezetpdf>true</elonezetpdf>' : ''}</fejlec>
<elado>${sends && doc.email ? tag('emailReplyto', doc.email.reply_to) + tag('emailTargy', doc.email.subject) + tag('emailSzoveg', doc.email.body) : ''}</elado>
<vevo>${tag('nev', b.name)}${tag('orszag', b.country)}${tag('irsz', b.zip)}${tag('telepules', b.city)}${tag('cim', b.address)}${preview ? '' : tag('email', b.email)}<sendEmail>${sends}</sendEmail><adoalany>${TAX_SUBJECT[b.tax_subject]}</adoalany>${tag('adoszam', b.tax_number)}${tag('adoszamEU', b.eu_tax_number)}</vevo>
<tetelek>${doc.items.map((i) => `<tetel>${tag('megnevezes', i.name)}<mennyiseg>${i.qty}</mennyiseg>${tag('mennyisegiEgyseg', i.unit)}<nettoEgysegar>${i.unit_price}</nettoEgysegar>${tag('afakulcs', i.vat)}<nettoErtek>${i.net}</nettoErtek><afaErtek>${i.vat_amount}</afaErtek><bruttoErtek>${i.gross}</bruttoErtek>${tag('megjegyzes', i.note)}</tetel>`).join('')}</tetelek>
</xmlszamla>
`;
}

/** action-szamla_agent_st. The buyer is e-mailed the storno only when `email` is given. */
export function stornoXml(key, invoice, { today, reason = null, email = null }) {
  return `${head('xmlszamlast', 'agentst/xmlszamlast.xsd')}
<beallitasok>${tag('szamlaagentkulcs', key)}<eszamla>${Boolean(invoice.e_invoice)}</eszamla><szamlaLetoltes>false</szamlaLetoltes><valaszVerzio>2</valaszVerzio></beallitasok>
<fejlec>${tag('szamlaszam', invoice.number)}${tag('keltDatum', today)}${tag('megjegyzes', reason)}<tipus>SS</tipus></fejlec>
${email ? `<elado></elado><vevo>${tag('email', email)}</vevo>` : ''}
</xmlszamlast>
`;
}

/** action-szamla_agent_kifiz. `additiv`: the payments already on the document stay. */
export function paymentXml(key, number, { date, title, amount, note = null }) {
  return `${head('xmlszamlakifiz', 'agentkifiz/xmlszamlakifiz.xsd')}
<beallitasok>${tag('szamlaagentkulcs', key)}${tag('szamlaszam', number)}<additiv>true</additiv><valaszVerzio>2</valaszVerzio></beallitasok>
<kifizetes>${tag('datum', date)}${tag('jogcim', title)}<osszeg>${amount}</osszeg>${tag('leiras', note)}</kifizetes>
</xmlszamlakifiz>
`;
}

/** action-szamla_agent_dijbekero_torlese. */
export function deleteProformaXml(key, number) {
  return `${head('xmlszamladbkdel', 'dijbekerodel/xmlszamladbkdel.xsd')}
<beallitasok>${tag('szamlaagentkulcs', key)}</beallitasok>
<fejlec>${tag('szamlaszam', number)}</fejlec>
</xmlszamladbkdel>
`;
}

/* ================================================================ one write */

const PROFORMA_GONE = 335;

/**
 * One write to the Agent, made once.
 *   { kind: 'ok', number, pdf }        Számlázz.hu did it
 *   { kind: 'error', code, message }   Számlázz.hu refused: nothing happened
 *   { kind: 'lost', message }          no readable answer: it MAY have happened
 */
export async function agentPost(field, xml, { timeout = 7_000 } = {}) {
  const form = new FormData();
  form.append(field, new Blob([xml], { type: 'text/xml' }), 'request.xml');
  let res;
  let buf;
  try {
    res = await __net.fetch(AGENT_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(Math.max(1_000, timeout)) });
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    return { kind: 'lost', message: e?.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  const header = (k) => {
    const v = res.headers.get(k);
    if (!v) return null;
    try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; }
  };
  const code = header('szlahu_error_code');
  if (code) return { kind: 'error', code: Number(code) || null, message: (header('szlahu_error') ?? '').slice(0, 300) || null };
  if ((res.headers.get('content-type') ?? '').includes('application/pdf') || buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    return { kind: 'ok', number: header('szlahu_szamlaszam'), pdf: buf };
  }
  const text = buf.toString('utf8');
  if (text.includes('<xmlszamlavalasz') || text.includes('<xmlszamladbkdelvalasz')) {
    try {
      const root = parseXml(text);
      const v = el(root, 'xmlszamlavalasz') ?? el(root, 'xmlszamladbkdelvalasz');
      const t = (name) => el(v, name)?.text.trim() || null;
      if (t('sikeres') === 'true') {
        const pdf = (t('pdf') ?? '').replace(/\s/g, '');
        return { kind: 'ok', number: t('szamlaszam') ?? header('szlahu_szamlaszam'), pdf: pdf ? Buffer.from(pdf, 'base64') : null };
      }
      if (t('sikeres') === 'false') return { kind: 'error', code: Number(t('hibakod')) || null, message: (t('hibauzenet') ?? '').slice(0, 300) || null };
    } catch { /* fall through: not an answer we can read */ }
  }
  const err = agentError(null, text);
  if (err) return { kind: 'error', ...err };
  if (res.ok && /^xmlagentresponse=DONE/.test(text.trim())) return { kind: 'ok', number: text.trim().split(';')[1]?.trim() || header('szlahu_szamlaszam'), pdf: null };
  if (res.ok && header('szlahu_szamlaszam')) return { kind: 'ok', number: header('szlahu_szamlaszam'), pdf: null };
  return { kind: 'lost', message: res.ok ? 'unreadable answer' : `http ${res.status}` };
}

/* ============================================================= the answers */

export const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store, max-age=0' },
});
const refused = (r) => json(422, { ok: false, code: 'AGENT', agent_code: r.code ?? null, message: r.message ?? null });
/** 202: sent, and Számlázz.hu's answer did not arrive. The caller settles it with a read; it must not simply send again. */
const unknown = (extra = {}) => json(202, { ok: false, code: 'UNKNOWN', ...extra });
const left = (cx) => cx.deadline - Date.now();

/* ================================================================ the draft */

const DRAFT_COLUMNS = 'id, issuer_id, origin, doc, hash, state, attempts, number, invoice_id, error, issued_at, updated_at';
/** The draft with the PERSON's session: row security answers whether it is theirs. */
export async function readDraft(user, id) {
  if (!UUID.test(String(id ?? ''))) return null;
  const { data } = await user.from('billing_drafts').select(DRAFT_COLUMNS).eq('id', id).maybeSingle();
  return data ?? null;
}

const sameBuyer = (doc, row) => (doc.buyer.tax_number
  ? row.buyer_tax_number === doc.buyer.tax_number
  : line(row.buyer_name).toLowerCase() === doc.buyer.name.toLowerCase());

/**
 * Validate, compute and keep. `cx` = { user, server, issuer, key, now, deadline }:
 * `user` reads with the person's session (what they may see), `server` writes.
 */
export async function saveDraft(cx, { draftId = null, input, origin = 'portal' }) {
  const today = budapestDay(cx.now);
  const { doc, errors } = normalizeDoc(input, cx.issuer, { today });
  if (!doc) return json(422, { ok: false, code: 'INVALID', errors });

  // The project and the pro forma are named by the person: they must be the person's to see.
  if (doc.link) {
    const { data: p } = await cx.user.from('projects').select('id, currency, program').eq('id', doc.link.project_id).maybeSingle();
    if (!p || p.program === 'impact') errors.push({ field: 'link', code: 'project' });
    else if (doc.link.instalment_id) {
      const { data: i } = await cx.user.from('project_instalments').select('id, project_id').eq('id', doc.link.instalment_id).maybeSingle();
      if (!i || i.project_id !== p.id) errors.push({ field: 'link', code: 'instalment' });
      else if (p.currency !== doc.currency) errors.push({ field: 'link', code: 'currency' });
    }
  }
  if (doc.from_proforma) {
    const { data: f } = await cx.user.from('billing_invoices').select('kind, cancelled').eq('issuer_id', cx.issuer.id).eq('number', doc.from_proforma).maybeSingle();
    if (!f || f.kind !== 'proforma' || f.cancelled) errors.push({ field: 'from_proforma', code: 'invalid' });
  }
  if (errors.length) return json(422, { ok: false, code: 'INVALID', errors });

  const warnings = [];
  const { data: near } = await cx.user.from('billing_invoices').select('number, kind, issued_on, buyer_name, buyer_tax_number')
    .eq('issuer_id', cx.issuer.id).eq('gross', doc.totals.gross).eq('currency', doc.currency).eq('cancelled', false).gte('issued_on', addDays(today, -14)).limit(20);
  const twin = (near ?? []).find((r) => (doc.kind === 'proforma' ? r.kind === 'proforma' : INVOICE_KINDS.includes(r.kind)) && sameBuyer(doc, r));
  if (twin) warnings.push({ code: 'possible_duplicate', number: twin.number, issued_on: twin.issued_on });
  if (Math.abs(dayDiff(today, doc.fulfilled_on)) > 31) warnings.push({ code: 'fulfilment_far' });

  const hash = hashDoc(cx.issuer.id, doc);
  let id = draftId;
  if (id) {
    const { data, error } = await cx.server.from('billing_drafts').update({ doc, hash, state: 'draft', error: null })
      .eq('id', id).eq('issuer_id', cx.issuer.id).in('state', ['draft', 'failed']).select('id');
    if (error) return json(502, { ok: false, code: 'STORE' });
    if (!data?.length) return json(409, { ok: false, code: 'LOCKED' });
  } else {
    const { data: open } = await cx.server.from('billing_drafts').select('id').eq('issuer_id', cx.issuer.id).in('state', ['draft', 'failed']).limit(MAX_OPEN_DRAFTS + 1);
    if ((open ?? []).length >= MAX_OPEN_DRAFTS) return json(409, { ok: false, code: 'TOO_MANY' });
    const { data, error } = await cx.server.from('billing_drafts').insert({ issuer_id: cx.issuer.id, origin, doc, hash }).select('id').single();
    if (error || !data) return json(502, { ok: false, code: 'STORE' });
    id = data.id;
  }
  return json(200, { ok: true, draft_id: id, hash, doc, warnings, today });
}

export async function discardDraft(cx, draft) {
  const { data, error } = await cx.server.from('billing_drafts').delete().eq('id', draft.id).in('state', ['draft', 'failed']).select('id');
  if (error) return json(502, { ok: false, code: 'STORE' });
  return data?.length ? json(200, { ok: true }) : json(409, { ok: false, code: 'LOCKED' });
}

/** Issued in Számlázz.hu: write it on the draft, read the document into the ledger, link it. */
async function finish(cx, draft, number, known = null) {
  if (draft.state !== 'issued') {
    await cx.server.from('billing_drafts').update({ state: 'issued', number, issued_at: cx.now.toISOString(), error: null }).eq('id', draft.id);
  }
  await nudge(cx.server, cx.issuer.id, cx.now); // whatever happens below, the next sync reads it
  let invoiceId = known;
  if (!invoiceId && left(cx) > 2_500) {
    const r = await readOne(cx.server, cx.issuer, cx.key, number, 'portal');
    if (r.kind === 'found') invoiceId = r.id;
  }
  let linked = false;
  if (invoiceId) {
    await cx.server.from('billing_drafts').update({ invoice_id: invoiceId }).eq('id', draft.id);
    if (draft.doc.link) {
      // With the person's session: the link rules of 20261212000100 decide.
      const { data } = await cx.user.from('billing_invoices').update({ project_id: draft.doc.link.project_id, instalment_id: draft.doc.link.instalment_id })
        .eq('id', invoiceId).select('id');
      linked = Boolean(data?.length);
    }
  }
  return json(200, {
    ok: true, state: 'issued', number, invoice_id: invoiceId, kind: draft.doc.kind,
    emailed: draft.doc.buyer.send_email ? draft.doc.buyer.email : null,
    link: draft.doc.link ? (linked ? 'linked' : invoiceId ? 'refused' : 'pending') : null,
  });
}

const STALE_AFTER_MS = 20_000;   // a function is long dead by then
const SETTLE_AFTER_MS = 60_000;  // a slow request may still land until then

/**
 * Számlázz.hu's own PDF of the draft, with NO document created. Should a
 * preview ever come back naming a document that now exists, it is read into
 * the ledger, the draft is closed, and the caller is told.
 */
export async function previewPdf(cx, draft) {
  if (!['draft', 'failed'].includes(draft.state)) return json(409, { ok: false, code: 'LOCKED' });
  const today = budapestDay(cx.now);
  if (draft.doc.due_on < today) return json(409, { ok: false, code: 'STALE' });
  const r = await agentPost('action-xmlagentxmlfile', createXml(cx.key, draft.doc, { today, preview: true }), { timeout: left(cx) - 1_500 });
  if (r.kind === 'lost') return json(502, { ok: false, code: 'UNREACHABLE' });
  if (r.kind === 'error') return refused(r);
  if (r.number && left(cx) > 2_000) {
    const { data: known } = await cx.server.from('billing_invoices').select('id').eq('issuer_id', cx.issuer.id).eq('number', r.number).maybeSingle();
    if (!known) {
      const q = await queryXml(cx.key, r.number);
      if (q.kind === 'found') {
        const id = await store(cx.server, cx.issuer.id, q.doc, 'portal');
        await cx.server.from('billing_drafts').update({ state: 'issued', number: r.number, invoice_id: id, issued_at: cx.now.toISOString(), error: 'issued by a preview' }).eq('id', draft.id);
        console.error('[szamlazz] a preview created a document');
        return json(409, { ok: false, code: 'PREVIEW_ISSUED', number: r.number });
      }
    }
  }
  if (!r.pdf) return json(502, { ok: false, code: 'NO_PDF' });
  return new Response(r.pdf, { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="elonezet.pdf"', 'cache-control': 'private, no-store, max-age=0' } });
}

/** Issue what was shown: `hash` is the proof. Sent once; a lost answer leaves the draft "unknown". */
export async function issueDraft(cx, draft, hash) {
  if (draft.state === 'issued') return json(200, { ok: true, state: 'issued', number: draft.number, invoice_id: draft.invoice_id, kind: draft.doc.kind, again: true });
  if (!['draft', 'failed'].includes(draft.state)) return json(409, { ok: false, code: 'UNSETTLED' });
  if (typeof hash !== 'string' || hash !== draft.hash) return json(409, { ok: false, code: 'CHANGED' });
  const today = budapestDay(cx.now);
  if (draft.doc.due_on < today) return json(409, { ok: false, code: 'STALE' });

  const { data: claimed, error } = await cx.server.from('billing_drafts').update({ state: 'issuing', attempts: (draft.attempts ?? 0) + 1, error: null })
    .eq('id', draft.id).eq('hash', draft.hash).in('state', ['draft', 'failed']).select('id');
  if (error) return json(502, { ok: false, code: 'STORE' });
  if (!claimed?.length) return json(409, { ok: false, code: 'BUSY' });

  const r = await agentPost('action-xmlagentxmlfile', createXml(cx.key, draft.doc, { today, externalId: draft.id }), { timeout: left(cx) - 2_500 });
  if (r.kind === 'error') {
    await cx.server.from('billing_drafts').update({ state: 'failed', error: `${r.code ?? ''} ${r.message ?? ''}`.trim().slice(0, 300) }).eq('id', draft.id);
    return refused(r);
  }
  if (r.kind === 'lost' || !r.number) {
    await cx.server.from('billing_drafts').update({ state: 'unknown', error: r.kind === 'lost' ? r.message : 'no number in the answer' }).eq('id', draft.id);
    await nudge(cx.server, cx.issuer.id, cx.now);
    return unknown({ draft_id: draft.id });
  }
  return finish(cx, draft, r.number);
}

/**
 * Where a draft stands. An "unknown" one (and an "issuing" one whose function
 * died) is settled by asking Számlázz.hu for the document carrying its id:
 * there → issued; not there a minute after it was sent → a draft again.
 */
export async function settleDraft(cx, draft) {
  if (draft.state === 'issued') {
    if (draft.invoice_id && !draft.doc.link) return json(200, { ok: true, state: 'issued', number: draft.number, invoice_id: draft.invoice_id, kind: draft.doc.kind });
    return finish(cx, draft, draft.number, draft.invoice_id ?? null);
  }
  const age = cx.now.getTime() - Date.parse(draft.updated_at ?? 0);
  const adrift = draft.state === 'unknown' || (draft.state === 'issuing' && age > STALE_AFTER_MS);
  if (!adrift) return json(200, { ok: true, state: draft.state, error: draft.error ?? null });
  const q = await queryXml(cx.key, null, { externalId: draft.id });
  if (q.kind === 'error') return refused(q);
  if (q.kind === 'found') {
    const id = await store(cx.server, cx.issuer.id, q.doc, 'portal');
    return finish(cx, draft, q.doc.number, id);
  }
  if (age < SETTLE_AFTER_MS) return json(200, { ok: true, state: 'unknown', wait_ms: SETTLE_AFTER_MS - age });
  await cx.server.from('billing_drafts').update({ state: 'draft', error: 'not issued: Számlázz.hu has no document for this draft' })
    .eq('id', draft.id).in('state', ['unknown', 'issuing']);
  return json(200, { ok: true, state: 'draft', landed: false });
}

/* ==================================================== an issued document */

export const INVOICE_COLUMNS = 'id, issuer_id, number, kind, cancelled, test, e_invoice, currency, gross, paid, buyer_email';
/** The invoice with the PERSON's session (row security: the issuer's own account). */
export async function readInvoice(user, id) {
  if (!UUID.test(String(id ?? ''))) return null;
  const { data } = await user.from('billing_invoices').select(INVOICE_COLUMNS).eq('id', id).maybeSingle();
  return data ?? null;
}

const gone = (cx, invoice) => cx.server.from('billing_invoices').update({ cancelled: true }).eq('id', invoice.id);

/** A storno invoice for an invoice. Nothing is deleted: both stay in the books. */
export async function reverseInvoice(cx, invoice, { confirm, reason = null, sendEmail = false } = {}) {
  if (!INVOICE_KINDS.includes(invoice.kind) || invoice.cancelled) return json(409, { ok: false, code: 'NOT_REVERSIBLE' });
  if (confirm !== invoice.number) return json(400, { ok: false, code: 'CONFIRM' });
  const why = lines(reason).slice(0, 500) || null;
  const email = sendEmail && invoice.buyer_email ? invoice.buyer_email : null;
  const r = await agentPost('action-szamla_agent_st', stornoXml(cx.key, invoice, { today: budapestDay(cx.now), reason: why, email }), { timeout: left(cx) - 2_500 });
  if (r.kind === 'error') return refused(r);
  await nudge(cx.server, cx.issuer.id, cx.now); // the storno takes the series' next number
  if (r.kind === 'lost') return unknown();
  let stornoId = null;
  if (r.number && left(cx) > 2_500) {
    const s = await readOne(cx.server, cx.issuer, cx.key, r.number, 'portal'); // storing it marks the original reversed
    if (s.kind === 'found') stornoId = s.id;
  }
  if (!stornoId) await gone(cx, invoice);
  return json(200, { ok: true, number: r.number ?? null, invoice_id: stornoId, emailed: email });
}

/** A pro forma is not an invoice: it is deleted, not reversed. */
export async function deleteProforma(cx, invoice, { confirm } = {}) {
  if (invoice.kind !== 'proforma' || invoice.cancelled) return json(409, { ok: false, code: 'NOT_PROFORMA' });
  if (confirm !== invoice.number) return json(400, { ok: false, code: 'CONFIRM' });
  const r = await agentPost('action-szamla_agent_dijbekero_torlese', deleteProformaXml(cx.key, invoice.number), { timeout: left(cx) - 1_500 });
  if (r.kind === 'lost') return unknown();
  if (r.kind === 'error' && r.code !== PROFORMA_GONE) return refused(r);
  await gone(cx, invoice);
  return json(200, { ok: true });
}

/**
 * A payment on an invoice or a pro forma. Read first: the amount may not
 * exceed what is still owed, and the same payment (day and amount) is not
 * recorded twice unless `again` says so — which is also what makes a retry
 * after a lost answer safe. A paid pro forma becomes an invoice in Számlázz.hu
 * (its default setting) and is deleted there; the ledger follows.
 */
export async function recordPayment(cx, invoice, { confirm, date, amount, title = 'átutalás', note = null, again = false } = {}) {
  if (!(INVOICE_KINDS.includes(invoice.kind) || invoice.kind === 'proforma') || invoice.cancelled) return json(409, { ok: false, code: 'NOT_PAYABLE' });
  if (confirm !== invoice.number) return json(400, { ok: false, code: 'CONFIRM' });
  const today = budapestDay(cx.now);
  const value = Number(amount);
  if (!dayOk(date) || date > today || date < '2000-01-01') return json(422, { ok: false, code: 'INVALID', errors: [{ field: 'date', code: 'date' }] });
  if (!(Number.isFinite(value) && value > 0 && decimalsOk(value, minorDigits(invoice.currency)))) return json(422, { ok: false, code: 'INVALID', errors: [{ field: 'amount', code: 'invalid' }] });
  const jogcim = PAYMENT_TITLES.includes(title) ? title : 'átutalás';

  const now = await queryXml(cx.key, invoice.number);
  if (now.kind === 'error') return refused(now);
  if (now.kind === 'missing') { await gone(cx, invoice); return json(409, { ok: false, code: 'GONE' }); }
  const paid = now.doc.payments.reduce((n, p) => n + (p.amount ?? 0), 0);
  const owed = Math.round((now.doc.totals.gross - paid) * 100) / 100;
  if (now.doc.cancelled || value > owed + 0.005 || (!again && now.doc.payments.some((p) => p.paid_on === date && Math.abs((p.amount ?? 0) - value) < 0.005))) {
    await store(cx.server, cx.issuer.id, now.doc, 'portal'); // the ledger was behind: now it is not
    if (now.doc.cancelled) return json(409, { ok: false, code: 'NOT_PAYABLE' });
    return value > owed + 0.005 ? json(422, { ok: false, code: 'OVER', owed: Math.max(0, owed) }) : json(409, { ok: false, code: 'DUPLICATE' });
  }

  const r = await agentPost('action-szamla_agent_kifiz', paymentXml(cx.key, invoice.number, { date, title: jogcim, amount: value, note: line(note).slice(0, 200) || null }), { timeout: left(cx) - 2_500 });
  if (r.kind === 'error') return refused(r);
  if (r.kind === 'lost') return unknown();
  let became = false;
  if (left(cx) > 2_000) {
    const after = await readOne(cx.server, cx.issuer, cx.key, invoice.number, 'portal');
    if (after.kind === 'missing' && invoice.kind === 'proforma') { await gone(cx, invoice); became = true; }
  }
  if (invoice.kind === 'proforma') {
    await nudge(cx.server, cx.issuer.id, cx.now);
    if (left(cx) > 4_000) await walk(cx.server, cx.issuer, cx.key, { deadline: cx.deadline - 1_500, now: cx.now, force: true });
  }
  return json(200, { ok: true, owed: Math.max(0, Math.round((owed - value) * 100) / 100), became_invoice: became });
}

/** Read one document again now (after an unknown outcome, or just to be sure). */
export async function refreshInvoice(cx, invoice) {
  const r = await readOne(cx.server, cx.issuer, cx.key, invoice.number, 'portal');
  if (r.kind === 'error') return refused(r);
  if (r.kind === 'missing') {
    if (invoice.kind === 'proforma') { await gone(cx, invoice); await nudge(cx.server, cx.issuer.id, cx.now); }
    return json(200, { ok: true, gone: true });
  }
  return json(200, { ok: true, gone: false });
}
