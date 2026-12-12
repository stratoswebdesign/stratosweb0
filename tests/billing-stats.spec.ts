import { test, expect } from '@playwright/test';
import {
  buyerKey, buyers, counts, currenciesOf, daysBetween, habits, headline, monthly, payTiming, unpaid, yearsOf,
  type LedgerInvoice,
} from '../portal/src/lib/billingStats';

/** The invoicing dashboard's arithmetic (portal/src/lib/billingStats.ts, BILLING.md phase 3). */

let n = 0;
const inv = (over: Partial<LedgerInvoice> & { pay?: [string, number][] }): LedgerInvoice => {
  n += 1;
  const { pay = [], ...rest } = over;
  const gross = rest.gross ?? 100000;
  const paid = pay.reduce((s, [, a]) => s + a, 0);
  let run = 0;
  const paid_on = pay.find(([, a]) => (run += a) >= gross)?.[0] ?? null;
  const base: LedgerInvoice = {
    id: `i${n}`, issuer_id: 'iss', number: `E-STR-2026-${n}`, kind: 'invoice', issued_on: '2026-03-02', fulfilled_on: null, due_on: '2026-03-10',
    currency: 'HUF', net: gross, gross, paid, paid_on, cancelled: false, test: false, buyer_name: 'Kiss Kft.', buyer_tax_number: '12345678-2-41',
    project_id: null, payment_method: 'átutalás', billing_state: paid_on ? 'paid' : paid > 0 ? 'partial' : 'open',
    payments: pay.map(([d, a]) => ({ paid_on: d, amount: a, method: null })),
  };
  return { ...base, ...rest };
};

const LEDGER: LedgerInvoice[] = [
  // Kiss: paid in three days; a second paid five days late, in the next month; one still open and overdue.
  inv({ issued_on: '2026-01-10', due_on: '2026-01-18', gross: 200000, pay: [['2026-01-13', 200000]] }),
  inv({ issued_on: '2026-02-20', due_on: '2026-02-28', gross: 300000, pay: [['2026-02-25', 100000], ['2026-03-05', 200000]] }),
  inv({ issued_on: '2026-05-01', due_on: '2026-05-09', gross: 150000, billing_state: 'overdue' }),
  // Nagy, by name only, two spellings; one part-paid.
  inv({ issued_on: '2026-02-03', due_on: '2026-02-11', gross: 500000, buyer_name: 'Nagy  Bt.', buyer_tax_number: null, pay: [['2026-02-11', 500000]] }),
  inv({ issued_on: '2026-06-01', due_on: '2099-01-01', gross: 100000, buyer_name: 'nagy bt', buyer_tax_number: null, pay: [['2026-06-03', 40000]] }),
  // Last year, for the comparison: one before the cut, one after it.
  inv({ issued_on: '2025-03-01', due_on: '2025-03-09', gross: 400000, pay: [['2025-03-08', 400000]] }),
  inv({ issued_on: '2025-11-20', due_on: '2025-11-28', gross: 900000, pay: [['2026-01-05', 900000]] }),
  // What does not count: a reversed pair, a pro forma, a test invoice, another currency.
  inv({ issued_on: '2026-04-01', gross: 700000, cancelled: true, billing_state: 'cancelled' }),
  inv({ issued_on: '2026-04-02', gross: -700000, kind: 'storno', billing_state: 'cancelled' }),
  inv({ issued_on: '2026-04-03', gross: 250000, kind: 'proforma', billing_state: 'document' }),
  inv({ issued_on: '2026-04-04', gross: 111111, test: true }),
  inv({ issued_on: '2026-04-05', gross: 1000, net: 800, currency: 'EUR', buyer_name: 'Wien GmbH', buyer_tax_number: null, pay: [['2026-04-06', 1000]] }),
  // A corrective invoice counts with its sign.
  inv({ issued_on: '2026-02-21', gross: -50000, kind: 'corrective', billing_state: 'settled' }),
];
const TODAY = '2026-06-15';

test('what counts: invoices and correctives; not reversed pairs, pro formas or test invoices', () => {
  expect(LEDGER.filter(counts).length).toBe(9);
  expect(currenciesOf(LEDGER)).toEqual(['HUF', 'EUR']);
  expect(yearsOf(LEDGER, 'HUF')).toEqual([2026, 2025]);
  expect(daysBetween('2026-02-25', '2026-03-05')).toBe(8);
  expect(daysBetween('2026-03-29', '2026-03-30')).toBe(1); // across the clock change
});

