import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The Portal's Case studies screen reads the live work page (portal/src/lib/
 * liveCases.ts, 2026-12-18). It depends on the page's markup: a card is
 * `a.flag` with a `/munka-….html` link, a photo in `.flag__media img`, the
 * client in `.case__k`, the title in `h3`. A redesign of munkaink.html that
 * drops one of these would empty the Portal's screen without an error, so the
 * contract is held here, next to the page.
 */
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8');

test('every card on the work page still has what the Portal reads', () => {
  const html = read('munkaink.html');
  const cards = [...html.matchAll(/<a class="flag" href="(\/munka-[a-z0-9-]+\.html)"[^>]*>([\s\S]*?)<\/a>\s*(?=<a class="flag"|<\/div>)/g)];
  expect(cards.length, 'no a.flag card found').toBeGreaterThan(0);
  for (const [, href, body] of cards) {
    expect(fs.existsSync(path.join(process.cwd(), href)), `${href} does not exist`).toBe(true);
    expect(body, `${href}: photo`).toMatch(/<span class="flag__media">\s*<img src="\/assets\/[\w./-]+"/);
    expect(body, `${href}: client`).toMatch(/<span class="case__k">[^<]+<\/span>/);
    expect(body, `${href}: title`).toMatch(/<h3>[^<]+<\/h3>/);
    expect(read(href), `${href}: <title>`).toMatch(/<title>[^<]+<\/title>/);
  }
});

test('the home page logo strip is still plain /assets/img/logo-… images with a name', () => {
  const logos = [...read('index.html').matchAll(/<img src="(\/assets\/img\/logo-[\w-]+\.(?:png|webp|jpe?g|svg))" alt="([^"]*)"/g)]
    .filter((m) => !/stratos/i.test(m[1]));
  expect(logos.length).toBeGreaterThan(0);
  for (const [, src, alt] of logos) expect(alt.trim(), `${src} has no name`).not.toBe('');
});

test('the Portal reads the site with text and site paths only', () => {
  const lib = read('portal/src/lib/liveCases.ts');
  expect(lib).toContain("/^\\/assets\\/[\\w./-]+$/");
  expect(lib).toContain("/^\\/munka-[a-z0-9-]+(\\.html)?$/");
  expect(lib).not.toMatch(/innerHTML|dangerouslySetInnerHTML/);
  expect(read('portal/src/features/caseStudies/LiveCases.tsx')).not.toMatch(/dangerouslySetInnerHTML/);
});
