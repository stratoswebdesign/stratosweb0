#!/usr/bin/env python3
# =============================================================================
# The blog's covers: every post, in every language, its title in Aboreto on
# the home page's clouds (owner, 2026-12-01: the black chrome-and-yellow
# pictures clashed with the design).
#
#   assets/img/blog-<post>-<lang>.jpg      1800 × 1012, like the pictures they replace
#
#     python3 scripts/blog-covers.py                    # every post, hu en de
#     python3 scripts/blog-covers.py google-elso-oldal  # one post
#     python3 _build/make_variants.py                   # then its WebP sizes
#
# Read from the generated pages, so run it after `npm run generate`: the title
# is the post's <h1> in that language, the small line above it is the post's
# category on that language's blog index. Change a title in the sources,
# regenerate, run this again.
#
# A page names the Hungarian file; the build swaps `-hu.jpg` for its own
# language's (localize_covers in _build/build.py).
#
# The picture: the clouds from the 3200 px tile at 1:1 (at the page's own
# scale they shrink to a fine grain on a 700 px card), a window into them
# chosen per post where the middle is calm; the category in Archivo capitals, tracked; the title in Aboreto
# capitals in --c-ink, balanced over as few lines as fit; the header's
# lockup — the plane and STRATOS — small at the foot.
#
# Needs numpy and Pillow (its FreeType reads the woff2 directly).
# Deterministic: same pages in, same pictures out.
# =============================================================================
import hashlib
import html
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
W, H = 1800, 1012
LANGS = ("hu", "en", "de")

BG = (0xF3, 0xF2, 0xEE)          # --c-bg
INK = (0x14, 0x14, 0x13)         # --c-ink
INK_2 = (0x5A, 0x59, 0x54)       # --c-ink-2

ABORETO = ROOT / "assets/fonts/aboreto/aboreto-normal-latin.woff2"
ABORETO_EXT = ROOT / "assets/fonts/aboreto/aboreto-normal-latin-ext.woff2"   # ő Ő ű Ű
ARCHIVO = ROOT / "assets/fonts/archivo/archivo-normal-latin.woff2"
ARCHIVO_EXT = ROOT / "assets/fonts/archivo/archivo-normal-latin-ext.woff2"
EXT_CHARS = set("őŐűŰ→")

TITLE_BOX = (0.78 * W, 0.44 * H)   # the room the title may fill
TITLE_MAX, TITLE_MIN = 96, 50      # px
TITLE_TRACK = 0.04                 # em
LEADING = 1.12
KICK_PX, KICK_TRACK = 30, 0.16
MARK_PX = 30                       # the lockup's wordmark size


# ------------------------------------------------------------------ the posts
def text_of(fragment):
    t = re.sub(r"<br\s*/?>", " ", fragment)
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", t)).split())


def posts():
    """{post: {lang: (title, category)}} from the generated pages."""
    out = {}
    index = {lang: (ROOT / ("blog.html" if lang == "hu" else f"{lang}/blog.html")).read_text(encoding="utf-8")
             for lang in LANGS}
    for hu_page in sorted(ROOT.glob("blog-*.html")):
        if re.search(r" \d+\.html$", hu_page.name):     # iCloud duplicates
            continue
        post = hu_page.stem[len("blog-"):]
        hu_src = hu_page.read_text(encoding="utf-8")
        pages = {"hu": (hu_page, hu_src)}
        for lang in ("en", "de"):
            m = re.search(rf'hreflang="{lang}" href="[^"]*/{lang}/([^"/]+?)(?:\.html)?"', hu_src)
            if m:
                p = ROOT / lang / f"{m.group(1)}.html"
                pages[lang] = (p, p.read_text(encoding="utf-8"))
        out[post] = {}
        for lang, (path, src) in pages.items():
            title = text_of(re.search(r"<h1\b[^>]*>(.*?)</h1>", src, re.S).group(1))
            slug = path.stem
            # The category: the meta line of this post's entry on the index.
            m = re.search(rf'href="(?:/(?:{lang}/)?)?{re.escape(slug)}(?:\.html)?"[^>]*>(.*?)</a>', index[lang], re.S)
            cat = ""
            if m:
                mm = re.search(r'class="(?:idx__meta|post__meta)[^"]*"[^>]*>(.*?)</span>', m.group(1), re.S)
                if mm:
                    cat = text_of(mm.group(1)).split("·")[-1].strip()
            out[post][lang] = (title, cat)
    return out


