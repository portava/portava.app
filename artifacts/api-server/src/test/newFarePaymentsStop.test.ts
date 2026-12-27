/**
 * The operator's stop for new Trail payments (services/payments/newFarePaymentsStop.ts), through the real route: only a
 * new permission and a new hold are refused, with an answer that a person can read and an app may send again. What
 * settles an open payment goes on, also while the flag cannot be read. The same on a real database, with the money and
 * with the whole order of DRAIN.md: db/trailDrainRehearsal.db.test.ts.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { KILL_SWITCH_UNKNOWN_MESSAGE } from "../lib/featureFlags.js";
import { wholeTrailReviews } from "../lib/masterRanking/wholeTrail.js";
import { NEW_FARE_PAYMENTS_PAUSED, newFarePaymentRefusal } from "../services/payments/newFarePaymentsStop.js";
import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { makeRulesDb, type FakeRulesDbOptions, type Row } from "./helpers/fakeTrailRulesDb.js";

const uid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAYER = uid(1), TRIP = uid(2), REQUEST = uid(3), instruction = uid(4), token = "a".repeat(64), FLAG = "disable_new_trail_payments";
const OPENS = [{ action: "authorize", line: 0, token }, { action: "place_hold", instruction }];
const SETTLES = [{ action: "capture", instruction }, { action: "withdraw", instruction }, { action: "request_cancel", instruction },
  { action: "keep", instruction }, { action: "request_refund", instruction, token }, { action: "request_void", instruction }];
const UNREADABLE = { feature_flags: { code: "57014", message: "canceling statement due to statement timeout" } };
afterEach(() => _clearTestClient());

describe("the stop for new Trail payments", () => {
  const app = express();
  app.use(express.json());
  app.locals.trailFareOwners = { payments: createFakePaymentProvider(), carriers: new Map(), checkout: async () => null };
  app.use("/trips/:tripId/plan/whole-trails", wholeTrailReviews);
  const server = http.createServer(app);
  let base = "";
  before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(server.address() as any).port}`; });
  after(() => server.close());

  /** `reached`: what the payment code asked of the database. A refusal by the stop asks nothing. */
  async function send(body: Row | null, flags: Row[], options: FakeRulesDbOptions = {}) {
    const db = makeRulesDb({ profiles: [{ id: PAYER, role: "user", account_status: "active" }], feature_flags: flags }, options);
    const reached: string[] = [];
    db.rpc = async (name: string) => { reached.push(name); return { data: { error: "not_found" }, error: null }; };
    db.auth.getUser = async () => ({ data: { user: { id: PAYER } }, error: null });
    _setTestClient(db as any, true);
    const bearer = ["e30", Buffer.from(JSON.stringify({ sub: PAYER, session_id: uid(9) })).toString("base64url"), "x"].join(".");
    const r = await fetch(`${base}/trips/${TRIP}/plan/whole-trails/${REQUEST}/fare-payments`, { method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => ({})) as any, reached: reached.length > 0 };
  }

  it("is off without a row, and with a row that says off", async () => {
    for (const flags of [[], [{ flag: FLAG, enabled: false }]]) for (const action of [...OPENS, ...SETTLES]) {
      const r = await send(action, flags);
      assert.deepEqual([r.status === 503, r.reached], [false, true], `${action.action} ${JSON.stringify(flags)}`);
    }
  });

  it("refuses a new permission and a new hold before anything is asked, and says that it can be tried again", async () => {
    for (const [flags, options] of [[[{ flag: FLAG, enabled: true }], {}], [[], { readFailure: UNREADABLE }]] as [Row[], FakeRulesDbOptions][]) for (const action of OPENS) {
      const r = await send(action, flags, options);
      assert.deepEqual(r, { status: 503, reached: false, body: { error: "degraded_unavailable", message: NEW_FARE_PAYMENTS_PAUSED, retryable: true, reason: "payments_paused" } }, action.action);
    }
  });

  it("lets everything that settles an open payment through, and the review, also while the flag cannot be read", async () => {
    for (const options of [{}, { readFailure: UNREADABLE }]) for (const action of [...SETTLES, null]) {
      const r = await send(action, [{ flag: FLAG, enabled: true }], options);
      assert.deepEqual([r.reached, r.body.reason], [true, undefined], action?.action ?? "review");
    }
  });

  it("counts an absent client as stopped, for the two actions only", async () => {
    for (const { action } of OPENS) assert.deepEqual(await newFarePaymentRefusal(null, action), { message: KILL_SWITCH_UNKNOWN_MESSAGE, reason: "payments_unknown" });
    for (const { action } of SETTLES) assert.equal(await newFarePaymentRefusal(null, action), null);
  });
});
