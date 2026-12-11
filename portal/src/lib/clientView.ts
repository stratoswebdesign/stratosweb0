import { useCallback, useEffect, useState } from 'react';
import { supabase, isConfigured } from '@/lib/supabase';
import { useRpc } from '@/lib/clientPortal';
import type { HelpArticle } from '@/lib/helpMatcher';
import { t } from '@/lib/i18n';

/**
 * What a client sees of a project beyond files: demo links and meetings — and
 * the help centre's articles. 20261004000100_client_demos_meetings_help.sql.
 *
 * OWNER side: the tables, owner-only by RLS. Nothing is ever deleted: a demo is
 * revoked, a meeting cancelled, an article set back to draft.
 * CLIENT side: only the `client_*` functions, which return fixed columns for
 * the caller's CURRENT assignments (published demos, meetings not yet over,
 * published articles). No table is read from the client.
 */

export interface Demo {
  id: string; project_id: string; title: string; url: string; client_note: string | null;
  published: boolean; revoked_at: string | null; position: number; updated_at: string;
  /** Approval (20261014000100): asked when, and the client's answer. */
  approval_requested_at?: string | null; approval_state?: 'approved' | 'changes' | null; approval_note?: string | null;
  approval_decided_at?: string | null; approval_seen_at?: string | null;
}
export interface Meeting {
  id: string; project_id: string; title: string; starts_at: string; ends_at: string; time_zone: string;
  join_url: string | null; location: string | null; client_note: string | null; cancelled_at: string | null; updated_at: string;
  /** Google Calendar (20261017000100). */
  google_sync?: boolean; google_meet?: boolean; google_invite_clients?: boolean; google_event_id?: string | null; google_error?: string | null;
}
export interface OwnerHelpArticle {
  id: string; slug: string | null; question: string; answer: string; topic: string; alt_questions: string[];
  source: string | null; status: 'published' | 'draft'; review_note: string | null; position: number; updated_at: string;
  translations: HelpArticle['translations'];
}

type State = 'loading' | 'ready' | 'error' | 'unconfigured';

/** The database's refusals for this phase, in words. Never the raw text. */
export function clientViewRefusal(error: { code?: string | null; message?: string | null } | null): string {
  const m = error?.message ?? '';
  if (/portal_safe_https_url|project_demos_url_check|join_url/.test(m)) return t('The link must be a plain https:// address (no spaces, no user name or password in it).');
  if (/stratos:meeting_time_zone/.test(m)) return t('Unknown time zone.');
  if (/project_meetings_check|ends_at/.test(m)) return t('The end must be after the start, within 24 hours, and a join link or a place is needed.');
  if (error?.code === '23514') return t('The database refused those values. Check the lengths and the link.');
  if (error?.code === '42501') return t('Only the portal owner can change this.');
  if (error?.code === 'PGRST205' || error?.code === 'PGRST202') return t('This feature is not installed on the database yet (20261004000100).');
  return t('The change could not be saved. Try again.');
}

function useOwnerRows<T>(table: string, columns: string, projectId: string | undefined, order: string, reloadToken: number) {
  const [rows, setRows] = useState<T[]>([]);
  const [state, setState] = useState<State>(isConfigured ? 'loading' : 'unconfigured');
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    if (!isConfigured) return setState('unconfigured');
    let q = supabase.from(table).select(columns).order(order, { ascending: true });
    if (projectId) q = q.eq('project_id', projectId);
    const { data, error } = await q;
    if (error) { console.error(`[${table}]`, error.code); setMessage(clientViewRefusal(error)); setState('error'); return; }
    setRows((data ?? []) as T[]);
    setState('ready');
  }, [table, columns, projectId, order, reloadToken]);
  useEffect(() => { void load(); }, [load]);
  return { rows, state, message, reload: load };
}

export const useProjectDemos = (projectId: string, t = 0) => useOwnerRows<Demo>('project_demos',
  'id, project_id, title, url, client_note, published, revoked_at, position, updated_at, approval_requested_at, approval_state, approval_note, approval_decided_at, approval_seen_at', projectId, 'position', t);
