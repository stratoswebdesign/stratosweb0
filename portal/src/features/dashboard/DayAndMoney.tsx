import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { DataState, MetricCell, MetricStrip, NoFigure, Panel, SectionHeader, Skeleton, cn } from '@/components/ui';
import { Columns, Delta } from '@/components/charts';
import { shortDate } from '@/lib/pipeline';
import { intlLocale, t } from '@/lib/i18n';
import { money, moneyCompact } from '@/lib/money';
import { supabase, isConfigured } from '@/lib/supabase';
import { useBookings } from '@/lib/booking';
import { mondayOf, showHours, todayIso, useWeek } from '@/lib/hours';
import { byMonth, currencies, monthOf, useRevenueReport } from '@/lib/revenue';
import { usePaymentOverview } from '@/lib/payments';
import { useBillingLedger } from '@/lib/billing';
import { currenciesOf, headline, monthly, unpaid, type Basis } from '@/lib/billingStats';
import { budapestToday } from '@/lib/paymentRules';
import { useImpactSummary } from '@/lib/impact';

/**
 * THE DASHBOARD'S DAY AND MONEY (2026-12-18).
 *
 * The Dashboard answered "what is the website doing" well and "what do I do
 * today" and "where is the money" not at all: those answers lived on Today,
 * Bookings, Revenue and Invoicing, four clicks away. These blocks bring the
 * headline of each onto the first screen, each with a link to the screen that
 * holds the rest. Every block reads only what this account may read and asks
 * for nothing it may not: a delegate sees the day, never the money.
 *
 *   TodayBlock      what is due today or late — tasks, follow-ups, checkpoints, meetings
 *   UpcomingCalls   the next calls booked (public page and clients)
 *   MoneyBlock      came in this month, the year, monthly fees, overdue instalments,
 *                   unpaid invoices — and who owes what
 *   WeekStrip       hours logged this week, calls in the next 7 days,
 *                   newsletter subscribers, Impact projects
 */


function More({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
      {children} <ArrowRight size={11} aria-hidden="true" />
    </Link>
  );
}

/* ========================================================== the money == */


/* =========================================================== the money == */

/**
 * The owner's money in one row and two lists. Revenue and the schedule are the
 * owner's (RLS); the invoices only the issuer's own account's. One currency:
 * the one most of the money is in (HUF for this business) — the Revenue and
 * Invoicing screens switch between currencies, this headline does not add them.
 */
/**
 * The money, and above it the year's invoicing: the two read one ledger, so it
 * is read once here. The yearly chart is only the issuer's, as on Invoicing.
 */
export function MoneySection({ reloadToken, invoices }: { reloadToken: number; invoices: boolean }) {
  const ledger = useBillingLedger(reloadToken);
  return (
    <>
      {invoices && <YearInvoicing ledger={ledger} />}
      <MoneyBlock reloadToken={reloadToken} invoices={invoices} ledger={ledger} />
    </>
  );
}

type Ledger = ReturnType<typeof useBillingLedger>;

