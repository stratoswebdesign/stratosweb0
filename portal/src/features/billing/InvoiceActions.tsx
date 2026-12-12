import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { InvoiceBadge } from '@/features/billing/ProjectInvoices';
import { shortDate } from '@/lib/pipeline';
import { budapestToday } from '@/lib/paymentRules';
import { t } from '@/lib/i18n';
import { PAYMENT_TITLES, deleteProforma, exact, recordPayment, refreshInvoice, reverseInvoice, type ActionResult } from '@/lib/billingIssue';
import type { LedgerInvoice } from '@/lib/billingStats';

/**
 * What can be done with one document in Számlázz.hu from the Portal
 * (supabase/BILLING.md, phase 4): record a payment, reverse an invoice, delete
 * a pro forma, issue the invoice of a pro forma, or start a new invoice from
 * it. Each change is its own step that says what will happen and to which
 * document; the server is told the document's number again and refuses
 * anything else. An answer that did not arrive is said plainly — the document
 * is read again rather than the change being sent twice.
 */

const INVOICES = ['invoice', 'advance', 'final', 'corrective'];
type View = 'menu' | 'pay' | 'storno' | 'delete';
const typed = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));
const TITLE: Record<string, string> = { átutalás: 'Bank transfer', készpénz: 'Cash', bankkártya: 'Card', egyéb: 'Other' };