export const useProjectMeetings = (projectId: string, t = 0) => useOwnerRows<Meeting>('project_meetings',
  'id, project_id, title, starts_at, ends_at, time_zone, join_url, location, client_note, cancelled_at, updated_at, google_sync, google_meet, google_invite_clients, google_event_id, google_error', projectId, 'starts_at', t);
export const useHelpArticlesOwner = (t = 0) => useOwnerRows<OwnerHelpArticle>('help_articles',
  'id, slug, question, answer, topic, alt_questions, source, status, review_note, position, updated_at, translations', undefined, 'position', t);

/** Writes: insert or update by id. Returns null or a sentence. */
export function useClientViewMutations(onChanged: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const save = useCallback(async (table: 'project_demos' | 'project_meetings' | 'help_articles' | 'demo_feedback', row: Record<string, unknown>, id?: string) => {
    setBusy(id ?? table);
    const { error } = id
      ? await supabase.from(table).update(row).eq('id', id)
      : await supabase.from(table).insert(row);
    setBusy(null);
    if (error) { console.error(`[${table}.save]`, error.code); return clientViewRefusal(error); }
    onChanged();
    return null;
  }, [onChanged]);
  return { save, busy };
}

/* ------------------------------------------------------------ the client */

export interface ClientDemo { demo_id: string; project_id: string; project_name: string; title: string; url: string; note: string | null; updated_at: string }
export interface ClientMeeting {
  meeting_id: string; project_id: string; project_name: string; title: string; starts_at: string; ends_at: string;
  time_zone: string; join_url: string | null; location: string | null; note: string | null; cancelled: boolean;
}

export const useClientDemos = (t = 0) => useRpc<ClientDemo>('client_portal_demos', t);
export const useClientMeetings = (t = 0) => useRpc<ClientMeeting>('client_portal_meetings', t);
export const useClientHelp = (t = 0) => useRpc<HelpArticle>('client_help_articles', t);

/* ------------------------------------------- phase 8: feedback, reschedule */

export interface DemoFeedback { id: string; demo_id: string; project_id: string; account_id: string; body: string; created_at: string; read_at: string | null;
  /** The owner's answer (20261013000100), shown to the client. */
  owner_reply: string | null; replied_at: string | null;
  account?: { full_name: string; email: string } | null }
export interface MeetingRequest {
  id: string; meeting_id: string; project_id: string; account_id: string; proposed_starts_at: string; proposed_ends_at: string; time_zone: string;
  message: string | null; status: 'pending' | 'accepted' | 'declined' | 'withdrawn'; owner_note: string | null; created_at: string;
  decided_at: string | null; account?: { full_name: string; email: string } | null;
}

export const useDemoFeedback = (projectId: string | undefined, t = 0) => useOwnerRows<DemoFeedback>('demo_feedback',
  'id, demo_id, project_id, account_id, body, created_at, read_at, owner_reply, replied_at, account:client_accounts(full_name, email)', projectId, 'created_at', t);
export const useMeetingRequests = (projectId: string | undefined, t = 0) => useOwnerRows<MeetingRequest>('meeting_change_requests',
  'id, meeting_id, project_id, account_id, proposed_starts_at, proposed_ends_at, time_zone, message, status, owner_note, created_at, decided_at, account:client_accounts(full_name, email)',
  projectId, 'created_at', t);

// The hooks here name their reload token `t`; inside them, translate with `tr`.
const tr = t;

export type InboxKind = 'feedback' | 'request' | 'message' | 'approval' | 'done' | 'survey';
export interface InboxItem { kind: InboxKind; id: string; project_id: string; project: string; at: string; text: string; who: string }

/**
 * The owner's inbox across projects: unread feedback, pending time proposals —
 * and (20261014000100) unread messages, approval answers, requests the client
 * marked done and survey answers, until marked read or seen. Those four are
 * optional: before that migration they are simply absent.
 */
