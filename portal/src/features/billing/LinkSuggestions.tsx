import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Badge, Button, Dialog, Panel, SectionHeader } from '@/components/ui';
import { shortDate } from '@/lib/pipeline';
import { t } from '@/lib/i18n';
import { linkInvoice, useMatchData } from '@/lib/billing';
import { exact } from '@/lib/billingIssue';
import { suggestLinks, type MatchWhy, type Suggestion } from '@/lib/billingMatch';
import type { LedgerInvoice } from '@/lib/billingStats';

/**
 * WHICH INVOICE BELONGS TO WHICH INSTALMENT — proposed, never done
 * (lib/billingMatch.ts; supabase/BILLING.md, 3. pont).
 *
 * A link shows the invoice to the client and puts its payments into the
 * project's schedule, so each one is the owner's yes: a button per pair, and
 * one button for the pairs that are sure — which first says how many and what
 * follows. An instalment already paid by hand gets the invoice on the PROJECT
 * only: the same money is not put into the schedule twice.
 */

const WHY: Record<MatchWhy, string> = {
  tax: 'same tax number as an invoice already linked to this client',
  name: 'the buyer\'s name is the client\'s name',
  part: 'the buyer\'s name resembles the client\'s name',
  amount: 'only the amount matches',
};
const FIRST = 6;

