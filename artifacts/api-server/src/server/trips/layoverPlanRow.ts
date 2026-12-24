/**
 * A layover's row in a trip's plan follows the layover (census-trips TR425, "Layover nested in journey").
 *
 * A layover that is part of a trip has one row in that trip's plan, and every change of the layover or of its flights
 * writes the row again (routes/airport.ts, mirrorSessionToTrip). A change of the row itself would say something else than
 * the layover until then, and a row that was taken out would come back. So the doors that change a row of the plan ask
 * here first, and send its traveller to the layover, where the two change together. The mirror passes through none of them.
 *
 * WHEN THE ROW FOLLOWS: exactly while the mirror would write it. Layovers are switched on; this one is live, has not left
 * yet and is part of this trip; and its traveller is still on the trip. In every other case the row is like any other. So
 * is what a finished row says, for §3.3 draws no arrow back and the mirror leaves it; but taken out, it would come back.
 *
 * WHAT IS THE LAYOVER'S: the fields that the mirror writes (TEXTS, TIMES), and that the row is there. Notes, who may see
 * it, its order and its lock are the traveller's.
 *
 * WHAT OTHERS ARE TOLD: to them the row is a "Private plan". They hear that it is not theirs to change, in words that fit
 * any plan and without this rule's reason, which names the layover. A field that they are not shown counts as changed
 * whatever they send, so that a guess is never confirmed.
 *
 * WHAT CANNOT BE READ is refused as unavailable: nobody knows then whether the row follows.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { planStatusTransitionRefused } from "../../domain/trips/commands/tripKernel.js";
import { isLayoverRow } from "../../domain/trips/policies/layoverInPlan.js";
import { planScopeAdmitsCrew } from "../../domain/trips/policies/privateAnchorAccess.js";
import { storedMs } from "../../domain/trips/services/PlanItemTime.js";
import { readFlagState } from "../../lib/featureFlags.js";
import { isAcceptedTripMember, sendError } from "../../lib/http.js";
import { logger } from "../../lib/logger.js";
import { LAYOVER_LIVE_SESSION_STATUSES } from "../../services/airport/LayoverSessionService.js";
import type { PlanTimeWrite } from "./planItemTimes.js";

const log = logger.child({ mod: "layoverPlanRow" });

type Row = Record<string, unknown>;
interface Asked { tripId: string; itemId: string; userId: string }

export interface LayoverRefusal {
  status: 400 | 403 | 409 | 503;
  error: "invalid_payload" | "forbidden" | "conflict" | "degraded_unavailable";
  reason: string;
  message: string;
}

const FOLLOWS = { status: 409, error: "conflict", reason: "TRIP_PLAN_FOLLOWS_LAYOVER" } as const;
const CHANGE_IT_THERE: LayoverRefusal = { ...FOLLOWS, message: "This follows your layover. Open the layover to change it." };
const TAKE_IT_OUT_THERE: LayoverRefusal = { ...FOLLOWS, message: "This follows your layover. To take it out of this trip, open the layover." };
const NOT_THEIRS: LayoverRefusal = { status: 403, error: "forbidden", reason: "TRIP_AUTH_NOT_CREATOR", message: "Only the person who added this plan can change it." };
const NO_SUCH_CATEGORY: LayoverRefusal = { status: 400, error: "invalid_payload", reason: "TRIP_COMMAND_MALFORMED", message: "This category cannot be chosen." };
/** The reason for which an app keeps a change that was made offline, and sends it again. */
const UNREAD: LayoverRefusal = { status: 503, error: "degraded_unavailable", reason: "TRIP_KERNEL_UNAVAILABLE", message: "We could not check this plan right now, so nothing was changed. Please try again shortly." };

function unread(err: unknown, about: Record<string, unknown>): LayoverRefusal {
  log.warn({ err, ...about }, "whether a row of the plan follows a layover could not be read: refusing the change");
  return UNREAD;
}

