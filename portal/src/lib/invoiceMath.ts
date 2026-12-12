// =============================================================================
// The amounts of an invoice line, for the form's running total
// (supabase/BILLING.md, phase 4).
//
// NO IMPORTS, like billingStats.ts: tests/szamlazz-issue.spec.ts runs this
// against the server's arithmetic (netlify/functions/szamlazz-writes.mjs →
// lineAmounts), which is the one that counts — the server computes every
// document again before it is shown for approval. The rule is the Számla
// Agent's: net = unit price × quantity, VAT = net × rate, gross = net + VAT,
// in whole forints for HUF and two decimals otherwise, half away from zero.
// =============================================================================

export interface LineAmounts { net: number; vat: number; gross: number }

const roundDiv = (n: bigint, d: bigint): bigint => {
  const a = n < BigInt(0) ? -n : n;
  const q = (a + d / BigInt(2)) / d;
  return n < BigInt(0) ? -q : q;
};

/** Unit price to 2 decimals, quantity to 4, rate in percent to 1. */
export function amounts(unitPrice: number, qty: number, rate: number, currency: string): LineAmounts {
  if (![unitPrice, qty, rate].every(Number.isFinite)) return { net: 0, vat: 0, gross: 0 };
  const digits = currency === 'HUF' ? 0 : 2;
  const raw = BigInt(Math.round(unitPrice * 100)) * BigInt(Math.round(qty * 10_000));
  const net = roundDiv(raw, BigInt(10) ** BigInt(6 - digits));
  const vat = roundDiv(net * BigInt(Math.round(rate * 10)), BigInt(1000));
  const out = (n: bigint) => Number(n) / 10 ** digits;
  return { net: out(net), vat: out(vat), gross: out(net + vat) };
}

/** The rate behind a VAT code: a number is itself, every text code (AAM, TAHK, …) is 0. */
export const rateOf = (code: string): number => (/^\d+(\.\d+)?$/.test(code) ? Number(code) : 0);

export function totals(lines: LineAmounts[], currency: string): LineAmounts {
  const f = 10 ** (currency === 'HUF' ? 0 : 2);
  const add = (k: keyof LineAmounts) => Math.round(lines.reduce((n, l) => n + l[k], 0) * f) / f;
  return { net: add('net'), vat: add('vat'), gross: add('gross') };
}

/** "6720 Szeged, Kárász u. 2." (how the ledger keeps a buyer's address) → its three parts. */
export function splitAddress(address: string | null): { zip: string; city: string; address: string } {
  const m = (address ?? '').trim().match(/^(\S+)\s+([^,]+),\s*(.+)$/);
  return m ? { zip: m[1], city: m[2].trim(), address: m[3].trim() } : { zip: '', city: '', address: (address ?? '').trim() };
}
