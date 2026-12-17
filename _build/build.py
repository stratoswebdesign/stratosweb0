#!/usr/bin/env python3
"""
Stratos — static page generator, three languages.

Hungarian is the source language: _build/pages/*.html holds the only copy of
the markup. English and German are generated from it by swapping text through
_build/i18n/en.json and de.json (see _build/i18n.py for how units are found).

    python3 _build/build.py

Output:
    /*.html      Hungarian
    /en/*.html   English
    /de/*.html   German

Nothing at runtime depends on this script; the result is a plain static site.
"""
import html as html_mod
import json
import os
import re
import struct
import sys
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import i18n as tr

ROOT = Path(__file__).resolve().parent.parent
PAGES = Path(__file__).resolve().parent / "pages"
DICTS = Path(__file__).resolve().parent / "i18n"

LANGS = ("hu", "en", "de")

# canonical key -> filename per language. The Hungarian name is also the name
# used in hrefs inside the fragments, so it doubles as the lookup key.
SLUGS = {
    "index":       {"hu": "index.html",                    "en": "index.html",                 "de": "index.html"},
    "about":       {"hu": "rolunk.html",                   "en": "about.html",                 "de": "ueber-uns.html"},
    "services":    {"hu": "szolgaltatasok.html",           "en": "bespoke-web-design.html",              "de": "website-erstellen-lassen.html"},
    # ---- 2026-10-23: the 3D website and product configurator, first in the
    #      services menu (owner's copy pack, DONTESEK 5).
    "configurator": {"hu": "3d-weboldal-konfigurator.html", "en": "3d-website-configurator.html", "de": "3d-website-konfigurator.html"},
    "sme":        {"hu": "kkv.html",                      "en": "web-design-small-business.html",        "de": "webdesign-kmu.html"},
    "enterprise":  {"hu": "nagyvallalat.html",             "en": "bespoke-web-development.html", "de": "webentwicklung-agentur.html"},
    "branding":    {"hu": "branding.html",                 "en": "branding.html",              "de": "branding.html"},
    "ads":         {"hu": "hirdeteskezeles.html",          "en": "ads-management.html",        "de": "werbeanzeigen.html"},
    "seo":         {"hu": "keresooptimalizalas.html",      "en": "seo-consultancy.html",                   "de": "seo-betreuung.html"},
    "shop":        {"hu": "webshop-keszites.html",         "en": "ecommerce-web-design.html",          "de": "onlineshop-erstellung.html"},
    "impact":      {"hu": "impact-program.html",           "en": "impact-program.html",        "de": "impact-programm.html"},
    "work":        {"hu": "munkaink.html",                 "en": "work.html",                  "de": "projekte.html"},
    "case-rapidkert":    {"hu": "munka-rapidkert.html",    "en": "work-rapidkert.html",        "de": "projekt-rapidkert.html"},
    "case-barbershop":   {"hu": "munka-barbershop.html",   "en": "work-barbershop.html",       "de": "projekt-barbershop.html"},
    "case-mentaltrening": {"hu": "munka-mentaltrening.html", "en": "work-mentaltrening.html",  "de": "projekt-mentaltrening.html"},
    "case-godatafusion": {"hu": "munka-godatafusion.html", "en": "work-godatafusion.html",    "de": "projekt-godatafusion.html"},
    "case-honeygarden":  {"hu": "munka-honeygarden.html",  "en": "work-honeygarden.html",     "de": "projekt-honeygarden.html"},
    "case-o2":           {"hu": "munka-o2-tanacsado.html", "en": "work-o2-tanacsado.html",    "de": "projekt-o2-tanacsado.html"},
    "case-reverb":       {"hu": "munka-reverb-content.html", "en": "work-reverb-content.html", "de": "projekt-reverb-content.html"},
    "case-kontyos":      {"hu": "munka-kontyos.html",      "en": "work-kontyos.html",         "de": "projekt-kontyos.html"},
    "case-duna":         {"hu": "munka-duna-hajok.html",   "en": "work-duna-hajok.html",      "de": "projekt-duna-hajok.html"},
    "blog":        {"hu": "blog.html",                     "en": "blog.html",                  "de": "blog.html"},
    "post-seo":       {"hu": "blog-google-elso-oldal.html",     "en": "blog-google-first-page.html",       "de": "blog-google-erste-seite.html"},
    "post-arak":      {"hu": "blog-weboldal-arak.html",         "en": "blog-website-cost.html",            "de": "blog-website-kosten.html"},
    "post-cegprofil": {"hu": "blog-google-cegprofil.html",      "en": "blog-google-business-profile.html", "de": "blog-google-unternehmensprofil.html"},
    "post-hirdetes":  {"hu": "blog-google-vagy-facebook.html",  "en": "blog-google-or-facebook.html",      "de": "blog-google-oder-facebook.html"},
    "post-elavult":   {"hu": "blog-elavult-weboldal.html",      "en": "blog-outdated-website.html",        "de": "blog-veraltete-website.html"},
    "post-konverzio": {"hu": "blog-miert-nem-hoz-ugyfelet.html", "en": "blog-no-enquiries.html",           "de": "blog-keine-anfragen.html"},
    "post-seo-alap":  {"hu": "blog-keresooptimalizalas.html",   "en": "blog-what-is-seo.html",             "de": "blog-was-ist-seo.html"},
    "post-marketing": {"hu": "blog-online-marketing.html",      "en": "blog-online-marketing.html",        "de": "blog-online-marketing.html"},
    "post-logo":      {"hu": "blog-logo-keszites.html",         "en": "blog-logo-design.html",             "de": "blog-logo-gestaltung.html"},
    "post-webdesign": {"hu": "blog-webdesign.html",             "en": "blog-web-design.html",              "de": "blog-webdesign.html"},
    # ---- local landing pages (2026-10-06): Hungarian only — see HU_ONLY.
    #      en/de name the Hungarian file only so every table keyed by language
    #      stays total; no English or German file is ever written for them.
    "local-hub":      {"hu": "hol-dolgozunk.html",               "en": "hol-dolgozunk.html",               "de": "hol-dolgozunk.html"},
    "local-gyor":     {"hu": "weboldal-keszites-gyor.html",      "en": "weboldal-keszites-gyor.html",      "de": "weboldal-keszites-gyor.html"},
    "local-budapest": {"hu": "weboldal-keszites-budapest.html",  "en": "weboldal-keszites-budapest.html",  "de": "weboldal-keszites-budapest.html"},
    "local-szeged":   {"hu": "weboldal-keszites-szeged.html",    "en": "weboldal-keszites-szeged.html",    "de": "weboldal-keszites-szeged.html"},
    # ---- 2026-10-07: a Hungarian query (≈690/month) with no page answering it.
    "seo-web":        {"hu": "keresooptimalizalt-weboldal-keszites.html", "en": "keresooptimalizalt-weboldal-keszites.html", "de": "keresooptimalizalt-weboldal-keszites.html"},
    "contact":     {"hu": "ugyfelszolgalat.html",          "en": "contact.html",               "de": "kontakt.html"},
    # ---- 2026-10-18: booking a free Google Meet consultation (/api/booking).
    "booking":     {"hu": "idopontfoglalas.html",          "en": "book-a-call.html",           "de": "termin-buchen.html"},
    "quote":       {"hu": "arajanlat.html",                "en": "quote.html",                 "de": "angebot.html"},
    "privacy":     {"hu": "adatkezelesi-tajekoztato.html", "en": "privacy-policy.html",        "de": "datenschutz.html"},
    "imprint":     {"hu": "impresszum.html",               "en": "imprint.html",               "de": "impressum.html"},
}
BY_HU = {v["hu"]: k for k, v in SLUGS.items()}
# Every filename any language serves a route under, back to the route key.
#
# `relink()` used to resolve through BY_HU alone, which quietly assumed that the
# only page filenames in a body are Hungarian ones. They are not. A dictionary
# VALUE can contain markup, and eight of them contain a whole <a> — so the
# English string for a link carried `href="web-design-sme.html"` and the German
# one `href="suchmaschinenoptimierung.html"`, already-translated filenames baked
# in by whoever wrote the translation. relink() runs after tr.apply(), so it saw
# those hrefs and skipped every one of them: not Hungarian, not in BY_HU, left
# alone. They survived because they happened to be right.
#
# The SEO ownership pass renamed five of the eight routes they name, and all
# eight became 404s in one edit — links no HU page and no test could show as
# broken, because the Hungarian source they are translations OF was still
# correct. Resolving through every language's filename fixes them and makes the
# next rename incapable of reintroducing the class.
#
# Asserted unambiguous: no filename serves two different routes.
BY_ANY = {fn: k for k, v in SLUGS.items() for fn in v.values()}
assert len(BY_ANY) == len({(k, fn) for k, v in SLUGS.items() for fn in v.values()}), \
    "two routes share a filename — relink() can no longer resolve one"

# The order is the second copy pack's (2026-10-24): the main line first — a
# website, then monthly search optimisation — and 3D as the differentiator it
# is, not the headline. The Impact Program is in the footer only (NAV_SERVICES
# leaves it out); every service route still closes with the service question.
#
# Branding — „Arculattervezés” — is a menu item again, fifth, as the pack
# lists it: the owner confirmed it on 2026-10-24, after having taken it out of
# the header and footer on 2026-10-07 and kept it out of the 10-23 pack.
NAV_SERVICES = ("sme", "seo", "shop", "ads", "branding", "configurator", "enterprise")
SERVICES = NAV_SERVICES + ("impact",)
# The case studies and the articles are reachable from their index routes and
# from the pages they belong to, not from the global navigation — a nav that
# lists every leaf is a sitemap, not a navigation.
CASES = ("case-rapidkert", "case-barbershop", "case-mentaltrening", "case-godatafusion", "case-honeygarden", "case-o2", "case-reverb", "case-kontyos", "case-duna")

# ---------------------------------------------------------- case-study status
#
# Three states, and the difference between them is what a route is ALLOWED to
# claim — not how much text it has.
#
#   draft    not linked, not in the sitemap, not indexable.
#   summary  reachable and linked from the Work index and the homepage, but not
#            promoted as a case study: no sitemap entry, `noindex, follow`, and
#            no "read the full case study" call to action anywhere.
#   full     the works — public case-study navigation, sitemap, indexable
#            metadata, homepage full-case CTA, the Work -> Case transition.
#
# `full` is earned, not assumed. It requires professional media, a documented
# challenge and strategy, design rationale, a technical account and verified
# results. All three projects began as `summary` because none of them had those
# five — each one said so on its own page, in a section headed "result figures
# are deliberately absent" — and publishing them under `full` route rules would
# have been the site claiming a maturity its own copy denied.
#
# Note what this does NOT do: it does not delete a route or a word. All nine
# routes stay live and reachable, keep their content, keep their hreflang set.
# Promoting one is a one-word edit here.
#
# RAPIDKERT WAS PROMOTED, AND THIS IS WHAT PAID FOR IT
# Not the redesign on its own — a nicer page is not evidence. The route now
# carries all five of the things `full` asks for, and every one of them is
# checkable:
#
#   media      the published rapidkert.com opening screen, ours to show;
#   challenge  seasonal, strongly local search intent, stated on the page;
#   design     the below-the-surface concept, and why the 3D cross-section is
#              the argument rather than decoration;
#   technical  what the live site actually does, described only from what the
#              published screen shows;
#   results    Google Ads for 2025-12-01—2026-04-30 and the contracted project
#              value confirmed by the client, each figure carrying its source
#              in `.metric__src` rather than sitting on the page unattributed.
#
# The section that used to say the figures were deliberately absent is gone
# because it is no longer true, which is the only reason it was allowed to go.
# The other two projects have none of this and stay `summary`.
CASE_STATUS = {
    "case-rapidkert": "full",
    "case-barbershop": "summary",
    "case-mentaltrening": "summary",
    # 2026-10-07: media, challenge, design and technical account are on the
    # page; results are not yet (the site is new). `summary` until they are.
    # 2026-10-23: promoted by the owner's copy pack — indexed and in the
    # sitemap with its language pair. Its claims are about what the live site
    # does, and godatafusion.com is itself indexable (checked that day: no
    # robots meta, no X-Robots-Tag, robots.txt allows all), so every one of
    # them can be checked by a reader. Still no result figures on the page.
    "case-godatafusion": "full",
    # 2026-10-22: media, challenge, design and technical account are on the
    # page; the site went live on 2026-10-21, so there are no results yet.
    "case-honeygarden": "summary",
    # 2026-10-23: media, challenge, design and technical account are on the
    # page; the site went live on 2026-10-22, so there are no results yet.
    "case-o2": "summary",
    # 2026-12-01: positioning, copy, design, the eight interactive elements,
    # SEO and the technical account are on the page; the service pages went
    # live on 2026-11-26 and the first measurement is due late December, so
    # there are no results yet. `summary` until there are.
    "case-reverb": "summary",
    # 2026-12-02: webshop, design, brand pages, search, ads, automation, the
    # timeline and the first Black Week results (each with its source) are on
    # the page. `summary` until the client has approved the figures, the named
    # third parties and the screenshots; then `full`.
    "case-kontyos": "summary",
    # 2026-12-17: measurement, modelling, the 3D studio, content, search and
    # the technical account, the timeline and the lessons are on the page,
    # with three scroll videos of the live site. dunahajok.hu moved to its own
    # address that day, so there are no results yet. `summary` until there are.
    "case-duna": "summary",
}


def case_status(key):
    return CASE_STATUS.get(key, "full")


def indexable(key):
    return case_status(key) == "full"


# ------------------------------------------------ per-locale indexability
#
# A route is `full` or it is not, for all three languages at once — that was
# true of every route until this one.
#
# /blog-google-elso-oldal is a Hungarian article that works. Its English and
# German translations are also good, and they are the problem: together they
# draw about a quarter of the site's total impressions, for "wie komme ich bei
# google auf die erste seite" and "first page google", at positions in the 40s
# to 70s, and they have converted ZERO clicks in three months. That traffic is
# informational, in two markets where this company has no local presence and
# no intention of buying one, and it is competing for crawl budget with the
# service pages that do sell.
#
# So the route stays `full` — the Hungarian article is indexed, linked and in
# the sitemap, unchanged — and the two translations go `noindex, follow`.
# `follow` because they still link into the rest of the site and that equity is
# worth keeping; the pages stay reachable, translated and linked from the blog
# index, exactly like a `summary` case study.
#
# THE HREFLANG SET GOES WITH IT
# Google's instruction is that an hreflang set must not point at a noindex URL:
# the annotation says "this is the version for that audience" and noindex says
# "there is no version here", and a crawler resolving the conflict may drop the
# whole cluster. So all three variants publish an hreflang set of hu plus
# x-default, and the two noindexed URLs simply are not in it. This is the one
# case where scripts/seo-audit.mjs's "every page declares all three" rule is
# wrong, and it now reads this table rather than assuming.
#
# REVERSING THIS IS ONE LINE. Empty the dict and rebuild: the robots meta, the
# hreflang set and the sitemap all come from it.
# 2026-10-09: REVERSED. The owner asked for the two translations back in the
# index. The crawl-budget argument does not hold for a site of ~100 URLs, and
# the "no presence in those markets" one was wrong: the site states Austrian
# and German clients. Indexed, the articles build topical weight and pass it on
# through their links; their closing section now points at the SEO service in
# the reader's language.
LOCALE_NOINDEX = {}

# ------------------------------------------------------- Hungarian-only routes
#
# The local landing pages, and why they exist again.
#
# A Győr page shipped once (e10538c) and was withdrawn the next deploy
# (a5246f0): ONE route dedicated to ONE city said "this is a Győr company",
# which narrowed a three-language positioning to buy a single local query.
#
# On 2026-10-06 the owner asked for local landings as the next SEO step, and
# the shape answers that objection rather than ignoring it: a hub — "Hol
# dolgozunk" — and four regions under it (Győr-Moson-Sopron, Budapest, Pest
# vármegye, Szeged and Csongrád-Csanád), each carrying something only that
# region has (a client there, how meetings happen there, the towns around it).
# Several markets named side by side, with the Austrian and German work
# untouched, is the opposite of a one-city company. The Győr route reuses its
# old URL, so whatever a crawler remembers of it lands on content again; the
# 301 that pointed it at /szolgaltatasok is gone from netlify.toml.
#
# They are Hungarian only: a local landing page for Budapest has no English or
# German reader. No en/de file is written; the language switcher sends those
# readers to the services page in their language; links to these routes from a
# translated page are rewritten to that services page too (relink); the
# hreflang set is hu + x-default (they are listed in LOCALE_NOINDEX for en/de,
# which is exactly what that table means to every consumer of routes.json);
# and routes.json names them under `huOnly`, so the tools that walk every
# language's FILE skip the two that do not exist.
# "seo-web" joins them on 2026-10-07 for the same reason: it answers one
# Hungarian query ("keresőoptimalizált weboldal készítés"), and the English and
# German service pages already cover what a reader in those languages needs.
# 2026-10-24: Pest vármegye left the set — without a presence or a client there
# the page had nothing only it could say — and its URL 301s to Budapest.
HU_ONLY = ("local-hub", "local-gyor", "local-budapest", "local-szeged",
           "seo-web")
