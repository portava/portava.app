import { memoryTagRpcFixture } from "./helpers/memoryTagRpcFixture.js";
import { memoryEditFixture } from './helpers/memoryEditFixture.js';
import { makeKernelRpc } from './memoryCommandKernelFake.js';
import { memoryItemWriterFake } from "./helpers/memoryItemWriterFake.js";
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import memoriesRouter from "../routes/memories.js";
import { logger } from "../lib/logger.js"; import { orPredicate } from "./helpers/postgrestOrFilter.js"; // census-telegraph T220: a real `.or()` (the shared block readers narrow inside one)
import { asHistoricalMemoryPayload } from "../services/memory/historicalTruth.js"; import { memoryItemMediaUrlAccepted, MEMORY_MEDIA_URL_REFUSAL } from "../services/memory/memoryMediaOrigin.js"; import { configuredStorageOrigin } from "../lib/mediaUrl.js";

/**
 * Backend tests for the Memory System API.
 * Uses the same fake-client + node:http pattern as other test files.
 *
 * Identities:
 *   "owner-tok"   -> user owner-1   (memory owner)
 *   "friend-tok"  -> user friend-1  (mutual follow / friends_only access)
 *   "stranger-tok"-> user stranger-1 (no relation)
 *   "bad-tok"     -> invalid (auth.getUser fails)
 */

const MEM_ID      = "11111111-1111-1111-1111-111111111111";
const TRIP_ID     = "22222222-2222-2222-2222-222222222222";
const ITEM_ID     = "33333333-3333-3333-3333-333333333333";
const USER_ID     = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const FRIEND_ID   = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const STRANGER_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";

// ── Fake client ───────────────────────────────────────────────────────────────

interface FakeRow { [k: string]: any }

interface FakeState {
  memories:      FakeRow[];
  memory_items:  FakeRow[];
  memory_tags:   FakeRow[];
  memory_likes:  FakeRow[];
  memory_saves:  FakeRow[];
  user_follows:  FakeRow[];
  trips:         FakeRow[];
  trip_members:  FakeRow[];
  profiles:      FakeRow[];
  blocks:        FakeRow[];
  feature_flags: FakeRow[];
  notifications: FakeRow[];
}

function baseState(): FakeState {
  return {
    memories: [
      {
        id: MEM_ID, owner_id: USER_ID, title: "Tokyo 2024", caption: "Great trip",
        visibility: "public", allowed_user_ids: [], hidden_user_ids: [],
        trip_id: TRIP_ID, event_id: null, place_id: null,
        starts_at: null, ends_at: null, state: "published",
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      },
    ],
    memory_items: [
      {
        id: ITEM_ID, memory_id: MEM_ID,
        media_url: "https://example.com/photo.jpg", media_type: "image/jpeg",
        caption: null, position: 0, created_at: new Date().toISOString(),
      },
    ],
    memory_tags:  [],
    memory_likes: [],
    memory_saves: [],
    user_follows: [
      { follower_id: USER_ID,   following_id: FRIEND_ID },
      { follower_id: FRIEND_ID, following_id: USER_ID   },
    ],
    trips: [
      {
        id: TRIP_ID, owner_id: USER_ID, title: "Tokyo adventure",
        destination_city: "Tokyo", destination_country: "Japan",
        start_date: "2024-01-01", end_date: "2024-01-14", status: "completed",
      },
    ],
    trip_members: [
      { trip_id: TRIP_ID, user_id: USER_ID,    role: "owner"  },
      { trip_id: TRIP_ID, user_id: FRIEND_ID,  role: "member" },
    ],
    profiles: [
      { id: USER_ID,    name: "Alice", handle: "alice",   tag_permission: "anyone", avatar_url: null },
      { id: FRIEND_ID, name: "Bob",   handle: "bob",     tag_permission: "anyone", avatar_url: null },
    ],
    blocks:        [],
    feature_flags: [{ flag: "memories_enabled", enabled: true }],
    notifications: [],
  };
}

