import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, MoreHorizontal, Plus, X } from 'lucide-react';
import { Columns, Delta, Meter, Segmented } from '@/components/charts';
import { Button, DataState, ErrorState, Input, MetricCell, MetricStrip, Panel, SectionHeader, Skeleton, cn } from '@/components/ui';
import { InvoiceBadge } from '@/features/billing/ProjectInvoices';
import { InvoiceActionsDialog } from '@/features/billing/InvoiceActions';
import { LinkSuggestions } from '@/features/billing/LinkSuggestions';
import { useScope } from '@/lib/scope';
import { money, moneyCompact } from '@/lib/money';
import { shortDate } from '@/lib/pipeline';
import { budapestToday } from '@/lib/paymentRules';
import { intlLocale, t } from '@/lib/i18n';
import { downloadInvoicePdf, useBillingLedger, type LedgerIssuer } from '@/lib/billing';
import { discardDraft, exact, settleDraft, useOpenDrafts, type DraftRow } from '@/lib/billingIssue';
import {
  buyerKey, buyers, counts, currenciesOf, habits, headline, isUnpaid, monthly, payTiming, unpaid, yearsOf,
  type Basis, type LedgerInvoice,
} from '@/lib/billingStats';

/**
 * INVOICING — what was invoiced and what arrived, month by month; to whom;
 * how fast and on which day they pay; what is still owed. Computed from the
 * invoices as Számlázz.hu holds them (supabase/BILLING.md, phase 3).
 *
 * Only an issuer's own account reaches this data — row security, not this
 * screen — so the owner's delegates and every other admin see an empty state.
 * One issuer and one currency at a time: amounts are never converted or added
 * across either. Revenue (the neighbouring screen) is the money recorded in
 * the projects' payment schedules; this is the invoices themselves.
 *
 * Phase 4: a new invoice or pro forma starts here (pages/billing-new.tsx),
 * unfinished drafts wait here, and each document's row opens what can be done
 * with it — a payment, a reversal (features/billing/InvoiceActions.tsx).
 */

const monthName = (m: string, form: 'short' | 'long') =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString(intlLocale('en-GB'), form === 'short' ? { month: 'short', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' });
const days = (n: number | null) => (n === null ? '—' : t('{n} days', { n: Math.round(n) }));
const KIND: Record<string, string> = { advance: 'Advance invoice', final: 'Final invoice', corrective: 'Corrective invoice', storno: 'Storno', proforma: 'Pro forma', delivery_note: 'Delivery note', other: 'Other document' };

export function BillingScreen() {
  const { reloadToken } = useScope();
  const ledger = useBillingLedger(reloadToken);
  const [chosen, setChosen] = useState<string | null>(null);

  if (ledger.state === 'loading') return <Skeleton className="h-64 w-full" />;
  if (ledger.state === 'unconfigured') return <Panel><DataState kind="unconfigured" title={t('Not connected')} /></Panel>;
  if (ledger.state === 'missing') return <Panel><DataState kind="empty" title={t('This feature is not installed on the database yet (20261211000100).')} /></Panel>;
  if (ledger.state === 'error') return <Panel><ErrorState message={t('The invoices could not be read.')} onRetry={ledger.reload} /></Panel>;
  if (ledger.state === 'none') {
    return (
      <Panel>
        <DataState kind="empty" title={t('No invoicing connected to this account')}
          body={t('Invoices are shown only to the account they are issued from. Connect Számlázz.hu in Settings to see yours here.')}
          action={<Link to="/settings" className="text-xs text-signal underline underline-offset-4">{t('Open Settings')}</Link>} />
      </Panel>
    );
  }
  const issuer = ledger.issuers.find((i) => i.id === chosen) ?? ledger.issuers[0];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4" data-billing-dashboard>
      {ledger.issuers.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="t-note">{t('Issuer')}</span>
          <Segmented label={t('Issuer')} value={issuer.id} options={ledger.issuers.map((i) => ({ id: i.id, label: i.name }))} onChange={setChosen} />
        </div>
      )}
      <Report key={issuer.id} issuer={issuer} all={ledger.rows} reload={ledger.reload} />
    </div>
  );
}