test('per month: invoiced by issue date, collected by the day each payment arrived', () => {
  const m = monthly(LEDGER, 2026, 'HUF', 'gross');
  expect(m.map((r) => r.month)[0]).toBe('2026-01');
  expect(m.map((r) => r.invoiced)).toEqual([200000, 750000, 0, 0, 150000, 100000, 0, 0, 0, 0, 0, 0]);
  expect(m.map((r) => r.count)).toEqual([1, 3, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0]);
  // January also holds last November's invoice, paid in January.
  expect(m.map((r) => r.collected)).toEqual([1100000, 600000, 200000, 0, 0, 40000, 0, 0, 0, 0, 0, 0]);
  // Another currency is another report; an issuer inside VAT reads net.
  expect(monthly(LEDGER, 2026, 'EUR', 'net')[3]).toEqual({ month: '2026-04', count: 1, invoiced: 800, collected: 1000 });
});

test('headline: the year, the same stretch of last year, what is owed now', () => {
  const h = headline(LEDGER, 2026, 'HUF', 'gross', TODAY);
  expect(h.invoiced).toBe(1200000);
  expect(h.count).toBe(6);
  expect(h.collected).toBe(1940000);
  expect(h.invoicedBefore).toBe(400000); // to 15 June 2025 only
  expect([h.outstanding, h.outstandingCount]).toEqual([210000, 2]);
  expect([h.overdue, h.overdueCount]).toEqual([150000, 1]);
  expect(h.avgDays).toBeCloseTo((3 + 13 + 8) / 3);
  // A finished year compares with the whole year before; what is owed is still as of now.
  const last = headline(LEDGER, 2025, 'HUF', 'gross', TODAY);
  expect([last.invoiced, last.invoicedBefore, last.outstanding]).toEqual([1300000, 0, 210000]);
});

test('buyers: one client under every spelling, the largest first, with share and what they owe', () => {
  expect(buyerKey({ buyer_name: 'Nagy  Bt.', buyer_tax_number: null })).toBe(buyerKey({ buyer_name: 'nagy bt', buyer_tax_number: '' }));
  expect(buyerKey({ buyer_name: 'A', buyer_tax_number: '12345678-2-41' })).toBe(buyerKey({ buyer_name: 'B', buyer_tax_number: '12345678241' }));
  const b = buyers(LEDGER, 2026, 'HUF', 'gross');
  expect(b.map((r) => [r.name, r.invoiced, r.count])).toEqual([['Kiss Kft.', 600000, 4], ['nagy bt', 600000, 2]]);
  expect(b[0].share).toBeCloseTo(0.5);
  expect(b.map((r) => r.outstanding)).toEqual([150000, 60000]);
  expect(b[0].avgDays).toBeCloseTo((3 + 13) / 2);
  expect([b[0].paidCount, b[0].lateCount]).toEqual([2, 1]);
  // Every year: last year's invoices join.
  expect(buyers(LEDGER, null, 'HUF', 'gross')[0]).toMatchObject({ name: 'Kiss Kft.', invoiced: 1900000, count: 6 });
});

test('habits: how fast, how punctually, on which day of the month', () => {
  const h = habits(LEDGER, 2026, 'HUF');
  expect(h.paidCount).toBe(3);
  expect(h.medianDays).toBe(8);
  expect([h.onTime, h.late]).toEqual([2, 1]);
  expect(h.avgLateDays).toBe(5);
  expect([h.byDay[12], h.byDay[4], h.byDay[10]]).toEqual([1, 1, 1]); // the 13th, the 5th, the 11th
  expect(h.byDay.reduce((a, x) => a + x, 0)).toBe(3);
  expect(habits([], null, 'HUF')).toMatchObject({ paidCount: 0, avgDays: null, medianDays: null });
});

test('unpaid: the longest overdue first; timing per invoice', () => {
  const u = unpaid(LEDGER, 'HUF', TODAY);
  expect(u.map((r) => [r.owed, r.daysOverdue])).toEqual([[150000, 37], [60000, daysBetween('2099-01-01', TODAY)]]);
  expect(payTiming(LEDGER[1])).toEqual({ days: 13, late: 5 });
  expect(payTiming(LEDGER[0])).toEqual({ days: 3, late: -5 });
  expect(payTiming(LEDGER[2])).toBeNull();
});
