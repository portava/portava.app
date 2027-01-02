/**
 * retention-tasks/v1: returns on day 7 and day 28 that come with a completed real-world task (retention upgrade R2).
 *
 * The database counts (migration 4509, which states every definition next to the query). This file publishes the counts:
 * rates with their uncertainty, the bounds that missing evidence leaves open, whether both arms were measured alike, and
 * the comparison of a trial's arms, which is withheld until it may be read. It reads and calculates only. No count is
 * written back, and nothing here reaches the outcome engine, a ranking or a push.
 *
 * It does not replace or redefine `returning_user_recovery_rate` (routes/adminRankingMetrics.ts), which counts passive
 * impressions and has no cohort. And it is no measure of app openings: none are recorded.
 */
export const RETENTION_METRIC_VERSION = "retention-tasks/v1";
export const RETENTION_HORIZONS = ["d7", "d28"] as const;
export type RetentionHorizon = (typeof RETENTION_HORIZONS)[number];
export const RETENTION_OUTCOMES = ["qualified", "task_without_visit", "unmeasured", "attendance_unreported", "active_without_task", "no_activity"] as const;
export type RetentionOutcome = (typeof RETENTION_OUTCOMES)[number];
/** Mature people whose result is open: something is missing that could make them a qualified return. */
const OPEN_OUTCOMES = ["task_without_visit", "unmeasured", "attendance_unreported"] as const;

/** What the reader of a number has to know. Sent with every report. */
export const RETENTION_DEFINITIONS = {
  cohort: "Everybody assigned in the trial, from their own assignment, also those assigned after as_of: they are not mature; for a snapshot, everybody who could be assigned, from the chosen moment. Whether anything was sent, shown or opened plays no part.",
  windows: { d7: "[168 h, 192 h) after the anchor", d28: "[672 h, 696 h) after the anchor", clock: "elapsed hours in UTC; no calendar day" },
  maturity: "48 hours after the window ends. A task, or a host's mark at an event, recorded later changes nothing; a late task is counted as late. Some corrections change a closed result whenever they are made, up or down: a trip check-in to which the host gave another status, a gem visit marked suspicious, a booking that is no longer completed, a no-show mark taken off on appeal, an event that was called off, moved or deleted, a deleted trip, and an RSVP that was taken back or changed (it decides whether missing attendance is an open result).",
  denominator: "All mature people of the cohort, including those who opened nothing and those whose result is open.",
  task_qualified_return: "A completed task and a visit in the same window. Each person once per horizon.",
  app_activity_return: "A visit in the window, with or without a task. Opening the app is not recorded, so this is the nearest thing to it and not the same.",
  visit: "An action on a recommendation, a card that was on the screen, a page of recommendations served to the person, or a press for a task (a check-in, a visit, the traveler's confirmation), whatever became of the task later. A card counts when it was served at most 7 days before the window. A host's confirmation, a push or a job of the server is no visit.",
  tasks: {
    event: { owner: "event_attendee_states", id: "event_id", shared: true, evidence: ["self_reported", "confirmed_by_host"], time: "the participant's own check-in; with the host's confirmation only, the start of the event", taken_back_by: "a no-show mark made before the result closes, unless the host confirmed afterwards; a cancelled, postponed or deleted event; a new date (a record from more than 24 hours before the start is for the old one)" },
    trip_meetup: { owner: "plan_checkins, plan_attendance_events", id: "trip_id", shared: true, evidence: ["location_checked"], time: "the first successful check-in of that trip, also when its meeting point was moved", taken_back_by: "the host setting another status than left, a deleted trip" },
    hidden_gem: { owner: "hidden_gem_visits", id: "gem_id per person", shared: false, evidence: ["location_checked"], time: "visited_at", taken_back_by: "a suspicious mark, a deleted gem" },
    buddy: { owner: "rent_buddy_bookings, buddy_booking_events", id: "booking id (the traveler only)", shared: false, evidence: ["confirmed_by_traveler"], time: "the traveler's own confirmation", taken_back_by: "a status other than completed" },
  },
  evidence: {
    self_reported: "The participant says so.", location_checked: "A phone was near the place when its owner pressed check-in. This is not verified attendance.",
    confirmed_by_host: "A host or moderator of the event confirmed it.", confirmed_by_traveler: "The traveler confirmed that the booked service took place.",
  },
  not_a_task: ["opening the app", "an impression", "a save", "a join or RSVP", "a plan item marked done", "navigation or a map view", "a booking completed by a timeout, a settlement or an administrator"],
  counting: "Only the tasks of people with a qualified return are listed. participations counts a task done together once for each person; unique counts it once. One outing recorded as an event and as a trip meeting point is two tasks: the two share no key. People are never counted twice.",
} as const;