function Report({ issuer, all, reload }: { issuer: LedgerIssuer; all: LedgerInvoice[]; reload: () => void }) {
  const rows = useMemo(() => all.filter((r) => r.issuer_id === issuer.id), [all, issuer.id]);
  const today = budapestToday();
  const basis: Basis = issuer.vat_status === 'vat' ? 'net' : 'gross';
  const found = currenciesOf(rows);
  const [pickedCurrency, setCurrency] = useState<string | null>(null);
  const currency = pickedCurrency && found.includes(pickedCurrency) ? pickedCurrency : (found[0] ?? 'HUF');
  const years = yearsOf(rows, currency);
  const [pickedYear, setYear] = useState<number | null>(null);
  const year = pickedYear !== null && years.includes(pickedYear) ? pickedYear : (years[0] ?? Number(today.slice(0, 4)));
  // The list's filters: set by clicking a month or a client, cleared in the list.
  const [month, setMonth] = useState<string | null>(null);
  const [buyer, setBuyer] = useState<{ key: string; name: string } | null>(null);
  const m = (v: number) => money(Math.round(v), currency) ?? '—';
  // The document whose actions are open — looked up again after every reload, so the dialog shows what Számlázz.hu holds now.
  const [acting, setActing] = useState<string | null>(null);
  const actingOn = acting ? rows.find((r) => r.id === acting) ?? null : null;
  const fresh = (
    <Link to={`/billing/new?issuer=${issuer.id}`} data-new-invoice
          className="inline-flex items-center gap-2 rounded-sm bg-paper px-3 py-1.5 text-[12px] font-[520] text-ink hover:bg-paper/85 focus-visible:outline-2 focus-visible:outline-signal">
      <Plus size={12} aria-hidden="true" /> {t('New invoice')}
    </Link>
  );

  if (rows.length === 0) {
    return (
      <>
      {issuer.connected_at && <div className="flex justify-end">{fresh}</div>}
      <Drafts issuerId={issuer.id} />
      <Panel>
        <DataState kind="empty" title={t('No invoice read yet')}
          body={issuer.connected_at
            ? t('The first import is running: invoices arrive in batches every few minutes. Settings shows how far it has got.')
            : t('This issuer is not connected to Számlázz.hu yet. Enter its Agent key in Settings.')}
          action={<Link to="/settings" className="text-xs text-signal underline underline-offset-4">{t('Open Settings')}</Link>} />
      </Panel>
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented label={t('Year')} value={String(year)} options={years.slice(0, 6).map((y) => ({ id: String(y), label: String(y) }))}
                   onChange={(y) => { setYear(Number(y)); setMonth(null); }} />
        {found.length > 1 && (
          <>
            <Segmented label={t('Currency')} value={currency} options={found.map((c) => ({ id: c, label: c }))} onChange={(c) => { setCurrency(c); setMonth(null); setBuyer(null); }} />
            <span className="t-note">{t('Amounts in different currencies are never added together.')}</span>
          </>
        )}
        <span className="t-note ml-auto">
          {issuer.name} · {basis === 'net' ? t('invoiced amounts are net') : t('outside VAT: invoiced amounts are gross')}
          {issuer.synced_at ? ` · ${t('read from Számlázz.hu {when}', { when: new Date(issuer.synced_at).toLocaleString(intlLocale('en-GB'), { dateStyle: 'medium', timeStyle: 'short' }) })}` : ''}
        </span>
        {issuer.connected_at && fresh}
      </div>
      <Drafts issuerId={issuer.id} />
      <LinkSuggestions rows={rows} onLinked={reload} />
      {issuer.last_error && (
        <p role="status" className="rounded-sm border border-danger/40 px-3 py-2 text-xs text-danger">
          {t('The last read from Számlázz.hu failed, so the newest invoices or payments may be missing. Settings shows the error.')}
        </p>
      )}
      <Figures rows={rows} year={year} currency={currency} basis={basis} today={today} />
      <Months rows={rows} year={year} currency={currency} basis={basis} month={month} onMonth={setMonth} m={m} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Clients rows={rows} year={year} currency={currency} basis={basis} picked={buyer?.key ?? null} onPick={setBuyer} m={m} />
        <PayDays rows={rows} year={year} currency={currency} />
      </div>
      <Owed rows={rows} currency={currency} today={today} m={m} onAct={setActing} />
      <Invoices rows={rows} year={year} currency={currency} month={month} buyer={buyer} onClearMonth={() => setMonth(null)} onClearBuyer={() => setBuyer(null)} m={m} onAct={setActing} />
      {actingOn && <InvoiceActionsDialog key={actingOn.id} inv={actingOn} onClose={() => setActing(null)} onChanged={reload} />}
    </>
  );
}

type Common = { rows: LedgerInvoice[]; year: number; currency: string };
type Money = (v: number) => string;

function Figures({ rows, year, currency, basis, today }: Common & { basis: Basis; today: string }) {
  const h = useMemo(() => headline(rows, year, currency, basis, today), [rows, year, currency, basis, today]);
  const running = Number(today.slice(0, 4)) === year;
  const change = h.invoicedBefore > 0 ? (h.invoiced - h.invoicedBefore) / h.invoicedBefore : null;
  return (
    <MetricStrip label={t('Key figures')} className="xl:grid-cols-5">
      <MetricCell label={t('Invoiced in {year}', { year })} value={<span data-figure="invoiced">{moneyCompact(h.invoiced, currency)}</span>} delta={<Delta value={change} />}
                  note={`${t('{n} invoices', { n: h.count })} · ${running ? t('same period last year: {amount}', { amount: moneyCompact(h.invoicedBefore, currency) ?? '—' }) : t('year before: {amount}', { amount: moneyCompact(h.invoicedBefore, currency) ?? '—' })}`} />
      <MetricCell label={t('Arrived in {year}', { year })} value={<span data-figure="collected">{moneyCompact(h.collected, currency)}</span>}
                  note={t('by the day each payment arrived')} />
      <MetricCell label={t('Unpaid now')} value={<span data-figure="outstanding">{moneyCompact(h.outstanding, currency)}</span>} note={t('{n} invoices', { n: h.outstandingCount })} />
      <MetricCell label={t('Overdue now')} value={<span data-figure="overdue" className={cn(h.overdue > 0 && 'text-danger')}>{moneyCompact(h.overdue, currency)}</span>}
                  note={t('{n} invoices', { n: h.overdueCount })} />
      <MetricCell label={t('Paid in, on average')} value={<span data-figure="avg-days">{days(h.avgDays)}</span>} note={t('from issue to full payment, invoices of {year}', { year })} />
    </MetricStrip>
  );
}

function Months({ rows, year, currency, basis, month, onMonth, m }: Common & { basis: Basis; month: string | null; onMonth: (m: string | null) => void; m: Money }) {
  const data = useMemo(() => monthly(rows, year, currency, basis), [rows, year, currency, basis]);
  const total = data.reduce((a, r) => ({ count: a.count + r.count, invoiced: a.invoiced + r.invoiced, collected: a.collected + r.collected }), { count: 0, invoiced: 0, collected: 0 });
  const picked = month ? data.findIndex((r) => r.month === month) : -1;
  const toggle = (i: number) => onMonth(data[i].month === month ? null : data[i].month);
  return (
    <Panel aria-label={t('Per month')}>
      <SectionHeader title={t('Per month')} note={t('{year} · click a month to list its invoices', { year })} />
      <Columns label={t('Invoiced and arrived per month, {year}, {currency}', { year, currency })}
        ticks={data.map((r) => monthName(r.month, 'short'))} titles={data.map((r) => monthName(r.month, 'long'))}
        series={[
          { id: 'invoiced', label: t('Invoiced'), values: data.map((r) => r.invoiced), tone: 'signal' },
          { id: 'collected', label: t('Arrived'), values: data.map((r) => r.collected), tone: 'chrome' },
        ]}
        format={m} compact={(v) => moneyCompact(v, currency) ?? ''} selected={picked >= 0 ? picked : null} onSelect={toggle} />
      <div className="overflow-x-auto border-t border-hairline">
        <table className="w-full min-w-[520px] text-[13px]">
          <thead>
            <tr className="border-b border-hairline text-left">
              <th className="label px-4 py-2 font-normal">{t('Month')}</th>
              <th className="label px-4 py-2 text-right font-normal">{t('Invoices')}</th>
              <th className="label px-4 py-2 text-right font-normal">{t('Invoiced')}</th>
              <th className="label px-4 py-2 text-right font-normal">{t('Arrived')}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((r, i) => (
              <tr key={r.month} data-month={r.month} className={cn('border-b border-hairline', r.month === month && 'bg-flare')}>
                <td className="px-4 py-1.5">
                  <button type="button" className="text-paper underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-signal"
                          aria-pressed={r.month === month} onClick={() => toggle(i)}>{monthName(r.month, 'long')}</button>
                </td>
                <td className="num px-4 py-1.5 text-right text-haze">{r.count || '—'}</td>
                <td className="num px-4 py-1.5 text-right text-paper">{r.invoiced ? m(r.invoiced) : '—'}</td>
                <td className="num px-4 py-1.5 text-right text-haze">{r.collected ? m(r.collected) : '—'}</td>
              </tr>
            ))}
            <tr data-month="total">
              <td className="label px-4 py-2">{t('Total')}</td>
              <td className="num px-4 py-2 text-right text-haze">{total.count}</td>
              <td className="num px-4 py-2 text-right text-paper">{m(total.invoiced)}</td>
              <td className="num px-4 py-2 text-right text-paper">{m(total.collected)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="t-note border-t border-hairline px-4 py-2">
        {t('Invoiced: by the invoice\'s date. Arrived: by the day of each payment, whichever year its invoice is from. Reversed invoices, their stornos and pro formas are left out.')}
      </p>
    </Panel>
  );
}

function Clients({ rows, year, currency, basis, picked, onPick, m }: Common & { basis: Basis; picked: string | null; onPick: (b: { key: string; name: string } | null) => void; m: Money }) {
  const [period, setPeriod] = useState<'year' | 'all'>('year');
  const list = useMemo(() => buyers(rows, period === 'year' ? year : null, currency, basis), [rows, period, year, currency, basis]);
  const [more, setMore] = useState(false);
  const shown = more ? list : list.slice(0, 10);
  const top = list[0]?.invoiced ?? 0;
  return (
    <Panel aria-label={t('Clients')}>
      <SectionHeader title={t('Clients')} note={list.length ? t('{n} invoiced · the largest first', { n: list.length }) : undefined}
        action={<Segmented label={t('Period')} value={period} onChange={setPeriod} options={[{ id: 'year', label: String(year) }, { id: 'all', label: t('Every year') }]} />} />
      {list.length === 0 ? <p className="px-4 py-8 text-center text-xs text-haze">{t('Nothing invoiced in this period.')}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-[13px]">
            <thead>
              <tr className="border-b border-hairline text-left">
                <th className="label px-4 py-2 font-normal">{t('Client')}</th>
                <th className="label whitespace-nowrap px-3 py-2 text-right font-normal">{t('Invoiced')}</th>
                <th className="label whitespace-nowrap px-3 py-2 text-right font-normal">{t('Share of total')}</th>
                <th className="label whitespace-nowrap px-3 py-2 text-right font-normal">{t('Pays in')}</th>
                <th className="label whitespace-nowrap px-4 py-2 text-right font-normal">{t('Owes')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b, i) => (
                <tr key={b.key} data-buyer={b.name} className={cn('border-b border-hairline last:border-0', b.key === picked && 'bg-flare')}>
                  <td className="px-4 py-2">
                    <button type="button" className="text-left text-paper underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-signal"
                            aria-pressed={b.key === picked} onClick={() => onPick(b.key === picked ? null : { key: b.key, name: b.name })}>
                      <span className="num mr-2 text-haze">{i + 1}.</span>{b.name || '—'}
                    </button>
                    <span className="t-note block">{t('{n} invoices', { n: b.count })}{b.lateCount > 0 ? ` · ${t('{n} paid late', { n: b.lateCount })}` : ''}</span>
                    <Meter value={Math.max(0, b.invoiced)} max={top} tone={i === 0 ? 'signal' : 'chrome'} />
                  </td>
                  <td className="num whitespace-nowrap px-3 py-2 text-right text-paper">{m(b.invoiced)}</td>
                  <td className="num px-3 py-2 text-right text-haze">{Math.round(b.share * 100)}%</td>
                  <td className="num whitespace-nowrap px-3 py-2 text-right text-haze">{days(b.avgDays)}</td>
                  <td className={cn('num whitespace-nowrap px-4 py-2 text-right', b.outstanding > 0 ? 'text-paper' : 'text-haze')}>{b.outstanding > 0 ? m(b.outstanding) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.length > 10 && (
        <div className="border-t border-hairline px-4 py-2">
          <Button size="sm" variant="quiet" onClick={() => setMore((v) => !v)}>{more ? t('Show the first ten') : t('Show all {n}', { n: list.length })}</Button>
        </div>
      )}
    </Panel>
  );
}

function PayDays({ rows, year, currency }: Common) {
  const [period, setPeriod] = useState<'year' | 'all'>('year');
  const h = useMemo(() => habits(rows, period === 'year' ? year : null, currency), [rows, period, year, currency]);
  const dated = h.onTime + h.late;
  const peak = Math.max(...h.byDay);
  const busiest = peak > 0 ? h.byDay.indexOf(peak) + 1 : null;
  return (
    <Panel aria-label={t('When they pay')}>
      <SectionHeader title={t('When they pay')} note={t('{n} paid invoices', { n: h.paidCount })}
        action={<Segmented label={t('Period')} value={period} onChange={setPeriod} options={[{ id: 'year', label: String(year) }, { id: 'all', label: t('Every year') }]} />} />
      {h.paidCount === 0 ? <p className="px-4 py-8 text-center text-xs text-haze">{t('No paid invoice in this period.')}</p> : (
        <>
          <dl className="grid grid-cols-3 border-b border-hairline" data-habits>
            {[
              [t('Average'), days(h.avgDays), t('from issue to full payment')],
              [t('Typical (median)'), days(h.medianDays), t('half are paid sooner')],
              [t('On time'), dated ? `${Math.round((h.onTime / dated) * 100)}%` : '—',
                h.late ? t('{n} late, by {days} on average', { n: h.late, days: days(h.avgLateDays) }) : t('none late')],
            ].map(([label, value, note]) => (
              <div key={label} className="border-r border-hairline px-4 py-3 last:border-0">
                <dt className="t-section truncate">{label}</dt>
                <dd className="t-metric mt-1.5 text-paper">{value}</dd>
                <dd className="t-note mt-1">{note}</dd>
              </div>
            ))}
          </dl>
          <Columns label={t('Payments by day of the month')}
            ticks={h.byDay.map((_, i) => ([1, 5, 10, 15, 20, 25, 31].includes(i + 1) ? String(i + 1) : ''))}
            titles={h.byDay.map((_, i) => t('day {n} of the month', { n: i + 1 }))}
            series={[{ id: 'paid', label: t('invoices settled'), values: h.byDay, tone: 'signal' }]}
            format={(v) => String(v)} height={120} whole />
          {busiest !== null && (
            <p className="t-note border-t border-hairline px-4 py-2">
              {t('Most invoices were settled on day {day} of the month ({n}).', { day: busiest, n: peak })}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

function PdfButton({ inv, onProblem }: { inv: LedgerInvoice; onProblem: (text: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button size="sm" variant="quiet" disabled={busy} aria-label={t('PDF of {number}', { number: inv.number })}
            onClick={async () => { setBusy(true); onProblem(await downloadInvoicePdf(inv.id, inv.number)); setBusy(false); }}>
      <Download size={11} aria-hidden="true" /> PDF
    </Button>
  );
}

function Owed({ rows, currency, today, m, onAct }: { rows: LedgerInvoice[]; currency: string; today: string; m: Money; onAct: (id: string) => void }) {
  const list = useMemo(() => unpaid(rows, currency, today), [rows, currency, today]);
  const [problem, setProblem] = useState<string | null>(null);
  if (list.length === 0) return null;
  return (
    <Panel aria-label={t('Unpaid invoices')}>
      <SectionHeader title={t('Unpaid invoices')} note={t('{n} · the longest overdue first', { n: list.length })} />
      <ul className="divide-y divide-hairline">
        {list.map(({ invoice: i, owed, daysOverdue }) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-[13px]" data-owed={i.number}>
            <span className="min-w-0">
              <span className="text-paper">{i.buyer_name}</span> <InvoiceBadge state={i.billing_state} />
              <span className="t-note ml-2">{i.number} · {t('issued {date}', { date: shortDate(i.issued_on) })}{i.due_on ? ` · ${t('due {date}', { date: shortDate(i.due_on) })}` : ''}</span>
            </span>
            <span className="flex items-center gap-3">
              {daysOverdue !== null && (
                <span className={cn('t-note', daysOverdue > 0 && 'text-danger')}>
                  {daysOverdue > 0 ? t('{n} days overdue', { n: daysOverdue }) : daysOverdue === 0 ? t('due today') : t('due in {n} days', { n: -daysOverdue })}
                </span>
              )}
              <span className="num text-paper">{m(owed)}</span>
              <Button size="sm" onClick={() => onAct(i.id)} aria-label={t('Record a payment on {number}', { number: i.number })}>{t('Payment')}</Button>
              <PdfButton inv={i} onProblem={setProblem} />
            </span>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="border-t border-hairline px-4 py-2 text-xs text-danger">{problem}</p>}
    </Panel>
  );
}

const LIST_STEP = 100;

function Invoices({ rows, year, currency, month, buyer, onClearMonth, onClearBuyer, m, onAct }: Common & {
  month: string | null; buyer: { key: string; name: string } | null; onClearMonth: () => void; onClearBuyer: () => void; m: Money; onAct: (id: string) => void;
}) {
  const [status, setStatus] = useState<'all' | 'unpaid' | 'paid'>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(LIST_STEP);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((i) =>
      i.currency === currency && !i.test
      // A client's invoices are listed across the years; everything else within the chosen one.
      && (buyer ? buyerKey(i) === buyer.key : i.issued_on.startsWith(month ?? String(year)))
      && (!buyer || !month || i.issued_on.startsWith(month))
      && (status === 'all' || (status === 'unpaid' ? isUnpaid(i) : i.billing_state === 'paid'))
      && (!q || i.number.toLowerCase().includes(q) || i.buyer_name.toLowerCase().includes(q)))
      // The newest first, whatever order they were read in.
      .sort((a, b) => b.issued_on.localeCompare(a.issued_on) || b.number.localeCompare(a.number, undefined, { numeric: true }));
  }, [rows, currency, buyer, month, year, status, query]);
  const sum = list.filter(counts).reduce((n, i) => n + i.gross, 0);
  const Chip = ({ label, onClear }: { label: string; onClear: () => void }) => (
    <span className="inline-flex items-center gap-1 rounded-sm border border-hair px-2 py-0.5 text-xs text-paper">
      {label}
      <button type="button" aria-label={t('Clear filter: {label}', { label })} onClick={onClear} className="text-haze hover:text-paper focus-visible:outline-2 focus-visible:outline-signal">
        <X size={11} aria-hidden="true" />
      </button>
    </span>
  );
  return (
    <Panel aria-label={t('Invoices')}>
      <SectionHeader title={t('Invoices')}
        note={<span data-list-summary>{t('{n} listed · {amount} gross', { n: list.length, amount: m(sum) })}</span>}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label={t('State')} value={status} onChange={(s) => { setStatus(s); setLimit(LIST_STEP); }}
              options={[{ id: 'all', label: t('All') }, { id: 'unpaid', label: t('Unpaid') }, { id: 'paid', label: t('Paid') }]} />
            <Input aria-label={t('Search by invoice number or client')} placeholder={t('Number or client')} value={query}
                   onChange={(e) => { setQuery(e.target.value); setLimit(LIST_STEP); }} className="w-44 py-1 text-xs" />
          </div>
        } />
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-4 py-2" data-list-filters>
        <span className="t-note">{t('Showing')}</span>
        {buyer ? <Chip label={buyer.name} onClear={onClearBuyer} /> : null}
        {month ? <Chip label={monthName(month, 'long')} onClear={onClearMonth} /> : <span className="t-note">{buyer ? t('every year') : String(year)}</span>}
      </div>
      {list.length === 0 ? <p className="px-4 py-8 text-center text-xs text-haze">{t('No invoice matches.')}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="border-b border-hairline text-left">
                <th className="label px-4 py-2 font-normal">{t('Invoice')}</th>
                <th className="label px-3 py-2 font-normal">{t('Client')}</th>
                <th className="label px-3 py-2 font-normal">{t('Issued')}</th>
                <th className="label px-3 py-2 font-normal">{t('Due')}</th>
                <th className="label px-3 py-2 text-right font-normal">{t('Amount')}</th>
                <th className="label px-3 py-2 font-normal">{t('Paid on')}</th>
                <th className="label px-3 py-2 text-right font-normal">{t('In')}</th>
                <th className="px-4 py-2" aria-label={t('Actions')} />
              </tr>
            </thead>
            <tbody>
              {list.slice(0, limit).map((i) => {
                const timing = payTiming(i);
                return (
                  <tr key={i.id} data-invoice-row={i.number} className={cn('border-b border-hairline last:border-0', !counts(i) && 'opacity-60')}>
                    <td className="whitespace-nowrap px-4 py-2">
                      <span className="text-paper">{i.number}</span> <InvoiceBadge state={i.billing_state} />
                      {KIND[i.kind] && <span className="t-note ml-1.5">{t(KIND[i.kind])}</span>}
                    </td>
                    <td className="px-3 py-2 text-paper">
                      {i.buyer_name}
                      {i.project_id && <Link to={`/projects/${i.project_id}`} className="t-note ml-2 underline underline-offset-4">{t('project')}</Link>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-haze">{shortDate(i.issued_on)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-haze">{shortDate(i.due_on)}</td>
                    <td className="num whitespace-nowrap px-3 py-2 text-right text-paper">{m(i.gross)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-haze">
                      {i.paid_on ? shortDate(i.paid_on) : i.paid > 0 ? t('{amount} so far', { amount: m(i.paid) }) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {timing ? (
                        <>
                          <span className="num text-haze">{days(timing.days)}</span>
                          {timing.late !== null && timing.late > 0 && <span className="t-note ml-1.5 text-danger">{t('{n} late', { n: timing.late })}</span>}
                        </>
                      ) : <span className="text-haze">—</span>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-1 text-right">
                      {i.kind !== 'delivery_note' && <PdfButton inv={i} onProblem={setProblem} />}
                      {i.kind !== 'delivery_note' && i.kind !== 'storno' && (
                        <Button size="sm" variant="quiet" aria-label={t('Actions for {number}', { number: i.number })} onClick={() => onAct(i.id)} data-invoice-act={i.number}>
                          <MoreHorizontal size={13} aria-hidden="true" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {list.length > limit && (
        <div className="border-t border-hairline px-4 py-2">
          <Button size="sm" variant="quiet" onClick={() => setLimit((n) => n + LIST_STEP)}>{t('Show {n} more', { n: Math.min(LIST_STEP, list.length - limit) })}</Button>
        </div>
      )}
      {problem && <p role="alert" className="border-t border-hairline px-4 py-2 text-xs text-danger">{problem}</p>}
    </Panel>
  );
}

const DRAFT_STATE: Record<DraftRow['state'], string> = { draft: 'Draft', failed: 'Refused by Számlázz.hu', unknown: 'Outcome not known', issuing: 'Being issued', issued: 'Issued' };

/**
 * Documents prepared and not issued — and, should an answer from Számlázz.hu
 * ever be lost, the one whose outcome is not known yet: that one is settled
 * by a read before anything can be sent again.
 */
function Drafts({ issuerId }: { issuerId: string }) {
  const { drafts, reload } = useOpenDrafts();
  const mine = drafts.filter((d) => d.issuer_id === issuerId);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (mine.length === 0) return null;
  const discard = async (d: DraftRow) => {
    if (!window.confirm(t('Discard this draft? Nothing was issued from it.'))) return;
    setBusy(d.id); setProblem(await discardDraft(d.id)); setBusy(null); void reload();
  };
  const settle = async (d: DraftRow) => {
    setBusy(d.id);
    const r = await settleDraft(d.id);
    setBusy(null);
    setProblem('problem' in r ? r.problem : 'waiting' in r ? t('Still not known. Számlázz.hu may be finishing it: ask again in half a minute.') : null);
    void reload();
  };
  return (
    <Panel aria-label={t('Drafts')}>
      <SectionHeader title={t('Drafts')} note={t('{n} not issued', { n: mine.length })} />
      <ul className="divide-y divide-hairline">
        {mine.map((d) => {
          const adrift = d.state === 'unknown' || d.state === 'issuing';
          return (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-[13px]" data-draft={d.id} data-draft-state={d.state}>
              <span className="min-w-0">
                <span className="text-paper">{d.doc.buyer?.name ?? '—'}</span>
                <span className="t-note ml-2">
                  {d.doc.kind === 'proforma' ? t('Pro forma') : t('Invoice')} · {t(DRAFT_STATE[d.state])}
                  {d.origin !== 'portal' ? ` · ${d.origin === 'jarvis' ? 'Jarvis' : 'Claude'}` : ''}
                  {d.state === 'failed' && d.error ? ` · ${d.error}` : ''}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span className="num text-paper">{exact(d.doc.totals?.gross ?? 0, d.doc.currency ?? 'HUF')}</span>
                {adrift
                  ? <Button size="sm" disabled={busy === d.id} onClick={() => void settle(d)}>{t('Check now')}</Button>
                  : (
                    <>
                      <Link to={`/billing/new?draft=${d.id}`} className="rounded-sm border border-hair px-3 py-1.5 text-[12px] font-[520] text-paper hover:bg-flare">{t('Continue')}</Link>
                      <Button size="sm" variant="quiet" disabled={busy === d.id} onClick={() => void discard(d)}>{t('Discard')}</Button>
                    </>
                  )}
              </span>
            </li>
          );
        })}
      </ul>
      {problem && <p role="alert" className="border-t border-hairline px-4 py-2 text-xs text-danger">{problem}</p>}
    </Panel>
  );
}