function makeClient(state: FakeState) {
  const editRpc = makeKernelRpc({ tables: state as unknown as Record<string, any[]>, rpcCalls: [], failOn: new Set(), absent: false });
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingUpsert: any = null;
    let pendingDelete = false;
    let countMode = false;

    // PostgREST returns the AFFECTED ROWS from a write when the caller chains
    // .select() (supabase-js sends Prefer: return=representation for it), and
    // returns nothing when it does not. The fake modelled only the second half:
    // `.delete().select("id")` came back as `data: []`, which is the signature
    // of a delete that matched NOTHING. Routes that check the row count to tell
    // "removed" from "matched nothing" would have been forced to weaken
    // themselves to satisfy the double, so the double is fixed instead.
    let selectedAfterWrite = false;

    const builder: any = {
      select(_cols?: string, opts?: any) {
        if (opts?.count === "exact" && opts?.head) countMode = true;
        if (pendingInsert || pendingUpdate || pendingUpsert || pendingDelete) selectedAfterWrite = true;
        return builder;
      },
      insert(row: any) { pendingInsert = row; return builder; },
      update(patch: any) { pendingUpdate = patch; return builder; },
      upsert(row: any) { pendingUpsert = row; return builder; },
      delete() { pendingDelete = true; return builder; },
      eq(col: string, val: any)  { filters.push((r) => r[col] === val); return builder; },
      neq(col: string, val: any) { filters.push((r) => r[col] !== val); return builder; }, contains(col: string, vals: any[]) { filters.push((r) => Array.isArray(r[col]) && vals.every((v) => r[col].includes(v))); return builder; },
      in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return builder; }, or(expr: string) { filters.push(orPredicate(expr)); return builder; },
      lt(col: string, val: any)  { filters.push((r) => r[col] < val); return builder; },
      gt(col: string, val: any)  { filters.push((r) => r[col] > val); return builder; },
      // PostgREST negations used by the discovery feed's pre-filters:
      //   .not("hidden_user_ids", "cs", "{uuid}")  — array does NOT contain
      //   .not("owner_id", "in", "(a,b)")          — value NOT in list
      not(col: string, op: string, val: any) {
        if (op === "cs") {
          const wanted = String(val).replace(/^\{|\}$/g, "").split(",").filter(Boolean);
          filters.push((r) => {
            const arr: any[] = r[col] ?? [];
            return !wanted.some((w) => arr.includes(w));
          });
        } else if (op === "in") {
          // PostgREST accepts quoted and bare list members; strip either.
          const list = String(val).replace(/^\(|\)$/g, "").split(",")
            .map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
          filters.push((r) => !list.includes(r[col]));
        } else {
          filters.push((r) => r[col] !== val);
        }
        return builder;
      },
      order()  { return builder; },
      limit()  { return builder; },
      maybeSingle() { return resolveSingle(true); },
      single()      { return resolveSingle(false); },
      then(onF: any, onR: any) { return resolveList().then(onF, onR); },
    };

    function rows(): FakeRow[] {
      const src: FakeRow[] = (state as any)[table] ?? [];
      return src.filter((r) => filters.every((f) => f(r)));
    }

    async function resolveSingle(maybe: boolean) {
      if (pendingInsert) {
        const arr = (state as any)[table];
        const row = { id: `new-${table}-${Date.now()}`, ...pendingInsert };
        if (arr) arr.push(row);
        return { data: row, error: null, count: null };
      }
      if (pendingUpdate) {
        const matched = rows();
        if (matched.length > 0) Object.assign(matched[0], pendingUpdate);
        const row = matched[0] ?? null;
        return { data: row, error: null, count: null };
      }
      if (pendingUpsert) {
        const arr: FakeRow[] = (state as any)[table] ?? [];
        const row = { id: `new-${table}-${Date.now()}`, ...pendingUpsert };
        arr.push(row);
        return { data: row, error: null, count: null };
      }
      if (pendingDelete) {
        const arr: FakeRow[] = (state as any)[table] ?? [];
        const gone = arr.filter((r) => filters.every((f) => f(r)));
        (state as any)[table] = arr.filter((r) => !filters.every((f) => f(r)));
        return { data: selectedAfterWrite ? (gone[0] ?? null) : null, error: null, count: null };
      }
      const matched = rows();
      if (countMode) return { data: null, error: null, count: matched.length };
      if (maybe) return { data: matched[0] ?? null, error: null, count: null };
      return { data: matched[0] ?? null, error: null, count: null };
    }

    async function resolveList() {
      if (pendingInsert) {
        const arr = (state as any)[table];
        const insRows = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = insRows.map((r: any) => ({ id: `new-${table}-${Date.now()}`, ...r }));
        if (arr) inserted.forEach((r: any) => arr.push(r));
        return { data: inserted, error: null, count: inserted.length };
      }
      if (pendingUpdate) {
        const matched = rows();
        matched.forEach((r) => Object.assign(r, pendingUpdate));
        return { data: matched, error: null, count: matched.length };
      }
      if (pendingDelete) {
        const arr: FakeRow[] = (state as any)[table] ?? [];
        const gone = arr.filter((r) => filters.every((f) => f(r)));
        (state as any)[table] = arr.filter((r) => !filters.every((f) => f(r)));
        // With .select() PostgREST returns the deleted rows; without it, nothing.
        return { data: selectedAfterWrite ? gone : null, error: null, count: gone.length };
      }
      const matched = rows();
      if (countMode) return { data: null, error: null, count: matched.length };
      return { data: matched, error: null, count: matched.length };
    }

    return builder;
  }

  return {
    from,
    rpc: async(name:string,args:unknown)=> name === 'memory_field_edits_ready' || name === 'memory_kernel_execute' ? editRpc(name,args) : /^memory_(tag_|invite_participants$)/.test(name) ? memoryTagRpcFixture(from)(name, args as Record<string, any>) : (await memoryItemWriterFake({from},name,args))??{data:null,error:{message:'rpc not modelled'}},
    auth: {
      getUser: async (token: string) => {
        const map: Record<string, { id: string }> = {
          "owner-tok":   { id: USER_ID    },
          "friend-tok":  { id: FRIEND_ID  },
          "stranger-tok":{ id: STRANGER_ID },
        };
        const u = map[token];
        if (!u) return { data: { user: null }, error: { message: "invalid" } };
        return { data: { user: u }, error: null };
      },
    },
  };
}

// ── Test app ──────────────────────────────────────────────────────────────────

async function startApp(state: FakeState) {
  const client = makeClient(state);
  _setTestClient(client as any, true);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", memoriesRouter);

  return new Promise<{ baseUrl: string; state: FakeState; close: () => Promise<void> }>((resolve, reject) => {
    const srv = http.createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        state,
        close: () => new Promise<void>((res, rej) => {
          srv.closeAllConnections();
          srv.close((e) => (e ? rej(e) : res()));
        }),
      });
    });
    srv.on("error", reject);
  });
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function auth(tok: string) { return `Bearer ${tok}`; }

