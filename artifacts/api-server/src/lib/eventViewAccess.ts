import type { SupabaseClient } from "@supabase/supabase-js"; import { withoutBlockedMembers } from "./circleMembers.js"; import { isExcluded, readBlockExclusions } from "./exclusionSet.js"; import { retainedAccessOf } from "./tripRetainedRecordGuard.js";

const TRIP_ROLES: readonly string[] = ["owner", "co_host", "member", "viewer"]; type TripPlace = { role: string; status: string; permissions?: unknown }; export type EventViewAccess = "allowed" | "denied" | "unavailable";

interface EventAccessSubject {
  id: string;
  host_id: string; // or null, as a row can be read: its host deleted the account (migration 2139)
  state?: string | null;
  visibility?: string | null;
  circle_id?: string | null;
  trip_id?: string | null;
}

async function readAccessRow(query: PromiseLike<unknown>, field: string): Promise<Record<string, unknown> | null> {
  const result = await query;
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Event access read unavailable");
  const { data, error } = result as { data?: unknown; error?: unknown };
  if (error || data === undefined) throw new Error("Event access read unavailable");
  if (data === null) return null;
  if (typeof data !== "object" || Array.isArray(data)) throw new Error("Event access row unavailable");
  const row = data as Record<string, unknown>;
  if (typeof row[field] !== "string" || row[field] === "") throw new Error("Event access row unavailable");
  return row;
}

// The saved list has at most 50 items. The feed filter has already read
// this viewer's roles, friendships and RSVPs in bulk. Load only scoped
// memberships here, then run the same visibility decision as event detail.
export async function savedEventIds(
  client: SupabaseClient, events: EventAccessSubject[], viewerId: string,
  roles: Map<string, string>, friends: Set<string>, rsvps: Map<string, string>,
) {
  const circles = new Set<string>();
  const trips = new Map<string, TripPlace>();
  const circleIds = new Set<string>(), tripIds = new Set<string>();
  for (const event of events) {
    if (event.host_id === viewerId) continue;
    if (event.visibility === "circle" && event.circle_id && event.circle_id !== viewerId) circleIds.add(event.circle_id);
    if (event.visibility === "trip" && event.trip_id) tripIds.add(event.trip_id);
  }
  if (circleIds.size) {
    const { data, error } = await withoutBlockedMembers(client, { memberId: viewerId }, client.from("circle_memberships").select("user_id, other_id")
      .eq("other_id", viewerId).in("user_id", [...circleIds]));
    if (error || !Array.isArray(data)) throw new EventAccessUnavailableError("circle_memberships", error);
    for (const member of data) {
      if (member.other_id !== viewerId || !circleIds.has(member.user_id)) throw new EventAccessUnavailableError("circle_memberships", "unexpected membership");
      circles.add(member.user_id);
    }
  }
  if (tripIds.size) {
    const { data, error } = await client.from("trip_members").select("trip_id, role, status, permissions")
      .eq("user_id", viewerId).in("trip_id", [...tripIds]);
    if (error || !Array.isArray(data)) throw new EventAccessUnavailableError("trip_members", error);
    for (const member of data) {
      if (!tripIds.has(member.trip_id) || trips.has(member.trip_id) || typeof member.role !== "string" || !member.role)
        throw new EventAccessUnavailableError("trip_members", "ambiguous membership");
      trips.set(member.trip_id, member);
    }
  }
  const allowed = new Set<string>();
  const page = { roles, friends, rsvps, circles, trips };
  for (const event of events) {
    const access = await resolveEventViewAccess(client, event, viewerId, page);
    if (access === "unavailable") throw new EventAccessUnavailableError("event view", "incomplete saved event");
    if (access === "allowed") allowed.add(event.id);
  }
  return allowed;
}

export async function readEventViewAccess(client: SupabaseClient, event: EventAccessSubject, viewerId: string): Promise<EventViewAccess> {
  return resolveEventViewAccess(client, event, viewerId);
}

