import { test, expect } from '@playwright/test';
import { plainName, suggestLinks, type MatchInstalment, type MatchInvoice, type MatchProject } from '../portal/src/lib/billingMatch';

/** Which invoice belongs to which instalment — suggestions only (portal/src/lib/billingMatch.ts). */

let n = 0;
const inv = (over: Partial<MatchInvoice>): MatchInvoice => {
  n += 1;
  return { id: `i${n}`, number: `LA-2026-${n}`, kind: 'invoice', issued_on: '2026-03-02', currency: 'HUF', gross: 100000, cancelled: false, test: false,
    buyer_name: 'Kiss Kft.', buyer_tax_number: '11111111-2-41', project_id: null, instalment_id: null, ...over };
};
const project = (id: string, org: string, name: string, over: Partial<MatchProject> = {}): MatchProject =>
  ({ id, name: `${name} weboldal`, currency: 'HUF', program: 'standard', archived_at: null, organization_id: org, organization_name: name, ...over });
const part = (id: string, project_id: string, amount: number, due_on: string | null = null): MatchInstalment => ({ id, project_id, label: id, amount, due_on });

const PROJECTS = [project('p-kiss', 'o-kiss', 'Kiss Kft.'), project('p-nagy', 'o-nagy', 'Nagy és Társa Bt.'), project('p-selyem', 'o-selyem', 'Selyemgubó')];

test('a name is compared without case, accents, punctuation and legal form', () => {
  expect(plainName('  KISS  Kft. ')).toBe('kiss');
  expect(plainName('Nagy és Társa Betéti Társaság')).toBe(plainName('Nagy es Tarsa Bt'));
  expect(plainName('Lukács Artúr e.v.')).toBe('lukacs artur');
  expect(plainName('Lukács Artúr egyéni vállalkozó')).toBe('lukacs artur');
  // A word that only contains a legal form keeps it.
  expect(plainName('Evező Kft.')).toBe('evezo');
  expect(plainName('Selyemgubó Szociális Szövetkezet')).toBe('selyemgubo szocialis szovetkezet');
  expect(plainName(null)).toBe('');
});

test('the same name and exactly the instalment\'s amount: one sure pair', () => {
  const a = inv({ gross: 250000 });
  const r = suggestLinks({ invoices: [a], projects: PROJECTS, instalments: [part('x1', 'p-kiss', 250000), part('x2', 'p-kiss', 400000), part('x3', 'p-nagy', 250000)] });
  expect(r).toEqual({ unmatched: 0, suggestions: [{ invoice_id: a.id, instalment_id: 'x1', project_id: 'p-kiss', confidence: 'sure', why: 'name', several: false, manualPaid: 0 }] });
});

test('no instalment of that amount for the client: nothing is proposed, and it is counted', () => {
  const r = suggestLinks({ invoices: [inv({ gross: 250001 })], projects: PROJECTS, instalments: [part('x1', 'p-kiss', 250000), part('x3', 'p-nagy', 250001)] });
  expect(r).toEqual({ suggestions: [], unmatched: 1 });
});

test('a tax number already linked once says whose the next invoice is, whatever the name', () => {
  const old = inv({ buyer_name: 'KISS Kereskedelmi Korlátolt Felelősségű Társaság', buyer_tax_number: '22222222-2-41', project_id: 'p-nagy', instalment_id: 'taken' });
  const next = inv({ buyer_name: 'Egészen Más Név', buyer_tax_number: '22222222-2-41', gross: 90000 });
  const r = suggestLinks({ invoices: [old, next], projects: PROJECTS, instalments: [part('taken', 'p-nagy', 100000), part('x', 'p-nagy', 90000)] });
  expect(r.suggestions).toEqual([{ invoice_id: next.id, instalment_id: 'x', project_id: 'p-nagy', confidence: 'sure', why: 'tax', several: false, manualPaid: 0 }]);
});

test('a tax number linked to two different clients teaches nothing', () => {
  const a = inv({ buyer_name: 'X', buyer_tax_number: '3', project_id: 'p-kiss' });
  const b = inv({ buyer_name: 'X', buyer_tax_number: '3', project_id: 'p-nagy' });
  const c = inv({ buyer_name: 'Ismeretlen Zrt.', buyer_tax_number: '3', gross: 70000 });
  const r = suggestLinks({ invoices: [a, b, c], projects: PROJECTS, instalments: [part('x', 'p-kiss', 70000), part('y', 'p-nagy', 70000)] });
  expect(r).toEqual({ suggestions: [], unmatched: 1 });
});

test('a name that only partly fits is proposed to be checked, never as sure', () => {
  const a = inv({ buyer_name: 'Selyemgubó Szociális Szövetkezet', buyer_tax_number: '44444444-1-13', gross: 180000 });
  const r = suggestLinks({ invoices: [a], projects: PROJECTS, instalments: [part('x', 'p-selyem', 180000)] });
  expect(r.suggestions).toMatchObject([{ invoice_id: a.id, instalment_id: 'x', confidence: 'check', why: 'part' }]);
  // Too short a shared part is no reason at all.
  const short = suggestLinks({ invoices: [inv({ buyer_name: 'Nagy Bt.', gross: 55000 }), inv({ gross: 1 })], projects: PROJECTS, instalments: [part('y', 'p-nagy', 55000), part('z', 'p-kiss', 55000)] });
  expect(short.suggestions).toEqual([]);
});

test('two clients with the same name: no guess', () => {
  const twins = [project('p1', 'o1', 'Kiss Kft.'), project('p2', 'o2', 'KISS KFT')];
  const r = suggestLinks({ invoices: [inv({ gross: 60000 })], projects: twins, instalments: [part('x', 'p1', 60000), part('y', 'p2', 60000)] });
  expect(r).toEqual({ suggestions: [], unmatched: 1 });
});

