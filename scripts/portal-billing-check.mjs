// =============================================================================
// Settings → Számlázz.hu (supabase/BILLING.md, phase 1) — rendered checks
// against MOCK data.
//
//     node scripts/portal-billing-check.mjs          (SHOTS=<dir> also saves screenshots)
//
// MOCK ONLY: a throwaway Portal bundle with placeholder credentials; GoTrue,
// PostgREST and /api/szamlazz are answered here. Nothing reaches a real
// service. Proves: who sees the card; the new-issuer form (the prefix from a
// sample number, the key sent once to /api/szamlazz with the person's token,
// never to PostgREST); the connected state (series, IPN URL, sync, errors);
// both themes' contrast. Phase 4: the new-invoice form → the preview → issued,
// with the SERVER's own validation and arithmetic (normalizeDoc is imported, so
// the form is checked against what production would answer), a lost answer, a
// refusal, and the actions on a document (payment, reversal, deletion). The
// rules are tests/portal-billing-db.spec.ts, tests/szamlazz.spec.ts and
// tests/szamlazz-issue.spec.ts.
// =============================================================================
import { chromium } from '@playwright/test';
import { lowContrast } from './lib-contrast.mjs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { budapestDay, hashDoc, normalizeDoc } from '../netlify/functions/szamlazz-writes.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const BUNDLE = mkdtempSync(join(tmpdir(), 'stratos-billing-'));
const PORT = Number(process.env.PORT) || 4433;
const MOCK_URL = 'https://mock.supabase.invalid';

console.log('building the mock portal bundle…');
execFileSync('npx', ['vite', 'build', '--outDir', BUNDLE, '--emptyOutDir', '--logLevel', 'error'], {
  cwd: join(ROOT, 'portal'), stdio: 'inherit',
  env: { ...process.env, VITE_SUPABASE_URL: MOCK_URL, VITE_SUPABASE_ANON_KEY: 'mock-anon-key-not-shaped-like-one' },
});
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' };
const server = createServer((req, res) => {
  const raw = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // The site's own fonts and artwork, as production serves them beside the
  // Portal — without them every check here would measure a fallback face.
  if (raw.startsWith('/assets/') && !raw.includes('..') && existsSync(join(ROOT, raw))) {
    res.writeHead(200, { 'content-type': TYPES[extname(raw)] || 'application/octet-stream' });
    return res.end(readFileSync(join(ROOT, raw)));
  }
  const p = raw.replace(/^\/portal/, '');
  const file = join(BUNDLE, p === '/' || p === '' ? 'index.html' : p);
  const target = existsSync(file) && extname(file) ? file : join(BUNDLE, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(target)] || 'application/octet-stream' });
  res.end(readFileSync(target));
});
await new Promise((done) => server.listen(PORT, done));
const BASE = `http://127.0.0.1:${PORT}/portal`;
const SHOTS = process.env.SHOTS || null;
const shot = async (page, name) => { if (SHOTS) await page.locator('[aria-label="Számlázz.hu"]').screenshot({ path: join(SHOTS, `BILLING-${name}.png`) }); };

const OWNER = { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.invalid' };
const ISSUER = '00000000-0000-4000-8000-000000000101';
const KEY = 'abcdefghijklmnopqrstuvwxyz0123456789wxyz';
const IPN = `https://stratosweb.hu/api/szamlazz-ipn?i=${ISSUER}&t=Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4`;
const json = (route, body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers });

const connectedIssuer = {
  id: ISSUER, name: 'Lukács Artúr EV', vat_status: 'aam', prefixes: ['E-STR'], first_year: 2025, tax_number: '11111111-1-41',
  key_hint: 'wxyz', connected_at: '2026-12-11T10:00:00Z', synced_at: '2026-12-11T10:05:00Z', last_error: null,
};

/**
 * The mock ledger: two years, three clients (one paying late), a part-paid and
 * an overdue invoice, a reversed pair and a pro forma — which must not count.
 * 2026: 3 000 000 Ft invoiced on 7 invoices, 3 480 000 Ft arrived (one payment for a 2025 invoice).
 */
const RAPID = ['Rapidkert Kft.', '11111111-2-41'];
const HONEY = ['HoneyGarden Bt.', '22222222-1-13'];
const O2 = ['O2 Tanácsadó Kft.', '33333333-2-42'];
const bill = (number, [buyer_name, buyer_tax_number], issued_on, due_on, gross, pay = [], over = {}) => {
  const paid = pay.reduce((n, [, a]) => n + a, 0);
  const paid_on = paid >= gross && gross > 0 ? pay.at(-1)[0] : null;
  return { id: `inv-${number}`, issuer_id: ISSUER, number, kind: 'invoice', issued_on, fulfilled_on: issued_on, due_on, currency: 'HUF', net: gross, gross, paid, paid_on,
    cancelled: false, test: false, buyer_name, buyer_tax_number, project_id: null, payment_method: 'átutalás',
    e_invoice: true, note: null, buyer_email: `penzugy@${buyer_name.split(' ')[0].toLowerCase()}.example`, buyer_address: '6720 Szeged, Kárász utca 2.',
    items: [{ name: 'Weboldal-fejlesztés', qty: 1, unit: 'db', unit_price: gross, vat_rate: 'AAM' }],
    billing_state: paid_on ? 'paid' : paid > 0 ? 'partial' : 'open', payments: pay.map(([d, a]) => ({ paid_on: d, amount: a, method: 'átutalás' })), ...over };
};
const LEDGER = [
  bill('E-STR-2026-1', RAPID, '2026-01-12', '2026-01-20', 450000, [['2026-01-15', 450000]]),
  bill('E-STR-2026-2', RAPID, '2026-03-03', '2026-03-11', 600000, [['2026-03-20', 600000]], { project_id: 'p-1' }),
  bill('E-STR-2026-3', HONEY, '2026-03-10', '2026-03-18', 380000, [['2026-03-15', 380000]]),
  bill('E-STR-2026-4', O2, '2026-04-07', '2026-04-15', 250000, [['2026-04-15', 250000]]),
  bill('E-STR-2026-5', RAPID, '2026-06-02', '2026-06-10', 900000, [['2026-06-15', 900000]]),
  bill('E-STR-2026-6', HONEY, '2026-09-01', '2026-09-09', 120000, [], { billing_state: 'overdue' }),
  bill('E-STR-2026-7', O2, '2026-11-25', '2026-12-31', 300000, [['2026-12-01', 100000]]),
  bill('E-STR-2026-8', RAPID, '2026-05-05', '2026-05-13', 700000, [], { cancelled: true, billing_state: 'cancelled' }),
  bill('E-STR-2026-9', RAPID, '2026-05-06', '2026-05-06', -700000, [], { kind: 'storno', billing_state: 'cancelled' }),
  bill('D-STR-2026-1', O2, '2026-05-20', '2026-05-28', 250000, [], { kind: 'proforma', billing_state: 'document' }),
  bill('E-STR-2025-40', RAPID, '2025-10-10', '2025-10-18', 500000, [['2025-10-15', 500000]]),
  bill('E-STR-2025-41', ['Régi Ügyfél Zrt.', '44444444-2-41'], '2025-12-01', '2025-12-09', 800000, [['2026-01-15', 800000]]),
];

