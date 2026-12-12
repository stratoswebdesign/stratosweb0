// =============================================================================
// Every five minutes: Számlázz.hu → the invoicing ledger
// (20261211000100_billing.sql, supabase/BILLING.md)
//
// For every connected issuer, within one run's time budget:
//   1. the walk   each PREFIX-YEAR-N series is read on from where it stopped
//                 (the first import takes several runs); the current year's
//                 next number is asked for at most once a day
//   2. the net    unpaid invoices not read for a day are read again, in case
//                 a payment notice (szamlazz-ipn.mjs) was missed
//   3. the day    a linked invoice's payment dated ahead enters the project's
//                 payment schedule on its day (billing_mirror_due)
// Nothing personal and no key is logged: counts only.
// =============================================================================
import { createClient } from '@supabase/supabase-js';
import { syncIssuer } from './szamlazz-lib.mjs';

const env = (k) => (typeof process !== 'undefined' ? process.env[k] : undefined);
const BUDGET_MS = 22_000; // a scheduled function has 30 s

export async function run(db, { now = new Date(), budgetMs = BUDGET_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  const { data: issuers, error } = await db.from('billing_issuers')
    .select('id, prefixes, first_year, connected_at').not('connected_at', 'is', null).order('synced_at', { ascending: true, nullsFirst: true });
  if (error) { console.error('[szamlazz-sync] issuers', error.code); return { issuers: 0, read: 0, refreshed: 0 }; }
  let read = 0;
  let refreshed = 0;
  for (const issuer of issuers ?? []) {
    if (Date.now() >= deadline) break;
    const r = await syncIssuer(db, issuer, { deadline, now });
    read += r.read;
    refreshed += r.refreshed;
    if (r.error) console.error('[szamlazz-sync] issuer step failed');
  }
  // Phase 2 (20261212000100): a payment dated ahead enters the project's
  // schedule on its day. Absent before that migration — then nothing to do.
  await db.rpc('billing_mirror_due').then(() => null, () => null);
  console.log('[szamlazz-sync]', JSON.stringify({ issuers: issuers?.length ?? 0, read, refreshed }));
  return { issuers: issuers?.length ?? 0, read, refreshed };
}

export default async () => {
  const url = (env('SUPABASE_URL') || env('VITE_SUPABASE_URL') || '').replace(/\/+$/, '');
  const key = env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key || !env('BILLING_TOKEN_KEY')) return new Response(null, { status: 204 });
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  await run(db);
  return new Response(null, { status: 204 });
};

// Netlify Scheduled Functions; the published deploy only.
export const config = { schedule: '*/5 * * * *' };
