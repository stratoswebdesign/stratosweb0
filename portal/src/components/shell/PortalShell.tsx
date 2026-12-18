import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useMatch } from 'react-router-dom';
import {
  Activity, Building2, CalendarCheck, CalendarClock, ChartLine, Clock, FileStack, FolderKanban, HeartHandshake, Image, Inbox, LayoutDashboard, LifeBuoy, LogOut,
  ArrowDownUp, Mail, Menu, NotebookPen, ReceiptText, RefreshCw, ScrollText, Settings, Sparkles, Target, Trash2, Users, Wallet, X,
} from 'lucide-react';
import { useAuth } from '@/features/auth/AuthProvider';
import { ThemeSwitch } from '@/components/ThemeSwitch';
import { LanguageSwitch } from '@/features/i18n/LanguageGate';
import { can, canAccess, ROLE_LABELS, type Capability } from '@/lib/permissions';
import { useScope } from '@/lib/scope';
import { useHasIssuer } from '@/lib/billing';
import { useTheme } from '@/lib/theme';
import { supabase } from '@/lib/supabase';
import { useHealth } from '@/lib/health';
import { ENVIRONMENTS, RANGES } from '@/lib/analytics';
import { Button, Select, Skeleton, cn } from '@/components/ui';
import { t } from '@/lib/i18n';

/**
 * The Control Room shell.
 *
 * ## The navigation: sections, and their screens as tabs
 *
 * Seven sections and one Settings below a divider (SECTIONS and ADMIN below,
 * 2026-12-18). A section's sidebar link opens its first screen; its screens
 * are a tab row at the top of each of them (SectionTabs), so the sidebar says
 * which part of the business you are in and the tabs say which screen. Every
 * screen keeps its own address.
 *
 * ## The command bar
 *
 * Application chrome, not a page header. It holds the one thing that says where
 * you are and the two controls that change what every data screen is showing —
 * the period and the deployment — so that those read as global state rather
 * than as furniture belonging to whichever screen happened to draw them.
 */

interface NavItem { to: string; label: string; icon: typeof LayoutDashboard; cap: Capability; /** Shown only to an account that invoices as somebody (billing_issuers). */ issuerOnly?: boolean }
interface NavSection { label: string; icon: typeof LayoutDashboard; items: NavItem[] }

/**
 * THE SECTIONS (2026-12-18 — the owner: "már el lehet tévedni a Portálban").
 *
 * The Portal had grown to 23 menu items — sixteen products and seven records —
 * one per screen, in one long list. Now the sidebar holds seven SECTIONS and
 * one Settings; a section's screens are its TABS, drawn at the top of each of
 * them (SectionTabs). Every screen and every address stays as it was: nothing
 * is removed, it moves under the question it answers.
 *
 *     Dashboard   what is happening right now
 *     To do       what I do today     Today · Bookings · Notes · Hours
 *     Sales       who could buy       Leads · Opportunities
 *     Clients     who we work for
 *     Projects    what we deliver     Projects · Impact · Documents
 *     Finance     the money           Revenue · Invoicing
 *     Marketing   who finds us        Analytics · Newsletter · Case studies
 *     ─────
 *     Settings    the Portal itself   Settings · Users · Activity · System ·
 *                                     Help centre · Import & export · Trash
 *
 * A section shows only the tabs this account may open (the capability, and
 * Invoicing only to an issuer); a section with none is not drawn; one with a
 * single tab is drawn under that tab's own name and has no tab row. The
 * sidebar link goes to the section's first tab that may be opened.
 */