export const RETENTION_LIMITATIONS = [
  "App openings are not recorded. A visit is read from recommendations served, seen or acted on, so a person who used only other parts of the app counts as no_activity.",
  "A record that was deleted with its event, trip, place or account is gone, so an old cohort can read lower later than it did at first.",
  "Whether an archived event took place is read from its activity log, which is written on a best-effort basis. Events archived before that log said what they were count as held, unless it says they were cancelled or removed.",
  "For a snapshot, deleted accounts are missing and eligibility is today's. It is an observation, not an experiment.",
  "Roam check-ins are left out: their receipts have no reader for this purpose.",
] as const;

/** When the trial was stopped, or its switch off or set to something else, between the first assignment and the last window. */
export interface OutOfEffect { since: string; hours: number }
interface RawHorizon {
  mature: number; immature: number; next_matures_at: string | null; outcomes: Record<RetentionOutcome, number>; measured: number; active: number; not_active_and_not_measured: number;
  stages: Record<string, number>; qualified_by_served_page_only: number; late_tasks_not_counted: number;
  tasks: { participations: number; unique: number; by_source: Record<string, number>; participations_by_evidence: Record<string, number> };
}
interface RawArm { assigned: number; removed: number | null; horizons: Record<RetentionHorizon, RawHorizon> }
export interface RawRetentionReport {
  metric_version: string; cohort: string; as_of: string; anchor: string | null; lateness_hours: number;
  trial: { protocol_version: string; metric_version: string; policy_version: string; status: string; treatment_share: number; target_assigned: number;
    started_at: string | null; stopped_at: string | null; out_of_effect: Record<RetentionHorizon, OutOfEffect | null> } | null;
  arms: Record<string, RawArm>; tasks_shared_across_arms: Record<RetentionHorizon, number>; records_in_period: Record<string, unknown> | null;
}

const round = (n: number): number => Math.round(n * 10_000) / 10_000;
const Z = 1.959963984540054;
/** Chi-square with one degree of freedom, p < 0.001. Used as an alarm about the data, never as evidence of an effect. */
export const MISMATCH_CHI_SQUARE = 10.828;

/** Wilson's 95 % interval, which also holds for few people and for rates near 0. */
export function wilson(k: number, n: number): { low: number; high: number } | null {
  if (n <= 0) return null;
  const p = k / n, d = 1 + Z * Z / n, mid = p + Z * Z / (2 * n), half = Z * Math.sqrt(p * (1 - p) / n + Z * Z / (4 * n * n));
  return { low: Math.max(0, (mid - half) / d), high: Math.min(1, (mid + half) / d) };
}

/** Did the draws give the share the protocol asked for? `removed` people were drawn too and are counted in. */
export function allocationCheck(share: number, treatment: number, control: number): { status: "ok" | "mismatch" | "too_few_to_tell"; expected_treatment: number; chi_square: number | null } {
  const n = treatment + control, expected = n * share, rare = Math.min(share, 1 - share);
  if (!(rare > 0) || n <= 0) return { status: "too_few_to_tell", expected_treatment: round(expected), chi_square: null };
  if (n * rare < 5) {
    // Too few for chi-square: the exact chance of so many or more in the smaller arm. Most such draws say nothing, but 40 where 4 were expected do.
    let fewer = 0;
    for (let i = 0, w = (1 - rare) ** n, k = share <= 0.5 ? treatment : control; i < k; i += 1) { fewer += w; w *= (n - i) * rare / ((i + 1) * (1 - rare)); }
    return { status: 1 - fewer < 0.001 ? "mismatch" : "too_few_to_tell", expected_treatment: round(expected), chi_square: null };
  }
  const chi = (treatment - expected) ** 2 / expected + (control - (n - expected)) ** 2 / (n - expected);
  return { status: chi > MISMATCH_CHI_SQUARE ? "mismatch" : "ok", expected_treatment: round(expected), chi_square: round(chi) };
}