export function useClientInbox(enabled: boolean, t = 0) {
  const [state, setState] = useState<State>(isConfigured ? 'loading' : 'unconfigured');
  const [items, setItems] = useState<InboxItem[]>([]);
  const load = useCallback(async () => {
    if (!isConfigured || !enabled) return;
    const [f, r, m, a, d, s] = await Promise.all([
      supabase.from('demo_feedback').select('id, project_id, body, created_at, project:projects(name), demo:project_demos(title), account:client_accounts(full_name)')
        .is('read_at', null).order('created_at', { ascending: false }).limit(50),
      supabase.from('meeting_change_requests').select('id, project_id, created_at, proposed_starts_at, proposed_ends_at, time_zone, project:projects(name), meeting:project_meetings(title), account:client_accounts(full_name)')
        .eq('status', 'pending').order('created_at', { ascending: false }).limit(50),
      supabase.from('project_messages').select('id, project_id, body, created_at, author_name, project:projects(name)')
        .is('read_at', null).not('account_id', 'is', null).order('created_at', { ascending: false }).limit(50),
      supabase.from('project_demos').select('id, project_id, title, approval_state, approval_note, approval_decided_at, project:projects(name)')
        .not('approval_state', 'is', null).is('approval_seen_at', null).limit(50),
      supabase.from('client_requests').select('id, project_id, title, done_at, done_note, project:projects(name), done_account:client_accounts(full_name)')
        .not('done_at', 'is', null).is('seen_at', null).is('cancelled_at', null).limit(50),
      supabase.from('client_surveys').select('id, project_id, score, comment, answered_at, project:projects(name), account:client_accounts(full_name)')
        .not('answered_at', 'is', null).is('seen_at', null).limit(50),
    ]);
    if (f.error || r.error) { console.error('[client_inbox]', (f.error ?? r.error)?.code); setState('error'); return; }
    type Row = Record<string, unknown> & { project?: { name: string } | null; account?: { full_name: string } | null };
    const rows = (x: { data: unknown; error: unknown }) => (x.error ? [] : ((x.data ?? []) as Row[]));
    const base = (x: Row) => ({ id: x.id as string, project_id: x.project_id as string, project: x.project?.name ?? '—' });
    setItems([
      ...rows(f).map((x) => ({ ...base(x), kind: 'feedback' as const,
        at: x.created_at as string, text: `${(x.demo as { title: string } | null)?.title ?? tr('Demó')}: ${x.body as string}`, who: x.account?.full_name ?? '' })),
      ...rows(r).map((x) => ({ ...base(x), kind: 'request' as const,
        at: x.created_at as string, text: tr('{title} — new time proposed', { title: (x.meeting as { title: string } | null)?.title ?? tr('Megbeszélés') }), who: x.account?.full_name ?? '' })),
      ...rows(m).map((x) => ({ ...base(x), kind: 'message' as const, at: x.created_at as string, text: x.body as string, who: (x.author_name as string) ?? '' })),
      ...rows(a).map((x) => ({ ...base(x), kind: 'approval' as const, at: (x.approval_decided_at as string) ?? '',
        text: `${x.title as string}: ${x.approval_state === 'approved' ? tr('approved') : tr('changes requested')}${x.approval_note ? ` — ${x.approval_note as string}` : ''}`, who: '' })),
      ...rows(d).map((x) => ({ ...base(x), kind: 'done' as const, at: x.done_at as string,
        text: `${x.title as string}${x.done_note ? ` — ${x.done_note as string}` : ''}`, who: (x.done_account as { full_name: string } | null)?.full_name ?? '' })),
      ...rows(s).map((x) => ({ ...base(x), kind: 'survey' as const, at: x.answered_at as string,
        text: `${x.score as number}/10${x.comment ? ` — ${x.comment as string}` : ''}`, who: x.account?.full_name ?? '' })),
    ].sort((p, q) => q.at.localeCompare(p.at)));
    setState('ready');
  }, [enabled, t]);
  useEffect(() => { void load(); }, [load]);
  return { items, state, reload: load };
}