# --------------------------------------------------------------------- type
class Face:
    """A family split over two files (latin + the latin-ext ő/ű subset)."""

    def __init__(self, main, ext, size, axes=None):
        self.main = ImageFont.truetype(str(main), size)
        self.ext = ImageFont.truetype(str(ext), size)
        if axes:
            self.main.set_variation_by_axes(axes)
            self.ext.set_variation_by_axes(axes)
        self.size = size

    def font(self, ch):
        return self.ext if ch in EXT_CHARS else self.main

    def advance(self, a, b):
        f = self.font(a)
        # Kerning between a pair only within one file.
        if b and self.font(b) is f:
            return f.getlength(a + b) - f.getlength(b)
        return f.getlength(a)

    def width(self, text, track):
        if not text:
            return 0
        return sum(self.advance(a, b) for a, b in zip(text, text[1:] + "\0")) + track * self.size * (len(text) - 1)

    def draw(self, d, x, y, text, fill, track):
        for a, b in zip(text, text[1:] + "\0"):
            d.text((x, y), a, font=self.font(a), fill=fill)
            x += self.advance(a, b if b != "\0" else "") + track * self.size


# Words a line must not end on: articles, conjunctions, short prepositions.
WEAK = {"a", "az", "egy", "és", "s", "is",
        "the", "an", "of", "to", "for", "in", "is", "and", "or", "on",
        "ein", "eine", "einen", "der", "die", "das", "und", "oder", "für", "auf", "von", "zu", "im", "in", "mit"}


def splits(words, n):
    """Every way to break words into n non-empty lines."""
    if n == 1:
        yield [words]
        return
    for j in range(1, len(words) - n + 2):
        for rest in splits(words[j:], n - 1):
            yield [words[:j]] + rest


def score(lines, widths, size):
    """Higher is better: the size the split allows, less what its breaks cost.
    No line may end on a weak word; a lone short word on a line, a ragged
    shape and a fourth line cost; a break after ?, :, a comma or a dash
    helps."""
    # Size counts in full up to 82 px; beyond it a clean break matters more.
    sc = min(size, 82) + 0.25 * max(0, size - 82)
    for line in lines[:-1]:
        end = line[-1]
        if end[-1] in "?:—" or end in ("—", "–"):
            sc += 14          # a phrase closes here, so the line may end here
            continue
        if end[-1] == ",":
            sc += 6           # a lighter pause
            continue
        last = end.lower()
        if last in WEAK or len(last) <= 1 or end.endswith("-"):
            sc -= 40
    if len(lines) > 1:
        sc -= sum(12 for l in lines if len(l) == 1 and len(l[0]) < 9)
    sc -= 14 * (1 - min(widths) / max(widths))
    sc -= {1: 0, 2: 0, 3: 6, 4: 18}[len(lines)]
    return sc


REF = 100   # widths are measured once at this size and scale with it