for _k in HU_ONLY:
    LOCALE_NOINDEX[_k] = ("en", "de")


def served(key, lang, here=None):
    """The route a link to `key` resolves to in `lang`.

    A Hungarian-only route has no English or German page, so its links there go
    to the nearest page that does exist: the search-optimised-website service to
    the SEO service (the anchor says "search-optimised"; the services hub was a
    vaguer target, and on the hub itself the link pointed at its own page), the
    regional pages to the services hub. `here` is the page being written, so a
    link never resolves to the page it sits on."""
    if key not in HU_ONLY or lang == "hu":
        return key
    if key == "seo-web" and here != "seo":
        return "seo"
    return "services"


def locale_indexable(key, lang):
    """Is THIS language version of the route meant to be indexed?"""
    return indexable(key) and lang not in LOCALE_NOINDEX.get(key, ())


POSTS = ("post-seo", "post-arak", "post-cegprofil", "post-hirdetes",
         "post-elavult", "post-konverzio", "post-seo-alap", "post-marketing",
         "post-logo", "post-webdesign")

# ------------------------------------------------- organisations and their marks
#
# One table, and it is the only place an organisation's name, its mark and what
# may be said about it are written down. Nothing renders a logo that is not
# here, and nothing here renders unless `ready` is true.
#
# WHY `ready` EXISTS
# ------------------
# Because "we have a logo for them" and "we have a logo we can publish" are
# different claims, and the gap between them is where a stretched, keylined,
# white-boxed or reconstructed mark gets shipped. `ready` is false unless the
# supplied file is the official artwork, at a usable size, with real
# transparency, legible on the Stratos void. A false here is a production
# blocker to be reported, never a placeholder to be drawn.
#
# WHY THE WORDING IS NEUTRAL
# --------------------------
# Five of these carry `collab`, and that is deliberate: nothing in this
# repository establishes which of them are clients and which are collaborations,
# and inventing per-organisation claims is exactly the kind of thing that is
# checked. They sit under one honest heading — "Selected collaborations" —
# which claims association and nothing more. It specifically does not claim
# partnership, endorsement, sponsorship or a commercial engagement.
#
# `sponsor` and `impact` are the two exceptions, and they were not invented
# here: both were stated directly by the owner of the relationship. They are
# also the two claims the neutral heading would get *wrong* rather than merely
# leave vague — Stratos pays HAIO and works for DPA for nothing, so filing
# either as a collaboration would overstate one and understate the other. They
# are named on the single page where each is the subject, and nowhere else.
ORGS = {
    "kontyos": {
        # Named as the business, not the domain (copy pack, 2026-10-23).
        "name": "Kontyos Borház",
        "asset": "assets/img/logo-kontyos.webp",
        "ready": True,
        "relationship": "collab",
    },
    "grantool": {
        "name": "GranTOOL Kft.",
        "asset": "assets/img/logo-grantool.png",
        "ready": True,
        "relationship": "collab",
    },
    "synergy": {
        "name": "Synergy Digital Hungary Kft.",
        "asset": "assets/img/logo-synergy.png",
        "ready": True,
        "relationship": "collab",
    },
    "duna-hajok": {
        "name": "Duna Hajók",
        "asset": "assets/img/logo-duna-hajok.png",
        "ready": True,
        "relationship": "collab",
    },
    "duna-enterior": {
        # The mark reads "Duna ENTERIOR". Kept as the asset spells it.
        "name": "Duna Enterior",
        "asset": "assets/img/logo-duna-enterior.png",
        "ready": True,
        "relationship": "collab",
    },
    # ---- regional clients for the local landing pages (2026-10-06). The owner
    # supplied the artwork and the region, and confirmed all four as clients.
    # `client` keeps them out of the default collaborations rail — each appears
    # only where a page names it.
    "rsoil": {"name": "RS Oil", "asset": "assets/img/logo-rsoil.png", "ready": True, "relationship": "client"},
    "godatafusion": {"name": "GoDataFusion", "asset": "assets/img/logo-godatafusion.png", "ready": True, "relationship": "client"},
    "o2": {"name": "O2 Tanácsadó", "asset": "assets/img/logo-o2.png", "ready": True, "relationship": "client"},
    # HoneyGarden — the client of the munka-honeygarden case study. The owner
    # supplied the artwork on 2026-10-24 (transparent PNG, cropped to the mark).
    "honeygarden": {"name": "HoneyGarden", "asset": "assets/img/logo-honeygarden.png", "ready": True, "relationship": "client"},
    # MindForge (formerly mentáliserő.hu, mentaltrening.com) — the client of
    # the munka-mentaltrening case study, under its new name and domain.
    "mindforge": {"name": "MindForge", "asset": "assets/img/logo-mindforge.png", "ready": True, "relationship": "client"},
    "reverb": {"name": "Reverb Content", "asset": "assets/img/logo-reverb.png", "ready": True, "relationship": "client"},
    # Dasty Professional and Olajcserepont — clients; the owner supplied the
    # artwork on 2026-10-30. Dasty is cropped to its mark, its drop shadow
    # taken off (owner, the same day).
    # Olajcserepont's wordmark and arrows are knockout white in the original,
    # invisible on a light band; this file has them in dark ink (#1E1E1E), the
    # yellow disc with its white drops and the pin untouched.
    "dasty": {"name": "Dasty Professional", "asset": "assets/img/logo-dasty.png", "ready": True, "relationship": "client"},
    "olajcserepont": {"name": "Olajcserepont", "asset": "assets/img/logo-olajcserepont.png", "ready": True, "relationship": "client"},
    # Bio-Goods Mangalica — a client (owner, 2026-11-14: "tegyük fel a
    # logójukat"). The mark was taken from page 1 of their own 2026 company
    # brochure, where it is vector: rendered at 10x and cut out of its black
    # ground with the gold and the white kept exact. In the original the
    # wordmark is knockout white; this file has it in dark ink (#1E1E1E), the
    # gold mangalica in its circle untouched — the Olajcserepont treatment.
    # logo-biogoods-on-dark.png is the untouched white-and-gold version, for
    # the dark panel on /szolgaltatasok.
    "biogoods": {"name": "Bio-Goods Mangalica", "asset": "assets/img/logo-biogoods.png", "ready": True, "relationship": "client"},
    # ---- support relationships. Artwork arrived; neither is a collaboration.
    #
    # These two are the reason `relationship` exists as a field rather than a
    # comment. Stratos sponsors one and gives the other its work for free, which
    # runs the opposite way from a client, so neither may appear under
    # "Selected collaborations" with the five above. `logoset()` renders the
    # rail from collaborations only and these are addressed by name, on the one
    # page where each is the subject.
    #
    # Neither can take a plate — see `ink` — which is also the opposite of the
    # five. HAIO is knockout white; DPA is saturated colour whose yellow and
    # teal measure 1.4:1 and 1.7:1 against the #DCE4EA plate and 11.5:1 and
    # 9.4:1 against the void. Different reasons, same placement: dark bands,
    # no plate.
    "haio": {
        "name": "HAIO",
        "asset": "assets/img/logo-haio.png",
        "ready": True,
        "relationship": "sponsor",
        "ink": "light",
    },
    "dpa": {
        "name": "DPA",
        "asset": "assets/img/logo-dpa.png",
        "ready": True,
        "relationship": "impact",
        "ink": "colour",
    },
}

# Marks that take no plate, for either of two reasons: the ink is white
# (HAIO), or the ink is saturated colour that the pale plate swallows (DPA).
# Both may only be placed on a dark band; `logoset()` raises rather than render
# one on paper, because such a mark on #F4F4F4 is not a subtle regression, it is
# a blank rectangle that passes every test that only counts <img> elements.
PLATELESS = {k for k, v in ORGS.items() if v.get("ink") in ("light", "colour")}


# Clients with a live project route. Separate from ORGS because these are
# evidenced by the work itself — there is a page about each — and they carry a
# scope label the collaborations cannot honestly carry.
CLIENTS = ("rapidkert", "barbershop")
# A tighter crop for the logo rail's fixed plate, where object-fit: contain
# shrank the original's wide transparent margin into a mark half the size of
# its neighbours. Same artwork, cropped to its bounds plus 6%. Barbershop's
# square file is 39% empty top and bottom, the same problem (2026-10-16).
CLIENT_RAIL_ASSET = {"rapidkert": "assets/img/client-rapidkert-tight.png",
                     "barbershop": "assets/img/client-barbershop-tight.png"}

CLIENT_MARKS = {
    "rapidkert": ("Rapidkert Kft.", "assets/img/client-rapidkert.png"),
    "barbershop": ("Barbershop Győr", "assets/img/client-barbershop.png"),
}

# `{{logoset:<kind>:all}}` — every mark the homepage and the about page show
# (owner, 2026-10-16: "all our logos"): the clients with a project route, then
# every ready collaboration and client in table order, so a mark approved here
# appears on both without either fragment being touched. The support
# relationships stay out; the shared heading would misstate them.
ALL_MARKS = tuple(CLIENT_MARKS) + tuple(
    k for k, v in ORGS.items()
    if v["ready"] and v["relationship"] in ("collab", "client"))


def logoset(lang, kind="rail", keys=None, base=""):
    """Render a LogoSignalRail / LogoConstellation / LogoIndex.

    Only `ready` marks are emitted. An organisation whose artwork is missing
    produces no markup at all — not a box, not a name in a border, not a grey
    rectangle where a logo should be. A placeholder that ships is a placeholder
    that gets screenshotted.

    Every mark sits on the same plate. Three of the five are dark artwork and
    this site's background is near-black, so they had to be given something to
    sit on — and once three are plated, plating only those three is the thing
    that looks wrong: two marks floating free beside three in boxes reads as a
    patch for broken assets. Five identical plates reads as a system.

    No `data-on` and no `--optical` any more. Both existed to compensate for
    marks being different shapes on a shared background; a fixed plate with
    `object-fit: contain` makes the box the constant and lets each mark find its
    own size inside it, which is what optical alignment wanted in the first
    place. Nothing is stretched, cropped or recoloured.

    The default set is the collaborations, not everything that happens to be
    ready. HAIO and DPA are support relationships and must be asked for by
    name; letting them fall into an unqualified rail is the one mistake this
    function is in a position to prevent.
    """
    keys = keys or [k for k, v in ORGS.items()
                    if v["ready"] and v["relationship"] == "collab"]
    items = []
    for k in keys:
        # A client with a project route can be named too (CLIENT_MARKS) — the
        # page that asks for it says what the relationship is.
        o = ORGS.get(k) or ({"name": CLIENT_MARKS[k][0],
                             "asset": CLIENT_RAIL_ASSET.get(k, CLIENT_MARKS[k][1]), "ready": True}
                            if k in CLIENT_MARKS else None)
        if not o or not o["ready"] or not o["asset"]:
            continue
        # A plateless mark has only the band under it to be legible against.
        # See PLATELESS.
        ink = f' data-ink="{o["ink"]}"' if o.get("ink") else ""
        items.append(
            f'\n        <li data-logo{ink}>'
            f'<img src="{base}{o["asset"]}" alt="{o["name"]}" loading="lazy">'
            f'</li>')
    if not items:
        return ""
    return (f'<ul class="logoset logoset--{kind}" data-logo-group>'
            + "".join(items) + '\n      </ul>')