/** Fisher's exact test, two-sided: how often chance alone splits these people at least as unevenly as they are. */
export function exactP(a: number, ofA: number, b: number, ofB: number): number {
  const n = ofA + ofB, [small, inSmall] = ofA <= ofB ? [ofA, a] : [ofB, b], few = Math.min(a + b, n - a - b), k = a + b === few ? inSmall : small - inSmall;
  const ways: number[] = [];
  for (let i = 0, w = 1; i <= Math.min(small, few); i += 1) { ways.push(w); w *= (few - i) * (small - i) / ((i + 1) * (n - few - small + i + 1)); }
  const total = ways.reduce((x, y) => x + y, 0);
  return ways.filter((w) => w <= ways[k]! * (1 + 1e-9)).reduce((x, y) => x + y, 0) / total;
}

/** Is a share the same in both arms, as far as chance allows? For what the arms must have in common: coverage, removals. */
export function sameShare(a: number, ofA: number, b: number, ofB: number): "same" | "differs" | "too_few_to_tell" {
  const n = ofA + ofB, yes = a + b, no = n - yes;
  if (ofA <= 0 || ofB <= 0) return "too_few_to_tell";
  if (yes === 0 || no === 0) return "same";
  // Too few for chi-square. Most such splits say nothing, but 49 of 100 against 0 of 900 does.
  if (Math.min(ofA, ofB) * Math.min(yes, no) / n < 5) return exactP(a, ofA, b, ofB) < 0.001 ? "differs" : "too_few_to_tell";
  return n * (a * (ofB - b) - b * (ofA - a)) ** 2 / (ofA * ofB * yes * no) > MISMATCH_CHI_SQUARE ? "differs" : "same";
}

const sum = (o: Record<string, number>, keys: readonly string[]): number => keys.reduce((n, k) => n + (o[k] ?? 0), 0);

function rate(k: number, n: number, open = 0) {
  const ci = wilson(k, n);
  // lower: what is proven. upper: if every open result turned out to be a return. Missing evidence is never read as "no".
  return { people: k, rate: n > 0 ? round(k / n) : null, interval_95: ci && { low: round(ci.low), high: round(ci.high) }, upper_bound_if_every_open_result_counted: n > 0 ? round((k + open) / n) : null };
}

const openOf = (raw: RawHorizon): number => sum(raw.outcomes, OPEN_OUTCOMES);
const isComplete = (raw: RawHorizon, enrolling: boolean): "nobody_mature" | "interim" | "complete" => raw.mature === 0 ? "nobody_mature" : raw.immature > 0 || enrolling ? "interim" : "complete";

/** How far along it is and how much is known. Says nothing about how it is going. */
function progress(raw: RawHorizon, enrolling: boolean) {
  const open = openOf(raw);
  return {
    status: isComplete(raw, enrolling), mature: raw.mature, immature: raw.immature, next_matures_at: raw.next_matures_at,
    coverage: { visit_record_alive: raw.measured, open_results: open, open_share: raw.mature > 0 ? round(open / raw.mature) : null },
  };
}
function results(raw: RawHorizon) {
  return {
    task_qualified_return: rate(raw.outcomes.qualified, raw.mature, openOf(raw)),
    app_activity_return: rate(raw.active, raw.mature, raw.not_active_and_not_measured),
    results: raw.outcomes, tasks: raw.tasks, stages: raw.stages,
    qualified_by_served_page_only: raw.qualified_by_served_page_only, late_tasks_not_counted: raw.late_tasks_not_counted,
  };
}
function check(raw: RawHorizon): RawHorizon {
  const total = sum(raw.outcomes, RETENTION_OUTCOMES);
  if (total !== raw.mature || raw.active + raw.not_active_and_not_measured > raw.mature || raw.measured > raw.mature) throw new Error(`retention report: ${total} results for ${raw.mature} mature people`);
  return raw;
}
/** Both arms of a trial together. tasks: participations only, because one task can be in both arms. */
function together(a: RawHorizon, b: RawHorizon): RawHorizon {
  const add = <K extends string>(x: Record<K, number>, y: Record<K, number>): Record<K, number> =>
    Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => [k, (x[k as K] ?? 0) + (y[k as K] ?? 0)])) as Record<K, number>;
  const next = [a.next_matures_at, b.next_matures_at].filter((t): t is string => t !== null).sort()[0] ?? null;
  return {
    mature: a.mature + b.mature, immature: a.immature + b.immature, next_matures_at: next, outcomes: add(a.outcomes, b.outcomes), measured: a.measured + b.measured, active: a.active + b.active,
    not_active_and_not_measured: a.not_active_and_not_measured + b.not_active_and_not_measured, stages: add(a.stages, b.stages),
    qualified_by_served_page_only: a.qualified_by_served_page_only + b.qualified_by_served_page_only, late_tasks_not_counted: a.late_tasks_not_counted + b.late_tasks_not_counted,
    tasks: { ...a.tasks, participations: a.tasks.participations + b.tasks.participations, participations_by_evidence: add(a.tasks.participations_by_evidence, b.tasks.participations_by_evidence) },
  };
}