async function storedRow(sc: SupabaseClient, tripId: string, itemId: string): Promise<Row | null> {
  const { data, error } = await sc.from("trip_plan_items").select("*").eq("id", itemId).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
  if (error) throw error;
  return data as Row | null;
}

/** Whose layover this row follows, in what it says or, `takingOut`, in being there. Null: nobody's. Throws when that cannot be read. */
async function followedTraveller(sc: SupabaseClient, tripId: string, row: Row | null, takingOut = false): Promise<string | null> {
  if (!row || !isLayoverRow(row) || (!takingOut && planStatusTransitionRefused(row.status as string | null, "confirmed"))) return null;
  const switched = await readFlagState(sc, "airport_mode_enabled");
  if (switched === "unknown") throw new Error("airport_mode_enabled could not be read");
  if (switched === "off") return null;
  const { data: layover, error } = await sc.from("layover_sessions").select("user_id, trip_id, status, departure_time").eq("id", String(row.source_id)).maybeSingle();
  if (error) throw error;
  if (!layover || layover.trip_id !== tripId || !(LAYOVER_LIVE_SESSION_STATUSES as readonly string[]).includes(layover.status)) return null;
  const leaves = storedMs(layover.departure_time);
  if (leaves === null) throw new Error("the departure of the layover could not be read");
  return leaves > Date.now() && (await isAcceptedTripMember(sc, tripId, layover.user_id)) ? layover.user_id : null;
}

/** Null: the layover has no say in it. `takingOut`: the row is to leave the plan, not to change in it. */
async function refusalFor(sc: SupabaseClient, { tripId, itemId, userId }: Asked, takingOut: boolean): Promise<LayoverRefusal | null> {
  const traveller = await followedTraveller(sc, tripId, await storedRow(sc, tripId, itemId), takingOut);
  if (traveller === null) return null;
  return traveller !== userId ? NOT_THEIRS : takingOut ? TAKE_IT_OUT_THERE : CHANGE_IT_THERE;
}

/** The plan's own doors answer with a code and a sentence. Only the traveller is given the reason too. */
function answer(res: Response, r: LayoverRefusal): void {
  sendError(res, r.error, r.message, r.error === "conflict" ? { reason: r.reason } : undefined);
}

// ── Taking a row out ─────────────────────────────────────────────────────────

/** Asked before a row is removed from the plan. True when that was refused, and answered. */
export async function refuseTakingOutLayoverRow(res: Response, sc: SupabaseClient, asked: Asked): Promise<boolean> {
  const refusal = await refusalFor(sc, asked, true).catch((err: unknown) => unread(err, { ...asked }));
  if (refusal) answer(res, refusal);
  return refusal !== null;
}

// ── Editing a row ────────────────────────────────────────────────────────────

/** What the mirror writes, by its column and its name in a request. */
const TEXTS = [["title", "title"], ["category", "category"], ["status", "status"], ["location_name", "locationName"]] as const;
const TIMES = [["day_date", "dayDate"], ["starts_at", "startsAt"], ["ends_at", "endsAt"]] as const;
/** What a "Private plan" shows of them to the others on the trip (redactWithheldPlanItem). */
const SHOWN_IN_SLOT: ReadonlySet<string> = new Set(["status", "day_date", "starts_at", "ends_at"]);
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
 * the plan would no longer be confirmed. `time` is what the sent day and hours would store (planTimesForChange), and
 * `refusedAnyway` that another rule keeps this person from the edit: about this row its words would promise too much.
 *
 * Null when the edit was refused, and answered. `row`: the item as stored, when it follows a layover.
 */