const PROJECT = '00000000-0000-4000-8000-000000000201';
const INSTALMENT = '00000000-0000-4000-8000-000000000301';
const LATER = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const wantsOne = (req) => (req.headers().accept ?? '').includes('vnd.pgrst.object');

async function open(browser, { role = 'super_admin', issuers = [], invoices: seed = [], drafts = [], match = null, mood = 'ok', colorScheme = 'dark', viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({ viewport, locale: 'hu-HU', colorScheme, acceptDownloads: true });
  const profile = { id: OWNER.id, email: OWNER.email, full_name: 'Lukács Artúr', avatar_url: null, role, organization_id: null, locale: 'hu' };
  const invoices = structuredClone(seed);
  // mood: what the mock Számlázz.hu does with a write — ok | lose (no answer) | refuse | duplicate (a payment it already has)
  const state = { issuers, api: [], rest: [], inserted: [], patches: [], links: [], ledgerReads: 0, drafts: structuredClone(drafts), mood, twin: false, settle: 'issued' };
  const issuedAnswer = (d) => ({ ok: true, state: 'issued', number: d.number, invoice_id: d.invoice_id, kind: d.doc.kind, emailed: d.doc.buyer.send_email ? d.doc.buyer.email : null, link: d.doc.link ? 'linked' : null });
  const land = (d) => {
    Object.assign(d, { state: 'issued', number: d.doc.kind === 'proforma' ? 'D-STR-2026-2' : 'E-STR-2026-38', invoice_id: 'inv-new' });
    invoices.push({ ...bill(d.number, [d.doc.buyer.name, d.doc.buyer.tax_number], budapestDay(), d.doc.due_on, d.doc.totals.gross), id: 'inv-new', kind: d.doc.kind });
  };
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    if (url.startsWith(MOCK_URL)) state.rest.push({ method, path: new URL(url).pathname, body: req.postData() ?? '' });
    if (url.includes('/api/szamlazz')) {
      const b = JSON.parse(req.postData() || '{}');
      state.api.push({ ...b, auth: req.headers().authorization ?? null });
      if (b.op === 'connect') {
        Object.assign(state.issuers[0], { key_hint: b.key.slice(-4), connected_at: '2026-12-11T10:00:00Z', synced_at: null });
        return json(route, { ok: true, connected: true, key_hint: b.key.slice(-4), ipn_url: IPN, first: 'E-STR-2025-1' });
      }
      if (b.op === 'status') return json(route, { ok: true, connected: true, key_hint: 'wxyz', ipn_url: IPN });
      if (b.op === 'sync') return json(route, { ok: true, read: 4, refreshed: 1, done: true });
      if (b.op === 'pdf' && invoices.some((i) => i.id === b.invoice_id)) {
        return route.fulfill({ status: 200, contentType: 'application/pdf', body: readFileSync(join(ROOT, 'scripts', 'fixtures', 'viewer-test.pdf')) });
      }
      if (b.op === 'draft') {
        const { doc, errors } = normalizeDoc(b.doc, state.issuers[0]);
        if (!doc) return json(route, { ok: false, code: 'INVALID', errors }, 422);
        const id = b.draft_id ?? randomUUID();
        const row = { id, issuer_id: ISSUER, origin: 'portal', doc, hash: hashDoc(ISSUER, doc), state: 'draft', number: null, error: null, updated_at: new Date().toISOString() };
        state.drafts = [row, ...state.drafts.filter((d) => d.id !== id)];
        return json(route, { ok: true, draft_id: id, hash: row.hash, doc, today: budapestDay(),
          warnings: state.twin ? [{ code: 'possible_duplicate', number: 'E-STR-2026-7', issued_on: '2026-11-25' }] : [] });
      }
      const draft = state.drafts.find((d) => d.id === b.draft_id);
      if (b.op === 'discard') { state.drafts = state.drafts.filter((d) => d !== draft); return json(route, { ok: true }); }
      if (b.op === 'preview_pdf' && draft) return route.fulfill({ status: 200, contentType: 'application/pdf', body: readFileSync(join(ROOT, 'scripts', 'fixtures', 'viewer-test.pdf')) });
      if (b.op === 'issue' && draft) {
        if (b.hash !== draft.hash) return json(route, { ok: false, code: 'CHANGED' }, 409);
        if (state.mood === 'refuse') { draft.state = 'failed'; draft.error = '202 Az előtag nem létezik'; return json(route, { ok: false, code: 'AGENT', message: draft.error }, 422); }
        if (state.mood === 'lose') { draft.state = 'unknown'; return json(route, { ok: false, code: 'UNKNOWN' }, 202); }
        land(draft);
        return json(route, issuedAnswer(draft));
      }
      if (b.op === 'settle' && draft) {
        if (state.settle === 'wait') return json(route, { ok: true, state: 'unknown', wait_ms: 30_000 });
        if (state.settle === 'none') { draft.state = 'draft'; return json(route, { ok: true, state: 'draft', landed: false }); }
        land(draft);
        return json(route, issuedAnswer(draft));
      }
      const inv = invoices.find((i) => i.id === b.invoice_id);
      if (inv && ['storno', 'delete_proforma', 'pay'].includes(b.op)) {
        if (b.confirm !== inv.number) return json(route, { ok: false, code: 'CONFIRM' }, 400);
        if (state.mood === 'lose') return json(route, { ok: false, code: 'UNKNOWN' }, 202);
        if (b.op === 'pay') {
          if (state.mood === 'duplicate' && !b.again) return json(route, { ok: false, code: 'DUPLICATE' }, 409);
          if (b.amount > inv.gross - inv.paid) return json(route, { ok: false, code: 'OVER', owed: inv.gross - inv.paid }, 422);
          inv.paid += b.amount;
          inv.payments.push({ paid_on: b.date, amount: b.amount, method: b.title });
          inv.billing_state = inv.paid >= inv.gross ? 'paid' : 'partial';
          return json(route, { ok: true, owed: inv.gross - inv.paid, became_invoice: false });
        }
        Object.assign(inv, { cancelled: true, billing_state: 'cancelled' });
        return json(route, b.op === 'storno' ? { ok: true, number: 'E-STR-2026-39', invoice_id: null, emailed: b.send_email ? inv.buyer_email : null } : { ok: true });
      }
      if (inv && b.op === 'refresh') return json(route, { ok: true, gone: false });
      return json(route, { ok: false, code: 'OP' }, 400);
    }
    if (url.includes('/api/')) return json(route, { ok: false }, 503);
    if (url.startsWith(`http://127.0.0.1:${PORT}/`)) return route.continue();
    if (url.includes('/auth/v1/user')) return json(route, OWNER);
    if (url.includes('/auth/v1/')) return json(route, { access_token: 'mock', user: OWNER });
    if (url.includes('/rest/v1/rpc/is_owner')) return json(route, true);
    if (url.includes('/rest/v1/profiles')) return json(route, profile);
    if (url.includes('/rest/v1/billing_issuers')) {
      if (method === 'POST') {
        const row = { ...connectedIssuer, ...JSON.parse(req.postData() || '{}'), id: ISSUER, key_hint: null, connected_at: null, synced_at: null, tax_number: null };
        state.inserted.push(JSON.parse(req.postData() || '{}'));
        state.issuers.push(row);
        return json(route, { id: ISSUER }, 201);
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(req.postData() || '{}');
        state.patches.push(patch);
        Object.assign(state.issuers[0], patch);
        return json(route, []);
      }
      // The menu asks only whether there is one (HEAD, count).
      return route.fulfill({ status: 200, contentType: 'application/json', body: method === 'HEAD' ? '' : JSON.stringify(state.issuers),
        headers: { 'content-range': `*/${state.issuers.length}`, 'access-control-expose-headers': 'Content-Range', 'access-control-allow-origin': '*' } });
    }
    if (url.includes('/rest/v1/billing_series')) {
      return json(route, state.issuers.length && state.issuers[0].connected_at
        ? [{ issuer_id: ISSUER, prefix: 'E-STR', year: 2025, last_n: 41, complete: true, probed_at: null }, { issuer_id: ISSUER, prefix: 'E-STR', year: 2026, last_n: 37, complete: false, probed_at: '2026-12-11T10:05:00Z' }]
        : []);
    }
    if (url.includes('/rest/v1/billing_invoices') && method === 'GET') {
      state.ledgerReads += 1;
      const q = new URL(url).searchParams;
      const id = q.get('id')?.replace('eq.', '');
      if (id) { const one = invoices.filter((i) => i.id === id); return json(route, wantsOne(req) ? one[0] ?? null : one); }
      if (q.get('organization_id')) return json(route, invoices.filter((i) => i.buyer_name === RAPID[0]).slice(-1));
      return json(route, state.issuers.length ? invoices : []);
    }
    // The link suggestions (lib/billingMatch.ts): the projects with their clients, the instalments, the hand-recorded payments.
    if (match && url.includes('/rest/v1/projects') && url.includes('program')) return json(route, match.projects);
    if (match && url.includes('/rest/v1/project_instalments') && !url.includes('id=eq.')) return json(route, match.instalments);
    if (match && url.includes('/rest/v1/project_payments')) {
      assert(url.includes('origin=neq.szamlazz'), 'the mirrored payments were asked for as if recorded by hand');
      return json(route, match.payments);
    }
    if (url.includes('/rest/v1/billing_invoices') && method === 'PATCH') {
      const id = new URL(url).searchParams.get('id')?.replace('eq.', '');
      const patch = JSON.parse(req.postData() || '{}');
      if (state.mood === 'refuse') return json(route, { code: 'P0001', message: 'stratos:billing_link_currency', details: null, hint: null }, 400);
      state.links.push({ id, ...patch });
      Object.assign(invoices.find((i) => i.id === id) ?? {}, patch);
      return route.fulfill({ status: 204, body: '' });
    }
    if (url.includes('/rest/v1/billing_drafts')) {
      const q = new URL(url).searchParams;
      const id = q.get('id')?.replace('eq.', '');
      if (id) { const one = state.drafts.filter((d) => d.id === id); return json(route, wantsOne(req) ? one[0] ?? null : one); }
      return json(route, state.drafts.filter((d) => (q.get('state') === 'eq.issued') === (d.state === 'issued')));
    }
    if (url.includes('/rest/v1/projects') && url.includes(`id=eq.${PROJECT}`) && url.includes('organization')) {
      const p = { id: PROJECT, name: 'Rapidkert webáruház', currency: 'HUF', organization: { id: 'org-1', name: RAPID[0] } };
      return json(route, wantsOne(req) ? p : [p]);
    }
    if (url.includes('/rest/v1/project_instalments') && url.includes(`id=eq.${INSTALMENT}`)) {
      const i = { id: INSTALMENT, label: '2. részlet', amount: 400000, due_on: LATER };
      return json(route, wantsOne(req) ? i : [i]);
    }
    if (url.includes('/rest/v1/billing_invoices')) {
      return route.fulfill({ status: 200, body: '', headers: { 'content-range': '*/78', 'access-control-expose-headers': 'Content-Range', 'access-control-allow-origin': '*' } });
    }
    if (url.includes('/rest/v1/')) return json(route, []);
    return route.abort();
  });
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource') && !m.text().startsWith('[portal_settings')) logs.push(m.text()); });
  page.on('pageerror', (e) => logs.push(String(e)));
  await page.addInitScript(([mockUrl, u]) => {
    const ref = new URL(mockUrl).hostname.split('.')[0];
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({
      access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { ...u, aud: 'authenticated', role: 'authenticated' },
    }));
    localStorage.setItem('stratos.portal.lang', 'hu');
  }, [MOCK_URL, OWNER]);
  return { context, page, state, logs };
}

