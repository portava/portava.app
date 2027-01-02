/**
 * §7.3 conflicts on the timeline — the client for GET /trips/:tripId/timeline,
 * read for ONE thing: which plans are in a temporal conflict. census-trips
 * TR130: "a conflict is not silently rendered as a normal itinerary". The
 * plan section renders the itinerary; this reads the projection's `conflicts`
 * and `days[].conflictIds` so the days that carry a conflict are marked and
 * the conflict is named in the server's words.
 *
 * `off` and `unavailable` are different and neither means "no conflicts": a
 * timeline that could not be read is not a clean one, and the card says so.
 */
import { isConfigured, apiBase, bearerToken } from '../shared/auth.ts';
import { conflictWords } from '../shared/tripWords.ts';
import { acceptProjection, type TripProjectionEnvelope } from '../../../services/tripProjectionEnvelope.ts';

export interface TimelineConflict {
  /** OVERLAP | ... — the §7.3 kind, in the server's vocabulary. */
  kind: string;
  planIds: string[];
  detail?: string | null;
  [k: string]: unknown;
}
export interface TimelineDayRead {
  iso: string;
  dateLabel: string;
  dateSub: string;
  items: { id: string; title?: string | null; startsAt?: string | null; endsAt?: string | null; status?: string | null; [k: string]: unknown }[];
  conflictIds: string[];
}
export interface TripTimelineRead extends TripProjectionEnvelope {
  tripId: string;
  days: TimelineDayRead[];
  conflicts: TimelineConflict[];
  atRiskPlanIds: string[];
  atRiskReading: string;
}

export type TimelineRead =
  | { state: 'ok'; timeline: TripTimelineRead }
  | { state: 'off' }
  | { state: 'unavailable'; detail: string; reason?: string };

function looksLikeTimeline(b: unknown): b is TripTimelineRead {
  const t = b as Partial<TripTimelineRead> | null;
  return !!t && typeof t === 'object' && typeof t.tripId === 'string' && Array.isArray(t.days) && Array.isArray(t.conflicts) && Array.isArray(t.atRiskPlanIds)
    && t.days.every(d => d && typeof d.iso === 'string' && typeof d.dateLabel === 'string'
      && (d.dateSub == null || typeof d.dateSub === 'string')
      && Array.isArray(d.items) && d.items.every(item => item && typeof item.id === 'string'
        && (item.title == null || typeof item.title === 'string'))
      && Array.isArray(d.conflictIds) && d.conflictIds.every(id => typeof id === 'string'))
    && t.conflicts.every(c => c && typeof c.kind === 'string' && Array.isArray(c.planIds)
      && c.planIds.every(id => typeof id === 'string'));
}

export async function fetchTripTimeline(tripId: string, opts: { now?: number } = {}): Promise<TimelineRead> {
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const token = await bearerToken();
  if (!token) return { state: 'off' };
  try {
    const res = await fetch(`${apiBase()}/api/trips/${tripId}/timeline`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string; message?: string } | null;
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return { state: 'unavailable', detail: body?.message ?? `HTTP ${res.status}`, reason: body?.reason };
    }
    const body: unknown = await res.json().catch(() => null);
    const accepted = acceptProjection(body, { now: opts.now });
    if (!accepted.accepted) return { state: 'unavailable', detail: accepted.message, reason: accepted.reason };
    if (!looksLikeTimeline(body) || body.tripId !== tripId) return { state: 'unavailable', detail: 'unreadable response' };
    return { state: 'ok', timeline: body };
  } catch (e: any) {
    return { state: 'unavailable', detail: String(e?.message ?? 'network error') };
  }
}

/* ── pure readings ──────────────────────────────────────────────────────── */

export interface ConflictedDay { iso: string; dateLabel: string; dateSub: string; plans: { id: string; title: string }[]; kinds: string[] }

/** The days that carry a conflict, each with the plans in it and the §7.3 kinds, in timeline order. Empty when the timeline is clean. */
export function conflictedDays(t: TripTimelineRead): ConflictedDay[] {
  // A plan is listed on its start day only. Resolve the other side of a
  // conflict from this reader's timeline, never from raw IDs or server detail.
  const items = new Map(t.days.flatMap(day => day.items.map(item => [item.id, item] as const)));
  const byPlan = new Map<string, TimelineConflict[]>();
  for (const conflict of t.conflicts) {
    for (const id of conflict.planIds) {
      const list = byPlan.get(id) ?? [];
      list.push(conflict);
      byPlan.set(id, list);
    }
  }
  const out: ConflictedDay[] = [];
  for (const d of t.days) {
    if (d.conflictIds.length === 0) continue;
    const onDay = new Set(d.conflictIds);
    const ids = new Set(d.items.filter(item => onDay.has(item.id)).map(item => item.id));
    const dayKinds = new Set<string>();
    for (const id of onDay) {
      for (const conflict of byPlan.get(id) ?? []) {
        dayKinds.add(conflict.kind);
        for (const other of conflict.planIds) if (items.has(other)) ids.add(other);
      }
    }
    const plans = [...ids].map(id => ({ id, title: items.get(id)?.title ?? 'Untitled plan' }));
    const kinds = [...dayKinds].sort();
    out.push({ iso: d.iso, dateLabel: d.dateLabel, dateSub: d.dateSub, plans, kinds });
  }
  return out;
}

/** One sentence per conflict kind, in words a traveller can act on. */
export function conflictKindLabel(kind: string): string {
  return conflictWords(kind) ?? kind.replace(/_/g, ' ').toLowerCase();
}
