/**
 * What is written about somebody else's gem, and what the answer tells.
 *
 * A check-in at a gem whose exact place the caller may not see is refused before
 * anything is measured or stored, and the refusal says nothing about where the
 * caller stands. A check-in and a contribution ask the block list first. A report
 * asks whether the caller may see the gem, and does not ask the block list: who
 * was blocked must stay able to report the person who blocked them.
 *
 * Run: node --import tsx/esm --test src/test/hiddenGemWriteDoors.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import hiddenGemsRouter from "../routes/hiddenGems.js";
import mediaFeedRouter from "../routes/mediaFeed.js";
import { makeFailClosedClient, noopLog, type FakeClientSpec } from "./helpers/failClosedSupabase.js";

type Row = Record<string, any>;
const id = (n: number) => `10000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const VIEWER = id(1), OWNER = id(2), GEM = id(100), MISSING = id(404);
const EXACT = { latitude: 16.06, longitude: 108.21 };

const gem = (over: Row = {}): Row => ({
  id: GEM, name: "Quiet cove", category: "nature", city: "Da Nang", country: "Vietnam", status: "active",
  submitted_by: OWNER, visibility: "public", sensitivity_level: "public", verification_level: "community",
  ...EXACT, approx_latitude: 16.09, approx_longitude: 108.23, report_count: 0, visit_count: 0, canonical_place_id: null, ...over,
});

let spec: FakeClientSpec;
function world(gems: Row[], over: Record<string, Row[]> = {}, fail: string[] = []): void {
  spec = {
    evaluateOr: true, inserted: {}, updated: {}, users: { viewer: VIEWER, owner: OWNER },
    failOn: ({ table }) => (fail.includes(table) ? { message: `${table} is unreadable` } : null),
    rows: {
      feature_flags: ["hidden_gems_enabled", "hidden_gem_verification_enabled"].map((flag) => ({ flag, enabled: true })),
      profiles: [VIEWER, OWNER].map((p) => ({ id: p, account_status: "active" })),
      hidden_gems: gems, blocks: [], hidden_gem_saves: [], hidden_gem_reports: [], posts: [], ...over,
    },
  };
  const client = makeFailClosedClient(spec);
  _setTestClient(client, true);
  _setTestServiceClient(client);
}
/** Everything the request stored, by table. */
const written = () => [...new Set([...Object.keys(spec.inserted!), ...Object.keys(spec.updated!)])].sort();

let server: http.Server;
let base: string;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = noopLog; next(); });
  app.use(hiddenGemsRouter);
  app.use(mediaFeedRouter);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  _setTestServiceClient(null);
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

async function post(who: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: `Bearer ${who}`, connection: "close" },
  });
  return { status: res.status, body: await res.json() };
}
const checkIn = (who: string, at = EXACT) => post(who, `/hidden-gems/${GEM}/verify-visit`, at);
const contribute = (who: string) => post(who, `/hidden-gems/${GEM}/contribute`, { contributionType: "still_worth_it" });

