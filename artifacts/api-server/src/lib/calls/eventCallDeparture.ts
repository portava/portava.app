/**
 * Somebody whose place at an event ended does not stay in its voice room, and only its staff stays in the room of an
 * event that was called off. As for a trip (tripCallDeparture.ts), a seat taken before that stays open until it is ended
 * here, and it ends as an ordinary leave, so that a real return can join again.
 *
 * Who still has a place is asked of the rule that lets somebody join the room: a moderator who is taken off the list of
 * attendees keeps the seat. Without an answer nobody is taken out. The sweep finishes what fails here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../logger.js";
import { applyEvent, type RoomAdminPort } from "./callReconciler.js";
import { makeCallStore } from "./callStoreAdapter.js";
import { configuredRooms } from "./tripCallDeparture.js";

/** Replaced in tests. Whoever changed the event does not wait longer than this for the call provider. */
export const eventCallEffects: { rooms: () => RoomAdminPort | null; waitMs: number } = { rooms: () => configuredRooms(), waitMs: 3_000 };

/** Ends the seats that have no place any more: of this person, or of everybody. Throws when a part failed. Safe to repeat. */
export async function endEventCallSeats(sc: SupabaseClient, eventId: string, userId: string | null): Promise<void> {
  const store = makeCallStore(sc), now = new Date().toISOString();
  const session = await store.findOpenGroupSession("event", eventId.toLowerCase());
  if (!session) return;
  const all = userId === null ? await store.getParticipants(session.id) : [await store.getParticipant(session.id, userId)];
  // A person who left the call on their own may still be connected on another device, so the room is asked for them too.
  const seats = all.flatMap((seat) => (seat && (seat.status === "joined" || seat.status === "left") ? [seat] : []));
  if (seats.length === 0) return;
  const places = await store.readEventPlaces!(session.contextId, seats.map((seat) => seat.userId));
  const gone = seats.filter((seat) => !places.has(seat.userId));
  if (gone.length === 0) return;
  const rooms = eventCallEffects.rooms();
  const parts = await Promise.allSettled(gone.map(async (seat) => {
    if (seat.status === "joined") await store.markParticipantLeft(session.id, seat.userId, now, seat.joinId ?? null);
    if (rooms) await rooms.removeParticipant!(session.roomName, seat.userId);
  }));
  // While somebody may still be connected the call stays open: the sweep looks into open calls only.
  const failed = parts.find((part) => part.status === "rejected");
  if (failed) throw failed.reason;
  await applyEvent(store, rooms ?? { endRoom: async () => {} }, session, { type: "END" }, now, true);
}

/** For a change of the event that is already stored: never throws, and does not hold up its answer for long. */
export async function withdrawFromEventCall(sc: SupabaseClient, eventId: string, userId: string | null = null): Promise<void> {
  const work = endEventCallSeats(sc, eventId, userId).catch((err: unknown) => {
    logger.error({ err, eventId, userId }, "event call: a seat without a place was not ended; the next sweep tries again");
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((done) => { timer = setTimeout(done, eventCallEffects.waitMs); })]);
  clearTimeout(timer);
}
