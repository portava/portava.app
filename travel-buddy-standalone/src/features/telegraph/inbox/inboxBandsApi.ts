/**
 * Telegraph §2.1 — the four reads behind the inbox's context bands.
 *
 * Every read answers `null` when it FAILED and a value when it succeeded, so a
 * band can tell "nothing to show" from "could not ask". They are read
 * independently: one band's outage does not take the other three with it.
 */
import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { freshToken } from '../../../services/apiToken.ts'; import { meetupMoment, meetupWallTime, meetupZone } from '../../../lib/meetupTime.ts'; import { meetupIsPast, tripsThatDecide } from '../../../lib/meetupPast.ts'; import { readTripZones, type TripZones } from '../../../services/calendar.ts'; import type { MeetupListItem } from '../../../services/meetups.ts'; import { tr } from '../../../i18n/index.ts';

export interface InboxBandsData {
  /** The person's own quick status; null when the read failed. */
  status: { status: string | null; expiresAt: string | null } | null;
  /** §30A.2's projection, summarised; null when the read failed. `enabled: false` is the flag answering. */
  nearby: { enabled: boolean; count: number; availableNow: number } | null;
  /** Open §8 coordination sessions across the person's conversations; null when the read failed. */
  now: Array<{ sessionId: string; threadId: string; title: string; state: string | null }> | null;
  /** Upcoming plans, soonest first; null when the read failed. `startsAt` is the moment, null while the zone of its trip is not known; `chosen` is the day and hour its people chose. */
  upcoming: Array<{ id: string; title: string; startsAt: string | null; chosen?: string; chatThreadId: string | null }> | null;
}

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

type Json = Record<string, unknown>;

function rec(v: unknown): Json | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

