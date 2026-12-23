import type { SupabaseClient } from "@supabase/supabase-js"; import { withoutBlockedMembers } from "./circleMembers.js";

export type EventViewAccess = "allowed" | "denied" | "unavailable";

interface EventAccessSubject {
  id: string;
  host_id: string;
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
  const trips = new Map<string, { role: string; status: string }>();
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
    const { data, error } = await client.from("trip_members").select("trip_id, role, status")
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
  circles: Set<string>; trips: Map<string, { role: string; status: string }>;
}): Promise<EventViewAccess> {
  if (!event || typeof event.id !== "string" || !event.id || typeof event.host_id !== "string" || !event.host_id || !viewerId) return "unavailable";
  if (event.host_id === viewerId) return "allowed";
  try {
    const role = page ? page.roles.get(event.id) : (await readAccessRow(client.from("event_roles").select("role")
      .eq("event_id", event.id).eq("user_id", viewerId).maybeSingle(), "role"))?.role;
    if (role && ["co_host", "moderator"].includes(String(role))) return "allowed";
    if (["draft", "cancelled", "archived"].includes(event.state ?? "")) return "denied";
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
      const member = page ? page.trips.get(event.trip_id) : await readAccessRow(client.from("trip_members").select("role, status")
        .eq("trip_id", event.trip_id).eq("user_id", viewerId).maybeSingle(), "role");
      if (member && (typeof member.status !== "string" || member.status === "")) return "unavailable";
      return member?.status === "accepted" && ["owner", "co_host", "member", "viewer"].includes(String(member.role)) ? "allowed" : "denied";
    }
    if (event.visibility === "friends_only") {
      const friendship = page ? page.friends.has(event.host_id) : await readAccessRow(client.from("user_friendships").select("user_a")
        .or(`and(user_a.eq.${viewerId},user_b.eq.${event.host_id}),and(user_b.eq.${viewerId},user_a.eq.${event.host_id})`)
        .maybeSingle(), "user_a");
      if (friendship) return "allowed";
    }
    const rsvp = page ? page.rsvps.get(event.id) : await readAccessRow(client.from("event_rsvps").select("status")
      .eq("event_id", event.id).eq("user_id", viewerId).maybeSingle(), "status");
    return rsvp || role ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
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
