import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Badge, Button, Field, Input, Panel, SectionHeader, Select, Skeleton } from '@/components/ui';
import { intlLocale, t } from '@/lib/i18n';
import {
  billingStatus, connectBilling, createIssuer, disconnectBilling, prefixOf, syncBilling, updateIssuer, useBillingIssuers,
  type BillingIssuer, type BillingSeries,
} from '@/lib/billing';

/**
 * Settings → Számlázz.hu (20261211000100_billing.sql, supabase/BILLING.md).
 * The issuer this account invoices as, its Számla Agent key, and how far the
 * import has read. Everything here is this account's alone: row security shows
 * an issuer to its own account only — the owner's delegates see nothing.
 */
export function BillingSettings() {
  const billing = useBillingIssuers();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <Panel aria-label={t('Számlázz.hu')}>
      <SectionHeader title={t('Számlázz.hu')} note={t('Only you see this')} />
      <div className="grid gap-3 px-4 py-3 text-[13px]" data-billing={billing.state === 'ready' ? (billing.issuers.length ? 'issuer' : 'none') : billing.state}>
        <p className="t-note">
          {t('Your invoices and payments from Számlázz.hu, read into the Portal for you alone. Nobody else sees them — not the other admins, not the clients. Only the fact that a project\'s instalment is paid is shared, as it is today.')}
        </p>
        {billing.state === 'loading' && <Skeleton className="h-8 w-48" />}
        {billing.state === 'missing' && <p className="text-haze">{t('This feature is not installed on the database yet (20261211000100).')}</p>}
        {billing.state === 'error' && <p className="text-haze">{t('The invoicing connection could not be read.')}</p>}
        {billing.state === 'ready' && billing.issuers.length === 0 && (
          <NewIssuer onDone={(text) => { setMessage({ ok: true, text }); void billing.reload(); }} onError={(text) => setMessage({ ok: false, text })} />
        )}
        {billing.state === 'ready' && billing.issuers.map((i) => (
          <Issuer key={i.id} issuer={i} series={billing.series.filter((s) => s.issuer_id === i.id)} count={billing.count[i.id] ?? 0}
                  onChange={(m) => { setMessage(m); void billing.reload(); }} />
        ))}
        {message && <p role="status" className={message.ok ? 'text-xs text-good' : 'text-xs text-danger'}>{message.text}</p>}
      </div>
    </Panel>
  );
}

function NewIssuer({ onDone, onError }: { onDone: (text: string) => void; onError: (text: string) => void }) {
  const year = new Date().getFullYear();
  const [name, setName] = useState('');
  const [vat, setVat] = useState<'aam' | 'vat'>('aam');
  const [sample, setSample] = useState('');
  const [first, setFirst] = useState(String(year));
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = prefixOf(sample);
  const firstYear = Number(first);
  const valid = name.trim().length > 0 && prefix !== null && firstYear >= 2000 && firstYear <= year && key.trim().length > 0;

  const save = async () => {
    setBusy(true);
    const made = await createIssuer({ name: name.trim(), vat_status: vat, prefixes: [prefix!], first_year: firstYear });
    if (made.error || !made.id) { setBusy(false); onError(made.error ?? t('The issuer could not be saved.')); return; }
    const r = await connectBilling(made.id, key.trim());
    setBusy(false);
    setKey('');
    if (r.error) { onError(r.error); onDone(t('The issuer is saved; connect the key again below.')); return; }
    onDone(r.first ? t('Connected. The first invoice ({number}) is read; the rest follows in the background, every five minutes.', { number: r.first })
                   : t('Connected. The import runs in the background, every five minutes.'));
  };

  return (
    <form className="grid max-w-xl gap-3" onSubmit={(e) => { e.preventDefault(); if (valid && !busy) void save(); }} data-billing-new>
      <Field id="billing-name" label={t('Issuer name')} hint={t('As on your invoices, e.g. your sole proprietorship.')}>
        <Input id="billing-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="organization" />
      </Field>
      <Field id="billing-vat" label={t('VAT status')}>
        <Select id="billing-vat" value={vat} onChange={(e) => setVat(e.target.value as 'aam' | 'vat')}>
          <option value="aam">{t('Exempt (alanyi adómentes)')}</option>
          <option value="vat">{t('VAT registered')}</option>
        </Select>
      </Field>
      <Field id="billing-sample" label={t('One of your invoice numbers')} error={sample && !prefix ? t('Type an invoice number like E-ABC-2026-12, or just its prefix (E-ABC).') : undefined}
             hint={prefix ? t('The import reads {prefix}-YEAR-1, -2, … in order.', { prefix }) : t('The import reads your invoices by number, in order, because Számlázz.hu cannot list them.')}>
        <Input id="billing-sample" value={sample} onChange={(e) => setSample(e.target.value)} placeholder="E-ABC-2026-12" autoComplete="off" spellCheck={false} />
      </Field>
      <Field id="billing-first" label={t('Read invoices from the year')}>
        <Input id="billing-first" type="number" min={2000} max={year} value={first} onChange={(e) => setFirst(e.target.value)} className="w-28" />
      </Field>
      <Field id="billing-key" label={t('Számla Agent key')} hint={t('Számlázz.hu → Beállítások → Számla Agent kulcsok → new key. It is stored encrypted and never shown again.')}>
        <Input id="billing-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
      </Field>
      <Button type="submit" size="sm" variant="primary" className="justify-self-start" disabled={!valid || busy}>{t('Connect Számlázz.hu')}</Button>
    </form>
  );
}

