/**
 * Trips §8 — the decision surface.
 *
 * GET /trips/:tripId/decisions
 *
 * WHY THIS ROUTE, AND WHY IT READS SIX TABLES
 * ===========================================
 * §8's whole point is the CHAIN: a goal produces a decision task, the task
 * attracts proposals, proposals are judged against constraints, §7 feasibility
 * and the risk register, and a recommendation comes out. Serving any one of
 * those tables alone reproduces the state this replaces — six filing cabinets
 * measured 2026-09-09 with no reader between them. The join IS the feature.
 *
 * WHERE THE JUDGEMENT LIVES
 * =========================
 * In domain/trips/services/TripDecisionEngine.ts, which is pure and has 31 tests. This
 * route reads, shapes and refuses; it does not decide. In particular it does
 * not soften anything the engine says: an INSUFFICIENT_BASIS is served as
 * INSUFFICIENT_BASIS, because the alternative — falling back to "no objection
 * found" — is the exact conversion of a missing input into a favourable one
 * that the engine is arranged to prevent.
 *
 * FEASIBILITY IS READ, NOT ASSUMED
 * ================================
 * A proposal's schedule verdict comes from its payload's own
 * `feasibility_verdict` key when one is recorded, and is NULL otherwise. Null
 * is not optimism: the engine treats it exactly like UNKNOWN and disqualifies
 * the option. Guessing a verdict here — for instance defaulting to
 * FEASIBLE_UNVERIFIED because the trip has no commitments — would let an
 * unevaluated option be recommended.
 *
 * §9.3 GOVERNANCE STATE COMES WITH EACH PROPOSAL
 * ==============================================
 * A proposal without its tally is half an object: whether it can be accepted
 * is the whole of what a reader wants, and the rules — MAJORITY is strictly
 * more than half the ELECTORATE, UNANIMOUS needs every elector to have voted —
 * are exactly the kind of arithmetic each client would get wrong differently.
 * So `public.trip_proposal_tally` is called per proposal and its answer is
 * passed through untouched.
 *
 * A tally that CANNOT BE COMPUTED is `null`, and null is not "no votes". A
 * client showing 0/0 for a proposal whose electorate could not be counted
 * would be inventing a governance state. The count of failures is reported
 * alongside so the absence is visible rather than inferred from a null.
 *
 * WHOSE BALLOTS A CALLER SEES, AND WHY IT IS ONLY THEIR OWN
 * =========================================================
 * `trip_proposal_votes` holds one row per crew member per proposal. This route
 * serves the CALLER'S OWN vote and the aggregate tally, and nobody else's
 * ballot.
 *
 * That is not a claim that vote secrecy is the right product answer — it is
 * the NARROWER of the two answers, chosen because whether a crew can see who
 * voted which way is genuinely a product-policy question and this is a privacy
 * default. Widening it later is a one-line change; narrowing it after people
 * have seen each other's ballots is not.
 *
 * The caller's own vote is served unconditionally, because without it the
 * feature is unusable: a crew member cannot tell whether they have voted, and
 * `abstain` and "has not voted" are explicitly different states (2774's column
 * comment). Recorded as VOTE_BALLOT_VISIBILITY in
 * docs/architecture/blocker-ledger.md.
 *
 * FAIL-CLOSED, TABLE BY TABLE
 * ===========================
 * Six reads, six bound errors, and NO partial answer. A recommendation
 * computed with the risk register missing is not a weaker recommendation, it
 * is a different one — an option blocked by a HIGH risk becomes the winner the
 * moment the risks cannot be read. So any read that fails refuses the whole
 * response with 503, and the message names which input was missing.
 */
import { decisionUrgency, byUrgency } from "../domain/trips/services/TripDecisionUrgency.js";
import { readTripProposal } from "../domain/trips/contracts/TripProposalContract.js"; import { withholdDecidedPlanItems, PLAN_ITEM_PRIVACY_COLUMNS } from "../domain/trips/policies/privateAnchorAccess.js"; import { planItemAccessFor } from "../server/trips/privateAnchorShares.js"; import { isLayoverRow } from "../domain/trips/policies/layoverInPlan.js";
import { Router } from "express";

import { requireUser, requireTripMember, sendError } from "../lib/http.js"; import { goalsVisibleTo, TRIP_GOAL_VISIBILITY_COLUMNS } from "../domain/trips/policies/tripGoalVisibility.js";
import { getServiceClient } from "../lib/supabase.js";
import { logger } from "../lib/logger.js"; import { withPlanTimes } from "../server/trips/planItemTimes.js"; import { canBegin } from "../domain/trips/services/PlanItemTime.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { readAllByIdKeyset } from "../lib/keysetRead.js";
import {
  recommendAll, propagateRisks, RISK_LEVELS,
  type Goal, type DecisionTask, type Proposal, type Risk,
} from "../domain/trips/services/TripDecisionEngine.js";

