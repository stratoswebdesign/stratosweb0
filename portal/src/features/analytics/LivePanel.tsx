import { DataState, Panel, SectionHeader, Skeleton, cn } from '@/components/ui';
import { n, type AnalyticsState, type Report } from '@/lib/analytics';
import { t } from '@/lib/i18n';

/**
 * LIVE — the one panel in the Portal that is true right now.
 *
 * It moved from the Dashboard to Analytics on 2026-12-18, when the owner chose
 * the action-first Dashboard: the website's figures live on Marketing now.
 *
 * Deliberately distinct: the count is the largest figure on the row and the
 * only permanently yellow one, with the pages being viewed beneath it. And
 * `Analytics not configured` is NOT `0 active` — the difference between "nobody
 * is here" and "we cannot see" is the whole reason this panel is worth having.
 */
export function LivePanel({
  analytics, traffic, className = 'lg:col-span-4',
}: { analytics: AnalyticsState; traffic: Report | null; className?: string }) {
  const rt = traffic?.realtime ?? null;

  return (
    <Panel className={cn('col-span-12 min-w-0', className)} data-live-panel>
      <SectionHeader
        title={t('Live')}
        action={
          rt ? (
            <span className="flex items-center gap-1.5">
              {/* A dot, not a pulsing animation. The panel is a readout, and
                  something blinking in the corner of an operational screen is a
                  thing you learn to ignore. */}
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
              <span className="t-note">{t('last {n} min', { n: rt.minutes })}</span>
            </span>
          ) : null
        }
      />

      {analytics.kind === 'loading' && (
        <div className="p-4" aria-busy="true"><Skeleton className="h-[180px] w-full" /></div>
      )}

      {analytics.kind === 'unconfigured' && (
        <DataState
          kind="unconfigured"
          title={t('Analytics not configured')}
          body={t('No Google service account yet, so nobody can be counted — which is not the same as nobody being here.')}
        />
      )}

      {analytics.kind === 'error' && analytics.code !== 'DISABLED' && (
        <DataState kind="unavailable" title={t('Unavailable')} body={analytics.message} />
      )}

      {analytics.kind === 'ready' && !rt && (
        <DataState
          kind="unavailable"
          title={t('Realtime unavailable')}
          body={t('The realtime report could not be read. The figures above are unaffected — they come from a different Google endpoint.')}
        />
      )}

      {rt && (
        <>
          <div className="border-b border-hairline px-4 py-3">
            <p className="num text-4xl leading-none text-signal">{n(rt.activeUsersByPage)}</p>
            <p className="t-section mt-1.5">{t('active now')}</p>
          </div>
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-hairline">
                <th scope="col" className="t-section px-4 py-1.5 text-left font-normal">{t('Page')}</th>
                <th scope="col" className="t-section px-4 py-1.5 text-right font-normal">{t('Active')}</th>
              </tr>
            </thead>
            <tbody>
              {rt.byPage.length === 0 && (
                <tr><td colSpan={2} className="px-4 py-5 text-center text-xs text-haze">{t('Nobody on the site right now.')}</td></tr>
              )}
              {rt.byPage.slice(0, 6).map((page) => (
                <tr key={page.key} className="border-b border-hairline last:border-0">
                  {/* A text node. The key is a page title GA4 collected. */}
                  <td className="min-w-0 break-words px-4 py-1.5 text-xs text-paper">{page.key || '—'}</td>
                  <td className="num px-4 py-1.5 text-right text-xs text-paper">{page.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rt.environmentFiltered && (
            <p className="t-note border-t border-hairline px-4 py-2">
              {t('Whole property — GA4 does not expose hostname on realtime reports.')}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