function Issuer({ issuer, series, count, onChange }: {
  issuer: BillingIssuer; series: BillingSeries[]; count: number; onChange: (m: { ok: boolean; text: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [ipn, setIpn] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [copied, setCopied] = useState(false);
  const connected = Boolean(issuer.connected_at);
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(intlLocale('en-GB'), { dateStyle: 'medium', timeStyle: 'short' }) : t('not yet'));

  useEffect(() => {
    if (!connected) return;
    let live = true;
    void billingStatus(issuer.id).then((r) => { if (live && r.ipn_url) setIpn(r.ipn_url); });
    return () => { live = false; };
  }, [issuer.id, connected]);

  const act = async (fn: () => Promise<{ error?: string } & Record<string, unknown>>, ok: (r: Record<string, unknown>) => string) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    onChange(r.error ? { ok: false, text: r.error } : { ok: true, text: ok(r) });
  };
  const reading = series.some((s) => !s.complete && s.last_n === 0 && !s.probed_at);
  // More series: a pro forma (díjbekérő) or a second invoice book has its own prefix.
  const [sample, setSample] = useState('');
  const addSeries = async () => {
    const p = prefixOf(sample);
    if (!p) return onChange({ ok: false, text: t('That does not look like an invoice number. Paste one from the series, like D-ABC-2026-3.') });
    if (issuer.prefixes.some((x) => x.toLowerCase() === p.toLowerCase())) return onChange({ ok: false, text: t('The series {prefix} is already read.', { prefix: p }) });
    setBusy(true);
    const problem = await updateIssuer(issuer.id, { prefixes: [...issuer.prefixes, p] });
    setBusy(false);
    if (!problem) setSample('');
    onChange(problem ? { ok: false, text: problem } : { ok: true, text: t('Series {prefix} added. It is read from {year} on, in the background.', { prefix: p, year: issuer.first_year }) });
  };
  const removeSeries = async (p: string) => {
    if (!window.confirm(t('Stop reading the series {prefix}? The invoices read so far stay.', { prefix: p }))) return;
    setBusy(true);
    const problem = await updateIssuer(issuer.id, { prefixes: issuer.prefixes.filter((x) => x !== p) });
    setBusy(false);
    onChange(problem ? { ok: false, text: problem } : { ok: true, text: t('The series {prefix} is no longer read.', { prefix: p }) });
  };

  return (
    <div className="grid gap-2" data-billing-issuer={connected ? 'connected' : 'off'}>
      <p className="text-paper">
        <Badge tone={!connected ? 'neutral' : issuer.last_error ? 'bad' : 'good'}>
          {!connected ? t('Not connected') : issuer.last_error ? t('Error') : t('Connected')}
        </Badge>{' '}
        {issuer.name}{issuer.tax_number ? ` · ${issuer.tax_number}` : ''} · {issuer.vat_status === 'aam' ? t('Exempt (alanyi adómentes)') : t('VAT registered')}
      </p>
      {connected && (
        <>
          <p className="t-note">{t('Key …{hint} · {n} invoices read · last read: {when}', { hint: issuer.key_hint ?? '', n: count, when: when(issuer.synced_at) })}</p>
          {series.length > 0 && (
            <p className="t-note">{series.map((s) => `${s.prefix}-${s.year}: ${s.last_n}${s.complete ? ' ✓' : ''}`).join(' · ')}</p>
          )}
          {reading && <p className="t-note">{t('The first import is running: a few dozen invoices every five minutes.')}</p>}
          <div className="grid gap-1" data-billing-series>
            <p className="label">{t('Number series read')}</p>
            <ul className="flex flex-wrap gap-1.5">
              {issuer.prefixes.map((p) => (
                <li key={p} className="inline-flex items-center gap-1 rounded-sm border border-hair px-2 py-0.5 font-data text-[12px] text-paper">
                  {p}
                  {issuer.prefixes.length > 1 && (
                    <button type="button" disabled={busy} aria-label={t('Stop reading the series {prefix}', { prefix: p })} onClick={() => void removeSeries(p)}
                            className="text-haze hover:text-paper focus-visible:outline-2 focus-visible:outline-signal">
                      <X size={11} aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {issuer.prefixes.length < 10 && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (sample.trim() && !busy) void addSeries(); }}>
                <Field id={`billing-series-${issuer.id}`} label={t('Another series')} hint={t('For pro formas (díjbekérő) or a second invoice book: paste any number from it.')}>
                  <Input id={`billing-series-${issuer.id}`} value={sample} onChange={(e) => setSample(e.target.value)} placeholder="D-ABC-2026-3" spellCheck={false} className="w-56" />
                </Field>
                <Button type="submit" size="sm" disabled={!sample.trim() || busy}>{t('Add series')}</Button>
              </form>
            )}
          </div>
          {issuer.last_error && <p className="text-danger">{t('Számlázz.hu answered with an error: {why}', { why: issuer.last_error })}</p>}
          <div className="grid gap-1">
            <p className="label">{t('Payment notice URL (IPN)')}</p>
            <p className="t-note">{t('Paste it in Számlázz.hu → Fiók beállítások → Számlázás alapadatok → IPN URL, so a payment shows up here within minutes.')}</p>
            {ipn ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="break-all rounded-sm bg-flare px-2 py-1 font-data text-[12px]" data-billing-ipn>{ipn}</code>
                <Button size="sm" variant="quiet" onClick={() => { void navigator.clipboard?.writeText(ipn).then(() => setCopied(true)); }}>{copied ? t('Copied') : t('Copy')}</Button>
              </div>
            ) : <Skeleton className="h-6 w-72" />}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => syncBilling(issuer.id),
              (r) => (r.done ? t('Up to date: {n} new, {m} read again.', { n: Number(r.read ?? 0), m: Number(r.refreshed ?? 0) })
                             : t('{n} invoices read; the rest follows in the background.', { n: Number(r.read ?? 0) })))}>{t('Sync now')}</Button>
            <Button size="sm" variant="quiet" disabled={busy} onClick={() => void act(() => disconnectBilling(issuer.id),
              () => t('Disconnected. The invoices read so far stay; nothing new is read.'))}>{t('Disconnect')}</Button>
          </div>
        </>
      )}
      {!connected && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim() && !busy) void act(() => connectBilling(issuer.id, key.trim()).finally(() => setKey('')), () => t('Connected. The import runs in the background, every five minutes.')); }}>
          <Field id={`billing-key-${issuer.id}`} label={t('Számla Agent key')}>
            <Input id={`billing-key-${issuer.id}`} type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} className="w-80" />
          </Field>
          <Button type="submit" size="sm" variant="primary" disabled={!key.trim() || busy}>{t('Connect Számlázz.hu')}</Button>
        </form>
      )}
    </div>
  );
}
