/**
 * A layover's row in a trip's plan follows the layover (census-trips TR425, "Layover nested in journey").
 *
 * A layover that is part of a trip has one row in that trip's plan, and every change of the layover or of its flights
 * writes the row again (routes/airport.ts, mirrorSessionToTrip). A change of the row itself would say something else than
 * the layover until then, and a row that was taken out would come back. So the doors that change a row of the plan ask
 * here first, and send its traveller to the layover, where the two change together. The mirror passes through none of them.
 *
 * WHOSE RULE IT IS: the traveller's. To everybody else the row is a private plan like any other, which is its creator's
 * alone, and the doors ask that first (privateItemEditRefusal). So nobody else is answered here, and no answer to them
 * depends on whether there is a layover, or on how it is getting on.
 *
 * WHEN THE ROW FOLLOWS: while the mirror would write it, and the layover has a page and a way out of the trip. Layovers and
 * their connections are switched on, and this one is live, has not left yet and is part of this trip. In every other case
 * the row is like any other. So is what a finished row says, for §3.3 draws no arrow back and the mirror leaves it; but
 * taken out, it would come back.
 *
 * ON THE WAY BACK to the airport (`returning`) the layover itself can no longer be changed, and not be taken out of the trip
 * either. So its traveller may take the row out of the plan here, and the mirror does not bring it back then.
 *
 * WHAT IS THE LAYOVER'S: the fields that the mirror writes (TEXTS, TIMES), and that the row is there. Notes, who may see
 * it, its order and its lock are the traveller's.
 *
 * WHAT CANNOT BE READ is refused as unavailable: nobody knows then whether the row follows.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { planStatusTransitionRefused } from "../../domain/trips/commands/tripKernel.js";
import { isOwnLayover } from "../../domain/trips/policies/layoverInPlan.js";
import { storedMs } from "../../domain/trips/services/PlanItemTime.js";
import { readFlagState } from "../../lib/featureFlags.js";
import { sendError } from "../../lib/http.js";
import { logger } from "../../lib/logger.js";
import { LAYOVER_LIVE_SESSION_STATUSES } from "../../services/airport/LayoverSessionService.js";
import type { PlanTimeWrite } from "./planItemTimes.js";
import { NOT_A_UUID } from "./privateAnchorShares.js";

const log = logger.child({ mod: "layoverPlanRow" });

type Row = Record<string, unknown>;
interface Asked { tripId: string; itemId: string; userId: string }

export interface LayoverRefusal {
  status: 400 | 409 | 503;
  error: "invalid_payload" | "conflict" | "degraded_unavailable";
  reason: string;
  message: string;
}

const FOLLOWS = { status: 409, error: "conflict", reason: "TRIP_PLAN_FOLLOWS_LAYOVER" } as const;
const CHANGE_IT_THERE: LayoverRefusal = { ...FOLLOWS, message: "This follows your layover. Open the layover to change it." };
const NOT_ON_THE_WAY_BACK: LayoverRefusal = { ...FOLLOWS, message: "This follows your layover and cannot be changed while you are on your way back to the airport. You can still take it out of the plan." };
const TAKE_IT_OUT_THERE: LayoverRefusal = { ...FOLLOWS, message: "This follows your layover. To take it out of this trip, open the layover." };
const NO_SUCH_CATEGORY: LayoverRefusal = { status: 400, error: "invalid_payload", reason: "TRIP_COMMAND_MALFORMED", message: "This category cannot be chosen." };
/** The reason for which an app keeps a change that was made offline, and sends it again. */
const UNREAD: LayoverRefusal = { status: 503, error: "degraded_unavailable", reason: "TRIP_KERNEL_UNAVAILABLE", message: "We could not check this plan right now, so nothing was changed. Please try again shortly." };

function unread(err: unknown, about: Record<string, unknown>): LayoverRefusal {
  log.warn({ err, ...about }, "whether a row of the plan follows a layover could not be read: refusing the change");
  return UNREAD;
}

async function storedRow(sc: SupabaseClient, tripId: string, itemId: string): Promise<Row | null> {
  const { data, error } = await sc.from("trip_plan_items").select("*").eq("id", itemId).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
  if (error && error.code !== NOT_A_UUID) throw error;
  return data as Row | null;
}

/**
 * The status of the layover of theirs that this row follows, in what it says or, `takingOut`, in being there. Null: it
 * follows none. Throws when that cannot be read.
 */