export function LinkSuggestions({ rows, onLinked }: { rows: LedgerInvoice[]; onLinked: () => void }) {
  const free = rows.some((r) => !r.project_id && !r.cancelled);
  const { data, dismissed, dismiss } = useMatchData(free);
  const result = useMemo(() => (data ? suggestLinks({ invoices: rows, ...data, dismissed }) : null), [rows, data, dismissed]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  if (!data || !result) return null;
  // Nothing left to propose: the panel goes, unless it still has to say what it just did.
  if (result.suggestions.length === 0 && !done && !problem) return null;
  const invoices = new Map(rows.map((r) => [r.id, r]));
  const projects = new Map(data.projects.map((p) => [p.id, p]));
  const instalments = new Map(data.instalments.map((x) => [x.id, x]));
  const sure = result.suggestions.filter((s) => s.confidence === 'sure');
  const toInstalment = sure.filter((s) => s.manualPaid === 0).length;
  const shown = all ? result.suggestions : result.suggestions.slice(0, FIRST);

  // Paid by hand already: the invoice goes on the project, its payments do not go into the schedule.
  const link = (s: Suggestion) => linkInvoice(s.invoice_id, s.project_id, s.manualPaid > 0 ? null : s.instalment_id);
  const one = async (s: Suggestion) => {
    setBusy(s.invoice_id); setProblem(null); setDone(null);
    const p = await link(s);
    setBusy(null);
    if (p) { setProblem(p); return; }
    onLinked();
  };
  const everySure = async () => {
    setAsking(false); setBusy('all'); setProblem(null); setDone(null);
    let n = 0;
    for (const s of sure) {
      const p = await link(s);
      if (p) { setProblem(t('{number}: {why} The rest were not tried.', { number: invoices.get(s.invoice_id)?.number ?? '', why: p })); break; }
      n += 1;
    }
    setBusy(null);
    if (n > 0) setDone(t('{n} invoices linked.', { n }));
    onLinked();
  };

  return (
    <Panel aria-label={t('Suggested links')} data-link-suggestions>
      <SectionHeader title={t('Suggested links')}
        note={result.suggestions.length > 0 ? t('{n} invoices could go to a project instalment · {sure} sure', { n: result.suggestions.length, sure: sure.length }) : undefined}
        action={sure.length > 1 && <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => setAsking(true)} data-link-all>{t('Link the sure ones ({n})', { n: sure.length })}</Button>} />
      <ul className="divide-y divide-hairline">
        {shown.map((s) => {
          const inv = invoices.get(s.invoice_id);
          const project = projects.get(s.project_id);
          const part = instalments.get(s.instalment_id);
          if (!inv || !project || !part) return null;
          return (
            <li key={s.invoice_id} className="grid gap-2 px-4 py-3 text-[13px] lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center" data-suggestion={inv.number} data-confidence={s.confidence}>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-paper">
                  <span className="font-data">{inv.number}</span>
                  <span>{inv.buyer_name}</span>
                  <span className="num">{exact(inv.gross, inv.currency)}</span>
                  <ArrowRight size={12} className="text-haze" aria-hidden="true" />
                  <Link to={`/projects/${project.id}`} className="underline decoration-hair underline-offset-4 hover:decoration-paper">{project.name}</Link>
                  <span className="text-haze">{part.label}{part.due_on ? ` · ${shortDate(part.due_on)}` : ''}</span>
                  <Badge tone={s.confidence === 'sure' ? 'good' : 'neutral'}>{s.confidence === 'sure' ? t('Sure') : t('Check it')}</Badge>
                </p>
                <p className="t-note mt-1">
                  {t('Issued {date}', { date: shortDate(inv.issued_on) })} · {t(WHY[s.why])}
                  {s.several ? ` · ${t('several of this amount: paired in date order')}` : ''}
                </p>
                {s.manualPaid > 0 && (
                  <p className="mt-1 text-xs text-paper" data-manual-paid>
                    {t('{amount} is already recorded on this instalment by hand, so the invoice is linked to the project only: the client sees it, and the payment is not counted twice.', { amount: exact(s.manualPaid, inv.currency) })}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={busy !== null} onClick={() => void one(s)} data-link-one>
                  {s.manualPaid > 0 ? t('Link to the project') : t('Link to the instalment')}
                </Button>
                <Button size="sm" variant="quiet" disabled={busy !== null} onClick={() => dismiss(s.invoice_id)} aria-label={t('Not this one: {number}', { number: inv.number })}>{t('Not this')}</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {(result.suggestions.length > FIRST || result.unmatched > 0 || problem || done) && (
        <div className="grid gap-2 border-t border-hairline px-4 py-3">
          {result.suggestions.length > FIRST && (
            <div><Button size="sm" variant="quiet" onClick={() => setAll((v) => !v)}>{all ? t('Show fewer') : t('Show all {n}', { n: result.suggestions.length })}</Button></div>
          )}
          {result.unmatched > 0 && (
            <p className="t-note" data-unmatched>{t('{n} more invoices have no instalment of the same amount at their client. Link those from the project\'s payment schedule.', { n: result.unmatched })}</p>
          )}
          {done && <p role="status" className="text-xs text-good" data-link-done>{done}</p>}
          {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
        </div>
      )}
      <Dialog open={asking} onClose={() => setAsking(false)} title={t('Link {n} invoices?', { n: sure.length })}
        description={t('Only the pairs marked sure: the client is known and exactly one instalment has the invoice\'s amount.')}
        footer={<>
          <Button size="sm" onClick={() => setAsking(false)}>{t('Cancel')}</Button>
          <Button size="sm" variant="primary" onClick={() => void everySure()} data-link-all-confirm>{t('Link them')}</Button>
        </>}>
        <ul className="grid gap-2 text-[13.5px] text-paper">
          {toInstalment > 0 && <li>{t('{n} go to their instalment: its payments appear in the payment schedule and on the Revenue screen, and follow Számlázz.hu from now on.', { n: toInstalment })}</li>}
          {sure.length - toInstalment > 0 && <li>{t('{n} go to the project only, because their instalment already has a payment recorded by hand.', { n: sure.length - toInstalment })}</li>}
          <li>{t('The clients see these invoices in their portal from now on. No e-mail is sent.')}</li>
          <li className="text-haze">{t('A link can be removed later from the project\'s payment schedule.')}</li>
        </ul>
      </Dialog>
    </Panel>
  );
}