const drawn = (a: RawArm): number => a.assigned + (a.removed ?? 0);
/** More people may still be assigned: what there is so far is not the cohort. */
const isEnrolling = (raw: RawRetentionReport): boolean => raw.trial !== null && raw.trial.status === "running" && drawn(raw.arms.treatment!) + drawn(raw.arms.control!) < raw.trial.target_assigned;

const TOO_EARLY: readonly string[] = ["nobody_mature", "enrolment_open", "not_everybody_mature"];
export type ComparisonWithheld = "metric_version_differs" | "nobody_mature" | "enrolment_open" | "not_everybody_mature" | "allocation_mismatch" | "removals_differ" | "coverage_differs" | "nothing_measured" | "not_in_effect_throughout";

/**
 * The arms against each other, or why not. Withheld until the last person is mature, so nobody stops a trial on a good day.
 * Until then no arm's own result is published either: two rates next to each other are a comparison.
 */
function compare(raw: RawRetentionReport, horizon: RetentionHorizon) {
  const trial = raw.trial!, t = raw.arms.treatment!, c = raw.arms.control!, th = t.horizons[horizon], ch = c.horizons[horizon];
  const openT = openOf(th), openC = openOf(ch), gap = trial.out_of_effect[horizon];
  const withheld: ComparisonWithheld | null =
    th.mature === 0 || ch.mature === 0 ? "nobody_mature"
      : isEnrolling(raw) ? "enrolment_open"
        : th.immature > 0 || ch.immature > 0 ? "not_everybody_mature" // these three first: until then no arm's own result goes out, whatever else is wrong
          : trial.metric_version !== raw.metric_version ? "metric_version_differs"
            : allocationCheck(trial.treatment_share, drawn(t), drawn(c)).status === "mismatch" ? "allocation_mismatch"
              : sameShare(t.removed ?? 0, drawn(t), c.removed ?? 0, drawn(c)) === "differs" ? "removals_differ"
                : sameShare(openT, th.mature, openC, ch.mature) === "differs" ? "coverage_differs"
                  : openT === th.mature || openC === ch.mature ? "nothing_measured" : null;
  if (withheld) return { withheld };
  const p = th.outcomes.qualified / th.mature, q = ch.outcomes.qualified / ch.mature, a = wilson(th.outcomes.qualified, th.mature)!, b = wilson(ch.outcomes.qualified, ch.mature)!;
  const numbers = {
    measure: "task_qualified_return, treatment minus control, everybody as assigned",
    difference: round(p - q),
    // Newcombe's interval for two independent rates
    interval_95: { low: round(p - q - Math.sqrt((p - a.low) ** 2 + (b.high - q) ** 2)), high: round(p - q + Math.sqrt((a.high - p) ** 2 + (q - b.low) ** 2)) },
    if_open_results_went_against_it: round(p - (ch.outcomes.qualified + openC) / ch.mature), if_open_results_went_for_it: round((th.outcomes.qualified + openT) / th.mature - q),
  };
  // The treatment was not there the whole time, so these numbers do not answer the question of the trial.
  if (gap) return { withheld: "not_in_effect_throughout" as const, not_in_effect: gap, exploratory_only: numbers };
  return { withheld: null, ...numbers };
}