const SECTIONS: NavSection[] = [
  { label: 'Dashboard', icon: LayoutDashboard, items: [
    { to: '/',          label: 'Dashboard', icon: LayoutDashboard, cap: 'view_dashboard' },
  ] },
  { label: 'To do', icon: CalendarCheck, items: [
    // What is due today or late: tasks, follow-ups, checkpoints, meetings.
    { to: '/today',     label: 'Today',     icon: CalendarCheck,   cap: 'manage_clients' },
    // Calls booked on the public page and by clients: Google Meet, in the owner's calendar.
    { to: '/bookings',  label: 'Bookings',  icon: CalendarClock,   cap: 'manage_clients' },
    // Working notes and checklists, optionally about a client.
    { to: '/notes',     label: 'Notes',     icon: NotebookPen,     cap: 'manage_clients' },
    // Who worked how many hours, on what — everybody's week.
    { to: '/hours',     label: 'Hours',     icon: Clock,           cap: 'manage_clients' },
  ] },
  { label: 'Sales', icon: Target, items: [
    { to: '/leads',     label: 'Leads',     icon: Inbox,           cap: 'view_leads' },
    // The pipeline: four views of one screen, in a query parameter.
    { to: '/sales',     label: 'Opportunities', icon: Target,      cap: 'view_sales' },
  ] },
  { label: 'Clients', icon: Building2, items: [
    { to: '/clients',   label: 'Clients',   icon: Building2,       cap: 'view_clients' },
  ] },
  { label: 'Projects', icon: FolderKanban, items: [
    { to: '/projects',  label: 'Projects',  icon: FolderKanban,    cap: 'view_projects' },
    // The free programme: its own pipeline and its own projects. Owner-only,
    // like Projects (see OWNER_CAPABILITIES).
    { to: '/impact',    label: 'Impact',    icon: HeartHandshake,  cap: 'view_impact' },
    // The private document library: every paid and Impact project's files.
    // Owner-only (OWNER_CAPABILITIES).
    { to: '/documents', label: 'Documents', icon: FileStack,       cap: 'view_documents' },
  ] },
  { label: 'Finance', icon: Wallet, items: [
    // What came in and what is coming: built from the payments, owner-only.
    { to: '/revenue',   label: 'Revenue',   icon: Wallet,          cap: 'view_projects' },
    // The invoices themselves, from Számlázz.hu: only for the account they are
    // issued from — not the owner's delegates (supabase/BILLING.md).
    { to: '/billing',   label: 'Invoicing', icon: ReceiptText,     cap: 'manage_settings', issuerOnly: true },
  ] },
  { label: 'Marketing', icon: ChartLine, items: [
    { to: '/analytics', label: 'Analytics', icon: ChartLine,       cap: 'view_analytics' },
    // The double opt-in list and the campaigns sent to it. Admins only.
    { to: '/newsletter', label: 'Newsletter', icon: Mail,          cap: 'manage_newsletter' },
    { to: '/case-studies', label: 'Case studies', icon: Image,     cap: 'view_case_studies' },
  ] },
];

/** The Portal itself — below the divider, quieter: one item, its screens as tabs. */
const ADMIN: NavSection = { label: 'Settings', icon: Settings, items: [
  { to: '/settings',     label: 'Settings',     icon: Settings,   cap: 'manage_settings' },
  { to: '/users',        label: 'Users',        icon: Users,      cap: 'manage_users' },
  { to: '/activity',     label: 'Activity',     icon: ScrollText, cap: 'view_activity' },
  { to: '/system',       label: 'System',       icon: Activity,   cap: 'view_system' },
  // The client help centre's knowledge base. Owner-only (OWNER_CAPABILITIES).
  { to: '/help',         label: 'Help centre',  icon: LifeBuoy,   cap: 'manage_help' },
  // CSV export of every list; clients and leads imported from CSV.
  { to: '/data',         label: 'Import & export', icon: ArrowDownUp, cap: 'manage_clients' },
  // Projects, clients and leads moved to the Trash: restore or delete for good.
  { to: '/trash',        label: 'Trash',        icon: Trash2,     cap: 'manage_leads' },
] };

/** Whether a screen's address is this item's (its detail and sub-screens included). */
const owns = (item: NavItem, path: string) => (item.to === '/' ? path === '/' : path === item.to || path.startsWith(`${item.to}/`));

/**
 * What the command bar calls the screen you are on.
 *
 * A lookup rather than a `document.title` side effect: the bar renders the
 * page's `<h1>`, so it has to be right on the first paint and not one frame
 * after it.
 */
