// =============================================================================
// /api/szamlazz — the issuer's own account talks to its Számlázz.hu connection
// (20261211000100_billing.sql, supabase/BILLING.md)
//
//   POST {op:'status',     issuer_id}        → { connected, key_hint, ipn_url }
//   POST {op:'connect',    issuer_id, key}   → checks the Agent key against
//        Számlázz.hu, stores it SEALED, reads the series' first invoice
//   POST {op:'disconnect', issuer_id}        → forgets the key (the copies stay)
//   POST {op:'sync',       issuer_id}        → one bounded import step now
//   POST {op:'pdf',        invoice_id}       → the invoice's PDF from Számlázz.hu — for the
//        issuer's own account, or for a client whose CURRENT project it is linked to
//        (client_portal_invoices(), 20261212000100)
//
// Issuing (phase 4, szamlazz-writes.mjs — nothing is issued unseen or twice):
//   POST {op:'draft',       issuer_id, draft_id?, doc} → validated, computed, stored: { draft_id, hash, doc, warnings }
//   POST {op:'discard',     draft_id}
//   POST {op:'preview_pdf', draft_id}                  → Számlázz.hu's PDF; no document is created
//   POST {op:'issue',       draft_id, hash}            → the document; `hash` is what the person was shown
//   POST {op:'settle',      draft_id}                  → where a draft stands; settles a lost answer by a read
//   POST {op:'storno',      invoice_id, confirm, reason?, send_email?}
//   POST {op:'delete_proforma', invoice_id, confirm}
//   POST {op:'pay',         invoice_id, confirm, date, amount, title?, note?, again?}
//   POST {op:'refresh',     invoice_id}                → read that document again now
//   `confirm` is the document's number.
//
// Bearer = the person's Supabase session. Who may: the issuer is read WITH
// THAT SESSION, so row security decides — the issuer's own account while an
// admin, nobody else (not the owner's delegates). Only after that does the
// server key touch anything.
//
// Configuration (Netlify, Functions scope): BILLING_TOKEN_KEY (32 bytes,
// base64); SUPABASE_URL + the public and the server key; PORTAL_ORIGIN or URL.
// The Agent key is never logged or returned.
// =============================================================================
import { createClient } from '@supabase/supabase-js';
import { ipnToken, issuerKey, keyLooksRight, queryXml, sealKey, syncIssuer } from './szamlazz-lib.mjs';
import {
  deleteProforma, discardDraft, issueDraft, previewPdf, readDraft, readInvoice, recordPayment, refreshInvoice, reverseInvoice, saveDraft, settleDraft,
} from './szamlazz-writes.mjs';

const env = (k) => (typeof process !== 'undefined' ? process.env[k] : undefined);
const cfg = () => ({
  url: (env('SUPABASE_URL') || env('VITE_SUPABASE_URL') || '').replace(/\/+$/, ''),
  publicKey: env('SUPABASE_ANON_KEY') || env('VITE_SUPABASE_ANON_KEY'),
  serverKey: env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY'),
  origin: (env('PORTAL_ORIGIN') || env('URL') || 'https://stratosweb.hu').replace(/\/+$/, ''),
});

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store, max-age=0' },
});
const fail = (status, code, message) => json(status, { ok: false, code, ...(message ? { message } : {}) });

const NO_SESSION = { persistSession: false, autoRefreshToken: false };
/** A seam: the suite hands in its own clients. */
export const __clients = {
  user: (c, token) => createClient(c.url, c.publicKey, { auth: NO_SESSION, global: { headers: { Authorization: `Bearer ${token}` } } }),
  server: (c) => createClient(c.url, c.serverKey, { auth: NO_SESSION }),
};

