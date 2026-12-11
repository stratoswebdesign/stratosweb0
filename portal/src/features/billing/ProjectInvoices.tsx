import { useMemo, useState } from 'react';
import { Download, Eye, EyeOff, Unlink } from 'lucide-react';
import { Badge, Button, Dialog, Field, Select, type Tone } from '@/components/ui';
import { money } from '@/lib/money';
import { shortDate } from '@/lib/pipeline';
import { t } from '@/lib/i18n';
import { downloadInvoicePdf, linkInvoice, setInvoiceClientVisible, unlinkInvoice, type LinkedInvoice } from '@/lib/billing';

/**
 * Számlázz.hu invoices on a project's payment schedule
 * (20261212000100_billing_projects.sql). Only the issuer's own account sees
 * them — row security; the delegates see the mirrored payments, not this.
 */

export const INVOICE_STATE: Record<string, [string, Tone]> = {
  paid: ['Paid', 'good'], partial: ['Part paid', 'warn'], overdue: ['Overdue', 'bad'], open: ['Open', 'neutral'],
  cancelled: ['Reversed', 'neutral'], settled: ['Settled', 'neutral'], document: ['Document', 'neutral'],
};

export function InvoiceBadge({ state }: { state: string }) {
  const [label, tone] = INVOICE_STATE[state] ?? [state, 'neutral' as Tone];
  return <Badge tone={tone}>{t(label)}</Badge>;
}

/** One linked invoice: number, state, amounts, PDF, shown to the client or not, unlink. */
export function InvoiceRow({ inv, onChanged, onError }: { inv: LinkedInvoice; onChanged: () => void; onError: (text: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string | null>) => { setBusy(true); const p = await fn(); setBusy(false); onError(p); if (!p) onChanged(); };
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 text-xs" data-invoice={inv.number} data-invoice-state={inv.billing_state}>
      <span>
        <span className="text-paper">{t('Invoice {number}', { number: inv.number })}</span>{' '}
        <InvoiceBadge state={inv.billing_state} />{' '}
        <span className="num">{money(inv.gross, inv.currency)}</span>
        <span className="t-note">
          {' · '}{t('issued {date}', { date: shortDate(inv.issued_on) })}
          {inv.paid_on ? ` · ${t('paid on {date}', { date: shortDate(inv.paid_on) })}` : inv.due_on ? ` · ${t('due {date}', { date: shortDate(inv.due_on) })}` : ''}
          {inv.client_visible ? '' : ` · ${t('hidden from the client')}`}
        </span>
      </span>
      <span className="flex gap-1">
        <Button size="sm" variant="quiet" aria-label={t('PDF of {number}', { number: inv.number })} disabled={busy}
                onClick={() => void run(() => downloadInvoicePdf(inv.id, inv.number))}>
          <Download size={11} aria-hidden="true" /> PDF
        </Button>
        <Button size="sm" variant="quiet" disabled={busy}
                aria-label={inv.client_visible ? t('Hide {number} from the client', { number: inv.number }) : t('Show {number} to the client', { number: inv.number })}
                onClick={() => void run(() => setInvoiceClientVisible(inv.id, !inv.client_visible))}>
          {inv.client_visible ? <Eye size={11} aria-hidden="true" /> : <EyeOff size={11} aria-hidden="true" />}
        </Button>
        <Button size="sm" variant="quiet" aria-label={t('Unlink {number}', { number: inv.number })} disabled={busy}
                onClick={() => { if (window.confirm(t('Unlink {number}? Its payments leave this schedule and the client no longer sees it.', { number: inv.number }))) void run(() => unlinkInvoice(inv.id)); }}>
          <Unlink size={11} aria-hidden="true" />
        </Button>
      </span>
    </li>
  );
}

/**
 * Pick a Számlázz.hu invoice for this project (and, optionally, one of its
 * instalments). Those whose gross equals the instalment's amount come first.
 */
export function LinkInvoiceDialog({
  projectId, currency, instalments, initialInstalment, free, onClose, onLinked,
}: {
  projectId: string; currency: string; instalments: { id: string; label: string; amount: number }[];
  initialInstalment: string | null; free: LinkedInvoice[]; onClose: () => void; onLinked: () => void;
}) {
  const [instalment, setInstalment] = useState<string>(initialInstalment ?? '');
  const target = instalments.find((i) => i.id === instalment);
  const sorted = useMemo(() => [...free].sort((a, b) => {
    const am = target ? Number(Math.abs(a.gross - target.amount) < 0.5) : 0;
    const bm = target ? Number(Math.abs(b.gross - target.amount) < 0.5) : 0;
    return bm - am || b.issued_on.localeCompare(a.issued_on);
  }), [free, target]);
  const [invoice, setInvoice] = useState<string>('');
  const chosen = invoice || sorted[0]?.id || '';
  const pick = sorted.find((i) => i.id === chosen);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const otherCurrency = pick && pick.currency !== currency && instalment !== '';

  const save = async () => {
    if (!chosen) return;
    setBusy(true);
    const p = await linkInvoice(chosen, projectId, instalment || null);
    setBusy(false);
    if (p) setError(p); else onLinked();
  };

  return (
    <Dialog open onClose={onClose} title={t('Link a Számlázz.hu invoice')}
            description={t('Its payments then appear in this schedule with the day they arrived, and the client sees the invoice with its PDF.')}
            footer={<>
              <Button size="sm" onClick={onClose}>{t('Cancel')}</Button>
              <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy || !chosen || Boolean(otherCurrency)}>{t('Link invoice')}</Button>
            </>}>
      <div className="grid gap-3" data-link-invoice>
        <Field id="li-instalment" label={t('Instalment')}>
          <Select id="li-instalment" className="w-full py-2.5 text-sm" value={instalment} onChange={(e) => { setInstalment(e.target.value); setInvoice(''); }}>
            {instalments.map((i) => <option key={i.id} value={i.id}>{i.label} — {money(i.amount, currency)}</option>)}
            <option value="">{t('None — the project only (no payment is carried over)')}</option>
          </Select>
        </Field>
        {sorted.length === 0 ? (
          <p className="t-note">{t('No free invoice: every invoice read from Számlázz.hu is already linked, or none is read yet.')}</p>
        ) : (
          <Field id="li-invoice" label={t('Invoice')}>
            <Select id="li-invoice" className="w-full py-2.5 text-sm" value={chosen} onChange={(e) => setInvoice(e.target.value)} data-autofocus>
              {sorted.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.number} · {i.buyer_name} · {money(i.gross, i.currency)} · {shortDate(i.issued_on)}
                  {target && Math.abs(i.gross - target.amount) < 0.5 ? ` · ${t('amount matches')}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {otherCurrency && <p role="alert" className="text-xs text-danger">{t('The invoice and the project are in different currencies.')}</p>}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
