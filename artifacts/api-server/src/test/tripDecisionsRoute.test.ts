/**
 * GET /trips/:tripId/decisions — §8's chain, end to end.
 *
 * WHAT WAS THERE BEFORE
 * =====================
 * trip_goals, trip_decision_tasks and trip_risks were created by migration
 * 2762 and written by nine kernel commands from 2766. Measured 2026-09-09: no
 * file in this server or in the app read ANY of them, and nothing anywhere
 * joined a proposal to a decision task, a risk to the plan element it
 * endangers, or a §7 verdict to the option it should disqualify. Six tables
 * and no chain is not §8.
 *
 * THE TWO PROPERTIES THIS FILE PROTECTS
 * =====================================
 * 1. A MISSING INPUT NEVER BECOMES A FAVOURABLE ONE. A proposal with no
 *    recorded feasibility verdict is not recommended on the grounds that
 *    nothing ruled it out, and a risk register that could not be READ refuses
 *    the whole response rather than producing a recommendation computed
 *    without it — an option blocked by a HIGH risk becomes the winner the
 *    instant the risks go missing.
 *
 * 2. THE SHAPE OF THE PAYLOAD IS NOT TRUSTED. `payload_json` is unconstrained
 *    jsonb. A malformed `affected_objects` must reach nothing, not something
 *    arbitrary.
 */
import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";

const OWNER_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_ID = "33333333-3333-3333-3333-333333333333";
const TRIP_ID  = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

type Row = Record<string, any>;

type FakeOptions = {
  maxRows?: number;
  riskPage?: (page: number, rows: Row[]) => { data: unknown; error: { message: string } | null };
};

function makeClient(tables: Record<string, Row[]>, errorOn: string[] = [], options: FakeOptions = {}) {
  const riskReads: Row[][] = [];
  return {
    riskReads,
    auth: {
      getUser: async (token: string) => {
        if (token === "owner-token") return { data: { user: { id: OWNER_ID } }, error: null };
        if (token === "other-token") return { data: { user: { id: OTHER_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
    /** trip_proposal_tally. `rpcFails` makes it resolve with an error, which is
     *  what a real failing RPC does — supabase-js RESOLVES rather than throws. */
    async rpc(fn: string, args: Record<string, any>) {
      if (errorOn.includes(`rpc:${fn}`)) {
        return { data: null, error: { message: `${fn} unavailable` } };
      }
      const p = (tables.trip_proposals ?? []).find((r) => r.id === args.p_proposal_id);
      if (!p) return { data: { found: false }, error: null };
      return {
        data: {
          found: true, decision_rule: p.decision_rule, electorate: 3,
          yes: 2, no: 0, abstain: 0, cast: 2,
          majority_met: true, unanimous_met: false,
        },
        error: null,
      };
    },
    from(table: string) {
      if (errorOn.includes(table)) {
        const f: any = {
          select: () => f, eq: () => f, in: () => f, order: () => f, limit: () => f,
          maybeSingle: async () => ({ data: null, error: { message: `${table} unavailable` } }),
          then: (onF: any, onR: any) =>
            Promise.resolve({ data: null, error: { message: `${table} unavailable` } }).then(onF, onR),
        };
        return f;
      }
      const filters: Array<(r: Row) => boolean> = [];
      const orders: Array<{ column: string; ascending: boolean }> = [];
      let limit = Infinity;
      let single = false;
      const settle = () => {
        const rows = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)))
          .sort((left, right) => {
            for (const { column, ascending } of orders) {
              if (left[column] < right[column]) return ascending ? -1 : 1;
              if (left[column] > right[column]) return ascending ? 1 : -1;
            }
            return 0;
          })
          .slice(0, Math.min(limit, options.maxRows ?? 1000));
        if (table === "trip_risks") {
          riskReads.push(rows);
          if (options.riskPage) return options.riskPage(riskReads.length, rows);
        }
        return { data: single ? rows[0] ?? null : rows, error: null };
      };
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return chain; },
        in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return chain; },
        gt: (column: string, value: string) => { filters.push((row) => row[column] > value); return chain; },
        order: (column: string, options: { ascending?: boolean } = {}) => {
          orders.push({ column, ascending: options.ascending !== false });
          return chain;
        },
        limit: (count: number) => { limit = count; return chain; },
        maybeSingle: async () => { single = true; return settle(); },
        single: async () => { single = true; return settle(); },
        then: (onF: any, onR: any) => Promise.resolve(settle()).then(onF, onR),
      };
      return chain;
    },
  };
}

