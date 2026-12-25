/**
 * Live Pulse service — typed fetch helpers for GET /api/pulse/live.
 *
 * Session-scoped dismiss list is stored in module-level memory (not persisted
 * to DB for beta) so dismissed cards don't reappear within the same session.
 */
import { onDiscoveryScopeChange, currentDiscoveryScope, isCurrentDiscoveryRequest } from './discoveryViewerScope.ts';
import type { CardFeedback } from './hiddenChoices.ts'; import { freshToken } from './apiToken.ts'; import { tr } from '../i18n/index.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

// ── Types ─────────────────────────────────────────────────────────────────────

export type LivePulseItemType =
  | 'event'
  | 'trip'
  | 'trip_request'
  | 'buddy_request'
  | 'available_buddy'
  | 'hidden_gem'
  | 'compass'
  | 'circle'
  | 'safe_return';

export type LivePulseStatusLabel =
  | 'Starting Soon'
  | 'Ongoing'
  | 'Ends Soon'
  | 'Tonight'
  | 'Tomorrow'
  | 'Upcoming'
  | 'Action Needed'
  | 'My Plan';

export interface LivePulseItem {
  /** Opaque id issued for this exact rail response. Absent on non-attributed cards. */
  recommendationId?: string;
  id: string;
  item_type: LivePulseItemType;
  item_id: string;
  status_label: LivePulseStatusLabel; /** The same status in the reader's language; show this one, compare status_label. */ status_text?: string;
  title: string;
  subtitle: string | null;
  city: string | null;
  starts_at: string | null;
  ends_at: string | null;
  people_count: number | null;
  user_relationship: 'host' | 'joined' | 'saved' | 'pending' | 'available' | null;
  timer_status?: 'pending' | 'active';
  primary_action: { label: string; type: string; layoverId?: string } | null;
  secondary_action: { label: string; type: string } | null;
  reason_labels: string[];
  expires_at: string | null;
  is_joinable: boolean; /** Of what is suggested: the category and topics its card offers to hide. */ feedback?: CardFeedback;
}

export type LivePulseContext =
  | 'nearMe'
  | 'currentCity'
  | 'tripCity'
  | 'savedCity'
  | 'specificTrip'
  | 'myPlans';

export interface GetLivePulseParams {
  context?: LivePulseContext;
  lat?: number | null;
  lng?: number | null;
  citySlug?: string | null;
}

/**
 * Raw body of GET /api/pulse/live.
 *
 * `sessionId` is the UUID the server stamps on every rank_events serve row it
 * writes for this response (one UUID per response, same shape and field name as
 * GET /api/pulse). Those rows carry surface='live_pulse'.
 *
 * Actions require both the response session and the issued card id. Older
 * responses remain usable without attributing a conversion to another poll.
 */
export interface LivePulseResponse {
  items: LivePulseItem[];
  sessionId?: string;
}

// ── Session-scoped dismiss store ──────────────────────────────────────────────

const _dismissed = new Set<string>();

/** A row id alone can recur for a different kind of card or a different subject. */
export function livePulseItemKey(item: LivePulseItem): string {
  return JSON.stringify([item.item_type, item.item_id, item.id]);
}

/**
 * Mark a card as dismissed for the current session.
 * Dismissed cards are excluded by isLivePulseDismissed() and by useLivePulse.
 */
export function dismissLivePulseItem(id: string): void {
  _dismissed.add(id);
}

/** Check whether a card has been dismissed this session. */
export function isLivePulseDismissed(id: string): boolean {
  return _dismissed.has(id);
}

/** Cards that are dismissible (editorial / discovery type; never safety). */
export function isLivePulseDismissible(item: LivePulseItem): boolean {
  if (item.item_type === 'safe_return') return false;
  return (
    item.item_type === 'hidden_gem' ||
    item.item_type === 'compass' ||
    item.item_type === 'available_buddy'
  );
}

/** Clear the entire dismiss store (e.g. on sign-out). */
export function clearDismissedItems(): void {
  _dismissed.clear();
}

onDiscoveryScopeChange(forgetDismissedByOthers);

// ── API call ──────────────────────────────────────────────────────────────────

export async function getLivePulseItems(
  params: GetLivePulseParams = {},
): Promise<
  | { ok: true; items: LivePulseItem[]; sessionId: string | null }
  | { ok: false; error: string; accessLost?: boolean }
> {
  const base = apiBase();
  if (!base) return { ok: false, error: tr('posts.apiNotConfigured') };

  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!token || !isCurrentDiscoveryRequest(scope, token)) return { ok: false, accessLost: true, error: tr('posts.notAuthenticated') };

  const qs = new URLSearchParams();
  if (params.context)  qs.set('context', params.context);
  if (params.lat != null) qs.set('lat', String(params.lat));
  if (params.lng != null) qs.set('lng', String(params.lng));
  if (params.citySlug) qs.set('citySlug', params.citySlug);

  try {
    const res = await fetch(`${base}/api/pulse/live?${qs.toString()}`, {
      cache: 'no-store', headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      return { ok: false, accessLost: res.status === 401 || res.status === 403, error: (body.message as string) ?? `HTTP ${res.status}` };
    }
    const data = (await res.json()) as LivePulseResponse;
    if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, accessLost: true, error: tr('posts.accountChanged') };
    // Normalise to `string | null`: an older server build (or a build with the
    // serve-logging disabled) omits the field entirely, and an empty string
    // would be forwarded as a real session and rejected by the outcome route's
    // UUID check. Absent means "unattributed", which is honest.
    const sessionId =
      typeof data.sessionId === 'string' && data.sessionId.length > 0
        ? data.sessionId
        : null;
    return { ok: true, items: data.items ?? [], sessionId };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? tr('common.networkError') };
  }
}

let _dismissedBy = currentDiscoveryScope().viewer;

/** A block, unfollow or "Not interested" also moves the scope; only another viewer empties the store. */
function forgetDismissedByOthers(): void {
  const { viewer } = currentDiscoveryScope();
  if (viewer === _dismissedBy) return;
  _dismissedBy = viewer;
  clearDismissedItems();
}
