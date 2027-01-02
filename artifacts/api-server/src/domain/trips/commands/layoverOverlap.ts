/**
 * A plan that only a layover keeps out of the trip (census-trips TR425, "Layover nested in journey").
 *
 * trip_kernel_execute refuses a new or moved plan that overlaps ANY confirmed or running plan of the trip, unless the
 * command carries override_conflicts (TRIP_TEMPORAL_CONFLICT; 2779, 2795). A layover is such a plan: one person's row in
 * the plan of everybody. So it kept everybody else's plans out of its hours, and the traveller's own stops out of the
 * layover that holds them, and the app has no way to send the override. policies/layoverInPlan.ts says when a layover
 * stands in somebody's way. Once the database has refused, this file asks it of every plan that is in the way, and sends
 * the command again with the override only when none of them is.
 *
 * WHAT IS IN THE WAY is found exactly as the database finds it. The refusal names only the first plan and an override
 * silences all of them, so every one is read. One that somebody has kept to themselves is passed over (toldOf). For a changed plan the same override would silence a commitment too, so the
 * commitments are compared as well, by the database's own rule.
 *
 * WHEN THE TRIP CHANGES IN BETWEEN. The version of the trip is read before the plans and sent as the expected one. A plan
 * that somebody adds after that makes the database refuse, nothing is written, and everything is looked at once more. A
 * caller that named a version keeps it, and is told that the trip has moved on.
 *
 * WHAT CANNOT BE READ CHANGES NOTHING. A read that fails, a list that was cut, a trip that does not stop changing: the
 * refusal is given back as the database gave it. An hour that nobody can place is another matter: see momentsOf.
 */
import { logger } from "../../../lib/logger.js";
import { readTripVersion } from "../contracts/TripProjectionEnvelope.js";
import { isLayoverRow, isOwnLayover, layoverStandsInTheWay, type PlanRowForLayover, type Span } from "../policies/layoverInPlan.js";
import { exactly, storedMs, type PlanTimeRow } from "../services/PlanItemTime.js";
import { intervalToMinutes } from "../services/TripRoutineContext.js";

const log = logger.child({ mod: "layoverOverlap" });

/** The commands whose hours trip_kernel_execute compares with the other plans of the trip. */
const COMPARED: ReadonlySet<string> = new Set(["ADD_PLAN", "UPDATE_PLAN", "MOVE_PLAN"]);
/** People change a trip all the time, mostly somewhere else in it. When it has moved on this often, the refusal stands. */
const LOOKS = 3;
/** PostgREST answers at most this many rows without saying that it cut the list. */
const PAGE = 1000;

/** The command as trip_kernel_execute takes it (§4.1). */
interface Envelope {
  trip_id: string; actor_user_id: string | null; actor_role: string; expected_trip_version: number | null; idempotency_key?: string; type: string; payload: Record<string, any>;
}
/** What supabase-js answers to a call. */
interface Answer { data: any; error: any }

/**
 * The answer to a command, once its refusal has been looked into. `send` sends a command as this one was sent.
 *
 * The same idempotency key goes with it. A refused command leaves no receipt, so the key is still free, and the receipt
 * of the second one answers every retry of the first: the database looks for it before it compares anything.
 */
export async function resolveLayoverOverlap<C extends Envelope>(sc: any, command: C, answer: Answer, send: (command: C) => PromiseLike<Answer>): Promise<Answer> {
  const { type, payload, actor_role: role, actor_user_id: person, expected_trip_version: expected } = command;
  if (!COMPARED.has(type) || role !== "user" || !person || payload?.override_conflicts) return answer;
  if (answer.data?.reason !== "TRIP_TEMPORAL_CONFLICT") return withoutOverrideNote(answer);
  for (let look = 0; look < LOOKS; look++) {
    const version = await clearAt(sc, command, person);
    if (version === null && !(await acceptedMeanwhile(sc, command))) return answer;
    let again: Answer;
    try {
      again = await send(version === null ? command : { ...command, expected_trip_version: version, payload: { ...payload, override_conflicts: true } });
    } catch (error) {
      return { data: null, error }; // nobody knows whether it was written, so the refusal would be untrue
    }
    if (again.data?.reason !== "TRIP_VERSION_CONFLICT" || expected !== null) return withoutOverrideNote(again);
  }
  return answer;
}

/**
 * The database notes on the result which plan was overridden. Here nobody asked for that and nothing was in the way, and
 * the note would name the plan of somebody whose layover it is. The event and the receipt keep it, so a retry is answered
 * with it again.
 */
function withoutOverrideNote(answer: Answer): Answer {
  const { temporal_conflict: note, ...result } = answer.data?.result ?? {};
  return note === undefined ? answer : { ...answer, data: { ...answer.data, result } };
}