UI = {
    "hu": {
        "locale": "hu-HU",
        "name": "Magyar",
        "skip": "Ugrás a tartalomra",
        "brand_aria": "Stratos — főoldal",
        "nav_aria": "Fő navigáció",
        "menu_aria": "Mobil navigáció",
        "lang_aria": "Nyelvválasztás",
        "services": "Szolgáltatások",
        "nav": {"about": "Rólunk", "work": "Munkáink", "blog": "Blog",
                "contact": "Kapcsolat"},
        "svc_all": "Minden szolgáltatás",
        "svc": {
            "configurator": ("3D weboldal és konfigurátor", "2 400 M"),
            "sme": ("Weboldal készítés", "1 200 M"),
            "enterprise": ("Weboldal ipari és B2B cégeknek", "9 400 M"),
            "branding": ("Arculattervezés", "4 800 M"),
            "ads": ("Hirdetéskezelés", "17 000 M"),
            "seo": ("Keresőoptimalizálás", "6 200 M"),
            "shop": ("Webshop készítés", "3 400 M"),
            "impact": ("Impact Program", "30 000 M"),
        },
        "menu": {
            "index": "Főoldal", "about": "A Stratos", "services": "Megoldásaink",
            "configurator": "3D", "sme": "KKV", "enterprise": "Ipari és B2B", "branding": "Arculat",
            "ads": "Hirdetés", "seo": "Keresőoptimalizálás", "shop": "Webshop", "impact": "Impact", "work": "Ügyfeleink",
            "blog": "Blog", "contact": "Kapcsolat", "quote": "Ajánlatkérés",
            "booking": "Ingyenes igényfelmérő hívás",
        },
        # A hírlevél 2026-10-18 óta működik, dupla megerősítéssel
        # (netlify/functions/newsletter*.mjs): a beküldés után megerősítő levél
        # megy, és csak a benne lévő gomb után lesz valaki feliratkozó. A szöveg
        # ezt mondja; gyakoriságot nem ígér.
        "nl_lede": "Iratkozz fel a hírlevelünkre: weboldal, keresőoptimalizálás, online marketing. Megerősítő levelet küldünk, és bármikor leiratkozhatsz.",
        "nl_label": "E-mail-cím",
        "nl_placeholder": "e-mail-cím",
        "nl_button": "Feliratkozom",
        "f_contact": "Kapcsolat",
        "f_social": "Közösség",
        "f_gbp": "Google Cégprofil",
        "f_rights": "© 2026 Stratos Webdesign. Minden jog fenntartva.",
        "f_privacy": "Adatkezelési tájékoztató",
        "f_imprint": "Impresszum",
        # ---- Phase 8.5: flight-deck header, full-screen menu, Arrival footer.
        # Every factual line here is quoted from copy that already ships. The
        # response expectation is the Contact page's own wording; the location
        # is the one in the site description. Nothing in this block is new fact.
        "p85": {
            # The copy pack of 2026-10-23: one button label everywhere, one
            # promised response time, the whole country rather than two cities.
            "start": "Kérek ajánlatot",
            "st_reply": "Munkanapokon 24 órán belül válaszolunk.",
            "st_where": "Az egész országban dolgozunk, online.",
            "st_langs": "Magyarul, angolul és németül dolgozunk.",
            # The homepage is the one route that actually flies the ascent, so
            # its convergence reports the ascent rather than the calibration.
            # Archetype-specific closing lines (brief §8.5).
            "cta_service": "Hasonló feladatod van?",
            "cta_work": "Építsük meg a következő projektet.",
            "cta_about": "Nézzük meg, mit tudunk együtt felépíteni.",
            "cta_article": "Váltsd működő rendszerré, amit most olvastál.",
            "collab": "Kiválasztott együttműködések",
        },
        "js": {
            "sending": "Küldés…",
            "sent": "Elküldve",
            "thanks": "Köszönjük — hamarosan válaszolunk a megadott címre.",
            # A hírlevélnek saját visszajelzése van: a fenti egy választ ígér,
            # amely egy hírlevél-kérésre nem érkezik. Feltételes, mert egy már
            # feliratkozott cím nem kap új megerősítőt, és az űrlap nem árulja
            # el, ki van a listán.
            "thanks_newsletter": "Köszönjük! Ha ez a cím még nem volt a listán, küldtünk rá egy megerősítő levelet — kattints a benne lévő gombra. Nem látod? Nézd meg a Promóciók vagy a Spam mappát.",
            "fail": "A küldés nem sikerült. Írj közvetlenül: hello@stratosweb.hu",
            "invalid": "Kérjük, ellenőrizd a kiemelt mezőket.",
            "need_name": "Kérjük, add meg a nevedet.",
            "need_email": "Ez az e-mail cím nem tűnik helyesnek.",
            "too_long": "Az egyik mező túl hosszú — kérjük, rövidítsd le.",
            "limited": "Túl sok beküldés egymás után. Kérlek, várj egy percet.",
            "consent_title": "Mérés és sütik",
            "consent_body": "A Google Analytics segítségével néznénk meg, hogyan használják az oldalt. Csak akkor tölt be és csak akkor helyez el sütit, ha ehhez hozzájárulsz. Nevet, e-mail címet, telefonszámot és űrlapokba írt szöveget soha nem küldünk el.",
            "consent_accept": "Elfogadom",
            "consent_decline": "Nem járulok hozzá",
            "consent_more": "Adatkezelési tájékoztató",
            "consent_settings": "Süti-beállítások",
            "consent_state_granted": "A mérés jelenleg engedélyezve van.",
            "consent_state_denied": "A mérés jelenleg le van tiltva.",
            "consent_privacy_href": "/adatkezelesi-tajekoztato",
        },
    },
    "en": {
        "locale": "en-GB",
        "name": "English",
        "skip": "Skip to content",
        "brand_aria": "Stratos — home",
        "nav_aria": "Main navigation",
        "menu_aria": "Mobile navigation",
        "lang_aria": "Choose language",
        "services": "Services",
        "nav": {"about": "About", "work": "Work", "blog": "Blog",
                "contact": "Contact"},
        "svc_all": "All services",
        "svc": {
            "configurator": ("3D website and configurator", "2,400 M"),
            "sme": ("Website design", "1,200 M"),
            "enterprise": ("Websites for industrial and B2B companies", "9,400 M"),
            "branding": ("Brand identity design", "4,800 M"),
            "ads": ("Ads management", "17,000 M"),
            "seo": ("SEO consultancy", "6,200 M"),
            "shop": ("Ecommerce", "3,400 M"),
            "impact": ("Impact Program", "30,000 M"),
        },
        "menu": {
            "index": "Home", "about": "Stratos", "services": "Solutions",
            "configurator": "3D", "sme": "SME", "enterprise": "Industrial and B2B", "branding": "Branding",
            "ads": "Ads", "seo": "SEO", "shop": "Stores", "impact": "Impact", "work": "Clients",
            "blog": "Blog",
            "contact": "Contact", "quote": "Request a quote",
            "booking": "Free discovery call",
        },
        "nl_lede": "Get our newsletter: websites, SEO, online marketing. We'll send a confirmation e-mail, and you can unsubscribe at any time.",
        "nl_label": "Email address",
        "nl_placeholder": "email address",
        "nl_button": "Subscribe",
        "f_contact": "Contact",
        "f_social": "Social",
        "f_gbp": "Google Business Profile",
        "f_rights": "© 2026 Stratos Webdesign. All rights reserved.",
        "f_privacy": "Privacy policy",
        "f_imprint": "Imprint",
        "p85": {
            "start": "Request a quote",
            "st_reply": "We reply within 24 hours on working days.",
            "st_where": "We work across Hungary, online.",
            "st_langs": "We work in Hungarian, English and German.",
            "cta_service": "Have a similar challenge?",
            "cta_work": "Build the next project with us.",
            "cta_about": "Let's see what we can build together.",
            "cta_article": "Turn this insight into a working system.",
            "collab": "Selected collaborations",
        },
        "js": {
            "sending": "Sending…",
            "sent": "Sent",
            "thanks": "Thank you — we'll reply to the address you gave us shortly.",
            "thanks_newsletter": "Thank you! If this address was not on the list yet, we've sent it a confirmation e-mail — click the button in it. Can't see it? Check your Promotions or Spam folder.",
            "fail": "Sending failed. Write to us directly: hello@stratosweb.hu",
            "invalid": "Please check the highlighted fields.",
            "need_name": "Please give us your name.",
            "need_email": "That email address does not look right.",
            "too_long": "One of the fields is too long — please shorten it.",
            "limited": "Too many submissions in a row. Please wait a minute.",
            "consent_title": "Measurement and cookies",
            "consent_body": "We would use Google Analytics to see how the site is used. It loads, and sets cookies, only if you agree. We never send names, email addresses, phone numbers or anything typed into a form.",
            "consent_accept": "Accept",
            "consent_decline": "Decline",
            "consent_more": "Privacy policy",
            "consent_settings": "Cookie settings",
            "consent_state_granted": "Measurement is currently enabled.",
            "consent_state_denied": "Measurement is currently disabled.",
            "consent_privacy_href": "/en/privacy-policy",
        },
    },
    "de": {
        "locale": "de-DE",
        "name": "Deutsch",
        "skip": "Zum Inhalt springen",
        "brand_aria": "Stratos — Startseite",
        "nav_aria": "Hauptnavigation",
        "menu_aria": "Mobile Navigation",
        "lang_aria": "Sprache wählen",
        "services": "Leistungen",
        "nav": {"about": "Über uns", "work": "Projekte", "blog": "Blog",
                "contact": "Kontakt"},
        "svc_all": "Alle Leistungen",
        "svc": {
            "configurator": ("3D-Website und Konfigurator", "2.400 M"),
            "sme": ("Website-Erstellung", "1.200 M"),
            "enterprise": ("Websites für Industrie- und B2B-Unternehmen", "9.400 M"),
            "branding": ("Corporate Design", "4.800 M"),
            "ads": ("Werbeanzeigen", "17.000 M"),
            "seo": ("SEO Betreuung", "6.200 M"),
            "shop": ("Onlineshop", "3.400 M"),
            "impact": ("Impact-Programm", "30.000 M"),
        },
        "menu": {
            "index": "Start", "about": "Stratos", "services": "Lösungen",
            "configurator": "3D", "sme": "KMU", "enterprise": "Industrie und B2B", "branding": "Branding",
            "ads": "Werbung", "seo": "SEO", "shop": "Shop", "impact": "Impact", "work": "Kunden",
            "blog": "Blog", "contact": "Kontakt", "quote": "Angebot anfragen",
            "booking": "Kostenloses Erstgespräch",
        },
        "nl_lede": "Unser Newsletter: Websites, SEO, Online-Marketing. Sie erhalten eine Bestätigungs-E-Mail und können sich jederzeit abmelden.",
        "nl_label": "E-Mail-Adresse",
        "nl_placeholder": "E-Mail-Adresse",
        "nl_button": "Abonnieren",
        "f_contact": "Kontakt",
        "f_social": "Social Media",
        "f_gbp": "Google Unternehmensprofil",
        "f_rights": "© 2026 Stratos Webdesign. Alle Rechte vorbehalten.",
        "f_privacy": "Datenschutzerklärung",
        "f_imprint": "Impressum",
        "p85": {
            "start": "Angebot anfragen",
            "st_reply": "Wir antworten an Werktagen innerhalb von 24 Stunden.",
            "st_where": "Wir arbeiten in ganz Ungarn, online.",
            "st_langs": "Wir arbeiten auf Ungarisch, Englisch und Deutsch.",
            "cta_service": "Eine ähnliche Aufgabe?",
            "cta_work": "Bauen wir gemeinsam das nächste Projekt.",
            "cta_about": "Sehen wir, was wir gemeinsam aufbauen können.",
            "cta_article": "Machen Sie aus dieser Erkenntnis ein funktionierendes System.",
            "collab": "Ausgewählte Kooperationen",
        },
        "js": {
            "sending": "Wird gesendet…",
            "sent": "Gesendet",
            "thanks": "Danke — wir melden uns in Kürze an der angegebenen Adresse.",
            "thanks_newsletter": "Danke! Falls diese Adresse noch nicht auf der Liste stand, haben wir eine Bestätigungs-E-Mail geschickt — klicken Sie auf die Schaltfläche darin. Nicht gefunden? Sehen Sie im Spam-Ordner nach.",
            "fail": "Das Senden ist fehlgeschlagen. Schreiben Sie uns direkt: hello@stratosweb.hu",
            "invalid": "Bitte überprüfen Sie die markierten Felder.",
            "need_name": "Bitte geben Sie Ihren Namen an.",
            "need_email": "Diese E-Mail-Adresse sieht nicht richtig aus.",
            "too_long": "Eines der Felder ist zu lang — bitte kürzen Sie es.",
            "limited": "Zu viele Übermittlungen hintereinander. Bitte warten Sie eine Minute.",
            "consent_title": "Messung und Cookies",
            "consent_body": "Mit Google Analytics würden wir sehen, wie die Website genutzt wird. Es lädt und setzt Cookies nur, wenn Sie zustimmen. Namen, E-Mail-Adressen, Telefonnummern und Formularinhalte senden wir nie.",
            "consent_accept": "Einverstanden",
            "consent_decline": "Nicht zustimmen",
            "consent_more": "Datenschutzerklärung",
            "consent_settings": "Cookie-Einstellungen",
            "consent_state_granted": "Die Messung ist derzeit aktiviert.",
            "consent_state_denied": "Die Messung ist derzeit deaktiviert.",
            "consent_privacy_href": "/de/datenschutz",
        },
    },
}

# The legal pages exist in three languages, but only one of them is binding.
# Fragments carry a <!--legal-note--> marker where this goes.
LEGAL_NOTE = {
    "hu": "",
    "en": '<p class="legal__note" role="note"><b>Please note:</b> this is a courtesy '
          'translation. In any question of interpretation the '
          '<a href="%s" hreflang="hu">Hungarian version</a> is the '
          'legally binding one.</p>',
    "de": '<p class="legal__note" role="note"><b>Hinweis:</b> Dies ist eine Übersetzung '
          'zur Information. In allen Auslegungsfragen ist die '
          '<a href="%s" hreflang="hu">ungarische Fassung</a> rechtlich '
          'verbindlich.</p>',
}

# --------------------------------------------------------------------- paths
# Link mode.
#
# The 66 generated routes link relatively — `rolunk.html` from `/`,
# `about.html` from `/en/` — which is what they have always done. The React
# homepage cannot: see `root_href` below for the three reasons. `href` and
# `cross` are the only two places any chrome link is built, so one switch here
# covers the nav, the menu, the language switch and the whole footer, and it is
# a context manager so it cannot be left on by a later edit.
_ROOT_LINKS = False


@contextmanager
def root_links():
    """Build links root-absolutely for the duration of the block."""
    global _ROOT_LINKS
    _ROOT_LINKS = True
    try:
        yield
    finally:
        _ROOT_LINKS = False


def href(lang, key):
    """Link to page `key` from any page of the same language."""
    if _ROOT_LINKS:
        return root_href(lang, key)
    # The homepage is the one route whose canonical URL is not its filename —
    # see `absolute` below. Linking to `index.html` from 66 pages tells a
    # crawler the homepage is a URL the homepage itself disclaims.
    if key == "index":
        return HOME_PATH[lang]
    return SLUGS[served(key, lang)][lang]


def cross(lang_from, lang_to, key):
    """Link to page `key` in another language."""
    key = served(key, lang_to)
    if _ROOT_LINKS:
        return root_href(lang_to, key)
    if key == "index":
        return HOME_PATH[lang_to]
    if lang_from == lang_to:
        return SLUGS[key][lang_to]
    up = "" if lang_from == "hu" else "../"
    down = "" if lang_to == "hu" else lang_to + "/"
    return up + down + SLUGS[key][lang_to]


def absolute(lang, key):
    """The route's CANONICAL root-relative URL — hreflang, og:url, sitemap.

    Everything except the homepage is its filename. The homepage is `/`, `/en/`
    and `/de/`, because that is what the three homepage shells' own
    `<link rel="canonical">` says — they are built by Vite, not by this script,
    and this function has to agree with them rather than with the filename on
    disk.

    Phase 9 fixed the disagreement. Before it, this returned `/index.html` and
    the shells said `/`, so the sitemap offered three URLs that each carried a
    canonical pointing somewhere else — the one arrangement guaranteed to spend
    crawl budget proving the two are the same page. `HOME_PATH` is now the only
    statement of the homepage's address, and `tests/public-site.spec.ts` fails
    if a sitemap entry and its page's canonical ever disagree again.
    """
    if key == "index":
        return HOME_PATH[lang]
    # WITHOUT the `.html`, because that is the URL the site is actually served
    # and linked at.
    #
    # Netlify serves `/kkv` and `/kkv.html` alike, and its Pretty URLs rewrites
    # every internal link in the delivered HTML to the extensionless form. So a
    # crawler following the site's own links only ever arrives at `/kkv` — and
    # every canonical, hreflang and sitemap entry there named `/kkv.html`. The
    # page a crawler fetched was absent from its own hreflang set, which is
    # reported as "no self-referencing hreflang URLs" and "conflicting hreflang
    # and rel=canonical URLs". Measured: 72 of 120 crawled URLs.
    #
    # Naming the extensionless form makes the four statements agree — the link
    # the visitor follows, the canonical the page declares, the hreflang set it
    # publishes, and the sitemap entry that lists it. `scripts/test-server.mjs`
    # resolves extensionless paths the same way, so the suite measures the URLs
    # production actually answers on rather than the filenames on disk.
    return "/" + ("" if lang == "hu" else lang + "/") + SLUGS[key][lang].removesuffix(".html")


# The three homepage routes, as the homepage itself spells them. Kept in step
# with HOME_PATH in experiments/src/full/i18n.ts, which is the React side of the
# same three URLs.
HOME_PATH = {"hu": "/", "en": "/en/", "de": "/de/"}


def root_href(lang, key):
    """Link to page `key` from the React homepage.

    The homepage is one application served at three URLs, and every link it
    already renders is root-absolute (`pageHref` in i18n.ts). Its chrome has to
    match: a relative `rolunk.html` is correct from `/` and wrong from
    `/en/index.html`, and the Vite dev server serves the shells from
    `/home/hu.html`, where a relative link resolves to `/home/rolunk.html` and
    404s. The index is `/` rather than `/index.html` because that is what the
    homepage's own canonical says it is.

    NOT `absolute()`, and the difference is now load-bearing. `absolute()` is
    the route's CANONICAL public URL, which is extensionless; this is a LINK,
    and a link has to say the same thing the 68 generated routes say in their
    own chrome — `rolunk.html`, root-absolute. They were the same function
    until the canonical dropped its extension, and for one build the homepage
    linked `/rolunk` while every subpage linked `rolunk.html`, which
    `homepage-chrome.spec.ts` correctly refused: the two navigations have to be
    the same navigation.

    The host resolves both forms, so a visitor never notices; the crawler
    notices, and what it should see is one link target per destination.
    """
    if key == "index":
        return HOME_PATH[lang]
    return "/" + ("" if lang == "hu" else lang + "/") + SLUGS[key][lang]


# --------------------------------------------------------------------- chrome
def build_langs(lang, key):
    """Compact HU / EN / DE switcher that keeps the reader on the same page."""
    items = "".join(
        '<a href="%s" hreflang="%s" lang="%s"%s>%s</a>'
        % (cross(lang, l, key), l, l,
           ' aria-current="true"' if l == lang else "", l.upper())
        for l in LANGS)
    return (f'<div class="lang" role="group" aria-label="{UI[lang]["lang_aria"]}">'
            f'{items}</div>')


def build_font_preload(lang, base):
    """Preload only the font files the first screen genuinely needs.

    The brief is explicit that this is not "preload every weight and family":
    a preload competes with the stylesheet and the LCP image for the same
    connection, so a file that is not needed to paint the first screen is worse
    than useless here.

    What is left is the upright Archivo `latin` subset, which sets the nav, the
    H1 and the lede on every page in all three languages, plus `latin-ext` on
    Hungarian only — ő and ű are outside `latin`, they are common enough in
    Hungarian headlines to be first-screen text, and English and German never
    touch that file at all.

    Aboreto joins it, and only its `latin` subset. It sets the logo wordmark,
    which is in the header of every page in every language and is therefore
    first-screen text by definition. It is also the one face where the `swap` is
    visible as a *shape* change rather than a weight change — Aboreto's letter
    widths are nothing like Archivo's, so an unpreloaded wordmark reflows the
    whole left end of the nav a moment after paint. 10.6 kB buys that away.
    `latin-ext` is not preloaded for it: "Stratos" has no character outside
    `latin` in any of the three languages, so that file is never requested by
    the wordmark at all.

    JetBrains Mono is deliberately not preloaded. It sets the altimeter rail and
    the small technical labels, none of which is the LCP element, and it arrives
    in time through the normal stylesheet path.

    `crossorigin` is required even though these are same-origin: font fetches
    are always made in CORS mode, and a preload without it is a second, wasted
    request rather than a warm cache entry.
    """
    faces = ["archivo/archivo-normal-latin.woff2", "aboreto/aboreto-normal-latin.woff2"]
    if lang == "hu":
        # Since 2026-10-16 Aboreto sets the headlines, and a Hungarian H1
        # carries ő or ű as often as not: its 1 kB latin-ext joins Archivo's.
        faces += ["archivo/archivo-normal-latin-ext.woff2",
                  "aboreto/aboreto-normal-latin-ext.woff2"]
    return "".join(
        f'\n<link rel="preload" href="{base}assets/fonts/{f}" as="font" '
        f'type="font/woff2" crossorigin>'
        for f in faces)