export const ipnUrl = (origin, issuerId) => `${origin}/api/szamlazz-ipn?i=${issuerId}&t=${ipnToken(issuerId)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC_BUDGET_MS = 7_000; // a synchronous function has 10 s
const WRITE_BUDGET_MS = 9_000;
const DRAFT_OPS = { discard: discardDraft, preview_pdf: previewPdf, issue: (cx, d, b) => issueDraft(cx, d, b.hash), settle: settleDraft };
const INVOICE_OPS = {
  storno: (cx, i, b) => reverseInvoice(cx, i, { confirm: b.confirm, reason: b.reason, sendEmail: b.send_email === true }),
  delete_proforma: (cx, i, b) => deleteProforma(cx, i, { confirm: b.confirm }),
  pay: (cx, i, b) => recordPayment(cx, i, { confirm: b.confirm, date: b.date, amount: b.amount, title: b.title, note: b.note, again: b.again === true }),
  refresh: refreshInvoice,
};

export default async (req) => {
  const c = cfg();
  if (req.method !== 'POST') return fail(405, 'METHOD');
  if (!c.url || !c.publicKey || !c.serverKey) return fail(503, 'NOT_CONFIGURED');
  if (!env('BILLING_TOKEN_KEY')) return fail(503, 'BILLING_NOT_CONFIGURED');
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return fail(401, 'AUTH');
  let body;
  try { body = await req.json(); } catch { return fail(400, 'BODY'); }
  const op = body?.op;
  const user = __clients.user(c, token);
  const server = __clients.server(c);

  if (op === 'pdf') {
    if (!UUID.test(String(body.invoice_id ?? ''))) return fail(400, 'INVOICE');
    // Row security answers for the person: their own issuer's invoice…
    let { data: inv, error } = await user.from('billing_invoices').select('number, issuer_id').eq('id', body.invoice_id).maybeSingle();
    if (error) return fail(error.code === 'PGRST301' ? 401 : 502, 'READ');
    if (!inv) {
      // …or, for a client, one the client API lists for their CURRENT projects
      // (20261212000100). Only then does the server key read its number.
      const { data: mine, error: e2 } = await user.rpc('client_portal_invoices');
      if (e2) return fail(e2.code === 'PGRST301' ? 401 : 404, 'NOT_FOUND');
      if (!(mine ?? []).some((x) => x.invoice_id === body.invoice_id)) return fail(404, 'NOT_FOUND');
      ({ data: inv } = await server.from('billing_invoices').select('number, issuer_id').eq('id', body.invoice_id).maybeSingle());
      if (!inv) return fail(404, 'NOT_FOUND');
    }
    const key = await issuerKey(server, inv.issuer_id);
    if (!key) return fail(409, 'NOT_CONNECTED');
    const r = await queryXml(key, inv.number, { pdf: true });
    if (r.kind !== 'found' || !r.pdf) return fail(502, 'AGENT', r.kind === 'error' ? r.message : 'no pdf');
    return new Response(Buffer.from(r.pdf, 'base64'), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `inline; filename="${inv.number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf"`,
        'cache-control': 'private, no-store, max-age=0',
      },
    });
  }

  // A draft or an invoice names its issuer; both are read WITH THE PERSON'S
  // SESSION first, so "not theirs" and "not there" are the same answer.
  const started = Date.now();
  let draft = null;
  let invoice = null;
  let issuerId = body?.issuer_id;
  if (Object.hasOwn(DRAFT_OPS, op)) {
    draft = await readDraft(user, body.draft_id);
    if (!draft) return fail(404, 'NOT_FOUND');
    issuerId = draft.issuer_id;
  } else if (Object.hasOwn(INVOICE_OPS, op)) {
    invoice = await readInvoice(user, body.invoice_id);
    if (!invoice) return fail(404, 'NOT_FOUND');
    issuerId = invoice.issuer_id;
  }
  if (!UUID.test(String(issuerId ?? ''))) return fail(400, 'ISSUER');
  const { data: issuer, error } = await user.from('billing_issuers')
    .select('id, name, vat_status, prefixes, first_year, key_hint, connected_at').eq('id', issuerId).maybeSingle();
  if (error) return fail(error.code === 'PGRST301' ? 401 : 502, 'READ');
  if (!issuer) return fail(404, 'NOT_FOUND'); // not theirs, or not there: the same answer

  if (op === 'draft' || draft || invoice) {
    const cx = { user, server, issuer, key: null, now: new Date(), deadline: started + WRITE_BUDGET_MS };
    if (op === 'draft') {
      if (body.draft_id !== undefined && body.draft_id !== null && !UUID.test(String(body.draft_id))) return fail(400, 'DRAFT');
      return saveDraft(cx, { draftId: body.draft_id ?? null, input: body.doc });
    }
    if (op === 'discard') return discardDraft(cx, draft);
    cx.key = await issuerKey(server, issuer.id);
    if (!cx.key) return fail(409, 'NOT_CONNECTED');
    return draft ? DRAFT_OPS[op](cx, draft, body) : INVOICE_OPS[op](cx, invoice, body);
  }

  if (op === 'status') {
    return json(200, { ok: true, connected: Boolean(issuer.connected_at), key_hint: issuer.key_hint, ipn_url: ipnUrl(c.origin, issuer.id) });
  }

  if (op === 'connect') {
    const key = String(body.key ?? '').trim();
    if (!keyLooksRight(key)) return fail(400, 'KEY_FORMAT');
    // Proof the key is a real Agent key: ask for the series' first number. An
    // answer, or "unknown number" (error 7), means Számlázz.hu accepted the key.
    const probe = issuer.prefixes?.length ? `${issuer.prefixes[0]}-${issuer.first_year}-1` : 'STRATOS-2000-1';
    const r = await queryXml(key, probe);
    if (r.kind === 'error') return fail(422, 'KEY_REFUSED', r.message ?? undefined);
    const { error: e1 } = await server.from('billing_issuer_keys').upsert({ issuer_id: issuer.id, key_enc: sealKey(key), set_at: new Date().toISOString() });
    if (e1) return fail(502, 'STORE');
    const patch = { key_hint: key.slice(-4), connected_at: new Date().toISOString(), last_error: null };
    if (r.kind === 'found') {
      if (r.doc.seller_tax_number) patch.tax_number = r.doc.seller_tax_number;
      await server.rpc('billing_store_invoice', { p_issuer: issuer.id, p_doc: r.doc, p_source: 'import' });
    }
    await server.from('billing_issuers').update(patch).eq('id', issuer.id);
    return json(200, { ok: true, connected: true, key_hint: patch.key_hint, ipn_url: ipnUrl(c.origin, issuer.id), first: r.kind === 'found' ? r.doc.number : null });
  }

  if (op === 'disconnect') {
    await server.from('billing_issuer_keys').delete().eq('issuer_id', issuer.id);
    await server.from('billing_issuers').update({ key_hint: null, connected_at: null }).eq('id', issuer.id);
    return json(200, { ok: true, connected: false });
  }

  if (op === 'sync') {
    if (!issuer.connected_at) return fail(409, 'NOT_CONNECTED');
    const r = await syncIssuer(server, issuer, { deadline: Date.now() + SYNC_BUDGET_MS, force: true });
    if (r.error && r.read === 0) return fail(502, 'AGENT', r.error);
    return json(200, { ok: true, read: r.read, refreshed: r.refreshed, done: r.done });
  }

  return fail(400, 'OP');
};

export const config = { path: '/api/szamlazz' };
