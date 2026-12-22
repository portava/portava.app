import { after, before, beforeEach, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import router from "../routes/roamOutings.js";

const viewer = "de530000-0000-4000-8000-000000000001";
const place = "de530000-0000-4000-8000-000000000002";
const selection = { opened: true, city: " Lisbon ", party: 2, placeId: place };
const calls: unknown[] = [];
const app = express();
app.use(express.json());
app.use("/api", router);
const server = createServer(app);
let base: string;
before(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}/api/roam/`;
});
after(() => { _clearTestClient(); server.close(); });
beforeEach(() => {
  calls.length = 0;
  _setTestClient({
    auth: { getUser: async () => ({ data: { user: { id: viewer } }, error: null }) },
    from(table: string) {
      return {
        select() { return this; }, eq() { return this; },
        maybeSingle: async () => ({ data: table === "feature_flags" ? { enabled: true } : null, error: null }),
      };
    },
    async rpc(name: string, args: unknown) {
      calls.push({ name, args });
      return { data: { cards: [] }, error: null };
    },
  }, true);
});
function send(body: unknown, route = "upcoming-plans", signedIn = true) {
  return fetch(base + route, { method: "POST", body: JSON.stringify(body), headers: {
    "Content-Type": "application/json", ...(signedIn && { Authorization: "Bearer upcoming-test" }),
  } });
}

it("separates scheduled and running plans and binds the authenticated viewer", async () => {
  const response = await send(selection);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { cards: [] });
  assert.equal((await send(selection, "live-plans")).status, 200);
  const args = { actor: viewer, city_key: "Lisbon", qty: 2, place_key: place };
  assert.deepEqual(calls, [
    { name: "roam_upcoming_panel", args },
    { name: "roam_ranked_city_panel", args: { ...args, prefer_available: false } },
  ]);
});

it("requires sign-in and a deliberate, valid selection before issuing any card", async () => {
  assert.equal((await send(selection, "upcoming-plans", false)).status, 401);
  for (const change of [{ opened: false }, { actor: place }, { party: 0 }, { party: 2.5 }, { city: " " }, { preferAvailable: true }]) {
    assert.equal((await send({ ...selection, ...change })).status, 400);
  }
  assert.deepEqual(calls, []);
});

it("keeps calendar reads and changes private to the signed-in traveler", async () => {
  const save = { action: "save", outing: place };
  assert.equal((await send(save, "calendar", false)).status, 401);
  for (const body of [{ ...save, actor: place }, { ...save, confirmed: true }, { action: "list", outing: place }, { action: "remove" }])
    assert.equal((await send(body, "calendar")).status, 400);
  for (const action of ["save", "list", "remove"]) {
    const response = await send(action === "list" ? { action } : { ...save, action }, "calendar");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.deepEqual(calls, ["save","list","remove"].map(op => ({
    name: "roam_calendar", args: { actor: viewer, op, outing: op === "list" ? null : place },
  })));
});