def build_alternates(key, lang):
    """The hreflang set for one route, as ABSOLUTE URLs.

    `absolute()` returns a root-relative path — every other consumer in this
    file prefixes it with `SITE`, and this function was the one that did not.
    That shipped `href="/kkv.html"` on all 78 generated routes while the three
    Vite-built homepage shells, which interpolate `%SITE_ORIGIN%` themselves,
    correctly said `https://…/`.

    Google's requirement is a fully-qualified URL, scheme included; a relative
    one is not interpreted, so the annotation is silently ignored and the
    language versions never get connected. It survived six rounds of auditing
    because the check I was running counted the tags and verified they were
    reciprocal — both of which were true — and never looked at what was in the
    href. Semrush's crawler did.

    `tests/head-links.spec.ts` now asserts absoluteness on every built page.
    """
    # A language version that is noindex is not a version to offer anyone, so it
    # publishes no alternates at all — the same treatment 404.html gets, and for
    # the same reason: an annotation is a statement about a page a crawler
    # should consider, and this is not one. Declaring hu here instead would be
    # reciprocally unanswerable, because the Hungarian page does not name it
    # back; that is the point rather than an oversight.
    #
    # Note what is NOT filtered: `indexable(key)`. A `summary` case study is
    # noindex at route level and deliberately keeps its full hreflang set — all
    # three versions exist and are equally reachable. Only LOCALE_NOINDEX, which
    # is about one language version of one route, removes anything here.
    skip = LOCALE_NOINDEX.get(key, ())
    if lang in skip:
        return ""
    tags = "".join(
        f'\n<link rel="alternate" hreflang="{l}" href="{SITE}{absolute(l, key)}">'
        for l in LANGS if l not in skip)
    return tags + f'\n<link rel="alternate" hreflang="x-default" href="{SITE}{absolute("hu", key)}">'


# The origin every absolute URL in <head> is built from.
#
# Resolved, not written down, and the resolution order is the same one
# scripts/site-origin.mjs documents at length: SITE_URL, then Netlify's URL —
# which is the site's PRIMARY address, so whichever of stratosweb.hu or
# www.stratosweb.hu is marked primary is the one that appears here — then the
# intended main domain as a fallback for local builds.
#
# This used to say https://media-stratos.com, which is a Wix site that 301s
# somewhere else and was never this project's address.
SITE = (os.environ.get("SITE_URL")
        or os.environ.get("VITE_SITE_URL")
        or os.environ.get("URL")
        or "https://stratosweb.hu").strip().rstrip("/")

# Open Graph needs an absolute image URL, and a page that names none still has
# to preview as something rather than as a blank card. A fragment overrides it
# with an `og_image:` line in its front matter (and `og_image_alt:` when the
# image is not one the page shows with its own alt text).
#
# 2026-10-10: this was hero.jpg, an abstract render of black liquid spheres,
# and it was the share image — and the Article/primary image — of 66 pages, 63
# of which never show it. Now a 1200x630 crop of the team photo the enterprise
# page already uses: people at work, the right shape for a link preview.
DEFAULT_OG_IMAGE = ("assets/img/og-stratos.jpg", 1200, 630)
DEFAULT_OG_ALT = {
    "hu": "Csapat laptopokon dolgozik egy ovális asztal körül, felülnézetből.",
    "en": "A team working on laptops around an oval table, seen from above.",
    "de": "Ein Team arbeitet an Laptops an einem ovalen Tisch, von oben gesehen.",
}


# Article bylines: the posts said "Írta Stratos" with no link and no date.
# The name now links to the page that says who Stratos is, and the dates come
# from the front matter that _build/stamp_dates.py writes from git.
BYLINE = {
    "hu": {"published": "Közzétéve", "updated": "Frissítve",
           "months": ["január", "február", "március", "április", "május", "június", "július",
                      "augusztus", "szeptember", "október", "november", "december"]},
    "en": {"published": "Published", "updated": "Updated",
           "months": ["January", "February", "March", "April", "May", "June", "July",
                      "August", "September", "October", "November", "December"]},
    "de": {"published": "Veröffentlicht", "updated": "Aktualisiert",
           "months": ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
                      "August", "September", "Oktober", "November", "Dezember"]},
}


def human_date(iso, lang):
    y, m, d = (int(x) for x in iso[:10].split("-"))
    month = BYLINE[lang]["months"][m - 1]
    if lang == "hu":
        return f"{y}. {month} {d}."
    if lang == "de":
        return f"{d}. {month} {y}"
    return f"{d} {month} {y}"


def dress_byline(body, lang, meta):
    """Link the byline's author to the About page and add the post's dates."""
    m = re.search(r'(<p class="article__by">)(.*?)(</p>)', body, re.S)
    if not m:
        return body
    # The author is whatever the first <b> names, as long as it is us:
    # "Stratos" once, "a Stratos Webdesign csapata" since 2026-10-23, and the
    # same in each language's wording.
    inner = re.sub(r"<b>([^<]*Stratos[^<]*)</b>",
                   lambda a: f'<b><a href="{href(lang, "about")}">{a.group(1)}</a></b>',
                   m.group(2), count=1)
    spans = ""
    for field in ("published", "updated"):
        iso = meta.get(field)
        if not iso:
            continue
        if field == "updated" and meta.get("published", "")[:10] == iso[:10]:
            continue
        spans += (f'\n        <span>{BYLINE[lang][field]} <b><time datetime="{iso}">'
                  f'{human_date(iso, lang)}</time></b></span>')
    return body[:m.start()] + m.group(1) + inner.rstrip() + spans + "\n      " + m.group(3) + body[m.end():]


def image_shown(image, body):
    """True when the page body renders `image` as an <img>."""
    name = image.rsplit("/", 1)[-1]
    return re.search(r'<img\b[^>]*\ssrc="[^"]*' + re.escape(name) + '"', body) is not None


def image_alt(image, body):
    """The alt text the page itself gives `image`, or None."""
    name = image.rsplit("/", 1)[-1]
    for tag in re.findall(r"<img\b[^>]*>", body):
        if re.search(r'\ssrc="[^"]*' + re.escape(name) + '"', tag):
            m = re.search(r'\salt="([^"]*)"', tag)
            if m and m.group(1).strip():
                return m.group(1)
    return None

OG_LOCALE = {"hu": "hu_HU", "en": "en_GB", "de": "de_DE"}


def build_social(lang, key, title, desc, meta, body="", table=None):
    """Canonical, Open Graph and Twitter tags.

    Before Phase 8 none of the 33 generated routes carried any of this — only
    the React homepage did — so a link to any subpage shared as a bare URL with
    no title, no description and no image. The hreflang set was already correct
    and is built separately, above.

    Everything here is derived from what the page already declares. There is no
    second copy of the title to keep in step.
    """
    image, width, height = DEFAULT_OG_IMAGE
    alt = DEFAULT_OG_ALT[lang]
    if meta.get("og_image"):
        image = meta["og_image"]
        width, height = image_size(image) or ("", "")
        alt = meta.get("og_image_alt", "")
        if alt and table:
            alt = table.get(tr.normalise(alt), alt)
        alt = alt or image_alt(image, body) or ""

    # Only the locales this page exists in. A Hungarian-only route advertised
    # en_GB and de_DE alternates that answer 404.
    alt_locales = "".join(
        f'\n<meta property="og:locale:alternate" content="{OG_LOCALE[l]}">'
        for l in LANGS if l != lang and (l == "hu" or key not in HU_ONLY))

    dims = ""
    if width and height:
        dims = (f'\n<meta property="og:image:width" content="{width}">'
                f'\n<meta property="og:image:height" content="{height}">')
    if alt:
        dims += f'\n<meta property="og:image:alt" content="{html_mod.escape(html_mod.unescape(alt))}">'
    twitter_alt = (f'\n<meta name="twitter:image:alt" content="{html_mod.escape(html_mod.unescape(alt))}">'
                   if alt else "")
    og_type = "article" if key.startswith("post-") else "website"

    return f"""
<link rel="canonical" href="{SITE}{absolute(lang, key)}">
<meta property="og:type" content="{og_type}">
<meta property="og:site_name" content="Stratos Webdesign">
<meta property="og:locale" content="{OG_LOCALE[lang]}">{alt_locales}
<meta property="og:url" content="{SITE}{absolute(lang, key)}">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:image" content="{SITE}/{image}">{dims}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{SITE}/{image}">{twitter_alt}"""


# ---------------------------------------------------------------- analytics
#
# Phase 9, Workstream C. The site ships NO measurement at all unless an endpoint
# is configured at build time — not a disabled script, not a stub, nothing. An
# unconfigured build emits neither the config block nor the script tag, so an
# unconfigured site pays zero bytes and makes zero requests.
#
# This is deliberate rather than merely tidy. The site sets no cookies and uses
# no device storage, which is exactly why it needs no consent banner today; a
# measurement system that loads unconditionally and decides at runtime whether
# to collect is one configuration mistake away from changing that answer.
#
#   ANALYTICS_ENDPOINT   required. A SAME-ORIGIN path, e.g. /api/event.
#                        The CSP is `connect-src 'self' https://*.supabase.co`,
#                        so a third-party URL here cannot transmit and must not
#                        be set without widening the policy deliberately.
#   ANALYTICS_SITE       optional. Property/site identifier, echoed as `site`.
#   ANALYTICS_CONSENT    optional. "1" holds events until consent is granted.
#                        Only needed if measurement ever starts using storage.
#   ANALYTICS_DEBUG      optional. "1" logs dropped events to the console.
#
# No provider is named here, and none is chosen: the adapter posts a neutral
# envelope to a first-party endpoint. Selecting a vendor is an explicit decision
# and is out of scope for Phase 9. See _build/reports/phase9-event-taxonomy.md.
# The approved measurement provider is Google Analytics 4.
#
# The Measurement ID is a public identifier — it ships in client JavaScript by
# definition and identifies a property, not a person — so it lives here rather
# than in the environment, and `GA4_MEASUREMENT_ID` overrides it for anyone
# testing against their own property.
#
# The numeric GA4 *Property ID* (15392224433) is deliberately NOT here. That one
# belongs to the Portal's server-side Analytics Data API integration, with its
# own credentials. Website measurement and Portal reporting use different
# identifiers and different trust levels, and conflating them is how a
# server-side credential ends up in a browser bundle.
GA4_MEASUREMENT_ID = "G-JZD43PHJ41"

# Where GA4 is allowed to run at all. A host that is not on this list gets no
# tag, no consent interface and no cookies, however the build is configured.
#
# This is the reason a local build, a deploy preview, a branch deploy or a
# forked copy cannot pollute the property: the allowlist is checked in the
# browser against the real hostname, so it holds even if a configured build is
# served from somewhere unexpected.
#
#   (stratosweb1.netlify.app was listed until 2026-10-10, as the pre-cutover
#   address; it now 301s to stratosweb.hu — see netlify.toml — so it is gone.)
#   stratosweb.hu             the intended production domain, and its www form.
#   www.stratosweb.hu         Live only after the cutover; today these still
#                             serve the old Wix site. Listing them now means the
#                             cutover needs no code change.
#
# `media-stratos.com` is deliberately absent: it is the known-bad origin that
# 301s elsewhere. localhost is absent so that local work is never measured.
GA4_ALLOWED_HOSTS = [
    "stratosweb.hu",
    "www.stratosweb.hu",
]

# Which of those hosts is the real site. Everything else on the allowlist is
# staging, and is tagged as such on every event so that pre-cutover integration
# traffic never mixes with production reporting.
GA4_PRODUCTION_HOSTS = ["stratosweb.hu", "www.stratosweb.hu"]


def analytics_config():
    """The config dict, or None when the build is not configured to measure."""
    measurement_id = os.environ.get("GA4_MEASUREMENT_ID", GA4_MEASUREMENT_ID).strip()
    endpoint = os.environ.get("ANALYTICS_ENDPOINT", "").strip()

    # Nothing configured at all: emit nothing. Note that the first-party
    # `ANALYTICS_ENDPOINT` sink is NOT the production measurement solution — it
    # is the provider-neutral seam the adapter is built around, and it has no
    # endpoint implementation behind it. GA4 is what production uses.
    if not measurement_id and not endpoint:
        return None

    cfg = {"enabled": True}
    if endpoint:
        cfg["endpoint"] = endpoint
    if measurement_id:
        cfg["ga4"] = {
            "measurementId": measurement_id,
            "allowHosts": GA4_ALLOWED_HOSTS,
            "productionHosts": GA4_PRODUCTION_HOSTS,
        }
        # GA4 sets cookies, so consent is not optional and is not a build
        # decision. Basic Consent Mode: the tag is not loaded until the visitor
        # has said yes.
        cfg["requireConsent"] = True

    site = os.environ.get("ANALYTICS_SITE", "").strip()
    if site:
        cfg["site"] = site
    if os.environ.get("ANALYTICS_CONSENT", "").strip() == "1":
        cfg["requireConsent"] = True
    if os.environ.get("ANALYTICS_DEBUG", "").strip() == "1":
        cfg["debug"] = True
    return cfg


def analytics_head(base):
    """The JSON config block and the adapter tag, or "" when unconfigured.

    The config is a non-executable `type="application/json"` block, the same
    mechanism the i18n dictionary uses, so it stays inside `script-src 'self'`
    with no inline execution.
    """
    cfg = analytics_config()
    if cfg is None:
        return ""
    consent = (
        f'\n<script src="{base}assets/js/consent.js" defer></script>'
        if cfg.get("requireConsent") else ""
    )
    return (
        '\n<script id="analytics-config" type="application/json">'
        + json.dumps(cfg, ensure_ascii=False)
        + "</script>"
        + f'\n<script src="{base}assets/js/analytics.js" defer></script>'
        + consent
    )


# ============================================================ structured data
#
# Phase 9, Workstream G. One generator for all 69 routes, on either shell.
#
# THE RULE THAT SHAPED EVERY DECISION BELOW
# -----------------------------------------
# Structured data is a set of machine-readable CLAIMS, published under our name,
# to parties who cannot check them. So nothing is emitted that the page does not
# already say to a human being. Not "nothing false" — nothing UNSUPPORTED, which
# is a stricter and much easier rule to hold, because it can be checked by
# looking at the page.
#
# What that ruled out, and each of these was available and tempting:
#
#   legalName, taxID, vatID, address, PostalAddress, foundingDate,
#   numberOfEmployees, award, review, aggregateRating, Offer, price,
#   priceRange, openingHours, areaServed, geo, founder, employee,
#   SearchAction, and datePublished / dateModified on the six articles.
#
# The last one is the interesting case. Article rich results are eligible only
# with a publication date, and the six blog fragments carry none — the front
# matter is title, desc, og_image and ceiling, and that is all it has ever been.
# A plausible date could be invented from the git history or from the build
# clock and nobody would catch it. Both would be a fabricated fact about when
# something was written, published in a format designed to be trusted without
# verification. So the Article node ships without dates and is not eligible for
# the rich result, which is the correct outcome: the remedy is to write the real
# dates into the fragments, not to generate them.
#
# Similarly there is no `SearchAction`, because the site has no search. A
# sitelinks searchbox declaration on a site with no search is a claim that
# resolves to a 404.
#
# WHAT IS EMITTED, AND WHY EACH IS SUPPORTED
# ------------------------------------------
#   Organization   name, url, logo, contact — all four are in the footer of
#                  every page, and the three sameAs profiles are the three the
#                  footer links to.
#   WebSite        the site itself, publisher -> Organization.
#   WebPage and its subtypes, one per route, from the page's own title,
#                  description, language and canonical URL.
#   BreadcrumbList only where the page RENDERS a breadcrumb trail, and built
#                  from the labels it actually renders. See breadcrumb().
#   Service        the four service-detail pages, name and description from the
#                  page, provider -> Organization. No offers, no price.
#   Article        the six blog posts. No dates — see above.
#
# A `summary` or `draft` case study gets a plain WebPage and nothing else. It
# must not carry structured data that presents it as a finished case study,
# which is the same reason it carries `noindex, follow` and has no sitemap entry.

# The three profiles the footer links to, and no others.
SOCIAL_PROFILES = [
    "https://www.linkedin.com/company/stratos-media-agency",
    "https://www.instagram.com/stratosweb/",
    "https://www.facebook.com/profile.php?id=61590329356257",
    # The Google Business Profile, by CID.
    #
    # This form and not the share link. `share.google/…` and the
    # `maps.app.goo.gl/…` it expands to both resolve to a URL carrying session
    # state — `sxsrf` with a timestamp baked in, `sei`, `kgs`, `authuser=3`,
    # `client=safari` — which identifies the account and browser that generated
    # it and goes stale. The CID is the profile's permanent numeric id, taken
    # from the second half of the place's ftid
    # (0x287014d94dbcf5f1:0x2307501a6799534f -> 2524074190501925711), and this
    # URL is what Google itself documents for linking a profile.
    #
    # Cross-checked against the knowledge-graph id on the same place,
    # /g/11zg2004v8, which both share links also carried.
    "https://maps.google.com/?cid=2524074190501925711",
]

# Published in the footer of every page, in every language.
CONTACT_EMAIL = "hello@stratosweb.hu"
CONTACT_PHONE = "+36305848024"

