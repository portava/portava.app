/** The plan item of a booking whose end it cannot store (endForPlan): the commands that keep the two together. */
import { randomUUID } from "node:crypto";

import { executeTripCommand, readCommandEnvelope, sendKernelRejection, setTripVersionHeader } from "../../domain/trips/commands/tripKernel.js";
import { storedMs, typedInPlan } from "../../domain/trips/services/PlanItemTime.js";
import { sendError } from "../../lib/http.js";
import { endForPlan, withPlanTime } from "./planItemTimes.js";

/** Does with the plan item of a booking what trip_confirm_reviewed_reservation does, for an end that the item cannot store. Null: refused, and answered. */
export async function moveLinked(req: any, res: any, sc: any, tripId: string, userId: string, item: any, to: { category: string; day_date: string | null; starts_at: string | null; ends_at: string | null; notes: string | null }): Promise<any> {
  const { starts_at, ends_at, ...rest } = to;
  const typed = typedInPlan(item); // digits typed in the plan are another time than the booking's, even where the two are the same number
  const moved = typed.start || typed.end || storedMs(item.starts_at) !== storedMs(starts_at) || storedMs(item.ends_at) !== storedMs(ends_at);
  if (!moved && item.category === rest.category && (item.notes ?? null) === rest.notes) return item;
  const env = readCommandEnvelope(req);
  if (!env.ok) { sendError(res, "invalid_payload", env.message); return null; }
  const r = await executeTripCommand(sc, {
    commandId: randomUUID(), tripId, actorUserId: userId, expectedTripVersion: env.expectedTripVersion, idempotencyKey: env.idempotencyKey,
    type: moved ? "MOVE_PLAN" : "UPDATE_PLAN", payload: { item_id: item.id, expected_plan_version: item.version, patch: { ...rest, ...(moved ? { starts_at, ends_at } : {}) } },
  });
  if (!r.ok) { sendKernelRejection(res, r, req.log); return null; }
  setTripVersionHeader(res, r.version);
  return r.result;
}

/**
 * After a review whose end the plan item holds itself: the one of an earlier review leaves its notes, and the item gets the
 * day of the hour it shows. The database counts that day in the trip's zone, also for digits that are no moment.
 */
export async function afterReview(req: any, sc: any, tripId: string, userId: string, done: { reservation?: any; planItem?: any; tripVersion?: any }): Promise<void> {
  const item = done.planItem;
  if (!item) return;
  const { notes } = endForPlan(done.reservation ?? {}, item.notes ?? null);
  const { day } = (await withPlanTime<any>(sc, tripId, item)).plan_time;
  const patch = { ...(notes !== (item.notes ?? null) && { notes }), ...(day && item.day_date && day !== String(item.day_date).slice(0, 10) && { day_date: day }) };
  if (Object.keys(patch).length === 0) return;
  const r = await executeTripCommand(sc, { commandId: randomUUID(), tripId, actorUserId: userId, expectedTripVersion: null, idempotencyKey: randomUUID(), type: "UPDATE_PLAN", payload: { item_id: item.id, patch } });
  if (r.ok) { Object.assign(item, patch); done.tripVersion = r.version; } else req.log.error({ reservationId: done.reservation?.id, reason: r.reason }, "reservation confirmed, but its plan item still has an earlier arrival in its notes, or the day of another zone");
}