def fit_title(title):
    # The typographic apostrophe; capitals as the site's headings set them.
    words = title.replace("'", "\u2019").upper().split()
    ref = Face(ABORETO, ABORETO_EXT, REF)
    best = None
    for n in range(1, min(4, len(words)) + 1):
        # One line of a long title reads as a banner.
        if n == 1 and len(words) > 3:
            continue
        for lines in splits(words, n):
            widths = [ref.width(" ".join(l), TITLE_TRACK) for l in lines]
            size = min(TITLE_MAX,
                       REF * TITLE_BOX[0] / max(widths),
                       TITLE_BOX[1] / (LEADING * n))
            if size < TITLE_MIN:
                continue
            sc = score(lines, widths, size)
            if best is None or sc > best[0]:
                best = (sc, int(size) // 2 * 2, lines)
    if best is None:   # nothing fits at the smallest size: four lines anyway
        lines = max(splits(words, min(4, len(words))),
                    key=lambda ls: score(ls, [ref.width(" ".join(l), TITLE_TRACK) for l in ls], TITLE_MIN))
        best = (0, TITLE_MIN, lines)
    _, size, lines = best
    face = Face(ABORETO, ABORETO_EXT, size)
    text = [" ".join(l) for l in lines]
    # Hinting can make a line a pixel wider than its scaled width.
    while size > TITLE_MIN and max(face.width(t, TITLE_TRACK) for t in text) > TITLE_BOX[0]:
        size -= 2
        face = Face(ABORETO, ABORETO_EXT, size)
    return face, text


# -------------------------------------------------------------------- ground
_tile = None


def clouds(post):
    """The deck at the page's scale; a calm middle, a different calm per post."""
    global _tile
    if _tile is None:
        t = Image.open(ROOT / "assets/img/home-clouds.webp").convert("RGB")
        # The 3200 px tile at 1:1: puffs large enough to read as clouds on a 700 px card.
        _tile = np.asarray(t)
    t = _tile
    big = np.concatenate([np.concatenate([t, t], 1)] * 2, 0)
    lum = big.astype(float).mean(axis=2)
    bw, bh = int(TITLE_BOX[0]), int(TITLE_BOX[1])
    cands = []
    for oy in range(0, t.shape[0], 60):
        for ox in range(0, t.shape[1], 60):
            cx, cy = ox + W // 2, oy + H // 2
            box = lum[cy - bh // 2: cy + bh // 2, cx - bw // 2: cx + bw // 2]
            cands.append((box.std() - 0.15 * box.mean(), ox, oy))
    cands.sort()
    pick = int(hashlib.sha1(post.encode()).hexdigest(), 16) % 6
    _, ox, oy = cands[pick]
    return Image.fromarray(np.ascontiguousarray(big[oy: oy + H, ox: ox + W]))


def plane(width):
    """The logo's plane under the header's filter (system.css, .brand img)."""
    mark = Image.open(ROOT / "assets/img/logo.png").convert("RGBA")
    mark = mark.crop(mark.getbbox())
    mark = mark.resize((width, round(mark.height * width / mark.width)), Image.LANCZOS)
    a = np.asarray(mark).astype(float) / 255
    rgb, alpha = a[..., :3], a[..., 3:]
    rgb = ((rgb - 0.5) * 1.25 + 0.5) * 0.78
    s = 0.9
    m = np.array([[0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
                  [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
                  [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]])
    rgb = np.clip(rgb @ m.T, 0, 1)
    return Image.fromarray((np.concatenate([rgb, alpha], 2) * 255).round().astype(np.uint8))


# ------------------------------------------------------------------- picture
def cover(post, title, category):
    pic = clouds(post).convert("RGBA")
    d = ImageDraw.Draw(pic)

    face, lines = fit_title(title)
    line_h = face.size * LEADING
    kick = Face(ARCHIVO, ARCHIVO_EXT, KICK_PX, axes=[500, 100])
    cap = face.main.getbbox("H")
    cap_h = cap[3] - cap[1]
    kcap = kick.main.getbbox("H")
    kcap_h = kcap[3] - kcap[1]
    gap = round(face.size * 0.62)

    block = (kcap_h + gap if category else 0) + line_h * (len(lines) - 1) + cap_h
    top = (H - block) / 2 - H * 0.025               # a breath above the middle
    y = top
    if category:
        k = category.upper()
        kw = kick.width(k, KICK_TRACK)
        kick.draw(d, (W - kw) / 2, y - kcap[1], k, INK_2, KICK_TRACK)
        y += kcap_h + gap
    for line in lines:
        lw = face.width(line, TITLE_TRACK)
        face.draw(d, (W - lw) / 2, y - cap[1], line, INK, TITLE_TRACK)
        y += line_h

    # The lockup at the foot: the header's proportions, small.
    mark_face = Face(ABORETO, ABORETO_EXT, MARK_PX)
    word = "STRATOS"
    ww = mark_face.width(word, 0.22)
    pl = plane(round(MARK_PX * 24 / 15))
    gap_m = round(MARK_PX * 0.55 * 16 / 15)
    lock_w = pl.width + gap_m + ww
    mcap = mark_face.main.getbbox("S")
    mid = H - 78
    x = (W - lock_w) / 2
    pic.alpha_composite(pl, (round(x), round(mid - pl.height / 2)))
    mark_face.draw(d, x + pl.width + gap_m, mid - (mcap[3] - mcap[1]) / 2 - mcap[1], word, INK, 0.22)
    return pic.convert("RGB")


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None
    for post, langs in posts().items():
        if only and post != only:
            continue
        for lang, (title, cat) in langs.items():
            out = ROOT / "assets/img" / f"blog-{post}-{lang}.jpg"
            cover(post, title, cat).save(out, quality=88, optimize=True, progressive=True)
            print(f"{out.relative_to(ROOT)}  {cat or '-'} | {title}")


if __name__ == "__main__":
    main()