# schema.org type per route. Anything unlisted is a plain WebPage, which is the
# safe answer rather than the lazy one: a wrong subtype is a wrong claim.
PAGE_TYPE_SCHEMA = {
    "local-hub": "CollectionPage",
    "about": "AboutPage",
    "contact": "ContactPage",
    "services": "CollectionPage",
    "work": "CollectionPage",
    "blog": "CollectionPage",
}

# The route above each route, for breadcrumbs. Mirrors the trail the pages
# already render; `breadcrumb()` refuses to emit anything if the two disagree.
BREADCRUMB_PARENT = {
    "configurator": "services",
    "sme": "services", "enterprise": "services",
    "branding": "services", "ads": "services", "seo": "services",
    "shop": "services", "seo-web": "services",
    # Services / Hol dolgozunk / <region>
    "local-hub": "services",
    "local-gyor": "local-hub", "local-budapest": "local-hub",
    "local-szeged": "local-hub",
    # Kapcsolat / Időpontfoglalás
    "booking": "contact",
}

SCHEMA_LANG = {"hu": "hu-HU", "en": "en-GB", "de": "de-DE"}

# The area each local page offers its service in (structured data only).
LOCAL_AREAS = {
    "local-gyor": [{"@type": "City", "name": "Győr"},
                   {"@type": "AdministrativeArea", "name": "Győr-Moson-Sopron vármegye"}],
    "local-budapest": [{"@type": "City", "name": "Budapest"}],
    "local-szeged": [{"@type": "City", "name": "Szeged"},
                     {"@type": "AdministrativeArea", "name": "Csongrád-Csanád vármegye"}],
}

# What the organisation is, in one sentence: the company definition the About
# page quotes word for word (copy pack, 2026-10-23). In Hungarian on every page,
# like everything else on the organisation node: it is ONE entity, identical on
# all 111 documents (tests/structured-data.spec.ts), and Hungarian is the
# x-default. The pages' own nodes (WebPage, Service, FAQPage) carry the reader's
# language.
ORG_DESCRIPTION = ("A Stratos Webdesign magyar webdesign-ügynökség. Egyedi kódból épített "
                   "weboldalakat, 3D weboldalakat és termékkonfigurátorokat, webshopokat és "
                   "arculatot készít, és havidíjas keresőoptimalizálással, Google- és "
                   "Meta-hirdetéskezeléssel viszi tovább őket. Az egész országban dolgozik, online.")

# The trades, and only the trades the pages sell: no custom business systems
# (CRM, ERP, client portals) since the owner's decision of 2026-10-23.
KNOWS_ABOUT = ["weboldal készítés", "3D weboldal", "termékkonfigurátor", "webshop készítés",
               "keresőoptimalizálás", "helyi keresőoptimalizálás", "Google Ads",
               "Meta hirdetés", "arculattervezés", "logótervezés"]

COUNTRY = {"hu": "Magyarország", "en": "Hungary", "de": "Ungarn"}

# The service routes the organisation's OfferCatalog lists, in menu order.
# Prices stay out, as everywhere else: every offer is quoted, not listed.
CATALOG = ("configurator", "sme", "enterprise", "shop", "seo", "seo-web", "ads", "branding")
SERVICE_ROUTES = set(CATALOG)

# serviceType per service route, where the route's own name does not say it.
SERVICE_TYPES = {
    "configurator": {"hu": ["3D weboldal", "Termékkonfigurátor"],
                     "en": ["3D website", "Product configurator"],
                     "de": ["3D-Website", "Produktkonfigurator"]},
}

CRUMBS_RE = re.compile(r'<p class="crumbs">(.*?)</p>', re.S)
TAG_RE = re.compile(r"<[^>]+>")


def crumb_chain(key):
    """The route keys from the homepage down to `key`, inclusive."""
    if key == "index":
        return ["index"]
    if key.startswith("case-"):
        return ["index", "work", key]
    if key.startswith("post-"):
        return ["index", "blog", key]
    chain = [key]
    while chain[0] in BREADCRUMB_PARENT:
        chain.insert(0, BREADCRUMB_PARENT[chain[0]])
    return ["index", *chain]


def crumb_labels(body):
    """The visible breadcrumb labels of a rendered page, in order, or None.

    Read from the markup rather than from a table, because a BreadcrumbList is
    only allowed to describe the trail the page actually shows. A second,
    independently maintained list of labels would be a second thing to keep in
    step with the translations, and its failure mode is publishing a trail no
    visitor can see.
    """
    match = CRUMBS_RE.search(body)
    if not match:
        return None
    # Tags come out BEFORE the split, not after. The separator is `/` and so is
    # the one in every closing tag, so splitting first turns
    # `<a href="x">Stratos</a> / <b>Rólunk</b>` into four fragments of broken
    # markup that strip down to two labels and two stray letters — a four-step
    # trail on a two-step page, which `breadcrumb()` then correctly refuses to
    # emit. Silent, and it cost a build to notice.
    parts = [html_mod.unescape(p).strip()
             for p in TAG_RE.sub("", match.group(1)).split("/")]
    parts = [p for p in parts if p]
    return parts or None


# The `<details>` pairs of a page's FAQ block, read from the rendered body.
#
# READ, NOT DECLARED — the same argument `breadcrumb()` makes above. Six routes
# carry a written GYIK and none of them carried the markup for it; the fix
# could have been a table of questions in this file, and that table would have
# been a second copy of six pages' worth of prose, drifting a sentence at a
# time. Parsing the body means a question edited on the page is the question in
# the JSON-LD on the next build, in whichever language the page was translated
# into, with no third place to keep in step.
#
# Anything that is not a plain `<summary>` + `<p class="faq__a">` pair is
# skipped rather than guessed at, and a page whose block does not parse simply
# gets no FAQPage — which is the honest outcome, not a defect.
_FAQ_RE = re.compile(
    r"<details[^>]*>\s*<summary[^>]*>(.*?)</summary>\s*"
    r"<p class=\"faq__a\"[^>]*>(.*?)</p>",
    re.S)


def faq_pairs(body):
    """[(question, answer), ...] from a rendered page body, in document order."""
    out = []
    for q, a in _FAQ_RE.findall(body):
        q = html_mod.unescape(re.sub(r"<[^>]+>", "", q)).strip()
        a = html_mod.unescape(re.sub(r"<[^>]+>", " ", a))
        a = re.sub(r"\s+", " ", a).strip()
        if q and a:
            out.append((q, a))
    return out


def breadcrumb(lang, key, body, page_url):
    """A BreadcrumbList for one page, or None.

    Returns None whenever the rendered trail and the route hierarchy disagree
    about how many steps there are. That is a deliberate refusal rather than a
    best guess: an itemListElement whose `name` and `item` came from different
    ideas of the page's position is worse than no breadcrumb at all.
    """
    labels = crumb_labels(body)
    if not labels:
        return None
    chain = crumb_chain(key)
    if len(labels) != len(chain) or None in chain:
        return None

    items = []
    for i, (label, step) in enumerate(zip(labels, chain), start=1):
        url = page_url if step == key else SITE + absolute(lang, step)
        items.append({
            "@type": "ListItem",
            "position": i,
            "name": label,
            "item": url,
        })
    return {
        "@type": "BreadcrumbList",
        "@id": page_url + "#breadcrumb",
        "itemListElement": items,
    }


def localised(text, table, lang):
    """A front-matter string in `lang`: the dictionary's translation, or the
    Hungarian text when there is none (the same fall-through as the body)."""
    if not text:
        return None
    if lang == "hu" or not table:
        return text
    return table.get(tr.normalise(text), text)


def service_label(lang, key):
    """A service route's name as the menu writes it."""
    if key == "seo-web":
        return "Keresőoptimalizált weboldal készítés"
    return UI[lang]["svc"][key][0]


def build_structured_data(lang, key, title, desc, meta, body, table=None):
    """The JSON-LD block for one route.

    `body` is the rendered, translated page body — the breadcrumb is read from
    it, so this must be called after translation and before nothing in
    particular; it does not modify what it is given.
    """
    page_url = SITE + absolute(lang, key)
    image = meta.get("og_image") or DEFAULT_OG_IMAGE[0]

    # Titles and descriptions arrive HTML-escaped, because their other two
    # destinations — <title> and <meta content> — are HTML. JSON-LD is not, and
    # a consumer reading `Google &amp; Meta Ads` out of it has no reason to
    # decode anything: it renders the ampersand entity literally, in a search
    # result, under our name. Decoded once, here, at the boundary.
    title = html_mod.unescape(title)
    desc = html_mod.unescape(desc)

    # `ProfessionalService` rather than plain `Organization`, and with a postal
    # address on it.
    #
    # The address is not new information: it is the seat already published on
    # /impresszum.html, which is where a Hungarian e.v. is required to state it.
    # It was simply never in the structured data, so every local signal the site
    # had was the phrase "Győr és Budapest" in the footer's status list — one
    # occurrence of the city in body copy across 21 Hungarian routes, while the
    # <title> claimed it on all of them. `areaServed` says the same thing in the
    # form a search engine can act on.
    #
    # No `openingHours` and no `priceRange`: the site publishes neither, and a
    # LocalBusiness that invents them is a LocalBusiness making a claim its own
    # pages do not support.
    organisation = {
        "@type": "ProfessionalService",
        "@id": SITE + "/#organization",
        # The unabbreviated name, because that is what `name` is for, and
        # "Stratos" on its own is the short form the <title>s use. Both are
        # correct per the owner; the Business Profile is the place they have to
        # agree, and it is listed under Stratos Webdesign.
        #
        # 2026-10-10: one public name everywhere. The footer, the titles of
        # /rolunk, the consent line and the Impact page used to say "Stratos
        # Media", "Stratos Media Agency" or "Stratos Web" — six variants across
        # the site, the Business Profile and the social profiles, which is the
        # opposite of what Google's site-name and local guidance ask for. They
        # now say Stratos Webdesign, the alternates are the short form and the
        # domain (last, as the site-names documentation recommends), and the
        # WebSite node below carries the same pair.
        "name": "Stratos Webdesign",
        "alternateName": ["Stratos", "stratosweb.hu"],
        "description": ORG_DESCRIPTION,
        # The operator, as /impresszum states it: a sole proprietorship (e.v.)
        # and its Hungarian tax number. Not a vatID — that is the EU form.
        "legalName": "Lukács Artúr e.v.",
        "taxID": "91381611-2-28",
        "url": SITE + "/",
        # On a solid square (2026-10-10): the transparent silver plane was close
        # to invisible on the white Google shows a logo against.
        "logo": {
            "@type": "ImageObject",
            "url": SITE + "/assets/img/logo-square.png",
            "width": 512,
            "height": 512,
        },
        "image": SITE + "/assets/img/logo-square.png",
        "email": CONTACT_EMAIL,
        "telephone": "+36 30 584 8024",
        # The SEAT, /impresszum's address, and since 2026-10-23 the only
        # address the site states. The `location` Place (the Győr office the
        # Business Profile showed) is gone with the footer's office line: no
        # clients are received at an office (owner, DONTESEK 9).
        "address": {
            "@type": "PostalAddress",
            "streetAddress": "Arany János utca 13.",
            "addressLocality": "Abda",
            "addressRegion": "Győr-Moson-Sopron",
            "postalCode": "9151",
            "addressCountry": "HU",
        },
        # One country. The cities and counties are each local page's own
        # Service.areaServed (LOCAL_AREAS), not a claim about the company's
        # reach; Austria and Germany went with the foreign-client claims
        # (owner, DONTESEK 12) — the languages stay, in knowsLanguage.
        "areaServed": [{"@type": "Country", "name": COUNTRY["hu"]}],
        "knowsLanguage": ["hu", "en", "de"],
        "knowsAbout": KNOWS_ABOUT,
        "hasOfferCatalog": {
            "@type": "OfferCatalog",
            "name": UI["hu"]["services"],
            "itemListElement": [
                {"@type": "Service", "@id": SITE + absolute("hu", k) + "#service",
                 "name": service_label("hu", k), "url": SITE + absolute("hu", k)}
                for k in CATALOG
            ],
        },
        "sameAs": SOCIAL_PROFILES,
    }

    website = {
        "@type": "WebSite",
        "@id": SITE + "/#website",
        "url": SITE + "/",
        "name": "Stratos Webdesign",
        "alternateName": ["Stratos", "stratosweb.hu"],
        "publisher": {"@id": SITE + "/#organization"},
        "inLanguage": [SCHEMA_LANG[l] for l in LANGS],
    }

    webpage = {
        "@type": PAGE_TYPE_SCHEMA.get(key, "WebPage"),
        "@id": page_url + "#webpage",
        "url": page_url,
        "name": title,
        "description": desc,
        "inLanguage": SCHEMA_LANG[lang],
        "isPartOf": {"@id": SITE + "/#website"},
    }
    # Only an image the page actually shows is its primary image. The default
    # share image is a share image; on a page that never renders it, naming it
    # here described the page with a picture the reader never sees.
    if image_shown(image, body):
        webpage["primaryImageOfPage"] = {"@type": "ImageObject", "url": SITE + "/" + image}

    graph = [organisation, website, webpage]

    trail = breadcrumb(lang, key, body, page_url)
    if trail:
        webpage["breadcrumb"] = {"@id": trail["@id"]}
        graph.append(trail)

    pairs = faq_pairs(body)
    if pairs:
        graph.append({
            "@type": "FAQPage",
            "@id": page_url + "#faq",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": q,
                    "acceptedAnswer": {"@type": "Answer", "text": a},
                }
                for q, a in pairs
            ],
        })

    if key in SERVICE_ROUTES:
        # No `offers` and no `priceRange`. The site publishes no price for any
        # of them, and a Service node without an Offer is a complete and valid
        # description of a service that is quoted rather than listed. The name
        # is the plain service name (front matter `service:`), not the title
        # with its keyword and brand.
        service = {
            "@type": "Service",
            "@id": page_url + "#service",
            "name": localised(meta.get("service"), table, lang) or title.split("|")[0].strip(),
            "description": desc,
            "provider": {"@id": SITE + "/#organization"},
            "areaServed": {"@type": "Country", "name": COUNTRY[lang]},
            "mainEntityOfPage": {"@id": page_url + "#webpage"},
        }
        if key in SERVICE_TYPES:
            service["serviceType"] = SERVICE_TYPES[key][lang]
        graph.append(service)

    if key in CASES and meta.get("client"):
        # The work itself, credited to the organisation and about the client
        # it was made for; an award belongs here, not on the organisation.
        work = {
            "@type": "CreativeWork",
            "@id": page_url + "#work",
            "name": localised(meta.get("work_name"), table, lang) or title.split("|")[0].strip(),
            "about": {"@type": "Organization", "name": meta["client"]},
            "creator": {"@id": SITE + "/#organization"},
            "mainEntityOfPage": {"@id": page_url + "#webpage"},
        }
        if meta.get("client_url"):
            work["about"]["url"] = meta["client_url"]
        if meta.get("award"):
            work["award"] = localised(meta["award"], table, lang)
        graph.append(work)

    if key in LOCAL_AREAS:
        # The region this page is about, as the area the service is offered
        # in. `areaServed` here is a statement about THIS page's offer, not a
        # second statement of the organisation's reach (that is above).
        area = LOCAL_AREAS[key]
        graph.append({
            "@type": "Service",
            "@id": page_url + "#service",
            "name": title.split("|")[0].strip(),
            "serviceType": ["Weboldal készítés", "Keresőoptimalizálás"],
            "description": desc,
            "provider": {"@id": SITE + "/#organization"},
            "areaServed": area,
            "mainEntityOfPage": {"@id": page_url + "#webpage"},
        })

    if key.startswith("post-"):
        # Dates come from the fragment's front matter (`published`, `updated`),
        # which _build/stamp_dates.py writes from the git history: the commit
        # that added the post and the last one that changed its text. Real
        # dates, never the build time — see the note at the head of this
        # section. The byline says "Stratos" and links to /rolunk, so author
        # and publisher are the same organisation.
        article = {
            "@type": "Article",
            "@id": page_url + "#article",
            "headline": title.split("|")[0].strip(),
            "description": desc,
            "inLanguage": SCHEMA_LANG[lang],
            "author": {"@id": SITE + "/#organization"},
            "publisher": {"@id": SITE + "/#organization"},
            "mainEntityOfPage": {"@id": page_url + "#webpage"},
        }
        # Article.image only when the post shows it (four posts have no image).
        if image_shown(image, body):
            article["image"] = SITE + "/" + image
        if meta.get("published"):
            article["datePublished"] = meta["published"]
        if meta.get("updated"):
            article["dateModified"] = meta["updated"]
        graph.append(article)

    payload = json.dumps(
        {"@context": "https://schema.org", "@graph": graph},
        ensure_ascii=False, separators=(",", ":"))
    # `</` cannot appear literally inside a <script>, whatever its type — the
    # HTML parser ends the element at it. Escaping it keeps the JSON valid and
    # the document well-formed.
    payload = payload.replace("</", "<\\/")
    return ('\n<script type="application/ld+json">'
            + payload + "</script>")


