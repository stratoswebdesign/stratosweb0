import type { Config } from 'tailwindcss';

// =============================================================================
// The Portal's tokens.
//
// Since the 2026-12 restyle the Portal wears the public site's look: its paper
// and its dark band (assets/css/system.css), its rounded surfaces, its ink
// button, Aboreto for names and Archivo for everything else. What stays the
// Portal's own is density — a working screen holds more per square inch than a
// marketing page — and the three-surface rule below.
//
// THREE SURFACES, AND ONLY THREE
// ------------------------------
//   ink    level 0   the page. Flat, no gradient.
//   deck   level 1   a section. Where a meaningful group of data lives.
//   flare  level 2   an interaction. Hover, selection, an input, an active row.
//
// A section can hold data WITHOUT every figure inside it becoming another card,
// and that is the whole point of stopping at three: when there is nowhere
// further to nest, nesting stops.
// =============================================================================

const v = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Every colour is a CSS variable (styles.css), so one set of class names
      // serves both themes. Triplets, not hex, so `/40`-style opacity works.
      colors: {
        void: '#000000',

        /** Level 0 — the page. The site's paper, or its dark band. */
        ink: v('ink'),
        /** Level 1 — a section. Two points of light above the page, no more. */
        deck: v('deck'),
        /** Level 1, raised. The executive strip and the command bar only. */
        panel: v('panel'),
        /** Level 2 — interaction. Hover, selected, focused, active row. */
        flare: 'rgb(var(--c-fg) / 0.055)',
        /** An input's well: darker than its section in dark, white in light. */
        field: 'var(--c-field)',

        // Two hairlines, not one. `hair` bounds a section; `hairline` separates
        // rows and cells INSIDE one. A table drawn entirely in `hair` reads as
        // twenty stacked boxes rather than as one table.
        hair: 'rgb(var(--c-fg) / var(--a-hair))',
        hairline: 'rgb(var(--c-fg) / var(--a-hairline))',

        /** The brand yellow as a FILL. Yellow in both themes. */
        signal: v('signal'),
        /** A state mark that must be seen on paper too: yellow in dark, amber in light. */
        warn: v('signal-ink'),
        /** A quantity (a bar, a meter, a chart): ink on paper, the signal on dark. */
        data: v('data'),
        chrome: v('chrome'),
        paper: v('paper'),
        haze: v('haze'),
        danger: v('danger'),
        good: v('good'),
      },
      // The brand yellow cannot be read as text or a line on a light page, so
      // text, borders, outlines and accents use `--c-signal-ink`: the same
      // yellow in dark, a deep amber in light.
      textColor: { signal: v('signal-ink') },
      borderColor: { signal: v('signal-ink') },
      outlineColor: { signal: v('data') },
      accentColor: { signal: v('data') },

      // Aboreto and JetBrains Mono are self-hosted and are actually loaded —
      // see the note in index.html. `Instrument Sans` was replaced by Archivo,
      // the site's own body face, for one reason: nothing could ever serve
      // Instrument Sans here. It came only from the Google Fonts link the CSP
      // blocks, so in production that stack always resolved to `system-ui`.
      //
      // Aboreto is the display face, as on the site: the wordmark (`font-mark`)
      // and, through `.t-page` and `.t-head` only, the names of screens and
      // sections. JetBrains Mono is left for code, keys and pasted addresses.
      fontFamily: {
        mark: ['Aboreto', 'serif'],
        body: ['Archivo', 'system-ui', 'sans-serif'],
        data: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },

      // The site's rounded language, two values: 10px on anything you can
      // press (its --r-xs), 18px on anything that contains something else.
      borderRadius: {
        none: '0',
        sm: '10px',
        DEFAULT: '18px',
        lg: '18px',
      },

      // One shadow, and it is nearly invisible. Depth here comes from the three
      // surfaces above; a drop shadow on every panel is how a dense screen turns
      // into a pile of floating rectangles.
      boxShadow: {
        panel: 'inset 0 1px 0 var(--c-top)',
        // The site's floating header: the one thing that lifts off the page.
        lift: '0 8px 28px -14px rgb(0 0 0 / 0.28)',
      },
    },
  },
  plugins: [],
} satisfies Config;