const crew = [{ trip_id: TRIP_ID, user_id: OWNER_ID, status: "accepted", role: "owner" }];
const base = { trips: [{ id: TRIP_ID, owner_id: OWNER_ID }], trip_members: crew };

const goal = (o: Row = {}) => ({
  id: "g1", trip_id: TRIP_ID, type: "experience", priority: "normal", scope: "shared", owner_user_id: null, // 2783: scope is NOT NULL DEFAULT 'shared' on every real row
  status: "open", evidence_json: {}, ...o,
});
const dtask = (o: Row = {}) => ({
  id: "t1", trip_id: TRIP_ID, type: "booking", deadline_at: null,
  consequence: null, assigned_user_id: null, status: "pending", ...o,
});
const risk = (o: Row = {}) => ({
  id: "r1", trip_id: TRIP_ID, likelihood: "medium", impact: "medium",
  status: "open", trigger_json: {}, mitigation_json: {}, ...o,
});
const prop = (o: Row = {}) => ({
  id: "p1", trip_id: TRIP_ID, proposal_type: "add_plan", status: "pending",
  expires_at: null, decision_rule: "host", proposed_by: OWNER_ID,
  payload_json: { decision_task_id: "t1" }, ...o,
});

let server: Server;
let port: number;
async function start(): Promise<void> {
  await new Promise<void>((r) => {
    server = createServer(app);
    server.listen(0, "127.0.0.1", () => { server.unref(); port = (server.address() as any).port; r(); });
  });
}
after(() => { server?.close(); });

