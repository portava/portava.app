/**
 * Trips spec §9.4 impact preview and §15.3 invalidation semantics, PURE
 * (census-trips TR156, TR291–TR295).
 *
 * §9.4: "Before a proposal that changes a confirmed plan is accepted,
 *        compute downstream impact: affected reservations, transport,
 *        participants, commitment conflicts, cancellation costs, and
 *        safety/return implications."
 * §15.3: "When replanning invalidates a booked activity, the planner must
 *        return explicit side effects: booking at risk, cancellation
 *        deadline, potential cost, affected participants, and required user
 *        confirmation. Automatic replanning may not silently cancel purchases."
 *
 * One function, `previewImpact(change, state, now)`, over a typed change
 * (move / cancel / add / remove a plan; move a commitment) and the trip's
 * state. It computes nothing it cannot see: a reservation's cost is
 * whatever the reservation carries, and "unknown" is returned as null with
 * the reason, never as zero.
 */
import type { TemporalConflict } from "../invariants/TripFreedomEngine.js"; import { overlapsToTell } from "../policies/layoverInPlan.js"; import { isValidTimezone, localDayString, localHour } from "../../../services/airport/AirportTime.js";

export const CHANGE_KINDS = ["move_plan", "cancel_plan", "remove_plan", "add_plan", "move_commitment"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface ProposedChange {
  kind: ChangeKind;
  /** The plan or commitment the change is about; null for add_plan. */
  targetId: string | null;
  /** The new slot for move_* and add_plan. */
  startsAt?: string | null;
  endsAt?: string | null;
  title?: string | null;
  proposedBy?: string | null;
}

export interface StatePlan {
  id: string; title: string | null; status: string | null; startsAt: string | null; endsAt: string | null; dayDate: string | null;
  /** 2771 attendance, else the crew. */
  participantIds: string[];
  /** Last day on which this plan can conflict, and whether a move must keep it on its first day only. */
  overlapThrough?: string;
  firstDayOnly?: boolean;
  /** ALL_CREW | OPTIONAL | SUBGROUP | SOLO (2770 plan_scope). */
  planScope: string | null;
  crewVisible?: boolean; /** Of a layover only (policies/layoverInPlan.ts, layoversAmong): true, the reader's own; false, one that is never in the way of the reader's plans. */ layover?: boolean; /** Of a layover only: whose time it takes. participantIds is what the reader is told, and of somebody else's layover that is what they are told of every private plan. Never sent. */ takesTimeOf?: string[];
  /** True when the plan is confirmed (§9.4 "changes a confirmed plan"). */
  confirmed: boolean;
}
export interface StateReservation {
  id: string; title: string | null; type: string | null; status: string | null; startsAt: string | null; endsAt: string | null;
  cancellationDeadlineAt: string | null;
  /** Minor units, when the reservation carries a price; null when it does not. */
  costMinor: number | null; currency: string | null;
  /** The plan it is attached to, when known (title or time overlap otherwise). */
  planId: string | null;
  participantIds: string[];
}
export interface StateTransport {
  id: string; mode: string; state: string; plannedDepartureAt: string | null; plannedArrivalAt: string | null; servesId: string | null; partySize: number | null; costMinor: number | null; currency: string | null;
}
export interface StateCommitment {
  id: string; type: string; startsAt: string | null; requiredArrivalAt: string | null; flexibility: string | null; participantIds: string[];
}
export interface ImpactState {
  plans: StatePlan[];
  reservations: StateReservation[]; reservationsIncomplete?: boolean; // there are bookings that the reader is not shown (across a block, or not yet confirmed), or they could not be read
  transport: StateTransport[];
  commitments: StateCommitment[];
  /** Whose Safe Return is active, as far as the reader may know. */
  safeReturnActiveFor: string[]; safeReturnKnownOnlyTo?: string[]; // of these, the reader's own that is not shared with the crew
  crewIds: string[]; timezone?: string | null; // the trip's zone; without one, nothing is said about the hour of a slot
}

export interface BookingAtRisk {
  reservationId: string;
  title: string | null;
  /** ISO or null. */
  cancellationDeadlineAt: string | null;
  deadlinePassed: boolean | null;
  /** Minor units or null when the reservation carries no price. */
  potentialCostMinor: number | null;
  currency: string | null;
  why: string;
}

type CurrencyCost = { currency: string; minor: string };

export interface BookingSideEffects {
  costsByCurrency: CurrencyCost[];
  bookingsAtRisk: BookingAtRisk[];
  /** The soonest deadline among the bookings at risk. */
  cancellationDeadline: string | null;
  /** Sum of known costs; null when any at-risk booking's cost is unknown. */
  potentialCostMinor: number | null;
  currency: string | null;
  affectedParticipants: string[];
  /** §15.3: a purchase may not be cancelled silently — true whenever a booking is at risk. */
  requiresUserConfirmation: boolean;
  explanation: string[];
}

export interface ImpactPreview {
  change: ProposedChange;
  /** §9.4 "changes a confirmed plan" — the preview is required before acceptance. */
  changesConfirmedPlan: boolean;
  affectedReservations: StateReservation[];
  affectedTransport: StateTransport[];
  affectedParticipants: string[];
  commitmentConflicts: TemporalConflict[];
  cancellationCosts: { costsByCurrency: CurrencyCost[]; knownMinor: number | null; unknownCount: number; currency: string | null };
  safetyImplications: string[];
  /** §15.3, always present; empty when no booking is at risk. */
  bookingSideEffects: BookingSideEffects;
  /** §9.3: shared mutations need governance. */
  governance: { sharedMutation: boolean; affectsOthers: boolean; suggestedDecisionRule: "anyone" | "host" | "majority" | "unanimous" };
  summary: string; crewSummary: string; // summary: for the reader. crewSummary: for what others read; it leaves out a Safe Return only the reader knows of
}

function summarizeCosts(rows: ReadonlyArray<{ costMinor: number | null; currency: string | null }>) {
  const totals = new Map<string, bigint>();
  let unknownCount = 0;
  for (const { costMinor, currency } of rows) {
    if (costMinor === null || !Number.isSafeInteger(costMinor) || !currency || !/^[A-Z]{3}$/.test(currency)) {
      unknownCount++;
      continue;
    }
    totals.set(currency, (totals.get(currency) ?? 0n) + BigInt(costMinor));
  }
  const costsByCurrency = [...totals].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => ({ currency, minor: minor.toString() }));
  const amount = costsByCurrency.length === 0 ? 0 : Number(costsByCurrency[0]!.minor);
  return { costsByCurrency, unknownCount, currency: costsByCurrency.length === 1 ? costsByCurrency[0]!.currency : null,
    knownMinor: costsByCurrency.length <= 1 && Number.isSafeInteger(amount) ? amount : null };
}

