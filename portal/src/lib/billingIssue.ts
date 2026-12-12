import { useCallback, useEffect, useState } from 'react';
import { supabase, isConfigured } from '@/lib/supabase';
import { intlLocale, t } from '@/lib/i18n';
import { money } from '@/lib/money';

/**
 * Issuing through Számlázz.hu (supabase/BILLING.md, phase 4;
 * netlify/functions/szamlazz-writes.mjs). The Portal only fills a form and
 * shows what comes back: the SERVER validates the document, computes its
 * amounts and keeps it as a draft, and issues nothing but a draft whose hash
 * the person was shown. An answer that did not arrive is "unknown" — it is
 * settled by a read, never by sending again.
 */

export type DocKind = 'invoice' | 'proforma';
export type TaxSubject = 'company' | 'person' | 'eu' | 'foreign' | 'unknown';

/** The form as typed: numbers are still text. */
export interface FormItem { name: string; qty: string; unit: string; unit_price: string; vat: string; note: string }
export interface DraftForm {
  kind: DocKind; prefix: string; e_invoice: boolean; fulfilled_on: string; due_on: string;
  payment_method: string; currency: string; language: string; note: string; order_number: string; from_proforma: string;
  buyer: { name: string; country: string; zip: string; city: string; address: string; email: string; send_email: boolean; tax_subject: TaxSubject; tax_number: string; eu_tax_number: string };
  email: { subject: string; body: string; reply_to: string };
  items: FormItem[];
  link: { project_id: string; instalment_id: string | null } | null;
}

/** The document as the server will issue it. */
export interface PreparedDoc {
  kind: DocKind; prefix: string; e_invoice: boolean; fulfilled_on: string; due_on: string;
  payment_method: string; currency: string; language: string; note: string | null; order_number: string | null; from_proforma: string | null;
  buyer: { name: string; country: string | null; zip: string; city: string; address: string; email: string | null; send_email: boolean; tax_subject: TaxSubject; tax_number: string | null; eu_tax_number: string | null };
  email: { subject: string | null; body: string | null; reply_to: string | null } | null;
  items: { name: string; qty: number; unit: string; unit_price: number; vat: string; note: string | null; net: number; vat_amount: number; gross: number }[];
  totals: { net: number; vat: number; gross: number };
  link: { project_id: string; instalment_id: string | null } | null;
}
export interface Warning { code: string; number?: string; issued_on?: string }
export interface Prepared { draft_id: string; hash: string; doc: PreparedDoc; warnings: Warning[]; today: string }
export interface Issued { number: string; invoice_id: string | null; kind: DocKind; emailed?: string | null; link?: 'linked' | 'refused' | 'pending' | null }
export interface FieldError { field: string; code: string }

export const VAT_CODES_AAM = ['AAM', 'TAHK', 'EUE', 'EUFADE', 'EUFAD37', 'HO', 'ATK'];
export const VAT_CODES_VAT = ['27', '18', '5', '0', 'TAM', 'TAHK', 'EUT', 'EUKT', 'F.AFA', 'K.AFA', 'HO', 'EUE', 'EUFADE', 'EUFAD37', 'ATK', 'NAM', 'EAM'];
export const ISSUE_CURRENCIES = ['HUF', 'EUR', 'USD', 'GBP', 'CHF'];
export const ISSUE_LANGUAGES = ['hu', 'en', 'de'];
export const PAYMENT_METHODS = ['Átutalás', 'Készpénz', 'Bankkártya'];
export const PAYMENT_TITLES = ['átutalás', 'készpénz', 'bankkártya', 'egyéb'];

