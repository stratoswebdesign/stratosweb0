// =============================================================================
// The Portal's sections and the Dashboard's day and money, rendered
// (2026-12-18: 23 menu items → 7 sections + Settings, and the Dashboard's
// Today, Next calls, Money and This week blocks).
//
//     node scripts/portal-dashboard-check.mjs          # the checks
//     SHOTS=reports/dir node scripts/portal-dashboard-check.mjs   # + pictures
//
// MOCK DATA ONLY. A Portal bundle is built with a placeholder Supabase URL and
// every request is answered here; anything unmatched is aborted, so a request
// this file forgot fails loudly instead of reaching something real.
// =============================================================================

import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { lowContrast } from './lib-contrast.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const BUNDLE = mkdtempSync(join(tmpdir(), 'stratos-dash-'));
const PORT = Number(process.env.PORT) || 4437;
const MOCK_URL = 'https://mock.supabase.invalid';
const SHOTS = process.env.SHOTS || null;

console.log('building the mock portal bundle…');
execFileSync('npx', ['vite', 'build', '--outDir', BUNDLE, '--emptyOutDir', '--logLevel', 'error'], {
  cwd: join(ROOT, 'portal'), stdio: 'inherit',
  env: { ...process.env, VITE_SUPABASE_URL: MOCK_URL, VITE_SUPABASE_ANON_KEY: 'mock-anon-key-not-shaped-like-one' },
});
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' };
const server = createServer((req, res) => {
  const raw = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (raw.startsWith('/assets/') && !raw.includes('..') && existsSync(join(ROOT, raw))) {
    res.writeHead(200, { 'content-type': TYPES[extname(raw)] || 'application/octet-stream' });
    return res.end(readFileSync(join(ROOT, raw)));
  }
  // The website's own pages, for the live case studies (the Portal reads them same-origin).
  // LIVE_FORM=1 serves them as stratosweb.hu does: `/munka-x` addresses, links
  // rewritten without .html, attributes in single quotes.
  const page = /^\/(index|munkaink|munka-[a-z0-9-]+)(\.html)?$/.exec(raw);
  if (page && existsSync(join(ROOT, `/${page[1]}.html`))) {
    let html = readFileSync(join(ROOT, `/${page[1]}.html`), 'utf8');
    if (process.env.LIVE_FORM) html = html.replace(/<a class="flag" href="\/(munka-[a-z0-9-]+)\.html"/g, "<a class='flag' href='/$1'");
    res.writeHead(200, { 'content-type': TYPES['.html'] });
    return res.end(html);
  }
  const p = raw.replace(/^\/portal/, '');
  const file = join(BUNDLE, p === '/' || p === '' ? 'index.html' : p);
  const target = existsSync(file) && extname(file) ? file : join(BUNDLE, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(target)] || 'application/octet-stream' });
  res.end(readFileSync(target));
});
await new Promise((done) => server.listen(PORT, done));
const BASE = `http://127.0.0.1:${PORT}/portal`;

/* ================================================================ fixtures */