/** Publishes what retention_task_report() counted. Throws when the counts do not add up: a wrong number is worse than none. */
export function publishRetentionReport(raw: RawRetentionReport) {
  if (raw?.metric_version !== RETENTION_METRIC_VERSION) throw new Error(`retention report: the database counts by ${String(raw?.metric_version)}, this server publishes ${RETENTION_METRIC_VERSION}`);
  for (const arm of Object.values(raw.arms)) for (const h of RETENTION_HORIZONS) check(arm.horizons[h]);
  const enrolling = isEnrolling(raw);
  const comparison = raw.trial ? Object.fromEntries(RETENTION_HORIZONS.map((h) => [h, compare(raw, h)])) as Record<RetentionHorizon, ReturnType<typeof compare>> : null;
  const arms = Object.fromEntries(Object.entries(raw.arms).map(([arm, a]) => [arm, {
    assigned: a.assigned, removed: a.removed,
    horizons: Object.fromEntries(RETENTION_HORIZONS.map((h) => {
      const early = TOO_EARLY.includes(comparison?.[h].withheld ?? "");
      return [h, { ...progress(a.horizons[h], enrolling), ...(!early ? results(a.horizons[h]) : { withheld_with_the_comparison: true as const }) }];
    })) as Record<RetentionHorizon, ReturnType<typeof progress> & Partial<ReturnType<typeof results>> & { withheld_with_the_comparison?: true }>,
  }]));
  const pooled = raw.trial ? Object.fromEntries(RETENTION_HORIZONS.map((h) => {
    const both = together(raw.arms.treatment!.horizons[h], raw.arms.control!.horizons[h]), { tasks, ...rest } = results(both);
    return [h, { ...progress(both, enrolling), ...rest, tasks: { participations: tasks.participations, participations_by_evidence: tasks.participations_by_evidence } }];
  })) : null;
  return {
    metric_version: raw.metric_version, cohort: raw.cohort, as_of: raw.as_of, anchor: raw.anchor, lateness_hours: raw.lateness_hours,
    basis: raw.trial ? "randomized" as const : "observational" as const, trial: raw.trial, arms, pooled, comparison,
    tasks_shared_across_arms: raw.tasks_shared_across_arms, records_in_period: raw.records_in_period,
    definitions: RETENTION_DEFINITIONS, limitations: RETENTION_LIMITATIONS,
  };
}

interface RawTrialArm { assigned_now: number; removed: number; evaluated: number; over_limit: number; exposures: Record<string, number>; observed: { reached: number; not_reached: number; unknown: number } }
export interface RawTrialReport {
  trial_key: string; protocol_version: string; metric_version: string; policy_version: string; windows: unknown; treatment_share: number; target_assigned: number;
  status: string; started_at: string | null; stopped_at: string | null; history: unknown; in_effect: boolean; first_assigned_at: string | null; last_assigned_at: string | null; out_of_effect: OutOfEffect | null;
  arms: Record<"treatment" | "control", RawTrialArm>; version_mismatches: number;
}

/** How to read the numbers of the trial's own report. Sent with it. */
export const TRIAL_READING = {
  assigned: "People drawn into the arm. removed: accounts deleted since, and people who withdrew, as a count only.",
  exposures: "Pushes that reached the allowance, by what became of them: reserved (not settled), accepted or uncertain (the provider's answer), released (known not sent), refused (held back). over: what this policy holds back in the treatment arm and would have held back in the control arm.",
  observed: "Of the accepted and uncertain ones: reached (a receipt names a device that got it), not_reached (the receipts name none), unknown (no receipt was read, or the push has no delivery record). Accepted alone is no proof of delivery.",
} as const;

/**
 * The state of the allowance trial (R3): who was assigned, what was attempted under it and what became of that, and whether
 * the record can be trusted. No retention result: that is the retention report's.
 */
export function publishTrialReport(raw: RawTrialReport) {
  const { treatment: t, control: c } = raw.arms;
  const allocation = allocationCheck(raw.treatment_share, t.assigned_now + t.removed, c.assigned_now + c.removed);
  const alarms = [
    ...(allocation.status === "mismatch" ? ["allocation_mismatch"] : []),
    ...(sameShare(t.removed, t.assigned_now + t.removed, c.removed, c.assigned_now + c.removed) === "differs" ? ["removals_differ"] : []),
    // Both arms are evaluated at the same moment of the same path, so the share that ever was must be the same too.
    ...(sameShare(t.evaluated, t.assigned_now, c.evaluated, c.assigned_now) === "differs" ? ["evaluation_differs"] : []),
    ...(raw.version_mismatches > 0 ? ["versions_differ"] : []),
    ...(raw.metric_version !== RETENTION_METRIC_VERSION ? ["metric_version_differs"] : []),
    ...(raw.status === "running" && !raw.in_effect ? ["running_but_switched_off"] : []),
    ...(raw.out_of_effect ? ["not_in_effect_throughout"] : []),
  ];
  return { ...raw, allocation, alarms, reading: TRIAL_READING };
}
