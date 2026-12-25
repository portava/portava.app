/**
 * Trips spec §11.3 "Replan today" and §12.1 simulatePlan / replanDay, PURE
 * (census-trips TR196, TR209, TR211).
 *
 *   Replan today   Creates a candidate diff; important shared mutations become proposals.
 *   simulatePlan   the schedule a proposal implies, judged, without writing
 *   replanDay      a candidate diff for one day under stated constraints
 *
 * A replan is a DIFF, never a write: a list of candidate operations over the
 * day's plans — keep, move, cancel, add — each with the reason it is
 * proposed, the impact preview (§9.4 / §15.3) it carries, and whether it is
 * a shared mutation that §9.3 says must become a proposal rather than an
 * edit. The caller (server/trips/readRoutes/tripProjections.ts, Compass) shows the diff or
 * turns the shared entries into CREATE_PROPOSAL commands; nothing here
 * mutates.
 *
 * What drives the diff:
 *   * a plan a live signal invalidated (the pulse's plan_invalidated) → cancel,
 *     with the best executable opportunity in the same window as an add
 *   * a plan in a temporal conflict → move to the nearest free slot that
 *     clears it, else cancel
 *   * a plan a risk trigger names downstream of a tight arrival → move later
 *     by the arrival's magnitude
 *   * everything else → keep
 */
import { previewImpact, type ImpactState, type ImpactPreview, type StatePlan } from "./TripImpactPreview.js";
import type { TemporalConflict, FreedomWindow } from "../invariants/TripFreedomEngine.js";
import { openMinutesAfterArrival, type ExecutableTripExperience } from "./TripExperienceCompiler.js";
import type { PulseInterpretation } from "./TripSignals.js";
import type { RiskTrigger } from "./TripRiskTriggers.js";

import { dayBound } from "../invariants/TripRecurrence.js";
import { localDayString } from "../../../services/airport/AirportTime.js";

export const REPLAN_OPS = ["keep", "move", "cancel", "add"] as const;
export type ReplanOp = (typeof REPLAN_OPS)[number];

export const REPLAN_REASONS = [
  "PLAN_INVALIDATED_BY_SIGNAL", "PLAN_IN_CONFLICT", "PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL", "FALLBACK_OPPORTUNITY", "NO_CHANGE_NEEDED", "CONSTRAINT_DROP", "ALTERNATE_DATE",
] as const;
export type ReplanReason = (typeof REPLAN_REASONS)[number];

export interface ReplanEntry {
  op: ReplanOp;
  planId: string | null;
  title: string | null;
  from: { startsAt: string | null; endsAt: string | null } | null;
  to: { startsAt: string | null; endsAt: string | null } | null;
  reason: ReplanReason;
  detail: string;
  /** §9.3: a change to a plan others attend is proposed, not edited. */
  sharedMutation: boolean;
  /** §9.4 / §15.3 for the entries that change something. */
  impact: ImpactPreview | null;
  /** The opportunity an `add` came from. */
  experienceId: string | null;
  replacementFor?: string;
  travelers?: string[];
}

/**
 * Why an entry was proposed, for the crew that votes on it. `detail` says it for whoever debugs the engine: it holds plan
 * ids, conflict codes and scores, and a proposal keeps its rationale for good.
 */
export function replanRationale(e: Pick<ReplanEntry, "op" | "reason" | "detail">): string {
  switch (e.reason) {
    case "CONSTRAINT_DROP": return "Somebody on the trip asked to leave it out.";
    case "PLAN_INVALIDATED_BY_SIGNAL": return "Something changed that day, for example the weather or the opening hours.";
    case "FALLBACK_OPPORTUNITY": return "It fits into the time of the plan it replaces.";
    case "ALTERNATE_DATE": return "There is free time for it on the other day.";
    case "PLAN_IN_CONFLICT": return e.op === "cancel"
      ? "It clashes with something else on the plan, and no other time that day fits."
      : "It clashes with something else on the plan. This is the first time that fits.";
    case "PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL": {
      const late = /arrival runs (\d+) min late/.exec(e.detail)?.[1];
      return late ? `You may arrive ${late} minutes late, so it moves back.` : "You may arrive late, so it moves back.";
    }
    default: return "Nothing has to change.";
  }
}

