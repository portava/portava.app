/**
 * Who may have a command change an item of the plan: asked before it is issued, by POST /trips/:id/commands and by the
 * queue of a phone that was offline (POST /trips/:id/operations). The kernel checks that the actor is on the trip and
 * nothing else, so these are the rules of the plan's own doors, asked for a command:
 *   - a private plan is its creator's alone (privateItemEditRefusal);
 *   - a layover's row is changed in the layover (layoverRefusalOf).
 *
 * Every command that names an item is asked about, so that one that is added later is not let through by being new. Two
 * change nothing that is the plan's: its place in the list, and the stop of a route that was made from it.
 */
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "../../lib/logger.js";
import { layoverRefusalOf } from "./layoverPlanRow.js";
import { NOT_A_UUID, privateItemEditRefusal } from "./privateAnchorShares.js";

const log = logger.child({ mod: "planItemCommands" });

interface Command { tripId: string; userId: string; type: string; payload: unknown }

export interface PlanItemRefusal { status: number; error: string; reason: string; message: string }

const NOT_THE_PLANS: ReadonlySet<string> = new Set(["REORDER_PLAN", "LINK_PLAN_ROUTE_STOP"]);
/** What a command writes besides its patch. */
const WRITES: Readonly<Record<string, string>> = { START_PLAN: "status", SKIP_PLAN: "status", CONFIRM_PLAN: "status", CANCEL_PLAN: "status", COMPLETE_ACTIVITY: "status", REMOVE_PLAN: "removed_at" };
/** The reason for which an app keeps a change that was made offline, and sends it again. */
const UNREAD: PlanItemRefusal = { status: 503, error: "degraded_unavailable", reason: "TRIP_KERNEL_UNAVAILABLE", message: "We could not check this plan item right now. Please try again shortly." };

const object = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The item that a command would change, and its columns. Null: none, or none that it names in a way the kernel takes. */
async function itemChangedBy(sc: SupabaseClient, { tripId, type, payload }: Command): Promise<{ itemId: string; changed: string[] } | null> {
  const given = object(payload);
  if (type !== "ACCEPT_PROPOSAL") {
    if (NOT_THE_PLANS.has(type) || typeof given.item_id !== "string") return null;
    return { itemId: given.item_id, changed: [WRITES[type] ?? "updated_at", ...Object.keys(object(given.patch))] };
  }
  if (typeof given.proposal_id !== "string") return null;
  const { data, error } = await sc.from("trip_proposals").select("status, proposal_type, payload_json").eq("id", given.proposal_id).eq("trip_id", tripId).maybeSingle();
  if (error && error.code !== NOT_A_UUID) throw error;
  // Only a pending one still changes something. The others change no plan that is there: they add one, or nothing.
  if (data?.status !== "pending" || (data.proposal_type !== "move_plan" && data.proposal_type !== "cancel_plan")) return null;
  const itemId = object(data.payload_json).plan_id;
  return typeof itemId === "string" ? { itemId, changed: data.proposal_type === "cancel_plan" ? ["status"] : ["starts_at", "ends_at", "day_date"] } : null;
}

/** Null: neither rule has a say in it, and whatever else is wrong with the command is the kernel's to name. */
export async function planItemRefusalOfCommand(sc: SupabaseClient, command: Command): Promise<PlanItemRefusal | null> {
  const { tripId, userId, type } = command;
  try {
    const change = await itemChangedBy(sc, command);
    if (change === null) return null;
    const { refusal } = await privateItemEditRefusal(sc, tripId, change.itemId, userId, change.changed);
    if (refusal?.code === "forbidden") return { status: 403, error: refusal.code, reason: "TRIP_AUTH_NOT_CREATOR", message: refusal.message };
    return refusal ? UNREAD : await layoverRefusalOf(sc, { tripId, itemId: change.itemId, userId }, change.changed);
  } catch (err) {
    log.warn({ err, tripId, type }, "what a command would change in the plan could not be read: refusing it");
    return UNREAD;
  }
}

/** The same at POST /trips/:id/commands, whose refusals have a shape of their own. True when it was refused, and answered. */
export async function refusePlanItemCommand(res: Response, sc: SupabaseClient, command: Command): Promise<boolean> {
  const refusal = await planItemRefusalOfCommand(sc, command);
  if (refusal) res.status(refusal.status).json({ ok: false, error: refusal.error, reason: refusal.reason, message: refusal.message, detail: refusal.message });
  return refusal !== null;
}