// `res.json()` is typed `Promise<unknown>`, so without this annotation every
// `r.body.<field>` below is a TS18046 error. The response body of an HTTP
// route genuinely has no static type at the fetch boundary — the assertions
// in this file ARE the shape check. Same annotation as
// src/test/tripPresenceRoute.test.ts:110.
async function get(
  token = "owner-token", language = "en",
): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP_ID}/decisions`, {
    headers: { Authorization: `Bearer ${token}`, "Accept-Language": language },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
function install(tables: Record<string, Row[]>, errorOn: string[] = [], options: FakeOptions = {}) {
  const c = makeClient({ ...base, ...tables }, errorOn, options);
  _setTestClient(c as any, true);
  _setTestServiceClient(c as any);
  return c;
}

beforeEach(async () => { if (!server) await start(); });

describe("§8 — the chain is joined, and the recommendation comes out", () => {
  it("a proposal with a recorded FEASIBLE_UNVERIFIED verdict serving an open goal is recommended", async () => {
    install({
      trip_goals: [goal({ id: "g1" })],
      trip_decision_tasks: [dtask({ id: "t1" })],
      trip_risks: [],
      trip_proposals: [prop({
        id: "p1",
        payload_json: {
          decision_task_id: "t1",
          serves_goal_ids: ["g1"],
          feasibility_verdict: "FEASIBLE_UNVERIFIED",
        },
      })],
    });
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.body.recommendations.length, 1);
    assert.equal(r.body.recommendations[0].kind, "RECOMMEND");
    assert.equal(r.body.recommendations[0].proposalId, "p1");
    assert.ok(r.body.recommendations[0].reasons.includes("SERVES_GOAL"));
  });

  it("a proposal with NO recorded verdict is not recommended on 'nothing ruled it out'", async () => {
    // The whole point. An unevaluated option must not win by default.
    install({
      trip_goals: [goal()],
      trip_decision_tasks: [dtask()],
      trip_risks: [],
      trip_proposals: [prop({ payload_json: { decision_task_id: "t1", serves_goal_ids: ["g1"] } })],
    });
    const r = await get();
    assert.equal(r.body.recommendations[0].kind, "DO_NOT_RECOMMEND");
    assert.ok(r.body.recommendations[0].options[0].reasons.includes("FEASIBILITY_UNKNOWN"));
  });

  it("an UNRECOGNISED verdict string is treated as no verdict, not as a pass", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ payload_json: { decision_task_id: "t1", feasibility_verdict: "PROBABLY_FINE" } })],
    });
    const r = await get();
    assert.ok(r.body.recommendations[0].options[0].reasons.includes("FEASIBILITY_UNKNOWN"));
  });

  it("§8.4: a HIGH open risk on a touched element blocks the option and is reported", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()],
      trip_risks: [risk({ id: "r1", impact: "high", likelihood: "low", trigger_json: { affects: ["e1"] } })],
      trip_proposals: [prop({
        payload_json: { decision_task_id: "t1", affected_objects: ["e1"], feasibility_verdict: "FEASIBLE_UNVERIFIED" },
      })],
    });
    const r = await get();
    assert.equal(r.body.recommendations[0].kind, "DO_NOT_RECOMMEND");
    assert.ok(r.body.recommendations[0].options[0].reasons.includes("BLOCKED_BY_HIGH_RISK"));
    // TR144: the propagation itself is served, not only its consequence.
    assert.deepEqual(r.body.elementRisks, [{
      elementId: "e1", riskIds: ["r1"], worstImpact: "high", worstLikelihood: "low",
    }]);
  });

  it("a MITIGATED risk propagates to nothing", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()],
      trip_risks: [risk({ status: "mitigated", impact: "high", trigger_json: { affects: ["e1"] } })],
      trip_proposals: [prop({
        payload_json: { decision_task_id: "t1", affected_objects: ["e1"], feasibility_verdict: "FEASIBLE_UNVERIFIED" },
      })],
    });
    const r = await get();
    assert.deepEqual(r.body.elementRisks, []);
    assert.equal(r.body.recommendations[0].kind, "RECOMMEND");
  });
});

describe("§9.3 — the caller's own ballot, and nobody else's", () => {
  it("serves the caller's own vote", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1" })],
      trip_proposal_votes: [
        { proposal_id: "p1", user_id: OWNER_ID, vote: "yes" },
        { proposal_id: "p1", user_id: "someone-else", vote: "no" },
      ],
    });
    const r = await get();
    assert.equal(r.body.proposals[0].myVote, "yes");
  });

  it("does NOT serve anyone else's ballot, anywhere in the response", async () => {
    // The narrow default for a privacy question. Widening it later is a
    // one-line change; narrowing it after people have seen each other's
    // ballots is not.
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1" })],
      trip_proposal_votes: [
        { proposal_id: "p1", user_id: OWNER_ID, vote: "yes" },
        { proposal_id: "p1", user_id: "someone-else", vote: "no" },
      ],
    });
    const r = await get();
    assert.ok(!JSON.stringify(r.body).includes("someone-else"),
      "another crew member's ballot reached the response");
  });

  it("NOT VOTED is null, and is not the same as 'abstain'", async () => {
    // 2774's own column comment: an abstention is a recorded decision not to
    // decide; a silence means nobody knows what it means. The unanimous rule
    // turns on exactly that difference.
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1" }), prop({ id: "p2" })],
      trip_proposal_votes: [{ proposal_id: "p2", user_id: OWNER_ID, vote: "abstain" }],
    });
    const r = await get();
    const p1 = r.body.proposals.find((p: any) => p.id === "p1");
    const p2 = r.body.proposals.find((p: any) => p.id === "p2");
    assert.equal(p1.myVote, null);
    assert.equal(p2.myVote, "abstain");
    assert.notEqual(p1.myVote, p2.myVote);
  });

  it("an unreadable votes table refuses the whole response", async () => {
    // A missing ballot reads as "you have not voted", which would send a crew
    // member to vote twice — and the kernel would then have to refuse them.
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1" })], trip_proposal_votes: [],
    }, ["trip_proposal_votes"]);
    const r = await get();
    assert.equal(r.status, 503);
    assert.equal(r.body.proposals, undefined);
  });
});

describe("§9.3 — a proposal arrives with its governance state, or with none at all", () => {
  it("each proposal carries the tally, passed through untouched", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1", decision_rule: "majority" })],
    });
    const r = await get();
    assert.equal(r.body.proposals[0].tally.decision_rule, "majority");
    assert.equal(r.body.proposals[0].tally.electorate, 3);
    assert.equal(r.body.proposals[0].tally.majority_met, true);
    assert.equal(r.body.tallyFailures, 0);
  });

  it("a tally that could NOT be computed is null, and the failure is counted", async () => {
    // The forbidden shape: rendering a proposal whose electorate could not be
    // counted as 0 yes / 0 no, which invents a governance state.
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ id: "p1" })],
    }, ["rpc:trip_proposal_tally"]);
    const r = await get();
    assert.equal(r.status, 200, "one unavailable tally must not refuse the whole trip");
    assert.equal(r.body.proposals[0].tally, null);
    assert.equal(r.body.tallyFailures, 1,
      "a null tally must be a visible absence, not something a reader infers");
  });
});

describe("§8 — unconstrained jsonb is not trusted", () => {
  it("a malformed affected_objects reaches nothing rather than something arbitrary", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()],
      trip_risks: [risk({ impact: "high", trigger_json: { affects: ["e1"] } })],
      trip_proposals: [prop({
        payload_json: {
          decision_task_id: "t1",
          affected_objects: "e1",            // a string, not an array
          feasibility_verdict: "FEASIBLE_UNVERIFIED",
        },
      })],
    });
    const r = await get();
    // Not blocked: the malformed value produced NO element ids, rather than
    // being coerced into ["e1"] and matching the risk by accident.
    assert.equal(r.body.recommendations[0].options[0].worstRiskImpact, null);
  });

  it("a malformed risk trigger propagates to nothing", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()],
      trip_risks: [risk({ impact: "high", trigger_json: { affects: { e1: true } } })],
      trip_proposals: [prop({ payload_json: { decision_task_id: "t1", feasibility_verdict: "FEASIBLE_UNVERIFIED" } })],
    });
    const r = await get();
    assert.deepEqual(r.body.elementRisks, []);
  });

  it("a non-string decision_task_id leaves the proposal unattached", async () => {
    install({
      trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: [],
      trip_proposals: [prop({ payload_json: { decision_task_id: 7, feasibility_verdict: "FEASIBLE_UNVERIFIED" } })],
    });
    const r = await get();
    assert.deepEqual(r.body.recommendations[0].reasons, ["NO_PROPOSALS"]);
  });
});

describe("TR22 — the complete risk register precedes every recommendation", () => {
  const riskId = (index: number) => `60000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const closedRisks = (count: number) => Array.from({ length: count }, (_, index) => risk({
    id: riskId(index), status: "closed", impact: "low",
  }));
  const blockingRisk = (index: number) => risk({
    id: riskId(index), impact: "high", trigger_json: { affects: ["e1"] },
  });
  const fixture = (risks: Row[]) => ({
    trip_goals: [], trip_decision_tasks: [dtask()], trip_risks: risks,
    trip_proposals: [prop({
      payload_json: { decision_task_id: "t1", affected_objects: ["e1"], feasibility_verdict: "FEASIBLE_UNVERIFIED" },
    })],
  });
  const assertRefused = (response: { status: number; body: any }) => {
    assert.equal(response.status, 503, JSON.stringify(response.body).slice(0, 300));
    assert.equal(response.body.error, "degraded_unavailable");
    assert.equal(response.body.message, "Could not read this trip's risks, so no recommendation can be made");
    assert.equal(response.body.recommendations, undefined);
    assert.equal(response.body.risks, undefined);
    assert.equal(response.body.elementRisks, undefined);
  };

  for (const [closedCount, maxRows, pageLengths] of [
    [1000, 1000, [1000, 1, 0]],
    [4, 2, [2, 2, 1, 0]],
  ] as const) {
    it(`a HIGH risk behind ${closedCount} closed risks blocks the option with a ${maxRows}-row server cap`, async () => {
      const blocking = blockingRisk(closedCount);
      const client = install(fixture([blocking, ...closedRisks(closedCount)].reverse()), [], { maxRows });
      const response = await get();
      assert.equal(response.status, 200);
      assert.equal(response.body.recommendations[0].kind, "DO_NOT_RECOMMEND");
      assert.ok(response.body.recommendations[0].options[0].reasons.includes("BLOCKED_BY_HIGH_RISK"));
      assert.equal(response.body.risks.length, closedCount + 1);
      assert.equal(new Set(response.body.risks.map((row: Row) => row.id)).size, closedCount + 1);
      assert.deepEqual(response.body.elementRisks[0].riskIds, [blocking.id]);
      assert.deepEqual(client.riskReads.map((rows) => rows.length), pageLengths);
    });
  }

  it("every page remains scoped to the requested trip", async () => {
    const client = install(fixture([
      ...closedRisks(4), blockingRisk(4),
      blockingRisk(5),
    ].map((row) => row.impact === "high" ? { ...row, trip_id: "another-trip" } : row)), [], { maxRows: 2 });
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.body.recommendations[0].kind, "RECOMMEND");
    assert.equal(response.body.risks.length, 4);
    assert.deepEqual(response.body.elementRisks, []);
    assert.deepEqual(client.riskReads.map((rows) => rows.length), [2, 2, 0]);
  });

  for (const failure of ["returned", "thrown"] as const) {
    it(`refuses a ${failure} error on a later page instead of recommending from the prefix`, async () => {
      const client = install(fixture([...closedRisks(2), blockingRisk(2)]), [], {
        maxRows: 2,
        riskPage(page, rows) {
          if (page === 2) {
            if (failure === "thrown") throw new Error("risk page unavailable");
            return { data: null, error: { message: "risk page unavailable" } };
          }
          return { data: rows, error: null };
        },
      });
      assertRefused(await get());
      assert.equal(client.riskReads.length, 2);
    });
  }

  for (const [name, data] of [
    ["null", null],
    ["undefined", undefined],
    ["object", {}],
    ["array-like object", { length: 0 }],
    ["string", "unreadable"],
    ["null row", [null]],
    ["missing row id", [{ ...blockingRisk(2), id: undefined }]],
    ["empty row id", [{ ...blockingRisk(2), id: "" }]],
    ["missing impact", [{ ...blockingRisk(2), impact: undefined }]],
    ["missing likelihood", [{ ...blockingRisk(2), likelihood: undefined }]],
    ["missing status", [{ ...blockingRisk(2), status: undefined }]],
    ["unknown impact", [{ ...blockingRisk(2), impact: "unknown" }]],
    ["unknown likelihood", [{ ...blockingRisk(2), likelihood: "unknown" }]],
    ["unknown status", [{ ...blockingRisk(2), status: "unknown" }]],
  ] as const) {
    for (const failedPage of [1, 2]) {
      it(`refuses malformed ${name} on page ${failedPage}, even without a database error`, async () => {
        const client = install(fixture([...closedRisks(2), blockingRisk(2)]), [], {
          maxRows: 2,
          riskPage: (page, rows) => ({ data: page === failedPage ? data : rows, error: null }),
        });
        assertRefused(await get());
        assert.equal(client.riskReads.length, failedPage);
      });
    }
  }

  it("refuses a repeated page rather than accepting a non-advancing cursor", async () => {
    const client = install(fixture([...closedRisks(2), blockingRisk(2)]), [], {
      maxRows: 2,
      riskPage: (page, rows) => ({ data: page === 2 ? closedRisks(2) : rows, error: null }),
    });
    assertRefused(await get());
    assert.equal(client.riskReads.length, 2);
  });

  it("a complete register exactly at the 10,000-row ceiling is still usable", async () => {
    const client = install(fixture([...closedRisks(9999), blockingRisk(9999)]));
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.body.risks.length, 10_000);
    assert.equal(response.body.recommendations[0].kind, "DO_NOT_RECOMMEND");
    assert.equal(client.riskReads.length, 11);
    assert.deepEqual(client.riskReads.at(-1), []);
  });

  it("refuses a register beyond the 10,000-row ceiling without scanning the remainder", async () => {
    const client = install(fixture([...closedRisks(11_000), blockingRisk(11_000)]));
    assertRefused(await get());
    assert.equal(client.riskReads.length, 11);
    assert.equal(client.riskReads.flat().length, 11_000);
  });

  it("a genuinely empty register permits the unchanged recommendation", async () => {
    const client = install(fixture([]), [], { maxRows: 2 });
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.body.recommendations[0].kind, "RECOMMEND");
    assert.deepEqual(response.body.risks, []);
    assert.deepEqual(response.body.elementRisks, []);
    assert.deepEqual(client.riskReads, [[]]);
  });

  it("a non-member is refused before reading any risk page", async () => {
    const client = install(fixture([blockingRisk(0)]));
    const response = await get("other-token");
    assert.equal(response.status, 403);
    assert.equal(response.body.recommendations, undefined);
    assert.deepEqual(client.riskReads, []);
  });
});

