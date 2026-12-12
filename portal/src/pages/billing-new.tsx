import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Download, Plus, Trash2 } from 'lucide-react';
import { Segmented } from '@/components/charts';
import { Button, DataState, Dialog, ErrorState, Field, Input, Panel, SectionHeader, Select, Skeleton, Textarea, cn } from '@/components/ui';
import { shortDate } from '@/lib/pipeline';
import { budapestToday } from '@/lib/paymentRules';
import { t } from '@/lib/i18n';
import { downloadInvoicePdf } from '@/lib/billing';
import { amounts, rateOf, splitAddress, totals } from '@/lib/invoiceMath';
import {
  ISSUE_CURRENCIES, ISSUE_LANGUAGES, PAYMENT_METHODS, VAT_CODES_AAM, VAT_CODES_VAT,
  discardDraft, exact, issueDraft, loadDraft, loadLinkTarget, loadSourceInvoice, prefixGuess, prepareDraft, previewDraftPdf, settleDraft, useIssueContext,
  type DraftForm, type FieldError, type FormItem, type IssueContext, type IssueIssuer, type Issued, type LinkTarget, type Prepared, type PreparedDoc,
  type SourceInvoice, type TaxSubject, type Warning,
} from '@/lib/billingIssue';

/**
 * A NEW INVOICE OR PRO FORMA (supabase/BILLING.md, phase 4).
 *
 * Three steps, and the middle one cannot be skipped: the form → the document
 * exactly as the server will issue it (validated and computed there, with
 * Számlázz.hu's own PDF on request — no document is created for it) → issued.
 * An issued invoice cannot be deleted, only reversed, so the last button says
 * so and asks once more.
 *
 * Only an issuer's own account gets here with anything to issue as: the
 * server reads the issuer with the person's session before it does anything.
 */

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const typed = (s: string) => { const v = Number(s.replace(/\s/g, '').replace(',', '.')); return s.trim() === '' ? '' : Number.isFinite(v) ? v : s; };
const shown = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n).replace('.', ','));
const item = (vat: string): FormItem => ({ name: '', qty: '1', unit: 'db', unit_price: '', vat, note: '' });
const codesOf = (issuer: IssueIssuer) => (issuer.vat_status === 'vat' ? VAT_CODES_VAT : VAT_CODES_AAM);

const LANGUAGE: Record<string, string> = { hu: 'Hungarian', en: 'English', de: 'German' };
const SUBJECT: [TaxSubject, string][] = [
  ['company', 'Hungarian business (has a tax number)'], ['person', 'Private person (no tax number)'],
  ['eu', 'Company in another EU country'], ['foreign', 'Company outside the EU'], ['unknown', 'Not known'],
];
const VAT_NAME: Record<string, string> = {
  AAM: 'AAM — exempt (alanyi adómentes)', TAHK: 'TAHK — outside the scope of VAT', TAM: 'TAM — exempt by subject', EUE: 'EUE — supplied in another member state',
  EUFADE: 'EUFADE — reverse charge, another member state', EUFAD37: 'EUFAD37 — reverse charge, Art. 37', HO: 'HO — supplied in a third country', ATK: 'ATK — outside the scope of VAT',
  EUT: 'EUT — goods to another member state', EUKT: 'EUKT — goods outside the EU', 'F.AFA': 'F.AFA — domestic reverse charge', 'K.AFA': 'K.AFA — margin scheme',
  NAM: 'NAM — exempt, other international', EAM: 'EAM — exempt export',
};
const vatName = (code: string) => (/^\d/.test(code) ? `${code}%` : t(VAT_NAME[code] ?? code));

const ERROR: Record<string, string> = {
  required: 'Required.', invalid: 'Not valid.', too_long: 'Too long.', date: 'Not a valid date.', date_far: 'More than a year away.',
  due_before_today: 'The due date cannot be before today.', not_allowed: 'Not available here.', too_many: 'Too many lines.',
  total_not_positive: 'The total must be above zero.', project: 'This project is not available.', instalment: 'This instalment is not available.',
  currency: 'The invoice and the project are in different currencies.',
  'buyer.tax_number:not_allowed': 'A private person has no tax number.',
  'from_proforma:invalid': 'This pro forma no longer exists.',
};
const errorText = (e: FieldError) => t(ERROR[`${e.field}:${e.code}`] ?? ERROR[e.code] ?? 'Not valid.');
/** Errors that belong to no single field of the form. */
const GENERAL = ['items', 'link', 'from_proforma', 'kind'];

function blank(issuer: IssueIssuer, cx: IssueContext, today: string): DraftForm {
  return {
    kind: 'invoice', prefix: cx.lastPrefix ?? prefixGuess(issuer.prefixes), e_invoice: cx.lastEInvoice, fulfilled_on: today, due_on: addDays(today, 8),
    payment_method: PAYMENT_METHODS[0], currency: 'HUF', language: 'hu', note: '', order_number: '', from_proforma: '',
    buyer: { name: '', country: '', zip: '', city: '', address: '', email: '', send_email: false, tax_subject: 'company', tax_number: '', eu_tax_number: '' },
    email: { subject: '', body: '', reply_to: '' },
    items: [item(codesOf(issuer)[0])],
    link: null,
  };
}