def render(tpl, ctx):
    return re.sub(r"\{\{(\w+)\}\}", lambda m: str(ctx[m.group(1)]), tpl)


# ------------------------------------------------------------------- images
# Every <img> is stamped with the intrinsic size of the file it points at, so
# the browser reserves the right box before the bytes arrive.
#
# Done here rather than in the fragments for two reasons. It cannot drift — a
# replaced image is a re-measured image on the next build, where a hand-written
# attribute would quietly start lying. And it is 51 images across 11 fragments
# and three languages, which is not a thing to maintain by hand.
#
# A tag that already declares width or height is left exactly as it is: an
# author who wrote one meant it.
IMG_RE = re.compile(r'<img\b((?:"[^"]*"|\'[^\']*\'|[^>"\'])*)>')
SRC_RE = re.compile(r'\bsrc="([^"]+)"')

_dim_cache = {}


def image_size(src):
    """(width, height) of a local image, or None. PNG, JPEG and WebP headers,
    read directly — a dependency for this would be a dependency for the whole
    build.

    WebP arrived with the first approved collaboration mark. Without it the tag
    went out with no width and no height, the route audit failed six routes on
    exactly that, and the logo rail reflowed when the bytes landed. All three
    WebP flavours are read because which one you get is a property of whoever
    exported the file, not a choice this build makes."""
    if src in _dim_cache:
        return _dim_cache[src]

    rel = src.lstrip("/")
    while rel.startswith("../"):
        rel = rel[3:]
    path = ROOT / rel
    size = None
    try:
        data = path.read_bytes()
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            size = struct.unpack(">II", data[16:24])
        elif data[:2] == b"\xff\xd8":
            i = 2
            while i < len(data) - 9:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                # SOFn carries the dimensions. SOF4/SOF8/SOFC are not frame
                # headers and must not be read as one.
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                              0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", data[i + 5:i + 9])
                    size = (w, h)
                    break
                if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
        elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            chunk = data[12:16]
            if chunk == b"VP8X":
                # Extended format. The canvas size is two 24-bit little-endian
                # values, each stored one less than the real dimension.
                w = int.from_bytes(data[24:27], "little") + 1
                h = int.from_bytes(data[27:30], "little") + 1
                size = (w, h)
            elif chunk == b"VP8L":
                # Lossless. 14 bits of width then 14 of height, both minus one,
                # packed into the 32 bits after the 0x2f signature byte.
                bits = int.from_bytes(data[21:25], "little")
                size = ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
            elif chunk == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
                # Lossy. The sync code is checked because the two bytes before
                # it are a frame tag, and reading those as a dimension gives a
                # plausible-looking wrong answer rather than an error.
                w = int.from_bytes(data[26:28], "little") & 0x3FFF
                h = int.from_bytes(data[28:30], "little") & 0x3FFF
                size = (w, h)
    except (OSError, struct.error, IndexError):
        size = None

    _dim_cache[src] = size
    return size


# ------------------------------------------------------------- blog covers
# A blog cover carries its post's title in the picture (scripts/blog-covers.py,
# owner 2026-12-01), so each language has its own file: blog-<post>-hu.jpg,
# -en.jpg, -de.jpg. The fragments name the Hungarian one; an English or German
# page — its body and its share image — gets its own, when the file exists,
# before the srcset is stamped from the path.
COVER_RE = re.compile(r"(assets/img/blog-[a-z0-9-]+)-hu\.jpg")


def localize_covers(text, lang):
    if lang == "hu" or not text:
        return text

    def swap(m):
        own = f"{m.group(1)}-{lang}.jpg"
        return own if (ROOT / own).exists() else m.group(0)

    return COVER_RE.sub(swap, text)


def stamp_images(html):
    def stamp(m):
        attrs = m.group(1)
        if re.search(r"\bwidth=", attrs) or re.search(r"\bheight=", attrs):
            return m.group(0)
        src = SRC_RE.search(attrs)
        if not src:
            return m.group(0)
        size = image_size(src.group(1))
        if not size:
            return m.group(0)
        return f'<img{attrs} width="{size[0]}" height="{size[1]}">'

    return IMG_RE.sub(stamp, html)


# ----------------------------------------------------------- responsive images
# Every raster image used to ship once, at its export size: 1800px photos to a
# 400px phone, 600-1800px logos into a 176px slot, and no WebP anywhere. The
# variants are pre-rendered by _build/make_variants.py into assets/img/resp/
# (committed; this build needs no imaging library) and stamped here as a
# srcset. `src` stays the original JPEG/PNG, so anything that ignores srcset
# gets exactly what it got before. An image with no variants is left alone.
RESP_DIR = ROOT / "assets" / "img" / "resp"
_variant_cache = {}

# The rendered width of each kind of image, for `sizes`. Over-stating is safe
# (a larger file than needed); under-stating would blur, so each is the widest
# box that kind of image is ever drawn in.
SIZES = (
    (re.compile(r'class="[^"]*\bphead__bg\b'), "100vw"),
    (re.compile(r'src="[^"]*/(?:logo|client)-[^"]*"'), "176px"),
    (re.compile(r'class="[^"]*\bproofshot\b'), "(max-width: 920px) 100vw, 880px"),
    (re.compile(r'src="[^"]*/case-[^"]*"'), "(max-width: 920px) 100vw, 880px"),
    (re.compile(r'src="[^"]*/team-[^"]*"'), "(max-width: 760px) 100vw, 50vw"),
)


def variants(stem):
    """[(width, filename)] for one source image, narrowest first."""
    if stem not in _variant_cache:
        found = []
        for f in RESP_DIR.glob(f"{stem}-*.webp"):
            m = re.fullmatch(re.escape(stem) + r"-(\d+)\.webp", f.name)
            if m:
                found.append((int(m.group(1)), f.name))
        _variant_cache[stem] = sorted(found)
    return _variant_cache[stem]


def stamp_srcset(html):
    def stamp(m):
        attrs = m.group(1)
        if "srcset=" in attrs:
            return m.group(0)
        src = SRC_RE.search(attrs)
        if not src:
            return m.group(0)
        path = src.group(1)
        mm = re.match(r"^((?:\.\./|/)?assets/img/)([^/\"]+)\.(?:jpe?g|png)$", path)
        if not mm:
            return m.group(0)
        found = variants(mm.group(2))
        if not found:
            return m.group(0)
        srcset = ", ".join(f"{mm.group(1)}resp/{name} {w}w" for w, name in found)
        tag = m.group(0)
        sizes = next((v for rx, v in SIZES if rx.search(tag)), "100vw")
        if "sizes=" not in attrs:
            attrs += f' sizes="{sizes}"'
        return f'<img{attrs} srcset="{srcset}">'

    return IMG_RE.sub(stamp, html)


# --------------------------------------------------------------------- links
LINK_RE = re.compile(r'(href|src)="([^"#?]+\.html)((?:[#?][^"]*)?)"')
ASSET_RE = re.compile(r'(href|src)="(assets/)')


def page_css(meta, base):
    """Per-archetype stylesheets, named by the fragment's own front matter.

    `css: services` in a fragment loads assets/css/page-services.css and only
    there. The signature interactions the brief asks for are page-shaped —
    a branching service map, a pinned process, an artboard wall — and putting
    their rules in main.css would bill all 66 routes for geometry one route
    uses. The shared layer stays the vocabulary every page speaks; this is the
    sentence one page says with it.

    Fingerprinting needs no change: scripts/fingerprint-assets.mjs rewrites any
    CSS or JS reference it finds, by content hash, whatever the filename.
    """
    names = [n.strip() for n in str(meta.get("css", "")).split(",") if n.strip()]
    return "".join(
        f'\n<link rel="stylesheet" href="{base}assets/css/page-{n}.css">'
        for n in names)


LOGOSET_RE = re.compile(r"\{\{logoset:(\w+)(?::([\w,-]+))?\}\}")

# The opening <section> a placeholder sits inside, found by scanning backwards.
SECTION_RE = re.compile(r'<section\b[^>]*>')


def expand_logosets(html, lang, base):
    """Replace `{{logoset:rail}}` / `{{logoset:index:haio}}` in a fragment.

    The fragments are the editorial source and they should name what they want —
    a credibility rail, a capability constellation — not carry a hand-written
    copy of an <img> list that goes stale the moment an asset is approved or
    withdrawn. One table, one renderer, every appearance.

    An optional comma-separated key list after the kind names the marks. Without
    it the set is the collaborations; `{{logoset:index:dpa}}` is how a page
    asks for one specific organisation because that page is about it.

    A plateless mark is refused on a pale band. It has no plate — that is the
    whole point of it — so on #F4F4F4 it renders as nothing at all, and nothing
    at all is precisely what an <img> assertion cannot see. Better to fail the
    build than to ship a section whose subject is an invisible rectangle.
    """
    def render(m):
        kind, keylist = m.group(1), m.group(2)
        keys = [k.strip() for k in keylist.split(",")] if keylist else None
        if keys == ["all"]:
            keys = list(ALL_MARKS)
        if keys:
            unknown = [k for k in keys if k not in ORGS and k not in CLIENT_MARKS]
            if unknown:
                raise SystemExit(f"logoset names no such organisation: {unknown}")
            lit = [k for k in keys if k in PLATELESS]
            if lit:
                opens = SECTION_RE.findall(html[:m.start()])
                if opens and "band--pale" in opens[-1]:
                    raise SystemExit(
                        f"logoset: {lit} takes no plate and cannot sit on "
                        f"a band--pale section — it would render invisible. "
                        f"Move the placeholder to a dark band.")
        return logoset(lang, kind, keys=keys, base=base)

    return LOGOSET_RE.sub(render, html)


CASELINK_RE = re.compile(r'\sdata-case="([\w-]+)"')


def gate_case_links(html):
    """Turn `data-case="case-x"` into the shared Work -> Case transition, but
    only where that project is `full`.

    Brief §9.5 reserves the shared transition for a finished case study, and a
    `summary` project is not one — the flourish would promise a destination the
    route does not yet deliver. Doing it here rather than by deleting the
    attribute from the fragment is the point: the link, its markup and its
    place in the index are untouched, and promoting a project later is the same
    one-word edit in CASE_STATUS that flips its sitemap entry and its robots
    tag. The activation path stays wired up while it is switched off.
    """
    def swap(m):
        return (' data-transition="work-to-case"' if indexable(m.group(1))
                else '')
    return CASELINK_RE.sub(swap, html)


def relink(html, lang, here=None):
    """Point every in-site link at this language's filenames and asset depth."""
    def swap(m):
        target = BY_ANY.get(m.group(2))
        if target is None:
            return m.group(0)
        target = served(target, lang, here)
        return f'{m.group(1)}="{SLUGS[target][lang]}{m.group(3)}"'

    html = LINK_RE.sub(swap, html)
    if lang != "hu":
        html = ASSET_RE.sub(lambda m: f'{m.group(1)}="../assets/', html)
    return html


# ------------------------------------------------------------------ inline js
# The site is served under `script-src 'self'` with no 'unsafe-inline' (see the
# CSP block in netlify.toml), so an inline <script> is refused by the browser.
# A CSP refusal is not a JavaScript error: nothing throws, nothing rejects, the
# console stays clean and the page simply renders empty. The quote wizard
# shipped that way in all three languages and was dead in production.
#
# So any executable inline script a fragment carries is written out as a real
# file instead. A <script> with a `type` is a data block (the i18n JSON), not
# code, and is left where it is.
INLINE_JS_RE = re.compile(
    r'<script(?![^>]*\bsrc=)(?![^>]*\btype=)[^>]*>(.*?)</script>', re.S)


def externalise_js(html, key, lang, base):
    """Move executable inline scripts into assets/js/<key>.<lang>.js.

    Runs after relink(), so the extracted code keeps the localised page links
    and asset depth it would have had inline.
    """
    blocks = [b.strip() for b in INLINE_JS_RE.findall(html) if b.strip()]
    if not blocks:
        return html, None

    name = f"{key}.{lang}.js"
    out = ROOT / "assets" / "js" / name
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")

    # `defer` runs the file after the document is parsed, which is a strictly
    # weaker requirement than the inline version had — it executed mid-body and
    # depended on #app already being above it.
    tag = f'<script src="{base}assets/js/{name}" defer></script>'
    seen = False

    def swap(_m):
        nonlocal seen
        if seen:
            return ""
        seen = True
        return tag

    return INLINE_JS_RE.sub(swap, html), name


# --------------------------------------------------------------------- build
def parse(path):
    raw = path.read_text(encoding="utf-8")
    head, _, body = raw.partition("\n---\n")
    meta = {}
    for line in head.strip().splitlines():
        k, _, v = line.partition(":")
        meta[k.strip()] = v.strip()
    return meta, body.strip()


DICT_HREF_RE = re.compile(r'href="([^"/#?:][^"#?:]*\.html)"')


def check_dict_links(table, lang):
    """Refuse to build if a translation hardcodes a page filename we cannot resolve.

    A dictionary value may contain markup, and several contain a whole <a>. When
    a translator writes the href in the language they are translating INTO, the
    link stops being a Hungarian filename and relink() can no longer place it:
    it is not in the slug table, so it is passed through untouched and ships as
    whatever string was typed. That is invisible until the route is renamed —
    the Hungarian source stays correct, so nothing in HU or in the fragments
    looks wrong — and then it is a 404 on a page nobody edited.

    Eight links were in exactly that state before the SEO ownership pass renamed
    five of the routes they named. The fix is to write the HUNGARIAN filename in
    the translation, the same one the fragment uses, and let relink() localise
    it; this check is what makes that a rule rather than a convention.
    """
    bad = []
    for hu, val in table.items():
        if not isinstance(val, str):
            continue
        for m in DICT_HREF_RE.finditer(val):
            if m.group(1) not in BY_ANY:
                bad.append((m.group(1), hu))
    if bad:
        lines = "\n".join(f"    href=\"{t}\"  in: {k[:60]}" for t, k in sorted(set(bad)))
        sys.exit(f"{lang}: {len(set(bad))} translated link(s) name no known route.\n"
                 f"  Write the Hungarian filename instead — relink() localises it.\n{lines}")


def load_dict(lang):
    """Merge every _build/i18n/*.json. Each file maps a Hungarian string to
    ["<english>", "<german>"]; one file per page keeps them reviewable."""
    if lang == "hu":
        return {}
    col = LANGS.index(lang) - 1
    table = {}
    owner = {}
    for path in sorted(DICTS.glob("*.json")):
        for hu, vals in json.loads(path.read_text(encoding="utf-8")).items():
            if hu.startswith("_"):                        # notes, not strings
                continue
            if isinstance(vals, str):
                vals = [vals, vals]
            if vals[col]:
                key = tr.normalise(hu)
                # One flat namespace merged in filename order, so a key defined
                # twice is silently decided by which file sorts later. That is
                # not theoretical: a Phase 8 file defined "Kezdés" as a CTA
                # label and thereby renamed the questionnaire's Start button in
                # English and German, in generated JS nobody was reading.
                # Disagreements are worth a line of output; agreement is not.
                if key in table and table[key] != vals[col]:
                    print(f"  ! {lang}: '{hu[:48]}' redefined in "
                          f"{path.name} (was {owner[key]}) — later file wins")
                table[key] = vals[col]
                owner[key] = path.name
    if not table:
        print(f"  ! no strings in {DICTS.relative_to(ROOT)} — {lang} stays Hungarian")
    check_dict_links(table, lang)
    return table


# --------------------------------------------------------- the new shell (v2)
#
# The design system of the October 2026 redesign: a light, typography-led
# shell — a floating header, a quiet footer — styled by assets/css/system.css
# and driven by assets/js/shell.js. The rules are written down in
# _build/reports/stratos-redesign/02-design-system.md.
#
# WHICH ROUTES ARE ON IT
# ----------------------
# All of them, and the 404 pages. The homepage moved first (2026-10-16) as the
# proof of concept; once it was approved every other route followed, and the
# original shell — the dark flight deck, the full-screen menu, the altimeter
# rail, the Arrival footer and main.css/chrome.css/motion.css under them — was
# removed. The routes keep their fragments word for word: site.css restyles the
# page vocabulary they are written in, which is what keeps the dictionaries,
# the headings and the internal links exactly as they were.
#
# WHAT THE HOMEPAGE USED TO BE
# ----------------------------
# A React + three.js bundle built by experiments/vite.home.config.ts, which took
# its header, footer and written statement from this file through
# _build/home-chrome.json and its title and description from three hand-written
# shells. It is now an ordinary fragment, _build/pages/index.html, translated by
# the same dictionaries as every other route (_build/i18n/home.json), and its
# <head> is built by the same functions — so the canonical, the hreflang set,
# Open Graph and the JSON-LD come from one place again.
#
# EVERY LINK IS ROOT-ABSOLUTE
# ---------------------------
# The homepage is served as `/`, `/en/` and `/de/`, and a host is free to answer
# `/en` without the slash; a 404 answers at any depth. A relative `about.html`
# resolves wrongly from either. So the chrome is rendered inside `root_links()`
# and the body is run through `_root_absolute()`, on every route alike.