const ms = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
function overlaps(aS: number | null, aE: number | null, bS: number | null, bE: number | null): boolean {
  if (aS === null || bS === null) return false;
  const ae = aE ?? aS + 60 * 60_000; const be = bE ?? bS + 60 * 60_000;
  return aS < be && bS < ae;
}

export function previewImpact(change: ProposedChange, state: ImpactState, now: number): ImpactPreview {
  const target = change.kind === "move_commitment"
    ? null
    : state.plans.find((p) => p.id === change.targetId) ?? null;
  const commitment = change.kind === "move_commitment" ? state.commitments.find((c) => c.id === change.targetId) ?? null : null;
  const changesConfirmedPlan = !!target?.confirmed;
  const tS = ms(target?.startsAt); const tE = ms(target?.endsAt);

  // reservations: attached to the plan, or overlapping it in time with the same title
  const affectedReservations = target ? state.reservations.filter((r) => r.planId === target.id
    || (r.title && target.title && r.title.trim().toLowerCase() === target.title.trim().toLowerCase())
    || overlaps(ms(r.startsAt), ms(r.endsAt), tS, tE)) : [];
  const affectedTransport = target ? state.transport.filter((t) => t.servesId === target.id || overlaps(ms(t.plannedDepartureAt), ms(t.plannedArrivalAt), tS === null ? null : tS - 3 * 3_600_000, tE ?? tS)) : commitment ? state.transport.filter((t) => t.servesId === commitment.id) : [];
  const affectedParticipants = [...new Set([...(target?.participantIds ?? commitment?.participantIds ?? []), ...affectedReservations.flatMap((r) => r.participantIds)])];

  // Compare instants across midnight. The stored day is only the day a plan starts.
  const conflicts: TemporalConflict[] = [];
  if ((change.kind === "move_plan" || change.kind === "add_plan") && change.startsAt) {
    const nS = ms(change.startsAt); const nE = ms(change.endsAt) ?? (nS !== null ? nS + ((tE ?? tS ?? 0) - (tS ?? 0) || 60 * 60_000) : null);
    const day = state.timezone && nS !== null ? localDayString(state.timezone, new Date(nS)) : change.startsAt.slice(0, 10);
    const proposed = { id: change.targetId ?? "proposed", dayDate: day, startsAt: change.startsAt, endsAt: nE !== null ? new Date(nE).toISOString() : null };
    const layovers = new Map(state.plans.flatMap(p => p.layover === undefined ? [] : [[p.id, p.layover] as const]));
    const others = state.plans.filter(p => p.id !== change.targetId && p.status !== "cancelled");
    // Keep existing conflicts on the day being edited. The timeline engine
    // compares neighbours, so also check the slot against every plan it spans.
    const sameDay = others.filter(p => p.dayDate === day);
    conflicts.push(...overlapsToTell([...sameDay, proposed], layovers));
    const compared = new Set(conflicts.filter(c => c.planIds.includes(proposed.id)).flatMap(c => c.planIds));
    for (const plan of others) {
      if (compared.has(plan.id) || !overlaps(nS, nE, ms(plan.startsAt), ms(plan.endsAt))) continue;
      // Group only this pair on the day they meet. No copies per elapsed day.
      const meetingDay = plan.dayDate && plan.dayDate > day ? plan.dayDate : day;
      if (plan.layover === undefined && target?.layover === undefined) {
        if (plan.firstDayOnly && plan.overlapThrough && plan.overlapThrough < day) continue; // its day can be on another stage's clock: for all others the moments decide
        if (target?.firstDayOnly && meetingDay > day) continue;
      }
      conflicts.push(...overlapsToTell([{ ...plan, dayDate: meetingDay }, { ...proposed, dayDate: meetingDay }], layovers));
    }
    for (const c of state.commitments) {
      const need = ms(c.requiredArrivalAt) ?? ms(c.startsAt);
      if (need !== null && nS !== null && nE !== null && nS < need && nE > need - 30 * 60_000) {
        conflicts.push({ reason: "TRIP_TEMPORAL_CONFLICT", kind: "OVERLAP", commitmentIds: [c.id], planIds: [change.targetId ?? "proposed"], shortfallMinutes: Math.round((nE - (need - 30 * 60_000)) / 60_000), overridden: false, detail: `the new slot runs into commitment ${c.id}'s approach window` });
      }
    }
  }

  // §15.3 booking side effects
  const invalidating = change.kind === "cancel_plan" || change.kind === "remove_plan" || (change.kind === "move_plan" && !!change.startsAt);
  const bookingsAtRisk: BookingAtRisk[] = invalidating ? affectedReservations.filter((r) => r.status !== "cancelled" && r.status !== "dismissed").map((r) => {
    const dl = ms(r.cancellationDeadlineAt);
    return {
      reservationId: r.id, title: r.title, cancellationDeadlineAt: r.cancellationDeadlineAt, deadlinePassed: dl === null ? null : dl <= now,
      potentialCostMinor: r.costMinor, currency: r.currency,
      why: change.kind === "move_plan" ? "the plan it is booked for would move" : "the plan it is booked for would be cancelled",
    };
  }) : [];
  const more = invalidating && state.reservationsIncomplete ? "not every booking was looked at" : null; // the crew reads this too: it does not say why
  const bookingRows = bookingsAtRisk.map(b => ({ costMinor:b.potentialCostMinor, currency:b.currency }));
  const bookings = summarizeCosts(bookingRows);
  const cancellationCosts = summarizeCosts([...bookingRows, ...(invalidating ? affectedTransport : [])]);
  const deadlines = bookingsAtRisk.map((b) => b.cancellationDeadlineAt).filter((d): d is string => !!d).sort();
  const sideEffects: BookingSideEffects = {
    bookingsAtRisk,
    cancellationDeadline: deadlines[0] ?? null,
    potentialCostMinor: bookings.unknownCount ? null : bookings.knownMinor,
    costsByCurrency: bookings.costsByCurrency, currency: bookings.currency,
    affectedParticipants,
    requiresUserConfirmation: bookingsAtRisk.length > 0,
    explanation: bookingsAtRisk.length === 0 ? more ? ["no booking that was looked at is at risk", more] : ["no booking is at risk"] : [
      `${bookingsAtRisk.length} booking(s) at risk`,
      deadlines[0] ? `soonest cancellation deadline ${deadlines[0]}${ms(deadlines[0])! <= now ? " (passed)" : ""}` : "no cancellation deadline is recorded",
      bookings.unknownCount > 0 ? `${bookings.unknownCount} booking(s) carry an incomplete price; the potential cost is unknown, not zero`
        : "potential cost in minor units: " + bookings.costsByCurrency.map(c => c.minor + " " + c.currency).join(", "),
      "a purchase is not cancelled without the user's confirmation (§15.3)", ...(more ? [more] : []),
    ],
  };

  const safety: string[] = [];
  const lateAtNight = change.kind === "move_plan" && isLateAtNight(change.startsAt, state.timezone);
  for (const id of affectedParticipants) if (state.safeReturnActiveFor.includes(id)) safety.push(`${id} has an active Safe Return session; a changed return time must reach it`);
  const openReturns = safety.length;
  if (lateAtNight) safety.push("the new slot is late at night; return logistics change");

  const affectsOthers = affectedParticipants.some((id) => id !== change.proposedBy);
  const sharedMutation = (target?.planScope ?? "ALL_CREW").toUpperCase() !== "SOLO" && affectsOthers;
  const governance = {
    sharedMutation, affectsOthers,
    suggestedDecisionRule: (!sharedMutation ? "anyone" : bookingsAtRisk.length > 0 ? "unanimous" : changesConfirmedPlan ? "majority" : "host") as ImpactPreview["governance"]["suggestedDecisionRule"],
  };
  // Read by the person who asks, by the crew that votes (a proposal keeps it) and by Compass: sentences, no ids and no codes.
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const touched = [
    affectedReservations.length > 0 ? count(affectedReservations.length, "booking") : null,
    affectedTransport.length > 0 ? count(affectedTransport.length, "ride") : null,
    affectedParticipants.length > 0 ? count(affectedParticipants.length, "person", "people") : null,
  ].filter(Boolean);
  const does = { move_plan: "moves", cancel_plan: "cancels", remove_plan: "removes", add_plan: "adds", move_commitment: "moves" }[change.kind];
  const named = target?.title ?? change.title;
  const summaryOf = (returns: number) => [
    `This ${does} ${named ? `"${named}"` : change.kind === "move_commitment" ? "a fixed time" : "a plan"}`,
    changesConfirmedPlan ? "The plan is already confirmed" : null,
    touched.length > 0 ? `It affects ${touched.length > 1 ? `${touched.slice(0, -1).join(", ")} and ${touched.at(-1)}` : touched[0]}` : null,
    conflicts.length > 0 ? `It clashes with ${count(conflicts.length, "fixed time")}` : "It clashes with nothing that is fixed",
    bookingsAtRisk.length > 0 ? `${count(bookingsAtRisk.length, "booking")} would be at risk, so check ${bookingsAtRisk.length === 1 ? "it" : "them"} first` : null, more ? `Careful: ${more}` : null,
    returns > 0 ? `${count(returns, "person", "people")} on it ${returns === 1 ? "has" : "have"} an open Safe Return, so tell them about the change` : null,
    lateAtNight ? "The new time is late at night, so check how everybody gets back" : null,
  ].filter((line): line is string => !!line).map((line) => (/[.!?]$/.test(line) ? line : `${line}.`)).join(" ");
  const onlyReader = affectedParticipants.filter((id) => state.safeReturnKnownOnlyTo?.includes(id)).length;
  return {
    change, changesConfirmedPlan, affectedReservations, affectedTransport, affectedParticipants, commitmentConflicts: conflicts,
    cancellationCosts, safetyImplications: safety, bookingSideEffects: sideEffects, governance, summary: summaryOf(openReturns), crewSummary: summaryOf(openReturns - onlyReader),
  };
}

/** 22:00 to 04:59 on the trip's clock. A slot is written in UTC, so its text does not show the local hour. */
function isLateAtNight(startsAt: string | null | undefined, timezone: string | null | undefined): boolean {
  const at = ms(startsAt);
  if (at === null || !timezone || !isValidTimezone(timezone)) return false;
  const hour = localHour(timezone, new Date(at));
  return hour >= 22 || hour <= 4;
}