test('several invoices and instalments of one amount are paired in date order, to be checked', () => {
  const jan = inv({ issued_on: '2026-01-10', gross: 120000 });
  const mar = inv({ issued_on: '2026-03-10', gross: 120000 });
  const may = inv({ issued_on: '2026-05-10', gross: 120000 });
  const r = suggestLinks({ invoices: [may, jan, mar], projects: PROJECTS, instalments: [part('late', 'p-kiss', 120000, '2026-03-15'), part('early', 'p-kiss', 120000, '2026-01-15')] });
  expect(r.unmatched).toBe(1);
  expect(r.suggestions.map((s) => [s.invoice_id, s.instalment_id, s.confidence, s.several])).toEqual([[mar.id, 'late', 'check', true], [jan.id, 'early', 'check', true]]);
});

test('what cannot be linked is not proposed: pro forma, storno, reversed, test, another currency, Impact, the Trash, a taken instalment', () => {
  const base = { gross: 100000 };
  const invoices = [
    inv({ ...base, kind: 'proforma' }), inv({ ...base, kind: 'storno' }), inv({ ...base, cancelled: true }), inv({ ...base, test: true }),
    inv({ ...base, currency: 'EUR' }),
    inv({ ...base, buyer_name: 'Nagy és Társa Bt.', buyer_tax_number: '5' }),
    inv({ ...base, buyer_name: 'Selyemgubó', buyer_tax_number: '6' }),
    inv({ ...base, number: 'LA-2025-1', project_id: 'p-kiss', instalment_id: 'x-taken' }),
    inv({ ...base, buyer_tax_number: '7' }),
  ];
  const projects = [project('p-kiss', 'o-kiss', 'Kiss Kft.'), project('p-nagy', 'o-nagy', 'Nagy és Társa Bt.', { program: 'impact' }), project('p-selyem', 'o-selyem', 'Selyemgubó', { archived_at: '2026-01-01T00:00:00Z' })];
  const r = suggestLinks({ invoices, projects, instalments: [part('x-taken', 'p-kiss', 100000), part('x-nagy', 'p-nagy', 100000), part('x-selyem', 'p-selyem', 100000)] });
  expect(r.suggestions).toEqual([]);
  // The EUR one, the two whose client's project takes none, and the last Kiss one.
  expect(r.unmatched).toBe(4);
});

test('an unknown buyer: only an amount that exists once on both sides, and only to be checked', () => {
  const a = inv({ buyer_name: 'Valaki Más', buyer_tax_number: '9', gross: 333000 });
  const once = suggestLinks({ invoices: [a], projects: PROJECTS, instalments: [part('x', 'p-nagy', 333000), part('y', 'p-kiss', 5)] });
  expect(once.suggestions).toEqual([{ invoice_id: a.id, instalment_id: 'x', project_id: 'p-nagy', confidence: 'check', why: 'amount', several: false, manualPaid: 0 }]);
  const twice = suggestLinks({ invoices: [a], projects: PROJECTS, instalments: [part('x', 'p-nagy', 333000), part('y', 'p-selyem', 333000)] });
  expect(twice.suggestions).toEqual([]);
  const twoInvoices = suggestLinks({ invoices: [a, inv({ buyer_name: 'Harmadik', buyer_tax_number: '10', gross: 333000 })], projects: PROJECTS, instalments: [part('x', 'p-nagy', 333000)] });
  expect(twoInvoices.suggestions).toEqual([]);
});

test('a payment already recorded by hand on the instalment is said; one mirrored from Számlázz.hu is not passed in at all', () => {
  const a = inv({ gross: 250000 });
  const r = suggestLinks({ invoices: [a], projects: PROJECTS, instalments: [part('x1', 'p-kiss', 250000)],
    manualPayments: [{ instalment_id: 'x1', amount: 100000 }, { instalment_id: 'x1', amount: 150000 }, { instalment_id: 'other', amount: 9 }] });
  expect(r.suggestions).toMatchObject([{ invoice_id: a.id, instalment_id: 'x1', confidence: 'sure', manualPaid: 250000 }]);
});

test('"not this": a dismissed invoice is not proposed again, and an instalment is proposed once', () => {
  const a = inv({ gross: 250000 });
  const b = inv({ gross: 250000, buyer_name: 'Valaki', buyer_tax_number: '12' });
  const instalments = [part('x1', 'p-kiss', 250000)];
  expect(suggestLinks({ invoices: [a], projects: PROJECTS, instalments, dismissed: [a.id] })).toEqual({ suggestions: [], unmatched: 0 });
  // The client's own invoice takes the instalment; the stranger's same amount gets nothing.
  const r = suggestLinks({ invoices: [a, b], projects: PROJECTS, instalments });
  expect(r.suggestions.map((s) => s.invoice_id)).toEqual([a.id]);
  expect(r.unmatched).toBe(1);
});

test('the sure ones come first, then the newest', () => {
  const old = inv({ issued_on: '2025-02-01', gross: 10 });
  const fresh = inv({ issued_on: '2026-11-01', gross: 20 });
  const weak = inv({ issued_on: '2026-12-01', buyer_name: 'Selyemgubó Nonprofit Szövetkezet', buyer_tax_number: '13', gross: 30 });
  const r = suggestLinks({ invoices: [old, weak, fresh], projects: PROJECTS, instalments: [part('a', 'p-kiss', 10), part('b', 'p-kiss', 20), part('c', 'p-selyem', 30)] });
  expect(r.suggestions.map((s) => s.invoice_id)).toEqual([fresh.id, old.id, weak.id]);
});
