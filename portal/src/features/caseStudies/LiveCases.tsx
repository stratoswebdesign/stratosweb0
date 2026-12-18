import { ArrowUpRight } from 'lucide-react';
import { DataState, ErrorState, Panel, SectionHeader, Skeleton } from '@/components/ui';
import { intlLocale, t } from '@/lib/i18n';
import { useLiveCases, type LiveCase } from '@/lib/liveCases';

/**
 * The live work page in the Portal: every case study that is up on
 * stratosweb.hu/munkaink.html right now, in its order there, with the photo,
 * the client's logo, the title, the text and what a search result shows
 * (lib/liveCases.ts reads the published pages). Read only: the pages are
 * changed in the website's code, not here.
 */
export function LiveCases({ reloadToken }: { reloadToken: number }) {
  const { state, cases, logos, readAt } = useLiveCases(reloadToken);
  const site = (
    <a href="https://stratosweb.hu/munkaink" target="_blank" rel="noopener noreferrer"
       className="t-note inline-flex items-center gap-1 underline underline-offset-4 hover:text-paper">
      {t('Open the work page')} <ArrowUpRight size={11} aria-hidden="true" />
    </a>
  );

  return (
    <>
      <Panel aria-label={t('Live on the website')} data-live-cases>
        <SectionHeader title={t('Live on the website')}
          note={state === 'ready'
            ? t('{n} case studies on stratosweb.hu/munkaink.html, in their order there · read {when}', { n: cases.length, when: readAt!.toLocaleTimeString(intlLocale('en-GB'), { hour: '2-digit', minute: '2-digit' }) })
            : undefined}
          action={site} />
        {state === 'loading' ? (
          <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
            {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-72 w-full" />)}
          </div>
        ) : state === 'error' ? (
          <ErrorState message={t('The live work page could not be read.')} />
        ) : cases.length === 0 ? (
          <DataState kind="empty" title={t('No case study found on the work page')} />
        ) : (
          <ol className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
            {cases.map((c) => <Card key={c.path} c={c} />)}
          </ol>
        )}
      </Panel>

      {state === 'ready' && logos.length > 0 && (
        <Panel aria-label={t('Client logos on the home page')} data-live-logos>
          <SectionHeader title={t('Client logos on the home page')}
            note={t('{n} logos · {m} of them with a case study', { n: logos.length, m: logos.filter((l) => l.hasCase).length })} />
          <ul className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-4 xl:grid-cols-7">
            {logos.map((l) => (
              <li key={l.src} className="grid gap-1.5" data-logo={l.alt}>
                <span className="flex h-16 items-center justify-center rounded-sm bg-white p-2">
                  <img src={l.src} alt={l.alt} loading="lazy" className="max-h-full max-w-full object-contain" />
                </span>
                <span className="grid">
                  <span className="t-note truncate text-paper">{l.alt}</span>
                  {!l.hasCase && <span className="t-note">{t('no case study')}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}

function Card({ c }: { c: LiveCase }) {
  return (
    <li className="grid min-w-0 content-start overflow-hidden rounded-sm border border-hairline" data-live-case={c.clean}>
      <div className="relative aspect-[16/10] bg-flare">
        {c.photo
          ? <img src={c.photo.src} alt={c.photo.alt} loading="lazy" className="h-full w-full object-cover" />
          : <span className="t-note absolute inset-0 grid place-items-center">{t('No photo')}</span>}
        <span className="num absolute left-2 top-2 rounded-sm bg-ink/80 px-1.5 py-0.5 text-[11px] text-paper">#{c.position}</span>
      </div>
      <div className="grid gap-2 p-3">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block truncate text-[12px] font-[520] text-paper">{c.client}</span>
            {c.industry && <span className="t-note block truncate">{c.industry}</span>}
          </span>
          {c.logo
            ? <span className="flex h-9 w-24 shrink-0 items-center justify-center rounded-sm bg-white px-1.5" data-case-logo>
                <img src={c.logo.src} alt={c.logo.alt} loading="lazy" className="max-h-full max-w-full object-contain" />
              </span>
            : <span className="t-note shrink-0">{t('No logo in the strip')}</span>}
        </div>
        <h3 className="text-[15px] font-[560] leading-snug text-paper">{c.title}</h3>
        {c.lead && <p className="line-clamp-3 text-[12.5px] leading-relaxed text-haze">{c.lead}</p>}
        {c.tags.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label={t('Tags')}>
            {c.tags.map((tag) => <li key={tag} className="rounded-full border border-hairline px-2 py-px text-[11px] text-haze">{tag}</li>)}
          </ul>
        )}
        {c.seo && (
          <div className="grid gap-0.5 border-t border-hairline pt-2" data-case-seo>
            <span className="label">{t('In search results')}</span>
            <span className="text-[12px] text-paper">{c.seo.title}</span>
            {c.seo.description && <span className="line-clamp-2 text-[11.5px] text-haze">{c.seo.description}</span>}
          </div>
        )}
        <a href={`https://stratosweb.hu${c.clean}`} target="_blank" rel="noopener noreferrer"
           className="t-note inline-flex items-center gap-1 justify-self-start underline underline-offset-4 hover:text-paper">
          {t('Open the case study')} <ArrowUpRight size={11} aria-hidden="true" />
        </a>
      </div>
    </li>
  );
}