export function InvoiceActionsDialog({ inv, onClose, onChanged }: { inv: LedgerInvoice; onClose: () => void; onChanged: () => void }) {
  const today = budapestToday();
  const owed = Math.max(0, Math.round((inv.gross - inv.paid) * 100) / 100);
  const alive = !inv.cancelled && inv.billing_state !== 'cancelled';
  const proforma = inv.kind === 'proforma';
  const payable = alive && (proforma || INVOICES.includes(inv.kind)) && owed > 0;
  const reversible = alive && INVOICES.includes(inv.kind);

  const [view, setView] = useState<View>('menu');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [adrift, setAdrift] = useState(false);
  // Payment
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState(String(owed).replace('.', ','));
  const [title, setTitle] = useState(PAYMENT_TITLES[0]);
  const [note, setNote] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const [again, setAgain] = useState(false);
  // Reversal
  const [reason, setReason] = useState('');
  const [mail, setMail] = useState(false);
  const [sure, setSure] = useState(false);

  const run = async (fn: () => Promise<ActionResult>, success: (r: Extract<ActionResult, { ok: true }>) => string) => {
    setBusy(true); setProblem(null);
    const r = await fn();
    setBusy(false);
    if ('ok' in r) { setDone(success(r)); onChanged(); return; }
    if ('unknown' in r) { setAdrift(true); return; }
    if (r.code === 'DUPLICATE') setDuplicate(true);
    if (r.code === 'GONE' || r.code === 'OVER') onChanged();
    setProblem(r.problem);
  };
  const check = async () => {
    setBusy(true);
    const r = await refreshInvoice(inv.id);
    setBusy(false);
    onChanged();
    if ('ok' in r) { setAdrift(false); setDone(t('Read again from Számlázz.hu. The list shows what it holds now — check it before doing anything again.')); return; }
    setProblem('problem' in r ? r.problem : t('Számlázz.hu could not be reached. Try again.'));
  };

  const pay = () => run(
    () => recordPayment(inv.id, inv.number, { date, amount: typed(amount), title, note, again }),
    (r) => (r.data.became_invoice
      ? t('Recorded. Számlázz.hu issued the invoice from this pro forma; it appears in the list within a few minutes.')
      : t('Recorded. Still owed: {amount}.', { amount: exact(Number(r.data.owed ?? 0), inv.currency) })),
  );
  const storno = () => run(
    () => reverseInvoice(inv.id, inv.number, reason, mail),
    (r) => (r.data.number ? t('Reversed. The storno invoice is {number}.', { number: String(r.data.number) }) : t('Reversed.')),
  );
  const remove = () => run(() => deleteProforma(inv.id, inv.number), () => t('The pro forma is deleted.'));

  const heading = view === 'pay' ? t('Record a payment on {number}', { number: inv.number })
    : view === 'storno' ? t('Reverse {number}', { number: inv.number })
    : view === 'delete' ? t('Delete pro forma {number}', { number: inv.number })
    : inv.number;
  const closed = done !== null || adrift;

  const footer = closed ? <Button size="sm" variant="primary" onClick={onClose}>{t('Close')}</Button>
    : view === 'menu' ? <Button size="sm" onClick={onClose}>{t('Close')}</Button>
    : (
      <>
        <Button size="sm" onClick={() => { setView('menu'); setProblem(null); }} disabled={busy}>{t('Back')}</Button>
        {view === 'pay' && <Button size="sm" variant="primary" disabled={busy || (duplicate && !again)} onClick={() => void pay()} data-action-go>{t('Record the payment')}</Button>}
        {view === 'storno' && <Button size="sm" variant="danger" disabled={busy || !sure} onClick={() => void storno()} data-action-go>{t('Issue the storno invoice')}</Button>}
        {view === 'delete' && <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()} data-action-go>{t('Delete the pro forma')}</Button>}
      </>
    );

  return (
    <Dialog open onClose={onClose} title={heading} footer={footer}>
      <div className="grid gap-4 text-[13.5px]" data-invoice-actions={inv.number} data-view={closed ? 'closed' : view}>
        <dl className="grid gap-1">
          <div className="flex justify-between gap-4"><dt className="text-haze">{t('Buyer')}</dt><dd className="text-right text-paper">{inv.buyer_name}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-haze">{t('Issued')}</dt><dd className="text-paper">{shortDate(inv.issued_on)}{inv.due_on ? ` · ${t('due {date}', { date: shortDate(inv.due_on) })}` : ''}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-haze">{t('Amount')}</dt><dd className="num text-paper">{exact(inv.gross, inv.currency)}</dd></div>
          {!proforma && <div className="flex justify-between gap-4"><dt className="text-haze">{t('Paid so far')}</dt><dd className="num text-paper">{exact(inv.paid, inv.currency)}</dd></div>}
          <div className="flex justify-between gap-4"><dt className="text-haze">{t('State')}</dt><dd>{proforma && !alive ? <span className="text-haze">{t('closed')}</span> : <InvoiceBadge state={inv.billing_state} />}</dd></div>
        </dl>

        {done && <p role="status" className="rounded-sm border border-good/40 px-3 py-2 text-good" data-action-done>{done}</p>}
        {adrift && (
          <div role="alert" className="grid gap-2 rounded-sm border border-danger/40 px-3 py-2" data-action-adrift>
            <p className="text-danger">{t('Számlázz.hu\'s answer did not arrive, so it is not known whether this happened. Do not repeat it yet.')}</p>
            <div><Button size="sm" disabled={busy} onClick={() => void check()}>{t('Read the document again')}</Button></div>
          </div>
        )}

        {!closed && view === 'menu' && (
          <ul className="grid gap-2 border-t border-hairline pt-4">
            {payable && <li><Button className="w-full justify-start" onClick={() => setView('pay')} data-action="pay">{t('Record a payment')}</Button></li>}
            {proforma && alive && (
              <li><Link to={`/billing/new?from=${inv.id}`} className="flex w-full items-center rounded-sm border border-hair px-4 py-2.5 font-[520] text-paper hover:bg-flare" data-action="invoice-it">{t('Issue the invoice from this pro forma')}</Link></li>
            )}
            {!proforma && inv.kind !== 'storno' && (
              <li><Link to={`/billing/new?copy=${inv.id}`} className="flex w-full items-center rounded-sm border border-hair px-4 py-2.5 font-[520] text-paper hover:bg-flare" data-action="copy">{t('New invoice with the same buyer and items')}</Link></li>
            )}
            {reversible && <li><Button variant="danger" className="w-full justify-start" onClick={() => setView('storno')} data-action="storno">{t('Reverse it (storno)')}</Button></li>}
            {proforma && alive && <li><Button variant="danger" className="w-full justify-start" onClick={() => setView('delete')} data-action="delete">{t('Delete the pro forma')}</Button></li>}
            {!payable && !reversible && !(proforma && alive) && <li className="t-note">{t('Nothing more can be done with this document from here.')}</li>}
          </ul>
        )}

        {!closed && view === 'pay' && (
          <div className="grid gap-3 border-t border-hairline pt-4">
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <Field id="pay-date" label={t('Day it arrived')}>
                <Input id="pay-date" type="date" max={today} value={date} onChange={(e) => { setDate(e.target.value); setDuplicate(false); }} />
              </Field>
              <Field id="pay-amount" label={t('Amount ({currency})', { currency: inv.currency })} hint={t('Still owed: {amount}.', { amount: exact(owed, inv.currency) })}>
                <Input id="pay-amount" inputMode="decimal" className="num" value={amount} onChange={(e) => { setAmount(e.target.value); setDuplicate(false); }} data-autofocus />
              </Field>
              <Field id="pay-title" label={t('Paid by')}>
                <Select id="pay-title" className="w-full py-2.5 text-sm" value={title} onChange={(e) => setTitle(e.target.value)}>
                  {PAYMENT_TITLES.map((p) => <option key={p} value={p}>{t(TITLE[p])}</option>)}
                </Select>
              </Field>
              <Field id="pay-note" label={t('Note')} hint={t('Optional.')}>
                <Input id="pay-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
            </div>
            <p className="text-haze">
              {proforma
                ? t('This is recorded in Számlázz.hu. When a pro forma is paid, Számlázz.hu issues the invoice from it and removes the pro forma (its default setting).')
                : t('This is recorded on the invoice in Számlázz.hu. If the invoice is linked to a project, the payment appears in its schedule too.')}
            </p>
            {duplicate && (
              <label className="flex items-center gap-2 text-paper">
                <input type="checkbox" className="h-3.5 w-3.5 accent-signal" checked={again} onChange={(e) => setAgain(e.target.checked)} />
                {t('It is a second, separate payment: record it anyway')}
              </label>
            )}
          </div>
        )}

        {!closed && view === 'storno' && (
          <div className="grid gap-3 border-t border-hairline pt-4">
            <p className="text-paper">{t('Számlázz.hu issues a storno invoice for the full amount. Both stay in the bookkeeping; this cannot be undone.')}</p>
            {inv.project_id && <p className="text-haze">{t('The invoice is linked to a project: its payments leave the payment schedule, and the client sees it as reversed.')}</p>}
            <Field id="st-reason" label={t('Reason for the reversal')} hint={t('Optional. Printed on the storno invoice.')}>
              <Input id="st-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            {inv.buyer_email && (
              <label className="flex items-center gap-2 text-paper">
                <input type="checkbox" className="h-3.5 w-3.5 accent-signal" checked={mail} onChange={(e) => setMail(e.target.checked)} />
                {t('Számlázz.hu e-mails the storno invoice to {email}', { email: inv.buyer_email })}
              </label>
            )}
            <label className="flex items-center gap-2 text-paper">
              <input type="checkbox" className="h-3.5 w-3.5 accent-signal" checked={sure} onChange={(e) => setSure(e.target.checked)} data-storno-sure />
              {t('I am reversing {number}, issued to {buyer}', { number: inv.number, buyer: inv.buyer_name })}
            </label>
          </div>
        )}

        {!closed && view === 'delete' && (
          <p className="border-t border-hairline pt-4 text-paper">{t('The pro forma is deleted in Számlázz.hu. It is not an invoice, so nothing is reversed and no storno is issued.')}</p>
        )}

        {problem && <p role="alert" className="text-xs text-danger" data-action-problem>{problem}</p>}
      </div>
    </Dialog>
  );
}