describe("§8 — fail-closed: no partial recommendation", () => {
  // A recommendation computed with an input missing is not a weaker
  // recommendation, it is a DIFFERENT one. Each of these is a table whose
  // absence would flip an answer.
  for (const [table, why] of [
    ["trip_risks", "an option blocked by a HIGH risk becomes the winner"],
    ["trip_goals", "goal-priority ranking silently becomes a tie"],
    ["trip_proposals", "every task becomes NO_PROPOSALS"],
    ["trip_decision_tasks", "there is nothing to recommend about"],
  ] as const) {
    it(`an unreadable ${table} refuses the whole response — otherwise ${why}`, async () => {
      install({
        trip_goals: [goal()], trip_decision_tasks: [dtask()],
        trip_risks: [risk({ impact: "high", trigger_json: { affects: ["e1"] } })],
        trip_proposals: [prop({
          payload_json: { decision_task_id: "t1", affected_objects: ["e1"], serves_goal_ids: ["g1"], feasibility_verdict: "FEASIBLE_UNVERIFIED" },
        })],
      }, [table]);
      const r = await get();
      assert.equal(r.status, 503, `${table} did not refuse`);
      assert.equal(r.body.error, "degraded_unavailable");
      assert.equal(r.body.recommendations, undefined);
    });
  }

  it("a non-member is refused, not answered", async () => {
    install({ trip_goals: [], trip_decision_tasks: [], trip_risks: [], trip_proposals: [] });
    const r = await get("other-token");
    assert.equal(r.status, 403);
    assert.equal(r.body.recommendations, undefined);
  });

  it("an empty trip answers with empty lists — that IS an answer", async () => {
    install({ trip_goals: [], trip_decision_tasks: [], trip_risks: [], trip_proposals: [] });
    const r = await get();
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.recommendations, []);
    assert.deepEqual(r.body.elementRisks, []);
    assert.ok(typeof r.body.asOf === "string");
  });
});

