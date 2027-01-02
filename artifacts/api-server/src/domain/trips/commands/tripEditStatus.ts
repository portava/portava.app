/**
 * The state of a trip that is being edited (PATCH /trips/:tripId and its /settings).
 *
 * The server works the state out from the trip it has read. An edit used to store that state every time, so a new title
 * that arrived after the trip had been cancelled or completed opened it again. Now the state is stored only when the edit
 * changes it, and only on the trip it was worked out for: with the kernel by the trip's version, without it by the state
 * that was read. Otherwise the trip is read and judged once more. A trip that ended in between stays ended: whoever sent
 * the edit had not seen that. Whoever has seen it may open a completed trip again with new dates, as before.
 */
import { statusAfterEdit } from "../invariants/tripStatus.js";

type Row = Record<string, any>;

/** How often an edit is judged again when others change the trip at the same moment. */
export const EDIT_AGAIN = 5;

/** Leaves the state out of the patch when the edit does not change it. */
export function settleEditedStatus(patch: Row, trip: Row, edit: Row, computed: Parameters<typeof statusAfterEdit>[0]): void {
  const status = trip.endedMeanwhile ? trip.status : statusAfterEdit(computed, trip as Parameters<typeof statusAfterEdit>[1], edit as Parameters<typeof statusAfterEdit>[2]);
  if (status === trip.status) delete patch.status; else patch.status = status;
}

/** A draft becomes a trip by its title and its city together, so an edit that leaves it a draft depends on what it read as well. */
const judged = (patch: Row, trip: Row): boolean => patch.status !== undefined || trip.status === "draft";

/** The version the state was worked out for. Null when the edit does not depend on it, or the version was not read. */
export const versionJudged = (patch: Row, trip: Row): number | null =>
  judged(patch, trip) && Number.isSafeInteger(Number(trip.version ?? NaN)) ? Number(trip.version) : null;

/** The same condition for a direct write. */
export function onlyAsJudged<Q extends { eq(column: string, value: any): Q }>(query: Q, patch: Row, trip: Row): Q {
  if (!judged(patch, trip) || trip.status == null) return query;
  const same = query.eq("status", trip.status);
  return trip.status !== "draft" || trip.title == null || trip.destination_city == null ? same : same.eq("title", trip.title).eq("destination_city", trip.destination_city);
}

/** `.single()` found no row: the trip has another state by now, or is gone. */
export const nothingMatched = (error: { code?: string } | null | undefined): boolean => error?.code === "PGRST116";

/** Puts what is stored now over the trip that was read. False when it cannot be read or is gone, or when it ended meanwhile and the edit asks for another state: that is refused. */
export async function readEditedTrip(sc: any, tripId: string, trip: Row, edit: Row): Promise<boolean> {
  const { data, error } = await sc.from("trips").select("title, destination_city, start_date, end_date, status, timezone, version").eq("id", tripId).maybeSingle();
  if (error || !data) return false;
  const endedMeanwhile = ["completed", "cancelled", "archived"].includes(data.status) && (trip.endedMeanwhile === true || data.status !== trip.status);
  if (endedMeanwhile && edit.status !== undefined && edit.status !== data.status) return false;
  Object.assign(trip, data, { endedMeanwhile });
  return true;
}

/** The state of the trip after an edit. The answer to the same edit once more is the one of the first time, so for that the trip is read again. If it cannot be read, the answer counts: an ended trip shares nobody's place. */
export async function statusAfterWrite(sc: any, tripId: string, updated: Row | null, repeated: boolean): Promise<unknown> {
  if (!repeated) return updated?.status;
  const { data, error } = await sc.from("trips").select("status").eq("id", tripId).maybeSingle();
  return error || !data ? updated?.status : data.status;
}