async function getJson(path: string): Promise<unknown> {
  if (!isSupabaseConfigured || !apiBase()) return null;
  const token = await freshToken();
  if (!token) return null;
  try {
    const res = await fetch(`${apiBase()}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function summariseNearby(raw: unknown): InboxBandsData['nearby'] {
  const body = rec(raw);
  if (!body || typeof body.enabled !== 'boolean') return null;
  if (!body.enabled) return { enabled: false, count: 0, availableNow: 0 };
  if (!Array.isArray(body.people)) return null;
  return {
    enabled: true,
    count: body.people.length,
    availableNow: body.people.filter((p) => rec(rec(p)?.availability)?.state === 'available_now').length,
  };
}

/**
 * §2.1 NOW is active coordination. The same bound the server puts on §2.3's NOW
 * layer (services/telegraph/layers.ts NOW_LAYER_WINDOW_MINUTES) applies here: a
 * session nobody ended is NOW only while something happened in it within the
 * window — its opening or its latest transition. The sessions route answers up
 * to fourteen days back, and "Dinner · active" from last week is not now
 * (verifier F5).
 */
export const NOW_WINDOW_MINUTES = 60;

export function openSessions(raw: unknown, nowMs: number = Date.now()): InboxBandsData['now'] {
  const body = rec(raw);
  if (!body || !Array.isArray(body.sessions)) return null;
  const out: NonNullable<InboxBandsData['now']> = [];
  for (const item of body.sessions) {
    const s = rec(item);
    const sessionId = str(s?.sessionId);
    const threadId = str(s?.threadId);
    if (!s || !sessionId || !threadId || s.endedAt != null) continue;
    let last = Date.parse(str(s.startedAt) ?? '');
    for (const t of Array.isArray(s.transitions) ? s.transitions : []) {
      const at = Date.parse(str(rec(t)?.at) ?? '');
      if (Number.isFinite(at) && (!Number.isFinite(last) || at > last)) last = at;
    }
    if (!Number.isFinite(last) || nowMs - last > NOW_WINDOW_MINUTES * 60_000) continue;
    out.push({ sessionId, threadId, title: str(s.title) ?? tr('telegraph.coordination'), state: str(s.state) });
  }
  return out;
}

export function upcomingPlans(raw: unknown, nowMs: number, trips: PlanZones = new Map()): InboxBandsData['upcoming'] {
  const body = rec(raw);
  if (!body || !Array.isArray(body.meetups)) return null;
  const out: Array<NonNullable<InboxBandsData['upcoming']>[number] & { at: number }> = [];
  for (const item of body.meetups) {
    const m = rec(item);
    const id = str(m?.id);
    const row = planRow(m); const chosen = meetupWallTime(row.startsAt); const trip = row.tripId ? trips.get(row.tripId) : null;
    // A plan the viewer DECLINED (or cancelled) is not their upcoming plan: /me/meetups
    // returns every invitation with `myRsvp` (verifier F5).
    if (!m || !id || !chosen || m.myRsvp === 'declined' || m.myRsvp === 'cancelled' || meetupIsPast(row, trip, nowMs + 1)) continue; // + 1: at its own hour it has started
    const zone = trip?.stages ? meetupZone(chosen, trip.zone, trip.stages) : null; const at = meetupMoment(chosen, zone)!; out.push({ id, title: str(m.title) ?? tr('telegraph.plan'), startsAt: row.tripId && !zone ? null : at.toISOString(), chosen, chatThreadId: str(m.chatThreadId), at: at.getTime() });
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...plan }) => plan);
}

export async function fetchInboxBands(nowMs: number = Date.now()): Promise<InboxBandsData> {
  const raw = await fetchInboxBandsRaw(); return deriveInboxBands(raw, nowMs, await fetchPlanZones(raw, nowMs));
}

/**
 * The four answers AS THE SERVER GAVE THEM. NOW and UPCOMING are statements
 * about the clock ("within the last hour", "has not started"), so a band that
 * stays mounted must re-decide them against the time it is drawn, not the time
 * it asked (re-verification R4). Keeping the answers is what lets the minute
 * tick do that without a request.
 */
export interface InboxBandsRaw {
  status: unknown;
  nearby: unknown;
  sessions: unknown;
  meetups: unknown;
}

export async function fetchInboxBandsRaw(): Promise<InboxBandsRaw> {
  const [status, nearby, sessions, meetups] = await Promise.all([
    getJson('/api/me/quick-availability'),
    getJson('/api/nearby/reachable'),
    getJson('/api/me/coordination-sessions'),
    getJson('/api/me/meetups?filter=upcoming'),
  ]);
  return { status, nearby, sessions, meetups };
}

/** The bands as they stand at `nowMs`. Pure: the same answers and a later clock is a later reading. */
export function deriveInboxBands(raw: InboxBandsRaw, nowMs: number, trips?: PlanZones): InboxBandsData {
  const st = rec(raw.status);
  return {
    status: st && 'status' in st ? { status: str(st.status), expiresAt: str(st.expiresAt) } : null,
    nearby: summariseNearby(raw.nearby),
    now: openSessions(raw.sessions, nowMs),
    upcoming: upcomingPlans(raw.meetups, nowMs, trips),
  };
}

/**
 * How often a MOUNTED inbox re-asks. Between reads the bands are re-derived
 * on the minute tick at no cost; this bound is what lets a session or a plan
 * that began after the tab mounted reach it. Four requests per interval.
 */
export const INBOX_BANDS_REFRESH_MS = 10 * 60_000;

/** What is known of the zones of the plans' trips. */
export type PlanZones = ReadonlyMap<string, TripZones>;

/** The fields of a plan that say when it is, from an answer that is not trusted. */
function planRow(m: Json | null): Pick<MeetupListItem, 'status' | 'tripId' | 'startsAt' | 'approximateDate'> {
  return { status: (str(m?.status) ?? 'active') as MeetupListItem['status'], tripId: str(m?.tripId), startsAt: str(m?.startsAt), approximateDate: str(m?.approximateDate) };
}

/**
 * The zones of the trips that decide right now whether a plan has started, by
 * the rule of the meetups page (lib/meetupPast.ts): a plan does not carry a zone,
 * its trip does. Mostly none, so mostly no request. Without the answer a plan
 * stays until its hour has gone by everywhere.
 */
export async function fetchPlanZones(raw: InboxBandsRaw, nowMs: number): Promise<PlanZones> {
  const meetups = rec(raw.meetups)?.meetups;
  if (!Array.isArray(meetups)) return new Map();
  const asked = tripsThatDecide(meetups.map((m) => planRow(rec(m))), nowMs);
  const answers = await Promise.all(asked.map(async (id) => [id, await readTripZones(id).catch(() => null)] as const));
  return new Map(answers.flatMap(([id, zones]) => (zones?.stages ? [[id, zones] as const] : [])));
}
