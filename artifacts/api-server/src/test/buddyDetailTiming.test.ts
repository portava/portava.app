import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { _setTestServiceClient } from "../lib/supabase.js";
import router from "../routes/rentABuddy.js";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const owner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function openPage(enabled: boolean) {
  const seen = new Set<string>();
  const reviews = latch();
  const profile = latch();
  function from(table: string) {
    seen.add(table);
    if (table === "profiles") profile.resolve();
    const read = async () => {
      if (table === "feature_flags") return { data: { enabled } };
      if (table === "rent_buddy_profiles") return { data: { id, user_id: owner, status: "active", admin_status: "active", risk_hold: false } };
      if (table === "rent_buddy_availability") return { data: [{ buddy_id: id, notes: "For my own calendar only" }] };
      if (table === "rent_buddy_reviews") {
        await reviews.promise;
        return { data: [{ id: "public", reviewee_id: owner, body: "A good walk", private_admin_note: "Internal" }] };
      }
      return { data: [] };
    };
    const query: any = new Proxy({}, {
      get: (_target, key) => key === "then" ? (yes: any, no: any) => read().then(yes, no) : () => query,
    });
    return query;
  }
  _setTestServiceClient({ from, rpc: async () => ({ data: null }) } as any);
  const server = express().use(router).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const response = fetch("http://127.0.0.1:" + address.port + "/rent-a-buddy/buddies/" + id);
  return { response, seen, profile, reviews, async close() {
    reviews.resolve();
    await response.catch(() => {});
    server.close();
    _setTestServiceClient(null);
  }};
}

test("profile work starts before slow reviews finish and the public page omits private notes", async () => {
  const page = await openPage(true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 3000); });
    assert.equal(await Promise.race([page.profile.promise.then(() => true), timeout]), true, "profile read queued behind reviews");
    page.reviews.resolve();
    const response = await page.response;
    assert.equal(response.status, 200);
    const result = await response.json() as any;
    assert.equal(result.buddy.id, id);
    assert.equal(result.availability[0].notes, null);
    assert.equal(result.reviews[0].body, "A good walk");
    assert.equal(result.reviews[0].private_admin_note, undefined);
    assert.equal(result.savedByMe, false);
    assert.equal(page.seen.has("rent_buddy_saved"), false);
  } finally {
    clearTimeout(timer);
    await page.close();
  }
});

test("the marketplace switch stops the profile and all its detail reads", async () => {
  const page = await openPage(false);
  try {
    page.reviews.resolve();
    assert.equal((await page.response).status, 403);
    assert.deepEqual([...page.seen], ["feature_flags"]);
  } finally { await page.close(); }
});