const USER = { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.invalid' };
const ISSUER = '00000000-0000-4000-8000-000000000101';
const day = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest' }).format(new Date(Date.now() + offset * 864e5));
const at = (offset, hh, mm = 0) => new Date(`${day(offset)}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+01:00`).toISOString();
const month = (offset = 0) => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() + offset, 1)).toISOString().slice(0, 10); };
const json = (route, body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Content-Range', ...headers } });

const period = (o) => ({ activeUsers: 0, sessions: 0, screenPageViews: 0, newUsers: 0, engagedSessions: 0, engagementPerUser: 0, engagementRate: null, leadEvents: 0, leadRate: null, ...o });
const REPORT = {
  range: '30d', rangeLabel: 'Last 30 days', environment: 'production', basis: 'consented', comparison: { label: 'Previous 30 days', days: 30 },
  environmentFilter: { applied: true, by: 'hostName', hosts: ['stratosweb.hu'], note: '' },
  overview: {
    today: period({ activeUsers: 61, sessions: 74, screenPageViews: 208 }),
    current: period({ activeUsers: 1482, sessions: 1861, screenPageViews: 5240, newUsers: 1104, engagedSessions: 1173, engagementRate: 0.63, leadEvents: 43, leadRate: 0.0231 }),
    previous: period({ activeUsers: 1289, sessions: 1602, screenPageViews: 4712, newUsers: 998, engagedSessions: 962, engagementRate: 0.6, leadEvents: 34, leadRate: 0.0212 }),
  },
  trend: { grain: 'date', points: Array.from({ length: 30 }, (_, i) => { const w = 1 + 0.4 * Math.sin(i / 2.4); return { at: day(i - 29).replaceAll('-', ''), activeUsers: Math.round(48 * w), sessions: Math.round(60 * w), screenPageViews: Math.round(160 * w) }; }) },
  pages: [], landingPages: [], devices: [], events: [],
  acquisition: [
    { source: 'google', medium: 'organic', campaign: '(not set)', sessions: 812, activeUsers: 704, newUsers: 512, engagementRate: 0.64, leadEvents: 18, leadRate: 0.0222 },
    { source: '(direct)', medium: '(none)', campaign: '(not set)', sessions: 486, activeUsers: 402, newUsers: 268, engagementRate: 0.58, leadEvents: 9, leadRate: 0.0185 },
  ],
  funnel: [
    { id: 'session', label: 'Sessions', count: 1861, events: null, ofPrevious: null, ofEntry: null },
    { id: 'lead', label: 'Lead confirmed', count: 43, events: ['form_submit_success'], ofPrevious: 0.0231, ofEntry: 0.0231 },
  ],
  realtime: { minutes: 30, activeUsersByPage: 4, byPage: [{ key: 'Stratos — Digitális rendszerek', value: 4 }], byEvent: [], environmentFiltered: false, fetchedAt: new Date().toISOString() },
  fetchedAt: new Date().toISOString(),
};
const HEALTH = { ok: true, checkedAt: new Date().toISOString(), environment: 'production', services: {
  supabase: { state: 'ok', urlConfigured: true, serviceKeyConfigured: true }, leadApi: { state: 'ok', storeConfigured: true, ipSaltConfigured: true },
  ga4: { state: 'ok', missing: [] }, notifications: { state: 'ok', transport: 'resend', destinationConfigured: true } } };
const SALES_SUMMARY = [
  { bucket: 'open', currency: 'HUF', items: 3, value: 4_500_000, weighted: 2_040_000 },
  { bucket: 'stage:proposal', currency: 'HUF', items: 2, value: 3_600_000, weighted: 1_800_000 },
  { bucket: 'stage:discovery', currency: 'HUF', items: 1, value: 900_000, weighted: 240_000 },
  { bucket: 'won_mtd', currency: 'HUF', items: 1, value: 1_200_000, weighted: 0 },
  { bucket: 'won_all', currency: 'HUF', items: 6, value: 9_400_000, weighted: 0 },
];
const LEADS = [
  { id: 'l1', name: 'Kovács Anna', email: 'anna@example.invalid', company: 'Rapidkert Kft.', status: 'new', created_at: at(0, 9, 24), form_type: 'quote', source: 'google / cpc', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
  { id: 'l2', name: 'Tóth Péter', email: 'peter@example.invalid', company: 'Mentálerő', status: 'contacted', created_at: at(-2, 14), form_type: 'contact', source: '(direct)', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
];

// The day: two meetings, a late task, a follow-up due today, a late checkpoint.
const TODAY = {
  note_items: [
    { id: 't1', note_id: 'n1', text: 'Szövegek visszaküldése a Selyemgubónak', done: false, done_at: null, due_on: day(-2), position: 1, milestone_id: null, note: { id: 'n1', title: 'Teendők', client: null } },
    { id: 't2', note_id: 'n2', text: 'Árajánlat a Duna Hajóknak', done: false, done_at: null, due_on: day(0), position: 2, milestone_id: null, note: { id: 'n2', title: 'Ajánlatok', client: { id: 'o2', name: 'Duna Hajók' } } },
  ],
  opportunities: [{ id: 'd1', title: 'Webáruház', next_action: 'Visszahívni az árajánlat miatt', next_action_on: day(0), company_name: 'Rapidkert Kft.' }],
  project_milestones: [{ id: 'c1', title: 'Arculati terv jóváhagyása', due_on: day(-1), project: { id: 'p1', name: 'HoneyGarden weboldal', archived_at: null, status: 'active' } }],
  project_meetings: [{ id: 'm1', title: 'Heti egyeztetés', starts_at: at(0, 10), project: { id: 'p2', name: 'O2 kampányoldal' } }],
};
const BOOKINGS = [
  { id: 'b1', kind: 'public', status: 'confirmed', starts_at: at(0, 15), ends_at: at(0, 15, 30), time_zone: 'Europe/Budapest', guest_name: 'Nagy Béla', guest_email: 'b@example.invalid', guest_company: 'Barbershop Győr', topic: 'Új weboldal', locale: 'hu', meet_url: null, cancelled_at: null, cancelled_by: null, moved_count: 0, created_at: at(-3, 9), project: null },
  { id: 'b2', kind: 'client', status: 'confirmed', starts_at: at(1, 11), ends_at: at(1, 11, 30), time_zone: 'Europe/Budapest', guest_name: 'Kovács Anna', guest_email: 'a@example.invalid', guest_company: 'Rapidkert Kft.', topic: null, locale: 'hu', meet_url: null, cancelled_at: null, cancelled_by: null, moved_count: 0, created_at: at(-5, 9), project: { name: 'Rapidkert webáruház' } },
  { id: 'b3', kind: 'public', status: 'cancelled', starts_at: at(2, 9), ends_at: at(2, 9, 30), time_zone: 'Europe/Budapest', guest_name: 'Lemondott', guest_email: 'c@example.invalid', guest_company: null, topic: null, locale: 'hu', meet_url: null, cancelled_at: at(-1, 9), cancelled_by: 'guest', moved_count: 0, created_at: at(-6, 9), project: null },
  { id: 'b4', kind: 'public', status: 'confirmed', starts_at: at(9, 9), ends_at: at(9, 9, 30), time_zone: 'Europe/Budapest', guest_name: 'Később', guest_email: 'd@example.invalid', guest_company: 'Távoli Kft.', topic: null, locale: 'hu', meet_url: null, cancelled_at: null, cancelled_by: null, moved_count: 0, created_at: at(-1, 9), project: null },
];
// The money: 850 000 this month (620 000 a year ago), 1 000 000 earlier this year, 120 000 a month in fees.
const REVENUE = [
  { section: 'collected', month: month(0), key: null, label: null, currency: 'HUF', amount: 850000 },
  { section: 'collected', month: month(-1), key: null, label: null, currency: 'HUF', amount: new Date().getMonth() === 0 ? 0 : 1000000 },
  { section: 'collected', month: month(-12), key: null, label: null, currency: 'HUF', amount: 620000 },
  { section: 'mrr', month: month(0), key: null, label: null, currency: 'HUF', amount: 120000 },
];
const OVERVIEW = [
  { project_id: 'p1', project_name: 'HoneyGarden weboldal', client_name: 'HoneyGarden Bt.', status: 'active', archived: false, currency: 'HUF', contracted: 900000, scheduled: 900000, paid: 300000, remaining: 600000, overpaid: 0, overdue: 300000, schedule_gap: 0, monthly_fee: 0 },
  { project_id: 'p3', project_name: 'Selyemgubó arculat', client_name: 'Selyemgubó', status: 'active', archived: false, currency: 'HUF', contracted: 400000, scheduled: 400000, paid: 200000, remaining: 200000, overpaid: 0, overdue: 200000, schedule_gap: 0, monthly_fee: 0 },
  { project_id: 'p4', project_name: 'Régi projekt', client_name: null, status: 'completed', archived: true, currency: 'HUF', contracted: 1, scheduled: 1, paid: 0, remaining: 1, overpaid: 0, overdue: 99999, schedule_gap: 0, monthly_fee: 0 },
];
const inv = (number, buyer, issued, due, gross, paid, state) => ({ id: `inv-${number}`, issuer_id: ISSUER, number, kind: 'invoice', issued_on: issued, fulfilled_on: issued, due_on: due, currency: 'HUF', net: gross, gross, paid, paid_on: paid >= gross ? issued : null, cancelled: false, test: false, buyer_name: buyer, buyer_tax_number: null, buyer_email: null, project_id: null, instalment_id: null, payment_method: 'átutalás', billing_state: state, payments: paid ? [{ paid_on: issued, amount: paid, method: null }] : [] });
const LEDGER = [
  inv('LA-2026-18', 'Selyemgubó Szociális Szövetkezet', day(-9), day(-1), 200000, 0, 'overdue'),
  inv('LA-2026-17', 'HoneyGarden Bt.', day(-30), day(-22), 300000, 0, 'overdue'),
  inv('LA-2026-16', 'O2 Tanácsadó Kft.', day(-3), day(5), 150000, 50000, 'partial'),
  inv('LA-2026-15', 'Rapidkert Kft.', day(-40), day(-32), 450000, 450000, 'paid'),
];
const RICH_PROJECTS = [];
// RICH=1: a fuller year, for the side-by-side pictures of the two layouts (COMPARE=1).
if (process.env.RICH) {
  const wave = (i) => Math.round((620 + 380 * Math.sin(i * 1.3) + 90 * (i % 4)) / 10) * 10000;
  for (let o = -23; o <= -1; o += 1) if (o !== -12 && o !== -1) REVENUE.push({ section: 'collected', month: month(o), key: null, label: null, currency: 'HUF', amount: wave(o + 30) });
  for (let o = -11; o <= -2; o += 1) {
    const d = month(o);
    LEDGER.push(inv(`LA-2026-${String(o + 13).padStart(2, '0')}`, ['Rapidkert Kft.', 'Kontyos Borház', 'GoDataFusion', 'O2 Tanácsadó Kft.', 'Duna Hajók'][(o + 11) % 5], d.slice(0, 8) + '12', d.slice(0, 8) + '20', wave(o + 7), wave(o + 7), 'paid'));
  }
  LEADS.push(
    { id: 'l3', name: 'Szabó Eszter', email: 'e@example.invalid', company: 'HoneyGarden', status: 'new', created_at: at(-1, 16), form_type: 'quote', source: 'google / organic', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
    { id: 'l4', name: 'Nagy Bence', email: 'b@example.invalid', company: 'Duna Hajók', status: 'qualified', created_at: at(-5, 11), form_type: 'quote', source: 'linkedin', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
    { id: 'l5', name: 'Kiss Dóra', email: 'd@example.invalid', company: 'Selyemgubó', status: 'contacted', created_at: at(-9, 10), form_type: 'contact', source: '(direct)', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
    { id: 'l6', name: 'Varga Máté', email: 'm@example.invalid', company: null, status: 'contacted', created_at: at(-24, 10), form_type: 'contact', source: 'google / organic', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
    { id: 'l7', name: 'Horváth Lili', email: 'l@example.invalid', company: 'O2 Tanácsadó', status: 'won', created_at: at(-28, 10), form_type: 'quote', source: 'google / cpc', locale: 'hu', trashed_at: null, meta: {}, payload: {} },
  );  LEADS.sort((x, y) => y.created_at.localeCompare(x.created_at));
  RICH_PROJECTS.push(
    { id: 'p1', name: 'HoneyGarden weboldal', status: 'active', value: 900000, currency: 'HUF', target_date: day(12), archived_at: null, client: { id: 'o1', name: 'HoneyGarden Bt.' } },
    { id: 'p5', name: 'Duna Hajók 3D stúdió', status: 'active', value: 2400000, currency: 'HUF', target_date: day(30), archived_at: null, client: { id: 'o2', name: 'Duna Hajók' } },
    { id: 'p3', name: 'Selyemgubó arculat', status: 'blocked', value: 400000, currency: 'HUF', target_date: day(-3), archived_at: null, client: { id: 'o3', name: 'Selyemgubó' } },
    { id: 'p6', name: 'O2 kampányoldal', status: 'planned', value: 350000, currency: 'HUF', target_date: day(45), archived_at: null, client: { id: 'o4', name: 'O2 Tanácsadó Kft.' } },
  );

}
const WEEK = [
  { id: 'h1', user_id: USER.id, work_date: day(0), hours: 6.5, project_id: null, label: null, note: null },
  { id: 'h2', user_id: 'u2', work_date: day(0), hours: 4, project_id: null, label: null, note: null },
];

/* ================================================================== mock */

async function open(browser, { role = 'super_admin', owner = true, issuer = true, viewport = { width: 1440, height: 900 }, colorScheme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport, locale: 'hu-HU', colorScheme });
  const profile = { id: USER.id, email: USER.email, full_name: 'Lukács Artúr', avatar_url: null, role, organization_id: null, locale: 'hu' };
  const asked = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(MOCK_URL)) asked.push(new URL(url).pathname);
    if (url.includes('/api/portal-analytics')) return json(route, { ok: true, configured: true, cached: false, realtimeCached: false, data: REPORT });
    if (url.includes('/api/portal-health')) return json(route, HEALTH);
    if (url.startsWith(`http://127.0.0.1:${PORT}/`)) return route.continue();
    if (!url.startsWith(MOCK_URL)) return route.abort();
    if (url.includes('/auth/v1/user')) return json(route, USER);
    if (url.includes('/auth/v1/')) return json(route, { access_token: 'mock', user: USER });
    const head = req.method() === 'HEAD';
    const count = (n) => route.fulfill({ status: 200, body: head ? '' : '[]', headers: { 'content-range': `*/${n}`, 'access-control-expose-headers': 'Content-Range', 'access-control-allow-origin': '*' } });
    if (url.includes('/rpc/is_owner')) return json(route, owner);
    if (url.includes('/rpc/portal_sales_summary')) return json(route, SALES_SUMMARY);
    if (url.includes('/rpc/portal_revenue_attribution')) return json(route, [{ key: 'google', leads: 14, qualified: 6, opportunities: 4, won: 3, won_value: 5_400_000, won_currency: 'HUF', won_currencies: 1 }]);
    if (url.includes('/rpc/portal_revenue_report')) return json(route, REVENUE);
    if (url.includes('/rpc/project_payment_overview')) return json(route, OVERVIEW);
    if (url.includes('/rpc/impact_support_summary')) return json(route, [{ committed: 1800000, committed_projects: 3, committed_missing: 0, delivered: 1200000, delivered_projects: 2, cancelled_projects: 0 }]);
    if (url.includes('/rpc/time_projects')) return json(route, []);
    if (url.includes('/rest/v1/profiles')) return json(route, req.headers().accept?.includes('vnd.pgrst.object') ? profile : [profile]);
    if (url.includes('/rest/v1/billing_issuers')) {
      if (head) return count(issuer ? 1 : 0);
      return json(route, issuer ? [{ id: ISSUER, name: 'Lukács Artúr EV', vat_status: 'aam', prefixes: ['LA'], first_year: 2026, tax_number: null, key_hint: 'x3gt', connected_at: at(-6, 9), synced_at: at(0, 8), last_error: null }] : []);
    }
    if (url.includes('/rest/v1/billing_invoices')) return json(route, LEDGER);
    if (url.includes('/rest/v1/newsletter_subscribers')) {
      const q = new URL(url).searchParams;
      return count(q.get('status') === 'eq.pending' ? 4 : q.get('created_at') ? 6 : 212);
    }
    if (url.includes('/rest/v1/jarvis_actions')) return count(0);
    if (url.includes('/rest/v1/leads')) return json(route, LEADS);
    if (url.includes('/rest/v1/note_items')) return json(route, TODAY.note_items);
    if (url.includes('/rest/v1/project_milestones')) return json(route, TODAY.project_milestones);
    if (url.includes('/rest/v1/project_meetings')) return json(route, TODAY.project_meetings);
    if (url.includes('/rest/v1/opportunities') && url.includes('next_action_on=lte')) return json(route, TODAY.opportunities);
    if (url.includes('/rest/v1/bookings')) return json(route, BOOKINGS);
    if (url.includes('/rest/v1/time_entries')) return json(route, WEEK);
    if (RICH_PROJECTS.length && url.includes('/rest/v1/projects') && url.includes('program=eq.paid')) return json(route, RICH_PROJECTS);
    // Anything else: nothing — an empty list, or no row where one row is asked for.
    if (url.includes('/rest/v1/')) return json(route, req.headers().accept?.includes('vnd.pgrst.object') ? null : []);
    return route.abort();
  });
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource') && !m.text().startsWith('[portal_settings')) logs.push(m.text()); });
  page.on('pageerror', (e) => logs.push(process.env.VERBOSE ? String(e.stack) : String(e)));
  await page.addInitScript(([mockUrl, u]) => {
    const ref = new URL(mockUrl).hostname.split('.')[0];
    localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({
      access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user: { ...u, aud: 'authenticated', role: 'authenticated' },
    }));
    localStorage.setItem('stratos.portal.lang', 'hu');
  }, [MOCK_URL, USER]);
  return { context, page, logs, asked };
}

/* ================================================================ checks */

const browser = await chromium.launch();
const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const flat = (s) => String(s).replace(/\s/g, '');
async function check(name, fn) {
  try { await fn(); results.push([true, name]); console.log(`  ok   ${name}`); } catch (e) { results.push([false, name]); console.log(`  FAIL ${name}\n       ${String(e.message).split("\n").slice(0, process.env.VERBOSE ? 30 : 1).join("\n       ")}`); }
}
const sections = (page) => page.locator('aside [data-nav-section]').evaluateAll((a) => a.map((x) => x.textContent.trim()));
const tabs = (page) => page.locator('[data-section-tabs] a').evaluateAll((a) => a.map((x) => `${x.textContent.trim()}${x.getAttribute('aria-current') ? '*' : ''}`));
const tallShot = async (page, name) => {
  if (!SHOTS) return;
  const size = page.viewportSize();
  const height = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main, main *')].map((e) => e.getBoundingClientRect().bottom + window.scrollY)));
  await page.setViewportSize({ width: size.width, height: Math.ceil(height) + 40 });
  await page.screenshot({ path: join(SHOTS, `DASH-${name}.png`) });
  await page.setViewportSize(size);
};


// COMPARE=1 (with RICH=1 SHOTS=…): the two Dashboard layouts with the same data —
// one screen (1440×900, what is seen without scrolling) and the whole page each.
if (process.env.COMPARE) {
  for (const [name, path, ready] of [['forgalom', '/', '[data-dash-traffic]'], ['teendo', '/?layout=action', '[data-dash-revenue-year] [data-columns]']]) {
    const { page, context, logs } = await open(browser);
    await page.goto(`${BASE}${path}`);
    await page.locator(ready).first().waitFor();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(SHOTS, `CMP-${name}-kepernyo.png`) });
    await tallShot(page, `CMP-${name}-teljes`.replace(/^/, ''));
    if (logs.length) console.log(name, 'errors:', logs.join(' | '));
    await context.close();
  }
  await browser.close(); server.close(); process.exit(0);
}

await check('the owner\'s sidebar: seven sections and Settings, in the reading order of the business', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/`);
  await page.locator('[data-dash-traffic]').waitFor();
  const got = await sections(page);
  assert(JSON.stringify(got) === JSON.stringify(['Áttekintés', 'Teendők', 'Értékesítés', 'Ügyfelek', 'Projektek', 'Pénzügyek', 'Marketing', 'Beállítások']), `sections: ${got}`);
  assert(await page.locator('aside a[aria-current="page"]').innerText() === 'Áttekintés', 'the Dashboard is not marked');
  assert(await page.locator('[data-section-tabs]').count() === 0, 'the Dashboard has a tab row');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('a section opens its first screen; its screens are tabs; an old address still works and marks its section', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/`);
  await page.locator('aside [data-nav-section="Finance"]').click();
  await page.waitForURL(/\/portal\/revenue$/);
  assert(JSON.stringify(await tabs(page)) === JSON.stringify(['Bevétel*', 'Számlázás']), `Finance tabs: ${await tabs(page)}`);
  await page.locator('[data-section-tabs]').getByRole('link', { name: 'Számlázás' }).click();
  await page.waitForURL(/\/portal\/billing$/);
  assert(JSON.stringify(await tabs(page)) === JSON.stringify(['Bevétel', 'Számlázás*']), `after the tab: ${await tabs(page)}`);
  assert(await page.locator('aside a[aria-current="page"]').innerText() === 'Pénzügyek', 'Finance is not marked on Invoicing');
  // The old addresses: a bookmark to Hours opens Hours, under To do.
  await page.goto(`${BASE}/hours`);
  await page.locator('[data-section-tabs="To do"]').waitFor();
  assert(JSON.stringify(await tabs(page)) === JSON.stringify(['Ma', 'Foglalások', 'Jegyzetek', 'Munkaidő*']), `To do tabs: ${await tabs(page)}`);
  assert(await page.locator('aside a[aria-current="page"]').innerText() === 'Teendők', 'To do is not marked on Hours');
  await tallShot(page, 'tabs-hours');
  // Settings gathers the Portal's own screens.
  await page.locator('aside [data-nav-section="Settings"]').click();
  await page.waitForURL(/\/portal\/settings$/);
  const admin = await tabs(page);
  assert(JSON.stringify(admin) === JSON.stringify(['Beállítások*', 'Felhasználók', 'Tevékenység', 'Rendszer', 'Súgóközpont', 'Import és export', 'Kuka']), `Settings tabs: ${admin}`);
  // A detail screen keeps its section.
  await page.goto(`${BASE}/sales/d1`);
  await page.locator('[data-section-tabs="Sales"]').waitFor();
  assert(JSON.stringify(await tabs(page)) === JSON.stringify(['Leadek', 'Lehetőségek*']), `on a deal: ${await tabs(page)}`);
  assert(logs.every((l) => !/TypeError|ReferenceError/.test(l)), `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('appearance and language are on Settings, not in the sidebar; a team member keeps them in the sidebar', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/settings`);
  const panel = page.locator('[data-appearance-settings]');
  await panel.waitFor();
  assert(await panel.getByRole('radiogroup').count() >= 1 || await panel.locator('button').count() >= 6, 'no theme and language controls on Settings');
  assert(await page.locator('aside').getByText('Világos', { exact: true }).count() === 0, 'the theme switch is still in the sidebar');
  assert(await page.locator('aside').getByText('EN', { exact: true }).count() === 0, 'the language switch is still in the sidebar');
  await panel.getByText('Világos', { exact: true }).click();
  assert(await page.evaluate(() => localStorage.getItem('stratos.portal.theme')) === 'light', 'the theme was not chosen from Settings');
  if (SHOTS) await panel.screenshot({ path: join(SHOTS, 'DASH-appearance.png') });
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
  const team = await open(browser, { role: 'team_member', owner: false, issuer: false });
  await team.page.goto(`${BASE}/`);
  await team.page.locator('aside [data-nav-section]').first().waitFor();
  assert(await team.page.locator('aside').getByText('Világos', { exact: true }).count() === 1, 'a team member lost the theme switch');
  await team.context.close();
});