async function get(base: string, path: string, tok?: string) {
  const hdrs: Record<string, string> = { connection: "close" };
  if (tok) hdrs["Authorization"] = tok;
  const res = await fetch(`${base}${path}`, { headers: hdrs });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function post(base: string, path: string, tok?: string, body?: unknown) {
  const hdrs: Record<string, string> = { "Content-Type": "application/json", connection: "close" };
  if (tok) hdrs["Authorization"] = tok;
  const res = await fetch(`${base}${path}`, { method: "POST", headers: hdrs, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function patch(base: string, path: string, tok?: string, body?: unknown) {
  const hdrs: Record<string, string> = { "Content-Type": "application/json", connection: "close" };
  if (tok) hdrs["Authorization"] = tok;
  const res = await fetch(`${base}${path}`, { method: "PATCH", headers: hdrs, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function del(base: string, path: string, tok?: string) {
  const hdrs: Record<string, string> = { connection: "close" };
  if (tok) hdrs["Authorization"] = tok;
  const res = await fetch(`${base}${path}`, { method: "DELETE", headers: hdrs });
  return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /api/memories/:id", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns 200 with memory for public memory + valid user", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      assert.equal(status, 200);
      assert.ok(body?.memory?.id === MEM_ID);
    } finally { await app.close(); }
  });

  it("returns 200 for public memory by stranger", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      assert.equal(status, 200);
    } finally { await app.close(); }
  });

  it("returns 404 for only_me memory viewed by stranger", async () => {
    const state = baseState();
    state.memories[0].visibility = "only_me";
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });

  it("returns 200 for only_me memory viewed by owner", async () => {
    const state = baseState();
    state.memories[0].visibility = "only_me";
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      assert.equal(status, 200);
    } finally { await app.close(); }
  });

  it("returns 400 for invalid uuid", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, `/api/memories/not-a-uuid`, auth("owner-tok"));
      assert.equal(status, 400);
    } finally { await app.close(); }
  });

  it("denies a hidden viewer even for a friends_only memory (audit MEM·M1)", async () => {
    const state = baseState();
    state.memories[0].visibility = "friends_only";
    state.memories[0].hidden_user_ids = [FRIEND_ID]; // owner hid this mutual follower
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("friend-tok"));
      assert.equal(status, 404, "a hidden friend must not read a friends_only memory");
    } finally { await app.close(); }
  });

  it("still allows a non-hidden friend to read a friends_only memory (positive control)", async () => {
    const state = baseState();
    state.memories[0].visibility = "friends_only";
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("friend-tok"));
      assert.equal(status, 200);
    } finally { await app.close(); }
  });

  it("never exposes the owner's allow/hide lists to a non-owner viewer (audit MEM·M2)", async () => {
    const state = baseState();
    // A public memory the owner has hidden from a specific user.
    state.memories[0].hidden_user_ids = ["99999999-9999-4999-8999-000000000001"];
    state.memories[0].allowed_user_ids = ["88888888-8888-4888-8888-000000000002"];
    const app = await startApp(state);
    try {
      // Owner sees their own audience lists.
      const owner = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      assert.equal(owner.status, 200);
      assert.deepEqual(owner.body.memory.hiddenUserIds, ["99999999-9999-4999-8999-000000000001"]);
      assert.deepEqual(owner.body.memory.allowedUserIds, ["88888888-8888-4888-8888-000000000002"]);

      // A stranger reading the same public memory must NOT learn who was hidden.
      const stranger = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      assert.equal(stranger.status, 200);
      assert.equal(stranger.body.memory.hiddenUserIds, undefined, "hidden list must not leak to a non-owner");
      assert.equal(stranger.body.memory.allowedUserIds, undefined, "allow list must not leak to a non-owner");
    } finally { await app.close(); }
  });
});

describe("POST /api/memories", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, "/api/memories");
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("creates a memory", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await post(app.baseUrl, "/api/memories", auth("owner-tok"), {
        title: "New memory", caption: "A caption", visibility: "public",
      });
      assert.equal(status, 201);
      assert.ok(body?.memory?.title === "New memory");
    } finally { await app.close(); }
  });

  it("rejects invalid visibility", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, "/api/memories", auth("owner-tok"), {
        visibility: "everyone",
      });
      assert.equal(status, 400);
    } finally { await app.close(); }
  });
});

describe("PATCH /api/memories/:id", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, undefined, { title: "X" });
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns 403 for non-owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"), { title: "X" });
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("updates title for owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"), memoryEditFixture(app.state.memories[0], { title: "Updated title" }));
      assert.equal(status, 200);
      assert.ok(body?.memory?.title === "Updated title");
    } finally { await app.close(); }
  });

  it("returns 400 for empty patch", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"), {});
      assert.equal(status, 400);
      const onlyBase = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"), { expected: { state: "published" } });
      assert.equal(onlyBase.status, 400);
    } finally { await app.close(); }
  });
});

describe("DELETE /api/memories/:id", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns 403 for non-owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("soft-deletes for owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      assert.equal(status, 204);
      assert.equal(app.state.memories[0].state, "deleted");
    } finally { await app.close(); }
  });
});

