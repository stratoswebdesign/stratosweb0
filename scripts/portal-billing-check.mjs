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
// both themes' contrast. The rules are tests/portal-billing-db.spec.ts and
// tests/szamlazz.spec.ts.
// =============================================================================
import { chromium } from '@playwright/test';
import { lowContrast } from './lib-contrast.mjs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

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

async function open(browser, { role = 'super_admin', issuers = [], invoices = [], colorScheme = 'dark', viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({ viewport, locale: 'hu-HU', colorScheme, acceptDownloads: true });
  const profile = { id: OWNER.id, email: OWNER.email, full_name: 'Lukács Artúr', avatar_url: null, role, organization_id: null, locale: 'hu' };
  const state = { issuers, api: [], rest: [], inserted: [], patches: [], ledgerReads: 0 };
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
    if (url.includes('/rest/v1/billing_invoices') && method === 'GET') { state.ledgerReads += 1; return json(route, state.issuers.length ? invoices : []); }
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
  await page.getByRole('link', { name: 'Számlázás' }).click();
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