export interface ReplanConstraints {
  alternate?:{planId:string;day:string};
  /** Do not touch these plans. */
  lockedPlanIds?: string[];
  /** Drop plans of these categories / titles (a "skip the museum" ask). */
  dropPlanIds?: string[];
  /** Keep the day within this budget of moves. */
  maxMoves?: number;
  /** Prefer indoor fallbacks (rain). */
  preferIndoor?: boolean;
}

export interface ReplanInputs {
  now: number;
  day: string;
  timezone?: string;
  /** The day's plans, in the impact state's shape (participants, scope, confirmed). */
  plans: StatePlan[];
  state: ImpactState;
  conflicts: TemporalConflict[];
  signals: PulseInterpretation[];
  triggers: RiskTrigger[];
  windows: FreedomWindow[];
  /** Executable experiences for the day's windows (the opportunity projection's). */
  opportunities: ExecutableTripExperience[];
  actorUserId: string | null;
  constraints?: ReplanConstraints;
}

export interface ReplanDiff {
  day: string;
  entries: ReplanEntry[];
  counts: Record<ReplanOp, number>;
  /** Entries that must become proposals (§9.3) — the caller creates them. */
  proposals: ReplanEntry[];
  /** §15.3: true when any entry puts a booking at risk. */
  requiresUserConfirmation: boolean;
  summary: string;
}

const ms = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

type OccupiedInterval = { planId:string; travelers:string[]; start:number; end:number };

function freeSlot(windows: FreedomWindow[], plan: StatePlan, occupied: OccupiedInterval[], day: string, timezone: string, duration: number, earliest: number) {
  const begin = dayBound(day, "start", timezone);
  const limit = dayBound(day, "end", timezone);
  if (!begin || !limit || !plan.participantIds.length || duration <= 0) return null;
  const busy = occupied.filter(b => b.planId !== plan.id && plan.participantIds.some(id => b.travelers.includes(id)))
    .sort((a,b) => a.start-b.start);
  for (const w of [...windows].sort((a, b) => Date.parse(a.beginsAt) - Date.parse(b.beginsAt))) {
    if (!w.certified || w.reservedMinutes === null || !plan.participantIds.every(id => w.participants.includes(id))) continue;
    let start = Math.max(Date.parse(w.beginsAt), earliest, begin.getTime());
    const end = Math.min(Date.parse(w.endsAt) - w.reservedMinutes * 60_000, limit.getTime());
    for (const interval of busy) {
      if (start + duration <= interval.start) break;
      start = Math.max(start, interval.end);
    }
    if (start + duration <= end) return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + duration).toISOString() };
  }
  return null;
}

function replacementInterval(e: ExecutableTripExperience, p: StatePlan, windows: FreedomWindow[], now: number, occupied: OccupiedInterval[]) {
  const window = windows.find(w => w.id === e.windowId && w.certified);
  if (!window || !p.startsAt || !p.endsAt || !e.arriveAt || !e.leaveBy || !p.participantIds.length) return null;
  // The compiler places an option at the start of its window; a replacement
  // belongs in the slot the cancelled plan frees, so anchor it there and keep
  // its own length and travel.
  const length = Date.parse(e.leaveBy) - Date.parse(e.arriveAt);
  const start = Math.max(Date.parse(p.startsAt), Date.parse(e.arriveAt)), end = start + length;
  const {toMinutes,backMinutes} = e.travel;
  if (toMinutes === null || backMinutes === null || !Number.isFinite(toMinutes) || !Number.isFinite(backMinutes) ||
      toMinutes < 0 || backMinutes < 0) return null;
  const depart = start - toMinutes * 60_000, returned = end + backMinutes * 60_000;
  // Re-timed, so recheck the hours the compiler checked at its own time.
  const openAtNewTime = !e.openingWindows || start === Date.parse(e.arriveAt) || openMinutesAfterArrival(e.openingWindows, start) * 60_000 >= length;
  const fits = openAtNewTime && e.participants.length === p.participantIds.length
    && p.participantIds.every(person => e.participants.includes(person) && window.participants.includes(person))
    && !occupied.some(b => b.planId !== p.id && depart < b.end && b.start < returned && p.participantIds.some(id=>b.travelers.includes(id)))
    && depart >= Math.max(now, Date.parse(window.beginsAt)) && returned <= Date.parse(window.endsAt)
    && start >= Date.parse(p.startsAt) && end > start && end <= Date.parse(p.endsAt);
  return fits && length > 0 ? {planId:p.id,travelers:p.participantIds,start:depart,end:returned,
    startsAt:new Date(start).toISOString(),endsAt:new Date(end).toISOString()} : null;
}

