// =============================================================================
// /api/szamlazz-ipn?i=<issuer>&t=<token> — Számlázz.hu's payment notice (IPN)
// (20261211000100_billing.sql, supabase/BILLING.md)
//
// Számlázz.hu POSTs (form-encoded) when the paid amount of an invoice changes:
// szlahu_szamlaszam, szlahu_kifizetettbrutto, … The notice carries no
// signature, so it is only a nudge: the token in the URL (HMAC per issuer,
// szamlazz-lib.mjs → ipnToken) says which issuer, and the invoice is then READ
// from Számlázz.hu with that issuer's key — nothing in the notice itself is
// stored.
//
// Always 200 to a valid token: Számlázz.hu does not resend after a non-200
// answer anyway, and the daily refresh (szamlazz-sync.mjs) reads again any
// unpaid invoice whose reading failed here.
// =============================================================================
import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'node:crypto';
import { ipnToken, issuerKey, readOne } from './szamlazz-lib.mjs';

const env = (k) => (typeof process !== 'undefined' ? process.env[k] : undefined);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const done = (status = 200) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

/** A seam: the suite hands in its own client. */
export const __clients = {
  server: () => createClient(
    (env('SUPABASE_URL') || env('VITE_SUPABASE_URL') || '').replace(/\/+$/, ''),
    env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { persistSession: false, autoRefreshToken: false } },
  ),
};

function tokenOk(issuerId, token) {
  const want = Buffer.from(ipnToken(issuerId));
  const got = Buffer.from(String(token ?? ''));
  return got.length === want.length && timingSafeEqual(got, want);
}

export default async (req) => {
  if (req.method !== 'POST') return done(405);
  if (!env('BILLING_TOKEN_KEY') || !(env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY'))) return done(503);
  const q = new URL(req.url).searchParams;
  const issuerId = q.get('i') ?? '';
  if (!UUID.test(issuerId) || !tokenOk(issuerId, q.get('t'))) return done(404);

  let number = '';
  try {
    const form = new URLSearchParams(await req.text());
    number = (form.get('szlahu_szamlaszam') ?? '').trim();
  } catch { /* an empty notice */ }
  if (!/^[A-Za-z0-9][A-Za-z0-9/_-]{0,59}$/.test(number)) return done(200);

  const db = __clients.server();
  const { data: issuer } = await db.from('billing_issuers').select('id, prefixes, first_year').eq('id', issuerId).maybeSingle();
  if (!issuer) return done(200);
  const key = await issuerKey(db, issuerId);
  if (!key) return done(200);
  const r = await readOne(db, issuer, key, number, 'ipn');
  console.log('[szamlazz-ipn]', r.kind === 'error' ? 'read failed' : r.kind);
  return done(200);
};

export const config = { path: '/api/szamlazz-ipn' };