const TITLES: { path: string; title: string }[] = [
  { path: '/analytics', title: 'Analytics' },
  { path: '/leads', title: 'Leads' },
  { path: '/newsletter', title: 'Newsletter' },
  { path: '/sales', title: 'Opportunities' },
  { path: '/system', title: 'System' },
  { path: '/projects', title: 'Projects' },
  { path: '/revenue', title: 'Revenue' },
  { path: '/billing', title: 'Invoicing' },
  { path: '/data', title: 'Import & export' },
  { path: '/impact', title: 'Impact' },
  { path: '/documents', title: 'Documents' },
  { path: '/clients', title: 'Clients' },
  { path: '/case-studies', title: 'Case studies' },
  { path: '/users', title: 'Users' },
  { path: '/activity', title: 'Activity' },
  { path: '/settings', title: 'Settings' },
  { path: '/trash', title: 'Trash' },
  { path: '/today', title: 'Today' },
  { path: '/bookings', title: 'Bookings' },
  { path: '/notes', title: 'Notes' },
  { path: '/hours', title: 'Hours' },
];

/** The screens the period and environment controls actually apply to. */
const SCOPED = ['/', '/analytics'];

/**
 * Jarvis (supabase/JARVIS.md): its own chunk, loaded the first time the panel
 * is opened, so the Portal's first paint costs what it did before. Once
 * opened it stays mounted — closing hides it — so a conversation survives
 * moving between screens.
 */
