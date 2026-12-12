import { useCallback, useEffect, useState } from 'react';
import type { MatchInstalment, MatchManualPayment, MatchProject } from '@/lib/billingMatch';
import { supabase, isConfigured } from '@/lib/supabase';
import { t } from '@/lib/i18n';
import type { LedgerInvoice } from '@/lib/billingStats';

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
  window.dispatchEvent(new Event(ISSUER_MADE));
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

/* ------------------------------------------------ phase 2: the projects */

/** An invoice as the project screen shows it (the issuer's own account only — row security). */
export interface LinkedInvoice {
  id: string; number: string; kind: string; issued_on: string; due_on: string | null; currency: string;
  gross: number; paid: number; paid_on: string | null; buyer_name: string; project_id: string | null;
  instalment_id: string | null; client_visible: boolean; billing_state: string;
}
const INVOICE_COLUMNS = 'id, number, kind, issued_on, due_on, currency, gross, paid, paid_on, buyer_name, project_id, instalment_id, client_visible, billing_state';
const LINKABLE = ['invoice', 'advance', 'final', 'corrective'];

/**
 * The invoices linked to a project, and those still free to link. Empty — and
 * `available: false` — for anyone who has no issuer: the delegates see the
 * mirrored payments in the schedule, never the invoices.
 */
export function useProjectInvoices(projectId: string, reloadToken = 0) {
  const [linked, setLinked] = useState<LinkedInvoice[]>([]);
  const [free, setFree] = useState<LinkedInvoice[]>([]);
  const [available, setAvailable] = useState(false);
  const load = useCallback(async () => {
    if (!isConfigured) return;
    const { count, error } = await supabase.from('billing_issuers').select('id', { count: 'exact', head: true });
    if (error || !count) { setAvailable(false); return; }
    const [a, b] = await Promise.all([
      supabase.from('billing_invoices').select(INVOICE_COLUMNS).eq('project_id', projectId).order('issued_on', { ascending: false }),
      supabase.from('billing_invoices').select(INVOICE_COLUMNS).is('project_id', null).eq('cancelled', false).eq('test', false)
        .in('kind', LINKABLE).order('issued_on', { ascending: false }).limit(300),
    ]);
    if (a.error || b.error) { console.error('[billing_invoices]', a.error?.code ?? b.error?.code); setAvailable(false); return; }
    const num = (r: Record<string, unknown>) => ({ ...r, gross: Number(r.gross), paid: Number(r.paid) }) as LinkedInvoice;
    setLinked((a.data ?? []).map(num));
    setFree((b.data ?? []).map(num));
    setAvailable(true);
  }, [projectId]);
  useEffect(() => { void load(); }, [load, reloadToken]);
  return { linked, free, available, reload: load };
}

const LINK_REFUSALS: [RegExp, string][] = [
  [/billing_link_currency/, 'The invoice and the project are in different currencies.'],
  [/billing_link_kind/, 'Only invoices can be linked — not a pro forma or a storno.'],
  [/billing_link_project|foreign key/, 'This project or instalment is not available.'],
  [/payment_impact_free/, 'An Impact project takes no payment.'],
];
async function linkUpdate(id: string, patch: Record<string, unknown>) {
  const { error } = await supabase.from('billing_invoices').update(patch).eq('id', id);
  if (!error) return null;
  console.error('[billing link]', error.code);
  const hit = LINK_REFUSALS.find(([re]) => re.test(`${error.message} ${error.details ?? ''}`));
  return t(hit ? hit[1] : 'The invoice could not be linked.');
}
export const linkInvoice = (id: string, projectId: string, instalmentId: string | null) => linkUpdate(id, { project_id: projectId, instalment_id: instalmentId });
export const unlinkInvoice = (id: string) => linkUpdate(id, { project_id: null, instalment_id: null });
export const setInvoiceClientVisible = (id: string, visible: boolean) => linkUpdate(id, { client_visible: visible });

