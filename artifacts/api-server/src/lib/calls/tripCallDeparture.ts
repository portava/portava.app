/**
 * Somebody who left a trip does not stay in its crew call. Access is asked for only when a call is joined, so a seat
 * taken before the departure stays open until it is ended here.
 *
 * The seat ends as an ordinary leave, never as `removed`: that state is final, and would keep the person out of the
 * same room after a real return.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { logger } from "../logger.js";
import { applyEvent, type RoomAdminPort } from "./callReconciler.js";
import { makeCallStore } from "./callStoreAdapter.js";
import { livekitEnvStatus, makeRoomAdmin, readLivekitEnv } from "./livekitService.js";

type Store = Pick<ReturnType<typeof makeCallStore>, "findOpenGroupSession" | "getParticipant" | "markParticipantLeft"> & Parameters<typeof applyEvent>[0];

/** Null when the provider is not configured: then there is no room anybody could be in. */
export function configuredRooms(): RoomAdminPort | null {
  return livekitEnvStatus().ok ? makeRoomAdmin(readLivekitEnv()) : null;
}

/** Throws when the seat could not be ended, so the caller can say so. Safe to repeat. */
export async function endTripCallSeat(
  sc: SupabaseClient, tripId: string, userId: string,
  { store = makeCallStore(sc) as Store, rooms = configuredRooms(), now = new Date().toISOString() }: { store?: Store; rooms?: RoomAdminPort | null; now?: string } = {},
): Promise<"none" | "ended"> {
  const session = await store.findOpenGroupSession("trip_crew", tripId);
  if (!session) return "none";
  const seat = await store.getParticipant!(session.id, userId);
  // A person who left the call on their own may still be connected on another device, so the room is asked for them too.
  if (!seat || (seat.status !== "joined" && seat.status !== "left")) return "none";
  if (seat.status === "joined") await store.markParticipantLeft(session.id, userId, now, seat.joinId ?? null);
  if (rooms) await rooms.removeParticipant!(session.roomName, userId);
  await applyEvent(store, rooms ?? { endRoom: async () => {} }, session, { type: "END" }, now, true);
  return "ended";
}

/** Replaced in tests. Whoever took the person off the trip does not wait longer than this for the call provider. */
export const tripCallEffects: { rooms: () => RoomAdminPort | null; waitMs: number } = { rooms: () => configuredRooms(), waitMs: 3_000 };

/**
 * For a removal that is already stored: never throws, and does not hold up its answer for long. The place is read once
 * more, by the rule of the sweep: somebody who is on the trip again keeps the seat, and without an answer nobody is taken
 * out. The sweep finishes what fails here.
 */
export async function withdrawFromTripCall(sc: SupabaseClient, tripId: string, userId: string): Promise<void> {
  const trip = tripId.toLowerCase(), person = userId.toLowerCase();
  const work = (async () => {
    if ((await makeCallStore(sc).readTripPlaces!(trip, [person])).has(person)) return;
    await endTripCallSeat(sc, trip, person, { rooms: tripCallEffects.rooms() });
  })().catch((err: unknown) => {
    logger.error({ err, tripId, userId }, "trip call: a seat without a place was not ended; the next sweep tries again");
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((done) => { timer = setTimeout(done, tripCallEffects.waitMs); })]);
  clearTimeout(timer);
}
