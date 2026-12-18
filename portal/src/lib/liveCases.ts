import { useEffect, useState } from 'react';

/**
 * WHAT IS ON THE LIVE WORK PAGE RIGHT NOW (2026-12-18).
 *
 * The owner: "látszódjon, hogy most mik vannak fenn, milyen fotókkal, logóval,
 * címmel". The case studies are static pages of the website, not database rows,
 * so the Portal reads the published pages themselves — /munkaink.html for the
 * cards in their order, /index.html for the client logo strip, and each case
 * page for the title and description search engines see. Same origin, nothing
 * stored, nothing to keep in step by hand: what this shows is what is up.
 *
 * Everything read is text or a path: text is rendered as text, and an image or
 * a link is kept only when it is a path on this site (`/assets/…`, `/munka-…`).
 */

export interface LiveCase {
  position: number;
  /** As the work page links it: `/munka-…` live, `/munka-….html` in the source. */
  path: string;
  /** `/munka-…`: the address the live site answers at. */
  clean: string;
  client: string;
  industry: string | null;
  title: string;
  lead: string;
  tags: string[];
  photo: { src: string; alt: string } | null;
  logo: { src: string; alt: string } | null;
  /** From the case page itself: what a search result shows. */
  seo: { title: string; description: string } | null;
}

export interface LiveLogo { src: string; alt: string; hasCase: boolean }

export type LiveState = 'loading' | 'ready' | 'error';

const asset = (v: string | null) => (v && /^\/assets\/[\w./-]+$/.test(v) ? v : null);
// The source writes `/munka-x.html`; the live site serves the same page at `/munka-x` and rewrites its links so.
const casePath = (v: string | null) => (v && /^\/munka-[a-z0-9-]+(\.html)?$/.test(v) ? v : null);
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const key = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

async function page(path: string): Promise<Document> {
  const res = await fetch(path, { cache: 'no-store', credentials: 'omit' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return new DOMParser().parseFromString(await res.text(), 'text/html');
}

/** The client logo strip of the home page. */
export function parseLogos(doc: Document): { src: string; alt: string }[] {
  const seen = new Set<string>();
  const out: { src: string; alt: string }[] = [];
  for (const img of doc.querySelectorAll('img')) {
    const src = asset(img.getAttribute('src'));
    if (!src || !/\/logo-[\w-]+\.(png|webp|jpe?g|svg)$/.test(src) || /stratos/i.test(src) || seen.has(src)) continue;
    seen.add(src);
    out.push({ src, alt: (img.getAttribute('alt') ?? '').trim() });
  }
  return out;
}

/** The cards of the work page, in their order. */
export function parseWorkPage(doc: Document, logos: { src: string; alt: string }[]): Omit<LiveCase, 'seo'>[] {
  const out: Omit<LiveCase, 'seo'>[] = [];
  for (const a of doc.querySelectorAll('a.flag')) {
    const path = casePath(a.getAttribute('href'));
    if (!path) continue;
    const [client, industry] = text(a.querySelector('.case__k')).split(' · ');
    const img = a.querySelector('.flag__media img');
    const src = asset(img?.getAttribute('src') ?? null);
    // The logo whose name the client's name starts with ("Rapidkert Kft." ↔ "Rapidkert").
    const name = key(client ?? '');
    const logo = logos.find((l) => { const k = key(l.alt); return k.length > 2 && (name.startsWith(k) || k.startsWith(name)); }) ?? null;
    out.push({
      position: out.length + 1,
      path,
      clean: path.replace(/\.html$/, ''),
      client: client ?? '',
      industry: industry ?? null,
      title: text(a.querySelector('h3')),
      lead: text(a.querySelector('.flag__body p')),
      tags: [...a.querySelectorAll('.case__meta > span')].map((s) => text(s)).filter(Boolean),
      photo: src ? { src, alt: (img?.getAttribute('alt') ?? '').trim() } : null,
      logo,
    });
  }
  return out;
}

function parseSeo(doc: Document) {
  const title = text(doc.querySelector('title'));
  const description = (doc.querySelector('meta[name="description"]')?.getAttribute('content') ?? '').trim();
  return title || description ? { title, description } : null;
}

export function useLiveCases(reloadToken: number) {
  const [state, setState] = useState<LiveState>('loading');
  const [cases, setCases] = useState<LiveCase[]>([]);
  const [logos, setLogos] = useState<LiveLogo[]>([]);
  const [readAt, setReadAt] = useState<Date | null>(null);

  useEffect(() => {
    let live = true;
    setState('loading');
    (async () => {
      const [work, home] = await Promise.all([page('/munkaink.html'), page('/index.html')]);
      const strip = parseLogos(home);
      const cards = parseWorkPage(work, strip);
      // A case page that cannot be read still shows its card, without the search snippet.
      const seo = await Promise.all(cards.map((c) => page(c.path).then(parseSeo, () => null)));
      if (!live) return;
      setCases(cards.map((c, i) => ({ ...c, seo: seo[i] })));
      setLogos(strip.map((l) => ({ ...l, hasCase: cards.some((c) => c.logo?.src === l.src) })));
      setReadAt(new Date());
      setState('ready');
    })().catch((e: unknown) => {
      console.error('[live cases]', e instanceof Error ? e.message : e);
      if (live) setState('error');
    });
    return () => { live = false; };
  }, [reloadToken]);

  return { state, cases, logos, readAt };
}