describe("a check-in at a gem whose exact place is hidden from the caller", () => {
  for (const level of ["approximate", "protected", "reveal_after_save", "reveal_after_acceptance"]) {
    it(`${level}: is refused with a reason, stores nothing, and answers the same everywhere`, async () => {
      const answers = [];
      for (const at of [EXACT, { latitude: 16.09, longitude: 108.23 }, { latitude: 10, longitude: 100 }]) {
        world([gem({ sensitivity_level: level })]);
        answers.push(await checkIn("viewer", at));
        assert.deepEqual(written(), [], "nothing is stored, the caller's position neither");
      }
      assert.equal(answers[0]!.status, 400);
      assert.match(answers[0]!.body.message, /exact place is hidden from you/);
      assert.ok(!JSON.stringify(answers).includes("too_far"));
      assert.deepEqual(answers[1], answers[0]);
      assert.deepEqual(answers[2], answers[0]);
    });
  }

  it("a public gem without a stored point is not 'too far' either", async () => {
    world([gem({ latitude: null, longitude: null, approx_latitude: null, approx_longitude: null })]);
    const answer = await checkIn("viewer");
    assert.equal(answer.status, 400);
    assert.match(answer.body.message, /has no exact place/);
    assert.deepEqual(written(), []);
  });

  it("CONTROL: the owner, and who saved a gem that is revealed by saving, are measured and stored", async () => {
    world([gem({ sensitivity_level: "protected" })]);
    assert.equal((await checkIn("owner")).body.withinRange, true);
    assert.equal(spec.inserted!.hidden_gem_visits!.length, 1);
    world([gem({ sensitivity_level: "reveal_after_save" })], { hidden_gem_saves: [{ gem_id: GEM, user_id: VIEWER }] });
    assert.equal((await checkIn("viewer")).body.withinRange, true);
    assert.equal(spec.inserted!.hidden_gem_visits!.length, 1);
    world([gem()]);
    const far = await checkIn("viewer", { latitude: 10, longitude: 100 });
    assert.equal(far.body.error, "too_far");
    assert.equal(spec.inserted!.hidden_gem_visits!.length, 1);
  });
});

for (const [name, send, table] of [["a check-in", checkIn, "hidden_gem_visits"], ["a contribution", contribute, "hidden_gem_contributions"]] as const) {
  describe(`${name} asks the block list first`, () => {
    for (const [direction, pair] of [["the owner blocked the caller", [OWNER, VIEWER]], ["the caller blocked the owner", [VIEWER, OWNER]]] as const) {
      it(`${direction}: not found, nothing stored`, async () => {
        world([gem()], { blocks: [{ id: id(900), blocker_id: pair[0], blocked_id: pair[1] }] });
        assert.equal((await send("viewer")).status, 404);
        assert.deepEqual(written(), []);
      });
    }
    it("an unreadable block list is a refusal to repeat, nothing stored", async () => {
      world([gem()], {}, ["blocks"]);
      const answer = await send("viewer");
      assert.deepEqual([answer.status, answer.body.error], [503, "degraded_unavailable"]);
      assert.deepEqual(written(), []);
    });
    it("CONTROL: a block between two other people changes nothing", async () => {
      world([gem()], { blocks: [{ id: id(900), blocker_id: OWNER, blocked_id: id(3) }] });
      assert.equal((await send("viewer")).status, 200);
      assert.equal(spec.inserted![table]!.length, 1);
    });
  });
}

for (const [name, path] of [["POST /hidden-gems/:id/report", (g: string) => `/hidden-gems/${g}/report`], ["POST /media/:id/report", (g: string) => `/media/${g}/report`]] as const) {
  describe(`${name}: a gem the caller may not see is absent`, () => {
    const report = (who: string, g = GEM) => post(who, path(g), { reason: "spam" });

    for (const over of [{ visibility: "private" }, { visibility: "circle_only" }, { status: "hidden" }, { status: "pending" }]) {
      it(`${JSON.stringify(over)}: the answer of an id that does not exist, nothing filed`, async () => {
        world([gem(over)]);
        const absent = await report("viewer", MISSING);
        assert.equal(absent.status, 404);
        assert.deepEqual(await report("viewer"), absent);
        assert.deepEqual(written(), []);
        assert.equal((await report("owner")).status, 200, "its owner sees it");
      });
    }

    for (const pair of [[OWNER, VIEWER], [VIEWER, OWNER]]) {
      it(`${pair[0] === OWNER ? "who was blocked" : "who blocked"} can still report the gem`, async () => {
        world([gem()], { blocks: [{ id: id(900), blocker_id: pair[0], blocked_id: pair[1] }] });
        assert.equal((await report("viewer")).status, 200);
        assert.equal(spec.inserted!.hidden_gem_reports!.length, 1);
        assert.deepEqual(spec.updated!.hidden_gems, [{ report_count: 1 }]);
      });
    }

    it("a gem that cannot be read is not called absent", async () => {
      world([gem()], {}, ["hidden_gems"]);
      assert.ok((await report("viewer")).status >= 500);
      assert.deepEqual(written(), []);
    });
  });
}