/** A stored draft, back in the form. */
function fromDoc(doc: PreparedDoc): DraftForm {
  return {
    kind: doc.kind, prefix: doc.prefix, e_invoice: doc.e_invoice, fulfilled_on: doc.fulfilled_on, due_on: doc.due_on,
    payment_method: doc.payment_method, currency: doc.currency, language: doc.language, note: doc.note ?? '', order_number: doc.order_number ?? '',
    from_proforma: doc.from_proforma ?? '',
    buyer: { ...doc.buyer, country: doc.buyer.country ?? '', email: doc.buyer.email ?? '', tax_number: doc.buyer.tax_number ?? '', eu_tax_number: doc.buyer.eu_tax_number ?? '' },
    email: { subject: doc.email?.subject ?? '', body: doc.email?.body ?? '', reply_to: doc.email?.reply_to ?? '' },
    items: doc.items.map((i) => ({ name: i.name, qty: shown(i.qty), unit: i.unit, unit_price: shown(i.unit_price), vat: i.vat, note: i.note ?? '' })),
    link: doc.link,
  };
}

const buyerOf = (form: DraftForm, b: { name: string; tax_number: string | null; email: string | null; address: string | null }): DraftForm['buyer'] => ({
  ...form.buyer, name: b.name, ...splitAddress(b.address), email: b.email ?? '', tax_number: b.tax_number ?? '', eu_tax_number: '',
  tax_subject: b.tax_number ? (/^\d{8}-?\d-?\d{2}$/.test(b.tax_number) ? 'company' : 'foreign') : 'person',
});

/** An earlier document as the start of a new one: a pro forma to invoice, or an invoice to repeat. */
function fromInvoice(form: DraftForm, src: SourceInvoice, codes: string[], invoicing: boolean): DraftForm {
  const method = PAYMENT_METHODS.find((m) => m.toLowerCase() === (src.payment_method ?? '').toLowerCase()) ?? form.payment_method;
  const items = src.items.filter((i) => i.name).map((i) => ({
    name: i.name ?? '', qty: shown(i.qty ?? 1), unit: i.unit ?? 'db', unit_price: shown(i.unit_price), vat: i.vat_rate && codes.includes(i.vat_rate) ? i.vat_rate : codes[0], note: '',
  }));
  return {
    ...form, kind: 'invoice', payment_method: method, currency: ISSUE_CURRENCIES.includes(src.currency) ? src.currency : form.currency,
    e_invoice: src.kind === 'proforma' ? form.e_invoice : src.e_invoice, from_proforma: invoicing ? src.number : '',
    buyer: buyerOf(form, { name: src.buyer_name, tax_number: src.buyer_tax_number, email: src.buyer_email, address: src.buyer_address }),
    items: items.length ? items : form.items,
  };
}

/** Issued for a project's instalment: its name, amount and due date, and the client's details from their last invoice. */
function forTarget(form: DraftForm, tg: LinkTarget, today: string): DraftForm {
  const last = tg.last;
  return {
    ...form, currency: ISSUE_CURRENCIES.includes(tg.currency) ? tg.currency : form.currency,
    due_on: tg.due_on && tg.due_on >= today ? tg.due_on : form.due_on,
    buyer: last ? buyerOf(form, { name: last.buyer_name, tax_number: last.buyer_tax_number, email: last.buyer_email, address: last.buyer_address })
      : { ...form.buyer, name: tg.client_name ?? '' },
    items: [{ ...form.items[0], name: [tg.project_name, tg.instalment_label].filter(Boolean).join(' — '), unit_price: shown(tg.amount) }],
    link: { project_id: tg.project_id, instalment_id: tg.instalment_id },
  };
}

export function IssueScreen() {
  const cx = useIssueContext();
  if (cx.state === 'loading') return <Skeleton className="h-64 w-full" />;
  if (cx.state === 'error') return <Panel><ErrorState message={t('The invoices could not be read.')} /></Panel>;
  if (cx.state === 'none') {
    return (
      <Panel>
        <DataState kind="empty" title={t('No invoicing connected to this account')}
          body={t('Invoices are issued only from the account they belong to. Connect Számlázz.hu in Settings first.')}
          action={<Link to="/settings" className="text-xs text-signal underline underline-offset-4">{t('Open Settings')}</Link>} />
      </Panel>
    );
  }
  return <Composer cx={cx} />;
}

type Step = 'form' | 'preview' | 'unknown' | 'done';