// The whole page in one frame: the shell is sticky, so the viewport is made as tall as the page for the picture.
const tallShot = async (page, name) => {
  if (!SHOTS) return;
  const size = page.viewportSize();
  const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main, main *')].map((e) => e.getBoundingClientRect().bottom + window.scrollY)));
  await page.setViewportSize({ width: size.width, height: Math.ceil(height) + 40 });
  await page.screenshot({ path: join(SHOTS, `BILLING-${name}.png`) });
  await page.setViewportSize(size);
};
const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ok   ${name}`); }
  catch (e) { results.push({ name, ok: false }); console.log(`  FAIL ${name}\n       ${e.message.split('\n').slice(0, 3).join('\n       ')}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const card = (page) => page.locator('[data-billing]');
const browser = await chromium.launch();

await check('a team member sees no Számlázz.hu card', async () => {
  const { page, context } = await open(browser, { role: 'team_member' });
  await page.goto(`${BASE}/settings`);
  await page.locator('main').waitFor();
  await page.waitForTimeout(800);
  assert(await card(page).count() === 0, 'the card is shown to a team member');
  await context.close();
});

await check('no issuer yet: the form takes the prefix from a sample number and sends the key once, to /api/szamlazz only', async () => {
  const { page, context, state, logs } = await open(browser);
  await page.goto(`${BASE}/settings`);
  await page.locator('[data-billing="none"]').waitFor();
  await shot(page, 'new-empty');
  const submit = page.locator('[data-billing-new] button[type="submit"]');
  assert(await submit.isDisabled(), 'the form submits while empty');
  await page.fill('#billing-name', 'Lukács Artúr EV');
  await page.fill('#billing-sample', 'E-STR 2026');
  await page.locator('#billing-sample').blur();
  assert(await page.locator('[role="alert"], .text-danger').count() > 0 || await submit.isDisabled(), 'a malformed number is accepted');
  await page.fill('#billing-sample', 'E-STR-2026-12');
  await page.fill('#billing-first', '2025');
  await page.fill('#billing-key', KEY);
  assert(!(await submit.isDisabled()), 'the filled form cannot be submitted');
  await shot(page, 'new-filled');
  await submit.click();
  await page.locator('[data-billing-issuer="connected"]').waitFor();
  assert(state.inserted.length === 1 && JSON.stringify(state.inserted[0].prefixes) === '["E-STR"]' && state.inserted[0].first_year === 2025 && state.inserted[0].vat_status === 'aam',
    `the issuer row is wrong: ${JSON.stringify(state.inserted)}`);
  const connect = state.api.find((a) => a.op === 'connect');
  assert(connect && connect.key === KEY && connect.issuer_id === ISSUER && connect.auth === 'Bearer mock-access-token', 'the key did not go to /api/szamlazz with the session');
  assert(!state.rest.some((r) => r.body.includes(KEY)), 'the key was sent to PostgREST');
  await page.getByRole('status').filter({ hasText: 'E-STR-2025-1' }).waitFor();
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('connected: series, count, the IPN URL, sync now; nothing of the key but its last four', async () => {
  const { page, context, state, logs } = await open(browser, { issuers: [{ ...connectedIssuer }] });
  await page.goto(`${BASE}/settings`);
  await page.locator('[data-billing-issuer="connected"]').waitFor();
  await page.locator('[data-billing-ipn]').waitFor();
  const text = await card(page).innerText();
  for (const s of ['Lukács Artúr EV', '11111111-1-41', '…wxyz', '78', 'E-STR-2025: 41 ✓', 'E-STR-2026: 37', IPN]) assert(text.includes(s), `missing: ${s}`);
  assert(!text.includes(KEY.slice(0, 10)), 'the key is on the page');
  await shot(page, 'connected');
  await page.getByRole('button', { name: 'Szinkron most' }).click();
  await page.getByRole('status').filter({ hasText: '4' }).waitFor();
  assert(state.api.some((a) => a.op === 'sync' && a.issuer_id === ISSUER), 'sync was not asked for');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('an error from Számlázz.hu is shown on the card', async () => {
  const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer, last_error: 'E-STR-2026-38: 3 Sikertelen bejelentkezés' }] });
  await page.goto(`${BASE}/settings`);
  await page.locator('[data-billing-issuer="connected"]').waitFor();
  assert((await card(page).innerText()).includes('Sikertelen bejelentkezés'), 'the error is not shown');
  await shot(page, 'error');
  await context.close();
});

