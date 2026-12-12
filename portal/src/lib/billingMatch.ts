// =============================================================================
// Which invoice belongs to which instalment — SUGGESTIONS, never links
// (supabase/BILLING.md, 3. pont: „Párosítási javaslatok").
//
// NO IMPORTS, like billingStats.ts: tests/billing-match.spec.ts runs it directly.
//
// Linking stays the owner's act (a link shows the invoice to the client and
// puts its payments into the project's schedule, which the team sees). This
// only proposes pairs, each with the reason it was proposed, so that many old
// invoices need a yes each instead of a search each.
//
// HOW A PAIR IS FOUND
// -------------------
// 1. WHOSE the invoice is. The clients (organizations) hold no tax number, so:
//      tax   an invoice with the same buyer tax number is already linked to a
//            project of this client — the owner said so once;
//      name  the buyer's name and the client's name are the same once case,
//            accents, punctuation and the legal form (Kft., Bt., e.v. …) are
//            set aside;
//      part  one name is the other plus a few words.
//    Two clients fitting by name is nobody: no guess is made.
// 2. WHICH instalment. Of that client's projects (not Impact, not in the
//    Trash, same currency): an instalment with no invoice on it and EXACTLY
//    the invoice's gross amount.
//
// `sure`   client by tax or name, and one invoice for one instalment.
// `check`  anything weaker: the name only partly fits, several invoices and
//          instalments of the same amount (paired in date order), or the
//          client is not known at all and the amount exists once in the whole
//          schedule (`amount`).
//
// An instalment the owner already recorded a payment on BY HAND is flagged
// (`manualPaid`): linking the invoice to it would put the same money into the
// schedule twice, so the screen links such an invoice to the project only.
// =============================================================================

export interface MatchInvoice {
  id: string; number: string; kind: string; issued_on: string; currency: string; gross: number;
  cancelled: boolean; test: boolean; buyer_name: string; buyer_tax_number: string | null;
  project_id: string | null; instalment_id?: string | null;
}
export interface MatchProject { id: string; name: string; currency: string; program: string | null; archived_at: string | null; organization_id: string | null; organization_name: string | null }
export interface MatchInstalment { id: string; project_id: string; label: string; amount: number; due_on: string | null }
/** A payment recorded in the schedule by hand (not mirrored from Számlázz.hu). */
export interface MatchManualPayment { instalment_id: string; amount: number }

export type MatchWhy = 'tax' | 'name' | 'part' | 'amount';
export interface Suggestion {
  invoice_id: string; instalment_id: string; project_id: string;
  confidence: 'sure' | 'check'; why: MatchWhy;
  /** More than one invoice or instalment of this amount for this client: paired in date order. */
  several: boolean;
  /** What is already recorded by hand on the instalment (0 when nothing). */
  manualPaid: number;
}
export interface MatchResult { suggestions: Suggestion[]; /** Free invoices nothing was proposed for. */ unmatched: number }

const LINKABLE = ['invoice', 'advance', 'final', 'corrective'];
// Legal forms, long and short; matched as whole words after normalising.
const FORMS = [
  'korlatolt felelossegu tarsasag', 'beteti tarsasag', 'zartkoruen mukodo reszvenytarsasag', 'nyilvanosan mukodo reszvenytarsasag',
  'kozkereseti tarsasag', 'egyeni vallalkozo', 'egyeni ceg', 'kft', 'bt', 'zrt', 'nyrt', 'kkt', 'rt', 'ev', 'e v', 'ec', 'e c',
  'gmbh', 'ltd', 'llc', 'inc', 'sro', 's r o', 'srl',
];
const FORM_RE = new RegExp(`\\b(${FORMS.join('|')})\\b`, 'g');

/** A name for comparing: lower case, no accents, no punctuation, no legal form. */
export function plainName(name: string | null | undefined): string {
  const s = (name ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return s.replace(FORM_RE, ' ').replace(/\s+/g, ' ').trim();
}

/** `a` is `b` plus a few words (or the reverse), on word boundaries — and the shared part is long enough to mean something. */
function partOf(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 5 || short === long) return false;
  return (` ${long} `).includes(` ${short} `);
}

const cents = (v: number) => Math.round(v * 100);
const byDate = (a: string | null, b: string | null) => (a ?? '9999').localeCompare(b ?? '9999');

