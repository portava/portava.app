import type { SupabaseClient } from "@supabase/supabase-js";
import { applyEvent, type CallStore, type RoomAdminPort } from "./callReconciler.js";
import { makeCallStore, type CallStoreEx } from "./callStoreAdapter.js";
import { livekitEnvStatus, makeRoomAdmin, readLivekitEnv } from "./livekitService.js";

type Store = CallStore & Pick<CallStoreEx, "findOpenGroupSession" | "getParticipant">;

function configuredRooms(): RoomAdminPort | null {
  return livekitEnvStatus().ok ? makeRoomAdmin(readLivekitEnv()) : null;
}

/** A trip departure ends the current call membership. A later invitation may let the person return. */
export async function endTripCallSeat(
  sc: SupabaseClient, tripId: string, userId: string,
  { store = makeCallStore(sc), rooms = configuredRooms(), now = new Date().toISOString() }:
    { store?: Store; rooms?: RoomAdminPort | null; now?: string } = {},
): Promise<"none" | "ended"> {
  const session = await store.findOpenGroupSession("trip_crew", tripId);
  if (!session) return "none";
  const seat = await store.getParticipant(session.id, userId);
  if (!seat || (seat.status !== "joined" && seat.status !== "left")) return "none";

  if (seat.status === "joined") {
    await store.markParticipantLeft(session.id, userId, now, seat.joinId ?? null);
  }
  // A device can still be connected after the person's last recorded leave.
  if (rooms) {
    if (!rooms.removeParticipant) throw new Error("Room removal unavailable");
    await rooms.removeParticipant(session.roomName, userId);
  }
  await applyEvent(store, rooms ?? { endRoom: async () => {} }, session, { type: "END" }, now, true);
  return "ended";
}
