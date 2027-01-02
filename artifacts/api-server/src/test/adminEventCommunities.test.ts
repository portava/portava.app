/**
 * POST /admin/event-signals/community-assignments: only an administrator assigns a person to a local community (owner, 27 Dec
 * 2026). Over loopback HTTP with a fake database: who gets through, what has to be said, and what each answer of the function
 * becomes. The function itself, its rights and its record are proven in db/eventCommunityAssignment.db.test.ts.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _clearTestClient, _setTestClient } from "../lib/http.js";
import adminEventCommunitiesRouter from "../routes/adminEventCommunities.js";
import { makeRulesDb } from "./helpers/fakeTrailRulesDb.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = id(1), USER = id(2), CLOSED = id(3), PERSON = id(4);
const PATH = "/admin/event-signals/community-assignments";
const BODY = { command: id(10), person: PERSON, community: id(20), qualified: true, reason: "Lives here, checked by phone" };

const app = express();
app.use(express.json());
app.use(adminEventCommunitiesRouter);
const server = http.createServer(app);
let base = "";

describe("assigning a person to a local community", () => {
  before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(server.address() as { port: number }).port}`; });
  after(() => { server.close(); _clearTestClient(); });

  async function post(as: string | null, body: unknown, answer: { data: unknown; error: unknown } = { data: "assigned", error: null }) {
    const db = makeRulesDb({ profiles: [
      { id: ADMIN, role: "admin", account_status: "active" }, { id: USER, role: "user", account_status: "active" }, { id: CLOSED, role: "admin", account_status: "deactivated" },
    ] }, { rpc: { assign_event_menu_community: () => answer } });
    _setTestClient(db as any, true);
    const res = await fetch(base + PATH, { method: "POST", headers: { "content-type": "application/json", ...(as && { authorization: `Bearer ${as}` }) }, body: JSON.stringify(body) });
    const asked = db.writes.filter((w: { op: string }) => w.op === "rpc").map((w: { table: string; rows: unknown }) => [w.table, w.rows]);
    return { status: res.status, body: await res.json() as Record<string, any>, cache: res.headers.get("cache-control"), asked };
  }

  it("without a sign-in, as a traveler, or as an administrator whose account is closed, nothing is asked", async () => {
    for (const [who, status] of [[null, 401], [USER, 403], [CLOSED, 403]] as const) {
      const r = await post(who, BODY);
      assert.deepEqual([r.status, r.asked], [status, []], String(who));
    }
  });

  it("an administrator assigns one person, in their own name", async () => {
    const r = await post(ADMIN, BODY);
    assert.deepEqual([r.status, r.cache], [201, "private, no-store"]);
    assert.deepEqual(r.body, { assigned: true, replayed: false, person: PERSON, community: BODY.community, qualified: true,
      note: "What this person does on event lists they get from now on counts for event trends. The community cannot be changed later. To stop the counting, send the same community with qualified false." });
    assert.deepEqual(r.asked, [["assign_event_menu_community", { p_actor: ADMIN, p_command: BODY.command, p_person: PERSON, p_community: BODY.community, p_qualified: true, p_reason: BODY.reason }]]);
    const off = await post(ADMIN, { ...BODY, qualified: false });
    assert.equal(off.body.note, "What this person does on event lists does not count for event trends. The community cannot be changed later. To count them, send the same community with qualified true.");
  });

  it("nothing is filled in: whatever is missing or unknown is refused before the database is asked", async () => {
    const without = (key: keyof typeof BODY) => { const { [key]: _, ...rest } = BODY; return rest; };
    for (const body of [without("command"), without("person"), without("community"), without("qualified"), without("reason"), { ...BODY, reason: "    " }, { ...BODY, reason: "x".repeat(501) },
      { ...BODY, qualified: "true" }, { ...BODY, person: [PERSON, USER] }, { ...BODY, community: "Lisbon" }, { ...BODY, actor: USER }, [BODY], {}]) {
      const r = await post(ADMIN, body);
      assert.deepEqual([r.status, r.asked], [400, []], JSON.stringify(body)?.slice(0, 120));
    }
  });

  it("each answer of the database is passed on for what it is", async () => {
    for (const [answer, status, said] of [
      ["replayed", 200, /carried out before\. Nothing was written now/], ["conflict", 409, /already belongs to another community, or .* used for something else\. Nothing was changed/],
      ["not_found", 404, /no active account/i], ["forbidden", 403, /./], ["invalid", 400, /./],
    ] as const) {
      const r = await post(ADMIN, BODY, { data: answer, error: null });
      assert.equal(r.status, status, answer);
      assert.match(String(r.body.message ?? r.body.note), said, answer);
      assert.equal(r.cache, "private, no-store");
    }
    assert.equal((await post(ADMIN, BODY, { data: "replayed", error: null })).body.replayed, true);
  });

  it("a database that does not answer, or answers something else, is never reported as done", async () => {
    for (const answer of [{ data: null, error: { code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." } }, { data: null, error: null }, { data: "perhaps", error: null }]) {
      const r = await post(ADMIN, BODY, answer);
      assert.deepEqual([r.status, r.body.assigned], [503, undefined]);
      assert.match(String(r.body.message), /same request again/);
    }
  });
});