describe("POST /api/memories/:id/like", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, `/api/memories/${MEM_ID}/like`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("likes a public memory", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await post(app.baseUrl, `/api/memories/${MEM_ID}/like`, auth("friend-tok"));
      assert.equal(status, 200);
      assert.equal(body?.likedByMe, true);
    } finally { await app.close(); }
  });

  it("returns 404 for only_me memory liked by stranger", async () => {
    const state = baseState();
    state.memories[0].visibility = "only_me";
    const app = await startApp(state);
    try {
      const { status } = await post(app.baseUrl, `/api/memories/${MEM_ID}/like`, auth("stranger-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });
});

describe("DELETE /api/memories/:id/like", () => {
  it("returns 200 even if not liked", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}/like`, auth("owner-tok"));
      assert.equal(status, 200);
    } finally { await app.close(); }
  });
});

describe("POST /api/memories/:id/save", () => {
  it("saves a public memory", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await post(app.baseUrl, `/api/memories/${MEM_ID}/save`, auth("friend-tok"));
      assert.equal(status, 200);
      assert.equal(body?.savedByMe, true);
    } finally { await app.close(); }
  });
});

describe("DELETE /api/memories/:id/save", () => {
  it("unsaves a memory", async () => {
    const state = baseState();
    state.memory_saves.push({ memory_id: MEM_ID, user_id: FRIEND_ID, created_at: new Date().toISOString() });
    const app = await startApp(state);
    try {
      const { status, body } = await del(app.baseUrl, `/api/memories/${MEM_ID}/save`, auth("friend-tok"));
      assert.equal(status, 200);
      assert.equal(body?.savedByMe, false);
    } finally { await app.close(); }
  });
});

describe("POST /api/memories/:id/items", () => {
  it("returns 403 for non-owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("stranger-tok"), {
        mediaUrl: "https://example.com/x.jpg",
      });
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("adds item for owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("owner-tok"), {
        mediaUrl: "https://example.com/new.jpg", mediaType: "image/jpeg", position: 1,
      });
      assert.equal(status, 201);
      assert.ok(body?.item?.mediaUrl === "https://example.com/new.jpg");
    } finally { await app.close(); }
  });

  it("rejects invalid mediaUrl", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("owner-tok"), {
        mediaUrl: "not-a-url",
      });
      assert.equal(status, 400);
    } finally { await app.close(); }
  });
});

describe("DELETE /api/memories/:id/items/:itemId", () => {
  it("returns 403 for non-owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}/items/${ITEM_ID}`, auth("stranger-tok"));
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("removes item for owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await del(app.baseUrl, `/api/memories/${MEM_ID}/items/${ITEM_ID}`, auth("owner-tok"));
      assert.equal(status, 204);
    } finally { await app.close(); }
  });
});

describe("PATCH /api/memories/:id/tags/:userId — self-tag update", () => {
  it("returns 403 if trying to modify another user's tag", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { status } = await patch(app.baseUrl, `/api/memories/${MEM_ID}/tags/${FRIEND_ID}`, auth("owner-tok"), { action: "approve" });
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("allows user to approve their own tag", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { status, body } = await patch(app.baseUrl, `/api/memories/${MEM_ID}/tags/${FRIEND_ID}`, auth("friend-tok"), { action: "approve" });
      assert.equal(status, 200);
      assert.equal(body?.status, "approved");
    } finally { await app.close(); }
  });

  it("allows user to remove their own tag", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { status, body } = await patch(app.baseUrl, `/api/memories/${MEM_ID}/tags/${FRIEND_ID}`, auth("friend-tok"), { action: "remove" });
      assert.equal(status, 200);
      assert.equal(body?.status, "removed");
    } finally { await app.close(); }
  });
});

describe("POST /api/trips/:tripId/memory", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, `/api/trips/${TRIP_ID}/memory`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns 403 for non-owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await post(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("friend-tok"));
      assert.equal(status, 403);
    } finally { await app.close(); }
  });

  it("creates memory from trip for owner", async () => {
    const app = await startApp((() => { const st = baseState(); st.memories[0].trip_id = null; return st; })()); // FIXTURE CORRECTED 2026-10-03 (census-highlights-memories §AB, TM-HL-D1), assertions unchanged: baseState's MEM_ID is already this owner's live trip Memory, so unlink it to make this a create; the existing-Memory answer is pinned at the foot of this file
    try {
      const { status, body } = await post(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(status, 201);
      assert.ok(body?.memory?.tripId === TRIP_ID);
      assert.ok(body?.memory?.state === "draft");
      assert.ok(typeof body?.taggedCount === "number");
    } finally { await app.close(); }
  });

  it("returns 403 for non-completed trip", async () => {
    const state = baseState();
    state.trips[0].status = "planning";
    const app = await startApp(state);
    try {
      const { status } = await post(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(status, 403);
    } finally { await app.close(); }
  });
});

describe("GET /api/users/:userId/memories", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, `/api/users/${USER_ID}/memories`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns own memories for owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/users/${USER_ID}/memories`, auth("owner-tok"));
      assert.equal(status, 200);
      assert.ok(Array.isArray(body?.memories));
    } finally { await app.close(); }
  });

  it("returns public memories for stranger", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/users/${USER_ID}/memories`, auth("stranger-tok"));
      assert.equal(status, 200);
      assert.ok(Array.isArray(body?.memories));
    } finally { await app.close(); }
  });
});

