// =============================================================================
// The invoicing dashboard's arithmetic (supabase/BILLING.md, phase 3).
//
// NO IMPORTS, like money.ts: tests/billing-stats.spec.ts runs these directly.
// Everything is computed from the invoices as Számlázz.hu holds them — one
// currency at a time, never converted.
//
// WHAT COUNTS AS INVOICED
// -----------------------
// An invoice, an advance invoice, a final invoice and a corrective one. NOT a
// pro forma or a delivery note (they are not invoices), not a test invoice, and
// neither half of a reversed pair: the reversed original and its storno cancel
// each other, so both are left out rather than shown as +X in one month and −X
// in another. A corrective invoice counts with its own sign.
// =============================================================================

export interface LedgerPayment { paid_on: string; amount: number; method: string | null }

export interface LedgerInvoice {
  id: string; issuer_id: string; number: string; kind: string;
  issued_on: string; fulfilled_on: string | null; due_on: string | null;
  currency: string; net: number; gross: number; paid: number; paid_on: string | null;
  cancelled: boolean; test: boolean; buyer_name: string; buyer_tax_number: string | null;
  project_id: string | null; payment_method: string | null; billing_state: string;
  /** For the storno's e-mail (phase 4); not used by the arithmetic. */
  buyer_email?: string | null;
  /** The instalment it is linked to (phase 2); for the link suggestions. */
  instalment_id?: string | null;
  payments: LedgerPayment[];
}

/** Invoiced amounts are gross for an issuer outside VAT, net for one inside it. */
export type Basis = 'gross' | 'net';

const REVENUE_KINDS = ['invoice', 'advance', 'final', 'corrective'];

/** An invoice that counts: see the header. */
export const counts = (i: LedgerInvoice) =>
  !i.test && !i.cancelled && i.billing_state !== 'cancelled' && REVENUE_KINDS.includes(i.kind);

const UNPAID = ['open', 'partial', 'overdue'];
export const isUnpaid = (i: LedgerInvoice) => counts(i) && UNPAID.includes(i.billing_state);