V2_UI = {
    "hu": {
        # The three destinations renamed by the owner, 2026-10-17: Munkáink →
        # Ügyfeleink, Szolgáltatások → Megoldásaink, Rólunk → A Stratos; EN and
        # DE carry the same meaning. Only the navigation's words changed: the
        # pages keep their addresses, titles and headings.
        "nav": (("work", "Ügyfeleink"), ("services", "Megoldásaink"),
                ("about", "A Stratos"), ("blog", "Blog")),
        "contact": "Kapcsolat",
        "menu": "Menü", "close": "Bezárás", "menu_aria": "Menü megnyitása",
        # Third copy pack (2026-10-24, tone): the footer no longer repeats
        # „egyedi kódból” on every page; the pages say it once where it counts.
        "tagline": "Weboldal, keresőoptimalizálás, hirdetés, 3D. "
                   "Egy csapat, egy felelős.",
        "pages": "Oldalak",
        "close_head": "Ha nagy a tét, beszéljünk.",
        # The O2-voice rewrite (2026-10-30): the homepage's own close, without
        # its quote sentence, so every page ends on the same invitation.
        "close_lede": "Írd le pár mondatban, mit csinálsz, és honnan jönnek ma "
                      "az ügyfeleid. Egy rövid, ingyenes beszélgetésben elmondjuk, "
                      "mi segítene, és azt is, mi nem.",
        "close_mail": 'vagy írj nekünk: <a href="mailto:hello@stratosweb.hu">hello@stratosweb.hu</a>',
    },
    "en": {
        "nav": (("work", "Clients"), ("services", "Solutions"),
                ("about", "Stratos"), ("blog", "Insights")),
        "contact": "Contact",
        "menu": "Menu", "close": "Close", "menu_aria": "Open the menu",
        "tagline": "Websites, SEO, advertising, 3D. One team, one owner.",
        "pages": "Pages",
        "close_head": "High stakes? Let’s talk.",
        "close_lede": "Write a few sentences about what you do and where your clients "
                      "come from today. In a short, free conversation we’ll tell you "
                      "what would help, and what wouldn’t.",
        "close_mail": 'or write to us: <a href="mailto:hello@stratosweb.hu">hello@stratosweb.hu</a>',
    },
    "de": {
        "nav": (("work", "Kunden"), ("services", "Lösungen"),
                ("about", "Stratos"), ("blog", "Insights")),
        "contact": "Kontakt",
        "menu": "Menü", "close": "Schließen", "menu_aria": "Menü öffnen",
        "tagline": "Website, SEO, Werbung, 3D. Ein Team, ein Verantwortlicher.",
        "pages": "Seiten",
        "close_head": "Viel auf dem Spiel? Dann sprechen wir.",
        "close_lede": "Schreiben Sie in ein paar Sätzen, was Sie tun und woher Ihre "
                      "Kunden heute kommen. In einem kurzen, kostenlosen Gespräch "
                      "sagen wir Ihnen, was helfen würde, und auch, was nicht.",
        "close_mail": 'oder schreiben Sie uns: <a href="mailto:hello@stratosweb.hu">hello@stratosweb.hu</a>',
    },
}

# One arrow glyph for the new system. Sized by `.arrow` in system.css, so it can
# never collapse to 0×0 the way an unsized SVG inside a foreign stylesheet did.
ARROW_V2 = ('<svg class="arrow" viewBox="0 0 16 16" fill="none" aria-hidden="true" '
            'focusable="false"><path d="M2.5 8h10.5M9 3.5 13.5 8 9 12.5" '
            'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" '
            'stroke-linejoin="round"/></svg>')

SHELL_V2 = """<!DOCTYPE html>
<html lang="{{lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#F3F2EE">
<title>{{title}}</title>
<meta name="description" content="{{desc}}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/assets/img/favicon-192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">{{robots}}{{alternates}}{{social}}{{jsonld}}
{{fontpreload}}
<link rel="stylesheet" href="/assets/css/type.css">
<link rel="stylesheet" href="/assets/css/system.css">{{extra_css}}
<script id="i18n" type="application/json">{{i18n}}</script>
<!-- The lead controller, for the footer form, and the shell: header, light
     states, the one-active-surface switcher. Both deferred, neither needed for
     the page to read or to navigate. There is no other script on this page
     besides measurement, which waits for consent. -->
<script src="/assets/js/lead.js" defer></script>{{analytics}}
<script src="/assets/js/shell.js" defer></script>
</head>
<body class="sys" data-page-key="{{pagekey}}">
<a class="skip" href="#main">{{skip}}</a>
{{header}}
<main id="main" tabindex="-1">
{{body}}
</main>
{{close}}
{{footer}}
</body>
</html>
"""

# The header. A floating bar: the mark, the languages, one action and the menu,
# on every screen. The menu is one full-page sheet for every width (owner,
# 2026-10-17): the destinations centred in Aboreto over a drifting deck of
# clouds. The sheet sits beside the box, not in it, because the box's backdrop
# filter would make it the containing block of anything fixed inside it.
# `data-nosnippet` sits on <div>/<span> inside the landmarks, never on them,
# because that is the only place Google honours it.
HEADER_V2 = """<header class="hdr" data-hdr>
  <div class="hdr__box">
    <div class="hdr__bar">
      <a class="brand" href="{{home}}" aria-label="{{brand_aria}}"><img src="/assets/img/plane-cursor.png" alt=""><span class="brand__wm" data-nosnippet>Stratos</span></a>
      <div class="hdr__end" data-nosnippet>
        {{langs}}
        <a class="btn btn--sm hdr__cta" href="{{quote}}">{{start}}</a>
        <button class="hdr__menu" type="button" aria-expanded="false" aria-controls="hdr-sheet" aria-label="{{menu_aria}}" data-label-open="{{menu_aria}}" data-label-close="{{close}}"><span class="hdr__menu-t" aria-hidden="true">{{menu}}</span><span class="hdr__bars" aria-hidden="true"><i></i><i></i></span></button>
      </div>
    </div>
  </div>
  <div class="hdr__sheet" id="hdr-sheet" hidden>
    <div class="sheet__sky" aria-hidden="true"></div>
    <nav class="sheet__nav" aria-label="{{nav_aria}}">
      <div data-nosnippet>
        <ul class="sheet__primary">{{sheet_nav}}
        </ul>
        <ul class="sheet__svc" aria-label="{{services}}">{{sheet_svc}}
        </ul>
      </div>
    </nav>
    <div class="sheet__end" data-nosnippet>
      {{langs}}
      <a class="btn" href="{{quote}}">{{start}}</a>
    </div>
  </div>
</header>"""

# The footer. Everything the old one carried that a visitor or a crawler uses —
# the newsletter form and its honeypot, e-mail and phone, the four profiles the
# JSON-LD names, the local links, the consent switch, the language switcher —
# and none of the instrument: no convergence trace, no ceiling, no "return to
# 0 m". No postal address since 2026-10-23: clients are not received at an
# office (owner, DONTESEK 9), so the office line went, and the seat is stated
# where the law asks for it, on /impresszum, and nowhere else.
FOOTER_V2 = """<footer class="ftr">
  <div class="wrap" data-nosnippet>
    <div class="ftr__top">
      <div>
        <a class="brand" href="{{home}}" aria-label="{{brand_aria}}"><img src="/assets/img/plane-cursor.png" alt=""><span class="brand__wm">Stratos</span></a>
        <p class="ftr__line">{{tagline}}</p>
      </div>
      <form class="ftr__nl" data-lead="newsletter">
        <p class="t-small">{{nl_lede}}</p>
        <label class="vh" for="nl">{{nl_label}}</label>
        <div class="ftr__field">
          <input id="nl" type="email" name="email" placeholder="{{nl_placeholder}}" autocomplete="email" required>
          <button class="btn btn--sm" type="submit">{{nl_button}}</button>
        </div>
        <div class="hp" aria-hidden="true">
          <label for="hp-foot">Company website</label>
          <input id="hp-foot" type="text" name="company_website" tabindex="-1" autocomplete="off">
        </div>
        <p class="ftr__note form__note" role="status"></p>
      </form>
    </div>
    <div class="ftr__grid">
      <div>
        <p class="ftr__h">{{f_pages_h}}</p>
        <ul>{{f_pages}}
        </ul>
      </div>
      <div>
        <p class="ftr__h">{{f_services}}</p>
        <ul>{{f_svc}}
        </ul>
      </div>
      <div>
        <p class="ftr__h">{{f_contact}}</p>
        <ul>
          <li><a href="mailto:hello@stratosweb.hu">hello@stratosweb.hu</a></li>
          <li><a href="tel:+36305848024">+36 30 584 8024</a></li>
        </ul>
        <ul class="ftr__status">
          <li>{{st_reply}}</li>
          <li>{{st_where}}</li>
          <li>{{st_langs}}</li>
        </ul>
      </div>
      <div>
        <p class="ftr__h">{{f_social}}</p>
        <ul>
          <li><a href="https://www.linkedin.com/company/stratos-media-agency" target="_blank" rel="noopener">LinkedIn</a></li>
          <li><a href="https://www.instagram.com/stratosweb/" target="_blank" rel="noopener">Instagram</a></li>
          <li><a href="https://www.facebook.com/profile.php?id=61590329356257" target="_blank" rel="noopener">Facebook</a></li>
          <li><a href="https://maps.google.com/?cid=2524074190501925711" target="_blank" rel="noopener">{{f_gbp}}</a></li>
        </ul>
      </div>
    </div>
    <div class="ftr__bottom">
      <span>{{f_rights}}</span>
      <span class="ftr__legal"><a href="{{privacy}}">{{f_privacy}}</a><a href="{{imprint}}">{{f_imprint}}</a>{{f_consent}}</span>
      <span class="ftr__end">{{f_langs}}<img src="/assets/img/gdpr.png" alt="GDPR Ready"></span>
    </div>
  </div>
</footer>"""


def build_header_v2(lang, key):
    """The v2 header for one route. Call inside `root_links()`."""
    u, v = UI[lang], V2_UI[lang]
    current = lambda k: ' aria-current="page"' if k == key else ""
    sheet_nav = "".join(
        f'\n          <li><a href="{href(lang, k)}"{current(k)}>{label}</a></li>'
        for k, label in (*v["nav"], ("contact", v["contact"])))
    sheet_svc = "".join(
        f'\n          <li><a href="{href(lang, k)}"{current(k)}>{u["svc"][k][0]}</a></li>'
        for k in NAV_SERVICES)
    return render(HEADER_V2, dict(
        home=href(lang, "index"), brand_aria=u["brand_aria"],
        nav_aria=u["nav_aria"],
        langs=build_langs(lang, key),
        quote=href(lang, "quote"), start=u["p85"]["start"],
        menu=v["menu"], close=v["close"], menu_aria=v["menu_aria"],
        sheet_nav=sheet_nav, services=u["services"], sheet_svc=sheet_svc,
    ))


def build_footer_v2(lang, key):
    """The v2 footer for one route. Call inside `root_links()`."""
    u, v = UI[lang], V2_UI[lang]
    p = u["p85"]
    pages = "".join(
        f'\n          <li><a href="{href(lang, k)}">{u["menu"][k]}</a></li>'
        for k in ("about", "work", "blog", "contact", "quote", "booking"))
    # The search-optimised-website page and the local hub are Hungarian only
    # (HU_ONLY), so are their links; the first sits after the SEO service it
    # belongs with.
    svc = f'\n          <li><a href="{href(lang, "services")}">{u["svc_all"]}</a></li>'
    for k in SERVICES:
        svc += f'\n          <li><a href="{href(lang, k)}">{u["svc"][k][0]}</a></li>'
        if k == "seo" and lang == "hu":
            svc += f'\n          <li><a href="{href(lang, "seo-web")}">Keresőoptimalizált weboldal</a></li>'
    if lang == "hu":
        svc += f'\n          <li><a href="{href(lang, "local-hub")}">Hol dolgozunk</a></li>'
    return render(FOOTER_V2, dict(
        home=href(lang, "index"), brand_aria=u["brand_aria"],
        tagline=v["tagline"],
        nl_lede=u["nl_lede"], nl_label=u["nl_label"],
        nl_placeholder=u["nl_placeholder"], nl_button=u["nl_button"],
        f_pages_h=v["pages"], f_pages=pages,
        f_services=u["services"], f_svc=svc,
        f_contact=u["f_contact"], f_social=u["f_social"], f_gbp=u["f_gbp"],
        st_reply=p["st_reply"],
        st_where=p["st_where"],
        st_langs=p["st_langs"],
        f_rights=u["f_rights"],
        privacy=href(lang, "privacy"), f_privacy=u["f_privacy"],
        imprint=href(lang, "imprint"), f_imprint=u["f_imprint"],
        # Ships `hidden`; assets/js/consent.js reveals it, so it is never a dead
        # control when scripting is unavailable.
        f_consent=(
            f'<button class="ftr__consent" type="button" data-consent-settings hidden>'
            f'{u["js"]["consent_settings"]}</button>'
            if (analytics_config() or {}).get("requireConsent") else ""
        ),
        f_langs=build_langs(lang, key),
    ))


# The closing scene every page ends on, unless the page already ends on one of
# its own. It replaces the old Arrival band: one question in the page's own
# archetype, one action — on the graphite field that is the page's one dark
# moment. Outside <main>, like the Arrival was, and kept out of search
# snippets: it is the site's sentence, not the page's.
#
# Since the second copy pack (2026-10-24) a closing band is a heading, one
# sentence, the one button and, under it as text, the e-mail address — the
# only place a page names it. The link to the work or the services that sat
# beside the button went: one way to the quote, nothing competing with it.
CLOSE_V2 = """<section class="pclose" aria-labelledby="pclose-h" data-nosnippet>
  <div class="pclose__frame">
    <div class="pclose__surface on-dark light-field">
      <h2 class="pclose__h t-statement" id="pclose-h">{{head}}</h2>
      <div class="pclose__foot">
        <p class="pclose__lede t-lead">{{lede}}</p>
        <div class="pclose__end">
          <p class="pclose__act"><a class="btn btn--light" href="{{quote}}" data-cta-placement="closing">{{start}}{{arrow}}</a></p>
          <p class="pclose__mail t-small">{{mail}}</p>
        </div>
      </div>
    </div>
  </div>
</section>"""

# Which closing question a route asks: a service page asks a service question,
# an article an article question, so the same scene reads as this page's
# conclusion rather than as one block stamped on sixty routes.
CLOSE_ARCHETYPE = {
    **{k: "cta_service" for k in SERVICES},
    "branding": "cta_service", "services": "cta_service", "seo-web": "cta_service",
    **{k: "cta_service" for k in HU_ONLY},
    "work": "cta_work", **{k: "cta_work" for k in CASES},
    "about": "cta_about", "impact": "cta_about",
    **{k: "cta_article" for k in POSTS}, "blog": "cta_article",
}
# A route whose reader is not a business owner gets its own closing line. The
# Impact Program speaks to nonprofits, in the page's ti-form, and promises
# only what the page does: a conversation after selection.
CLOSE_LEDE = {
    "impact": {
        "hu": "Írjátok le pár mondatban, mivel foglalkozik a szervezetetek, és "
              "kiknek segítetek. A kiválasztás után átbeszéljük, mire van "
              "szükségetek.",
        "en": "Write a few sentences about what your organisation does and who "
              "you help. Once you’re selected, we talk through what you need.",
        "de": "Schreiben Sie in ein paar Sätzen, was Ihre Organisation tut und "
              "wem Sie helfen. Nach der Auswahl besprechen wir, was Sie brauchen.",
    },
}
# Routes that end without it: the questionnaire is the destination, the contact
# page is a form, legal text is not a sales page.
NO_CLOSE = {"index", "quote", "contact", "booking", "privacy", "imprint", "404"}
_SECTIONS_RE = re.compile(r"<section\b[^>]*>.*?</section>", re.S)


def ends_on_launch(body):
    """Does the fragment's last section carry its own closing (dark) launch?"""
    sections = _SECTIONS_RE.findall(body)
    return bool(sections) and bool(
        re.search(r'class="launch(?![^"]*launch--quiet)[^"]*"', sections[-1]))


def build_close_v2(lang, key):
    """The closing scene for one route, or "". Call inside `root_links()`."""
    u, v = UI[lang], V2_UI[lang]
    head = u["p85"][CLOSE_ARCHETYPE[key]] if key in CLOSE_ARCHETYPE else v["close_head"]
    return render(CLOSE_V2, dict(
        head=head, lede=CLOSE_LEDE.get(key, {}).get(lang, v["close_lede"]),
        quote=href(lang, "quote"), start=u["p85"]["start"], arrow=ARROW_V2,
        mail=v["close_mail"],
    ))