/**
 * The same request can be under way twice, and the first one accepted after this one was refused. Then its plan is in the
 * way, and it is the plan that was asked for: the command as it came is answered from the receipt. Of what cannot be read
 * nothing is claimed.
 */
async function acceptedMeanwhile(sc: any, command: Envelope): Promise<boolean> {
  try {
    const { data, error } = await sc.from("trip_command_receipts").select("command_type").eq("trip_id", command.trip_id).eq("idempotency_key", command.idempotency_key).maybeSingle();
    return !error && data?.command_type === command.type;
  } catch {
    return false;
  }
}

/** The version of the trip at which nothing stands in this person's way. Null: something does, or that is not known. */
async function clearAt(sc: any, command: Envelope, person: string): Promise<number | null> {
  try {
    const version = command.expected_trip_version ?? (await readTripVersion(sc, command.trip_id)); // before the plans
    return version !== null && (await nothingInTheWay(sc, command, person)) ? version : null;
  } catch (err) {
    log.warn({ err, tripId: command.trip_id, type: command.type }, "what is in the way of a plan could not be read — the refusal stands");
    return null;
  }
}

/** Is every plan that is in the way for the database a layover that is not in the way of this person? */
async function nothingInTheWay(sc: any, { trip_id: tripId, type, payload }: Envelope, person: string): Promise<boolean> {
  const plan = type === "ADD_PLAN" ? newPlan(payload) : await changedPlan(sc, tripId, payload);
  const [startMs, endMs] = [storedMs(plan?.starts_at), storedMs(plan?.ends_at)];
  if (!plan || startMs === null || endMs === null || endMs <= startMs) return false; // without a length it overlaps no plan: something else refused it
  const all = await plansInTheWay(sc, tripId, plan), rows = await toldOf(sc, tripId, person, all);
  if (all.length === 0 || !rows.every(isLayoverRow)) return false;
  if (type !== "ADD_PLAN" && (await commitmentInTheWay(sc, tripId, { startMs, endMs }))) return false; // for a new plan the database compares none
  if (!rows.some((row) => isOwnLayover(row, person))) return true;
  const span = await momentsOf(sc, tripId, plan, { startMs, endMs });
  return span === null || !rows.some((row) => layoverStandsInTheWay(row, person, span));
}

/** The plan as the command would store it, with the database's own defaults. */
function newPlan(p: Record<string, any>): PlanTimeRow {
  return { source_type: p.source_type ?? "manual", source_id: p.source_id ?? null, category: p.category ?? "activity", day_date: p.day_date ?? null, starts_at: p.starts_at ?? null, ends_at: p.ends_at ?? null };
}

/** The same for a change: what the patch names, over what the plan has. Null: the plan is no longer there. */
async function changedPlan(sc: any, tripId: string, payload: Record<string, any>): Promise<PlanTimeRow | null> {
  const { data, error } = await sc.from("trip_plan_items").select("id, source_type, source_id, category, day_date, starts_at, ends_at")
    .eq("id", payload.item_id).eq("trip_id", tripId).is("removed_at", null).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { category = data.category, day_date = data.day_date, starts_at = data.starts_at, ends_at = data.ends_at } = payload.patch ?? {};
  return { ...data, category, day_date, starts_at, ends_at };
}

/**
 * The plans the database finds in the way (2795): of this trip, not removed, confirmed or running, and sharing more than
 * an edge with this one. The database compares the stored values itself, so nothing is rounded. A plan without an end,
 * that ends as it starts or, in an old row, before that, is an empty range there and in nobody's way.
 */
async function plansInTheWay(sc: any, tripId: string, plan: PlanTimeRow): Promise<PlanRowForLayover[]> {
  let query = sc.from("trip_plan_items").select("id, source_type, creator_id, status, starts_at, ends_at, privacy_scope")
    .eq("trip_id", tripId).is("removed_at", null).in("status", ["confirmed", "in_progress"])
    .lt("starts_at", plan.ends_at).gt("ends_at", plan.starts_at);
  if (plan.id) query = query.neq("id", plan.id);
  const { data, error } = await query;
  if (error) throw error;
  return allOf<PlanRowForLayover>(data).filter((row) => row.starts_at !== row.ends_at && storedMs(row.ends_at)! >= storedMs(row.starts_at)!);
}

/**
 * Does the plan run into a commitment, as the database compares them for a changed plan (2779): from the preparation
 * before the required arrival to the latest start that is still accepted, both edges included?
 */
