/**
 * The small question a phone asks for the recommendation cards on its screen: may these stay?
 *
 * Asked every few seconds, so it must name what was withdrawn, must say "cannot tell" (503) and never "withdrawn" when a
 * rule could not be read, and must leave no receipt, impression or cache entry behind.
 *
 * Run: node --import tsx/esm --test src/test/cardsInViewRecheck.test.ts
 */
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import compassRouter from "../routes/compass.js";
import discoveryRouter from "../routes/discovery.js";
import { _clearTestClient, _setTestClient, _setTestServiceClient } from "../lib/http.js";
import { _setTestServiceClient as setLibServiceClient } from "../lib/supabase.js";
import { clearCompassProfileCache } from "../compass/CompassProfileService.js";
import { clearL1Cache } from "../compass/CompassCacheEngine.js";
import { invalidateFlagsCache } from "../compass/flags.js";

type Row = Record<string, any>;

const viewer = randomUUID();
const author = randomUUID();
const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const ids = { post: randomUUID(), event: randomUUID(), place: randomUUID(), gem: randomUUID() };
const cards = [`post/${ids.post}`, `event/${ids.event}`, `buddy/${author}`, `place/place:${ids.place}`, `hidden_gem/gem:${ids.gem}`];

let tables: Record<string, Row[]>;
let faults: Set<string>;
let writes: string[];

