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
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/portal/, '');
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

async function open(browser, { role = 'super_admin', issuers = [], colorScheme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'hu-HU', colorScheme });
  const profile = { id: OWNER.id, email: OWNER.email, full_name: 'Lukács Artúr', avatar_url: null, role, organization_id: null, locale: 'hu' };
  const state = { issuers, api: [], rest: [], inserted: [] };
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
      return json(route, state.issuers);
    }
    if (url.includes('/rest/v1/billing_series')) {
      return json(route, state.issuers.length && state.issuers[0].connected_at
        ? [{ issuer_id: ISSUER, prefix: 'E-STR', year: 2025, last_n: 41, complete: true, probed_at: null }, { issuer_id: ISSUER, prefix: 'E-STR', year: 2026, last_n: 37, complete: false, probed_at: '2026-12-11T10:05:00Z' }]
        : []);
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