/** The invoice's PDF from Számlázz.hu, saved as a file. Returns a sentence only on failure. */
export async function downloadInvoicePdf(id: string, number: string, failText = t('The PDF could not be fetched from Számlázz.hu. Try again.')) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return failText;
  try {
    const res = await fetch('/api/szamlazz', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ op: 'pdf', invoice_id: id }),
    });
    if (!res.ok || res.headers.get('content-type') !== 'application/pdf') return failText;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `${number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return null;
  } catch {
    return failText;
  }
}

/* ------------------------------------------------ phase 3: the dashboard */

export interface LedgerIssuer { id: string; name: string; vat_status: 'aam' | 'vat'; connected_at: string | null; synced_at: string | null; last_error: string | null }

const LEDGER_COLUMNS = 'id, issuer_id, number, kind, issued_on, fulfilled_on, due_on, currency, net, gross, paid, paid_on, cancelled, test, '
  + 'buyer_name, buyer_tax_number, buyer_email, project_id, instalment_id, payment_method, billing_state, payments:billing_invoice_payments(paid_on, amount, method)';
const PAGE = 1000;

/**
 * Every invoice of this account's issuers, with its payments — what the
 * Invoicing screen is computed from (lib/billingStats.ts). Row security hands
 * an account its own issuers' invoices and nobody else's; `none` is an account
 * that has no issuer.
 */
export function useBillingLedger(reloadToken = 0) {
  const [issuers, setIssuers] = useState<LedgerIssuer[]>([]);
  const [rows, setRows] = useState<LedgerInvoice[]>([]);
  const [state, setState] = useState<State | 'none'>(isConfigured ? 'loading' : 'unconfigured');
  const load = useCallback(async () => {
    if (!isConfigured) return;
    const { data, error } = await supabase.from('billing_issuers').select('id, name, vat_status, connected_at, synced_at, last_error').order('created_at');
    if (error) { console.error('[billing_issuers]', error.code); setState(error.code === 'PGRST205' || error.code === '42P01' ? 'missing' : 'error'); return; }
    const list = (data ?? []) as LedgerIssuer[];
    setIssuers(list);
    if (list.length === 0) { setState('none'); return; }
    const all: LedgerInvoice[] = [];
    for (let from = 0; ; from += PAGE) {
      const page = await supabase.from('billing_invoices').select(LEDGER_COLUMNS).order('issued_on', { ascending: false }).order('number', { ascending: false }).range(from, from + PAGE - 1);
      if (page.error) { console.error('[billing_invoices]', page.error.code); setState('error'); return; }
      const got = (page.data ?? []) as unknown as (LedgerInvoice & { payments: { paid_on: string; amount: number | string; method: string | null }[] | null })[];
      for (const r of got) {
        all.push({ ...r, net: Number(r.net), gross: Number(r.gross), paid: Number(r.paid),
          payments: (r.payments ?? []).map((p) => ({ ...p, amount: Number(p.amount) })) });
      }
      if (got.length < PAGE) break;
    }
    setRows(all);
    setState('ready');
  }, []);
  useEffect(() => { void load(); }, [load, reloadToken]);
  return { issuers, rows, state, reload: load };
}

const ISSUER_MADE = 'stratos:billing-issuer-made';
let issuerAsked: Promise<boolean> | null = null;
/** Whether this account invoices as anybody — decides if the Invoicing screen is in the menu. Asked once per page load. */
export function useHasIssuer(enabled: boolean): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    if (!enabled || !isConfigured) return;
    issuerAsked ??= Promise.resolve(supabase.from('billing_issuers').select('id', { count: 'exact', head: true }))
      .then(({ count, error }) => !error && (count ?? 0) > 0, () => false);
    let live = true;
    void issuerAsked.then((v) => { if (live) setHas(v); });
    // An issuer made on this page load (Settings) puts the item in the menu at once, without a reload.
    const made = () => { issuerAsked = Promise.resolve(true); if (live) setHas(true); };
    window.addEventListener(ISSUER_MADE, made);
    return () => { live = false; window.removeEventListener(ISSUER_MADE, made); };
  }, [enabled]);
  return has;
}

/* ------------------------------------------------ link suggestions */

const DISMISSED_KEY = 'stratos.billing.match.dismissed';
const readDismissed = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(-500) : []; } catch { return []; }
};

/**
 * What lib/billingMatch.ts needs besides the invoices: the projects with their
 * clients, the instalments, and what was recorded on them by hand. Read with
 * this account's own rights — an account that does not see the projects gets
 * no suggestion. "Not this" is remembered in this browser only.
 */
export function useMatchData(enabled: boolean) {
  const [data, setData] = useState<{ projects: MatchProject[]; instalments: MatchInstalment[]; manualPayments: MatchManualPayment[] } | null>(null);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  useEffect(() => {
    if (!enabled || !isConfigured) return;
    let live = true;
    void (async () => {
      const [p, i, m] = await Promise.all([
        supabase.from('projects').select('id, name, currency, program, archived_at, organization:organizations(id, name)').limit(2000),
        supabase.from('project_instalments').select('id, project_id, label, amount, due_on').limit(5000),
        supabase.from('project_payments').select('instalment_id, amount').neq('origin', 'szamlazz').limit(5000),
      ]);
      if (!live || p.error || i.error || m.error) return;
      type P = { id: string; name: string; currency: string; program: string | null; archived_at: string | null; organization: { id: string; name: string } | null };
      setData({
        projects: ((p.data ?? []) as unknown as P[]).map((r) => ({ id: r.id, name: r.name, currency: r.currency, program: r.program, archived_at: r.archived_at,
          organization_id: r.organization?.id ?? null, organization_name: r.organization?.name ?? null })),
        instalments: ((i.data ?? []) as { id: string; project_id: string; label: string; amount: number | string; due_on: string | null }[]).map((r) => ({ ...r, amount: Number(r.amount) })),
        manualPayments: ((m.data ?? []) as { instalment_id: string; amount: number | string }[]).map((r) => ({ instalment_id: r.instalment_id, amount: Number(r.amount) })),
      });
    })();
    return () => { live = false; };
  }, [enabled]);
  const dismiss = useCallback((invoiceId: string) => {
    setDismissed((d) => {
      const next = [...d.filter((x) => x !== invoiceId), invoiceId];
      try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next.slice(-500))); } catch { /* private mode: remembered until reload */ }
      return next;
    });
  }, []);
  return { data, dismissed, dismiss };
}