/** Whole days from one calendar date to another (`YYYY-MM-DD`), b − a. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

const yearOf = (d: string) => Number(d.slice(0, 4));
const mean = (xs: number[]) => (xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : null);
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The currencies invoiced in, the most used first. */
export function currenciesOf(rows: LedgerInvoice[]): string[] {
  const n = new Map<string, number>();
  for (const i of rows) if (counts(i)) n.set(i.currency, (n.get(i.currency) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

/** The years with an invoice or a payment, the latest first. */
export function yearsOf(rows: LedgerInvoice[], currency: string): number[] {
  const ys = new Set<number>();
  for (const i of rows) {
    if (!counts(i) || i.currency !== currency) continue;
    ys.add(yearOf(i.issued_on));
    for (const p of i.payments) ys.add(yearOf(p.paid_on));
  }
  return [...ys].sort((a, b) => b - a);
}

export interface MonthRow { month: string; count: number; invoiced: number; collected: number }

/** Twelve rows: what was invoiced (by issue date) and what arrived (by payment date) in each month. */
export function monthly(rows: LedgerInvoice[], year: number, currency: string, basis: Basis): MonthRow[] {
  const out: MonthRow[] = Array.from({ length: 12 }, (_, m) => ({ month: `${year}-${String(m + 1).padStart(2, '0')}`, count: 0, invoiced: 0, collected: 0 }));
  for (const i of rows) {
    if (!counts(i) || i.currency !== currency) continue;
    if (yearOf(i.issued_on) === year) {
      const r = out[Number(i.issued_on.slice(5, 7)) - 1];
      r.count += 1;
      r.invoiced += i[basis];
    }
    for (const p of i.payments) {
      if (yearOf(p.paid_on) === year) out[Number(p.paid_on.slice(5, 7)) - 1].collected += p.amount;
    }
  }
  return out;
}

export interface Headline {
  invoiced: number; count: number; collected: number;
  /** The same stretch of the year before: to the same day for the running year, the whole year otherwise. */
  invoicedBefore: number;
  outstanding: number; outstandingCount: number; overdue: number; overdueCount: number;
  avgDays: number | null;
}

/** `today` is a `YYYY-MM-DD` in the business's time zone. Outstanding and overdue are as of now, across every year. */
export function headline(rows: LedgerInvoice[], year: number, currency: string, basis: Basis, today: string): Headline {
  const h: Headline = { invoiced: 0, count: 0, collected: 0, invoicedBefore: 0, outstanding: 0, outstandingCount: 0, overdue: 0, overdueCount: 0, avgDays: null };
  const running = yearOf(today) === year;
  const cut = `${year - 1}${today.slice(4)}`;
  const days: number[] = [];
  for (const i of rows) {
    if (!counts(i) || i.currency !== currency) continue;
    const y = yearOf(i.issued_on);
    if (y === year) {
      h.invoiced += i[basis];
      h.count += 1;
      if (i.paid_on && i.gross > 0) days.push(Math.max(0, daysBetween(i.issued_on, i.paid_on)));
    } else if (y === year - 1 && (!running || i.issued_on <= cut)) {
      h.invoicedBefore += i[basis];
    }
    for (const p of i.payments) if (yearOf(p.paid_on) === year) h.collected += p.amount;
    if (isUnpaid(i)) {
      const owed = Math.max(0, i.gross - i.paid);
      h.outstanding += owed;
      h.outstandingCount += 1;
      if (i.billing_state === 'overdue') { h.overdue += owed; h.overdueCount += 1; }
    }
  }
  h.avgDays = mean(days);
  return h;
}

/** One buyer under every spelling: the tax number when there is one, the name otherwise. */
export function buyerKey(i: Pick<LedgerInvoice, 'buyer_name' | 'buyer_tax_number'>): string {
  const tax = (i.buyer_tax_number ?? '').replace(/\D/g, '');
  if (tax.length >= 8) return `t:${tax.slice(0, 8)}`;
  return `n:${i.buyer_name.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim()}`;
}

export interface BuyerRow {
  key: string; name: string; count: number; invoiced: number; share: number;
  outstanding: number; avgDays: number | null; lateCount: number; paidCount: number; lastIssued: string;
}

/** Who was invoiced, the largest first. `year` null = every year. Outstanding is as of now. */
export function buyers(rows: LedgerInvoice[], year: number | null, currency: string, basis: Basis): BuyerRow[] {
  const map = new Map<string, BuyerRow & { days: number[] }>();
  for (const i of rows) {
    if (!counts(i) || i.currency !== currency) continue;
    if (year !== null && yearOf(i.issued_on) !== year) continue;
    const key = buyerKey(i);
    let b = map.get(key);
    if (!b) { b = { key, name: i.buyer_name, count: 0, invoiced: 0, share: 0, outstanding: 0, avgDays: null, lateCount: 0, paidCount: 0, lastIssued: '', days: [] }; map.set(key, b); }
    b.count += 1;
    b.invoiced += i[basis];
    // The name as it stands on their latest invoice.
    if (i.issued_on >= b.lastIssued) { b.lastIssued = i.issued_on; b.name = i.buyer_name; }
    if (isUnpaid(i)) b.outstanding += Math.max(0, i.gross - i.paid);
    if (i.paid_on && i.gross > 0) {
      b.paidCount += 1;
      b.days.push(Math.max(0, daysBetween(i.issued_on, i.paid_on)));
      if (i.due_on && i.paid_on > i.due_on) b.lateCount += 1;
    }
  }
  const total = [...map.values()].reduce((n, b) => n + Math.max(0, b.invoiced), 0);
  return [...map.values()]
    .map(({ days, ...b }) => ({ ...b, avgDays: mean(days), share: total > 0 ? Math.max(0, b.invoiced) / total : 0 }))
    .sort((a, b) => b.invoiced - a.invoiced || a.name.localeCompare(b.name));
}

export interface Habits {
  paidCount: number; avgDays: number | null; medianDays: number | null;
  /** Of the paid invoices that have a due date. */
  onTime: number; late: number; avgLateDays: number | null;
  /** Index 0 = the 1st of the month … 30 = the 31st: how many invoices were settled on that day. */
  byDay: number[];
}

/** How the invoices issued in `year` (null = ever) were paid: how fast, how punctually, on which day of the month. */
export function habits(rows: LedgerInvoice[], year: number | null, currency: string): Habits {
  const days: number[] = [];
  const lateBy: number[] = [];
  const byDay = Array<number>(31).fill(0);
  let onTime = 0;
  for (const i of rows) {
    if (!counts(i) || i.currency !== currency || !i.paid_on || i.gross <= 0) continue;
    if (year !== null && yearOf(i.issued_on) !== year) continue;
    days.push(Math.max(0, daysBetween(i.issued_on, i.paid_on)));
    byDay[Number(i.paid_on.slice(8, 10)) - 1] += 1;
    if (i.due_on) {
      if (i.paid_on > i.due_on) lateBy.push(daysBetween(i.due_on, i.paid_on)); else onTime += 1;
    }
  }
  return { paidCount: days.length, avgDays: mean(days), medianDays: median(days), onTime, late: lateBy.length, avgLateDays: mean(lateBy), byDay };
}

export interface UnpaidRow { invoice: LedgerInvoice; owed: number; daysOverdue: number | null }

/** What is still owed, the longest overdue first. */
export function unpaid(rows: LedgerInvoice[], currency: string, today: string): UnpaidRow[] {
  return rows
    .filter((i) => isUnpaid(i) && i.currency === currency)
    .map((i) => ({ invoice: i, owed: Math.max(0, i.gross - i.paid), daysOverdue: i.due_on ? daysBetween(i.due_on, today) : null }))
    .sort((a, b) => (b.daysOverdue ?? -1e9) - (a.daysOverdue ?? -1e9) || a.invoice.issued_on.localeCompare(b.invoice.issued_on));
}

/** Days from issue to full payment, and days past the due date (negative = early); null while unpaid. */
export function payTiming(i: LedgerInvoice): { days: number; late: number | null } | null {
  if (!i.paid_on || i.gross <= 0) return null;
  return { days: Math.max(0, daysBetween(i.issued_on, i.paid_on)), late: i.due_on ? daysBetween(i.due_on, i.paid_on) : null };
}