export async function leaveOutLayoverFields(
  res: Response, sc: SupabaseClient, asked: Asked,
  { patch, dbPatch, time, refusedAnyway }: { patch: Row; dbPatch: Row; time: PlanTimeWrite; refusedAnyway: boolean },
): Promise<{ row: Row | null } | null> {
  if (!refusedAnyway && ![...TEXTS, ...TIMES].some(([column]) => column in dbPatch)) return { row: null };
  const refuse = (refusal: LayoverRefusal): null => { answer(res, refusal); return null; };
  try {
    const row = await storedRow(sc, asked.tripId, asked.itemId);
    const traveller = await followedTraveller(sc, asked.tripId, row);
    const mine = traveller === asked.userId;
    if (!row || traveller === null) {
      // Only a layover has this category, so a form can send it back and nobody can choose it.
      const sentBack = row?.category === LAYOVER_CATEGORY && row.creator_id === asked.userId;
      return dbPatch.category === LAYOVER_CATEGORY && !sentBack ? refuse(NO_SUCH_CATEGORY) : { row: null };
    }
    const slot = planScopeAdmitsCrew(row); // else others are shown nothing of it, not even that it is there
    const kept = (column: string, sent: unknown): boolean => (mine || (slot && SHOWN_IN_SLOT.has(column))) && sameValue(column, sent, row[column]);
    const changed = TEXTS.some(([column]) => column in dbPatch && !kept(column, dbPatch[column]))
      || (time.ok ? TIMES.some(([column, name]) => name in time.patch && !kept(column, time.patch[name])) : time.code === "invalid_payload");
    if (changed || refusedAnyway) return refuse(mine ? CHANGE_IT_THERE : NOT_THEIRS);
    for (const [column, name] of TEXTS) { delete dbPatch[column]; delete patch[name]; }
    if (time.ok) for (const [, name] of TIMES) delete time.patch[name];
    return { row };
  } catch (err) {
    return refuse(unread(err, { ...asked }));
  }
}

// ── Commands ─────────────────────────────────────────────────────────────────

/** The row that a command changes in what a layover says of it, as the command or the proposal spells it. */
async function rowOfCommand(sc: SupabaseClient, tripId: string, type: string, payload: unknown): Promise<unknown> {
  const given = (payload ?? {}) as Row;
  if (type === "START_PLAN" || type === "SKIP_PLAN" || type === "COMPLETE_ACTIVITY") return given.item_id;
  if (type !== "ACCEPT_PROPOSAL" || typeof given.proposal_id !== "string") return null;
  const { data, error } = await sc.from("trip_proposals").select("status, proposal_type, payload_json").eq("id", given.proposal_id).eq("trip_id", tripId).maybeSingle();
  if (error) throw error;
  return data?.status === "pending" && (data.proposal_type === "move_plan" || data.proposal_type === "cancel_plan") ? data.payload_json?.plan_id : null;
}

/**
 * Asked before a command is issued that starts, skips or completes a plan, or that accepts a proposal to move or cancel
 * one. Null: the layover has no say in it, and whatever else is wrong with the command is the kernel's to name.
 */
export async function layoverRefusalOfCommand(sc: SupabaseClient, a: { tripId: string; userId: string; type: string; payload: unknown }): Promise<LayoverRefusal | null> {
  try {
    const itemId = await rowOfCommand(sc, a.tripId, a.type, a.payload);
    return typeof itemId === "string" ? await refusalFor(sc, { tripId: a.tripId, itemId, userId: a.userId }, false) : null;
  } catch (err) {
    return unread(err, { tripId: a.tripId, type: a.type });
  }
}

/** The same at POST /trips/:id/commands, whose refusals have a shape of their own. True when it was refused, and answered. */
export async function refuseLayoverCommand(res: Response, sc: SupabaseClient, a: { tripId: string; userId: string; type: string; payload: unknown }): Promise<boolean> {
  const refusal = await layoverRefusalOfCommand(sc, a);
  if (refusal) res.status(refusal.status).json({ ok: false, error: refusal.error, reason: refusal.reason, message: refusal.message, detail: refusal.message });
  return refusal !== null;
}