export async function ownerDecideRequest(id: string, accept: boolean, note: string | null): Promise<string | null> {
  const { error } = await supabase.rpc('owner_decide_meeting_request', { p_request: id, p_accept: accept, p_note: note });
  if (!error) return null;
  console.error('[owner_decide_meeting_request]', error.code);
  if (/meeting_request_decided/.test(error.message ?? '')) return t('This proposal was already decided.');
  return clientViewRefusal(error);
}

/* the client */
export interface ClientFeedback { feedback_id: string; demo_id: string; body: string; created_at: string; seen: boolean;
  /** Stratos's answer, if any (20261013000100). */
  reply?: string | null; replied_at?: string | null }
export interface ClientMeetingRequest {
  request_id: string; meeting_id: string; proposed_starts_at: string; proposed_ends_at: string; time_zone: string; message: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn'; owner_note: string | null; created_at: string; decided_at: string | null;
}
export const useClientFeedback = (t = 0) => useRpc<ClientFeedback>('client_portal_demo_feedback', t);
export const useClientMeetingRequests = (t = 0) => useRpc<ClientMeetingRequest>('client_portal_meeting_requests', t);

/** The client's two writes. Returns null or a Hungarian sentence. */
export function clientWriteRefusal(error: { code?: string | null; message?: string | null }): string {
  const m = error.message ?? '';
  if (/feedback_limit/.test(m)) return t('Ma már sok üzenetet küldtél. Holnap újra írhatsz, vagy keresd a Stratost e-mailben.');
  if (/feedback_empty/.test(m)) return t('Írj valamit az üzenetbe.');
  if (/meeting_request_pending/.test(m)) return t('Erre a megbeszélésre már van függőben lévő javaslatod. Vond vissza, ha másikat küldenél.');
  if (/meeting_request_past/.test(m)) return t('A javasolt időpont már elmúlt.');
  if (/meeting_closed/.test(m)) return t('Ez a megbeszélés már lezajlott vagy le lett mondva.');
  if (/client_no_access/.test(m) || error.code === '42501') return t('Ehhez már nincs hozzáférésed.');
  if (error.code === '23514') return t('A befejezésnek a kezdés után kell lennie, legfeljebb 24 órával.');
  return t('Nem sikerült elküldeni. Próbáld újra.');
}

export async function sendDemoFeedback(demoId: string, body: string): Promise<string | null> {
  const { error } = await supabase.rpc('client_send_demo_feedback', { p_demo: demoId, p_body: body });
  if (error) { console.error('[client.feedback]', error.code); return clientWriteRefusal(error); }
  return null;
}
export async function requestMeetingChange(meetingId: string, starts: string, ends: string, zone: string, message: string | null): Promise<string | null> {
  const { error } = await supabase.rpc('client_request_meeting_change', { p_meeting: meetingId, p_starts: starts, p_ends: ends, p_time_zone: zone, p_message: message });
  if (error) { console.error('[client.reschedule]', error.code); return clientWriteRefusal(error); }
  return null;
}
export async function withdrawMeetingRequest(requestId: string): Promise<string | null> {
  const { error } = await supabase.rpc('client_withdraw_meeting_request', { p_request: requestId });
  if (error) { console.error('[client.withdraw]', error.code); return clientWriteRefusal(error); }
  return null;
}

/* -------------------------------------- Számlázz.hu (20261212000100) */

/** An invoice of the client's current project: number, dates, amounts, state. Nothing else. */
export interface ClientInvoice {
  invoice_id: string; project_id: string; number: string; issued_on: string; due_on: string | null;
  currency: string; gross: number; paid: number; paid_on: string | null;
  state: 'open' | 'partial' | 'paid' | 'overdue' | 'cancelled' | 'settled' | 'document';
}
export const useClientInvoices = (t = 0) => useRpc<ClientInvoice>('client_portal_invoices', t);