export function replanDay(inputs: ReplanInputs): ReplanDiff {
  const locked = new Set(inputs.constraints?.lockedPlanIds ?? []);
  const drop = new Set(inputs.constraints?.dropPlanIds ?? []);
  const maxMoves = inputs.constraints?.maxMoves ?? Infinity;
  const invalidated = new Set(inputs.signals.flatMap((s) => s.effects.filter((e) => e.kind === "plan_invalidated").flatMap((e) => e.subjectIds)));
  const conflicted = new Map<string, TemporalConflict>();
  for (const c of inputs.conflicts) for (const id of c.planIds) if (!conflicted.has(id)) conflicted.set(id, c);
  const tight = inputs.triggers.find((t) => t.kind === "tight_arrival" && t.fired) ?? null;
  const downstream = new Set(tight?.affectedIds ?? []);
  const entries: ReplanEntry[] = [];
  let moves = 0;
  const usedExperiences = new Set<string>();
  const timezone = inputs.timezone ?? "UTC";
  // Current plans remain in force until approved. Also reserve slots already
  // proposed in this diff so a later entry cannot double-book the same person.
  const occupied: OccupiedInterval[] = [];
  for (const plan of inputs.plans) {
    const start=ms(plan.startsAt), end=ms(plan.endsAt);
    if (start !== null && end !== null && end > start && !["cancelled","skipped","done"].includes(plan.status ?? "")) {
      occupied.push({planId:plan.id,travelers:plan.takesTimeOf ?? plan.participantIds,start,end});
    }
  }
  // A late arrival propagates: every plan downstream of it shifts by the same
  // delay, which keeps their order and so cannot double-book them against each
  // other. The shifted time still has to sit inside a certified window that
  // covers the plan's travelers and its return reserve, and clear every plan of
  // theirs that is NOT moving with the delay.
  function propagatedSlot(plan:StatePlan, delayMs:number) {
    const start=ms(plan.startsAt), end=ms(plan.endsAt);
    if (start === null || end === null || end <= start || !plan.participantIds.length) return null;
    const from=start+delayMs, to=end+delayMs;
    const begin=dayBound(inputs.day, "start", timezone), limit=dayBound(inputs.day, "end", timezone);
    if (!begin || !limit || from < Math.max(inputs.now, begin.getTime()) || to > limit.getTime()) return null;
    const inWindow=inputs.windows.some(w => w.certified && w.reservedMinutes !== null &&
      plan.participantIds.every(id => w.participants.includes(id)) &&
      from >= Date.parse(w.beginsAt) && to <= Date.parse(w.endsAt) - w.reservedMinutes * 60_000);
    const clash=occupied.some(b => b.planId !== plan.id && !downstream.has(b.planId) && from < b.end && b.start < to &&
      plan.participantIds.some(id => b.travelers.includes(id)));
    if (!inWindow || clash) return null;
    occupied.push({planId:plan.id,travelers:plan.participantIds,start:from,end:to});
    return { startsAt: new Date(from).toISOString(), endsAt: new Date(to).toISOString() };
  }
  function moveSlot(plan:StatePlan, day:string, duration:number, earliest:number) {
    const slot=freeSlot(inputs.windows,plan,occupied,day,timezone,duration,earliest);
    if (slot) occupied.push({planId:plan.id,travelers:plan.participantIds,start:Date.parse(slot.startsAt),end:Date.parse(slot.endsAt)});
    return slot;
  }
  const dayPlans = inputs.plans.filter((p) => (p.startsAt && ms(p.startsAt) !== null ? localDayString(timezone, new Date(p.startsAt)) : p.dayDate) === inputs.day).sort((a, b) => (a.startsAt ?? "").localeCompare(b.startsAt ?? ""));

  for (const p of dayPlans) {
    const from = { startsAt: p.startsAt, endsAt: p.endsAt };
    const startMs = ms(p.startsAt), endMs = ms(p.endsAt);
    const duration = startMs !== null && endMs !== null ? endMs - startMs : 0;
    if (locked.has(p.id) || p.layover === true || p.status === "done" || p.status === "cancelled" || p.status === "skipped") { // the reader's own layover: its times are the flights' (TR425)
      entries.push({ op: "keep", planId: p.id, title: p.title, from, to: from, reason: "NO_CHANGE_NEEDED", detail: locked.has(p.id) ? "locked by the caller" : p.layover === true ? "it follows the flights" : `status ${p.status}`, sharedMutation: false, impact: null, experienceId: null });
      continue;
    }
    if(inputs.constraints?.alternate) {
      const alternate=inputs.constraints.alternate;
      const slot=moves < maxMoves && p.id===alternate.planId ? moveSlot(p,alternate.day,duration,inputs.now):null;
      if(slot && Date.parse(slot.startsAt)!==startMs) {
        moves++;
        const impact=previewImpact({kind:'move_plan',targetId:p.id,...slot,proposedBy:inputs.actorUserId},inputs.state,inputs.now);
        entries.push({op:'move',planId:p.id,title:p.title,from,to:slot,reason:'ALTERNATE_DATE',
          detail:'Available time on '+alternate.day,sharedMutation:true,impact,experienceId:null});
      } else {
        entries.push({op:'keep',planId:p.id,title:p.title,from,to:from,reason:'NO_CHANGE_NEEDED',
          detail:p.id===alternate.planId?'No alternative slot was found on '+alternate.day:'Keep the existing time',
          sharedMutation:false,impact:null,experienceId:null});
      }
      continue;
    }
    if (drop.has(p.id)) {
      const impact = previewImpact({ kind: "cancel_plan", targetId: p.id, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
      entries.push({ op: "cancel", planId: p.id, title: p.title, from, to: null, reason: "CONSTRAINT_DROP", detail: "dropped at the caller's ask", sharedMutation: impact.governance.sharedMutation, impact, experienceId: null });
      continue;
    }
    if (invalidated.has(p.id)) {
      const impact = previewImpact({ kind: "cancel_plan", targetId: p.id, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
      entries.push({ op: "cancel", planId: p.id, title: p.title, from, to: null, reason: "PLAN_INVALIDATED_BY_SIGNAL", detail: "a live signal invalidated it (§16.1)", sharedMutation: impact.governance.sharedMutation, impact, experienceId: null });
      const options = inputs.opportunities.filter(e => e.verdict === "EXECUTABLE" && !usedExperiences.has(e.id) &&
        (!inputs.constraints?.preferIndoor || !["WALK","PHOTO","EXPLORE"].includes(e.primitive))).sort((a,b)=>b.score-a.score);
      let fallback: ExecutableTripExperience | undefined;
      let placed: { startsAt: string; endsAt: string } | undefined;
      for (const option of options) {
        const interval = replacementInterval(option,p,inputs.windows,inputs.now,occupied);
        if (!interval) continue;
        occupied.push({planId:interval.planId,travelers:interval.travelers,start:interval.start,end:interval.end});
        fallback = option;
        placed = { startsAt: interval.startsAt, endsAt: interval.endsAt };
        break;
      }
      if (fallback && placed) {
        usedExperiences.add(fallback.id);
        const addImpact = previewImpact({ kind: "add_plan", targetId: null, startsAt: placed.startsAt, endsAt: placed.endsAt, title: fallback.name, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
        entries.push({ op: "add", planId: null, title: fallback.name, from: null, to: placed, reason: "FALLBACK_OPPORTUNITY", detail: `${fallback.primitive.toLowerCase()} that fits the same window (score ${fallback.score})`, sharedMutation: p.planScope?.toUpperCase() !== "SOLO" && p.participantIds.some((id) => id !== inputs.actorUserId), impact: { ...addImpact, affectedParticipants: [...p.participantIds] }, experienceId: fallback.id, replacementFor: p.id, travelers: [...p.participantIds].sort() });
      }
      continue;
    }
    if (conflicted.has(p.id) && moves < maxMoves) {
      const c = conflicted.get(p.id)!;
      const notBefore = c.kind === "PLAN_OVERLAP" ? (ms(p.endsAt) ?? inputs.now) : inputs.now;
      const slot = moveSlot(p, inputs.day, duration, Math.max(inputs.now, notBefore));
      if (slot) {
        moves++;
        const impact = previewImpact({ kind: "move_plan", targetId: p.id, startsAt: slot.startsAt, endsAt: slot.endsAt, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
        entries.push({ op: "move", planId: p.id, title: p.title, from, to: slot, reason: "PLAN_IN_CONFLICT", detail: `${c.kind}: ${c.detail}; moved to the first free slot that clears it`, sharedMutation: impact.governance.sharedMutation, impact, experienceId: null });
      } else {
        const impact = previewImpact({ kind: "cancel_plan", targetId: p.id, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
        entries.push({ op: "cancel", planId: p.id, title: p.title, from, to: null, reason: "PLAN_IN_CONFLICT", detail: `${c.kind}: ${c.detail}; no certified slot on the day covers the travelers and return reserve`, sharedMutation: impact.governance.sharedMutation, impact, experienceId: null });
      }
      continue;
    }
    if (downstream.has(p.id) && tight && tight.magnitude !== null && moves < maxMoves) {
      const earliest = startMs === null ? null : Math.max(inputs.now, startMs + tight.magnitude * 60_000);
      const to = earliest === null ? null : propagatedSlot(p, tight.magnitude * 60_000) ?? moveSlot(p, inputs.day, duration, earliest);
      if (to) {
        moves++;
        const impact = previewImpact({ kind: "move_plan", targetId: p.id, startsAt: to.startsAt, endsAt: to.endsAt, proposedBy: inputs.actorUserId }, inputs.state, inputs.now);
        entries.push({ op: "move", planId: p.id, title: p.title, from, to, reason: "PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL", detail: `arrival runs ${tight.magnitude} min late; moved with the delay, or to the first certified slot after it`, sharedMutation: impact.governance.sharedMutation, impact, experienceId: null });
      } else {
        entries.push({ op: "keep", planId: p.id, title: p.title, from, to: from, reason: "PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL", detail: "No certified slot covers the travelers and return reserve after the delay.", sharedMutation: false, impact: null, experienceId: null });
      }
      continue;
    }
    entries.push({ op: "keep", planId: p.id, title: p.title, from, to: from, reason: "NO_CHANGE_NEEDED", detail: "nothing invalidates, conflicts with or delays it", sharedMutation: false, impact: null, experienceId: null });
  }

  const counts: Record<ReplanOp, number> = { keep: 0, move: 0, cancel: 0, add: 0 };
  for (const e of entries) counts[e.op] += 1;
  // The proposal ballot is trip-wide. Private plans are visible only in the
  // authorized traveler's preview, including when their replacement is shared.
  const restrictedPlans = new Set(dayPlans.filter(p => p.crewVisible === false).map(p => p.id));
  const proposals = entries.filter(e => e.op !== "keep" && e.sharedMutation && !restrictedPlans.has(e.planId ?? e.replacementFor ?? ""));
  const requiresUserConfirmation = entries.some((e) => e.impact?.bookingSideEffects.requiresUserConfirmation);
  const summary = `${inputs.day}: ${counts.keep} kept, ${counts.move} moved, ${counts.cancel} cancelled, ${counts.add} added; ${proposals.length} shared mutation(s) become proposals${requiresUserConfirmation ? "; a booking is at risk — confirmation required" : ""}`;
  return { day: inputs.day, entries, counts, proposals, requiresUserConfirmation, summary };
}

// ── simulatePlan ─────────────────────────────────────────────────────────────

export interface SimulationVerdict {
  change: ReplanEntry["op"] | "move_commitment";
  /** §7: the schedule the proposal implies. */
  feasibility: "FEASIBLE" | "INFEASIBLE" | "UNKNOWN";
  /** Appendix B: TRIP_TEMPORAL_INFEASIBLE when a conflict refuses the change, TRIP_TEMPORAL_UNKNOWN when it could not be judged, null when feasible. */
  reasonCode: "TRIP_TEMPORAL_INFEASIBLE" | "TRIP_TEMPORAL_UNKNOWN" | null;
  conflicts: TemporalConflict[];
  impact: ImpactPreview;
  /** What the freedom window would become, if a window bounds the change. */
  windowAfter: { id: string; durationMinutesBefore: number; durationMinutesAfter: number } | null;
  explanation: string[];
}

/** §12.1 simulatePlan(tripId, proposal): judge one change without writing it. */
export function simulateChange(change: Parameters<typeof previewImpact>[0], state: ImpactState, windows: FreedomWindow[], now: number): SimulationVerdict {
  const impact = previewImpact(change, state, now);
  const conflicts = impact.commitmentConflicts;
  const feasibility: SimulationVerdict["feasibility"] = conflicts.length > 0 ? "INFEASIBLE" : (change.kind === "move_plan" || change.kind === "add_plan") && !change.startsAt ? "UNKNOWN" : "FEASIBLE";
  let windowAfter: SimulationVerdict["windowAfter"] = null;
  if ((change.kind === "move_plan" || change.kind === "add_plan") && change.startsAt) {
    const s = ms(change.startsAt)!; const e = ms(change.endsAt) ?? s + 3_600_000;
    const w = windows.find((x) => ms(x.beginsAt)! <= s && e <= ms(x.endsAt)!) ?? null;
    if (w) windowAfter = { id: w.id, durationMinutesBefore: w.durationMinutes, durationMinutesAfter: Math.max(0, w.durationMinutes - Math.round((e - s) / 60_000)) };
  }
  const explanation = [
    impact.summary,
    feasibility === "INFEASIBLE" ? `${conflicts.length} conflict(s): ${conflicts.map((c) => c.detail).join("; ")}` : feasibility === "UNKNOWN" ? "no slot was given, so feasibility cannot be judged" : "no conflict with the day's plans or the commitments' approach windows",
    windowAfter ? `window ${windowAfter.id} would keep ${windowAfter.durationMinutesAfter} of ${windowAfter.durationMinutesBefore} minutes` : "the change sits in no free window",
    ...impact.bookingSideEffects.explanation,
  ];
  return { change: change.kind === "move_commitment" ? "move_commitment" : change.kind === "cancel_plan" || change.kind === "remove_plan" ? "cancel" : change.kind === "add_plan" ? "add" : "move", feasibility, reasonCode: feasibility === "INFEASIBLE" ? "TRIP_TEMPORAL_INFEASIBLE" : feasibility === "UNKNOWN" ? "TRIP_TEMPORAL_UNKNOWN" : null, conflicts, impact, windowAfter, explanation };
}