const JarvisPanel = lazy(() => import('@/features/jarvis/JarvisPanel').then((m) => ({ default: m.JarvisPanel })));
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function PortalShell() {
  const { profile, signOut } = useAuth();
  // Keeps "System" following the device live on every screen: the theme
  // switch that used to do it from the sidebar now lives on Settings.
  useTheme();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const closeRef = useRef<HTMLButtonElement>(null);
  const leadDetail = useMatch('/leads/:id');
  // The three detail routes P2 adds. The command bar names the RECORD rather
  // than the section — "Opportunity", not "Sales" — because the bar's job is to
  // say where you are, and on a detail screen where you are is the record.
  const dealDetail = useMatch('/sales/:id');
  const clientDetail = useMatch('/clients/:id');
  const projectTemplates = useMatch('/projects/templates');
  const projectDetail = useMatch('/projects/:id');
  const impactApplication = useMatch('/impact/applications/:id');

  // Jarvis: Cmd/Ctrl+J from anywhere opens and closes it; closing gives focus
  // back to whatever had it before.
  const jarvis = canAccess(profile, 'use_jarvis');
  const [jarvisOpen, setJarvisOpen] = useState(false);
  const [jarvisLoaded, setJarvisLoaded] = useState(false);
  const jarvisReturn = useRef<HTMLElement | null>(null);
  const toggleJarvis = useCallback((next?: boolean) => {
    setJarvisOpen((was) => {
      const open = next ?? !was;
      if (open && !was) jarvisReturn.current = document.activeElement as HTMLElement | null;
      if (!open && was) requestAnimationFrame(() => jarvisReturn.current?.focus?.());
      return open;
    });
    setJarvisLoaded(true);
  }, []);
  // Writes waiting for approval: the number on the Jarvis button (RLS: the
  // owner counts all of them, an admin their own). One head-only count.
  const [jarvisPending, setJarvisPending] = useState(0);
  const countPending = useCallback(() => {
    void supabase.from('jarvis_actions').select('id', { count: 'exact', head: true }).eq('status', 'pending')
      .then(({ count, error }) => setJarvisPending(error ? 0 : count ?? 0));
  }, []);
  useEffect(() => { if (jarvis) countPending(); }, [jarvis, countPending, jarvisOpen]);
  useEffect(() => {
    if (!jarvis) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (!e.repeat) toggleJarvis();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jarvis, toggleJarvis]);

  const invoices = useHasIssuer(canAccess(profile, 'manage_settings'));
  const allowed = (n: NavItem) => canAccess(profile, n.cap) && (!n.issuerOnly || invoices);
  const narrow = (x: NavSection): NavSection => ({ ...x, items: x.items.filter(allowed) });
  const sections = SECTIONS.map(narrow).filter((x) => x.items.length > 0);
  const admin = narrow(ADMIN);
  const here = [...sections, admin].find((x) => x.items.some((i) => owns(i, location.pathname)));

  const title = leadDetail ? t('Lead')
    : dealDetail ? t('Opportunity')
      : clientDetail ? t('Client')
        : projectTemplates ? t('Checkpoint templates')
        : projectDetail ? t('Project')
        : impactApplication ? t('Impact application')
          : t(TITLES.find((x) => location.pathname.startsWith(x.path))?.title ?? 'Dashboard');

  // Route change closes the drawer, otherwise it stays open over the page the
  // visitor just asked for.
  useEffect(() => setOpen(false), [location.pathname]);

  // While the drawer is open it owns the screen: the page behind must not
  // scroll, Escape must close it, and focus moves to the close control so a
  // keyboard user is inside the thing that just appeared.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const nav = (
    <div className="grid gap-5">
      <NavGroup sections={sections} path={location.pathname} label={t('Portal sections')} />
      {admin.items.length > 0 && (
        <div className="border-t border-hairline pt-4">
          <NavGroup sections={[admin]} path={location.pathname} label={t('The Portal\'s settings')} subdued />
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[228px_1fr]">
      <a
        href="#portal-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-sm focus:bg-signal focus:px-3 focus:py-2 focus:text-xs focus:text-black"
      >
        {t('Skip to content')}
      </a>

      {/* ------------------------------------------------ desktop sidebar */}
      <aside className="hidden border-r border-hair bg-deck lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
        <Lockup />
        <div className="flex-1 overflow-y-auto px-2.5 py-4">{nav}</div>
        <SidebarFooter profile={profile} onSignOut={signOut} />
      </aside>

      {/* ------------------------------------------------- mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-hair bg-ink/95 px-4 py-2.5 backdrop-blur lg:hidden">
        {/* The mark only. The section name is the command bar's `h1`, which
            sits directly beneath this on a phone, and printing it twice in
            forty pixels of vertical space is two lines saying one thing. */}
        <span className="flex items-center gap-2">
          <img src="/assets/img/plane-cursor.png" alt="" width={20} height={20} className="brand-plane h-5 w-5 shrink-0" />
          <span className="font-mark text-[13px] tracking-[0.24em] text-paper">STRATOS</span>
        </span>
        <div className="flex items-center gap-2">
          {jarvis && <JarvisButton open={jarvisOpen} pending={jarvisPending} onClick={() => toggleJarvis()} />}
          <Button size="sm" onClick={() => setOpen(true)} aria-expanded={open} aria-controls="portal-drawer">
            <Menu size={13} aria-hidden="true" /> {t('Menu')}
          </Button>
        </div>
      </header>

      {/* --------------------------------------------------- mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/70" onClick={() => setOpen(false)} aria-hidden="true" />
          <div
            id="portal-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={t('Portal navigation')}
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-hair bg-deck"
          >
            <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
              <span className="font-mark text-[13px] tracking-[0.24em] text-paper">STRATOS</span>
              <Button ref={closeRef} size="sm" onClick={() => setOpen(false)} aria-label={t('Close navigation')}>
                <X size={13} aria-hidden="true" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto px-2.5 py-4">{nav}</div>
            <SidebarFooter profile={profile} onSignOut={signOut} />
          </div>
        </div>
      )}

      {/* With Jarvis open on a wide screen the page moves aside rather than
          under it, so the record Jarvis is talking about stays readable. Below
          that width the panel lies over the page. */}
      <div className={cn('flex min-w-0 flex-col', jarvisOpen && 'xl:mr-[420px]')}>
        <CommandBar title={title} scoped={SCOPED.includes(location.pathname)}
          jarvis={jarvis ? <JarvisButton open={jarvisOpen} pending={jarvisPending} onClick={() => toggleJarvis()} wide /> : null} />
        <main id="portal-main" className="min-w-0 flex-1 px-4 py-4 sm:px-5 lg:px-6 lg:py-5">
          {/* One boundary for every split route (see App.tsx). A reserved block
              rather than a spinner: the shell is already drawn, and the thing
              arriving is a screen, so the layout should not jump when it does. */}
          <SectionTabs section={here} path={location.pathname} />
          <Suspense fallback={<Skeleton className="h-[60dvh] w-full" />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      {jarvis && jarvisLoaded && (
        <Suspense fallback={null}>
          <JarvisPanel open={jarvisOpen} onClose={() => toggleJarvis(false)} pending={jarvisPending} onPendingChange={countPending} />
        </Suspense>
      )}
    </div>
  );
}

/* ================================================================= jarvis == */

/**
 * The way in. Yellow only for its icon, and only while the panel is open: the
 * sidebar's active marker is the one piece of yellow on a closed screen.
 */
function JarvisButton({ open, onClick, pending = 0, wide = false }: { open: boolean; onClick: () => void; pending?: number; wide?: boolean }) {
  const keys = isMac() ? '⌘J' : 'Ctrl J';
  return (
    <Button size="sm" onClick={onClick} aria-expanded={open} aria-controls="jarvis-panel"
      aria-keyshortcuts={isMac() ? 'Meta+J' : 'Control+J'} title={t('Jarvis ({keys})', { keys })} data-jarvis-open>
      <Sparkles size={12} strokeWidth={1.75} className={open ? 'text-signal' : undefined} aria-hidden="true" />
      <span>Jarvis</span>
      {/* Writes waiting for approval — the one number on this button. */}
      {pending > 0 && (
        <span className="num rounded-full bg-signal px-1.5 text-[10px] leading-4 tracking-normal text-black" data-jarvis-pending>
          {pending}<span className="sr-only"> {t('waiting for approval')}</span>
        </span>
      )}
      {wide && <kbd className="hidden font-data text-[10px] tracking-normal text-haze xl:inline">{keys}</kbd>}
    </Button>
  );
}

/* ================================================================== brand == */

/**
 * The mark, and it is the only Aboreto in the product.
 *
 * `PORTAL` under it in the section face rather than beside it in yellow: the
 * accent has exactly one job in this sidebar, which is to say which section you
 * are in, and a permanently yellow word two centimetres above the active item
 * makes that job harder.
 */
function Lockup() {
  return (
    <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-4">
      {/* The site header's lockup: the chrome plane and the wordmark. */}
      <img src="/assets/img/plane-cursor.png" alt="" width={24} height={24} className="brand-plane h-6 w-6 shrink-0" />
      <div className="min-w-0">
        <p className="font-mark text-[15px] leading-none tracking-[0.26em] text-paper">STRATOS</p>
        <p className="t-note mt-1 leading-none">{t('Portal')}</p>
      </div>
    </div>
  );
}

/* ============================================================= navigation == */

function NavGroup({ sections, path, label, subdued = false }: { sections: NavSection[]; path: string; label: string; subdued?: boolean }) {
  return (
    <nav aria-label={label} className="grid gap-0.5">
      {sections.map((section) => {
        const first = section.items[0];
        // One screen only: the section goes by that screen's own name.
        const { label: text, icon: Icon } = section.items.length > 1 ? section : first;
        const isActive = section.items.some((i) => owns(i, path));
        return (
          <Link
            key={section.label}
            to={first.to}
            aria-current={isActive ? 'page' : undefined}
            data-nav-section={section.label}
            className={cn(
              'group relative flex items-center gap-2.5 rounded-sm py-[7px] pl-3 pr-2 transition-colors',
              subdued ? 'text-[13px]' : 'text-[13.5px]',
              isActive ? 'bg-flare font-[520] text-paper' : 'text-haze hover:bg-flare hover:text-paper',
            )}
          >
            {/* The active marker: a 2px rule at the leading edge. The one
                piece of yellow in the sidebar, and it is here because "which
                section am I in" is the question the sidebar exists to answer. */}
            <span
              className={cn(
                'absolute inset-y-2 left-1 w-[3px] rounded-full',
                isActive ? 'bg-signal' : 'bg-transparent',
              )}
              aria-hidden="true"
            />
            <Icon
              size={subdued ? 13 : 14}
              strokeWidth={1.75}
              className={isActive ? 'text-paper' : 'text-haze'}
              aria-hidden="true"
            />
            <span className="truncate">{t(text)}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * The section's screens, at the top of each of them: where you are within the
 * section, and one click to its other screens. Not drawn for a section with
 * one screen. Scrolls sideways on a phone rather than wrapping.
 */
function SectionTabs({ section, path }: { section: NavSection | undefined; path: string }) {
  if (!section || section.items.length < 2) return null;
  return (
    <nav aria-label={t('{section}: pages', { section: t(section.label) })} className="-mx-4 mb-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5 lg:mx-0 lg:px-0" data-section-tabs={section.label}>
      <div className="flex w-max gap-0.5 rounded-sm border border-hair p-0.5">
        {section.items.map(({ to, label, icon: Icon }) => {
          const active = owns({ to } as NavItem, path);
          return (
            <Link
              key={to}
              to={to}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 py-1.5 text-[12.5px] font-[520] transition-colors',
                'focus-visible:outline-2 focus-visible:outline-signal',
                active ? 'bg-flare text-paper' : 'text-haze hover:text-paper',
              )}
            >
              <Icon size={12} strokeWidth={1.75} aria-hidden="true" />
              {t(label)}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/* ================================================================= footer == */

/**
 * Environment, identity, sign out — in that order.
 *
 * The environment comes from `/api/portal-health`, which the System page is
 * already reading, so this costs no extra request on any screen that shows it
 * and simply renders nothing until it lands. A hard-coded "Production" would be
 * a label that is wrong on every deploy preview.
 */
function SidebarFooter({
  profile, onSignOut,
}: { profile: ReturnType<typeof useAuth>['profile']; onSignOut: () => void }) {
  const staff = can(profile?.role, 'view_system');
  const { state } = useHealth(staff);
  const environment = state.kind === 'ready' ? state.data.environment : null;

  return (
    <div className="border-t border-hairline px-4 py-3">
      {environment && (
        <p className="mb-2 flex items-center gap-1.5">
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              environment === 'production' ? 'bg-good' : 'bg-chrome/60',
            )}
            aria-hidden="true"
          />
          <span className="t-section capitalize text-haze">{environment}</span>
        </p>
      )}
      <p className="truncate text-[12px] text-paper">{profile?.full_name || profile?.email || '—'}</p>
      <p className="t-note mb-2 truncate">{profile ? t(ROLE_LABELS[profile.role]) : '—'}</p>
      {/* Appearance and language are on Settings (2026-12-18); an account
          that cannot open Settings keeps them here. */}
      {!canAccess(profile, 'manage_settings') && (
        <>
          <ThemeSwitch className="mb-2 w-full" dense />
          <LanguageSwitch className="mb-2" />
        </>
      )}
      <Button size="sm" variant="quiet" className="-ml-2 w-[calc(100%+0.5rem)] justify-start" onClick={onSignOut}>
        <LogOut size={12} aria-hidden="true" /> {t('Sign out')}
      </Button>
    </div>
  );
}

/* ============================================================ command bar == */

/**
 * Thin application chrome: where you are on the left, what you are looking at
 * on the right.
 *
 * 56px, and it holds three controls at most. Everything that belongs to ONE
 * screen — a metric switch, a page-view tab, a search box — stays on that
 * screen; the moment a page-specific control appears up here the bar stops
 * meaning "global" and becomes a second, higher-status page header.
 */
function CommandBar({ title, scoped, jarvis }: { title: string; scoped: boolean; jarvis: ReactNode }) {
  const { range, setRange, environment, setEnvironment, refresh } = useScope();

  return (
    <div className="sticky top-0 z-20 flex min-h-[56px] flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-hair bg-ink/95 px-4 py-2.5 backdrop-blur sm:px-5 lg:px-6">
      <h1 className="t-page">{title}</h1>

      <div className="flex flex-wrap items-center gap-2">
      {scoped && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="scope-range">{t('Period')}</label>
          <Select
            id="scope-range"
            value={range}
            onChange={(e) => setRange(e.target.value as typeof range)}
          >
            {RANGES.map((r) => <option key={r.id} value={r.id}>{t(r.long)}</option>)}
          </Select>

          <label className="sr-only" htmlFor="scope-environment">{t('Environment')}</label>
          <Select
            id="scope-environment"
            value={environment}
            onChange={(e) => setEnvironment(e.target.value as typeof environment)}
          >
            {ENVIRONMENTS.map((e) => <option key={e.id} value={e.id}>{t(e.label)}</option>)}
          </Select>

          <Button size="sm" variant="quiet" onClick={refresh} aria-label={t('Refresh data')}>
            <RefreshCw size={12} aria-hidden="true" />
            <span className="hidden sm:inline">{t('Refresh')}</span>
          </Button>
        </div>
      )}
      {/* On a phone the top bar has it already. */}
      {jarvis && <div className="hidden lg:block">{jarvis}</div>}
      </div>
    </div>
  );
}

/* ================================================================ helpers == */

/**
 * The 12-column grid every screen lays out on.
 *
 * Twelve at every width, with children declaring `col-span-12 lg:col-span-8`
 * rather than the grid itself changing shape — see the note in styles.css.
 */
export function Grid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid-12', className)}>{children}</div>;
}