async function resolveEventViewAccess(client: SupabaseClient, event: EventAccessSubject, viewerId: string, page?: {
  roles: Map<string, string>; friends: Set<string>; rsvps: Map<string, string>;
  circles: Set<string>; trips: Map<string, TripPlace>;
}): Promise<EventViewAccess> {
  if (!event || typeof event.id !== "string" || !event.id || event.host_id !== null && (typeof event.host_id !== "string" || !event.host_id) || !viewerId) return "unavailable";
  if (event.host_id === viewerId) return "allowed";
  try {
    const role = page ? page.roles.get(event.id) : (await readAccessRow(client.from("event_roles").select("role")
      .eq("event_id", event.id).eq("user_id", viewerId).maybeSingle(), "role"))?.role;
    if (role && ["co_host", "moderator"].includes(String(role))) return "allowed"; if (role === "banned") return "denied"; // a ban is no part in the event
    if (["draft", "cancelled", "archived"].includes(event.state ?? "")) return "denied"; if (event.host_id === null) return role !== "banned" && (role || await answerOf(client, event.id, viewerId, page?.rsvps)) ? "allowed" : "denied"; // without a host it stays for whoever is part of it, and for nobody else, whatever its audience was
    if (event.visibility === "public") return "allowed";
    if (event.visibility === "circle") {
      if (!event.circle_id) return "denied";
      if (event.circle_id === viewerId) return "allowed";
      if (page) return page.circles.has(event.circle_id) ? "allowed" : "denied";
      const member = await readAccessRow(withoutBlockedMembers(client, { ownerId: event.circle_id, memberId: viewerId }, client.from("circle_memberships").select("other_id")
        .eq("user_id", event.circle_id).eq("other_id", viewerId).maybeSingle()), "other_id");
      return member?.other_id === viewerId ? "allowed" : "denied";
    }
    if (event.visibility === "trip") {
      if (!event.trip_id) return "denied";
      const member = page ? page.trips.get(event.trip_id) : await readAccessRow(client.from("trip_members").select("role, status, permissions")
        .eq("trip_id", event.trip_id).eq("user_id", viewerId).maybeSingle(), "role");
      if (member && (typeof member.status !== "string" || member.status === "")) return "unavailable";
      return member?.status === "accepted" && TRIP_ROLES.includes(String(member.role)) && retainedAccessOf(member) !== "retained_record_only" ? "allowed" : "denied"; // the restored record of an ended trip is no current place on it (lib/http.ts isLiveTripMember)
    }
    if (event.visibility === "friends_only") {
      const friendship = page ? page.friends.has(event.host_id) : await readAccessRow(client.from("user_friendships").select("user_a")
        .or(`and(user_a.eq.${viewerId},user_b.eq.${event.host_id}),and(user_b.eq.${viewerId},user_a.eq.${event.host_id})`)
        .maybeSingle(), "user_a");
      if (friendship) return "allowed";
    }
    const rsvp = await answerOf(client, event.id, viewerId, page?.rsvps);
    return rsvp || role ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
}

/** What this person answered to the event: from the list's own read when it has one. */
async function answerOf(client: SupabaseClient, eventId: string, viewerId: string, rsvps?: Map<string, string>) {
  return rsvps ? rsvps.get(eventId) : readAccessRow(client.from("event_rsvps").select("status")
    .eq("event_id", eventId).eq("user_id", viewerId).maybeSingle(), "status");
}

/** Ids per read: they travel in the address of the request. */
const AUDIENCE_CHUNK = 100;

/**
 * Who of these people may still be told about an event, on the phone or in the app: nobody across a block with its host, in
 * either direction, and for an event of a circle or a trip only who is in it now. An answer that is stored does not
 * end with a block, so whoever sends to the people of an event asks here first, and asks again before a late retry. That
 * holds for every message, also for a cancellation. Whoever manages the event as co-host or moderator hears of it without
 * being in the circle or the trip, as they can open it. Of an event without a host those hear who can still open it
 * (whoIsPartOf). Throws when anything cannot be read: the caller then tells nobody.
 */
export async function whoMayHearOfEvent(client: SupabaseClient, eventId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const { data: event, error } = await client.from("events").select("id, host_id, visibility, circle_id, trip_id").eq("id", eventId).maybeSingle();
  if (error || !event || event.host_id !== null && !event.host_id) throw new EventAccessUnavailableError("events", error ?? "no event");
  if (event.host_id === null) return whoIsPartOf(client, eventId, userIds);
  const blocked = await readBlockExclusions(client, event.host_id, { among: userIds.filter((id) => id !== event.host_id) });
  if (!blocked.ok) throw new EventAccessUnavailableError("blocks", "the blocks of the host could not be read");
  const heard = userIds.filter((id) => !isExcluded(blocked, id));
  const ofCircle = event.visibility === "circle", groupId: string | null = ofCircle ? event.circle_id : event.trip_id;
  if (!ofCircle && event.visibility !== "trip") return new Set(heard);
  const inside = new Set<string>([event.host_id]);
  if (ofCircle && groupId) inside.add(groupId); // a circle's id is its owner's
  for (let i = 0; groupId && i < heard.length; i += AUDIENCE_CHUNK) {
    const some = heard.slice(i, i + AUDIENCE_CHUNK);
    const members = ofCircle
      ? await withoutBlockedMembers<{ data: any; error: unknown }>(client, { ownerId: groupId }, client.from("circle_memberships").select("other_id").eq("user_id", groupId).in("other_id", some))
      : await client.from("trip_members").select("user_id, role, permissions").eq("trip_id", groupId).eq("status", "accepted").in("user_id", some);
    if (members.error || !Array.isArray(members.data)) throw ofCircle ? new EventAccessUnavailableError("circle_memberships", members.error) : new EventAccessUnavailableError("trip_members", members.error);
    for (const m of members.data as any[]) if (ofCircle || TRIP_ROLES.includes(String(m.role)) && retainedAccessOf(m) !== "retained_record_only") inside.add(ofCircle ? m.other_id : m.user_id);
  }
  const outside = groupId ? heard.filter((id) => !inside.has(id)) : [];
  for (let i = 0; i < outside.length; i += AUDIENCE_CHUNK) {
    const { data: roles, error: unread } = await client.from("event_roles").select("user_id, role").eq("event_id", eventId).in("user_id", outside.slice(i, i + AUDIENCE_CHUNK));
    if (unread || !Array.isArray(roles)) throw new EventAccessUnavailableError("event_roles", unread);
    for (const r of roles as any[]) if (MANAGERS.includes(String(r.role))) inside.add(r.user_id);
  }
  return new Set(heard.filter((id) => inside.has(id)));
}
/** The roles of an event that open it whatever its audience is (resolveEventViewAccess). */
const MANAGERS: readonly string[] = ["co_host", "moderator"];

/** Of these people, who has a role on the event or answered it: an event without a host is open to nobody else. */
export async function whoIsPartOf(client: SupabaseClient, eventId: string, userIds: readonly string[]): Promise<Set<string>> {
  const part = new Set<string>(), banned = new Set<string>();
  for (let i = 0; i < userIds.length; i += AUDIENCE_CHUNK) {
    const some = userIds.slice(i, i + AUDIENCE_CHUNK);
    const [roles, answers] = await Promise.all([
      client.from("event_roles").select("user_id, role").eq("event_id", eventId).in("user_id", some),
      client.from("event_rsvps").select("user_id").eq("event_id", eventId).in("user_id", some),
    ]);
    if (roles.error || !Array.isArray(roles.data)) throw new EventAccessUnavailableError("event_roles", roles.error);
    if (answers.error || !Array.isArray(answers.data)) throw new EventAccessUnavailableError("event_rsvps", answers.error);
    for (const r of roles.data as any[]) (r.role === "banned" ? banned : part).add(r.user_id);
    for (const a of answers.data as any[]) part.add(a.user_id);
  }
  for (const id of banned) part.delete(id);
  return part;
}

/**
 * An event-access input (the event row, or the caller's event_roles row) could
 * not be read (wave 5). routes/events.ts getEventRole answers a bare role or
 * null and DISCARDED both reads' errors, so a failed read was "no role": a host
 * was told 403 "only the host can…" by a query that never answered. It has no
 * room for a third state across its ~45 callers, so it THROWS this — the
 * TripAccessUnavailableError device (lib/http.ts): the global error handler
 * (lib/errorEnvelope.ts) reads `status` / `code`, so an uncaught one is 503
 * `degraded_unavailable`, retryable, and Express 5 forwards a rejected async
 * handler there with no try/catch in the route.
 */
export class EventAccessUnavailableError extends Error {
  readonly input: string;
  readonly status: number = 503;
  readonly code = "degraded_unavailable";
  constructor(input: string, error: unknown) {
    super(`event access input ${input} unavailable — refusing to answer: ${String((error as { message?: unknown; code?: unknown } | null)?.message ?? (error as { code?: unknown } | null)?.code ?? error)}`);
    this.name = "EventAccessUnavailableError";
    this.input = input;
  }
}