async function commitmentInTheWay(sc: any, tripId: string, plan: Span): Promise<boolean> {
  const { data, error } = await sc.from("trip_commitments").select("id, starts_at, required_arrival_at, prep_duration, lateness_tolerance")
    .eq("trip_id", tripId).not("required_arrival_at", "is", null);
  if (error) throw error;
  return allOf<Record<string, unknown>>(data).some((c) => {
    const arrival = storedMs(c.required_arrival_at);
    const [preparation, tolerance] = [c.prep_duration, c.lateness_tolerance].map((length) => (length == null ? 0 : intervalToMinutes(length)));
    if (arrival === null || preparation === null || tolerance === null) return true; // nobody can say that it is not
    const from = arrival - preparation * 60_000;
    const until = Math.max((storedMs(c.starts_at) ?? arrival) + tolerance * 60_000, from);
    return from <= plan.endMs && plan.startMs <= until;
  });
}

function allOf<T>(data: unknown): T[] {
  if (!Array.isArray(data) || data.length >= PAGE) throw new Error("the list could not be read in full");
  return data as T[];
}

/**
 * When the plan is, beside a layover of the person's own. A layover is kept as true moments, but an hour that somebody
 * typed is kept as its digits (services/PlanItemTime.ts). These say nothing beside a moment: by them the same lunch would
 * be refused or not, depending on how far its city is from Greenwich. So only the moments count.
 *
 * Null: nobody knows when that is, as of a ride, or where the clocks of the trip read the hour differently. The timeline
 * names no overlap then, and the plan is not refused for one.
 */
async function momentsOf(sc: any, tripId: string, plan: PlanTimeRow, stored: Span): Promise<Span | null> {
  const { withPlanTimes } = await import("../../../server/trips/planItemTimes.js"); // only here: it brings a lot along, and everything that writes a trip imports the kernel
  const [{ plan_time: time }] = await withPlanTimes(sc, tripId, [plan]);
  if (time.unread) throw new Error("what the hours of the plan mean could not be read");
  const startMs = exactly(time.start) ?? (time.kind === "moment" ? stored.startMs : null); // a moment is stored as the instant it is
  const endMs = exactly(time.end) ?? (time.endKind === "moment" ? stored.endMs : null);
  return startMs === null || endMs === null ? null : { startMs, endMs };
}

/**
 * Does nothing but layovers that are not in this person's way keep the plan of a booking out of the trip?
 *
 * trip_confirm_reviewed_reservation (4303) sends the command of that plan itself, without an override, and does not say
 * why it refuses. So the route asks here, and then brings the plan in by a command of its own, which is looked into like
 * every other (routes/tripReservations.ts, confirmPastLayovers).
 *
 * `time`: what the hours mean once the booking is as it was reviewed. The command cannot find that out, because until
 * then the booking still has its old ones. What nobody knows the plan is not refused for, as in momentsOf.
 */
export async function onlyLayoversInTheWay(sc: any, tripId: string, person: string, plan: PlanTimeRow, time: import("../services/PlanItemTime.js").ItemTime): Promise<boolean> {
  const [start, end] = [storedMs(plan.starts_at), storedMs(plan.ends_at)];
  if (start === null || end === null || end <= start || time.unread) return false;
  const startMs = exactly(time.start) ?? (time.kind === "moment" ? start : null);
  const endMs = exactly(time.end) ?? (time.endKind === "moment" ? end : null);
  try {
    const rows = await plansInTheWay(sc, tripId, plan);
    return rows.length > 0 && (await toldOf(sc, tripId, person, rows)).every((row) => isLayoverRow(row)
      && (startMs === null || endMs === null || !layoverStandsInTheWay(row, person, { startMs, endMs })));
  } catch (err) {
    log.warn({ err, tripId }, "what keeps the plan of a booking out could not be read — the refusal stands");
    return false;
  }
}

/** The scopes that name who may know of a plan. Every other one is known to the crew, or not understood here. */
const KEPT_TO_SOME: ReadonlySet<unknown> = new Set(["private", "selected_participants"]);

/**
 * Of the plans that the database finds in the way, those that this person may know of. A plan that somebody has kept to
 * themselves does not appear in anybody else's plan, so it cannot be avoided, and the refusal alone would tell when that
 * person is busy. A slot whose place is hidden is seen by the crew and stays in the way. What cannot be read stays too.
 */
async function toldOf(sc: any, tripId: string, person: string, rows: PlanRowForLayover[]): Promise<PlanRowForLayover[]> {
  const kept = (row: Record<string, any>) => typeof row.creator_id === "string" && row.creator_id !== person && KEPT_TO_SOME.has(row.privacy_scope);
  if (!rows.some(kept)) return rows;
  const [{ planItemAccessFor }, { planScopeAdmitsViewer }] = await Promise.all([import("../../../server/trips/privateAnchorShares.js"), import("../policies/privateAnchorAccess.js")]); // only here, as in momentsOf
  const access = await planItemAccessFor(sc, tripId, person);
  return rows.filter((row: Record<string, any>) => !kept(row) || planScopeAdmitsViewer(access, row) || (row.privacy_scope !== "private" && access.selectionUnread !== undefined));
}