describe("GET /api/memories (discovery)", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, "/api/memories");
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns only public memories", async () => {
    const state = baseState();
    state.memories.push({
      id: "44444444-4444-4444-4444-444444444444",
      owner_id: USER_ID, title: "Private mem", caption: null,
      visibility: "only_me", allowed_user_ids: [], hidden_user_ids: [],
      trip_id: null, event_id: null, place_id: null,
      starts_at: null, ends_at: null, state: "published",
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });
    const app = await startApp(state);
    try {
      const { status, body } = await get(app.baseUrl, "/api/memories", auth("stranger-tok"));
      assert.equal(status, 200);
      const ids = (body?.memories ?? []).map((m: any) => m.id);
      assert.ok(ids.includes(MEM_ID), "public memory should appear");
      assert.ok(!ids.includes("44444444-4444-4444-4444-444444444444"), "private memory should NOT appear");
    } finally { await app.close(); }
  });
});

// ── GET /api/trips/:tripId/memory ─────────────────────────────────────────────

describe("GET /api/trips/:tripId/memory", () => {
  it("returns 401 without auth", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`);
      assert.equal(status, 401);
    } finally { await app.close(); }
  });

  it("returns 400 for an invalid trip UUID", async () => {
    const app = await startApp(baseState());
    try {
      const { status } = await get(app.baseUrl, "/api/trips/not-a-uuid/memory", auth("owner-tok"));
      assert.equal(status, 400);
    } finally { await app.close(); }
  });

  it("returns 200 with memory for the trip owner", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(status, 200);
      assert.equal(body?.memory?.id, MEM_ID);
      assert.equal(body?.memory?.tripId, TRIP_ID);
    } finally { await app.close(); }
  });

  it("returns 200 for a non-owner when memory is public", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("stranger-tok"));
      assert.equal(status, 200);
      assert.equal(body?.memory?.id, MEM_ID);
    } finally { await app.close(); }
  });

  it("returns 404 for a blocked user", async () => {
    const state = baseState();
    // owner (USER_ID) has blocked the stranger — isBlocked returns true
    state.blocks.push({ blocker_id: USER_ID, blocked_id: STRANGER_ID });
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("stranger-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });

  it("returns 404 when memory visibility is only_me and viewer is not the owner", async () => {
    const state = baseState();
    state.memories[0].visibility = "only_me";
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("stranger-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });

  it("returns 404 when the trip has no linked memory", async () => {
    const state = baseState();
    state.memories = [];
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });

  it("returns 404 when the trip does not exist", async () => {
    const state = baseState();
    state.trips = [];
    const app = await startApp(state);
    try {
      const { status } = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(status, 404);
    } finally { await app.close(); }
  });
});

// ── §1 / §14 — a Memory the domain serves says it is a record of the past ─────
//
// Highlights/Memories spec §1: "Historical truth and current-world truth are
// separate. A place remembered as visited in 2026 does not establish that it is
// open now." §14 restates it as the fusion invariant, and §16 as a rule the LLM
// may not break.
//
// census-highlights-memories H5 held this BUILT-BUT-WRONG with a precise
// complaint: the boundary was encoded in services/memory/historicalTruth.ts and
// route-reachable, "but on ONE consumer … routes/memories.ts still serializes
// Memory rows with no truth class on them, so the separation is a property of
// the Compass surface rather than of the Memory domain."
//
// These tests are about the DOMAIN, so they drive the REST routes rather than
// the helper: the marking has to arrive on the wire, on every read shape, or it
// is a property of a function nobody called.
/**
 * The shape `routes/memories.ts` serves, declared rather than inferred.
 *
 * The helpers above return `body` as `unknown` (fetch's `.json()` does), and
 * `pnpm typecheck:tests` refuses a fixture describing a shape production never
 * emits — which is the gate working, not an obstacle. So the shape is WRITTEN
 * DOWN here, against `mapMemory`'s return type, and read through it. `any`
 * would have passed the gate by switching it off.
 */
interface SerializedMemory {
  id: string;
  ownerId: string;
  title: string | null;
  caption: string | null;
  truthClass: string;
  establishesCurrentStatus: boolean;
}
interface MemoryBody { memory: SerializedMemory }
interface MemoryListBody { memories: SerializedMemory[] }
const one = (b: unknown): MemoryBody => b as MemoryBody;
const many = (b: unknown): MemoryListBody => b as MemoryListBody;

describe("H1 primary Memory fact projection", () => {
  it("detail, feed and profile views preserve facts without publishing layout, narrative or private controls", async () => {
    const state = baseState();
    Object.assign(state.memories[0], {
      narrative: { title: "Invented title", placeId: "invented-place" },
      presentation_json: { title: "Layout title" },
      internal_notes: "not a viewer field",
      allowed_user_ids: [FRIEND_ID], hidden_user_ids: ["hidden-person"],
    });
    const original = structuredClone(state.memories[0]);
    const app = await startApp(state);
    try {
      for (const path of [`/api/memories/${MEM_ID}`, "/api/memories", `/api/users/${USER_ID}/memories`]) {
        const result = await get(app.baseUrl, path, auth("stranger-tok"));
        assert.equal(result.status, 200, path);
        const rows = path === `/api/memories/${MEM_ID}` ? [one(result.body).memory] : many(result.body).memories;
        assert.equal(rows.length, 1, path);
        assert.equal(rows[0].title, "Tokyo 2024", path);
        assert.equal(rows[0].caption, "Great trip", path);
        assert.equal(rows[0].truthClass, "historical", path);
        assert.equal(rows[0].establishesCurrentStatus, false, path);
        for (const key of ["narrative", "presentation_json", "internal_notes", "allowedUserIds", "hiddenUserIds", "audience", "facts"])
          assert.equal(Object.hasOwn(rows[0], key), false, `${path}: ${key}`);
      }
      assert.deepEqual(state.memories[0], original, "projecting three views must not write back to the canonical source");
    } finally { await app.close(); }
  });
});

describe("§1 historical truth class on canonical Memory payloads", () => {
  it("a single Memory read carries truthClass historical and establishesCurrentStatus false", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      assert.equal(status, 200);
      assert.equal(one(body).memory.truthClass, "historical");
      assert.equal(one(body).memory.establishesCurrentStatus, false,
        "the caveat rides on the datum — a consumer cannot drop it without dropping a field");
    } finally { await app.close(); }
  });

  it("a stranger's read of the same Memory carries it too — it is not an owner-only field", async () => {
    const app = await startApp(baseState());
    try {
      const { status, body } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      assert.equal(status, 200);
      assert.equal(one(body).memory.truthClass, "historical");
      assert.equal(one(body).memory.establishesCurrentStatus, false);
    } finally { await app.close(); }
  });

  it("the discovery feed, the profile listing and the trip recap all carry it", async () => {
    const app = await startApp(baseState());
    try {
      const feed = await get(app.baseUrl, "/api/memories", auth("owner-tok"));
      assert.equal(feed.status, 200);
      assert.ok(many(feed.body).memories.length > 0, "precondition: the feed returned a Memory");
      for (const m of many(feed.body).memories) {
        assert.equal(m.truthClass, "historical", `feed memory ${m.id} is unmarked`);
        assert.equal(m.establishesCurrentStatus, false);
      }

      const profile = await get(app.baseUrl, `/api/users/${USER_ID}/memories`, auth("owner-tok"));
      assert.equal(profile.status, 200);
      assert.ok(many(profile.body).memories.length > 0, "precondition: the profile listing returned a Memory");
      for (const m of many(profile.body).memories) {
        assert.equal(m.truthClass, "historical", `profile memory ${m.id} is unmarked`);
        assert.equal(m.establishesCurrentStatus, false);
      }

      const trip = await get(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      assert.equal(trip.status, 200);
      assert.equal(one(trip.body).memory.truthClass, "historical");
      assert.equal(one(trip.body).memory.establishesCurrentStatus, false);
    } finally { await app.close(); }
  });

  it("a WRITE answers with the marking too — create and patch, not only reads", async () => {
    const app = await startApp(baseState());
    try {
      const created = await post(app.baseUrl, "/api/memories", auth("owner-tok"), { title: "Dinner" });
      assert.equal(created.status, 201);
      assert.equal(one(created.body).memory.truthClass, "historical");
      assert.equal(one(created.body).memory.establishesCurrentStatus, false);

      const patched = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"), memoryEditFixture(app.state.memories[0], { title: "Dinner, corrected" }));
      assert.equal(patched.status, 200);
      assert.equal(one(patched.body).memory.truthClass, "historical");
      assert.equal(one(patched.body).memory.establishesCurrentStatus, false);
    } finally { await app.close(); }
  });

  it("a payload that arrives already claiming to be current_world has the claim REMOVED, not merged", () => {
    // THIS TEST WAS VACUOUS ON ITS FIRST WRITING AND A MUTATION SAID SO.
    // It drove the ROUTE with a `truthClass: "current_world"` column on the
    // fixture row and asserted the response said "historical" — and it passed
    // with the override deliberately broken, because `mapMemory` builds its
    // payload from an explicit field list and never copies an unknown column.
    // The route could not reach the branch under test, so the green meant
    // nothing. Asserted on the function, where the property is real.
    const marked = asHistoricalMemoryPayload({ id: MEM_ID, truthClass: "current_world", establishesCurrentStatus: true });
    assert.equal(marked.truthClass, "historical",
      "a canonical Memory is a record of the past whatever the payload claims");
    assert.equal(marked.establishesCurrentStatus, false);
    assert.equal(marked.id, MEM_ID, "everything else on the payload survives");
  });
});

// ── §24 the source version actually reaches the log from the route ───────────
//
// FOUND BY A SURVIVING MUTATION. Deleting `sourceVersion: existing.updated_at`
// from the PATCH dispatch broke nothing: the audit-line tests build a
// CommandAudit by hand, so they prove auditCommand logs whatever it is handed
// and say nothing about whether the route hands it anything. A field wired only
// in a unit test is not wired.
describe("§24 source version, from the route", () => {
  function captureLines(): { lines: Array<Record<string, unknown>>; restore: () => void } {
    const lines: Array<Record<string, unknown>> = [];
    const realInfo = logger.info.bind(logger);
    const realWarn = logger.warn.bind(logger);
    (logger as any).info = (obj: any) => { lines.push(obj); };
    (logger as any).warn = (obj: any) => { lines.push(obj); };
    return { lines, restore: () => { (logger as any).info = realInfo; (logger as any).warn = realWarn; } };
  }

  it("a PATCH logs the updated_at the row had BEFORE the write", async () => {
    const state = baseState();
    const priorVersion = "2026-01-02T03:04:05.000Z";
    state.memories[0]!.updated_at = priorVersion;
    const app = await startApp(state);
    const cap = captureLines();
    try {
      const { status } = await patch(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"), memoryEditFixture(app.state.memories[0], { title: "Corrected" }));
      assert.equal(status, 200);
    } finally {
      cap.restore();
      await app.close();
    }
    const audit = cap.lines.find((l) => "commandId" in l && "failureClass" in l);
    assert.ok(audit, "the PATCH emitted no §24 audit line");
    assert.equal(audit!.sourceVersion, priorVersion,
      "the audit names the version the command acted on, not the one it produced");
    assert.equal(audit!.commandType, "UPDATE_MEMORY");
  });

  it("a CREATE logs a null source version — there was no prior row to version", async () => {
    const app = await startApp(baseState());
    const cap = captureLines();
    try {
      const { status } = await post(app.baseUrl, "/api/memories", auth("owner-tok"), { title: "New" });
      assert.equal(status, 201);
    } finally {
      cap.restore();
      await app.close();
    }
    const audit = cap.lines.find((l) => l.commandType === "CREATE_MEMORY");
    assert.ok(audit, "the CREATE emitted no §24 audit line");
    assert.equal(audit!.sourceVersion, null,
      "'there was no prior version' is a state, and it is not a fabricated timestamp");
    assert.ok("sourceVersion" in audit!, "the key is present even when empty");
  });
});

/* ============================================================================
 * §10 / §23 — the person visibility ladder ON THE ROUTES
 *
 * The decision itself is tested in src/test/memoryParticipantLadder.test.ts.
 * What is asserted here is the thing that was actually wrong: BOTH routes that
 * return a Memory's participants used to return every `memory_tags` row, user
 * id and all, to every viewer permitted to read the Memory, with no filter on
 * `status`. A person who had not consented was profile-linked to the Memory,
 * and a person who had REMOVED their own tag was still shipped by id.
 * ==========================================================================*/

/** The participant shape these two routes now emit. Spelled out rather than
 *  reached for as `any`, so a fixture describing a shape production never emits
 *  stops compiling — which is what check-test-typecheck exists for. */
interface TagView {
  userId: string;
  status: string | null;
  createdAt?: string | null;
  rung: string;
  name: string | null;
  handle: string | null;
}
interface MemoryReadBody { memory: { tags: TagView[]; anonymousParticipants: number } }
interface TagsListBody { tags: TagView[]; anonymousParticipants: number }

describe("§10 person visibility ladder — GET /api/memories/:id", () => {
  it("a stranger gets no id for a participant who has not consented, and a count instead", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { status, body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      const body = raw as MemoryReadBody;
      assert.equal(status, 200);
      const serialized = JSON.stringify(body);
      assert.ok(!serialized.includes(FRIEND_ID),
        "a pending participant's user id must not reach a third party — §5 admits a participant only after consent");
      assert.equal(body.memory.tags.length, 0);
      assert.equal(body.memory.anonymousParticipants, 1,
        "ANONYMOUS_COUNT is a count; dropping it entirely would understate who was there");
    } finally {
      await app.close();
    }
  });

  it("a stranger gets nothing at all for a participant who removed their tag", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "removed" });
    const app = await startApp(state);
    try {
      const { body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      const body = raw as MemoryReadBody;
      assert.ok(!JSON.stringify(body).includes(FRIEND_ID), "a withdrawn participant is not disclosed");
      assert.equal(body.memory.tags.length, 0);
      assert.equal(body.memory.anonymousParticipants, 0,
        "and is not counted either — a count would leak the withdrawal as an arithmetic difference");
    } finally {
      await app.close();
    }
  });

  it("an APPROVED participant is disclosed, at PROFILE_LINKED, with the rung named", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "approved" });
    const app = await startApp(state);
    try {
      const { body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("stranger-tok"));
      const body = raw as MemoryReadBody;
      assert.equal(body.memory.tags.length, 1, "positive control: the ladder is not 'refuse everyone'");
      assert.equal(body.memory.tags[0].userId, FRIEND_ID);
      assert.equal(body.memory.tags[0].rung, "PROFILE_LINKED");
      assert.equal(body.memory.tags[0].name, null, "no real-name opt-in row ⇒ no name");
    } finally {
      await app.close();
    }
  });

  it("the OWNER still sees their pending tags — tag management does not break", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}`, auth("owner-tok"));
      const body = raw as MemoryReadBody;
      assert.equal(body.memory.tags.length, 1);
      assert.equal(body.memory.tags[0].userId, FRIEND_ID);
      assert.equal(body.memory.tags[0].status, "pending");
    } finally {
      await app.close();
    }
  });
});