async function followedLayover(sc: SupabaseClient, userId: string, row: Row | null, takingOut: boolean): Promise<string | null> {
  if (!row || !isOwnLayover(row, userId) || (!takingOut && planStatusTransitionRefused(row.status as string | null, "confirmed"))) return null;
  const switches = await Promise.all([readFlagState(sc, "airport_mode_enabled"), readFlagState(sc, "layover_flight_connections_enabled")]);
  if (switches.includes("off")) return null;
  if (switches.includes("unknown")) throw new Error("whether layovers and their connections are switched on could not be read");
  const { data: layover, error } = await sc.from("layover_sessions").select("user_id, trip_id, status, departure_time").eq("id", String(row.source_id)).maybeSingle();
  if (error) throw error;
  if (!layover || layover.user_id !== userId || layover.trip_id !== row.trip_id || !(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(layover.status)) return null;
  const leaves = storedMs(layover.departure_time);
  if (leaves === null) throw new Error("the departure of the layover could not be read");
  return leaves > Date.now() ? layover.status : null;
}

const changeRefusedWhile = (status: string): LayoverRefusal => (status === "returning" ? NOT_ON_THE_WAY_BACK : CHANGE_IT_THERE);

/** May this person change these columns of the row, or take it out ("removed_at")? Null: the layover has no say in it. */
export async function layoverRefusalOf(sc: SupabaseClient, { tripId, itemId, userId }: Asked, changed: readonly string[]): Promise<LayoverRefusal | null> {
  const takingOut = changed.includes("removed_at");
  if (!takingOut && !changed.some((column) => [...TEXTS, ...TIMES].some(([its]) => its === column))) return null;
  try {
    const status = await followedLayover(sc, userId, await storedRow(sc, tripId, itemId), takingOut);
    if (status === null) return null;
    if (!takingOut) return changeRefusedWhile(status);
    return status === "returning" ? null : TAKE_IT_OUT_THERE;
  } catch (err) {
    return unread(err, { tripId, itemId });
  }
}

/** The plan's own doors answer with a code and a sentence, and with the reason where the layover is it. */
function answer(res: Response, r: LayoverRefusal): void {
  sendError(res, r.error, r.message, r.error === "conflict" ? { reason: r.reason } : undefined);
}

// ── Taking a row out ─────────────────────────────────────────────────────────

/** Asked before a row is removed from the plan. True when that was refused, and answered. */
export async function refuseTakingOutLayoverRow(res: Response, sc: SupabaseClient, asked: Asked): Promise<boolean> {
  const refusal = await layoverRefusalOf(sc, asked, ["removed_at"]);
  if (refusal) answer(res, refusal);
  return refusal !== null;
}

// ── Editing a row ────────────────────────────────────────────────────────────

/** What the mirror writes, by its column and its name in a request. */
const TEXTS = [["title", "title"], ["category", "category"], ["status", "status"], ["location_name", "locationName"]] as const;
const TIMES = [["day_date", "dayDate"], ["starts_at", "startsAt"], ["ends_at", "endsAt"]] as const;
const LAYOVER_CATEGORY = "layover";

/** Does the edit send back what the row has? Of the hours a form knows only the minute. */
function sameValue(column: string, sent: unknown, held: unknown): boolean {
  if (column === "starts_at" || column === "ends_at") {
    const [a, b] = [storedMs(sent), storedMs(held)];
    return a === null || b === null ? a === b : Math.abs(a - b) < 60_000;
  }
  return String(sent ?? "").trim() === String(held ?? "").trim();
}

/**
 * An edit, judged before it is written. A form sends back every field that it showed, so a field of the layover's with the
 * value that the row has is no change. It leaves the edit all the same: to the kernel a day or an hour in it is a move, and
 * the plan would no longer be confirmed. `time` is what the sent day and hours would store (planTimesForChange).
 *
 * Null when the edit was refused, and answered. `row`: the item as stored, when it follows a layover of theirs.
 */
export async function leaveOutLayoverFields(
  res: Response, sc: SupabaseClient, asked: Asked, { patch, dbPatch, time }: { patch: Row; dbPatch: Row; time: PlanTimeWrite },
): Promise<{ row: Row | null } | null> {
  if (![...TEXTS, ...TIMES].some(([column]) => column in dbPatch)) return { row: null };
  const refuse = (refusal: LayoverRefusal): null => { answer(res, refusal); return null; };
  try {
    const row = await storedRow(sc, asked.tripId, asked.itemId);
    // Only a layover has this category, so its traveller's form can send it back and nobody can choose it.
    if (dbPatch.category === LAYOVER_CATEGORY && !(row?.creator_id === asked.userId && row?.category === LAYOVER_CATEGORY)) return refuse(NO_SUCH_CATEGORY);
    const status = await followedLayover(sc, asked.userId, row, false);
    if (!row || status === null) return { row: null };
    const changed = TEXTS.some(([column]) => column in dbPatch && !sameValue(column, dbPatch[column], row[column]))
      || (time.ok ? TIMES.some(([column, name]) => name in time.patch && !sameValue(column, time.patch[name], row[column])) : time.code === "invalid_payload");
    if (changed) return refuse(changeRefusedWhile(status));
    for (const [column, name] of TEXTS) { delete dbPatch[column]; delete patch[name]; }
    if (time.ok) for (const [, name] of TIMES) delete time.patch[name];
    return { row };
  } catch (err) {
    return refuse(unread(err, { ...asked }));
  }
}
