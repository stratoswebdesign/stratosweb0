import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { useRows } from '@/lib/useRows';
import { useAuth } from '@/features/auth/AuthProvider';
import { can, canAccess } from '@/lib/permissions';
import { useScope } from '@/lib/scope';
import { Grid } from '@/components/shell/PortalShell';
import {
  Cell, DataState, MetricCell, MetricStrip, NoFigure, Panel, Row, SectionHeader, Skeleton,
  StatusPill, Table, cn,
} from '@/components/ui';
import { Delta, Meter } from '@/components/charts';
import { moneyCompact, primaryTotal, sumByCurrency } from '@/lib/money';
import {
  STAGE, bucket, dealAttention, dueTone, projectAttention, projectStatusLabel,
  projectStatusTone, rankAttention, shortDate, stageDistribution,
} from '@/lib/pipeline';
import { useDashboardOperations, useSalesSummary } from '@/lib/business';
import { useAnalytics } from '@/lib/analytics';
import { useHealth } from '@/lib/health';
import {
  LEAD_COLUMNS, formatWhen, leadSource, statusLabel, statusTone, type Lead,
} from '@/lib/leads';
import { t } from '@/lib/i18n';
import { useHasIssuer } from '@/lib/billing';
import { RevenueByMonth, TodayBlock, UpcomingCalls, useActionMoney, type MoneyItem } from '@/features/dashboard/ActionLayout';

/**
 * THE DASHBOARD — what needs doing, and where the money stands.
 *
 * ## The order (the owner chose it on 2026-12-18, from two pictures)
 *
 * The dashboard research (SAP Fiori My Home and the Overview Page, the
 * Salesforce and HubSpot home pages, Productive.io; Microsoft's and NN/g's
 * guidance) agreed on one thing: the first screen is for what to act on, then
 * a handful of figures each with a comparison, then the day, then one chart.
 *
 *   1  needs attention   late projects, overdue invoices and instalments,
 *                        stalled deals, waiting leads, services that are down
 *   2  key figures       came in this month (vs the same month last year),
 *                        unpaid invoices, pipeline, new leads (vs last month),
 *                        monthly fees
 *   3  the day           Today and the next calls; the active projects
 *   4  money by month    this year against last year, last year in grey
 *   5  the work coming   recent leads, the pipeline
 *
 * ## What is NOT here any more, and where it went
 *
 * The website's figures — traffic, the live panel, sources, the funnel — are
 * on Marketing › Analytics. The year's invoicing is on Finance › Invoicing,
 * the week's hours and calls on their own screens. Analytics and health are
 * still read here, but only to put a broken or unconfigured service on the
 * attention list.
 *
 * ## Roles
 *
 * Every block checks its own capability. A team member without the money sees
 * no money figures and no chart; without analytics the GA4 request is not made
 * at all, because a 403 rendered as an error tells somebody they are broken
 * when they are simply not an admin.
 */

export function DashboardScreen() {
  const { profile } = useAuth();
  const { range, environment, reloadToken } = useScope();
  const mayAnalytics = can(profile?.role, 'view_analytics');
  const maySystem = can(profile?.role, 'view_system');
  const maySales = can(profile?.role, 'view_sales');
  const mayProjects = canAccess(profile, 'view_projects');
  // Today and the next calls (features/dashboard/ActionLayout.tsx).
  const mayDay = canAccess(profile, 'manage_clients');
  const issuer = useHasIssuer(canAccess(profile, 'manage_settings'));

  const leads = useRows<Lead>('leads', LEAD_COLUMNS, 'created_at', reloadToken, 'trashed_at');
  // Analytics and health are read for the attention list only: a dead GA4 or a
  // service that needs configuring is something to do, not a chart to look at.
  const { state: analytics } = useAnalytics(range, environment, mayAnalytics, reloadToken);
  const { state: health } = useHealth(maySystem, reloadToken);

  // The commercial layer. `summary` is server-aggregated (§59) and `operations`
  // is two bounded, filtered reads — see `useDashboardOperations`. Neither loads
  // the pipeline, the client book or the project list.
  const summary = useSalesSummary(maySales, reloadToken);
  const operations = useDashboardOperations(maySales || mayProjects, reloadToken, mayProjects);

  const props = {
    rows: leads.rows, leadsState: leads.state, leadsReady: leads.state === 'ready', analytics, health, summary, operations,
    maySales, mayProjects, mayDay, issuer, reloadToken,
  };
  return mayProjects ? <WithMoney {...props} /> : <Dashboard {...props} money={null} />;
}