/** An exact amount: whole forints, two decimals in any other currency. */
export function exact(value: number, currency: string): string {
  if (currency === 'HUF') return money(value, 'HUF') ?? '—';
  return `${value.toLocaleString(intlLocale('en-GB'), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

/* ------------------------------------------------------------- the calls */

type Answer = Record<string, unknown> & { ok?: boolean; code?: string; message?: string | null; errors?: FieldError[] };

async function post(body: Record<string, unknown>): Promise<{ status: number; res: Response | null; data: Answer | null }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { status: 401, res: null, data: null };
  try {
    const res = await fetch('/api/szamlazz', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, res, data: isJson ? await res.clone().json().catch(() => null) as Answer | null : null };
  } catch {
    return { status: 0, res: null, data: null };
  }
}

/** What went wrong, as a sentence. `UNKNOWN` (the answer did not arrive) is handled by the callers, not here. */
function problem(status: number, a: Answer | null): string {
  if (status === 401) return t('Sign in again, then try once more.');
  switch (a?.code) {
    case 'AGENT': return t('Számlázz.hu answered with an error: {why}', { why: a.message ?? '—' });
    case 'NOT_CONNECTED': return t('Connect the Számla Agent key first.');
    case 'BILLING_NOT_CONFIGURED': return t('Invoicing is not set up on the server yet (BILLING_TOKEN_KEY).');
    case 'CHANGED': return t('This document changed since you saw it. Check the preview again.');
    case 'STALE': return t('The due date has passed since this was prepared. Set it again.');
    case 'LOCKED': return t('This document has already been sent to Számlázz.hu and can no longer be changed.');
    case 'BUSY': case 'UNSETTLED': return t('This document is being issued. Wait for the outcome before trying again.');
    case 'TOO_MANY': return t('There are too many unfinished drafts. Discard a few first.');
    case 'PREVIEW_ISSUED': return t('Számlázz.hu created a document for the preview: {number}. It is in the list; check it in Számlázz.hu.', { number: String(a.number ?? '') });
    case 'NO_PDF': case 'UNREACHABLE': return t('Számlázz.hu did not send a preview. Try again.');
    case 'NOT_REVERSIBLE': return t('This document cannot be reversed (it is reversed already, or it is not an invoice).');
    case 'NOT_PROFORMA': return t('Only a pro forma that still exists can be deleted.');
    case 'NOT_PAYABLE': return t('No payment can be recorded on this document.');
    case 'GONE': return t('This document no longer exists in Számlázz.hu. The list has been updated.');
    case 'OVER': return t('That is more than what is still owed on it: {amount}.', { amount: Number(a.owed ?? 0).toLocaleString(intlLocale('en-GB'), { maximumFractionDigits: 2 }) });
    case 'DUPLICATE': return t('A payment of this amount on this day is already on the document.');
    case 'INVALID': return t('Some fields need correcting.');
    case 'NOT_FOUND': return t('Not found — or not issued from this account.');
    default: return t('Számlázz.hu could not be reached. Try again.');
  }
}

export type PrepareResult = { prepared: Prepared } | { errors: FieldError[] } | { problem: string };
/** Validate, compute and keep the document; nothing is said to Számlázz.hu. */
export async function prepareDraft(issuerId: string, draftId: string | null, form: DraftForm): Promise<PrepareResult> {
  const { status, data } = await post({ op: 'draft', issuer_id: issuerId, draft_id: draftId, doc: form });
  if (status === 200 && data?.ok) return { prepared: data as unknown as Prepared };
  if (data?.code === 'INVALID' && data.errors?.length) return { errors: data.errors };
  return { problem: problem(status, data) };
}

const saveBlob = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};

/** Számlázz.hu's own PDF of the draft — no document is created. Returns a sentence only on failure. */
export async function previewDraftPdf(draftId: string): Promise<string | null> {
  const { status, res, data } = await post({ op: 'preview_pdf', draft_id: draftId });
  if (status === 200 && res && res.headers.get('content-type') === 'application/pdf') {
    saveBlob(await res.blob(), 'elonezet.pdf');
    return null;
  }
  return problem(status, data);
}

export type IssueResult = { issued: Issued } | { unknown: true } | { problem: string };
const outcome = (status: number, data: Answer | null): IssueResult => {
  if (status === 200 && data?.ok && data.state === 'issued') return { issued: data as unknown as Issued };
  if (status === 202 || data?.code === 'UNKNOWN' || data?.code === 'UNSETTLED') return { unknown: true };
  return { problem: problem(status, data) };
};
/** Issue exactly what was shown (`hash`). Sent once. */
export const issueDraft = async (draftId: string, hash: string): Promise<IssueResult> => {
  const { status, data } = await post({ op: 'issue', draft_id: draftId, hash });
  return outcome(status, data);
};

export type SettleResult = { issued: Issued } | { waiting: true } | { notIssued: true } | { problem: string };
/** Ask Számlázz.hu whether an "unknown" draft became a document. */
export async function settleDraft(draftId: string): Promise<SettleResult> {
  const { status, data } = await post({ op: 'settle', draft_id: draftId });
  if (status === 200 && data?.ok && data.state === 'issued') return { issued: data as unknown as Issued };
  if (status === 200 && data?.ok && data.state === 'draft') return { notIssued: true };
  if (status === 200 && data?.ok) return { waiting: true };
  return { problem: problem(status, data) };
}

export async function discardDraft(draftId: string): Promise<string | null> {
  const { status, data } = await post({ op: 'discard', draft_id: draftId });
  return status === 200 && data?.ok ? null : problem(status, data);
}

/** `unknown`: sent, and no answer arrived — it may have happened; read the document again before anything else. */
export type ActionResult = { ok: true; data: Answer } | { unknown: true } | { problem: string; code?: string };
async function act(body: Record<string, unknown>): Promise<ActionResult> {
  const { status, data } = await post(body);
  if (status === 200 && data?.ok) return { ok: true, data };
  if (status === 202) return { unknown: true };
  return { problem: problem(status, data), code: data?.code };
}
export const reverseInvoice = (invoiceId: string, number: string, reason: string, sendEmail: boolean) =>
  act({ op: 'storno', invoice_id: invoiceId, confirm: number, reason, send_email: sendEmail });
export const deleteProforma = (invoiceId: string, number: string) => act({ op: 'delete_proforma', invoice_id: invoiceId, confirm: number });
export const recordPayment = (invoiceId: string, number: string, p: { date: string; amount: number; title: string; note: string; again: boolean }) =>
  act({ op: 'pay', invoice_id: invoiceId, confirm: number, ...p });
export const refreshInvoice = (invoiceId: string) => act({ op: 'refresh', invoice_id: invoiceId });

/* ------------------------------------------------------------- the reads */

export interface DraftRow {
  id: string; issuer_id: string; origin: string; doc: PreparedDoc; hash: string;
  state: 'draft' | 'issuing' | 'issued' | 'failed' | 'unknown'; number: string | null; error: string | null; updated_at: string;
}
const DRAFT_COLUMNS = 'id, issuer_id, origin, doc, hash, state, number, error, updated_at';

/** The drafts not issued yet (and those whose outcome is not known) — this account's own, by row security. */
export function useOpenDrafts(reloadToken = 0) {
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const load = useCallback(async () => {
    if (!isConfigured) return;
    const { data, error } = await supabase.from('billing_drafts').select(DRAFT_COLUMNS).neq('state', 'issued').order('updated_at', { ascending: false }).limit(60);
    // Before 20261213000100 is applied there is no such table: no drafts, and no noise.
    setDrafts(error ? [] : (data ?? []) as unknown as DraftRow[]);
  }, []);
  useEffect(() => { void load(); }, [load, reloadToken]);
  return { drafts, reload: load };
}

export async function loadDraft(id: string): Promise<DraftRow | null> {
  const { data } = await supabase.from('billing_drafts').select(DRAFT_COLUMNS).eq('id', id).maybeSingle();
  return (data as unknown as DraftRow | null) ?? null;
}

export interface IssueIssuer { id: string; name: string; vat_status: 'aam' | 'vat'; prefixes: string[]; connected_at: string | null }
/** A buyer as the latest invoice to them has it. */
export interface KnownBuyer { key: string; name: string; tax_number: string | null; email: string | null; address: string | null }
export interface SourceInvoice {
  id: string; number: string; kind: string; currency: string; payment_method: string | null; note: string | null; e_invoice: boolean;
  buyer_name: string; buyer_tax_number: string | null; buyer_email: string | null; buyer_address: string | null;
  items: { name?: string; qty?: number | null; unit?: string | null; unit_price?: number | null; vat_rate?: string | null }[];
}
const SOURCE_COLUMNS = 'id, number, kind, currency, payment_method, note, e_invoice, buyer_name, buyer_tax_number, buyer_email, buyer_address, items';

export interface IssueContext {
  state: 'loading' | 'ready' | 'none' | 'error';
  issuers: IssueIssuer[];
  buyers: KnownBuyer[];
  /** What the last documents used, as defaults: the prefix issued with, e-invoice or paper. */
  lastPrefix: string | null;
  lastEInvoice: boolean;
}

/** Everything the form starts from: who issues, to whom they have issued before, and with which settings. */
export function useIssueContext(): IssueContext {
  const [cx, setCx] = useState<IssueContext>({ state: isConfigured ? 'loading' : 'none', issuers: [], buyers: [], lastPrefix: null, lastEInvoice: true });
  useEffect(() => {
    if (!isConfigured) return;
    let live = true;
    void (async () => {
      const issuers = await supabase.from('billing_issuers').select('id, name, vat_status, prefixes, connected_at').order('created_at');
      if (issuers.error) { if (live) setCx((p) => ({ ...p, state: 'error' })); return; }
      const list = (issuers.data ?? []) as IssueIssuer[];
      if (list.length === 0) { if (live) setCx((p) => ({ ...p, state: 'none' })); return; }
      const [recent, last] = await Promise.all([
        supabase.from('billing_invoices').select('buyer_name, buyer_tax_number, buyer_email, buyer_address, e_invoice, kind')
          .order('issued_on', { ascending: false }).limit(400),
        supabase.from('billing_drafts').select('doc').eq('state', 'issued').order('issued_at', { ascending: false }).limit(1),
      ]);
      const seen = new Set<string>();
      const buyers: KnownBuyer[] = [];
      for (const r of (recent.data ?? []) as { buyer_name: string; buyer_tax_number: string | null; buyer_email: string | null; buyer_address: string | null }[]) {
        const key = r.buyer_tax_number ?? r.buyer_name.trim().toLowerCase();
        if (!r.buyer_name || seen.has(key)) continue;
        seen.add(key);
        buyers.push({ key, name: r.buyer_name, tax_number: r.buyer_tax_number, email: r.buyer_email, address: r.buyer_address });
      }
      buyers.sort((a, b) => a.name.localeCompare(b.name, intlLocale('hu-HU')));
      const newest = ((recent.data ?? []) as { e_invoice: boolean; kind: string }[]).find((r) => r.kind === 'invoice');
      const lastDoc = (last.data?.[0] as { doc?: { prefix?: string } } | undefined)?.doc;
      if (live) setCx({ state: 'ready', issuers: list, buyers, lastPrefix: lastDoc?.prefix ?? null, lastEInvoice: newest ? newest.e_invoice : true });
    })();
    return () => { live = false; };
  }, []);
  return cx;
}

/** One invoice of this account's, to copy from (a pro forma to invoice, an invoice to repeat). */
export async function loadSourceInvoice(id: string): Promise<SourceInvoice | null> {
  const { data } = await supabase.from('billing_invoices').select(SOURCE_COLUMNS).eq('id', id).maybeSingle();
  return (data as unknown as SourceInvoice | null) ?? null;
}

export interface LinkTarget { project_id: string; project_name: string; client_name: string | null; currency: string; instalment_id: string | null; instalment_label: string | null; amount: number | null; due_on: string | null; last?: SourceInvoice | null }
/** The project (and instalment) an invoice is being issued for — read with this account's own rights. */
export async function loadLinkTarget(projectId: string, instalmentId: string | null): Promise<LinkTarget | null> {
  const p = await supabase.from('projects').select('id, name, currency, organization:organizations(id, name)').eq('id', projectId).maybeSingle();
  const project = p.data as unknown as { id: string; name: string; currency: string; organization: { id: string; name: string } | null } | null;
  if (!project) return null;
  type Instalment = { id: string; label: string; amount: number | string; due_on: string | null };
  const instalment = instalmentId
    ? ((await supabase.from('project_instalments').select('id, label, amount, due_on').eq('id', instalmentId).eq('project_id', projectId).maybeSingle()).data as Instalment | null)
    : null;
  // The buyer's details, from the last invoice issued for this client's projects.
  let last: SourceInvoice | null = null;
  if (project.organization) {
    const l = await supabase.from('billing_invoices').select(SOURCE_COLUMNS).eq('organization_id', project.organization.id).order('issued_on', { ascending: false }).limit(1);
    last = ((l.data ?? [])[0] as unknown as SourceInvoice | undefined) ?? null;
  }
  return {
    project_id: project.id, project_name: project.name, client_name: project.organization?.name ?? null, currency: project.currency,
    instalment_id: instalment?.id ?? null, instalment_label: instalment?.label ?? null,
    amount: instalment ? Number(instalment.amount) : null, due_on: instalment?.due_on ?? null, last,
  };
}

/** The prefix to issue with, guessed from a number series ("E-STR" is the e-invoice form of the prefix "STR"). */
export const prefixGuess = (series: string[]): string => (series[0] ?? '').replace(/^[ED]-/i, '');