await check('Settings: another number series is added from a sample number — only the prefixes are sent', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }] });
  await page.goto(`${BASE}/settings`);
  const series = page.locator('[data-billing-series]');
  await series.waitFor();
  await series.getByLabel('További sorozat').fill('E-STR-2026-3');
  await series.getByRole('button', { name: 'Sorozat felvétele' }).click();
  await page.getByRole('status').filter({ hasText: 'már olvassuk' }).waitFor();
  assert(state.patches.length === 0, 'a duplicate series was sent');
  await series.getByLabel('További sorozat').fill('D-STR-2026-3');
  await series.getByRole('button', { name: 'Sorozat felvétele' }).click();
  await series.getByText('D-STR', { exact: true }).waitFor();
  assert(JSON.stringify(state.patches) === '[{"prefixes":["E-STR","D-STR"]}]', `sent ${JSON.stringify(state.patches)}`);
  await shot(page, 'series');
  await context.close();
});

/* ------------------------------------------------ phase 3: the dashboard */

const flat = (s) => String(s).replace(/\s/g, '');
const dash = (page) => page.locator('[data-billing-dashboard]');
const pageShot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `BILLING-${name}.png`), fullPage: true }); };
const listed = (page) => page.locator('[data-invoice-row]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-invoice-row')));

await check('Számlázás: in the menu for the issuer; months, clients and pay days computed from the ledger', async () => {
  const { page, context, logs } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/`);
  // Invoicing is a tab of the Finance section (2026-12-18).
  await page.locator('aside [data-nav-section="Finance"]').click();
  await page.locator('[data-section-tabs]').getByRole('link', { name: 'Számlázás' }).click();
  await dash(page).waitFor();
  const row = async (m) => flat(await page.locator(`[data-month="${m}"]`).innerText());
  assert((await row('2026-03')).includes('2980000Ft980000Ft'), `March: ${await row('2026-03')}`);
  assert((await row('2026-01')).includes('1450000Ft1250000Ft'), `January (with last year's invoice paid in it): ${await row('2026-01')}`);
  assert((await row('2026-05')).endsWith('———'), `May holds only a reversed pair and a pro forma: ${await row('2026-05')}`);
  assert((await row('total')).includes('73000000Ft3480000Ft'), `total: ${await row('total')}`);
  // The chart says the same, to the pointer and to a screen reader.
  const march = page.getByRole('button', { name: /^2026\. március: / });
  assert(flat(await march.getAttribute('aria-label')).includes('Számlázva980000Ft·Befolyt980000Ft'), await march.getAttribute('aria-label'));
  await march.hover();
  assert(flat(await page.locator('[data-columns-readout]').first().innerText()).includes('2026.március·Számlázva980000Ft'), 'the readout does not follow the pointer');
  // Clients: one row per client, the largest first, with share, speed and what they owe.
  const buyers = await page.locator('[data-buyer]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-buyer')));
  assert(JSON.stringify(buyers) === JSON.stringify(['Rapidkert Kft.', 'O2 Tanácsadó Kft.', 'HoneyGarden Bt.']), `clients: ${buyers}`);
  const rapid = flat(await page.locator('[data-buyer="Rapidkert Kft."]').innerText());
  assert(rapid.includes('1950000Ft') && rapid.includes('65%') && rapid.includes('2késvefizetve'), `Rapidkert: ${rapid}`);
  assert(flat(await page.locator('[data-buyer="HoneyGarden Bt."]').innerText()).endsWith('120000Ft'), 'HoneyGarden owes 120 000');
  // When they pay.
  const habits = flat(await page.locator('[data-habits]').innerText());
  assert(habits.includes('8nap') && habits.includes('60%') && habits.includes('2késett'), `habits: ${habits}`);
  await page.getByText('A legtöbb számlát a hónap 15. napján fizették ki (4).').waitFor();
  // Unpaid: the overdue one first.
  const owed = await page.locator('[data-owed]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-owed')));
  assert(JSON.stringify(owed) === JSON.stringify(['E-STR-2026-6', 'E-STR-2026-7']), `unpaid: ${owed}`);
  // The list shows every document of the year; the sum counts only real invoices.
  assert((await listed(page)).length === 10, `listed ${(await listed(page)).length}`);
  assert(flat(await page.locator('[data-list-summary]').innerText()).includes('3000000Ft'), 'the list sum counts a reversed invoice or a pro forma');
  await pageShot(page, 'dashboard');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Számlázás: a month and a client filter the list; the PDF comes through /api/szamlazz; another year recomputes', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  await page.getByRole('button', { name: /^2026\. március: / }).click();
  assert(JSON.stringify(await listed(page)) === JSON.stringify(['E-STR-2026-3', 'E-STR-2026-2']), `March: ${await listed(page)}`);
  await page.locator('[data-buyer="Rapidkert Kft."]').getByRole('button').click();
  assert(JSON.stringify(await listed(page)) === JSON.stringify(['E-STR-2026-2']), `March + Rapidkert: ${await listed(page)}`);
  assert(await page.locator('[data-invoice-row="E-STR-2026-2"]').getByRole('link', { name: 'projekt' }).getAttribute('href') === '/portal/projects/p-1', 'no link to the project');
  assert(flat(await page.locator('[data-invoice-row="E-STR-2026-2"]').innerText()).includes('17nap9napkésés'), 'days to pay and lateness missing');
  // Without the month, a client's invoices are listed across the years.
  await page.getByRole('button', { name: /^Szűrő törlése: 2026\. március/ }).click();
  assert((await listed(page)).length === 6 && (await listed(page)).includes('E-STR-2025-40'), `Rapidkert, every year: ${await listed(page)}`);
  await page.getByRole('group', { name: 'Állapot' }).getByRole('button', { name: 'Kifizetetlen' }).click();
  await page.getByText('Nincs a szűrésnek megfelelő számla.').waitFor();
  await page.getByRole('group', { name: 'Állapot' }).getByRole('button', { name: 'Összes' }).click();
  const download = page.waitForEvent('download');
  await page.locator('[data-invoice-row="E-STR-2026-5"]').getByRole('button', { name: 'E-STR-2026-5 PDF-je' }).click();
  assert((await download).suggestedFilename() === 'E-STR-2026-5.pdf', 'wrong file name');
  const pdf = state.api.find((a) => a.op === 'pdf');
  assert(pdf && pdf.invoice_id === 'inv-E-STR-2026-5' && pdf.auth === 'Bearer mock-access-token', `pdf call: ${JSON.stringify(pdf)}`);
  await page.getByRole('button', { name: /^Szűrő törlése: Rapidkert/ }).click();
  await page.getByRole('group', { name: 'Év' }).getByRole('button', { name: '2025' }).click();
  const total = flat(await page.locator('[data-month="total"]').innerText());
  assert(total.includes('21300000Ft500000Ft'), `2025: ${total}`);
  await context.close();
});