await check('an admin who is not the owner: no Projects, no Finance; Settings without the owner\'s Help centre', async () => {
  const { page, context, asked } = await open(browser, { owner: false, issuer: false });
  await page.goto(`${BASE}/settings`);
  await page.locator('[data-section-tabs]').waitFor();
  const got = await sections(page);
  assert(JSON.stringify(got) === JSON.stringify(['Áttekintés', 'Teendők', 'Értékesítés', 'Ügyfelek', 'Marketing', 'Beállítások']), `sections: ${got}`);
  assert(!(await tabs(page)).some((x) => x.startsWith('Súgóközpont')), 'Help centre shown to a non-owner');
  await page.goto(`${BASE}/`);
  await page.locator('[data-dash-traffic]').waitFor();
  await page.waitForTimeout(400);
  assert(await page.getByRole('region', { name: 'Pénz' }).count() === 0, 'the money is shown to a non-owner');
  assert(await page.locator('[data-dash-invoicing]').count() === 0, 'the invoicing chart is shown to a non-owner');
  assert(!asked.some((p) => /portal_revenue_report|project_payment_overview|billing_invoices|impact_support_summary/.test(p)), `asked for the owner's money: ${asked.filter((p) => /rpc|billing/.test(p))}`);
  await context.close();
});

await check('a team member: only the Dashboard and Case studies, under its own name; nothing of the day or the money is asked for', async () => {
  const { page, context, asked } = await open(browser, { role: 'team_member', owner: false, issuer: false });
  await page.goto(`${BASE}/`);
  await page.locator('aside [data-nav-section]').first().waitFor();
  await page.waitForTimeout(400);
  const got = await sections(page);
  assert(JSON.stringify(got) === JSON.stringify(['Áttekintés', 'Esettanulmányok']), `sections: ${got}`);
  assert(await page.locator('[data-dash-invoicing], [data-dash-traffic]').count() === 0, 'traffic or invoicing shown to a team member');
  assert(!asked.some((p) => /note_items|bookings|time_entries|newsletter_subscribers|portal_revenue_report/.test(p)), `asked: ${asked.filter((p) => !/profiles|leads|is_owner/.test(p))}`);
  await context.close();
});

