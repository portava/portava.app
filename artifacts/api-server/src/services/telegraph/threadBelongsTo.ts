/**
 * What a chat is called and what it belongs to, for somebody whose membership the caller has just checked.
 *
 * A circle's chat and a group carry the name that the inbox shows. A trip or an event is named as its own page names it now,
 * and only while that page opens to this person: a place on the trip (openTrips), or the event page's own check. The roster
 * of a chat can be behind the trip's, so being in the chat is not enough for either. Where it is closed, gone or unreadable
 * the kind stays, without a name and without an id.
 *
 * Null means that there is nothing to say: a chat of two people, a booking, or a chat of which it could not be read
 * whether it is an event's (those are stored as direct chats).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { openTrips, type ListedTrip } from "../../domain/trips/policies/tripView.js";
import { errorText, logger } from "../../lib/logger.js";
import { opensForReader } from "../../routes/events.js";

export interface ThreadBelongsTo {
  title: string | null;
  context: { kind: "trip" | "circle" | "event"; id: string | null } | null;
}
interface Thread {
  threadId: string;
  threadType: string;
  tripId: string | null;
  circleOwnerId: string | null;
  title: string | null;
}

export async function threadBelongsTo(client: SupabaseClient, thread: Thread, viewerId: string): Promise<ThreadBelongsTo | null> {
  if (thread.threadType === "group") return { title: thread.title, context: null };
  if (thread.threadType === "circle") return { title: thread.title, context: { kind: "circle", id: thread.circleOwnerId } };
  if (thread.threadType === "trip") return tripOf(client, thread, viewerId);
  return thread.threadType === "direct" ? eventOf(client, thread.threadId, viewerId) : null;
}

async function tripOf(client: SupabaseClient, thread: Thread, viewerId: string): Promise<ThreadBelongsTo> {
  const closed: ThreadBelongsTo = { title: null, context: { kind: "trip", id: null } };
  if (!thread.tripId) return closed;
  const { data, error } = await client.from("trips").select("id, owner_id, title, visibility, status, end_date, timezone").eq("id", thread.tripId).maybeSingle();
  if (error) logger.warn({ threadId: thread.threadId, err: errorText(error) }, "the trip of a chat could not be read; the header does not name it");
  if (error || !data) return closed;
  const trip = data as ListedTrip & { title: string | null };
  const opening = (await openTrips(client, viewerId, [trip])).get(trip.id);
  if (!opening || opening === "visitor") return closed; // a public trip opens to anybody, but its chat is for whoever is on it
  return { title: trip.title ?? thread.title, context: { kind: "trip", id: trip.id } };
}

async function eventOf(client: SupabaseClient, threadId: string, viewerId: string): Promise<ThreadBelongsTo | null> {
  const { data: event, error } = await client.from("events").select("id, host_id, title, state, visibility, circle_id, trip_id").eq("chat_thread_id", threadId).maybeSingle();
  if (error) logger.warn({ threadId, err: errorText(error) }, "whether a chat is an event's could not be read; the header does not say");
  if (error || !event) return null;
  const open = await opensForReader(client, event, viewerId).catch((err: unknown) => {
    logger.warn({ threadId, err: errorText(err) }, "whether an event is open could not be read; the header does not name it");
    return false;
  });
  return { title: open ? event.title : null, context: { kind: "event", id: open ? event.id : null } };
}