// Rapidkert is known by its tax number (one invoice is already on its project), HoneyGarden only by a name that resembles.
const MATCH = {
  projects: [
    { id: 'p-1', name: 'Rapidkert webáruház', currency: 'HUF', program: 'standard', archived_at: null, organization: { id: 'org-1', name: 'Rapidkert Kereskedelmi Kft.' } },
    { id: 'p-2', name: 'HoneyGarden weboldal', currency: 'HUF', program: 'standard', archived_at: null, organization: { id: 'org-2', name: 'HoneyGarden Kertépítő' } },
    { id: 'p-3', name: 'O2 kampányoldal', currency: 'HUF', program: 'standard', archived_at: null, organization: { id: 'org-3', name: 'O2 Tanácsadó Kft.' } },
  ],
  instalments: [
    { id: 'x-450', project_id: 'p-1', label: '1. részlet', amount: '450000.00', due_on: '2026-01-20' },
    { id: 'x-900', project_id: 'p-1', label: '3. részlet', amount: '900000.00', due_on: '2026-06-10' },
    { id: 'x-380', project_id: 'p-2', label: 'Előleg', amount: '380000.00', due_on: null },
    { id: 'x-999', project_id: 'p-3', label: 'Egyben', amount: '999000.00', due_on: null },
  ],
  payments: [{ instalment_id: 'x-900', amount: '900000.00' }],
};
await check('Számlázás: link suggestions — proposed with the reason, never linked unasked; one yes for the sure ones; a hand-paid instalment gets the invoice on the project only', async () => {
  const { page, context, state, logs } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, match: MATCH });
  await page.goto(`${BASE}/billing`);
  const panel = page.locator('[data-link-suggestions]');
  await panel.waitFor();
  const proposed = () => panel.locator('[data-suggestion]').evaluateAll((rows) => rows.map((r) => `${r.getAttribute('data-suggestion')}:${r.getAttribute('data-confidence')}`));
  assert(JSON.stringify(await proposed()) === JSON.stringify(['E-STR-2026-5:sure', 'E-STR-2026-1:sure', 'E-STR-2026-3:check']), `proposed: ${await proposed()}`);
  const five = flat(await panel.locator('[data-suggestion="E-STR-2026-5"]').innerText());
  assert(five.includes('900000Ft') && five.includes('Rapidkertwebáruház') && five.includes('3.részlet') && five.includes('ugyanazazadószám'), `2026-5: ${five}`);
  assert(five.includes('márvankézzelrögzítettbefizetés(900000Ft)') && five.includes('Csatolásaprojekthez'), `the hand-recorded payment is not said: ${five}`);
  const three = flat(await panel.locator('[data-suggestion="E-STR-2026-3"]').innerText());
  assert(three.includes('Ellenőrizd') && three.includes('hasonlítazügyfélnevére') && three.includes('Előleg'), `2026-3: ${three}`);
  assert(flat(await panel.locator('[data-unmatched]').innerText()).startsWith('További5számlához'), await panel.locator('[data-unmatched]').innerText());
  assert(state.links.length === 0, 'something was linked before a yes');
  await tallShot(page, 'suggestions');

  // "Not this" takes the pair away and sends nothing.
  await panel.locator('[data-suggestion="E-STR-2026-3"]').getByRole('button', { name: /^Nem ez/ }).click();
  assert(JSON.stringify(await proposed()) === JSON.stringify(['E-STR-2026-5:sure', 'E-STR-2026-1:sure']), `after "not this": ${await proposed()}`);
  assert(state.links.length === 0, '"not this" wrote something');

  // The sure ones: the dialog says what follows; closing it links nothing.
  await panel.locator('[data-link-all]').click();
  const dialog = page.getByRole('dialog');
  const said = flat(await dialog.innerText());
  assert(said.toLowerCase().includes('csatolsz2számlát?') && said.includes('1számlaarészletéhezkerül') && said.includes('1számlacsakaprojekthezkerül') && said.includes('E-mailnemmegyki'), `dialog: ${said}`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'BILLING-suggestions-confirm.png') });
  await dialog.getByRole('button', { name: 'Mégse' }).click();
  assert(state.links.length === 0, 'cancel linked something');
  await panel.locator('[data-link-all]').click();
  await page.locator('[data-link-all-confirm]').click();
  await panel.locator('[data-link-done]').waitFor();
  assert(JSON.stringify(state.links) === JSON.stringify([
    { id: 'inv-E-STR-2026-5', project_id: 'p-1', instalment_id: null },
    { id: 'inv-E-STR-2026-1', project_id: 'p-1', instalment_id: 'x-450' },
  ]), `linked: ${JSON.stringify(state.links)}`);
  assert(flat(await panel.innerText()).includes('2számlacsatolva.'), 'no word on what was done');
  assert((await proposed()).length === 0, 'a linked invoice is still proposed');
  // The dismissed one stays away after a reload; nothing new is proposed.
  await page.reload();
  await dash(page).waitFor();
  await page.locator('[data-invoice-row]').first().waitFor();
  assert(await page.locator('[data-link-suggestions]').count() === 0, 'the dismissed pair came back');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Számlázás: link suggestions — one pair at a time; a refusal is shown and the pair stays', async () => {
  const { page, context, state, logs } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, match: MATCH, viewport: { width: 390, height: 844 } });
  await page.goto(`${BASE}/billing`);
  const panel = page.locator('[data-link-suggestions]');
  state.mood = 'refuse';
  await panel.locator('[data-suggestion="E-STR-2026-1"] [data-link-one]').click();
  await panel.getByRole('alert').waitFor();
  assert(flat(await panel.getByRole('alert').innerText()).includes('eltérőpénznem') || flat(await panel.getByRole('alert').innerText()).includes('pénznem'), `refusal: ${await panel.getByRole('alert').innerText()}`);
  assert(state.links.length === 0 && await panel.locator('[data-suggestion]').count() === 3, 'a refused pair went away');
  state.mood = 'ok';
  await panel.locator('[data-suggestion="E-STR-2026-1"] [data-link-one]').click();
  await panel.locator('[data-suggestion="E-STR-2026-1"]').waitFor({ state: 'detached' });
  assert(await panel.getByRole('alert').count() === 0, 'the old refusal is still shown');
  assert(JSON.stringify(state.links) === JSON.stringify([{ id: 'inv-E-STR-2026-1', project_id: 'p-1', instalment_id: 'x-450' }]), `linked: ${JSON.stringify(state.links)}`);
  assert(await panel.locator('[data-suggestion]').count() === 2, 'the others went with it');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the page scrolls sideways at phone width');
  await tallShot(page, 'suggestions-phone');
  // The refusal is logged by its code, once, on purpose.
  assert(logs.join('|') === '[billing link] P0001', `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Számlázás: an account with no issuer has no menu item, an explanation on the page, and reads no invoice', async () => {
  const { page, context, state } = await open(browser, { role: 'admin', invoices: LEDGER });
  await page.goto(`${BASE}/`);
  await page.getByRole('navigation').first().waitFor();
  await page.waitForLoadState('networkidle');
  assert(await page.getByRole('link', { name: 'Számlázás' }).count() === 0, 'the menu item is shown');
  await page.goto(`${BASE}/billing`);
  await page.getByText('Ehhez a fiókhoz nincs számlázás kapcsolva').waitFor();
  assert(state.ledgerReads === 0, `invoices were asked for ${state.ledgerReads} times`);
  await context.close();
  const team = await open(browser, { role: 'team_member', issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await team.page.goto(`${BASE}/billing`);
  await team.page.locator('main').waitFor();
  await team.page.waitForLoadState('networkidle');
  assert(await dash(team.page).count() === 0 && team.state.ledgerReads === 0, 'a team member reached the invoices');
  await team.context.close();
});

for (const scheme of ['dark', 'light']) {
  await check(`Számlázás: contrast holds in the ${scheme} theme`, async () => {
    const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, colorScheme: scheme });
    await page.goto(`${BASE}/billing`);
    await dash(page).waitFor();
    await page.locator('[data-habits]').waitFor();
    const bad = await lowContrast(page);
    assert(bad.length === 0, `low contrast: ${JSON.stringify(bad.slice(0, 5))}`);
    if (scheme === 'light') await pageShot(page, 'dashboard-light');
    await context.close();
  });
}

await check('Számlázás: at phone width the page does not scroll sideways', async () => {
  const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, viewport: { width: 390, height: 844 } });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  await page.locator('[data-habits]').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the page scrolls sideways at 390px');
  await pageShot(page, 'dashboard-phone');
  await context.close();
});

/* ------------------------------------------------ phase 4: issuing */

const step = (page, name) => page.locator(`[data-issue-step="${name}"]`);
const ops = (state) => state.api.map((a) => a.op).filter((o) => !['status', 'pdf'].includes(o));
const fillInvoice = async (page, { price = '250000' } = {}) => {
  await page.getByLabel('Kitöltés korábbi számlából').selectOption({ label: 'O2 Tanácsadó Kft.' });
  await page.fill('#it-name-0', 'Weboldal-karbantartás, december');
  await page.fill('#it-price-0', price);
};

await check('Új számla: nothing is issued unseen — form, the server\'s own figures in the preview, Számlázz.hu\'s PDF, then one confirmed issue', async () => {
  const { page, context, state, logs } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  await page.locator('[data-new-invoice]').click();
  await step(page, 'form').waitFor();
  assert(await page.inputValue('#in-prefix') === 'STR', `the prefix guess: ${await page.inputValue('#in-prefix')}`);
  // Empty: the server says which fields, and nothing is kept or sent on.
  await page.locator('[data-issue-preview]').click();
  await page.locator('#in-name-error').waitFor();
  assert(await page.locator('#in-name-error').innerText() === 'Kötelező.' && await page.locator('[data-issue-errors]').count() === 1, 'the missing fields are not named');
  assert(state.drafts.length === 0, 'an invalid document was kept');
  await fillInvoice(page);
  assert(await page.inputValue('#in-name') === 'O2 Tanácsadó Kft.' && await page.inputValue('#in-zip') === '6720' && await page.inputValue('#in-city') === 'Szeged'
    && await page.inputValue('#in-address') === 'Kárász utca 2.' && await page.inputValue('#in-tax') === '33333333-2-42', 'the buyer was not filled in from the earlier invoice');
  assert(await page.locator('#in-name-error').count() === 0 && await page.locator('#it-price-0-error').count() === 0, 'a corrected field still says it is wrong');
  assert(flat(await page.locator('[data-form-total]').innerText()) === '250000Ft', `live total: ${await page.locator('[data-form-total]').innerText()}`);
  await page.fill('#it-qty-0', '1,5');
  assert(flat(await page.locator('[data-form-total]').innerText()) === '375000Ft', 'the total does not follow the quantity');
  await tallShot(page, 'issue-form');
  await page.locator('[data-issue-preview]').click();
  await step(page, 'preview').waitFor();
  const sheet = (await page.locator('[data-issue-sheet]').innerText()).replace(/SZÁMLA — ELŐNÉZET/, 'Számla — előnézet');
  for (const s of ['Számla — előnézet', 'még nincs kiállítva', 'O2 Tanácsadó Kft.', '6720 Szeged, Kárász utca 2.', '33333333-2-42', 'Weboldal-karbantartás, december', 'AAM', 'A vevő nem kap e-mailt.']) assert(sheet.includes(s), `the preview lacks: ${s}`);
  assert(flat(await page.locator('[data-sheet-total]').innerText()) === '375000Ft', 'the preview total is not the server\'s');
  assert(JSON.stringify(ops(state)) === '["draft","draft"]', `before the preview: ${ops(state)}`);
  await tallShot(page, 'issue-preview');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'PDF-előnézet a Számlázz.hu-ból' }).click();
  assert((await download).suggestedFilename() === 'elonezet.pdf', 'the preview PDF did not arrive');
  // The last button asks once more, and says what cannot be undone.
  await page.locator('[data-issue-go]').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  assert((await dialog.innerText()).includes('nem törölhető'), 'the confirmation does not say it cannot be deleted');
  assert(!ops(state).includes('issue'), 'issued before the confirmation');
  if (SHOTS) await dialog.screenshot({ path: join(SHOTS, 'BILLING-issue-confirm.png') });
  await page.locator('[data-issue-confirm]').click();
  await step(page, 'done').waitFor();
  assert(await page.locator('[data-issued-number]').innerText() === 'E-STR-2026-38', 'the number is not shown');
  const issue = state.api.filter((a) => a.op === 'issue');
  assert(issue.length === 1 && issue[0].draft_id === state.drafts[0].id && issue[0].hash === state.drafts[0].hash && issue[0].auth === 'Bearer mock-access-token', `issue calls: ${JSON.stringify(issue)}`);
  const sent = state.api.filter((a) => a.op === 'draft').at(-1).doc;
  assert(sent.items[0].qty === 1.5 && sent.items[0].unit_price === 250000 && sent.buyer.send_email === false, `the document sent: ${JSON.stringify(sent.items)}`);
  await tallShot(page, 'issue-done');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Új számla: a twin is warned about; a lost answer is settled by asking, never by sending again', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, mood: 'lose' });
  state.twin = true;
  await page.goto(`${BASE}/billing/new`);
  await step(page, 'form').waitFor();
  await fillInvoice(page, { price: '300000' });
  await page.locator('[data-send-email]').check();
  await page.locator('[data-issue-preview]').click();
  await step(page, 'preview').waitFor();
  assert((await page.locator('[data-issue-warnings]').innerText()).includes('E-STR-2026-7'), 'the possible duplicate is not named');
  assert((await page.locator('[data-sheet-effects]').innerText()).includes('penzugy@o2.example'), 'the preview does not say who is e-mailed');
  await page.locator('[data-issue-go]').click();
  await page.locator('[data-issue-confirm]').click();
  await step(page, 'unknown').waitFor();
  await tallShot(page, 'issue-unknown');
  state.settle = 'wait';
  await page.getByRole('button', { name: 'Ellenőrzés most' }).click();
  await page.locator('[data-issue-notice]').waitFor();
  state.settle = 'issued';
  await page.getByRole('button', { name: 'Ellenőrzés most' }).click();
  await step(page, 'done').waitFor();
  assert((await step(page, 'done').innerText()).includes('penzugy@o2.example'), 'the e-mail is not reported');
  assert(state.api.filter((a) => a.op === 'issue').length === 1, 'the document was sent twice');
  await context.close();
});

await check('Új számla: a refusal from Számlázz.hu is shown and nothing is issued; the draft waits in the list and can be discarded', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, mood: 'refuse' });
  await page.goto(`${BASE}/billing/new`);
  await step(page, 'form').waitFor();
  await fillInvoice(page);
  await page.locator('[data-issue-preview]').click();
  await page.locator('[data-issue-go]').click();
  await page.locator('[data-issue-confirm]').click();
  await page.locator('[data-issue-problem]').waitFor();
  assert((await page.locator('[data-issue-problem]').innerText()).includes('Az előtag nem létezik'), 'the refusal is not shown');
  assert(await step(page, 'done').count() === 0, 'a refused document is shown as issued');
  await page.goto(`${BASE}/billing`);
  const row = page.locator('[data-draft-state="failed"]');
  await row.waitFor();
  assert((await row.innerText()).includes('O2 Tanácsadó Kft.') && (await row.innerText()).includes('A Számlázz.hu elutasította'), `the draft row: ${await row.innerText()}`);
  assert(await row.getByRole('link', { name: 'Folytatás' }).getAttribute('href') === `/portal/billing/new?draft=${state.drafts[0].id}`, 'no way back into the draft');
  await tallShot(page, 'drafts');
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Elvetés' }).click();
  await row.waitFor({ state: 'detached' });
  assert(state.drafts.length === 0 && state.api.some((a) => a.op === 'discard'), 'the draft was not discarded');
  await context.close();
});

await check('Új számla: for a project\'s instalment — its name, amount and due date, the client\'s details, and the link; a pro forma is never linked', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/billing/new?project=${PROJECT}&instalment=${INSTALMENT}`);
  await step(page, 'form').waitFor();
  assert(await page.inputValue('#it-name-0') === 'Rapidkert webáruház — 2. részlet' && await page.inputValue('#it-price-0') === '400000', `item: ${await page.inputValue('#it-name-0')} ${await page.inputValue('#it-price-0')}`);
  assert(await page.inputValue('#in-due') === LATER && await page.inputValue('#in-name') === 'Rapidkert Kft.' && await page.inputValue('#in-tax') === '11111111-2-41', 'due date or buyer not taken over');
  assert((await page.locator('[data-issue-link]').innerText()).includes('Rapidkert webáruház — 2. részlet'), 'the link is not announced');
  await page.locator('[data-issue-preview]').click();
  await step(page, 'preview').waitFor();
  const sent = state.api.find((a) => a.op === 'draft').doc;
  assert(sent.link.project_id === PROJECT && sent.link.instalment_id === INSTALMENT, `link: ${JSON.stringify(sent.link)}`);
  assert((await page.locator('[data-sheet-effects]').innerText()).includes('Rapidkert webáruház — 2. részlet'), 'the preview does not say what it is linked to');
  await page.getByRole('button', { name: 'Vissza a szerkesztéshez' }).click();
  await page.getByRole('group', { name: 'Bizonylat típusa' }).getByRole('button', { name: 'Díjbekérő' }).click();
  assert(await page.locator('[data-issue-link]').count() === 0, 'a pro forma keeps the link');
  await page.locator('[data-issue-preview]').click();
  await step(page, 'preview').waitFor();
  assert(state.drafts[0].doc.kind === 'proforma' && state.drafts[0].doc.link === null, 'the pro forma was prepared with a link');
  assert((await page.locator('[data-issue-sheet]').innerText()).toLowerCase().includes('díjbekérő — előnézet'), 'the preview does not say pro forma');
  await context.close();
});

