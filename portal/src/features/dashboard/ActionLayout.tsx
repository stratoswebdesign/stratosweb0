import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { DataState, Panel, SectionHeader, Skeleton, cn } from '@/components/ui';
import { Columns } from '@/components/charts';
import { shortDate } from '@/lib/pipeline';
import { intlLocale, t } from '@/lib/i18n';
import { money, moneyCompact } from '@/lib/money';
import { useToday } from '@/lib/notes';
import { useBookings } from '@/lib/booking';
import { todayIso } from '@/lib/hours';
import { byMonth, currencies, monthOf, useRevenueReport } from '@/lib/revenue';
import { usePaymentOverview } from '@/lib/payments';
import { useBillingLedger } from '@/lib/billing';
import { headline, unpaid } from '@/lib/billingStats';

/**
 * The Dashboard's day and money blocks (the action-first layout the owner
 * chose on 2026-12-18; the order and the reasons are in pages/dashboard.tsx).
 *
 * Built from the dashboard research (SAP Fiori My Home / Overview Page,
 * Salesforce and HubSpot home, Productive.io; Microsoft and NN/g guidance):
 * what needs action first, five figures each with a comparison, today and the
 * work in hand, then one chart: money in by month against last year.
 */

const time = (iso: string) => new Date(iso).toLocaleTimeString(intlLocale('en-GB'), { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Budapest' });
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest' }).format(new Date(iso));

function More({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
      {children} <ArrowRight size={11} aria-hidden="true" />
    </Link>
  );
}

function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-1.5 p-4" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}
    </div>
  );
}

/* ============================================================ the day == */

interface DueLine { key: string; kind: string; text: string; detail: string | null; to: string; day: string; at?: string }

/** Everything due today or late, as one list: the oldest first, today's meetings by the clock. */
export function TodayBlock({ maySales, mayProjects, reloadToken, className = 'lg:col-span-5' }: { maySales: boolean; mayProjects: boolean; reloadToken: number; className?: string }) {
  const today = useToday(reloadToken, { sales: maySales, projects: mayProjects });
  const day = todayIso();
  const lines = useMemo<DueLine[]>(() => ([] as DueLine[]).concat(
    today.meetings.map((m) => ({ key: `m${m.id}`, kind: t('Meeting'), text: m.title, detail: m.project?.name ?? null, to: m.project ? `/projects/${m.project.id}` : '/today', day, at: m.starts_at })),
    today.tasks.map((x) => ({ key: `t${x.id}`, kind: t('Task'), text: x.text, detail: x.note ? (x.note.client ? `${x.note.client.name} · ${x.note.title}` : x.note.title) : null, to: x.note ? `/notes?note=${x.note.id}` : '/today', day: x.due_on ?? day })),
    today.followUps.map((d) => ({ key: `f${d.id}`, kind: t('Follow-up'), text: d.next_action || d.title, detail: d.company_name ?? d.title, to: `/sales/${d.id}`, day: d.next_action_on ?? day })),
    today.checkpoints.map((c) => ({ key: `c${c.id}`, kind: t('Checkpoint'), text: c.title, detail: c.project?.name ?? null, to: c.project ? `/projects/${c.project.id}` : '/today', day: c.due_on ?? day })),
  ).sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : a.at ? -1 : b.at ? 1 : (a.day ?? '').localeCompare(b.day ?? ''))), [today.meetings, today.tasks, today.followUps, today.checkpoints, day]);
  const late = lines.filter((l) => l.day < day).length;

  return (
    <Panel className={cn('col-span-12 min-w-0', className)} aria-label={t('Today')} data-dash-today>
      <SectionHeader
        title={t('Today')}
        note={today.state === 'ready' && lines.length > 0
          ? (late > 0 ? t('{n} due · {late} late', { n: lines.length, late }) : t('{n} due', { n: lines.length }))
          : undefined}
        action={<More to="/today">{t('All to-dos')}</More>}
      />
      {today.state === 'loading' ? <Loading /> : today.state === 'error' ? (
        <p className="t-note p-4">{t('Today could not be read.')}</p>
      ) : today.state === 'unconfigured' ? (
        <DataState kind="unconfigured" title={t('Not connected')} />
      ) : lines.length === 0 ? (
        <DataState kind="empty" title={t('Nothing due today')} body={t('No task, follow-up, checkpoint or meeting is due today or late.')} />
      ) : (
        <ul className="grid">
          {lines.slice(0, 7).map((l) => (
            <li key={l.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-hairline px-4 py-2 last:border-0" data-due={l.key[0]}>
              <span className="t-note w-20 shrink-0">{l.kind}</span>
              <Link to={l.to} className="min-w-0 flex-1 text-[13px] text-paper hover:text-signal">
                {l.text}{l.detail ? <span className="t-note"> · {l.detail}</span> : null}
              </Link>
              <span className={cn('num whitespace-nowrap text-[11px]', l.day < day ? 'text-danger' : 'text-haze')}>
                {l.at ? time(l.at) : l.day < day ? t('late · {date}', { date: shortDate(l.day) }) : t('today')}
              </span>
            </li>
          ))}
          {lines.length > 7 && (
            <li className="px-4 py-2"><More to="/today">{t('{n} more', { n: lines.length - 7 })}</More></li>
          )}
        </ul>
      )}
    </Panel>
  );
}