export function suggestLinks(input: {
  invoices: MatchInvoice[]; projects: MatchProject[]; instalments: MatchInstalment[]; manualPayments?: MatchManualPayment[];
  /** Invoice ids the owner said "not this" to: nothing is proposed for them again. */
  dismissed?: string[];
}): MatchResult {
  const projects = new Map(input.projects.map((p) => [p.id, p]));
  const real = input.invoices.filter((i) => LINKABLE.includes(i.kind) && !i.cancelled && !i.test);
  const dismissed = new Set(input.dismissed ?? []);
  const free = real.filter((i) => !i.project_id && !dismissed.has(i.id));

  // What the owner has linked so far teaches whose a tax number is.
  const orgOfTax = new Map<string, string | null>();
  for (const i of real) {
    const org = i.project_id ? projects.get(i.project_id)?.organization_id : null;
    if (!org || !i.buyer_tax_number) continue;
    // Two clients under one tax number is nobody.
    orgOfTax.set(i.buyer_tax_number, orgOfTax.has(i.buyer_tax_number) && orgOfTax.get(i.buyer_tax_number) !== org ? null : org);
  }

  const orgNames = new Map<string, string>();
  for (const p of input.projects) if (p.organization_id && p.organization_name) orgNames.set(p.organization_id, plainName(p.organization_name));
  const whose = (i: MatchInvoice): { org: string; why: 'tax' | 'name' | 'part' } | null => {
    const taught = i.buyer_tax_number ? orgOfTax.get(i.buyer_tax_number) : undefined;
    if (taught) return { org: taught, why: 'tax' };
    const name = plainName(i.buyer_name);
    if (!name) return null;
    const same = [...orgNames].filter(([, n]) => n === name);
    if (same.length === 1) return { org: same[0][0], why: 'name' };
    if (same.length > 1) return null;
    const part = [...orgNames].filter(([, n]) => n && partOf(n, name));
    return part.length === 1 ? { org: part[0][0], why: 'part' } : null;
  };

  // The instalments an invoice may still go to.
  const taken = new Set(real.map((i) => i.instalment_id).filter(Boolean) as string[]);
  const manual = new Map<string, number>();
  for (const m of input.manualPayments ?? []) manual.set(m.instalment_id, (manual.get(m.instalment_id) ?? 0) + m.amount);
  const open = input.instalments.filter((x) => {
    const p = projects.get(x.project_id);
    return p && !p.archived_at && p.program !== 'impact' && !taken.has(x.id);
  });

  const suggestions: Suggestion[] = [];
  const used = new Set<string>();
  const propose = (i: MatchInvoice, x: MatchInstalment, confidence: 'sure' | 'check', why: MatchWhy, several: boolean) => {
    used.add(x.id);
    suggestions.push({ invoice_id: i.id, instalment_id: x.id, project_id: x.project_id, confidence, why, several, manualPaid: Math.round((manual.get(x.id) ?? 0) * 100) / 100 });
  };

  // 1. The invoices whose client is known: by client, currency and amount.
  const unknown: MatchInvoice[] = [];
  const groups = new Map<string, { why: 'tax' | 'name' | 'part'; invoices: MatchInvoice[] }>();
  for (const i of free) {
    const w = whose(i);
    if (!w) { unknown.push(i); continue; }
    const key = `${w.org}|${i.currency}|${cents(i.gross)}`;
    const g = groups.get(key) ?? { why: w.why, invoices: [] };
    // A group is only as sure as its weakest member.
    if (w.why === 'part') g.why = 'part';
    g.invoices.push(i);
    groups.set(key, g);
  }
  for (const [key, g] of groups) {
    const [org, currency, amount] = key.split('|');
    const fits = open.filter((x) => !used.has(x.id) && cents(x.amount) === Number(amount)
      && projects.get(x.project_id)!.organization_id === org && projects.get(x.project_id)!.currency === currency)
      .sort((a, b) => byDate(a.due_on, b.due_on) || a.id.localeCompare(b.id));
    const invoices = [...g.invoices].sort((a, b) => byDate(a.issued_on, b.issued_on) || a.number.localeCompare(b.number));
    const several = fits.length > 1 || invoices.length > 1;
    invoices.slice(0, fits.length).forEach((i, n) => propose(i, fits[n], !several && g.why !== 'part' ? 'sure' : 'check', g.why, several));
  }

  // 2. The rest: an amount that exists once among the free invoices and once in the whole schedule.
  const countOf = (list: { currency: string; cents: number }[]) => {
    const m = new Map<string, number>();
    for (const e of list) m.set(`${e.currency}|${e.cents}`, (m.get(`${e.currency}|${e.cents}`) ?? 0) + 1);
    return m;
  };
  const stillOpen = open.filter((x) => !used.has(x.id));
  const invoiceCount = countOf(free.map((i) => ({ currency: i.currency, cents: cents(i.gross) })));
  const instalmentCount = countOf(open.map((x) => ({ currency: projects.get(x.project_id)!.currency, cents: cents(x.amount) })));
  for (const i of unknown) {
    const key = `${i.currency}|${cents(i.gross)}`;
    if (invoiceCount.get(key) !== 1 || instalmentCount.get(key) !== 1) continue;
    const x = stillOpen.find((s) => !used.has(s.id) && cents(s.amount) === cents(i.gross) && projects.get(s.project_id)!.currency === i.currency);
    if (x) propose(i, x, 'check', 'amount', false);
  }

  const proposed = new Set(suggestions.map((s) => s.invoice_id));
  const order = new Map(free.map((i) => [i.id, i.issued_on]));
  suggestions.sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'sure' ? -1 : 1)
    || (order.get(b.invoice_id) ?? '').localeCompare(order.get(a.invoice_id) ?? '') || a.invoice_id.localeCompare(b.invoice_id));
  return { suggestions, unmatched: free.filter((i) => !proposed.has(i.id)).length };
}