describe("census-trips §96 (OD-1012-PRIV-5): urgency counts only plans the viewer may see", () => {
  it("a crew plan after the deadline is a dependent plan (CONTROL); another member's PRIVATE one is not counted at all", async () => {
    const deadline = "2026-11-01T10:00:00.000Z";
    const after = "2026-11-01T12:00:00.000Z";
    const read = async (scope: string) => {
      install({ trip_goals: [], trip_risks: [], trip_proposals: [], trip_commitments: [],
        trip_decision_tasks: [dtask({ deadline_at: deadline })],
        trip_plan_items: [{ id: "pl1", trip_id: TRIP_ID, starts_at: after, removed_at: null, creator_id: "someone-else", location_is_private: false, privacy_scope: scope }] });
      const r = await get();
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      return JSON.stringify(r.body.decisionTasks);
    };
    assert.match(await read("crew"), /1 plan\(s\) depend on it/);
    assert.doesNotMatch(await read("private"), /plan\(s\) depend on it/);
  });
});

describe("the route is reachable", () => {
  it("is registered in the router index", () => {
    const index = readFileSync(new URL("../routes/index.ts", import.meta.url), "utf8");
    assert.match(index, /import tripDecisionsRouter from "\.\/tripDecisions"/);
    assert.match(index, /router\.use\(tripDecisionsRouter\)/);
  });

  it("does not soften the engine's verdicts on the way out", () => {
    // The route reads, shapes and refuses. If it ever starts rewriting an
    // INSUFFICIENT_BASIS into something friendlier, this is where it shows.
    const route = readFileSync(new URL("../routes/tripDecisions.ts", import.meta.url), "utf8");
    assert.match(route, /recommendations,/);
    assert.ok(!/kind:\s*"RECOMMEND"/.test(route),
      "the route constructs a recommendation kind of its own");
    assert.ok(!/INSUFFICIENT_BASIS/.test(route.replace(/\/\*[\s\S]*?\*\//g, "")),
      "the route mentions a recommendation kind outside its header comment");
  });
});

// census-trips TR84, TR85, TR86, TR22: the decision surface reads trip_goals,
// trip_decision_tasks and trip_risks with BOTH Trips flags FALSE — production's
// state. Neither flag gates this read; a gate added here goes red.
describe("served with trip_kernel_enabled and trip_operational_projections_enabled both FALSE", () => {
  it("goals, decision tasks and risks are read and served, and the risk reaches its plan element", async () => {
    install({
      feature_flags: [
        { flag: "trip_kernel_enabled", enabled: false },
        { flag: "trip_operational_projections_enabled", enabled: false },
      ],
      trip_goals: [goal({ id: "g1" })],
      trip_decision_tasks: [dtask({ id: "t1" })],
      trip_risks: [risk({ id: "r1", impact: "high", trigger_json: { affects: ["pl1"] } })],
      trip_proposals: [],
    });
    const r = await get();
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.deepEqual(r.body.goals.map((g: any) => g.id), ["g1"]);
    assert.deepEqual(r.body.decisionTasks.map((t: any) => t.id), ["t1"]);
    assert.deepEqual(r.body.risks.map((x: any) => [x.id, x.impact]), [["r1", "high"]]);
    assert.equal(r.body.recommendations.length, 1, "one recommendation per pending decision task");
    assert.deepEqual(r.body.elementRisks, [{ elementId: "pl1", riskIds: ["r1"], worstImpact: "high", worstLikelihood: "medium" }]);
  });
});

// census-trips TR139 / TR84 (2783): a personal goal is readable by its owner
// only — `trip_goals_select_scoped`. This route reads with the SERVICE client,
// so RLS does not apply here and the route must apply the same rule itself.
describe("2783 — a personal goal is its owner's alone, on this service-role read too", () => {
  const crew2 = [...crew, { trip_id: TRIP_ID, user_id: OTHER_ID, status: "accepted", role: "member" }];
  const goals = () => [
    goal({ id: "g-shared", weight: 0.4 }),
    goal({ id: "g-owner", scope: "personal", owner_user_id: OWNER_ID, weight: 0.9 }),
    goal({ id: "g-other", scope: "personal", owner_user_id: OTHER_ID }),
    goal({ id: "g-unread", scope: undefined }),
  ];

  it("each member is served the shared goals and their OWN personal goals — never another member's, never an unread scope", async () => {
    install({ trip_members: crew2, trip_goals: goals(), trip_decision_tasks: [], trip_risks: [], trip_proposals: [] });
    const o = await get();
    assert.equal(o.status, 200, JSON.stringify(o.body).slice(0, 300));
    assert.deepEqual(o.body.goals.map((g: any) => [g.id, g.scope, g.weight]).sort(), [["g-owner", "personal", 0.9], ["g-shared", "shared", 0.4]]);
    const m = await get("other-token");
    assert.equal(m.status, 200, JSON.stringify(m.body).slice(0, 300));
    assert.deepEqual(m.body.goals.map((g: any) => [g.id, g.scope]).sort(), [["g-other", "personal"], ["g-shared", "shared"]]);
    assert.ok(!JSON.stringify(m.body).includes("g-owner"), "the owner's personal goal reached another member");
  });

  it("a recommendation is not argued from another member's personal goal", async () => {
    const proposals = [prop({ id: "p1", payload_json: { decision_task_id: "t1", serves_goal_ids: ["g-owner"], feasibility_verdict: "FEASIBLE_UNVERIFIED" } })];
    install({ trip_members: crew2, trip_goals: goals(), trip_decision_tasks: [dtask({ id: "t1" })], trip_risks: [], trip_proposals: proposals });
    const o = await get();
    assert.ok(o.body.recommendations[0].reasons.includes("SERVES_GOAL"), "the owner's own goal counts for the owner");
    const m = await get("other-token");
    assert.equal(m.status, 200);
    assert.ok(!m.body.recommendations[0].reasons.includes("SERVES_GOAL"), "another member's personal goal argued a recommendation to them");
  });
});

describe("the plans that depend on a decision", () => {
  it("counts the day after the deadline by the exact start of a plan, and keeps one whose hour is uncertain", async () => {
    const counts = async (timezone: string | null, starts_at: string) => {
      install({ trip_goals: [], trip_risks: [], trip_proposals: [], trip_commitments: [], trips: [{ id: TRIP_ID, owner_id: "someone-else", timezone }],
        trip_decision_tasks: [dtask({ deadline_at: "2026-11-01T10:00:00.000Z" })],
        trip_plan_items: [{ id: "pl1", trip_id: TRIP_ID, source_type: "meetup", category: "dining", day_date: starts_at.slice(0, 10), starts_at, removed_at: null, creator_id: "someone-else", location_is_private: false, privacy_scope: "crew" }] });
      const r = await get();
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
      return /1 plan\(s\) depend on it/.test(JSON.stringify(r.body.decisionTasks));
    };
    const [before, within] = ["2026-11-01T16:00:00+00:00", "2026-11-02T15:00:00+00:00"]; // written in Bangkok: 09:00Z, and 08:00Z a day later
    assert.deepEqual([await counts("Asia/Bangkok", before), await counts("Asia/Bangkok", within)], [false, true]);
    assert.deepEqual([await counts(null, before), await counts(null, within)], [true, true], "in an unknown zone it may be on that day");
    assert.equal(await counts(null, "2026-11-04T15:00:00+00:00"), false, "CONTROL: on no clock");
  });
});

describe("§9.3 — why a change was proposed, in the reader's language", () => {
  it("translates what the replan wrote, which is stored in English, and leaves what a member wrote", async () => {
    const ours = { rationale: "PLAN_OVERLAP: plan items overlap by 30 min on 2026-03-14; moved to the first free slot that clears it", impact_summary: 'move plan "Museum"; changes a confirmed plan; 1 reservation(s), 0 transport segment(s), 2 participant(s); no commitment conflict' };
    install({ trip_goals: [], trip_decision_tasks: [dtask({ id: "t1" })], trip_risks: [], trip_proposals: [
      prop({ id: "p1", payload_json: { decision_task_id: "t1", ...ours } }), prop({ id: "p2", payload_json: { decision_task_id: "t1", rationale: "The museum is closed on Mondays" } }),
    ] });
    const told = async (language: string) => Object.fromEntries((await get("owner-token", language)).body.proposals.map((p: any) => [p.id, [p.rationale, p.impactSummary]]));
    assert.deepEqual((await told("en")).p1, [ours.rationale, ours.impact_summary]);
    assert.deepEqual(await told("ko"), {
      p1: ["3월 14일에 계획이 30분 겹쳐요. 겹치지 않는 가장 빠른 빈 시간으로 옮겼어요", "‘Museum’ 계획 옮기기; 확정된 계획이 바뀌어요; 예약 1건, 이동 구간 0개, 참가자 2명; 정해진 일정과 겹치지 않아요"],
      p2: ["The museum is closed on Mondays", null],
    });
  });
});