describe("§10 person visibility ladder — GET /api/memories/:id/tags", () => {
  it("applies the same ladder as the single read, not a second copy of the old rule", async () => {
    const state = baseState();
    state.profiles.push({ id: STRANGER_ID, tag_permission: "anyone" });
    state.memory_tags.push(
      { memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending", created_at: "2026-01-01T00:00:00Z" },
      { memory_id: MEM_ID, tagged_user_id: STRANGER_ID, status: "approved", created_at: "2026-01-02T00:00:00Z" },
    );
    const app = await startApp(state);
    try {
      const { status, body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}/tags`, auth("stranger-tok"));
      const body = raw as TagsListBody;
      assert.equal(status, 200);
      assert.ok(!JSON.stringify(body).includes(FRIEND_ID), "the pending participant is not disclosed here either");
      assert.deepEqual(body.tags.map((t) => t.userId), [STRANGER_ID]);
      assert.equal(body.anonymousParticipants, 1);
      assert.equal(body.tags[0].createdAt, "2026-01-02T00:00:00Z", "the field the route already served survives the ladder");
    } finally {
      await app.close();
    }
  });

  it("a participant always sees their own tag, even before they approve it", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "pending" });
    const app = await startApp(state);
    try {
      const { body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}/tags`, auth("friend-tok"));
      const body = raw as TagsListBody;
      assert.deepEqual(body.tags.map((t) => t.userId), [FRIEND_ID],
        "a person must be able to see the tag they are being asked to approve");
      assert.equal(body.tags[0].rung, "NAMED");
    } finally {
      await app.close();
    }
  });

  it("a blocked participant is dropped from the roster and is not counted", async () => {
    const state = baseState();
    state.memory_tags.push({ memory_id: MEM_ID, tagged_user_id: FRIEND_ID, status: "approved" });
    state.blocks.push({ blocker_id: STRANGER_ID, blocked_id: FRIEND_ID });
    const app = await startApp(state);
    try {
      const { body: raw } = await get(app.baseUrl, `/api/memories/${MEM_ID}/tags`, auth("stranger-tok"));
      const body = raw as TagsListBody;
      assert.equal(body.tags.length, 0, "§10: blocking must unlink profile identity");
      assert.equal(body.anonymousParticipants, 0);
    } finally {
      await app.close();
    }
  });
});

