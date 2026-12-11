import { useCallback, useEffect, useState } from 'react';
import { supabase, isConfigured } from '@/lib/supabase';
import { t } from '@/lib/i18n';

/**
 * Számlázz.hu (20261211000100_billing.sql, supabase/BILLING.md): the issuers
 * this account invoices as, read with its own session — row security shows an
 * issuer to its own account only, never to the owner's delegates. The Agent
 * key goes to /api/szamlazz once and never comes back.
 */

export interface BillingIssuer {
  id: string; name: string; vat_status: 'aam' | 'vat'; prefixes: string[]; first_year: number;
  tax_number: string | null; key_hint: string | null; connected_at: string | null;
  synced_at: string | null; last_error: string | null;
}
export interface BillingSeries { issuer_id: string; prefix: string; year: number; last_n: number; complete: boolean; probed_at: string | null }

type State = 'loading' | 'ready' | 'error' | 'unconfigured' | 'missing';

export function useBillingIssuers() {
  const [issuers, setIssuers] = useState<BillingIssuer[]>([]);
  const [series, setSeries] = useState<BillingSeries[]>([]);
  const [count, setCount] = useState<Record<string, number>>({});
  const [state, setState] = useState<State>(isConfigured ? 'loading' : 'unconfigured');
  const load = useCallback(async () => {
    if (!isConfigured) return;
    const { data, error } = await supabase.from('billing_issuers')
      .select('id, name, vat_status, prefixes, first_year, tax_number, key_hint, connected_at, synced_at, last_error').order('created_at');
    if (error) { console.error('[billing_issuers]', error.code); setState(error.code === 'PGRST205' || error.code === '42P01' ? 'missing' : 'error'); return; }
    const list = (data ?? []) as BillingIssuer[];
    setIssuers(list);
    if (list.length > 0) {
      const { data: s } = await supabase.from('billing_series').select('issuer_id, prefix, year, last_n, complete, probed_at').order('year');
      setSeries((s ?? []) as BillingSeries[]);
      const counts: Record<string, number> = {};
      for (const i of list) {
        const { count: n } = await supabase.from('billing_invoices').select('id', { count: 'exact', head: true }).eq('issuer_id', i.id);
        counts[i.id] = n ?? 0;
      }
      setCount(counts);
    }
    setState('ready');
  }, []);
  useEffect(() => { void load(); }, [load]);
  return { issuers, series, count, state, reload: load };
}

/** "E-STR-2026-12" or "E-STR" → "E-STR"; null when it is neither. */
export function prefixOf(input: string): string | null {
  const s = input.trim();
  const full = s.match(/^([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)-\d{4}-\d{1,7}$/);
  const p = full ? full[1] : s;
  return /^[A-Za-z0-9]{1,12}(-[A-Za-z0-9]{1,12}){0,3}$/.test(p) && p.length <= 30 ? p : null;
}

export async function createIssuer(v: { name: string; vat_status: 'aam' | 'vat'; prefixes: string[]; first_year: number }) {
  const { data, error } = await supabase.from('billing_issuers').insert(v).select('id').single();
  if (error) { console.error('[billing_issuers insert]', error.code); return { error: t('The issuer could not be saved.') }; }
  return { id: (data as { id: string }).id };
}

export async function updateIssuer(id: string, patch: Partial<Pick<BillingIssuer, 'name' | 'vat_status' | 'prefixes' | 'first_year'>>) {
  const { error } = await supabase.from('billing_issuers').update(patch).eq('id', id);
  if (error) { console.error('[billing_issuers update]', error.code); return t('The issuer could not be saved.'); }
  return null;
}

type Answer = { ok?: boolean; code?: string; message?: string; ipn_url?: string; key_hint?: string; first?: string | null; read?: number; refreshed?: number; done?: boolean; connected?: boolean };

async function call(body: Record<string, unknown>): Promise<Answer & { error?: string }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { error: t('Sign in again, then try once more.') };
  try {
    const res = await fetch('/api/szamlazz', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    const a = await res.json().catch(() => null) as Answer | null;
    if (res.ok && a?.ok) return a;
    const code = a?.code;
    if (code === 'BILLING_NOT_CONFIGURED') return { error: t('Invoicing is not set up on the server yet (BILLING_TOKEN_KEY).') };
    if (code === 'KEY_FORMAT') return { error: t('This does not look like a Számla Agent key. Copy it again from Számlázz.hu.') };
    if (code === 'KEY_REFUSED') return { error: t('Számlázz.hu refused this key: {why}', { why: a?.message ?? '—' }) };
    if (code === 'NOT_CONNECTED') return { error: t('Connect the Számla Agent key first.') };
    if (code === 'AGENT') return { error: t('Számlázz.hu answered with an error: {why}', { why: a?.message ?? '—' }) };
    return { error: t('Számlázz.hu could not be reached. Try again.') };
  } catch {
    return { error: t('Számlázz.hu could not be reached. Try again.') };
  }
}

export const billingStatus = (issuer_id: string) => call({ op: 'status', issuer_id });
export const connectBilling = (issuer_id: string, key: string) => call({ op: 'connect', issuer_id, key });
export const disconnectBilling = (issuer_id: string) => call({ op: 'disconnect', issuer_id });
export const syncBilling = (issuer_id: string) => call({ op: 'sync', issuer_id });