await check('Dashboard — traffic first where the day used to be, then this year\'s invoicing month by month, then the money', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/`);
  const chart = page.locator('[data-dash-invoicing]');
  await chart.locator('[data-columns]').waitFor();
  assert(await page.locator('[data-dash-today], [data-dash-calls]').count() === 0, 'Today or Next calls is still on the Dashboard');
  const top = async (sel) => (await page.locator(sel).first().boundingBox()).y;
  const traffic = await top('[data-dash-traffic]');
  const invoicing = await top('[data-dash-invoicing]');
  const moneyStrip = (await page.getByRole('region', { name: 'Pénz' }).boundingBox()).y;
  assert(traffic < invoicing && invoicing < moneyStrip, `order: traffic ${traffic}, invoicing ${invoicing}, money ${moneyStrip}`);
  const months = await chart.locator('[role="group"] [aria-label]').evaluateAll((l) => l.map((x) => x.getAttribute('aria-label')));
  assert(months.length === 12, `${months.length} months`);
  // This month's columns: computed here from the same fixture.
  const ym = day(0).slice(0, 7);
  const invoiced = LEDGER.filter((i) => i.issued_on.startsWith(ym)).reduce((n, i) => n + i.gross, 0);
  const arrived = LEDGER.flatMap((i) => i.payments).filter((p) => p.paid_on.startsWith(ym)).reduce((n, p) => n + p.amount, 0);
  const mine = months[Number(ym.slice(5)) - 1].split(':').slice(1).join(':').split('·').map((x) => x.replace(/\D/g, ''));
  assert(mine[0] === String(invoiced) && mine[1] === String(arrived), `this month: ${months[Number(ym.slice(5)) - 1]} (want ${invoiced} / ${arrived})`);
  assert((await chart.locator('header').innerText()).includes(String(Number(ym.slice(0, 4)))), 'the year is not in the title');
  assert(await chart.getByRole('link', { name: 'Számlázás' }).getAttribute('href') === '/portal/billing', 'no way to Invoicing');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Case studies: the live work page — every card in its order, with photo, logo, title and search snippet; the logo strip', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/case-studies`);
  const live = page.locator('[data-live-cases]');
  await live.locator('[data-live-case]').first().waitFor();
  // What the source page holds, read here independently.
  const src = readFileSync(join(ROOT, 'munkaink.html'), 'utf8');
  const want = [...src.matchAll(/<a class="flag" href="(\/munka-[a-z0-9-]+)\.html"/g)].map((m) => m[1]);
  const got = await live.locator('[data-live-case]').evaluateAll((l) => l.map((x) => x.getAttribute('data-live-case')));
  assert(JSON.stringify(got) === JSON.stringify(want), `order: ${got} want ${want}`);
  const firstTitle = /<a class="flag"[\s\S]*?<h3>([^<]+)<\/h3>/.exec(src)[1].trim();
  assert((await live.locator('[data-live-case] h3').first().innerText()).trim() === firstTitle, 'first title differs');
  await page.waitForLoadState('networkidle');
  const broken = await live.locator('img').evaluateAll((l) => l.filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.getAttribute('src')));
  assert(broken.length === 0, `images not loading: ${broken}`);
  const kontyos = live.locator('[data-live-case="/munka-kontyos"]');
  assert(await kontyos.locator('[data-case-logo] img').getAttribute('src') === '/assets/img/logo-kontyos.webp', 'Kontyos has no logo');
  assert(await live.locator('[data-live-case="/munka-rapidkert"]').getByText('Nincs logó a sávban').count() === 1, 'Rapidkert: missing logo not said');
  const seoTitle = /<title>([^<]+)<\/title>/.exec(readFileSync(join(ROOT, 'munka-kontyos.html'), 'utf8'))[1].trim();
  assert((await kontyos.locator('[data-case-seo]').innerText()).includes(seoTitle), 'search title missing');
  assert(await kontyos.getByRole('link', { name: 'Esettanulmány megnyitása' }).getAttribute('href') === 'https://stratosweb.hu/munka-kontyos', 'case link');
  const strip = page.locator('[data-live-logos] [data-logo]');
  const logosInHome = new Set([...readFileSync(join(ROOT, 'index.html'), 'utf8').matchAll(/src="(\/assets\/img\/logo-[\w-]+\.(?:png|webp|jpe?g|svg))"/g)].map((m) => m[1]).filter((x) => !/stratos/i.test(x))).size;
  assert(await strip.count() === logosInHome, `${await strip.count()} logos, the home page has ${logosInHome}`);
  const bad = await lowContrast(page);
  assert(bad.length === 0, `contrast: ${JSON.stringify(bad.slice(0, 4))}`);
  await tallShot(page, 'case-studies-live');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Dashboard — the money: this month against last year, the year, fees, overdue instalments and unpaid invoices, and who owes', async () => {
  const { page, context, logs } = await open(browser);
  await page.goto(`${BASE}/`);
  const strip = page.getByRole('region', { name: 'Pénz' });
  await strip.waitFor();
  await page.locator('[data-dash-owed]').waitFor();
  const text = flat(await strip.innerText());
  assert(text.includes('BEFOLYTEBBENAHÓNAPBAN850kFt') || text.toLowerCase().includes('befolytebbenahónapban850kft'), `this month: ${text}`);
  assert(text.toLowerCase().includes('tavalyugyanebbenahónapban:620kft'), `a year ago: ${text}`);
  assert(text.toLowerCase().includes('lejártrészletek500kft2projekt'), `overdue instalments (the archived project left out): ${text}`);
  assert(text.toLowerCase().includes('kifizetetlenszámlák600kft2lejárt·500kft'), `unpaid invoices: ${text}`);
  const late = await page.locator('[data-dash-late] li').evaluateAll((l) => l.map((x) => x.textContent));
  assert(late.length === 2 && late[0].includes('HoneyGarden'), `late: ${late}`);
  const owed = await page.locator('[data-dash-owed] [data-owed]').evaluateAll((l) => l.map((x) => x.getAttribute('data-owed')));
  assert(JSON.stringify(owed) === JSON.stringify(['LA-2026-17', 'LA-2026-18', 'LA-2026-16']), `owed: ${owed}`);
  const week = flat(await page.getByRole('region', { name: 'Ez a hét' }).innerText()).toLowerCase();
  assert(week.includes('10,5óra') || week.includes('10.5óra'), `hours: ${week}`);
  assert(week.includes('212') && week.includes('+6ebbenahónapban·4megerősítésrevár'), `subscribers: ${week}`);
  assert(week.includes('hívásokakövetkező7napban2'), `calls: ${week}`);
  await tallShot(page, 'dashboard-owner');
  assert(logs.length === 0, `script errors: ${logs.join(' | ')}`);
  await context.close();
});