const router = Router();
const log = logger.child({ mod: "tripDecisions" });
const UUID_RE = /^[0-9a-f-]{36}$/i;
const RISK_READ_CEILING = 10_000;
const RISK_STATUSES = new Set(["open", "mitigated", "realised", "closed"]);

/** The §7 verdicts a proposal payload may legitimately carry. */
const FEASIBILITY_VERDICTS = new Set(["INFEASIBLE", "UNKNOWN", "FEASIBLE_UNVERIFIED", "FEASIBLE"]);

/** A string array out of an unconstrained jsonb value, or []. Never throws,
 *  and never turns a non-array into a one-element array — a malformed trigger
 *  should reach nothing, not something arbitrary. */
function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
}

router.get("/trips/:tripId/decisions", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return; }

  /** Read one table, or refuse the WHOLE response. See the header on why there
   *  is no partial answer here. */
  // Takes a BUILT query, not a table name — see the same note in
  // routes/tripStructure.ts. `.from(variable)` is invisible to
  // check:write-path-columns, and these are the newest tables in the schema,
  // so a blind spot here is where a missing column would survive longest.
  let failedInput: string | null = null;
  async function readAll(table: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<any[]> {
    if (failedInput) return [];
    const { data, error } = await q;
    if (error) {
      log.warn({ err: error.message, tripId, table }, "decisions: input read failed");
      failedInput = table;
      return [];
    }
    return (data ?? []) as any[];
  }

  const goalRows = goalsVisibleTo(await readAll("trip_goals", sc.from("trip_goals") // 2783: a personal goal is its owner's alone (census-trips TR139)
    .select("id, type, priority, status, evidence_json, weight, scope, owner_user_id" satisfies `${string}, ${typeof TRIP_GOAL_VISIBILITY_COLUMNS}`).eq("trip_id", tripId)), user.id); // a literal, so check:write-path-columns can resolve it (it follows no import); the satisfies fails typecheck if the visibility columns change
  const taskRows = await readAll("trip_decision_tasks", sc.from("trip_decision_tasks")
    .select("id, type, deadline_at, consequence, assigned_user_id, status").eq("trip_id", tripId));
  let riskRows: any[] = [];
  if (!failedInput) {
    try {
      let lastRiskId: string | null = null;
      const riskRead = await readAllByIdKeyset(() => {
        let query = sc.from("trip_risks")
          .select("id, likelihood, impact, status, trigger_json, mitigation_json").eq("trip_id", tripId);
        const page = {
          order(column: string, options: { ascending: boolean }) {
            query = query.order(column, options);
            return page;
          },
          gt(column: string, value: string) {
            query = query.gt(column, value);
            return page;
          },
          async limit(count: number) {
            const result = await query.limit(count);
            if (result.error) return result;
            if (!Array.isArray(result.data)) throw new Error("Malformed risk register page");
            for (const row of result.data) {
              if (!row || typeof row.id !== "string" || row.id.length === 0
                || !RISK_LEVELS.includes(row.likelihood) || !RISK_LEVELS.includes(row.impact) || !RISK_STATUSES.has(row.status)
                || (lastRiskId !== null && row.id <= lastRiskId)) {
                throw new Error("Malformed or non-advancing risk register row");
              }
              lastRiskId = row.id;
            }
            return result;
          },
        };
        return page;
      }, RISK_READ_CEILING);
      if (!riskRead.ok) throw riskRead.error;
      if (riskRead.truncated) throw new Error("Risk register exceeds the row limit");
      riskRows = riskRead.rows;
    } catch (error) {
      log.warn({ err: error, tripId, table: "trip_risks" }, "decisions: input read failed");
      failedInput = "trip_risks";
    }
  }
  // §8.2's downstream term reads two more tables. They are inputs to the
  // URGENCY, not to the recommendation: unreadable, the term is 0 and
  // `urgencyInputsUnread` says so — the decisions are still served.
  const urgencyInputsUnread: string[] = [];
  const softRead = async (table: string, q: any): Promise<any[]> => {
    const { data, error } = await q;
    if (error) { urgencyInputsUnread.push(table); return []; }
    return (data ?? []) as any[];
  };
  const commitmentRows = await softRead("trip_commitments", sc.from("trip_commitments")
    .select("id, starts_at, required_arrival_at").eq("trip_id", tripId));
  const shownPlans = withholdDecidedPlanItems(await withPlanTimes(sc, tripId, (await softRead("trip_plan_items", sc.from("trip_plan_items")
    .select("id, starts_at, ends_at, day_date, source_type, source_id, category, removed_at, creator_id, location_is_private, privacy_scope" satisfies `${string}, ${typeof PLAN_ITEM_PRIVACY_COLUMNS}`).eq("trip_id", tripId))).filter((p) => p.removed_at == null && !isLayoverRow(p))), await planItemAccessFor(sc, tripId, user.id)); if (!shownPlans) urgencyInputsUnread.push("trip_plan_items"); const planRows = shownPlans ?? []; // census-trips §96: the viewer's urgency counts only plans they may see — a count reveals a plan exists. TR425: a layover depends on nothing that the crew decides, so it counts for nobody
  const propRows = await readAll("trip_proposals", sc.from("trip_proposals")
    .select("id, proposal_type, payload_json, status, expires_at, decision_rule, proposed_by").eq("trip_id", tripId));
  const now = new Date();
  // Whether a ballot is over is the database's to say, whose clock 4471 refuses a late vote by: 'now' is read there as the time of this question.
  if (propRows.some((p) => p.status === "pending" && p.expires_at)) {
    const over = new Set((await readAll("trip_proposals", sc.from("trip_proposals").select("id").eq("trip_id", tripId).lte("expires_at", "now"))).map((p) => p.id));
    for (const p of propRows) if (p.status === "pending" && over.has(p.id)) p.status = "expired";
  }

  // The caller's OWN ballots, and nobody else's. See the header on why this is
  // the narrow default rather than a settled answer.
  const myVotes = new Map<string, string>();
  if (!failedInput && propRows.length > 0) {
    const { data, error } = await sc
      .from("trip_proposal_votes")
      .select("proposal_id, vote")
      .eq("user_id", user.id)
      .in("proposal_id", propRows.map((p) => p.id as string));
    if (error) {
      log.warn({ err: error.message, tripId }, "decisions: own votes read failed");
      failedInput = "trip_proposal_votes";
    } else {
      for (const v of ((data ?? []) as Array<{ proposal_id: string; vote: string }>)) {
        myVotes.set(v.proposal_id, v.vote);
      }
    }
  }

  if (failedInput) {
    sendError(res, "degraded_unavailable",
      `Could not read this trip's ${String(failedInput).replace("trip_", "").replace(/_/g, " ")}, so no recommendation can be made`);
    return;
  }

  const goals: Goal[] = goalRows.map((g) => ({
    id: g.id, type: g.type, priority: g.priority, status: g.status,
  }));

  const tasks: DecisionTask[] = taskRows.map((t) => ({
    id: t.id, type: t.type, deadlineAt: t.deadline_at ?? null,
    consequence: t.consequence ?? null, assignedUserId: t.assigned_user_id ?? null,
    status: t.status,
  }));

  const risks: Risk[] = riskRows.map((r) => {
    const trigger = (r.trigger_json ?? {}) as Record<string, unknown>;
    return {
      id: r.id, likelihood: r.likelihood, impact: r.impact, status: r.status,
      // Only these two keys are read. A trigger carrying others is inert
      // rather than mysteriously influential.
      affects: stringArray(trigger.affects),
      goalTypes: stringArray(trigger.goalTypes ?? trigger.goal_types),
    };
  });

  // §9.3's eight-field contract, read once per row (TripProposalContract.ts,
  // census-trips TR153) and reused by both the engine's view below and the
  // wire shape further down — so the two cannot disagree about what a
  // proposal says, and neither has to know which of the eight are columns and
  // which are documented payload keys.
  const contracts = new Map(propRows.map((p) => [p.id as string, readTripProposal(p as any)]));

  const proposals: Proposal[] = propRows.map((p) => {
    const payload = (p.payload_json ?? {}) as Record<string, unknown>;
    const verdict = payload.feasibility_verdict;
    return {
      id: p.id,
      decisionTaskId: typeof payload.decision_task_id === "string" ? payload.decision_task_id : null,
      status: p.status,
      servesGoalIds: stringArray(payload.serves_goal_ids),
      affectsElementIds: contracts.get(p.id as string)?.affectedObjects ?? [],
      // NULL when unrecorded or unrecognised. Both are "no basis", and the
      // engine disqualifies on that — it does not default to optimism.
      feasibility: typeof verdict === "string" && FEASIBILITY_VERDICTS.has(verdict)
        ? verdict as Proposal["feasibility"]
        : null,
    };
  });

  /**
   * §9.3 tallies, one RPC per proposal.
   *
   * `null` means the tally could not be computed — NOT that no votes exist.
   * The difference decides whether a reader may show a vote count at all.
   */
  const tallies: Record<string, unknown | null> = {};
  let tallyFailures = 0;
  for (const p of propRows) {
    const { data, error } = await sc.rpc("trip_proposal_tally", { p_proposal_id: p.id });
    if (error || data === null || typeof data !== "object") {
      if (error) log.warn({ err: error.message, tripId, proposalId: p.id }, "proposal tally unavailable");
      tallies[p.id] = null;
      tallyFailures += 1;
      continue;
    }
    tallies[p.id] = data;
  }

  const recommendations = recommendAll(tasks, proposals, goals, risks, now);
  const elementRisks = propagateRisks(risks);

  res.json({
    tripId,
    asOf: now.toISOString(),
    goals: goalRows.map((g) => ({
      id: g.id, type: g.type, priority: g.priority, status: g.status, scope: g.scope, weight: g.weight ?? null,
      evidence: g.evidence_json ?? {},
    })),
    // §8.2: urgency = f(timeRemaining, availabilityDecay, downstreamImpact,
    // consequence). Downstream is derived: the commitments and plans that
    // start within a day after the task's deadline depend on it being made
    // (trip_decision_tasks records no explicit dependency, and this says so).
    // Availability decay is unknown here and contributes 0, stated on the term.
    decisionTasks: taskRows.map((t) => {
      const dl = t.deadline_at ? Date.parse(t.deadline_at) : NaN;
      const within = (iso: string | null | undefined) => { const x = iso ? Date.parse(iso) : NaN; return Number.isFinite(dl) && Number.isFinite(x) && x >= dl && x <= dl + 24 * 3_600_000; };
      const urgency = decisionUrgency({
        deadlineAt: t.deadline_at ?? null, availabilityDecay: null,
        downstream: { dependentCommitments: commitmentRows.filter((c) => within(c.required_arrival_at ?? c.starts_at)).length, dependentPlans: planRows.filter((pl) => { const at = canBegin(pl); return Number.isFinite(dl) && at !== null && at.latest >= dl && at.earliest <= dl + 24 * 3_600_000; }).length, totalCommitments: commitmentRows.length, totalPlans: planRows.length },
        consequence: t.consequence ?? null,
      }, now.getTime());
      return {
        id: t.id, type: t.type, deadlineAt: t.deadline_at ?? null,
        consequence: t.consequence ?? null, assignedUserId: t.assigned_user_id ?? null,
        status: t.status, urgency,
      };
    }).sort(byUrgency),
    urgencyInputsUnread,
    risks: riskRows.map((r) => ({
      id: r.id, likelihood: r.likelihood, impact: r.impact, status: r.status,
      trigger: r.trigger_json ?? {}, mitigation: r.mitigation_json ?? {},
    })),
    proposals: propRows.map((p) => {
      // §9.3's contract, all eight fields, named (census-trips TR153).
      // `rationale` and `impactSummary` were in the payload and unread by
      // anything, so a crew deciding a proposal could not see WHY it was made
      // or WHAT it costs without parsing the payload themselves and guessing
      // the key. `payload` still carries the type-specific change, minus the
      // three contract fields lifted out of it.
      const c = contracts.get(p.id as string)!;
      return {
      id: c.id, type: c.type, status: c.status,
      decisionRule: c.decisionRule, proposedBy: c.proposedBy,
      affectedObjects: c.affectedObjects,
      rationale: c.rationale,
      impactSummary: c.impactSummary,
      affectedVersion: c.affectedVersion,
      expiresAt: c.expiresAt, payload: c.payload,
      /** §9.3 counts and whether each rule is met, straight from
       *  trip_proposal_tally. NULL means the tally could not be computed —
       *  never render it as zero votes. */
      tally: tallies[p.id] ?? null,
      /**
       * The CALLER'S own ballot: 'yes' | 'no' | 'abstain', or null.
       *
       * Null means NOT VOTED, and that is a different state from `abstain` —
       * 2774's column comment is explicit that an abstention is a recorded
       * decision not to decide, while a silence means nobody knows what it
       * means. A client that renders both as "no vote" erases the distinction
       * the unanimous rule turns on.
       */
      myVote: myVotes.get(p.id) ?? null,
      };
    }),
    /** How many tallies could not be computed. Present so a null tally is a
     *  visible absence rather than something a reader has to infer. */
    tallyFailures,
    /** §8's output. One per PENDING decision task; never a silent omission. */
    recommendations,
    /**
     * §8.4 (census TR144). Plan elements that inherit an OPEN risk, with the
     * worst impact and the worst likelihood kept SEPARATE — a high-impact
     * unlikely risk and a low-impact certain one are different situations and
     * one combined number would erase the difference.
     */
    elementRisks: [...elementRisks.values()],
  });
}));

export default router;