_ASSET_REL_RE = re.compile(r'(\s(?:href|src)=")assets/')


def render_v2(lang, key, title, desc, meta, body, table, js, *,
              footer=True, head=None, chrome_key=None):
    """One route on the shell: the whole document, root-absolute.

    `head` replaces the route's robots/alternates/social/JSON-LD (the 404 pages
    carry none of the last three); `chrome_key` is the route the header and
    footer are drawn for when the document is not a route of its own.
    """
    # Assets first, before relink() can give them a `../` they would then have
    # to lose again; srcset is stamped from these paths later.
    body = _ASSET_REL_RE.sub(r"\1/assets/", body)
    chrome = chrome_key or key
    with root_links():
        header = build_header_v2(lang, chrome)
        foot = build_footer_v2(lang, chrome) if footer else ""
        close = ("" if key in NO_CLOSE or not footer or ends_on_launch(body)
                 else build_close_v2(lang, key))
    if head is None:
        head = dict(
            robots='\n<meta name="robots" content="max-image-preview:large">'
                   if locale_indexable(key, lang)
                   else '\n<meta name="robots" content="noindex, follow">',
            alternates=build_alternates(key, lang),
            social=build_social(lang, key, title, desc, meta, body, table),
            jsonld=build_structured_data(lang, key, title, desc, meta, body, table),
        )
    # The homepage is its own composition; every other document speaks the
    # shared page vocabulary in site.css, plus the stylesheet its front matter
    # names (`css: build` -> page-build.css).
    sheets = ["home"] if key == "index" else ["site"]
    extra_css = "".join(f'\n<link rel="stylesheet" href="/assets/css/{n}.css">' for n in sheets)
    extra_css += page_css(meta, "/")
    html = render(SHELL_V2, dict(
        lang=lang, title=title, desc=desc, **head,
        fontpreload=build_font_preload(lang, "/"),
        extra_css=extra_css,
        i18n=json.dumps(js, ensure_ascii=False),
        analytics=analytics_head("/"),
        pagekey=key, skip=UI[lang]["skip"],
        header=header, body=body, close=close, footer=foot,
    ))
    # The fragment links Hungarian filenames; relink() localises them, and
    # _root_absolute() resolves them from the route's own directory.
    return _root_absolute(relink(html, lang, key), lang)


# ===================================================================== 404
#
# Phase 9, Workstream I. A real not-found page, one per locale.
#
# WHY THIS IS A PAGE AND NOT A REDIRECT
# Sending every missing URL to the homepage answers 200 for a page that does not
# exist. A crawler then indexes the homepage under a dozen dead addresses, and a
# visitor who mistyped is told nothing at all — they simply arrive somewhere
# else and have to work out that they did. Netlify serves `404.html` from the
# publish root with a real 404 status. It does NOT pick `<dir>/404.html` for
# paths under that directory by itself (measured 2026-10-10: /en/nonexistent
# answered the Hungarian page), so the last two rules in netlify.toml map
# /en/* and /de/* to their own 404 with status 404.
#
# Every href and src in it is ROOT-ABSOLUTE. The same document answers for a
# missing URL at any depth — /en/a/b/c — where a relative `../assets/css/…`
# resolves to /en/a/assets/… and the page arrives with no stylesheet and no
# script. See `_root_absolute`.
#
# WHAT IT DELIBERATELY DOES NOT DO
#   * no automatic redirect, of any delay;
#   * no search field. The site has no search, and a box that does nothing when
#     you type in it is worse than the absence of a box;
#   * no WebGL. The journey is the homepage's, and a 3D scene is not the right
#     answer to "the thing you asked for is not here";
#   * no canonical, no hreflang, no Open Graph and no structured data. All four
#     are statements about a page, and there is no page. `noindex, follow` is
#     the whole of what it has to say to a crawler.
#
# It carries the site chrome, so the four routes below are reachable and so it
# keeps looking like the site without a second stylesheet to maintain.

NOT_FOUND = {
    "hu": {
        "title": "Az oldal nem található | Stratos",
        "eyebrow": "404 — nincs ilyen oldal",
        "head": "Ez az oldal nincs meg.",
        "lede": "Vagy elírás történt a címben, vagy azóta átkerült máshova. "
                "Innen a négy leggyakoribb célpont egy kattintás:",
        "links": [("index", "Kezdőlap"), ("services", "Megoldásaink"),
                  ("work", "Ügyfeleink"), ("contact", "Kapcsolat")],
    },
    "en": {
        "title": "Page not found | Stratos",
        "eyebrow": "404 — no such page",
        "head": "This page isn’t here.",
        "lede": "Either the address has a typo in it, or the page has moved "
                "since you last saw it. The four most likely destinations:",
        "links": [("index", "Home"), ("services", "Solutions"),
                  ("work", "Clients"), ("contact", "Contact")],
    },
    "de": {
        "title": "Seite nicht gefunden | Stratos",
        "eyebrow": "404 — keine solche Seite",
        "head": "Diese Seite gibt es nicht.",
        "lede": "Entweder ist ein Tippfehler in der Adresse, oder die Seite ist "
                "inzwischen umgezogen. Die vier wahrscheinlichsten Ziele:",
        "links": [("index", "Startseite"), ("services", "Lösungen"),
                  ("work", "Kunden"), ("contact", "Kontakt")],
    },
}

NOT_FOUND_BODY = """
  <section class="phead phead--article">
    <div class="wrap">
      <p class="crumbs">{{eyebrow}}</p>
      <h1 class="display h-md">{{head}}</h1>
      <p class="lede" style="max-width:56ch">{{lede}}</p>
      <nav class="related" aria-label="{{nav_aria}}">
        <ul>{{links}}
        </ul>
      </nav>
    </div>
  </section>"""


_REL_REF_RE = re.compile(r'(\s(?:href|src)=")(?![/#]|[a-z][a-z0-9+.-]*:)([^"]*)"')


def _root_absolute(doc, lang):
    """Rewrite every relative href/src in `doc` to a root-absolute path, as the
    document resolves it from its own directory (/ or /en/ or /de/)."""
    import posixpath
    here = "/" if lang == "hu" else f"/{lang}/"

    def fix(m):
        ref = m.group(2)
        cut = min([i for i in (ref.find("?"), ref.find("#")) if i >= 0], default=len(ref))
        path, tail = ref[:cut], ref[cut:]
        resolved = posixpath.normpath(posixpath.join(here, path)) if path else here
        if path.endswith("/") and not resolved.endswith("/"):
            resolved += "/"
        return f'{m.group(1)}{resolved}{tail}"'
    return _REL_REF_RE.sub(fix, doc)


def build_not_found(lang):
    """The 404 document for one locale."""
    u = UI[lang]
    t = NOT_FOUND[lang]
    links = "".join(
        f'\n          <li><a href="{href(lang, key)}">{label}</a></li>'
        for key, label in t["links"])
    body = render(NOT_FOUND_BODY, dict(
        eyebrow=t["eyebrow"], head=t["head"], lede=t["lede"],
        nav_aria=u["nav_aria"], links=links))
    # Not a route key, and deliberately not one of the real ones: an event
    # reported as `contact` from a 404 is worse than one reported as `404`.
    # No alternates, no canonical, no Open Graph, no JSON-LD. See above.
    return render_v2(
        lang, "404", t["title"], t["lede"], {}, body, None,
        dict(u["js"], locale=u["locale"]),
        head=dict(robots='\n<meta name="robots" content="noindex, follow">',
                  alternates="", social="", jsonld=""),
        chrome_key="index")


def write_not_found():
    for lang in LANGS:
        outdir = ROOT if lang == "hu" else ROOT / lang
        outdir.mkdir(exist_ok=True)
        (outdir / "404.html").write_text(build_not_found(lang), encoding="utf-8")
    print(f"404: {len(LANGS)} pages")


_PAGEKEY_RE = re.compile(rb'data-page-key="([^"]+)"')


def prune_renamed(outdir, lang):
    """Delete pages this generator wrote under a slug it no longer uses.

    Renaming a slug writes the new file and leaves the old one sitting there,
    and on Netlify a leftover file is worse than untidy: static files win over
    redirects, so `/en/services` kept answering 200 from the stale copy and the
    301 declared for it never fired. The stale copy also still carried
    `<link rel="canonical" href=".../en/services">`, so the old URL went on
    nominating itself while the new one nominated itself too — the exact
    duplicate the rename existed to remove. Five English and three German
    routes were in that state after the SEO ownership pass.

    The test is the page's own `data-page-key`, not the filename: a file is
    stale only if THIS generator wrote it (the attribute is in SHELL_V2 and
    nothing else emits it) and the route it names is now served from a
    different filename. That is why a hand-written page, an asset, or one of
    the `<name> 2.html` copies iCloud leaves behind is never a candidate —
    none of them carry the attribute at all.
    """
    live = {SLUGS[k][lang] for k in SLUGS} | {"404.html"}
    for f in sorted(outdir.glob("*.html")):
        if f.name in live:
            continue
        m = _PAGEKEY_RE.search(f.read_bytes())
        if m and m.group(1).decode() in SLUGS:
            f.unlink()
            print(f"  pruned {lang}/{f.name} -> now {SLUGS[m.group(1).decode()][lang]}")


def write_route_manifest(updated=None):
    """The slug table, as data, for the tools downstream of this script.

    scripts/assemble.mjs used to carry a hand-copied duplicate of SLUGS to build
    the sitemap from, with a comment admitting it was mirrored rather than
    guessed. Phase 8 more than doubles the route count, and a hand-mirrored copy
    of a 23-entry table is a sitemap that silently goes stale. It is emitted
    here instead, by the one place that actually owns the mapping.
    """
    (Path(__file__).resolve().parent / "routes.json").write_text(
        json.dumps({"langs": list(LANGS), "slugs": SLUGS,
                    # The canonical URL of each route, per language, as
                    # `absolute()` decides it. The sitemap is built from THIS
                    # and not from `slugs`, because for the homepage the two
                    # differ: the file is `index.html` and the canonical is `/`.
                    # Deriving the sitemap from filenames is what put three
                    # self-disclaiming URLs in it before Phase 9.
                    "canonical": {k: {l: absolute(l, k) for l in LANGS}
                                  for k in SLUGS},
                    "status": {k: case_status(k) for k in SLUGS},
                    # Routes that are indexable in some languages and not
                    # others. assemble.mjs drops these from the sitemap and
                    # scripts/seo-audit.mjs stops demanding an hreflang for
                    # them; see LOCALE_NOINDEX above for why the list is what
                    # it is.
                    "localeNoindex": {k: list(v)
                                      for k, v in sorted(LOCALE_NOINDEX.items())},
                    # Routes with NO English or German file at all (see
                    # HU_ONLY). Anything that walks every language's file
                    # skips the two that are not there.
                    "huOnly": list(HU_ONLY),
                    # The last text change of each post's Hungarian fragment,
                    # from its front matter (_build/stamp_dates.py). The
                    # sitemap uses it as <lastmod> for the HU URL only: the
                    # EN/DE text lives in shared dictionaries whose history
                    # is not per post, so for them no date is claimed.
                    "updated": dict(sorted((updated or {}).items()))},
                   ensure_ascii=False, indent=1),
        encoding="utf-8")


def write_newsletter_feed(frags):
    """The articles and case studies, as data, for the newsletter's announcements.

    netlify/functions/mail-automations.mjs reads this file from the live site
    every ten minutes; a key it has not seen before becomes one campaign per
    language (20261019000200_email_automations.sql). So a new post or case
    study is announced by deploying it, and nothing else. Only what a reader
    can reach goes in: every post, and every case study that is not a draft —
    in each language whose title has a translation, at its canonical URL.
    """
    tables = {lang: load_dict(lang) for lang in LANGS}
    items = []
    for kind, keys in (("post", POSTS), ("case", CASES)):
        for key in keys:
            if kind == "case" and case_status(key) == "draft":
                continue
            meta, _ = frags[SLUGS[key]["hu"][:-5]]
            title = re.sub(r"\s*\|\s*Stratos\s*$", "", meta.get("title", "")).strip()
            desc = meta.get("desc", "").strip()
            langs = {}
            for lang in LANGS:
                if lang != "hu" and (key in HU_ONLY or key in LOCALE_NOINDEX and lang in LOCALE_NOINDEX[key]):
                    continue
                table = tables[lang]
                if lang != "hu" and tr.normalise(meta.get("title", "")) not in table and tr.normalise(title) not in table:
                    continue
                full = table.get(tr.normalise(meta.get("title", ""))) if lang != "hu" else None
                t = re.sub(r"\s*\|\s*Stratos\s*$", "", full).strip() if full else (table.get(tr.normalise(title), title) if lang != "hu" else title)
                d = table.get(tr.normalise(desc), desc) if lang != "hu" else desc
                langs[lang] = {"title": t, "desc": d, "url": absolute(lang, key)}
            if langs:
                items.append({"key": key, "type": kind, "published": meta.get("published"), "langs": langs})
    out = ROOT / "assets" / "data" / "newsletter-feed.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"items": items}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def main():
    if not PAGES.is_dir():
        sys.exit(f"missing {PAGES}")

    frags = {f.stem: parse(f) for f in sorted(PAGES.glob("*.html"))}
    unknown = set(frags) - {v["hu"][:-5] for v in SLUGS.values()}
    if unknown:
        sys.exit(f"fragments with no slug entry: {', '.join(sorted(unknown))}")
    # The reverse is just as much a bug: a slug with no fragment produces a
    # nav link, a sitemap entry and an hreflang set pointing at a 404.
    missing_frag = {k for k, v in SLUGS.items() if v["hu"][:-5] not in frags}
    if missing_frag:
        sys.exit(f"slug entries with no fragment: {', '.join(sorted(missing_frag))}")

    write_route_manifest({BY_HU[stem + ".html"]: meta["updated"][:10]
                          for stem, (meta, _) in frags.items()
                          if meta.get("updated") and stem + ".html" in BY_HU})
    write_not_found()
    write_newsletter_feed(frags)

    for lang in LANGS:
        table = load_dict(lang)
        missing = []
        scripts = []
        outdir = ROOT if lang == "hu" else ROOT / lang
        outdir.mkdir(exist_ok=True)
        # HU output shares the repository root with hand-written files, so it is
        # pruned by the same key test rather than being exempt from it.
        prune_renamed(outdir, lang)
        u = UI[lang]
        js = dict(u["js"], locale=u["locale"])

        for stem, (meta, body) in frags.items():
            key = BY_HU[stem + ".html"]
            if key in HU_ONLY and lang != "hu":
                continue
            title = meta.get("title", "Stratos")
            desc = meta.get("desc", "")
            # Logo sets are expanded before translation. The token itself is
            # not a sentence, and what it produces is organisation names and
            # asset paths — feed either to the translator and they arrive in
            # missing-en.json as strings nobody can translate.
            body = expand_logosets(body, lang, "/")
            body = gate_case_links(body)
            if table:
                title = table.get(tr.normalise(title), title)
                desc = table.get(tr.normalise(desc), desc)
                body = tr.apply(body, table, missing)
            if key.startswith("post-"):
                body = dress_byline(body, lang, meta)
            if "<!--legal-note-->" in body:
                note = LEGAL_NOTE[lang]
                body = body.replace("<!--legal-note-->",
                                    note % cross(lang, "hu", key) if note else "")

            body = localize_covers(body, lang)
            page_meta = meta
            if lang != "hu" and meta.get("og_image"):
                page_meta = dict(meta, og_image=localize_covers(meta["og_image"], lang))

            show_footer = meta.get("footer", "yes").lower() not in ("no", "false", "0")
            html = render_v2(lang, key, title, desc, page_meta, body, table, js,
                             footer=show_footer)
            html, script = externalise_js(html, key, lang, "/")
            html = stamp_srcset(stamp_images(html))
            if script:
                scripts.append(script)
            (outdir / SLUGS[key][lang]).write_text(html, encoding="utf-8")

        where = "/" if lang == "hu" else f"/{lang}/"
        note = f"  ({len(missing)} untranslated)" if missing else ""
        count = len(frags) - (0 if lang == "hu" else sum(1 for k in HU_ONLY if SLUGS[k]["hu"][:-5] in frags))
        print(f"{lang}: {count} pages -> {where}{note}")
        if scripts:
            print(f"  inline js -> assets/js/{', '.join(sorted(scripts))}")
        # not inside i18n/ — that folder is only ever read as dictionaries
        report = DICTS.parent / f"missing-{lang}.json"
        if missing:
            report.write_text(
                json.dumps({m: ["", ""] for m in missing}, ensure_ascii=False, indent=1),
                encoding="utf-8")
        elif report.exists():
            report.unlink()


if __name__ == "__main__":
    main()