/** This year's invoiced and arrived per month: the chart of the Invoicing screen, for the first issuer. */
function YearInvoicing({ ledger }: { ledger: Ledger }) {
  const year = Number(budapestToday().slice(0, 4));
  const issuer = ledger.issuers[0];
  const rows = useMemo(() => (issuer ? ledger.rows.filter((r) => r.issuer_id === issuer.id) : []), [ledger.rows, issuer]);
  const found = currenciesOf(rows);
  const currency = found.includes('HUF') || found.length === 0 ? 'HUF' : found[0];
  const basis: Basis = issuer?.vat_status === 'vat' ? 'net' : 'gross';
  const data = useMemo(() => monthly(rows, year, currency, basis), [rows, year, currency, basis]);
  const monthName = (m: string, form: 'short' | 'long') =>
    new Date(`${m}-01T00:00:00Z`).toLocaleDateString(intlLocale('en-GB'), form === 'short' ? { month: 'short', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' });

  if (ledger.state === 'none' || ledger.state === 'unconfigured' || ledger.state === 'missing') return null;
  return (
    <Panel aria-label={t('Invoicing in {year}', { year })} data-dash-invoicing>
      <SectionHeader title={t('Invoicing in {year}', { year })}
        note={issuer ? `${issuer.name} · ${basis === 'net' ? t('invoiced amounts are net') : t('outside VAT: invoiced amounts are gross')}` : undefined}
        action={<More to="/billing">{t('Invoicing')}</More>} />
      {ledger.state === 'loading' ? (
        <div className="p-4" aria-busy="true"><Skeleton className="h-[200px] w-full" /></div>
      ) : ledger.state === 'error' ? (
        <DataState kind="unavailable" title={t('The invoices could not be read')} />
      ) : (
        <Columns label={t('Invoiced and arrived per month, {year}, {currency}', { year, currency })}
          ticks={data.map((r) => monthName(r.month, 'short'))} titles={data.map((r) => monthName(r.month, 'long'))}
          series={[
            { id: 'invoiced', label: t('Invoiced'), values: data.map((r) => r.invoiced), tone: 'signal' },
            { id: 'collected', label: t('Arrived'), values: data.map((r) => r.collected), tone: 'chrome' },
          ]}
          format={(v) => money(Math.round(v), currency) ?? '—'} compact={(v) => moneyCompact(v, currency) ?? ''} />
      )}
    </Panel>
  );
}

function MoneyBlock({ reloadToken, invoices, ledger }: { reloadToken: number; invoices: boolean; ledger: Ledger }) {
  const report = useRevenueReport(reloadToken);
  const overview = usePaymentOverview(true, reloadToken);
  const found = currencies(report.rows);
  const currency = found.includes('HUF') || found.length === 0 ? 'HUF' : found[0];
  const day = todayIso();
  const now = new Date();
  const thisMonth = monthOf(now);

  const collected = byMonth(report.rows, 'collected', currency);
  const mrr = byMonth(report.rows, 'mrr', currency);
  const sum = (from: string, to: string) => [...collected.entries()].filter(([m]) => m >= from && m <= to).reduce((n, [, v]) => n + v, 0);
  const month = collected.get(thisMonth) ?? 0;
  const monthYearAgo = collected.get(monthOf(now, -12)) ?? 0;
  const ytd = sum(`${now.getFullYear()}-01-01`, thisMonth);
  const delta = (a: number, b: number) => (b > 0 ? (a - b) / b : null);

  const late = overview.rows.filter((r) => !r.archived && r.currency === currency && r.overdue > 0).sort((a, b) => b.overdue - a.overdue);
  const lateSum = late.reduce((n, r) => n + r.overdue, 0);

  const issued = ledger.state === 'ready' ? ledger.rows : [];
  const owed = invoices && ledger.state === 'ready' ? unpaid(issued, currency, day) : [];
  const head = invoices && ledger.state === 'ready' ? headline(issued, now.getFullYear(), currency, 'gross', day) : null;

  const reportReady = report.state === 'ready';
  const fig = (v: number) => (reportReady ? moneyCompact(v, currency) : report.state === 'loading' ? <Skeleton className="h-7 w-20" /> : <NoFigure reason={t('The revenue report could not be read')} />);

  return (
    <>
      <MetricStrip label={t('Money')} className={invoices ? 'xl:grid-cols-5' : 'xl:grid-cols-4'}>
        <MetricCell label={t('Came in this month')} value={fig(month)}
          delta={reportReady ? <Delta value={delta(month, monthYearAgo)} /> : undefined}
          note={reportReady ? t('same month last year: {amount}', { amount: moneyCompact(monthYearAgo, currency) ?? '—' }) : undefined} />
        <MetricCell label={t('This year so far')} value={fig(ytd)} note={t('payments recorded in the schedules')} />
        <MetricCell label={t('Monthly fees now')} value={fig(mrr.get(thisMonth) ?? 0)} note={t('running monthly contracts')} />
        <MetricCell label={t('Overdue instalments')}
          value={overview.state === 'ready' ? <span className={lateSum > 0 ? 'text-danger' : undefined}>{moneyCompact(lateSum, currency)}</span>
            : overview.state === 'loading' ? <Skeleton className="h-7 w-20" /> : <NoFigure reason={t('The payment schedules could not be read')} />}
          note={overview.state === 'ready' ? (late.length > 0 ? t('{n} projects', { n: late.length }) : t('nothing overdue')) : undefined} />
        {invoices && (
          <MetricCell label={t('Unpaid invoices')}
            value={head ? moneyCompact(head.outstanding, currency) : ledger.state === 'loading' ? <Skeleton className="h-7 w-20" /> : <NoFigure reason={t('The invoices could not be read')} />}
            note={head ? (head.overdueCount > 0
              ? <span className="text-danger">{t('{n} overdue · {amount}', { n: head.overdueCount, amount: moneyCompact(head.overdue, currency) ?? '' })}</span>
              : t('{n} invoices · none overdue', { n: head.outstandingCount })) : undefined} />
        )}
      </MetricStrip>

      {(late.length > 0 || owed.length > 0) && (
        <div className="grid-12">
          {late.length > 0 && (
            <Panel className={cn('col-span-12 min-w-0', owed.length > 0 && 'lg:col-span-6')} aria-label={t('Overdue instalments')} data-dash-late>
              <SectionHeader title={t('Overdue instalments')} note={t('from the payment schedules')} action={<More to="/revenue">{t('Revenue')}</More>} />
              <ul className="grid">
                {late.slice(0, 5).map((r) => (
                  <li key={r.project_id} className="flex items-baseline justify-between gap-3 border-b border-hairline px-4 py-2 last:border-0">
                    <Link to={`/projects/${r.project_id}`} className="min-w-0 truncate text-[13px] text-paper hover:text-signal">
                      {r.project_name}{r.client_name ? <span className="t-note"> · {r.client_name}</span> : null}
                    </Link>
                    <span className="num whitespace-nowrap text-[13px] text-danger">{money(r.overdue, r.currency)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {owed.length > 0 && (
            <Panel className={cn('col-span-12 min-w-0', late.length > 0 && 'lg:col-span-6')} aria-label={t('Unpaid invoices')} data-dash-owed>
              <SectionHeader title={t('Unpaid invoices')} note={t('from Számlázz.hu, the longest overdue first')} action={<More to="/billing">{t('Invoicing')}</More>} />
              <ul className="grid">
                {owed.slice(0, 5).map(({ invoice, owed: amount, daysOverdue }) => (
                  <li key={invoice.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-2 last:border-0" data-owed={invoice.number}>
                    <span className="min-w-0 text-[13px] text-paper">
                      {invoice.buyer_name}<span className="t-note font-data"> · {invoice.number}</span>
                    </span>
                    <span className="flex items-baseline gap-2 whitespace-nowrap">
                      {daysOverdue !== null && daysOverdue > 0
                        ? <span className="num text-[11px] text-danger">{t('{n} days overdue', { n: daysOverdue })}</span>
                        : invoice.due_on ? <span className="num text-[11px] text-haze">{t('due {date}', { date: shortDate(invoice.due_on) })}</span> : null}
                      <span className="num text-[13px] text-paper">{money(amount, invoice.currency)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}
    </>
  );
}

/* ============================================================ the week == */

/** Confirmed and waiting newsletter subscribers: two HEAD counts, no rows. */
function useSubscriberCount(enabled: boolean, reloadToken: number) {
  const [counts, setCounts] = useState<{ confirmed: number; pending: number; month: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || !isConfigured) return;
    let live = true;
    const count = () => supabase.from('newsletter_subscribers').select('id', { count: 'exact', head: true });
    const first = `${todayIso().slice(0, 7)}-01T00:00:00`;
    void Promise.all([count().eq('status', 'confirmed'), count().eq('status', 'pending'), count().eq('status', 'confirmed').gte('created_at', first)])
      .then(([c, p, m]) => {
        if (!live) return;
        if (c.error || p.error || m.error) { setFailed(true); return; }
        setCounts({ confirmed: c.count ?? 0, pending: p.count ?? 0, month: m.count ?? 0 });
      });
    return () => { live = false; };
  }, [enabled, reloadToken]);
  return { counts, failed };
}

/** This week, in four figures: each only for an account that may open the screen it comes from — the others are not asked. */
export function WeekStrip({ reloadToken, may }: { reloadToken: number; may: { hours: boolean; bookings: boolean; newsletter: boolean; impact: boolean } }) {
  const cells = [may.hours, may.bookings, may.newsletter, may.impact].filter(Boolean).length;
  if (cells === 0) return null;
  return (
    <MetricStrip label={t('This week')} className={cells >= 4 ? 'xl:grid-cols-4' : cells === 3 ? 'xl:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-2'}>
      {may.hours && <HoursCell reloadToken={reloadToken} />}
      {may.bookings && <CallsCell reloadToken={reloadToken} />}
      {may.newsletter && <SubscribersCell reloadToken={reloadToken} />}
      {may.impact && <ImpactCell reloadToken={reloadToken} />}
    </MetricStrip>
  );
}

const wait = <Skeleton className="h-7 w-14" />;

function HoursCell({ reloadToken }: { reloadToken: number }) {
  const monday = mondayOf(todayIso());
  const week = useWeek(monday, reloadToken);
  const hours = week.entries.reduce((n, e) => n + e.hours, 0);
  const people = new Set(week.entries.map((e) => e.user_id)).size;
  return (
    <MetricCell label={t('Hours this week')}
      value={week.state === 'ready' ? t('{n} h', { n: showHours(hours) }) : week.state === 'loading' ? wait : <NoFigure reason={t('The hours could not be read')} />}
      note={week.state === 'ready' ? (people > 0 ? t('{n} people · from {date}', { n: people, date: shortDate(monday) }) : t('nothing logged yet')) : undefined} />
  );
}

function CallsCell({ reloadToken }: { reloadToken: number }) {
  const bookings = useBookings(reloadToken);
  const now = Date.now();
  const calls = bookings.rows.filter((b) => b.status === 'confirmed' && new Date(b.starts_at).getTime() > now && new Date(b.starts_at).getTime() < now + 7 * 864e5).length;
  return (
    <MetricCell label={t('Calls in the next 7 days')}
      value={bookings.state === 'ready' ? calls : bookings.state === 'loading' ? wait : <NoFigure reason={t('The bookings could not be read.')} />}
      note={t('booked on the website and by clients')} />
  );
}

function SubscribersCell({ reloadToken }: { reloadToken: number }) {
  const subs = useSubscriberCount(true, reloadToken);
  return (
    <MetricCell label={t('Newsletter subscribers')}
      value={subs.counts ? subs.counts.confirmed : subs.failed ? <NoFigure reason={t('The subscribers could not be read')} /> : wait}
      note={subs.counts ? t('+{month} this month · {pending} waiting to confirm', { month: subs.counts.month, pending: subs.counts.pending }) : undefined} />
  );
}

function ImpactCell({ reloadToken }: { reloadToken: number }) {
  const impact = useImpactSummary(reloadToken, true);
  return (
    <MetricCell label={t('Impact projects')}
      value={impact.summary ? impact.summary.committed_projects : impact.state === 'loading' ? wait : impact.state === 'error' ? <NoFigure reason={t('The Impact summary could not be read')} /> : 0}
      note={impact.summary ? t('{n} delivered · {amount} given', { n: impact.summary.delivered_projects, amount: moneyCompact(impact.summary.delivered, 'HUF') ?? '0 Ft' }) : undefined} />
  );
}