await check('Dashboard — an owner with no Számlázz.hu: four money figures, the invoices never asked for', async () => {
  const { page, context, asked } = await open(browser, { issuer: false });
  await page.goto(`${BASE}/`);
  const strip = page.getByRole('region', { name: 'Pénz' });
  await page.locator('[data-dash-late]').waitFor();
  assert(!flat(await strip.innerText()).toLowerCase().includes('kifizetetlen'), 'an unpaid-invoices figure without an issuer');
  assert(!asked.some((p) => p.includes('billing_invoices')), 'the invoices were read without an issuer');
  await context.close();
});

for (const scheme of ['dark', 'light']) {
  await check(`contrast holds in the ${scheme} theme — Dashboard and a tab row`, async () => {
    const { page, context } = await open(browser, { colorScheme: scheme });
    await page.goto(`${BASE}/`);
    await page.locator('[data-dash-owed]').waitFor();
    const bad = await lowContrast(page);
    assert(bad.length === 0, `low contrast: ${JSON.stringify(bad.slice(0, 4))}`);
    if (scheme === 'light') await tallShot(page, 'dashboard-owner-light');
    await page.goto(`${BASE}/revenue`);
    await page.locator('[data-section-tabs]').waitFor();
    await page.waitForTimeout(300);
    const tabBad = await lowContrast(page);
    assert(tabBad.length === 0, `Revenue with its tabs: ${JSON.stringify(tabBad.slice(0, 4))}`);
    await context.close();
  });
}