function database(): SupabaseClient {
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    const answer = (single: boolean) => {
      if (faults.has(table)) return { data: null, error: { message: "not readable" }, count: 0 };
      const rows = structuredClone((tables[table] ?? []).filter((row) => tests.every((test) => test(row))));
      return { data: single ? rows[0] ?? null : rows, error: null, count: rows.length };
    };
    const builder: any = new Proxy({}, {
      get(_target, name: string) {
        if (name === "then") return (done: any, failed: any) => Promise.resolve(answer(false)).then(done, failed);
        if (name === "maybeSingle" || name === "single") return async () => answer(true);
        if (name === "eq" || name === "is") return (column: string, value: unknown) => { tests.push((row) => row[column] === value); return builder; };
        if (name === "in") return (column: string, values: unknown[]) => { tests.push((row) => values.includes(row[column])); return builder; };
        if (["insert", "upsert", "update", "delete"].includes(name)) return () => { writes.push(`${name} ${table}`); return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  return {
    from,
    rpc: async (name: string) => { writes.push(`rpc ${name}`); return { data: [], error: null }; },
    auth: { getUser: async () => ({ data: { user: { id: viewer } }, error: null }) },
  } as unknown as SupabaseClient;
}

async function get(router: unknown, path: string, params: Row, query: Row): Promise<{ status: number; body: Row }> {
  const layers = (router as { stack: Array<{ route?: { path: string; methods: Row; stack: Array<{ handle: RequestHandler }> } }> }).stack;
  const route = layers.find((layer) => layer.route?.path === path && layer.route.methods.get)?.route;
  assert.ok(route, `handler for ${path}`);
  const req = {
    method: "GET", path, params, query, headers: { authorization: "Bearer recheck-token" },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as Request;
  let status = 200;
  let body: Row | undefined;
  const res = {
    headersSent: false, locals: {},
    set() { return res; }, setHeader() { return res; }, vary() { return res; }, status(code: number) { status = code; return res; },
    json(value: Row) { body = value; return res; },
  } as unknown as Response;
  await route.stack.at(-1)!.handle(req, res, (error?: unknown) => { throw error ?? new Error("unexpected next()"); });
  assert.ok(body, "an answer");
  return { status, body };
}

const compass = (check: string) => get(compassRouter, "/compass/feed/section/:section", { section: "for_you" }, { check });
const community = (asked: string) => get(discoveryRouter, "/discovery/community", {}, { city: "Lisbon", ids: asked });

beforeEach(() => {
  faults = new Set();
  writes = [];
  tables = {
    profiles: [
      { id: viewer, account_status: "active", user_account_states: [] },
      { id: author, account_status: "active", is_private: false, user_account_states: [] },
    ],
    feature_flags: [
      { flag: "COMPASS_ENABLED", enabled: true }, { flag: "COMPASS_FEED_ENABLED", enabled: true },
      { flag: "COMPASS_FALLBACK_MODE_ENABLED", enabled: false },
    ],
    posts: [{ id: ids.post, author_id: author, status: "active", visibility: "public", post_status: "published" }],
    events: [{ id: ids.event, host_id: author, state: "open", visibility: "public", starts_at: soon() }],
    rent_buddy_profiles: [{ user_id: author, status: "active", admin_status: "active", risk_hold: false }],
    discovery_places: [{ id: ids.place, name: "Cafe", category: "food", place_type: "cafe", tag: null, submitted_by: author, status: "active",
      profiles: { account_status: "active", user_account_states: [] } }],
    hidden_gems: [{ id: ids.gem, submitted_by: author, status: "active", sensitivity_level: "public", visibility: "public", moderation_status: "approved" }],
  };
  clearL1Cache(); clearCompassProfileCache(); invalidateFlagsCache();
  const db = database();
  _setTestClient(db, true);
  setLibServiceClient(db as any);
  mock.method(globalThis, "fetch", async () => { throw new Error("no network in this test"); });
});

afterEach(() => {
  mock.restoreAll();
  _clearTestClient(); _setTestServiceClient(null); setLibServiceClient(null);
  clearL1Cache(); clearCompassProfileCache(); invalidateFlagsCache();
});

describe("Compass cards in view", () => {
  it("keeps every current card, in the order asked, and leaves nothing behind", async () => {
    const { status, body } = await compass(cards.join(","));
    assert.equal(status, 200);
    assert.deepEqual(body, { section: "for_you", still: cards });
    assert.deepEqual(writes, [], "no receipt, impression or cache entry");
  });

  const withdrawals: Array<[string, string, () => void]> = [
    ["a deleted post", cards[0]!, () => { tables.posts = []; }],
    ["a post made private", cards[0]!, () => { tables.posts![0]!.visibility = "private"; }],
    ["a post of an account that became private", cards[0]!, () => { tables.profiles![1]!.is_private = true; }],
    ["a cancelled event", cards[1]!, () => { tables.events![0]!.state = "cancelled"; }],
    ["an event that began", cards[1]!, () => { tables.events![0]!.starts_at = new Date(Date.now() - 1_000).toISOString(); }],
    ["a stopped Buddy offer", cards[2]!, () => { tables.rent_buddy_profiles![0]!.risk_hold = true; }],
    ["a removed place", cards[3]!, () => { tables.discovery_places![0]!.status = "hidden"; }],
    ["a gem that became sensitive", cards[4]!, () => { tables.hidden_gems![0]!.sensitivity_level = "protected"; }],
    ["a card the viewer hid on another device", cards[3]!, () => {
      tables.compass_user_preferences = [{ user_id: viewer, ignored_item_ids: [`place:${ids.place}`] }]; }],
  ];
  for (const [name, card, withdraw] of withdrawals) {
    it(`leaves out ${name}, and only that`, async () => {
      withdraw();
      const { status, body } = await compass(cards.join(","));
      assert.equal(status, 200);
      assert.deepEqual(body.still, cards.filter((one) => one !== card));
    });
  }

  it("leaves out everything of somebody who blocked the viewer", async () => {
    tables.blocks = [{ blocker_id: author, blocked_id: viewer }];
    assert.deepEqual((await compass(cards.join(","))).body.still, []);
  });

  for (const table of ["posts", "events", "rent_buddy_profiles", "discovery_places", "hidden_gems", "blocks", "compass_user_preferences"]) {
    it(`says that it cannot tell when ${table} is not readable`, async () => {
      faults.add(table);
      const { status, body } = await compass(cards.join(","));
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
    });
  }

  it("refuses what is not a short list of cards", async () => {
    for (const asked of ["", "post/not-an-id", `place/${ids.place}`, `trip/${ids.post}`,
      Array.from({ length: 41 }, () => `post/${randomUUID()}`).join(",")]) {
      assert.equal((await compass(asked)).status, 400, asked.slice(0, 40));
    }
  });
});

describe("community cards in view on Discovery", () => {
  const other = randomUUID();

  it("names the places that may stay and leaves nothing behind", async () => {
    const { status, body } = await community(`${ids.place},${other}`);
    assert.equal(status, 200);
    assert.deepEqual(body, { city: "Lisbon", still: [ids.place] });
    assert.deepEqual(writes, []);
  });

  const withdrawals: Array<[string, () => void]> = [
    ["a removed place", () => { tables.discovery_places![0]!.status = "hidden"; }],
    ["a place of somebody the viewer blocked", () => { tables.blocks = [{ blocker_id: viewer, blocked_id: author }]; }],
    ["a place of a closed account", () => { tables.discovery_places![0]!.profiles.account_status = "deleted"; }],
  ];
  for (const [name, withdraw] of withdrawals) {
    it(`leaves out ${name}`, async () => {
      withdraw();
      const { status, body } = await community(ids.place);
      assert.equal(status, 200);
      assert.deepEqual(body.still, []);
    });
  }

  for (const table of ["discovery_places", "blocks", "compass_user_preferences"]) {
    it(`says that it cannot tell when ${table} is not readable`, async () => {
      faults.add(table);
      const { status, body } = await community(ids.place);
      assert.equal(status, 503);
      assert.equal(body.still, undefined);
    });
  }

  it("refuses what is not a short list of ids", async () => {
    for (const asked of ["", "osm-1", Array.from({ length: 41 }, () => randomUUID()).join(",")]) {
      assert.equal((await community(asked)).status, 400, asked.slice(0, 40));
    }
  });
});