function Composer({ cx }: { cx: IssueContext }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const today = budapestToday();
  const [issuerId, setIssuerId] = useState(cx.issuers.find((i) => i.id === params.get('issuer'))?.id ?? cx.issuers[0].id);
  const issuer = cx.issuers.find((i) => i.id === issuerId) ?? cx.issuers[0];
  const codes = codesOf(issuer);
  const [form, setForm] = useState<DraftForm>(() => blank(issuer, cx, today));
  const [draftId, setDraftId] = useState<string | null>(null);
  const [target, setTarget] = useState<LinkTarget | null>(null);
  const [step, setStep] = useState<Step>('form');
  const [ready, setReady] = useState(false);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  // What the page was opened for: an unfinished draft, a pro forma to invoice,
  // an invoice to repeat, or a project's instalment.
  useEffect(() => {
    let live = true;
    void (async () => {
      const draft = params.get('draft');
      const source = params.get('from') ?? params.get('copy');
      const project = params.get('project');
      if (draft) {
        const row = await loadDraft(draft);
        if (live && row && row.state !== 'issued') {
          setDraftId(row.id);
          setIssuerId(row.issuer_id);
          setForm(fromDoc(row.doc));
          if (row.state === 'unknown' || row.state === 'issuing') setStep('unknown');
          else if (row.state === 'failed' && row.error) setProblem(t('Számlázz.hu refused this document last time: {why}', { why: row.error }));
          if (row.doc.link) { const tg = await loadLinkTarget(row.doc.link.project_id, row.doc.link.instalment_id); if (live) setTarget(tg); }
        }
      } else if (source) {
        const src = await loadSourceInvoice(source);
        if (live && src) setForm((f) => fromInvoice(f, src, codes, params.has('from') && src.kind === 'proforma'));
      } else if (project) {
        const tg = await loadLinkTarget(project, params.get('instalment'));
        if (live && tg) { setTarget(tg); setForm((f) => forTarget(f, tg, today)); }
      }
      if (live) setReady(true);
    })();
    return () => { live = false; };
    // Once, for the address the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fieldError = (field: string) => { const e = errors.find((x) => x.field === field); return e ? errorText(e) : undefined; };
  const general = errors.filter((e) => GENERAL.includes(e.field));
  // A field being corrected stops saying it is wrong; the server judges it again at the next preview.
  const clear = (...fields: string[]) => setErrors((es) => (es.length ? es.filter((e) => !fields.some((f) => e.field === f || e.field.startsWith(`${f}.`))) : es));
  const set = (patch: Partial<DraftForm>) => { clear(...Object.keys(patch)); setForm((f) => ({ ...f, ...patch })); };
  const setBuyer = (patch: Partial<DraftForm['buyer']>) => {
    clear(...Object.keys(patch).map((k) => `buyer.${k}`), ...('tax_subject' in patch ? ['buyer.tax_number', 'buyer.eu_tax_number'] : []));
    setForm((f) => ({ ...f, buyer: { ...f.buyer, ...patch } }));
  };
  const setItem = (i: number, patch: Partial<FormItem>) => { clear('items'); setForm((f) => ({ ...f, items: f.items.map((it, n) => (n === i ? { ...it, ...patch } : it)) })); };

  const lines = useMemo(() => form.items.map((it) => {
    const price = typed(it.unit_price);
    const qty = typed(it.qty);
    return typeof price === 'number' && typeof qty === 'number' ? amounts(price, qty, rateOf(it.vat), form.currency) : { net: 0, vat: 0, gross: 0 };
  }), [form.items, form.currency]);
  const sum = totals(lines, form.currency);

  const toPreview = async () => {
    setBusy('prepare'); setProblem(null); setNotice(null);
    const payload = { ...form, items: form.items.map((it) => ({ ...it, qty: typed(it.qty), unit_price: typed(it.unit_price) })) };
    const r = await prepareDraft(issuer.id, draftId, payload as unknown as DraftForm);
    setBusy(null);
    if ('prepared' in r) { setPrepared(r.prepared); setDraftId(r.prepared.draft_id); setErrors([]); setStep('preview'); window.scrollTo({ top: 0 }); return; }
    if ('errors' in r) { setErrors(r.errors); return; }
    setProblem(r.problem);
  };
  const pdf = async () => { if (!prepared) return; setBusy('pdf'); setProblem(await previewDraftPdf(prepared.draft_id)); setBusy(null); };
  const issue = async () => {
    if (!prepared) return;
    setAsking(false); setBusy('issue'); setProblem(null);
    const r = await issueDraft(prepared.draft_id, prepared.hash);
    setBusy(null);
    if ('issued' in r) { setIssued(r.issued); setStep('done'); return; }
    if ('unknown' in r) { setStep('unknown'); return; }
    setProblem(r.problem);
  };
  const settle = async () => {
    if (!draftId) return;
    setBusy('settle'); setProblem(null); setNotice(null);
    const r = await settleDraft(draftId);
    setBusy(null);
    if ('issued' in r) { setIssued(r.issued); setStep('done'); return; }
    if ('waiting' in r) { setNotice(t('Still not known. Számlázz.hu may be finishing it: ask again in half a minute.')); return; }
    if ('notIssued' in r) { setNotice(t('It was not issued: Számlázz.hu has no document for it. You can check it and issue it again.')); setStep('form'); return; }
    setProblem(r.problem);
  };
  const discard = async () => {
    if (draftId) { setBusy('discard'); const p = await discardDraft(draftId); setBusy(null); if (p) { setProblem(p); return; } }
    navigate('/billing');
  };

  if (!ready) return <Skeleton className="h-64 w-full" />;

  const back = <Link to="/billing" className="t-note inline-flex items-center gap-1 underline-offset-4 hover:underline"><ArrowLeft size={12} aria-hidden="true" />{t('Invoicing')}</Link>;
  const alerts = (
    <>
      {problem && <p role="alert" className="rounded-sm border border-danger/40 px-3 py-2 text-xs text-danger" data-issue-problem>{problem}</p>}
      {notice && <p role="status" className="rounded-sm border border-hair px-3 py-2 text-xs text-paper" data-issue-notice>{notice}</p>}
    </>
  );

  if (step === 'done' && issued) return <Done issued={issued} target={target} back={back} />;

  if (step === 'unknown') {
    return (
      <div className="grid max-w-3xl gap-4" data-issue-step="unknown">
        {back}
        <Panel>
          <SectionHeader title={t('The outcome is not known yet')} />
          <div className="grid gap-3 px-4 py-4 text-[13.5px] text-paper">
            <p>{t('The document was sent to Számlázz.hu, but its answer did not arrive. It may have been issued, or not.')}</p>
            <p className="text-haze">{t('Nothing is sent again until this is settled: the Portal asks Számlázz.hu whether a document exists for this draft.')}</p>
            {alerts}
            <div><Button variant="primary" disabled={busy !== null} onClick={() => void settle()}>{t('Check now')}</Button></div>
          </div>
        </Panel>
      </div>
    );
  }

  if (step === 'preview' && prepared) {
    const doc = prepared.doc;
    const what = doc.kind === 'proforma' ? t('pro forma') : t('invoice');
    return (
      <div className="grid max-w-4xl gap-4" data-issue-step="preview">
        {back}
        <Sheet issuer={issuer} prepared={prepared} target={target} />
        {alerts}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => { setStep('form'); setProblem(null); }} disabled={busy !== null}>{t('Back to editing')}</Button>
          <Button onClick={() => void pdf()} disabled={busy !== null || !issuer.connected_at}>
            <Download size={13} aria-hidden="true" /> {busy === 'pdf' ? t('Asking Számlázz.hu…') : t('PDF preview from Számlázz.hu')}
          </Button>
          <Button variant="primary" className="ml-auto" onClick={() => setAsking(true)} disabled={busy !== null || !issuer.connected_at} data-issue-go>
            {busy === 'issue' ? t('Issuing…') : doc.kind === 'proforma' ? t('Issue the pro forma') : t('Issue the invoice')}
          </Button>
        </div>
        <p className="t-note">{t('The PDF preview is made by Számlázz.hu without creating a document, and no e-mail is sent for it.')}</p>
        <Dialog open={asking} onClose={() => setAsking(false)} title={doc.kind === 'proforma' ? t('Issue this pro forma?') : t('Issue this invoice?')}
          description={doc.kind === 'proforma'
            ? t('A pro forma is not an invoice: it can be deleted later.')
            : t('This becomes a real invoice in your bookkeeping. It cannot be deleted or edited afterwards — only reversed with a storno invoice.')}
          footer={<>
            <Button size="sm" onClick={() => setAsking(false)}>{t('Cancel')}</Button>
            <Button size="sm" variant="primary" onClick={() => void issue()} data-issue-confirm>{t('Issue it now')}</Button>
          </>}>
          <dl className="grid gap-1.5 text-[13.5px]" data-issue-summary>
            <div className="flex justify-between gap-4"><dt className="text-haze">{t('Kind of document')}</dt><dd className="text-paper">{what}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-haze">{t('Buyer')}</dt><dd className="text-right text-paper">{doc.buyer.name}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-haze">{t('Total')}</dt><dd className="num text-paper">{exact(doc.totals.gross, doc.currency)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-haze">{t('E-mail to the buyer')}</dt><dd className="text-right text-paper">{doc.buyer.send_email ? doc.buyer.email : t('none')}</dd></div>
          </dl>
        </Dialog>
      </div>
    );
  }

  return (
    <form className="grid max-w-4xl gap-4" data-issue-step="form" noValidate onSubmit={(e) => { e.preventDefault(); void toPreview(); }}>
      {back}
      {!issuer.connected_at && (
        <p role="status" className="rounded-sm border border-danger/40 px-3 py-2 text-xs text-danger">
          {t('This issuer is not connected to Számlázz.hu yet. Enter its Agent key in Settings.')}
        </p>
      )}

      <Panel aria-label={t('Document details')}>
        <SectionHeader title={form.from_proforma ? t('Invoice from pro forma {number}', { number: form.from_proforma }) : t('New document')}
          note={t('issued by {name}', { name: issuer.name })}
          action={!form.from_proforma && (
            <Segmented label={t('Document type')} value={form.kind} onChange={(kind) => set({ kind, link: kind === 'proforma' ? null : form.link })}
              options={[{ id: 'invoice', label: t('Invoice') }, { id: 'proforma', label: t('Pro forma') }]} />
          )} />
        <div className="grid items-start gap-3 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
          {cx.issuers.length > 1 && (
            <Field id="in-issuer" label={t('Issuer')}>
              <Select id="in-issuer" className="w-full py-2.5 text-sm" value={issuer.id} disabled={draftId !== null}
                onChange={(e) => { const next = cx.issuers.find((i) => i.id === e.target.value)!; setIssuerId(next.id); set({ prefix: prefixGuess(next.prefixes), items: form.items.map((it) => ({ ...it, vat: codesOf(next)[0] })) }); }}>
                {cx.issuers.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </Select>
            </Field>
          )}
          <Field id="in-fulfilled" label={t('Date of fulfilment')} error={fieldError('fulfilled_on')}>
            <Input id="in-fulfilled" type="date" value={form.fulfilled_on} onChange={(e) => set({ fulfilled_on: e.target.value })} invalid={Boolean(fieldError('fulfilled_on'))} />
          </Field>
          <Field id="in-due" label={t('Payment due')} error={fieldError('due_on')}>
            <Input id="in-due" type="date" min={today} value={form.due_on} onChange={(e) => set({ due_on: e.target.value })} invalid={Boolean(fieldError('due_on'))} />
          </Field>
          <Field id="in-method" label={t('Payment method')} error={fieldError('payment_method')}>
            <Select id="in-method" className="w-full py-2.5 text-sm" value={form.payment_method} onChange={(e) => set({ payment_method: e.target.value })}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
          <Field id="in-currency" label={t('Currency')} error={fieldError('currency')}>
            <Select id="in-currency" className="w-full py-2.5 text-sm" value={form.currency} onChange={(e) => set({ currency: e.target.value })}>
              {ISSUE_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <Field id="in-language" label={t('Language of the document')} error={fieldError('language')}>
            <Select id="in-language" className="w-full py-2.5 text-sm" value={form.language} onChange={(e) => set({ language: e.target.value })}>
              {ISSUE_LANGUAGES.map((l) => <option key={l} value={l}>{t(LANGUAGE[l])}</option>)}
            </Select>
          </Field>
          <Field id="in-prefix" label={t('Number prefix')} error={fieldError('prefix')}>
            <Input id="in-prefix" value={form.prefix} onChange={(e) => set({ prefix: e.target.value })} invalid={Boolean(fieldError('prefix'))} autoComplete="off" />
          </Field>
          <div className="grid gap-1.5">
            <span className="label" aria-hidden="true">&nbsp;</span>
            <label className="flex items-center gap-2 py-2.5 text-sm text-paper">
              <input type="checkbox" className="h-3.5 w-3.5 accent-signal" checked={form.e_invoice} onChange={(e) => set({ e_invoice: e.target.checked })} />
              {t('Electronic invoice')}
            </label>
          </div>
        </div>
        <p className="t-note border-t border-hairline px-4 py-2">
          {t('Dated the day it is issued: today ({date}).', { date: shortDate(today) })}{' '}
          {t('The prefix is the one set in Számlázz.hu, without the E- of e-invoices.')}
          {form.currency !== 'HUF' ? ` ${t('The exchange rate is the Hungarian National Bank\'s on that day.')}` : ''}
        </p>
      </Panel>

      <Panel aria-label={t('Buyer')}>
        <SectionHeader title={t('Buyer')}
          action={cx.buyers.length > 0 && (
            <Select aria-label={t('Fill in from an earlier invoice')} value="" className="max-w-[16rem]"
              onChange={(e) => { const b = cx.buyers.find((x) => x.key === e.target.value); if (b) { clear('buyer'); setForm((f) => ({ ...f, buyer: buyerOf(f, b) })); } }}>
              <option value="">{t('Fill in from an earlier invoice…')}</option>
              {cx.buyers.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
            </Select>
          )} />
        <div className="grid items-start gap-3 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <Field id="in-name" label={t('Name')} error={fieldError('buyer.name')}>
              <Input id="in-name" value={form.buyer.name} onChange={(e) => setBuyer({ name: e.target.value })} invalid={Boolean(fieldError('buyer.name'))} autoComplete="off" />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field id="in-subject" label={t('Kind of buyer')} error={fieldError('buyer.tax_subject')}>
              <Select id="in-subject" className="w-full py-2.5 text-sm" value={form.buyer.tax_subject} onChange={(e) => setBuyer({ tax_subject: e.target.value as TaxSubject })}>
                {SUBJECT.map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
              </Select>
            </Field>
          </div>
          {(form.buyer.tax_subject === 'company' || form.buyer.tax_subject === 'foreign') && (
            <Field id="in-tax" label={t('Tax number')} error={fieldError('buyer.tax_number')}>
              <Input id="in-tax" value={form.buyer.tax_number} onChange={(e) => setBuyer({ tax_number: e.target.value })} invalid={Boolean(fieldError('buyer.tax_number'))}
                placeholder={form.buyer.tax_subject === 'company' ? '12345678-1-42' : undefined} autoComplete="off" />
            </Field>
          )}
          {form.buyer.tax_subject === 'eu' && (
            <Field id="in-eutax" label={t('EU VAT number')} error={fieldError('buyer.eu_tax_number')}>
              <Input id="in-eutax" value={form.buyer.eu_tax_number} onChange={(e) => setBuyer({ eu_tax_number: e.target.value })} invalid={Boolean(fieldError('buyer.eu_tax_number'))} placeholder="DE123456789" autoComplete="off" />
            </Field>
          )}
          <Field id="in-zip" label={t('Postcode')} error={fieldError('buyer.zip')}>
            <Input id="in-zip" value={form.buyer.zip} onChange={(e) => setBuyer({ zip: e.target.value })} invalid={Boolean(fieldError('buyer.zip'))} autoComplete="off" />
          </Field>
          <Field id="in-city" label={t('Town')} error={fieldError('buyer.city')}>
            <Input id="in-city" value={form.buyer.city} onChange={(e) => setBuyer({ city: e.target.value })} invalid={Boolean(fieldError('buyer.city'))} autoComplete="off" />
          </Field>
          <div className="sm:col-span-2">
            <Field id="in-address" label={t('Street and number')} error={fieldError('buyer.address')}>
              <Input id="in-address" value={form.buyer.address} onChange={(e) => setBuyer({ address: e.target.value })} invalid={Boolean(fieldError('buyer.address'))} autoComplete="off" />
            </Field>
          </div>
          {form.buyer.tax_subject !== 'company' && form.buyer.tax_subject !== 'person' && (
            <Field id="in-country" label={t('Country')} error={fieldError('buyer.country')}>
              <Input id="in-country" value={form.buyer.country} onChange={(e) => setBuyer({ country: e.target.value })} autoComplete="off" />
            </Field>
          )}
          <div className="sm:col-span-2">
            <Field id="in-email" label={t('E-mail')} error={fieldError('buyer.email')} hint={t('Printed on the document. Nothing is sent unless the box below is ticked.')}>
              <Input id="in-email" type="email" value={form.buyer.email} onChange={(e) => setBuyer({ email: e.target.value })} invalid={Boolean(fieldError('buyer.email'))} autoComplete="off" />
            </Field>
          </div>
        </div>
        <div className="grid gap-3 border-t border-hairline px-4 py-3">
          <label className="flex items-center gap-2 text-[13px] text-paper">
            <input type="checkbox" className="h-3.5 w-3.5 accent-signal" checked={form.buyer.send_email} onChange={(e) => setBuyer({ send_email: e.target.checked })} data-send-email />
            {t('Számlázz.hu e-mails the document to the buyer when it is issued')}
          </label>
          {form.buyer.send_email && (
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <Field id="in-subjectline" label={t('E-mail subject')} error={fieldError('email.subject')} hint={t('Optional: left empty, Számlázz.hu uses its own text.')}>
                <Input id="in-subjectline" value={form.email.subject} onChange={(e) => set({ email: { ...form.email, subject: e.target.value } })} />
              </Field>
              <Field id="in-replyto" label={t('Replies go to')} error={fieldError('email.reply_to')} hint={t('Optional.')}>
                <Input id="in-replyto" type="email" value={form.email.reply_to} onChange={(e) => set({ email: { ...form.email, reply_to: e.target.value } })} invalid={Boolean(fieldError('email.reply_to'))} />
              </Field>
              <div className="sm:col-span-2">
                <Field id="in-body" label={t('E-mail text')} error={fieldError('email.body')} hint={t('Optional.')}>
                  <Textarea id="in-body" value={form.email.body} onChange={(e) => set({ email: { ...form.email, body: e.target.value } })} />
                </Field>
              </div>
            </div>
          )}
        </div>
      </Panel>

      <Panel aria-label={t('Items')}>
        <SectionHeader title={t('Items')} note={issuer.vat_status === 'aam' ? t('outside VAT: no VAT is charged') : t('unit prices are net')} />
        <ol className="divide-y divide-hairline">
          {form.items.map((it, i) => (
            <li key={i} className="grid items-start gap-3 px-4 py-4 sm:grid-cols-6" data-item-row={i}>
              <div className="sm:col-span-6">
                <Field id={`it-name-${i}`} label={t('Item {n}', { n: i + 1 })} error={fieldError(`items.${i}.name`)}>
                  <Input id={`it-name-${i}`} value={it.name} onChange={(e) => setItem(i, { name: e.target.value })} invalid={Boolean(fieldError(`items.${i}.name`))} />
                </Field>
              </div>
              <Field id={`it-qty-${i}`} label={t('Quantity')} error={fieldError(`items.${i}.qty`)}>
                <Input id={`it-qty-${i}`} inputMode="decimal" className="num" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} invalid={Boolean(fieldError(`items.${i}.qty`))} />
              </Field>
              <Field id={`it-unit-${i}`} label={t('Unit')} error={fieldError(`items.${i}.unit`)}>
                <Input id={`it-unit-${i}`} value={it.unit} onChange={(e) => setItem(i, { unit: e.target.value })} />
              </Field>
              <div className="sm:col-span-2">
                <Field id={`it-price-${i}`} label={issuer.vat_status === 'aam' ? t('Unit price ({currency})', { currency: form.currency }) : t('Net unit price ({currency})', { currency: form.currency })} error={fieldError(`items.${i}.unit_price`)}>
                  <Input id={`it-price-${i}`} inputMode="decimal" className="num" value={it.unit_price} onChange={(e) => setItem(i, { unit_price: e.target.value })} invalid={Boolean(fieldError(`items.${i}.unit_price`))} />
                </Field>
              </div>
              <div className="sm:col-span-2">
                <Field id={`it-vat-${i}`} label={t('VAT')} error={fieldError(`items.${i}.vat`)}>
                  <Select id={`it-vat-${i}`} className="w-full py-2.5 text-sm" value={it.vat} onChange={(e) => setItem(i, { vat: e.target.value })}>
                    {codes.map((c) => <option key={c} value={c}>{vatName(c)}</option>)}
                  </Select>
                </Field>
              </div>
              <div className="flex items-center justify-between gap-3 sm:col-span-6">
                <span className="t-note">{t('Line total')} <span className="num ml-1 text-paper" data-line-total={i}>{exact(lines[i].gross, form.currency)}</span></span>
                {form.items.length > 1 && (
                  <Button type="button" size="sm" variant="quiet" aria-label={t('Remove item {n}', { n: i + 1 })} onClick={() => set({ items: form.items.filter((_, n) => n !== i) })}>
                    <Trash2 size={12} aria-hidden="true" /> {t('Remove')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-4 py-3">
          <Button type="button" size="sm" onClick={() => set({ items: [...form.items, item(codes[0])] })}><Plus size={12} aria-hidden="true" /> {t('Add an item')}</Button>
          <p className="text-[13.5px] text-haze">
            {sum.vat !== 0 && <>{t('Net')} <span className="num mr-3 text-paper">{exact(sum.net, form.currency)}</span>{t('VAT')} <span className="num mr-3 text-paper">{exact(sum.vat, form.currency)}</span></>}
            {t('Total')} <span className="num ml-1 text-[15px] font-[520] text-paper" data-form-total>{exact(sum.gross, form.currency)}</span>
          </p>
        </div>
      </Panel>

      <Panel aria-label={t('Note and order number')}>
        <SectionHeader title={t('Note and order number')} />
        <div className="grid items-start gap-3 px-4 py-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field id="in-note" label={t('Note on the document')} error={fieldError('note')} hint={t('Optional. Printed on the invoice.')}>
              <Textarea id="in-note" value={form.note} onChange={(e) => set({ note: e.target.value })} />
            </Field>
          </div>
          <Field id="in-order" label={t('Order number')} error={fieldError('order_number')} hint={t('Optional.')}>
            <Input id="in-order" value={form.order_number} onChange={(e) => set({ order_number: e.target.value })} autoComplete="off" />
          </Field>
        </div>
        {target && form.link && (
          <p className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-3 text-[13px] text-paper" data-issue-link>
            <span>{t('Once issued it is linked to {project}{instalment}: the client sees it, and its payments appear in the schedule.', {
              project: target.project_name, instalment: target.instalment_label ? ` — ${target.instalment_label}` : '' })}</span>
            <Button type="button" size="sm" variant="quiet" onClick={() => set({ link: null })}>{t('Do not link')}</Button>
          </p>
        )}
      </Panel>

      {errors.length > 0 && (
        <ul role="alert" className="grid gap-1 rounded-sm border border-danger/40 px-3 py-2 text-xs text-danger" data-issue-errors>
          <li>{t('Some fields need correcting.')}</li>
          {general.map((e) => <li key={`${e.field}${e.code}`}>{errorText(e)}</li>)}
        </ul>
      )}
      {alerts}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void discard()} disabled={busy !== null}>{draftId ? t('Discard the draft') : t('Cancel')}</Button>
        <Button type="submit" variant="primary" className="ml-auto" disabled={busy !== null} data-issue-preview>{busy === 'prepare' ? t('Checking…') : t('Preview')}</Button>
      </div>
      <p className="t-note">{t('Nothing is issued here: the next step shows the document exactly as it will be, and asks again.')}</p>
    </form>
  );
}

const WARNING: Record<string, (w: Warning) => string> = {
  possible_duplicate: (w) => t('An identical amount was already issued to this buyer on {date}: {number}. Make sure this is not the same invoice twice.', { date: shortDate(w.issued_on ?? null), number: w.number ?? '' }),
  fulfilment_far: () => t('The date of fulfilment is more than a month from today.'),
};

function Line({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex justify-between gap-4 py-0.5"><dt className="text-haze">{label}</dt><dd className="text-right text-paper">{children}</dd></div>;
}

/** The document as the server will issue it — its own figures, not the form's. */
function Sheet({ issuer, prepared, target }: { issuer: IssueIssuer; prepared: Prepared; target: LinkTarget | null }) {
  const { doc, warnings, today } = prepared;
  const b = doc.buyer;
  const taxed = doc.totals.vat !== 0;
  return (
    <Panel aria-label={t('Preview')} className="shadow-lift" data-issue-sheet>
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-hairline px-5 py-4">
        <h1 className="t-page">{doc.kind === 'proforma' ? t('Pro forma — preview') : t('Invoice — preview')}</h1>
        <span className="t-note">{t('not issued yet')}</span>
      </header>
      {warnings.length > 0 && (
        <ul role="status" className="grid gap-1 border-b border-hairline bg-flare px-5 py-3 text-[13px] text-paper" data-issue-warnings>
          {warnings.map((w) => <li key={w.code}>{WARNING[w.code]?.(w) ?? w.code}</li>)}
        </ul>
      )}
      <div className="grid gap-6 px-5 py-5 text-[13.5px] sm:grid-cols-2">
        <dl>
          <dt className="t-section mb-1">{t('Issuer')}</dt>
          <dd className="text-paper">{issuer.name}</dd>
          <dd className="t-note">{t('prefix {prefix} · {kind}', { prefix: doc.prefix, kind: doc.e_invoice ? t('electronic invoice') : t('paper invoice') })}</dd>
        </dl>
        <dl data-sheet-buyer>
          <dt className="t-section mb-1">{t('Buyer')}</dt>
          <dd className="text-paper">{b.name}</dd>
          <dd className="text-haze">{b.zip} {b.city}, {b.address}{b.country ? `, ${b.country}` : ''}</dd>
          {(b.tax_number || b.eu_tax_number) && <dd className="text-haze">{t('Tax number')}: {b.tax_number ?? b.eu_tax_number}</dd>}
          {b.tax_subject === 'person' && <dd className="text-haze">{t('private person')}</dd>}
          {b.email && <dd className="text-haze">{b.email}</dd>}
        </dl>
        <dl className="sm:col-span-2 sm:grid sm:grid-cols-2 sm:gap-x-10">
          <Line label={t('Issued')}>{t('{date} (the day it is issued)', { date: shortDate(today) })}</Line>
          <Line label={t('Date of fulfilment')}>{shortDate(doc.fulfilled_on)}</Line>
          <Line label={t('Payment due')}>{shortDate(doc.due_on)}</Line>
          <Line label={t('Payment method')}>{doc.payment_method}</Line>
          <Line label={t('Currency')}>{doc.currency}</Line>
          {doc.order_number && <Line label={t('Order number')}>{doc.order_number}</Line>}
          {doc.from_proforma && <Line label={t('From pro forma')}>{doc.from_proforma}</Line>}
        </dl>
      </div>
      <div className="overflow-x-auto border-t border-hairline">
        <table className="w-full text-[13.5px]" data-sheet-items>
          <thead>
            <tr className="border-b border-hairline text-left">
              <th className="label px-5 py-2 font-normal">{t('Item')}</th>
              <th className="label px-3 py-2 text-right font-normal">{t('Quantity')}</th>
              <th className="label hidden px-3 py-2 text-right font-normal sm:table-cell">{t('Unit price')}</th>
              <th className="label hidden px-3 py-2 font-normal sm:table-cell">{t('VAT')}</th>
              {taxed && <th className="label px-3 py-2 text-right font-normal">{t('Net')}</th>}
              <th className="label px-5 py-2 text-right font-normal">{t('Amount')}</th>
            </tr>
          </thead>
          <tbody>
            {doc.items.map((i, n) => (
              <tr key={n} className="border-b border-hairline">
                <td className="px-5 py-2 text-paper">
                  {i.name}{i.note && <span className="t-note block whitespace-pre-line">{i.note}</span>}
                  <span className="t-note block sm:hidden">{exact(i.unit_price, doc.currency)} · {/^\d/.test(i.vat) ? `${i.vat}%` : i.vat}</span>
                </td>
                <td className="num whitespace-nowrap px-3 py-2 text-right text-haze">{shown(i.qty)} {i.unit}</td>
                <td className="num hidden whitespace-nowrap px-3 py-2 text-right text-haze sm:table-cell">{exact(i.unit_price, doc.currency)}</td>
                <td className="hidden whitespace-nowrap px-3 py-2 text-haze sm:table-cell">{/^\d/.test(i.vat) ? `${i.vat}%` : i.vat}</td>
                {taxed && <td className="num whitespace-nowrap px-3 py-2 text-right text-haze">{exact(i.net, doc.currency)}</td>}
                <td className="num whitespace-nowrap px-5 py-2 text-right text-paper">{exact(i.gross, doc.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto grid w-full max-w-xs gap-0.5 px-5 py-4 text-[13.5px]">
        {taxed && <Line label={t('Net')}><span className="num">{exact(doc.totals.net, doc.currency)}</span></Line>}
        {taxed && <Line label={t('VAT')}><span className="num">{exact(doc.totals.vat, doc.currency)}</span></Line>}
        <div className="flex items-baseline justify-between gap-4 border-t border-hair pt-2">
          <dt className="t-section">{t('Total to pay')}</dt>
          <dd className={cn('t-metric text-paper')} data-sheet-total>{exact(doc.totals.gross, doc.currency)}</dd>
        </div>
      </dl>
      {doc.note && <p className="whitespace-pre-line border-t border-hairline px-5 py-3 text-[13px] text-haze">{doc.note}</p>}
      <ul className="grid gap-1 border-t border-hairline px-5 py-3 text-[13px] text-paper" data-sheet-effects>
        <li>{b.send_email
          ? t('When issued, Számlázz.hu e-mails it to {email}.', { email: b.email ?? '' })
          : t('No e-mail is sent to the buyer.')}</li>
        {doc.link && <li>{t('It is linked to {project}{instalment}: the client sees it in their portal, and its payments appear in the payment schedule.', {
          project: target?.project_name ?? t('the project'), instalment: target?.instalment_label ? ` — ${target.instalment_label}` : '' })}</li>}
        {doc.kind === 'proforma' && <li>{t('A pro forma is a request for payment, not an invoice. When its payment is recorded, Számlázz.hu issues the invoice from it (its default setting).')}</li>}
      </ul>
    </Panel>
  );
}

function Done({ issued, target, back }: { issued: Issued; target: LinkTarget | null; back: ReactNode }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid max-w-3xl gap-4" data-issue-step="done">
      {back}
      <Panel>
        <SectionHeader title={issued.kind === 'proforma' ? t('Pro forma issued') : t('Invoice issued')} />
        <div className="grid gap-3 px-4 py-5">
          <p className="t-metric text-paper" data-issued-number>{issued.number}</p>
          <ul className="grid gap-1 text-[13.5px] text-paper">
            {issued.emailed && <li>{t('Számlázz.hu e-mailed it to {email}.', { email: issued.emailed })}</li>}
            {issued.link === 'linked' && <li>{t('Linked to {project}.', { project: target?.project_name ?? t('the project') })}</li>}
            {issued.link === 'refused' && <li className="text-danger">{t('It could not be linked to the project. Link it from the project\'s payment schedule.')}</li>}
            {(issued.link === 'pending' || !issued.invoice_id) && <li className="text-haze">{t('It appears in the list within a few minutes, when the next read from Számlázz.hu finishes.')}</li>}
          </ul>
          <div className="flex flex-wrap gap-2">
            {issued.invoice_id && (
              <Button disabled={busy} onClick={async () => { setBusy(true); setProblem(await downloadInvoicePdf(issued.invoice_id!, issued.number)); setBusy(false); }}>
                <Download size={13} aria-hidden="true" /> PDF
              </Button>
            )}
            <Link to="/billing" className="inline-flex items-center rounded-sm border border-hair px-4 py-2.5 text-[13.5px] font-[520] text-paper hover:bg-flare">{t('Back to Invoicing')}</Link>
            {target && <Link to={`/projects/${target.project_id}`} className="inline-flex items-center rounded-sm border border-hair px-4 py-2.5 text-[13.5px] font-[520] text-paper hover:bg-flare">{t('Open the project')}</Link>}
          </div>
          {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
        </div>
      </Panel>
    </div>
  );
}