await check('at phone width: the menu lists the sections, the tab row scrolls inside itself, the page never sideways', async () => {
  const { page, context, logs } = await open(browser, { viewport: { width: 390, height: 844 } });
  await page.goto(`${BASE}/`);
  await page.locator('[data-dash-owed]').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the Dashboard scrolls sideways');
  await tallShot(page, 'dashboard-phone');
  await page.locator('button[aria-controls="portal-drawer"]').click({ timeout: 5000 });
  const drawer0 = await page.locator('#portal-drawer [data-nav-section]').evaluateAll((a) => a.map((x) => x.textContent.trim()));
  assert(drawer0.length === 8 && drawer0[5] === 'Pénzügyek', `drawer: ${drawer0}`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'DASH-menu-phone.png') });
  await page.keyboard.press('Escape');
  await page.goto(`${BASE}/settings`);
  await page.locator('[data-section-tabs]').waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Settings scrolls sideways with its seven tabs');
  await page.locator('button[aria-controls="portal-drawer"]').click();
  const drawer = await page.locator('#portal-drawer [data-nav-section]').evaluateAll((a) => a.map((x) => x.textContent.trim()));
  assert(drawer.length === 8 && drawer[5] === 'Pénzügyek', `drawer: ${drawer}`);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'DASH-menu-phone.png') });
  await context.close();
});

await browser.close();
server.close();
const passed = results.filter(([ok]) => ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
