/**
 * The pages of a whole Trail name its people only as each of them allows. The
 * database functions answer with everybody's real name.
 *
 * Run: node --import tsx/esm --test src/test/trailPersonNames.test.ts
 */
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { wholeTrailReviews } from "../lib/masterRanking/wholeTrail.js";
import { makeRulesDb } from "./helpers/fakeTrailRulesDb.js";

const uid = (n: number) => `af000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ME = uid(1), OPEN = uid(2), HIDDEN = uid(3), NAMELESS = uid(4), TRIP = uid(5), REVIEW = uid(6), SESSION = uid(7);
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME, session_id: SESSION })).toString("base64url")}.s`;
const REAL = { [ME]: "Mia Real", [OPEN]: "Oda Real", [HIDDEN]: "Hana Real", [NAMELESS]: "Nils Real" };
const everybody = () => Object.entries(REAL).map(([id, name]) => ({ id, name }));
const SHOWN = [{ id: ME, name: "Mia Real" }, { id: OPEN, name: "Oda Real" }, { id: HIDDEN, name: "@hana" }, { id: NAMELESS, name: null }];

const answers: Record<string, () => unknown> = {
  trail_review_detail: () => ({ request: REVIEW, members: everybody(), stops: [{ stop: uid(9), name: "Museum" }], allocation_editor: { allocations: null, payers: everybody().map((one) => ({ ...one, approved: true })) } }),
  trail_review_choices: () => ({ choices: [{ title: "Old town", members: everybody(), previous: { payers: [HIDDEN] } }], truncated: false }),
  trail_review_action: () => ({ request: REVIEW, members: everybody() }),
};
let server: http.Server, base = "", tables: Record<string, any[]>, unreadable = "";
before(async () => {
  tables = {
    profiles: [[ME, "mia"], [OPEN, "oda"], [HIDDEN, "hana"], [NAMELESS, null]].map(([id, handle]) => ({ id, handle, username: null, account_status: "active" })),
    profile_privacy_settings: [{ user_id: OPEN, show_real_name: true }, { user_id: HIDDEN, show_real_name: false }],
  };
  const db = makeRulesDb(tables, { rpc: Object.fromEntries(Object.entries(answers).map(([fn, answer]) => [fn, () => ({ data: answer(), error: null })])) }) as any;
  const from = db.from.bind(db);
  db.from = (table: string) => { if (table === unreadable) throw new Error("synthetic: unreadable"); return from(table); };
  db.auth = { getUser: async () => ({ data: { user: { id: ME } }, error: null }) };
  _setTestClient(db, true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/trips/:tripId/trail-reviews", wholeTrailReviews);
  server = app.listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/trips/${TRIP}/trail-reviews`;
});
after(async () => { _clearTestClient(); await new Promise((done) => server.close(done)); });

async function ask(path: string, body?: object) {
  const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  for (const id of [HIDDEN, NAMELESS]) assert.ok(!text.includes(REAL[id]!), `${REAL[id]} is not shown by that person`);
  return JSON.parse(text);
}

it("a review names who shows it, and everybody else by their handle", async () => {
  const review = await ask(`/${REVIEW}`);
  assert.deepEqual(review.members, SHOWN);
  assert.deepEqual(review.allocation_editor.payers, SHOWN.map((one) => ({ ...one, approved: true })));
  assert.deepEqual(review.stops, [{ stop: uid(9), name: "Museum" }]);
});

it("so do the people to choose from, and the answer to a decision", async () => {
  const { choices } = await ask("/choices");
  assert.deepEqual([choices[0].title, choices[0].members, choices[0].previous.payers], ["Old town", SHOWN, [HIDDEN]]);
  assert.deepEqual((await ask(`/${REVIEW}/responses`, { action: "withdraw", version: uid(8), expected: 0 })).members, SHOWN);
});

it("nobody's name is shown while it cannot be read who shows it", async () => {
  unreadable = "profile_privacy_settings";
  try {
    assert.deepEqual((await ask(`/${REVIEW}`)).members, [SHOWN[0], { id: OPEN, name: "@oda" }, SHOWN[2], SHOWN[3]]);
  } finally { unreadable = ""; }
});