await check('A document\'s actions: a payment goes to Számlázz.hu with the document\'s number; a second one of the same day needs a yes', async () => {
  const { page, context, state, logs } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, mood: 'duplicate' });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  await page.locator('[data-owed="E-STR-2026-7"]').getByRole('button', { name: 'Befizetés rögzítése: E-STR-2026-7' }).click();
  const box = page.locator('[data-invoice-actions="E-STR-2026-7"]');
  await box.waitFor();
  if (SHOTS) await page.getByRole('dialog').screenshot({ path: join(SHOTS, 'BILLING-actions-menu.png') });
  await box.locator('[data-action="pay"]').click();
  assert(await page.inputValue('#pay-amount') === '200000', `the amount still owed is not offered: ${await page.inputValue('#pay-amount')}`);
  await page.fill('#pay-amount', '50000');
  const go = page.locator('[data-action-go]');
  await go.click();
  await page.locator('[data-action-problem]').waitFor();
  assert(await go.isDisabled(), 'a possible duplicate can be sent again without a yes');
  await box.getByRole('checkbox').check();
  if (SHOTS) await page.getByRole('dialog').screenshot({ path: join(SHOTS, 'BILLING-actions-pay.png') });
  await go.click();
  await page.locator('[data-action-done]').waitFor();
  assert(flat(await page.locator('[data-action-done]').innerText()).includes('150000Ft'), `after the payment: ${await page.locator('[data-action-done]').innerText()}`);
  const pays = state.api.filter((a) => a.op === 'pay');
  assert(pays.length === 2 && pays[1].confirm === 'E-STR-2026-7' && pays[1].amount === 50000 && pays[1].again === true && pays[0].again === false && pays[1].title === 'átutalás', `pay calls: ${JSON.stringify(pays)}`);
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('A document\'s actions: a reversal needs its own yes and names the invoice; a lost answer is read again, not repeated', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  await page.locator('[data-invoice-act="E-STR-2026-5"]').click();
  const box = page.locator('[data-invoice-actions="E-STR-2026-5"]');
  assert(await box.locator('[data-action="pay"]').count() === 0, 'a paid invoice offers a payment');
  await box.locator('[data-action="storno"]').click();
  const go = page.locator('[data-action-go]');
  assert(await go.isDisabled(), 'the reversal can be sent without the acknowledgement');
  await page.fill('#st-reason', 'Hibás tétel');
  await page.locator('[data-storno-sure]').check();
  if (SHOTS) await page.getByRole('dialog').screenshot({ path: join(SHOTS, 'BILLING-actions-storno.png') });
  state.mood = 'lose';
  await go.click();
  await page.locator('[data-action-adrift]').waitFor();
  assert(await go.count() === 0, 'the reversal can be repeated while its outcome is unknown');
  await page.getByRole('button', { name: 'Bizonylat újraolvasása' }).click();
  await page.locator('[data-action-done]').waitFor();
  const calls = state.api.filter((a) => ['storno', 'refresh'].includes(a.op));
  assert(calls.length === 2 && calls[0].confirm === 'E-STR-2026-5' && calls[0].reason === 'Hibás tétel' && calls[0].send_email === false && calls[1].op === 'refresh', `calls: ${JSON.stringify(calls)}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Bezárás' }).last().click();
  // Told plainly when it does go through.
  state.mood = 'ok';
  await page.locator('[data-invoice-act="E-STR-2026-4"]').click();
  await page.locator('[data-action="storno"]').click();
  await page.locator('[data-storno-sure]').check();
  await go.click();
  await page.locator('[data-action-done]').waitFor();
  assert((await page.locator('[data-action-done]').innerText()).includes('E-STR-2026-39'), 'the storno invoice is not named');
  await context.close();
});

await check('A document\'s actions: a pro forma can be deleted or turned into an invoice; a storno offers nothing', async () => {
  const { page, context, state } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await page.goto(`${BASE}/billing`);
  await dash(page).waitFor();
  assert(await page.locator('[data-invoice-act="E-STR-2026-9"]').count() === 0, 'a storno invoice has actions');
  await page.locator('[data-invoice-act="D-STR-2026-1"]').click();
  const box = page.locator('[data-invoice-actions="D-STR-2026-1"]');
  assert(await box.locator('[data-action="storno"]').count() === 0, 'a pro forma offers a reversal');
  assert(await box.locator('[data-action="invoice-it"]').getAttribute('href') === '/portal/billing/new?from=inv-D-STR-2026-1', 'no way to invoice the pro forma');
  await box.locator('[data-action="delete"]').click();
  await page.locator('[data-action-go]').click();
  await page.locator('[data-action-done]').waitFor();
  const del = state.api.find((a) => a.op === 'delete_proforma');
  assert(del && del.confirm === 'D-STR-2026-1' && del.invoice_id === 'inv-D-STR-2026-1', `delete call: ${JSON.stringify(del)}`);
  await context.close();
  // The invoice of a pro forma: its buyer and items, and its number on the document.
  const next = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await next.page.goto(`${BASE}/billing/new?from=inv-D-STR-2026-1`);
  await step(next.page, 'form').waitFor();
  await next.page.getByRole('heading', { name: 'Számla a(z) D-STR-2026-1 díjbekérőből' }).waitFor();
  assert(await next.page.inputValue('#in-name') === 'O2 Tanácsadó Kft.' && await next.page.inputValue('#it-price-0') === '250000', 'the pro forma was not taken over');
  await next.page.locator('[data-issue-preview]').click();
  await step(next.page, 'preview').waitFor();
  assert(next.state.drafts[0].doc.from_proforma === 'D-STR-2026-1' && next.state.drafts[0].doc.kind === 'invoice', 'the pro forma is not named on the invoice');
  await next.context.close();
});

await check('Új számla: only the issuer\'s own account — no issuer, no form and no call; a team member is turned away', async () => {
  const { page, context, state } = await open(browser, { role: 'admin', invoices: LEDGER });
  await page.goto(`${BASE}/billing/new`);
  await page.getByText('Ehhez a fiókhoz nincs számlázás kapcsolva').waitFor();
  assert(await step(page, 'form').count() === 0 && state.api.length === 0 && state.ledgerReads === 0, 'an account with no issuer reached the form');
  await context.close();
  const team = await open(browser, { role: 'team_member', issuers: [{ ...connectedIssuer }], invoices: LEDGER });
  await team.page.goto(`${BASE}/billing/new`);
  await team.page.locator('main').waitFor();
  await team.page.waitForLoadState('networkidle');
  assert(await step(team.page, 'form').count() === 0 && team.state.ledgerReads === 0, 'a team member reached the form');
  await team.context.close();
});

for (const scheme of ['dark', 'light']) {
  await check(`Új számla: contrast holds in the ${scheme} theme — form, preview, actions`, async () => {
    const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, colorScheme: scheme });
    await page.goto(`${BASE}/billing/new`);
    await step(page, 'form').waitFor();
    await fillInvoice(page);
    await page.locator('[data-send-email]').check();
    let bad = await lowContrast(page);
    assert(bad.length === 0, `form: ${JSON.stringify(bad.slice(0, 5))}`);
    if (scheme === 'light') await tallShot(page, 'issue-form-light');
    await page.locator('[data-issue-preview]').click();
    await step(page, 'preview').waitFor();
    bad = await lowContrast(page);
    assert(bad.length === 0, `preview: ${JSON.stringify(bad.slice(0, 5))}`);
    if (scheme === 'light') await tallShot(page, 'issue-preview-light');
    await page.goto(`${BASE}/billing`);
    await dash(page).waitFor();
    await page.locator('[data-invoice-act="E-STR-2026-7"]').click();
    await page.locator('[data-action="storno"]').click();
    bad = await lowContrast(page);
    assert(bad.length === 0, `actions: ${JSON.stringify(bad.slice(0, 5))}`);
    await context.close();
  });
}

await check('Új számla: at phone width neither the form nor the preview scrolls sideways', async () => {
  const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer }], invoices: LEDGER, viewport: { width: 390, height: 844 } });
  await page.goto(`${BASE}/billing/new`);
  await step(page, 'form').waitFor();
  await fillInvoice(page);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  assert(await fits(), 'the form scrolls sideways at 390px');
  await tallShot(page, 'issue-form-phone');
  await page.locator('[data-issue-preview]').click();
  await step(page, 'preview').waitFor();
  assert(await fits(), 'the preview scrolls sideways at 390px');
  await tallShot(page, 'issue-preview-phone');
  await context.close();
});

for (const scheme of ['dark', 'light']) {
  await check(`contrast holds in the ${scheme} theme`, async () => {
    const { page, context } = await open(browser, { issuers: [{ ...connectedIssuer }], colorScheme: scheme });
    await page.goto(`${BASE}/settings`);
    await page.locator('[data-billing-ipn]').waitFor();
    const mine = await card(page).innerText();
    const bad = (await lowContrast(page)).filter((b) => mine.includes(String(b.text).trim()));
    assert(bad.length === 0, `low contrast: ${JSON.stringify(bad.slice(0, 3))}`);
    if (scheme === 'light') await shot(page, 'connected-light');
    await context.close();
  });
}

await browser.close();
server.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
