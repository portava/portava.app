/**
 * A layover inside a shared trip plan (census-trips TR425, "Layover nested in journey").
 *
 * A layover reaches the plan as ONE row: source_type 'layover_session', source_id the session, creator_id the traveller
 * (routes/airport.ts mirrorSessionToTrip). It is unlike every other plan in two ways, and every reader has to agree on
 * both:
 *
 *   IT IS ONE PERSON'S. Two travellers on the same connection have a layover each. Somebody else's is not what this
 *   person is doing now, and it does not stand in the way of this person's plans.
 *
 *   IT HOLDS OTHER PLANS. A lunch in the city during a layover is part of the layover, not a conflict with it. A plan that
 *   begins during the layover and runs past its end is one: the flight leaves first.
 *
 * ASK THIS OF THE ROW AS STORED. A row withheld from a viewer (privateAnchorAccess.ts) no longer says that it is a
 * layover, on purpose. So a reader that needs this rule applies it before it withholds, and never tells the viewer why.
 *
 * PURE. No client, no flag, no I/O.
 */
import { detectPlanOverlaps, type PlanForOverlap, type TemporalConflict } from "../invariants/TripFreedomEngine.js";

export const LAYOVER_PLAN_SOURCE = "layover_session";

/** The columns the rule reads. A row that lacks one is judged as if it were empty. */
export interface PlanRowForLayover {
  source_type?: unknown;
  source_id?: unknown;
  creator_id?: unknown;
  status?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
}

export interface Span { startMs: number; endMs: number }

/** Statuses in which a plan is over. Nothing in them is under way. */
const OVER: ReadonlySet<string> = new Set(["done", "cancelled", "skipped"]);

export function isLayoverRow(row: PlanRowForLayover): boolean {
  return row.source_type === LAYOVER_PLAN_SOURCE;
}

export function isOwnLayover(row: PlanRowForLayover, personId: string): boolean {
  return isLayoverRow(row) && typeof row.creator_id === "string" && row.creator_id === personId;
}

/** A layover whose owner is not known is nobody's, so for whoever asks it is somebody else's. */
export function isSomebodyElsesLayover(row: PlanRowForLayover, personId: string): boolean {
  return isLayoverRow(row) && !isOwnLayover(row, personId);
}

/** The stored start and end. Null when either is missing or cannot be read, or when it ends before it starts. */
export function storedSpan(row: Pick<PlanRowForLayover, "starts_at" | "ends_at">): Span | null {
  const startMs = typeof row.starts_at === "string" ? Date.parse(row.starts_at) : Number.NaN;
  const endMs = typeof row.ends_at === "string" ? Date.parse(row.ends_at) : Number.NaN;
  return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs ? { startMs, endMs } : null;
}

/** Inside from the first minute to the last. Touching an edge is inside. */
export function liesInside(plan: Span, layover: Span): boolean {
  return plan.startMs >= layover.startMs && plan.endMs <= layover.endMs;
}

/** Two spans that share more than an edge. A plan without a length counts at its start. */
export function overlaps(a: Span, b: Span): boolean {
  if (a.startMs === a.endMs) return a.startMs >= b.startMs && a.startMs < b.endMs;
  if (b.startMs === b.endMs) return b.startMs >= a.startMs && b.startMs < a.endMs;
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

/**
 * Does this layover stand in the way of a plan that `personId` makes? Somebody else's never does. One's own does not when
 * it holds the whole plan. One's own whose times cannot be read does: that a plan fits inside it is then not known.
 */
export function layoverStandsInTheWay(row: PlanRowForLayover, personId: string, plan: Span): boolean {
  if (!isOwnLayover(row, personId)) return false;
  const span = storedSpan(row);
  if (span === null) return true;
  return overlaps(plan, span) && !liesInside(plan, span);
}

/** The layover this person is in right now. Its times are true instants, so they compare with the clock directly. */
export function isOwnLayoverUnderWay(row: PlanRowForLayover, personId: string, nowMs: number): boolean {
  if (!isOwnLayover(row, personId) || OVER.has(String(row.status ?? ""))) return false;
  const span = storedSpan(row);
  return span !== null && span.startMs <= nowMs && nowMs < span.endMs;
}

// ── The overlaps of a plan, as one person is to be told them ─────────────────

/**
 * The layovers among these rows, by id. True for one that can be in the way of this person's plans; false for one that
 * never is, because it is somebody else's, or over. Give it the rows as stored: after withholding they cannot be told.
 */
export function layoversAmong(rows: ReadonlyArray<PlanRowForLayover & { id?: unknown }>, personId: string): Map<string, boolean> {
  return new Map(rows.filter(isLayoverRow).map((row) => [String(row.id), isOwnLayover(row, personId) && !OVER.has(String(row.status ?? ""))]));
}

/** An item of a plan, on the scale on which it is compared. Without an end it counts at its start. */
export interface ItemOnScale { id: string; start: number; end: number | null }

/**
 * Is an overlap of these two to be told to the person whose `layovers` these are (layoversAmong)? Not one with a layover
 * that is never in their way, and not one of a layover of theirs with what lies inside it.
 */
export function overlapCounts(layovers: ReadonlyMap<string, boolean>, a: ItemOnScale, b: ItemOnScale): boolean {
  const span = ({ start, end }: ItemOnScale): Span => ({ startMs: start, endMs: end ?? start });
  const leavesRoom = (layover: ItemOnScale, plan: ItemOnScale): boolean =>
    layovers.has(layover.id) && (!layovers.get(layover.id) || !overlaps(span(plan), span(layover)) || liesInside(span(plan), span(layover)));
  return !leavesRoom(a, b) && !leavesRoom(b, a);
}

/**
 * The overlaps to tell this person of, in plans that are all on one scale.
 *
 * The search compares neighbours, so a layover between two other plans hides one overlap and makes up another. So the
 * other plans are judged without any, and then each layover of theirs is judged against every plan, on whatever day the
 * plan stands: a layover can last past midnight.
 */
export function overlapsToTell(plans: readonly PlanForOverlap[], layovers: ReadonlyMap<string, boolean>): TemporalConflict[] {
  const others = plans.filter(({ id }) => !layovers.has(id));
  // A plan that runs into other days stands among `plans` once for each. It meets a layover once.
  const seen = new Set<string>(), once = plans.filter(({ id }) => !seen.has(id) && seen.add(id));
  const own = once.filter(({ id }) => layovers.get(id) === true);
  const onScale = ({ id, startsAt, endsAt }: PlanForOverlap): ItemOnScale | null => {
    const span = storedSpan({ starts_at: startsAt, ends_at: endsAt });
    return span && { id, start: span.startMs, end: span.endMs };
  };
  const collide = (a: ItemOnScale | null, b: ItemOnScale | null): boolean => a !== null && b !== null && overlapCounts(layovers, a, b);
  const pairs = own.flatMap((layover, i) => [...once.filter(({ id }) => !layovers.has(id)), ...own.slice(i + 1)]
    .filter((plan) => collide(onScale(layover), onScale(plan)))
    .map((plan) => [{ ...layover, dayDate: plan.dayDate }, plan]));
  return [...detectPlanOverlaps(others), ...pairs.flatMap((pair) => detectPlanOverlaps(pair))];
}