type AnalyticsState = ReturnType<typeof useAnalytics>['state'];

/* ==================================================== 03 — the pipeline == */

/**
 * PIPELINE (§9) — the shape of the commercial book, and nothing more.
 *
 * A compact stage distribution with a total and a weighted total, exactly as §9
 * specifies. Deliberately NOT a Kanban: this is a summary screen, the board is
 * one click away, and a drag-and-drop surface embedded in a dashboard is a
 * surface somebody moves a deal on by accident while scrolling.
 *
 * The figures come from `portal_sales_summary()`, so the Dashboard prints the
 * pipeline without loading a single opportunity.
 */
function PipelineBlock({ summary }: { summary: ReturnType<typeof useSalesSummary> }) {
  const stages = stageDistribution(summary.rows);
  const open = primaryTotal(sumByCurrency(bucket(summary.rows, 'open')));
  const max = Math.max(...stages.map((s) => s.value), 1);
  const anything = stages.some((s) => s.items > 0);

  return (
    <Panel className="col-span-12 min-w-0 lg:col-span-5">
      <SectionHeader
        title={t('Pipeline')}
        note={t('open opportunities')}
        action={
          <Link to="/sales" className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
            {t('Opportunities')} <ArrowRight size={11} aria-hidden="true" />
          </Link>
        }
      />

      {summary.state === 'loading' && (
        <div className="space-y-1.5 p-4" aria-busy="true">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-7 w-full" />)}
        </div>
      )}

      {summary.state === 'error' && (
        <DataState
          kind="unavailable"
          title={t('Unavailable')}
          body={t('The pipeline summary could not be read. It needs the P2 migration to have been applied.')}
        />
      )}

      {summary.state === 'unconfigured' && (
        <DataState kind="unconfigured" title={t('Not connected')} body={t('No database is configured in this environment.')} />
      )}

      {summary.state === 'ready' && !anything && (
        <DataState
          kind="empty"
          title={t('No open opportunities')}
          body={t('The pipeline is what qualified leads become. Nothing is in it yet.')}
          action={<Link to="/leads?status=qualified"><span className="t-note underline underline-offset-4">{t('Convert a qualified lead')}</span></Link>}
        />
      )}

      {summary.state === 'ready' && anything && (
        <>
          <table className="w-full border-collapse">
            <caption className="sr-only">{t('Open opportunities by stage')}</caption>
            <tbody>
              {stages.map((stage) => (
                <tr key={stage.stage} className="border-b border-hairline last:border-0">
                  <th scope="row" className="px-4 py-1.5 text-left font-normal">
                    <span className="t-section">{t(STAGE[stage.stage].label)}</span>
                    <span className="mt-1 block"><Meter value={stage.value} max={max} /></span>
                  </th>
                  <td className="num w-12 px-2 py-1.5 text-right text-xs text-haze">{stage.items}</td>
                  <td className="num w-24 px-4 py-1.5 text-right text-xs text-paper">
                    {stage.items === 0 ? '—' : moneyCompact(stage.value, stage.currency ?? 'HUF')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* The two figures the whole panel exists to produce. */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-hair px-4 py-2.5">
            <span className="t-section">{t('Total')}</span>
            <span className="num text-sm text-paper">
              {open.total ? moneyCompact(open.total.value, open.total.currency) : '—'}
            </span>
            <span className="t-section">{t('Weighted')}</span>
            <span className="num text-sm text-chrome">
              {open.total ? moneyCompact(open.total.weighted, open.total.currency) : '—'}
            </span>
          </div>
          {open.others > 0 && (
            <p className="t-note border-t border-hairline px-4 py-1.5 text-signal">
              {t('{n} more in {currencies} — not added in, because nothing here converts between currencies.', { n: open.others, currencies: open.otherCurrencies.join(', ') })}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/* ============================================== 05 — the delivery readout */

/**
 * ACTIVE PROJECTS (§57) — four to six rows, and a link.
 *
 * Not a project management wall. Four columns: what, for whom, where it is, when
 * it is due — which is the whole of what a person scanning a dashboard needs to
 * know about delivery. Sorted by target date, soonest first, so the row that
 * matters is the first one.
 */
function ActiveProjects({
  projects, state, className = 'lg:col-span-5',
}: { projects: ReturnType<typeof useDashboardOperations>['projects']; state: string; className?: string }) {
  return (
    <Panel className={cn('col-span-12 min-w-0', className)}>
      <SectionHeader
        title={t('Active projects')}
        note={projects.length > 0 ? t('{n} live', { n: projects.length }) : undefined}
        action={
          <Link to="/projects" className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
            {t('All projects')} <ArrowRight size={11} aria-hidden="true" />
          </Link>
        }
      />
      {state === 'loading' ? (
        <div className="space-y-1.5 p-4" aria-busy="true">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
        </div>
      ) : projects.length === 0 ? (
        <DataState
          kind="empty"
          title={t('No active projects')}
          body={t('A project is created from a won opportunity, which keeps the delivery connected to what sold it.')}
        />
      ) : (
        <Table head={[t('Project'), t('Client'), t('Status'), t('Target')]} minWidth={560}>
          {projects.slice(0, 6).map((project) => {
            const tone = dueTone(project.target_date);
            return (
              <Row key={project.id}>
                <Cell className="min-w-0">
                  <Link to={`/projects/${project.id}`} className="text-[13px] text-paper hover:text-signal">
                    {project.name}
                  </Link>
                </Cell>
                <Cell className="truncate text-[11px] text-haze">{project.client?.name ?? '—'}</Cell>
                <Cell>
                  <StatusPill tone={projectStatusTone(project.status)}>
                    {projectStatusLabel(project.status)}
                  </StatusPill>
                </Cell>
                <Cell className={cn(
                  'num whitespace-nowrap text-[11px]',
                  tone === 'overdue' ? 'text-danger' : tone === 'today' ? 'text-signal' : 'text-haze',
                )}>
                  {shortDate(project.target_date)}
                </Cell>
              </Row>
            );
          })}
        </Table>
      )}
    </Panel>
  );
}

/* ========================================================= 04 — the leads */

function RecentLeads({ rows, state }: { rows: Lead[]; state: string }) {
  return (
    <Panel className="col-span-12 min-w-0 lg:col-span-7">
      <SectionHeader
        title={t('Recent leads')}
        action={
          <Link to="/leads" className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
            {t('View all leads')} <ArrowRight size={11} aria-hidden="true" />
          </Link>
        }
      />

      {state === 'loading' && (
        <div className="space-y-1.5 p-4" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
        </div>
      )}

      {state === 'unconfigured' && (
        <DataState
          kind="unconfigured"
          title={t('Not connected')}
          body={t('Supabase credentials are not set in this environment, so there is nothing to read yet.')}
        />
      )}

      {state === 'error' && (
        <DataState kind="unavailable" title={t('Unavailable')} body={t('The lead list could not be read.')} />
      )}

      {state === 'ready' && rows.length === 0 && (
        <DataState
          kind="empty"
          title={t('No leads yet')}
          body={t('Submissions from the public forms land here the moment they arrive.')}
        />
      )}

      {state === 'ready' && rows.length > 0 && (
        <Table head={[t('Time'), t('Company / contact'), t('Source'), t('Status')]} minWidth={560}>
          {rows.slice(0, 6).map((lead) => (
            <LeadRow key={lead.id} lead={lead} />
          ))}
        </Table>
      )}
    </Panel>
  );
}

/**
 * A clickable row — and the link inside it is the real affordance.
 *
 * The whole row navigates on click because that is what an operator expects of
 * a list they are working; the anchor in the second cell is what a keyboard
 * reaches, what a screen reader announces and what a middle click opens in a
 * tab. A row handler on its own would be a button no assistive technology can
 * find.
 */
export function LeadRow({ lead }: { lead: Lead }) {
  return (
    <Row>
      <Cell className="num whitespace-nowrap text-[11px] text-haze">{formatWhen(lead.created_at)}</Cell>
      <Cell className="min-w-0">
        <Link to={`/leads/${lead.id}`} className="text-[13px] text-paper hover:text-signal">
          {lead.company || lead.name}
        </Link>
        {lead.company && <span className="block truncate text-[11px] text-haze">{lead.name}</span>}
      </Cell>
      <Cell className="break-words text-[11px] text-haze">{leadSource(lead)}</Cell>
      <Cell><StatusPill tone={statusTone(lead.status)}>{statusLabel(lead.status)}</StatusPill></Cell>
    </Row>
  );
}

/* ====================================================== 05 — the attention */

interface Item { id: string; text: string; to: string; urgent?: boolean; because?: string }

/**
 * What actually needs doing, and nothing that does not.
 *
 * ## The four rules every item here obeys (§15)
 *
 *   1. It is derived from a condition that is actually STORED. There is no
 *      overdue invoice and no missing asset, because neither exists in this
 *      system and an invented one would be acted on.
 *   2. It EXPLAINS why it is there. Every commercial item carries a `because`,
 *      rendered under it, so an operator never has to guess what rule fired.
 *   3. It LINKS to the record.
 *   4. It DISAPPEARS when resolved. Nothing here is dismissed, snoozed or
 *      acknowledged — every item is recomputed from the data on every load, and
 *      fixing the data is the only way to clear it. That is what keeps this from
 *      becoming a notification inbox nobody reads.
 *
 * ## Where the commercial items come from
 *
 * `dealAttention` and `projectAttention` in `lib/pipeline.ts`, over the bounded
 * slice `useDashboardOperations` fetched. The rules are in that file rather than
 * this one so they can be tested directly — see `tests/portal-revenue.spec.ts`.
 *
 * When there is nothing, it says so in one line. A full-width green success
 * panel for "nothing is wrong" is a panel that trains you to skip the section.
 */
function Attention({
  rows, leadsReady, analytics, health, deals, projects, maySales, extra = [], className = 'lg:col-span-8',
}: {
  extra?: Item[];
  className?: string;
  rows: Lead[];
  leadsReady: boolean;
  analytics: AnalyticsState;
  health: ReturnType<typeof useHealth>['state'];
  deals: ReturnType<typeof useDashboardOperations>['deals'];
  projects: ReturnType<typeof useDashboardOperations>['projects'];
  maySales: boolean;
}) {
  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const hours = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3_600_000;

    /* ---------------------------------------- the commercial rules */
    if (maySales) {
      const named = (recordId: string) => {
        const deal = deals.find((d) => d.id === recordId);
        return deal?.client?.name || deal?.company_name || deal?.title || t('An opportunity');
      };
      for (const item of dealAttention(deals.map((d) => ({
        id: d.id,
        stage: d.stage,
        estimated_value: d.estimated_value,
        currency: d.currency,
        probability: d.probability,
        expected_close_on: d.expected_close_on,
        next_action: d.next_action,
        next_action_on: d.next_action_on,
        organization_id: d.organization_id,
        archived_at: d.archived_at,
      })))) {
        out.push({
          id: item.id,
          to: item.to,
          urgent: item.urgent,
          // The rule's sentence carries a {name} slot: the name's place differs by language.
          text: item.text.replace('{name}', named(item.record)),
          because: item.because,
        });
      }
    }

    // Delivery. `openMilestones` is deliberately absent — see the note in
    // `useDashboardOperations` on the query this screen does not make.
    for (const item of projectAttention(projects.map((p) => ({
      id: p.id, name: p.name, status: p.status, target_date: p.target_date,
      value: p.value, archived_at: p.archived_at,
    })))) {
      const project = projects.find((p) => p.id === item.record);
      out.push({
        id: item.id,
        to: item.to,
        urgent: item.urgent,
        text: item.text.replace('{name}', project?.name ?? t('A project')),
        because: item.because,
      });
    }

    if (leadsReady) {
      const cold = rows.filter((l) => l.status === 'new' && hours(l.created_at) > 24);
      if (cold.length > 0) {
        out.push({
          id: 'new',
          to: '/leads?status=new',
          urgent: true,
          text: t(cold.length === 1 ? '{n} new lead has waited more than a day' : '{n} new leads have waited more than a day', { n: cold.length }),
        });
      }
      const stale = rows.filter((l) => l.status === 'proposal' && hours(l.created_at) > 7 * 24);
      if (stale.length > 0) {
        out.push({
          id: 'proposal',
          to: '/leads?status=proposal',
          text: t(stale.length === 1 ? '{n} proposal has been out for over a week' : '{n} proposals have been out for over a week', { n: stale.length }),
        });
      }
    }

    out.push(...extra);

    if (analytics.kind === 'unconfigured') {
      out.push({ id: 'ga4', to: '/analytics', text: t('Analytics is not configured') });
    } else if (analytics.kind === 'error' && analytics.code !== 'DISABLED') {
      out.push({ id: 'ga4-error', to: '/analytics', text: t('Analytics is unavailable'), urgent: true });
    }

    if (health.kind === 'ready') {
      for (const [key, label] of [
        ['supabase', 'Supabase'], ['leadApi', 'the lead API'], ['ga4', 'the GA4 Data API'],
      ] as const) {
        const service = health.data.services[key];
        // `health-` prefixed, and that is a fix rather than a flourish: an
        // unconfigured GA4 produces BOTH an analytics item and a health item,
        // and while both were keyed `ga4` React rendered one of them twice and
        // the count above the list disagreed with the list.
        if (service.state === 'unreachable') {
          out.push({ id: `health-${key}`, to: '/system', urgent: true, text: t('{service} is unreachable', { service: t(label) }) });
        } else if (service.state === 'unconfigured' || service.state === 'degraded') {
          out.push({ id: `health-${key}`, to: '/system', text: t('{service} needs configuration', { service: t(label) }) });
        }
      }
      if (health.data.services.notifications.state === 'disabled') {
        out.push({ id: 'notify', to: '/system', text: t('Lead notifications are off — leads arrive in the Portal only') });
      }
    }

    // Urgent first, and stable within each group. The list is read top down and
    // the thing somebody has to do today should not sit under a note about a
    // notification adapter that has been off since March.
    //
    // `rankAttention` is the same sort the commercial rules use, imported rather
    // than repeated so the two halves of this list cannot drift into two
    // different ideas of what "urgent first" means.
    return rankAttention(out.map((item) => ({
      ...item, record: '', to: item.to, because: item.because ?? '', urgent: Boolean(item.urgent),
    }))) as Item[];
  }, [rows, leadsReady, analytics, health, deals, projects, maySales, extra]);

  return (
    <Panel className={cn('col-span-12 min-w-0', className)} data-dash-attention>
      <SectionHeader
        title={t('Needs attention')}
        note={items.length > 8 ? t('showing 8 of {n}', { n: items.length }) : items.length > 0 ? `${items.length}` : undefined}
      />
      {items.length === 0 ? (
        <p className="px-4 py-3.5 text-xs text-haze">{t('Nothing requires attention.')}</p>
      ) : (
        <ul className="grid">
          {/* Capped at eight. A Dashboard section that can grow without limit is
              a Dashboard that becomes an inbox — and the rules above are
              deliberately narrow enough that eight is almost always all of them.
              The count in the header is the true total either way. */}
          {items.slice(0, 8).map((item) => (
            <li key={item.id} className="border-b border-hairline last:border-0">
              <Link
                to={item.to}
                className="flex items-start gap-2.5 px-4 py-2.5 transition-colors hover:bg-flare"
              >
                <span
                  className={cn('mt-1 h-1 w-1 shrink-0 rounded-full', item.urgent ? 'bg-warn' : 'bg-chrome/40')}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs text-paper">{item.text}</span>
                  {/* §15 — every item explains itself. The rule that fired is
                      named in a sentence, so nobody has to guess why a record is
                      on this list or what would take it off. */}
                  {item.because && <span className="t-note mt-0.5 block">{item.because}</span>}
                </span>
                <ArrowRight size={12} className="mt-0.5 shrink-0 text-haze" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/* ============================================== the layout: action first */

type ActionProps = {
  rows: Lead[]; leadsState: string; leadsReady: boolean; analytics: AnalyticsState; health: ReturnType<typeof useHealth>['state'];
  summary: ReturnType<typeof useSalesSummary>; operations: ReturnType<typeof useDashboardOperations>;
  maySales: boolean; mayProjects: boolean; mayDay: boolean; issuer: boolean; reloadToken: number;
};

/** With the money: read once, here, for the figures, the attention list and the chart. */
function WithMoney(props: ActionProps) {
  const money = useActionMoney(props.reloadToken, props.issuer);
  return <Dashboard {...props} money={money} />;
}

/** The five rows, in the order above. */
function Dashboard({
  rows, leadsState, leadsReady, analytics, health, summary, operations, maySales, mayProjects, mayDay, reloadToken, money,
}: ActionProps & { money: ReturnType<typeof useActionMoney> | null }) {
  const extra: MoneyItem[] = money?.items ?? [];
  return (
    <div className="grid gap-4">
      <Grid>
        <Attention rows={rows} leadsReady={leadsReady} analytics={analytics} health={health}
          deals={operations.deals} projects={operations.projects} maySales={maySales} extra={extra} className="lg:col-span-12" />
      </Grid>
      <KeyFigures rows={rows} leadsState={leadsState} summary={summary} maySales={maySales} money={money} />
      <Grid>
        {mayDay && (
          <Grid className={cn('col-span-12 content-start', mayProjects && 'lg:col-span-6')}>
            <TodayBlock maySales={maySales} mayProjects={mayProjects} reloadToken={reloadToken} className="" />
            <UpcomingCalls reloadToken={reloadToken} className="" />
          </Grid>
        )}
        {mayProjects && <ActiveProjects projects={operations.projects} state={operations.state} className={mayDay ? 'lg:col-span-6 self-start' : 'lg:col-span-12'} />}
      </Grid>
      {money && <RevenueByMonth money={money} />}
      <Grid>
        <RecentLeads rows={rows} state={leadsState} />
        {maySales && <PipelineBlock summary={summary} />}
      </Grid>
    </div>
  );
}

function KeyFigures({
  rows, leadsState, summary, maySales, money,
}: { rows: Lead[]; leadsState: string; summary: ReturnType<typeof useSalesSummary>; maySales: boolean; money: ReturnType<typeof useActionMoney> | null }) {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const firstBefore = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const thisMonth = rows.filter((l) => new Date(l.created_at).getTime() >= first).length;
  const lastMonth = rows.filter((l) => { const x = new Date(l.created_at).getTime(); return x >= firstBefore && x < first; }).length;
  const openTotal = primaryTotal(sumByCurrency(bucket(summary.rows, 'open'))).total;
  const wonTotal = primaryTotal(sumByCurrency(bucket(summary.rows, 'won_mtd'))).total;
  const wait = <Skeleton className="h-7 w-20" />;
  const leadsReady = leadsState === 'ready';
  const ready = money?.state === 'ready';
  // Four ways of having nothing, as everywhere: loading is a skeleton, a report
  // that could not be read is an em dash with the reason — never a zero.
  const moneyFigure = (value: () => ReactNode) =>
    !money || money.state === 'loading' ? wait
      : ready ? value() : <NoFigure reason={t('The revenue report could not be read')} />;
  const pipelineFigure = summary.state === 'loading' ? wait
    : summary.state === 'error' ? <NoFigure reason={t('The pipeline summary could not be read')} />
    : openTotal ? moneyCompact(openTotal.value, openTotal.currency) : '0';
  return (
    <MetricStrip label={t('Key figures')} className="xl:grid-cols-5">
      {money && (
        <MetricCell label={t('Came in this month')} value={moneyFigure(() => moneyCompact(money.month, money.currency))}
          delta={ready && money.monthYearAgo > 0 ? <Delta value={(money.month - money.monthYearAgo) / money.monthYearAgo} /> : undefined}
          note={ready ? t('same month last year: {amount}', { amount: moneyCompact(money.monthYearAgo, money.currency) ?? '—' }) : undefined} />
      )}
      {money && (
        <MetricCell label={money.fromInvoices ? t('Unpaid invoices') : t('Overdue instalments')}
          value={moneyFigure(() => moneyCompact(money.receivable.total, money.currency))}
          note={money.receivable.overdueCount > 0
            ? <span className="text-danger">{t('{n} overdue · {amount}', { n: money.receivable.overdueCount, amount: moneyCompact(money.receivable.overdue, money.currency) ?? '' })}</span>
            : t('nothing overdue')} />
      )}
      {maySales && (
        <MetricCell label={t('Pipeline')}
          value={pipelineFigure}
          note={t('won this month: {amount}', { amount: wonTotal ? (moneyCompact(wonTotal.value, wonTotal.currency) ?? '0') : '0' })} />
      )}
      <MetricCell label={t('New leads this month')}
        value={leadsReady ? thisMonth : leadsState === 'loading' ? wait : <NoFigure reason={t('The lead list could not be read')} />}
        delta={leadsReady && lastMonth > 0 ? <Delta value={(thisMonth - lastMonth) / lastMonth} /> : undefined}
        note={t('last month: {n}', { n: lastMonth })} />
      {money && (
        <MetricCell label={t('Monthly fees now')} value={moneyFigure(() => moneyCompact(money.mrr, money.currency))} note={t('running monthly contracts')} />
      )}
    </MetricStrip>
  );
}