// ── One live trip Memory per trip (census-highlights-memories §AB, TM-HL-D1) ──
// Appended at the foot so no line the census cites in this file moves.
describe("POST /api/trips/:tripId/memory — the trip's existing Memory", () => {
  it("answers the trip's existing live Memory instead of writing a second one", async () => {
    const state = baseState();
    const before = state.memories.length;
    const app = await startApp(state);
    try {
      const res = await post(app.baseUrl, `/api/trips/${TRIP_ID}/memory`, auth("owner-tok"));
      const status = res.status;
      // The route's answer for an existing trip Memory: the Memory, `existing`, and no tags.
      const body = res.body as { memory?: { id?: string }; existing?: boolean; taggedCount?: number } | null;
      assert.equal(status, 200);
      assert.equal(body?.memory?.id, MEM_ID);
      assert.equal(body?.existing, true);
      assert.equal(body?.taggedCount, 0);
      assert.equal(state.memories.length, before, "no second trip Memory may be written");
    } finally { await app.close(); }
  });
});

// ── Lead (2026-10-08, found by lane M's verifier): a Memory item's media URL ──
// takes lane M's appMediaRef rule. Appended: the census cites this file by line.
describe("POST /api/memories/:id/items — https only, or http only on the configured storage origin", () => {
  const ORIGIN = "http://127.0.0.1:54321";
  const BAD = [
    "data:image/png;base64,iVBORw0KGgo=", "blob:https://example.com/0b1c2d3e", "javascript:alert(1)", "file:///etc/passwd",
    "ftp://example.com/x.jpg", "http://evil.example/x.jpg", "http://127.0.0.1:9999/storage/v1/object/public/post-media/a.jpg",
  ];

  it("the rule (pure, the origin passed in): https anywhere; http only on the configured origin, port included; nothing else; no origin ⇒ no http", () => {
    for (const v of BAD) assert.equal(memoryItemMediaUrlAccepted(v, ORIGIN), false, v);
    assert.equal(memoryItemMediaUrlAccepted("https://example.com/new.jpg", ORIGIN), true);
    assert.equal(memoryItemMediaUrlAccepted("https://example.com/new.jpg", null), true);
    assert.equal(memoryItemMediaUrlAccepted(`${ORIGIN}/storage/v1/object/public/post-media/memories/${USER_ID}/a.jpg`, ORIGIN), true);
    assert.equal(memoryItemMediaUrlAccepted("http://127.0.0.1:54322/storage/v1/object/public/post-media/a.jpg", ORIGIN), false, "another port is another origin");
    assert.equal(memoryItemMediaUrlAccepted(`${ORIGIN}/storage/v1/object/public/post-media/a.jpg`, null), false, "no configured origin: no http at all");
    assert.equal(memoryItemMediaUrlAccepted("not-a-url", ORIGIN), false); assert.equal(memoryItemMediaUrlAccepted("http://abcd.supabase.co/storage/v1/object/public/post-media/a.jpg", "https://abcd.supabase.co"), false, "VERIFY-H7 H7-4: an https origin admits no http on its own host — the scheme is part of the origin");
  });

  it("over the route: every one of those schemes is 400 with the refusal message, and nothing is written; https is still 201", async () => {
    const app = await startApp(baseState());
    try {
      const items = () => JSON.stringify(app.state.memory_items);
      const before = items();
      for (const mediaUrl of BAD) {
        const { status, body } = await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("owner-tok"), { mediaUrl });
        assert.equal(status, 400, mediaUrl);
        assert.equal((body as { message?: unknown } | null)?.message, MEMORY_MEDIA_URL_REFUSAL, mediaUrl);
      }
      assert.equal(items(), before, "no item written");
      assert.equal((await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("owner-tok"), { mediaUrl: "https://example.com/new.jpg", position: 2 })).status, 201, "control");
    } finally { await app.close(); }
  });

  it("over the route: http on THIS process's configured storage origin is accepted when one is configured, refused when none is", async () => {
    const origin = configuredStorageOrigin(); // the package test line configures one; a bare run may not
    const app = await startApp(baseState());
    try {
      const mediaUrl = `${origin ?? "http://127.0.0.1:9"}/storage/v1/object/public/post-media/memories/${USER_ID}/a.jpg`;
      const { status, body } = await post(app.baseUrl, `/api/memories/${MEM_ID}/items`, auth("owner-tok"), { mediaUrl, position: 3 });
      assert.equal(status, origin ? 201 : 400, JSON.stringify(body));
    } finally { await app.close(); }
  });
});