/** The next calls booked — the diary's head. */
export function UpcomingCalls({ reloadToken, className = 'lg:col-span-3' }: { reloadToken: number; className?: string }) {
  const bookings = useBookings(reloadToken);
  const now = Date.now();
  const next = bookings.rows.filter((b) => b.status === 'confirmed' && new Date(b.ends_at).getTime() > now).slice(0, 5);
  const day = todayIso();
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Budapest' }).format(new Date(now + 864e5));
  const when = (iso: string) => {
    const d = dayOf(iso);
    return d === day ? t('today {time}', { time: time(iso) }) : d === tomorrow ? t('tomorrow {time}', { time: time(iso) }) : `${shortDate(d)} ${time(iso)}`;
  };
  return (
    <Panel className={cn('col-span-12 min-w-0', className)} aria-label={t('Next calls')} data-dash-calls>
      <SectionHeader title={t('Next calls')} action={<More to="/bookings">{t('Bookings')}</More>} />
      {bookings.state === 'loading' ? <Loading /> : bookings.state === 'missing' ? (
        <DataState kind="empty" title={t('Booking is not installed on the database yet.')} />
      ) : bookings.state !== 'ready' ? (
        <p className="t-note p-4">{t('The bookings could not be read.')}</p>
      ) : next.length === 0 ? (
        <DataState kind="empty" title={t('No call booked')} body={t('Calls booked on the website and by clients appear here.')} />
      ) : (
        <ul className="grid">
          {next.map((b) => (
            <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-2 last:border-0" data-call={b.id}>
              <span className="min-w-0 text-[13px] text-paper">
                {b.guest_company || b.guest_name}
                <span className="t-note"> · {b.kind === 'client' ? (b.project?.name ?? t('client')) : (b.topic || t('first call'))}</span>
              </span>
              <span className={cn('num whitespace-nowrap text-[11px]', dayOf(b.starts_at) === day ? 'text-paper' : 'text-haze')}>{when(b.starts_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/* ====================================================== the money, once */

export interface MoneyItem { id: string; to: string; urgent: boolean; text: string; because: string }

/**
 * The money figures and the money items of "Needs attention", from one read
 * of the revenue report, the payment schedules and (for the issuer) the ledger.
 */
export function useActionMoney(reloadToken: number, invoices: boolean) {
  const report = useRevenueReport(reloadToken);
  const overview = usePaymentOverview(true, reloadToken);
  const ledger = useBillingLedger(reloadToken);
  const found = currencies(report.rows);
  const currency = found.includes('HUF') || found.length === 0 ? 'HUF' : found[0];
  const day = todayIso();
  const now = new Date();
  const collected = byMonth(report.rows, 'collected', currency);
  const mrr = byMonth(report.rows, 'mrr', currency);
  const late = overview.rows.filter((r) => !r.archived && r.currency === currency && r.overdue > 0).sort((a, b) => b.overdue - a.overdue);
  const issued = invoices && ledger.state === 'ready' ? ledger.rows : [];
  const owed = unpaid(issued, currency, day);
  const head = invoices && ledger.state === 'ready' ? headline(issued, now.getFullYear(), currency, 'gross', day) : null;

  const items: MoneyItem[] = [
    ...owed.filter((o) => (o.daysOverdue ?? 0) > 0).map((o) => ({
      id: `inv-${o.invoice.id}`, to: '/billing', urgent: true,
      text: t('{client}: invoice {number} is {n} days overdue', { client: o.invoice.buyer_name, number: o.invoice.number, n: o.daysOverdue ?? 0 }),
      because: t('{amount} unpaid, from Számlázz.hu', { amount: money(o.owed, o.invoice.currency) ?? '' }),
    })),
    ...late.map((r) => ({
      id: `late-${r.project_id}`, to: `/projects/${r.project_id}`, urgent: true,
      text: t('{project}: an instalment is overdue', { project: r.project_name }),
      because: t('{amount} overdue in the payment schedule', { amount: money(r.overdue, r.currency) ?? '' }),
    })),
  ];

  return {
    state: report.state, currency,
    month: collected.get(monthOf(now)) ?? 0,
    monthYearAgo: collected.get(monthOf(now, -12)) ?? 0,
    mrr: mrr.get(monthOf(now)) ?? 0,
    receivable: head ? { total: head.outstanding, overdue: head.overdue, overdueCount: head.overdueCount }
      : { total: late.reduce((n, r) => n + r.overdue, 0), overdue: late.reduce((n, r) => n + r.overdue, 0), overdueCount: late.length },
    fromInvoices: Boolean(head),
    collected, items,
  };
}

/** Money in by month this year, last year's month beside it in grey (IBCS: actual against previous year). */
export function RevenueByMonth({ money: m }: { money: ReturnType<typeof useActionMoney> }) {
  const year = new Date().getFullYear();
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`);
  const before = months.map((x) => `${year - 1}${x.slice(4)}`);
  const name = (x: string, form: 'short' | 'long') => new Date(`${x}T00:00:00Z`).toLocaleDateString(intlLocale('en-GB'), form === 'short' ? { month: 'short', timeZone: 'UTC' } : { month: 'long', timeZone: 'UTC' });
  const sum = (keys: string[]) => keys.reduce((n, k) => n + (m.collected.get(k) ?? 0), 0);
  const upTo = new Date().getMonth() + 1;
  return (
    <Panel aria-label={t('Money in by month')} data-dash-revenue-year>
      <SectionHeader title={t('Money in by month, {year}', { year })}
        note={m.state === 'ready' ? t('{amount} so far · same months last year: {before}', { amount: moneyCompact(sum(months.slice(0, upTo)), m.currency) ?? '—', before: moneyCompact(sum(before.slice(0, upTo)), m.currency) ?? '—' }) : undefined}
        action={<More to="/revenue">{t('Revenue')}</More>} />
      {m.state === 'loading' ? <div className="p-4"><Skeleton className="h-[200px] w-full" /></div>
        : m.state !== 'ready' ? <DataState kind={m.state === 'error' ? 'unavailable' : 'unconfigured'} title={t('Unavailable')} body={t('The revenue report could not be read.')} />
        : (
        <Columns label={t('Money in by month, {year}, against {before}', { year, before: year - 1 })}
          ticks={months.map((x) => name(x, 'short'))} titles={months.map((x) => name(x, 'long'))}
          series={[
            { id: 'now', label: String(year), values: months.map((k) => m.collected.get(k) ?? 0), tone: 'signal' },
            { id: 'before', label: String(year - 1), values: before.map((k) => m.collected.get(k) ?? 0), tone: 'chrome' },
          ]}
          format={(v) => money(Math.round(v), m.currency) ?? '—'} compact={(v) => moneyCompact(v, m.currency) ?? ''} />
      )}
    </Panel>
  );
}
