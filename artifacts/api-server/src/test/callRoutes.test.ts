/**
 * Call route + webhook + sweep integration tests.
 *
 * node:test + fake-client pattern (see blocks.test.ts). The permission engine
 * is REAL — only its gateway port, the store, and LiveKit are faked, so these
 * tests prove the routes authorize exclusively through the engine.
 *
 * Run: node --import tsx/esm --test src/test/callRoutes.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import callsRouter, { _setTestCallDeps } from "../routes/calls.js";
import { callsWebhookHandler, callsWebhookRawParser, _setTestWebhookDeps } from "../routes/callsWebhook.js";
import type { CallContextGateway } from "../lib/calls/callPermissionEngine.js";
import type { CallStoreEx, StoredCallSession } from "../lib/calls/callStoreAdapter.js";
import { _setTestPushDeps, deliverIncomingCallPush } from "../lib/calls/callSignaling.js";
import type { CallParticipant } from "../lib/calls/callTypes.js";
import { CALL_CONFIG } from "../lib/calls/callTypes.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { makeCallStore } from "../lib/calls/callStoreAdapter.js"; import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { makeCallGateway } from "../lib/calls/callGatewayAdapter.js"; import { world } from "./helpers/circleWorld.js";

// ── Test server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

const CALLER_TOKEN = "calls-test-caller";
const CALLEE_TOKEN = "calls-test-callee";
const CALLER_ID = "aabbccdd-1001-2002-3003-aabbccdd1001";
const CALLEE_ID = "aabbccdd-1001-2002-3003-aabbccdd1002";
const THREAD_ID = "aabbccdd-1001-2002-3003-aabbccddaaaa";

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = CALLER_TOKEN,
  rawHeaders?: Record<string, string>,
): Promise<{ status: number; body: any; cacheControl?: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(rawHeaders ?? {}),
    };
    const r = http.request(
      { hostname: url.hostname, port: Number(url.port), path: url.pathname, method, headers },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed, cacheControl: res.headers["cache-control"] });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Fake auth client (only auth + tolerant empty tables) ────────────────────

function makeFakeAuthClient() {
  const emptyBuilder: any = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") {
        return (onF: any) => Promise.resolve({ data: [], error: null, count: 0 }).then(onF);
      }
      if (prop === "maybeSingle" || prop === "single") {
        return () => Promise.resolve({ data: null, error: null });
      }
      return () => emptyBuilder;
    },
  });
  return {
    from: () => emptyBuilder,
    auth: {
      getUser: async (token: string) => {
        if (token === CALLER_TOKEN) return { data: { user: { id: CALLER_ID } }, error: null };
        if (token === CALLEE_TOKEN) return { data: { user: { id: CALLEE_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
  } as any;
}

/**
 * Fake auth client whose profiles/profile_privacy_settings tables return real
 * rows for CALLER_ID, so callerIdentity can enrich GET /calls/active.
 */
function makeProfileAuthClient(opts: { showRealName: boolean }) {
  const base = makeFakeAuthClient();
  const profileRow = {
    id: CALLER_ID, username: "wanderlust_sam", display_name: "Sam Rivera",
    name: "Samuel Rivera", avatar_url: "https://cdn.test/sam.jpg",
  };
  function tableBuilder(table: string): any {
    const b: any = new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          const data = table === "profile_privacy_settings" && opts.showRealName
            ? [{ user_id: CALLER_ID }] : [];
          return (onF: any) => Promise.resolve({ data, error: null, count: data.length }).then(onF);
        }
        if (prop === "maybeSingle" || prop === "single") {
          return () => Promise.resolve({
            data: table === "profiles" ? profileRow : null, error: null,
          });
        }
        return () => b;
      },
    });
    return b;
  }
  return { ...base, from: (table: string) => tableBuilder(table) } as any;
}

// ── Fake gateway (permissive defaults; tests override per-case) ─────────────

function makeFakeGateway(overrides: Partial<CallContextGateway> = {}): CallContextGateway {
  return {
    getThreadParticipants: async () => [CALLER_ID, CALLEE_ID],
    canMessage: async () => true,
    isBlockedEither: async () => false,
    getCallPreferences: async () => ({
      whoCanCall: "people_i_message", allowRentABuddyCalls: true, allowVideoCalls: true,
    }),
    isEligibleRabConversation: async () => true,
    isActiveCrewMember: async () => true,
    eventRoomIneligibility: async () => null,
    eventStaffRole: async (_eventId, userId) => (userId === CALLER_ID ? "host" : null),
    isCallRestricted: async () => ({ restricted: false }),
    isSessionTerminated: async () => false,
    wasRemovedFromCall: async () => false,
    lastDeclineAt: async () => null,
    startsInLastHour: async () => 0,
    ...overrides,
  } as CallContextGateway;
}

// ── In-memory store ──────────────────────────────────────────────────────────

function makeMemStore() {
  const sessions = new Map<string, StoredCallSession>();
  const participants = new Map<string, CallParticipant[]>();
  let seq = 0;
  const historyWrites: string[] = [];

  const auditLog: Array<{ callId: string; actorId: string; targetId: string | null; action: string }> = [];

  const store: CallStoreEx & {
    __sessions: typeof sessions; __history: string[]; __audit: typeof auditLog;
  } = {
    __sessions: sessions,
    __history: historyWrites,
    __audit: auditLog,
    async createSession(input) {
      const id = `call-${++seq}`;
      const s: StoredCallSession = {
        id,
        callType: input.callType,
        contextType: input.contextType,
        contextId: input.contextId,
        threadId: input.threadId,
        startedBy: input.startedBy,
        status: "ringing",
        startedAt: new Date().toISOString(),
        connectedAt: null,
        endedAt: null,
        roomName: input.roomName,
      };
      sessions.set(id, s);
      participants.set(id, input.participants.map((p) => ({
        callId: id, userId: p.userId, role: p.role, status: p.status,
        invitedAt: new Date().toISOString(), joinedAt: null, leftAt: null,
      })));
      return s;
    },
    async getSession(callId) { return sessions.get(callId) ?? null; },
    async getSessionByRoom(roomName) {
      return [...sessions.values()].find((s) => s.roomName === roomName) ?? null;
    },
    async applyTransition(callId, fromStatus, toStatus, patch, onlyIfEmpty) {
      if (onlyIfEmpty && participants.get(callId)?.some(p => p.status === "joined")) return false;
      const s = sessions.get(callId);
      if (!s || s.status !== fromStatus) return false;
      s.status = toStatus;
      if (patch.connectedAt) s.connectedAt = patch.connectedAt;
      if (patch.endedAt) s.endedAt = patch.endedAt;
      return true;
    },
    async markParticipantJoined(callId, userId, atIso) {
      const p = (participants.get(callId) ?? []).find((x) => x.userId === userId);
      if (p) { p.status = "joined"; p.joinedAt = atIso; }
    },
    async markParticipantLeft(callId, userId, atIso, joinId) {
      const p = participants.get(callId)?.find(x => x.userId === userId);
      if (p?.status === "joined" && (joinId === undefined || (p.joinId ?? null) === joinId)) {
        p.status = "left"; p.leftAt = atIso; p.handRaisedAt = null;
      }
    },
    async listOpenSessions() {
      return [...sessions.values()].filter((s) => s.status === "ringing" || s.status === "active");
    },
    async writeCallHistoryMessage(session) { historyWrites.push(session.id); },
    async getParticipants(callId) { return participants.get(callId) ?? []; },
    async getParticipant(callId,userId) { return participants.get(callId)?.find(p => p.userId === userId) ?? null; },
    async admitGroup(callId, userId, joinId, role, prior, versioned) {
      const list = participants.get(callId) ?? [];
      const p = list.find(x => x.userId === userId);
      if (sessions.get(callId)?.status !== "active") return "room_terminated";
      if (p?.status === "removed") return "removed_from_room";
      if (p?.status !== prior?.status || p?.joinId !== prior?.joinId || p?.role !== prior?.role) return "changed";
      const now = new Date().toISOString();
      const joined = {callId, userId, role, status:"joined" as const, joinId, joinIdRequired:versioned, joinedAt:now, leftAt:null};
      if (p) Object.assign(p,joined);
      else list.push({...joined, invitedAt:now});
      participants.set(callId,list);
      return "joined";
    },
    async setParticipantStatus(callId, userId, status) {
      const p = (participants.get(callId) ?? []).find((x) => x.userId === userId);
      if (p) p.status = status;
    },
    async findActiveSessionForUser(userId) {
      for (const s of sessions.values()) {
        if (s.status !== "ringing" && s.status !== "active") continue;
        if ((participants.get(s.id) ?? []).some((p) => p.userId === userId && p.status !== "declined" && p.status !== "removed")) return s;
      }
      return null;
    },
    async findOpenGroupSession(contextType, contextId) {
      return [...sessions.values()].find((s) =>
        (s.status === "ringing" || s.status === "active") &&
        s.contextType === contextType && s.contextId === contextId,
      ) ?? null;
    },
    async setParticipantRole(callId, userId, role) {
      const p = (participants.get(callId) ?? []).find((x) => x.userId === userId);
      if (p) { p.role = role; p.handRaisedAt = null; }
    },
    async setHandRaised(callId, userId, raised) {
      const p = (participants.get(callId) ?? []).find((x) => x.userId === userId);
      if (p) p.handRaisedAt = raised ? new Date().toISOString() : null;
    },
    async logModerationAction(entry) { auditLog.push({ ...entry }); },
    async hasModerationAction(callId, targetId, action) {
      return auditLog.some((a) => a.callId === callId && a.targetId === targetId && a.action === action);
    },
    async listRemovedParticipants(callIds) {
      return callIds.flatMap((callId) => (participants.get(callId) ?? [])
        .filter((p) => p.status === "removed").map((p) => ({ callId, userId: p.userId })));
    },
    async findOpenDirectSessionsBetween(a, b) {
      return [...sessions.values()].filter((s) => {
        if (s.status !== "ringing" && s.status !== "active") return false;
        if (s.contextType !== "telegraph_dm" && s.contextType !== "rent_a_buddy") return false;
        const ids = new Set((participants.get(s.id) ?? []).map((p) => p.userId));
        return ids.has(a) && ids.has(b);
      });
    },
  };
  return store;
}

// ── Shared deps wiring ────────────────────────────────────────────────────────

let gateway: CallContextGateway;
let store: ReturnType<typeof makeMemStore>;
const endedRooms: string[] = [];
const mutedInRoom: Array<{ room: string; userId: string }> = [];
const removedInRoom: Array<{ room: string; userId: string }> = [];
/** Live connections whose publish grant was taken away at the provider. */
const publishRevoked: Array<{ room: string; userId: string }> = [];
/** Every mintToken call — lets tests assert listener grants are subscribe-only. */
const mintedTokens: Array<{ userId: string; canPublishAudio?: boolean }> = [];

function wireDeps(gwOverrides: Partial<CallContextGateway> = {}) {
  gateway = makeFakeGateway(gwOverrides);
  store = makeMemStore();
  endedRooms.length = 0;
  mutedInRoom.length = 0;
  removedInRoom.length = 0;
  publishRevoked.length = 0;
  mintedTokens.length = 0;
  // The call-start limiter is module-global in-memory state — reset it so
  // per-test start counts never bleed across cases.
  _resetRateLimit();
  _setTestCallDeps({
    makeGateway: () => gateway,
    makeStore: () => store,
    roomAdmin: () => ({
      endRoom: async (room: string) => { endedRooms.push(room); },
      muteParticipantAudio: async (room: string, userId: string) => { mutedInRoom.push({ room, userId }); },
      removeParticipant: async (room: string, userId: string) => { removedInRoom.push({ room, userId }); },
      revokeParticipantPublish: async (room: string, userId: string) => { publishRevoked.push({ room, userId }); },
    }),
    mintToken: async (opts: any) => {
      mintedTokens.push({ userId: opts.userId, canPublishAudio: opts.canPublishAudio });
      return "test-token";
    },
    livekitUrl: () => "wss://livekit.test",
  });
}

before(() => new Promise<void>((resolve) => {
  const app = express();
  app.post("/api/calls/webhook", callsWebhookRawParser, callsWebhookHandler);
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} };
    next();
  });
  // Mirrors production: routes/index.ts mounts routers under app.use("/api").
  app.use("/api", callsRouter); app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${(server.address() as any).port}`;
    resolve();
  });
}));

after(() => {
  _setTestCallDeps(null);
  _setTestWebhookDeps(null);
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
  server.close();
});

const startBody = {
  contextType: "telegraph_dm", callType: "voice", threadId: THREAD_ID, calleeId: CALLEE_ID,
};

describe("call routes", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  describe("POST /api/calls", () => {
    it("starts a direct call and returns a grant with opaque room token", async () => {
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 201);
      assert.equal(r.body.token, "test-token");
      assert.equal(r.body.livekitUrl, "wss://livekit.test");
      assert.equal(r.body.session.status, "ringing");
      assert.equal(r.body.session.threadId, THREAD_ID);
      // Response never leaks the room name (opaque to clients).
      assert.equal(r.body.session.roomName, undefined);
    });

    it("unauthenticated returns 401", async () => {
      const r = await req("POST", "/api/calls", startBody, "bad-token");
      assert.equal(r.status, 401);
    });

    it("invalid payload returns 400", async () => {
      const r = await req("POST", "/api/calls", { contextType: "telegraph_dm" });
      assert.equal(r.status, 400);
      assert.equal(r.body.reason, "invalid_payload");
    });

    it("denies with the engine's stable reason when blocked (403)", async () => {
      wireDeps({ isBlockedEither: async () => true });
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 403);
      assert.equal(store.__sessions.size, 0, "no session persisted on deny");
      wireDeps({ canMessage: async () => false });
      assert.deepEqual(r, await req("POST", "/api/calls", startBody), "the answer for somebody who takes no messages: a block is not named");
    });

    it("whether there is a block cannot be read: 503 that may be repeated, at the start, at the acceptance and for the active call, and nothing changes", async () => {
      const blocks = (down: boolean) => makeCallGateway(world({ fail: (op) => down && op.table === "blocks" }).sc).isBlockedEither;
      const again = (r: { status: number; body: any }) => assert.deepEqual([r.status, r.body.reason, r.body.retryable, r.body.session], [503, "degraded_unavailable", true, undefined]);
      wireDeps({ isBlockedEither: blocks(true) });
      again(await req("POST", "/api/calls", startBody));
      assert.equal(store.__sessions.size, 0);
      wireDeps({ isBlockedEither: blocks(false) });
      const made = await req("POST", "/api/calls", startBody);
      assert.equal(made.status, 201, "control");
      const active = () => req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      gateway.isBlockedEither = blocks(true);
      again(await req("POST", `/api/calls/${made.body.session.id}/accept`, {}, CALLEE_TOKEN));
      again(await active());
      gateway.getThreadParticipants = async () => "unreadable";
      again(await active());
      assert.equal([...store.__sessions.values()][0]!.status, "ringing");
      Object.assign(gateway, { isBlockedEither: blocks(false), getThreadParticipants: async () => [CALLER_ID, CALLEE_ID] });
      assert.equal((await active()).body.session.id, made.body.session.id);
    });

    it("a real caller restriction denies 403 caller_restricted; a degraded (could-not-check) read denies 503 degraded_unavailable with a retry signal, never 403", async () => {
      wireDeps({ isCallRestricted: async () => ({ restricted: true }) });
      const restricted = await req("POST", "/api/calls", startBody);
      assert.equal(restricted.status, 403);
      assert.equal(restricted.body.reason, "caller_restricted");
      assert.equal(restricted.body.retryable, undefined);

      wireDeps({ isCallRestricted: async () => ({ restricted: true, degraded: true }) });
      const degraded = await req("POST", "/api/calls", startBody);
      assert.equal(degraded.status, 503, "a degraded check must not be shown as a 403 restriction");
      assert.equal(degraded.body.reason, "degraded_unavailable");
      assert.equal(degraded.body.retryable, true, "must carry a retry signal for the client to act on");
      assert.equal(store.__sessions.size, 0, "no session persisted on either deny");
    });

    it("who is in the conversation cannot be read: 503 that may be repeated, at the start and at the acceptance; a conversation without members is still not found", async () => {
      const roster = (members: string[], down = "") => {
        const w = world({ fail: (op) => op.table === down });
        w.tables.message_threads = [{ id: THREAD_ID, thread_type: "direct", circle_owner_id: null }];
        w.tables.message_thread_members = members.map((user_id) => ({ thread_id: THREAD_ID, user_id, role: "member", left_at: null }));
        return makeCallGateway(w.sc).getThreadParticipants;
      };
      const both = [CALLER_ID, CALLEE_ID];
      for (const table of ["message_threads", "message_thread_members"]) {
        wireDeps({ getThreadParticipants: roster(both, table) });
        const start = await req("POST", "/api/calls", startBody);
        assert.deepEqual([start.status, start.body.reason, start.body.retryable, store.__sessions.size], [503, "degraded_unavailable", true, 0], table);
        wireDeps({ getThreadParticipants: roster(both) });
        const made = await req("POST", "/api/calls", startBody);
        assert.equal(made.status, 201, "control");
        const accept = () => req("POST", `/api/calls/${made.body.session.id}/accept`, {}, CALLEE_TOKEN);
        gateway.getThreadParticipants = roster(both, table);
        const refused = await accept();
        assert.deepEqual([refused.status, refused.body.reason, refused.body.retryable, [...store.__sessions.values()][0]!.status], [503, "degraded_unavailable", true, "ringing"], table);
        gateway.getThreadParticipants = roster(both);
        assert.equal((await accept()).status, 200, "the next attempt gets in");
      }
      wireDeps({ getThreadParticipants: roster([]) });
      const none = await req("POST", "/api/calls", startBody);
      assert.deepEqual([none.status, none.body.reason, none.body.retryable], [404, "context_not_found", undefined]);
    });

    it("denies video when callee disabled video (video_calls_disabled)", async () => {
      wireDeps({
        getCallPreferences: async () => ({
          whoCanCall: "people_i_message", allowRentABuddyCalls: true, allowVideoCalls: false,
        }),
      });
      const r = await req("POST", "/api/calls", { ...startBody, callType: "video" });
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "video_calls_disabled");
    });

    it("maps rate_limited to 429", async () => {
      wireDeps({ startsInLastHour: async () => CALL_CONFIG.MAX_STARTS_PER_HOUR });
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 429);
      assert.equal(r.body.reason, "rate_limited");
    });

    // ── Multi-instance hardening ────────────────────────────────────────────
    // The in-memory checkRateLimit backstop is per-process (best-effort).
    // These tests prove the DB-authoritative checks alone are a hard ceiling
    // on a FRESH instance whose in-memory limiter has no history — the
    // situation every additional server instance is in.

    it("DB hourly ceiling denies at the limit even when the in-memory limiter has no history (fresh instance)", async () => {
      wireDeps({ startsInLastHour: async () => CALL_CONFIG.MAX_STARTS_PER_HOUR });
      _resetRateLimit(); // simulate a freshly booted instance: zero in-memory buckets
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 429);
      assert.equal(r.body.reason, "rate_limited");
      assert.equal(store.__sessions.size, 0, "no session persisted at the ceiling");
    });

    it("DB hourly ceiling also holds for group starts on a fresh instance", async () => {
      wireDeps({ startsInLastHour: async () => CALL_CONFIG.MAX_STARTS_PER_HOUR });
      _resetRateLimit();
      const r = await req("POST", "/api/calls", {
        contextType: "trip_crew", callType: "group_voice", contextId: "trip-1",
      });
      assert.equal(r.status, 429);
      assert.equal(r.body.reason, "rate_limited");
    });

    it("redial cooldown (DB-backed lastDeclineAt) holds on a fresh instance", async () => {
      wireDeps({ lastDeclineAt: async () => Date.now() - 1_000 });
      _resetRateLimit();
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 429);
      assert.equal(r.body.reason, "redial_cooldown");
    });

    it("group start authorizes via canUserStartGroupCall (not_crew_member 403)", async () => {
      wireDeps({ isActiveCrewMember: async () => false });
      const r = await req("POST", "/api/calls", {
        contextType: "trip_crew", callType: "group_voice", contextId: "trip-1",
      });
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_crew_member");
    });

    it("group start succeeds for crew members", async () => {
      const r = await req("POST", "/api/calls", {
        contextType: "trip_crew", callType: "group_voice", contextId: "trip-1",
      });
      assert.equal(r.status, 201);
      assert.equal(r.body.session.callType, "group_voice");
    });
  });

  describe("accept / decline / end", () => {
    async function startCall(): Promise<string> {
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 201);
      return r.body.session.id;
    }

    it("callee accept transitions ringing→active and returns a grant", async () => {
      const id = await startCall();
      const r = await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.token, "test-token");
      assert.equal(store.__sessions.get(id)!.status, "active");
    });

    it("caller cannot accept their own call", async () => {
      const id = await startCall();
      const r = await req("POST", `/api/calls/${id}/accept`, {}, CALLER_TOKEN);
      assert.equal(r.status, 400);
    });

    it("accept is denied via engine when session already terminated", async () => {
      const id = await startCall();
      wireDepsKeepStore({ isSessionTerminated: async () => true });
      const r = await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "room_terminated");
    });

    it("decline ends the session as declined, terminates room, writes history", async () => {
      const id = await startCall();
      const r = await req("POST", `/api/calls/${id}/decline`, undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "declined");
      assert.equal(store.__sessions.get(id)!.status, "declined");
      assert.equal(endedRooms.length, 1);
      assert.ok(store.__history.includes(id));
    });

    it("caller end while ringing cancels the call", async () => {
      const id = await startCall();
      const r = await req("POST", `/api/calls/${id}/end`, undefined, CALLER_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "canceled");
    });

    it("end after accept ends the call", async () => {
      const id = await startCall();
      await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
      const r = await req("POST", `/api/calls/${id}/end`, undefined, CALLER_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.status, "ended");
    });

    it("non-participant gets context_not_found (no session leak)", async () => {
      const id = await startCall();
      // Third user token is unknown → 401; instead simulate by removing callee.
      await store.setParticipantStatus(id, CALLEE_ID, "removed");
      wireDepsKeepStore({ wasRemovedFromCall: async () => true });
      const r = await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "removed_from_room");
    });
  });

  describe("GET /api/calls/active and /:callId", () => {
    it("active returns null when no open call", async () => {
      const r = await req("GET", "/api/calls/active");
      assert.equal(r.status, 200);
      assert.equal(r.body.session, null);
    });

    it("active returns the open session for a participant", async () => {
      const s = await req("POST", "/api/calls", startBody);
      const r = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.session.id, s.body.session.id);
    });

    it("active returns the still-RINGING session for the callee (reconnect restore path)", async () => {
      const s = await req("POST", "/api/calls", startBody);
      assert.equal(s.status, 201);
      const r = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.session.id, s.body.session.id);
      assert.equal(r.body.session.status, "ringing");
      assert.equal(r.body.session.startedBy, CALLER_ID, "client uses startedBy to detect it is the callee");
    });

    it("active includes the caller's identity for the callee on a ringing session", async () => {
      _setTestClient(makeProfileAuthClient({ showRealName: true }), true);
      const s = await req("POST", "/api/calls", startBody);
      assert.equal(s.status, 201);
      const r = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.session.status, "ringing");
      assert.equal(r.body.caller.id, CALLER_ID);
      assert.equal(r.body.caller.name, "Sam Rivera");
      assert.equal(r.body.caller.avatarUrl, "https://cdn.test/sam.jpg");
      assert.equal(r.body.caller.handle, "wanderlust_sam");
    });

    it("active redacts the caller's name when they have not opted in (privacy rule)", async () => {
      _setTestClient(makeProfileAuthClient({ showRealName: false }), true);
      const s = await req("POST", "/api/calls", startBody);
      assert.equal(s.status, 201);
      const r = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.caller.name, null, "name hidden without opt-in");
      assert.equal(r.body.caller.handle, "wanderlust_sam", "handle still available for the banner");
      assert.equal(r.body.caller.avatarUrl, "https://cdn.test/sam.jpg", "avatar not affected by name rule");
    });

    it("active does NOT include a caller block for the caller themself", async () => {
      const s = await req("POST", "/api/calls", startBody);
      assert.equal(s.status, 201);
      const r = await req("GET", "/api/calls/active");
      assert.equal(r.status, 200);
      assert.equal(r.body.session.id, s.body.session.id);
      assert.equal("caller" in r.body, false);
    });

    it("withholds active caller identity and room details after a block", async () => {
      const started = await req("POST", "/api/calls", startBody);
      wireDepsKeepStore({ isBlockedEither: async () => true });
      const active = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
      assert.deepEqual(active.body, { session: null });
      const detail = await req("GET", `/api/calls/${started.body.session.id}`, undefined, CALLEE_TOKEN);
      assert.equal(detail.body.reason, "messaging_not_permitted"); // a block is not named
      assert.equal(detail.body.participants, undefined);
    });

    it("GET /:callId returns session + participants for a participant", async () => {
      const s = await req("POST", "/api/calls", startBody);
      const r = await req("GET", `/api/calls/${s.body.session.id}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.participants.length, 2);
    });
  });
});

// ── Group crew rooms (Phase 4) ───────────────────────────────────────────────

const groupStartBody = { contextType: "trip_crew", callType: "group_voice", contextId: "trip-1" };

describe("group crew rooms", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  it("start makes the room live immediately with the starter joined", async () => {
    const r = await req("POST", "/api/calls", groupStartBody);
    assert.equal(r.status, 201);
    const s = store.__sessions.get(r.body.session.id)!;
    assert.equal(s.status, "active", "group rooms have no ring phase");
    assert.equal(r.body.session.roomName, undefined, "room name stays opaque");
    const ps = await store.getParticipants(s.id);
    assert.equal(ps.length, 1);
    assert.equal(ps[0].status, "joined");
    assert.equal(ps[0].role, "host");
  });

  it("concurrent start lands the second caller in the existing room", async () => {
    const first = await req("POST", "/api/calls", groupStartBody);
    assert.equal(first.status, 201);
    const second = await req("POST", "/api/calls", groupStartBody, CALLEE_TOKEN);
    assert.equal(second.status, 200, "join-existing, not a fork");
    assert.equal(second.body.session.id, first.body.session.id);
    assert.equal(store.__sessions.size, 1, "no second room created");
    const ps = await store.getParticipants(first.body.session.id);
    assert.equal(ps.filter((p) => p.status === "joined").length, 2);
    assert.equal(ps.find((p) => p.userId === CALLEE_ID)!.role, "participant");
  });

  it("truly parallel starts create ONE room; every caller lands in it", async () => {
    // Force the read-then-create window open: both lookup and create yield to
    // the event loop, so without the per-context lock the requests would each
    // observe "no open room" and fork rooms.
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const realFind = store.findOpenGroupSession.bind(store);
    const realCreate = store.createSession.bind(store);
    store.findOpenGroupSession = async (ct, cid) => { await delay(10); return realFind(ct, cid); };
    store.createSession = async (input) => { await delay(10); return realCreate(input); };

    const results = await Promise.all([
      req("POST", "/api/calls", groupStartBody),
      req("POST", "/api/calls", groupStartBody, CALLEE_TOKEN),
      req("POST", "/api/calls", groupStartBody),
      req("POST", "/api/calls", groupStartBody, CALLEE_TOKEN),
    ]);

    assert.equal(store.__sessions.size, 1, "exactly one room despite the race");
    const ids = new Set(results.map((r) => r.body.session.id));
    assert.equal(ids.size, 1, "every response grants the same room");
    assert.equal(results.filter((r) => r.status === 201).length, 1, "one creator");
    assert.equal(results.filter((r) => r.status === 200).length, 3, "three joiners");
  });

  for (const [name, arrange] of [
    ["admission fails", () => { store.admitGroup = async () => { throw new Error("permission denied for function admit_group_call"); }; }],
    ["admission and the atomic close both fail (4339 suspended)", () => {
      store.admitGroup = async () => { throw new Error("permission denied for function admit_group_call"); };
      const apply = store.applyTransition.bind(store);
      store.applyTransition = async (id, from, to, patch, onlyIfEmpty) => {
        if (onlyIfEmpty) throw new Error("permission denied for function end_empty_group_call");
        return apply(id, from, to, patch);
      };
    }],
    ["admission is refused", () => { store.admitGroup = async () => "changed"; }],
    ["the starter's seat cannot be read", () => { store.getParticipant = async () => { throw new Error("offline"); }; }],
  ] as const) {
    it(`a new room is closed again when ${name} (D28-4)`, async () => {
      arrange();
      const r = await req("POST", "/api/calls", { contextType: "trip_crew", callType: "group_voice", contextId: THREAD_ID });
      assert.ok(r.status >= 400, JSON.stringify(r.body));
      const all = [...store.__sessions.values()];
      assert.deepEqual(all.map((s) => s.status), ["ended"]);
      assert.deepEqual(store.__history, [], "a room nobody was in leaves no line in the crew chat");
    });
  }

  it("a new room stays open when its starter is not admitted but somebody else already is", async () => {
    const admit = store.admitGroup.bind(store);
    store.admitGroup = async (callId) => {
      assert.equal(await admit(callId, CALLEE_ID, "33333333-3333-4333-8333-333333333333", "participant", undefined, true), "joined");
      throw new Error("offline");
    };
    const r = await req("POST", "/api/calls", { contextType: "trip_crew", callType: "group_voice", contextId: THREAD_ID });
    assert.equal(r.status, 500);
    assert.deepEqual([...store.__sessions.values()].map((s) => s.status), ["active"]);
  });

  it("DB unique-index conflict on create resolves to the winning room (cross-instance race)", async () => {
    // Simulate another server instance winning the insert between our lookup
    // and our create: lookups report no room until the conflict is thrown,
    // then the winner becomes visible.
    const { GroupRoomConflictError } = await import("../lib/calls/callStoreAdapter.js");
    const realFind = store.findOpenGroupSession.bind(store);
    const realCreate = store.createSession.bind(store);
    let winner: any = null;
    store.findOpenGroupSession = async (ct, cid) => (winner ? realFind(ct, cid) : null);
    store.createSession = async (input) => {
      // The "other instance" inserts first; our insert hits the unique index.
      winner = await realCreate({ ...input, startedBy: CALLEE_ID, participants: [{ userId: CALLEE_ID, role: "host", status: "joined" }] });
      await store.applyTransition(winner.id, "ringing", "active", { connectedAt: new Date().toISOString() });
      throw new GroupRoomConflictError();
    };

    const r = await req("POST", "/api/calls", groupStartBody);
    assert.equal(r.status, 200, "start degrades to a join of the winning room");
    assert.equal(r.body.session.id, winner.id);
    assert.equal(store.__sessions.size, 1);
    const ps = await store.getParticipants(winner.id);
    assert.ok(ps.some((p) => p.userId === CALLER_ID && p.status === "joined"));
  });

  it("member can join; non-member is denied", async () => {
    const started = await req("POST", "/api/calls", groupStartBody);
    const id = started.body.session.id;
    const ok = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.token, "test-token");

    wireDepsKeepStore({ isActiveCrewMember: async () => false });
    const denied = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.reason, "not_crew_member");
  });

  it("removed member cannot rejoin (removed_from_room)", async () => {
    const started = await req("POST", "/api/calls", groupStartBody);
    const id = started.body.session.id;
    await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    await store.setParticipantStatus(id, CALLEE_ID, "removed");
    wireDepsKeepStore({ wasRemovedFromCall: async () => true });
    const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "removed_from_room");
    // Concurrent-start path is equally closed to removed members.
    const r2 = await req("POST", "/api/calls", groupStartBody, CALLEE_TOKEN);
    assert.equal(r2.status, 403);
    assert.equal(r2.body.reason, "removed_from_room");
  });

  it("leaving a live crew ends automatic restore and roster access but permits explicit rejoin", async () => {
    const started = await req("POST", "/api/calls", groupStartBody);
    const id = started.body.session.id;
    const room = `/api/calls/${id}`;
    assert.equal((await req("POST", room + "/join", {}, CALLEE_TOKEN)).status, 200);
    assert.equal((await req("POST", room + "/leave", {}, CALLEE_TOKEN)).status, 200);
    const active = await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN);
    assert.deepEqual(active.body, { session: null });
    assert.equal(active.cacheControl, "private, no-store");
    assert.equal((await req("GET", room, undefined, CALLEE_TOKEN)).body.reason, "not_a_participant");
    assert.equal((await req("POST", room + "/join", {}, CALLEE_TOKEN)).status, 200);
    assert.equal((await req("GET", room, undefined, CALLEE_TOKEN)).body.participants.length, 2);
    wireDepsKeepStore({ isActiveCrewMember: async () => false });
    assert.deepEqual((await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN)).body, { session: null });
    assert.equal((await req("GET", room, undefined, CALLEE_TOKEN)).body.reason, "not_crew_member");
  });

  for (const path of ["join", "start"]) {
    it("withholds the " + path + " response after removal during token signing", async () => {
      const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
      await req("POST", "/api/calls/" + id + "/join", {}, CALLEE_TOKEN);
      _setTestCallDeps({
        makeGateway: () => gateway, makeStore: () => store, livekitUrl: () => "wss://livekit.test",
        mintToken: async () => {
          await store.setParticipantStatus(id, CALLEE_ID, "removed");
          return "discard";
        },
      });
      const r = path === "start" ? await req("POST", "/api/calls", groupStartBody, CALLEE_TOKEN)
        : await req("POST", "/api/calls/" + id + "/join", {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "removed_from_room");
      assert.equal(r.body.token, undefined);
      assert.equal((await store.getParticipants(id)).find(p => p.userId === CALLEE_ID)?.status, "removed");
    });
  }

  it("a late connection signal cannot undo voluntary leave or removal", async () => {
    const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
    const room = "/api/calls/" + id;
    const kicked: string[] = [];
    _setTestWebhookDeps({
      verifier: {receive: async raw => JSON.parse(raw)}, store: () => store,
      admin: () => ({endRoom: async () => {}, removeParticipant: async (_room:string, uid:string) => { kicked.push(uid); }}),
    });
    try {
      const joined = await req("POST", room + "/join", {}, CALLEE_TOKEN);
      const old = {event:"participant_joined", room:{name:store.__sessions.get(id)!.roomName},
        participant:{identity:CALLEE_ID,attributes:{portavaJoin:joined.body.joinId}}};
      await req("POST", room + "/leave", {}, CALLEE_TOKEN);
      await req("POST", "/api/calls/webhook", old);
      const status = async () => (await store.getParticipants(id)).find(p => p.userId === CALLEE_ID)?.status;
      assert.equal(await status(), "left");
      await req("POST", room + "/join", {}, CALLEE_TOKEN);
      await store.setParticipantStatus(id, CALLEE_ID, "removed");
      await req("POST", "/api/calls/webhook", old);
      assert.equal(await status(), "removed");
      assert.deepEqual(kicked,[CALLEE_ID]);
    } finally { _setTestWebhookDeps(null); }
  });

  it("keeps a failed remote removal retryable and never changes a removed row", async () => {
    const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
    const room = "/api/calls/" + id;
    await req("POST", room + "/join", {}, CALLEE_TOKEN);
    await store.setParticipantStatus(id,CALLEE_ID,"removed");
    let calls = 0;
    _setTestWebhookDeps({
      verifier: { receive: async raw => JSON.parse(raw) }, store: () => store,
      admin: () => ({endRoom: async () => {}, removeParticipant:async () => {
        if (++calls === 1) throw new Error("offline");
      }}),
    });
    try {
      const signal = () => req("POST", "/api/calls/webhook", {event:"participant_joined",
        room:{name:store.__sessions.get(id)!.roomName},participant:{identity:CALLEE_ID}});
      assert.equal((await signal()).status,503);
      assert.equal((await signal()).status,200);
      assert.equal(calls,2);
      assert.equal((await store.getParticipant(id,CALLEE_ID))?.status,"removed");
    } finally { _setTestWebhookDeps(null); }
  });

  it("does not hand out a prepared token when crew membership is withdrawn during signing", async () => {
    const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
    _setTestCallDeps({
      makeGateway: () => gateway, makeStore: () => store, livekitUrl: () => "wss://livekit.test",
      mintToken: async () => {
        gateway.isActiveCrewMember = async () => false;
        return "discard";
      },
    });
    const denied = await req("POST","/api/calls/" + id + "/join",{ joinVersion:1 },CALLEE_TOKEN);
    assert.equal(denied.status,403);
    assert.equal(denied.body.reason,"not_crew_member");
    assert.equal(denied.body.token,undefined);
    assert.equal(await store.getParticipant(id,CALLEE_ID),null);
  });

  it("refuses direct ringing controls on rooms and cannot end a crew after departure", async () => {
    const id = (await req("POST","/api/calls",groupStartBody)).body.session.id;
    const path = "/api/calls/" + id;
    await req("POST",path+"/join",{},CALLEE_TOKEN);
    const grants = mintedTokens.length;
    for (const verb of ["accept","decline"]) {
      const reply = await req("POST",path+"/"+verb,{},CALLEE_TOKEN);
      assert.equal(reply.status,400);
      assert.equal(reply.body.token,undefined);
    }
    assert.equal(mintedTokens.length,grants);
    await req("POST",path+"/leave",{},CALLEE_TOKEN);
    assert.equal((await req("POST",path+"/end",{},CALLEE_TOKEN)).status,403);
    assert.equal(store.__sessions.get(id)?.status,"active");
    assert.equal((await store.getParticipant(id,CALLEE_ID))?.status,"left");
    assert.equal(store.__history.length,0);
  });

  it("an earlier connection cannot dismiss a rejoin by HTTP or media webhook", async () => {
    const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
    const room = "/api/calls/" + id;
    const old = (await req("POST", room + "/join", {}, CALLEE_TOKEN)).body.joinId;
    await req("POST", room + "/leave", {joinId:old}, CALLEE_TOKEN);
    const next = (await req("POST", room + "/join", {joinVersion:1}, CALLEE_TOKEN)).body.joinId;
    assert.equal((await req("POST", room + "/leave", {}, CALLEE_TOKEN)).status,409);
    const roster = await req("GET", room);
    assert.equal(JSON.stringify(roster.body).includes("joinId"),false);
    assert.notEqual(old, next);
    assert.equal((await req("POST", room + "/leave", {joinId:old}, CALLEE_TOKEN)).status, 409);
    assert.equal((await req("POST", room + "/leave", {joinId:"bad"}, CALLEE_TOKEN)).status, 400);
    _setTestWebhookDeps({
      verifier: { receive: async raw => JSON.parse(raw) }, store: () => store,
      admin: () => ({endRoom: async () => {}}),
    });
    try {
      for (const joinId of [old, undefined, next]) {
        await req("POST", "/api/calls/webhook", {event:"participant_left",
          room:{name:store.__sessions.get(id)!.roomName},participant:{identity:CALLEE_ID,attributes:{portavaJoin:joinId}}});
        const me = (await store.getParticipants(id)).find(p => p.userId === CALLEE_ID);
        assert.equal(me?.status, joinId === next ? "left" : "joined");
      }
    } finally { _setTestWebhookDeps(null); }
  });

  it("room stays open until the LAST participant leaves, then ends with history", async () => {
    const started = await req("POST", "/api/calls", groupStartBody);
    const id = started.body.session.id;
    await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);

    const firstLeave = await req("POST", `/api/calls/${id}/leave`);
    assert.equal(firstLeave.status, 200);
    assert.equal(store.__sessions.get(id)!.status, "active", "room survives a non-final leave");
    assert.equal(store.__history.includes(id), false);

    const lastLeave = await req("POST", `/api/calls/${id}/leave`, undefined, CALLEE_TOKEN);
    assert.equal(lastLeave.status, 200);
    assert.equal(store.__sessions.get(id)!.status, "ended");
    assert.ok(store.__history.includes(id), "summary line written when the room closes");
    assert.equal(endedRooms.length, 1, "LiveKit room terminated");
  });

  it("rejoin after leaving works while the room is live", async () => {
    const started = await req("POST", "/api/calls", groupStartBody);
    const id = started.body.session.id;
    await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    await req("POST", `/api/calls/${id}/leave`, undefined, CALLEE_TOKEN);
    const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    assert.equal(r.status, 200);
    const ps = await store.getParticipants(id);
    assert.equal(ps.find((p) => p.userId === CALLEE_ID)!.status, "joined");
    assert.equal(ps.find((p) => p.userId === CALLEE_ID)!.role, "participant", "role preserved on rejoin");
  });

  it("GET group presence returns live session + count for members only", async () => {
    const none = await req("GET", "/api/calls/group/trip_crew/trip-1");
    assert.equal(none.status, 200);
    assert.equal(none.body.session, null);
    assert.equal(none.body.participantCount, 0);

    const started = await req("POST", "/api/calls", groupStartBody);
    await req("POST", `/api/calls/${started.body.session.id}/join`, {}, CALLEE_TOKEN);
    const live = await req("GET", "/api/calls/group/trip_crew/trip-1", undefined, CALLEE_TOKEN);
    assert.equal(live.status, 200);
    assert.equal(live.body.session.id, started.body.session.id);
    assert.equal(live.body.participantCount, 2);
    assert.equal(live.body.session.roomName, undefined, "presence never leaks the room name");

    wireDepsKeepStore({ isActiveCrewMember: async () => false });
    const denied = await req("GET", "/api/calls/group/trip_crew/trip-1");
    assert.equal(denied.status, 403);
    assert.equal(denied.body.reason, "not_crew_member");
  });

  it("a crew room stays open across a block, and then names nobody across it; unread blocks name only the viewer", async () => {
    const THIRD = "aabbccdd-1001-2002-3003-aabbccdd1003", ids = [CALLER_ID, CALLEE_ID, THIRD];
    const rows = (blocks: Array<{ blocker_id: string; blocked_id: string }>, down = false) => {
      const w = world({ fail: (op) => down && op.table === "blocks" });
      w.tables.profiles = ids.map((id) => ({ id, username: `u${id.slice(-1)}`, display_name: `D${id.slice(-1)}`, avatar_url: `p${id.slice(-1)}`, account_status: "active" }));
      w.tables.profile_privacy_settings = ids.map((user_id) => ({ user_id, show_real_name: true }));
      w.tables.blocks = blocks;
      _setTestClient({ ...makeFakeAuthClient(), from: (t: string) => w.sc.from(t) } as any, true);
    };
    const named = (id: string) => [`D${id.slice(-1)}`, `u${id.slice(-1)}`, `p${id.slice(-1)}`], bare = [null, null, null];
    rows([]);
    const { body: { session: { id } } } = await req("POST", "/api/calls", groupStartBody); // CALLER_ID starts it
    await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    (await store.getParticipants(id)).push({ callId: id, userId: THIRD, role: "participant", status: "joined", invitedAt: "", joinedAt: null, leftAt: null } as CallParticipant);
    const seen = async () => {
      const [room, active] = [await req("GET", `/api/calls/${id}`, undefined, CALLEE_TOKEN), await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN)];
      assert.deepEqual([room.status, active.status, active.body.caller?.id], [200, 200, CALLER_ID], JSON.stringify([room.body, active.body]));
      const who = (p: any) => [p.name, p.handle, p.avatarUrl];
      return { room: ids.map((x) => who(room.body.participants.find((p: any) => p.userId === x))), starter: who(active.body.caller) };
    };
    assert.deepEqual(await seen(), { room: ids.map(named), starter: named(CALLER_ID) }, "control: no block");
    for (const [blocker_id, blocked_id] of [[CALLER_ID, CALLEE_ID], [CALLEE_ID, CALLER_ID]] as const) {
      rows([{ blocker_id, blocked_id }]);
      assert.deepEqual(await seen(), { room: [bare, named(CALLEE_ID), named(THIRD)], starter: bare });
    }
    rows([], true);
    assert.deepEqual(await seen(), { room: [bare, named(CALLEE_ID), bare], starter: bare });
  });
});

// ── Crew-call start announcement (system message + single notification) ─────

describe("crew call start announcement", () => {
  const MEMBER_A = "aabbccdd-1001-2002-3003-aabbccdd2001"; // starter
  const MEMBER_B = "aabbccdd-1001-2002-3003-aabbccdd2002";
  const MEMBER_C = "aabbccdd-1001-2002-3003-aabbccdd2003"; // notifications off
  const REMOVED_D = "aabbccdd-1001-2002-3003-aabbccdd2004";

  function makeCrewClient(insertedMessages: any[]) {
    const memberRows = [
      { user_id: MEMBER_A, role: "owner", status: "accepted" },
      { user_id: MEMBER_B, role: "member", status: null },
      { user_id: MEMBER_C, role: "member", status: "accepted" },
      { user_id: REMOVED_D, role: "member", status: "removed" },
    ];
    function tableBuilder(table: string): any {
      const b: any = new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === "then") {
            const data = table === "trip_members" ? memberRows : [];
            return (onF: any) => Promise.resolve({ data, error: null, count: data.length }).then(onF);
          }
          if (prop === "maybeSingle" || prop === "single") {
            return () => Promise.resolve({
              data: table === "message_threads" ? { id: "thread-77" }
                : table === "trips" ? { title: "Lisbon Crew" }
                : table === "profiles" ? { id: MEMBER_A, username: "sam", display_name: "Sam", name: "Samuel", avatar_url: null }
                : null,
              error: null,
            });
          }
          if (prop === "insert") {
            return (row: any) => { insertedMessages.push({ table, row }); return b; };
          }
          return () => b;
        },
      });
      return b;
    }
    return { from: (table: string) => tableBuilder(table) } as any;
  }

  it("writes the start system message and notifies each member ONCE, excluding starter, honoring prefs", async () => {
    const { announceCrewCallStarted, _setTestCrewDeps } = await import("../lib/calls/callSignaling.js");
    const inserted: any[] = [];
    const notified: any[] = [];
    _setTestCrewDeps({
      getPrefs: async (_sc: any, uid: string) => ({
        whoCanCall: "everyone", allowRentABuddyCalls: true, allowVideoCalls: true,
        incomingCallNotifications: uid !== MEMBER_C,
      }) as any,
      notify: async (_sc, input) => { notified.push(input); },
    });
    try {
      const session: any = {
        id: "call-g1", callType: "group_voice", contextType: "trip_crew",
        contextId: "trip-1", threadId: null, startedBy: MEMBER_A,
        status: "active", startedAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(), endedAt: null,
      };
      await announceCrewCallStarted(makeCrewClient(inserted), session, MEMBER_A);

      const msg = inserted.find((i) => i.table === "messages");
      assert.ok(msg, "system message written to the crew thread");
      assert.equal(msg.row.thread_id, "thread-77");
      assert.match(msg.row.body, /started a Crew Call\.$/);
      assert.equal(msg.row.msg_type, "system");

      // Removed member and starter excluded; opted-out member skipped.
      assert.equal(notified.length, 1, "exactly one restrained notification");
      assert.equal(notified[0].userId, MEMBER_B);
      assert.equal(notified[0].eventType, "call.crew_started");
      assert.equal(notified[0].params.tripId, "trip-1");
      assert.equal(notified[0].params.tripTitle, "Lisbon Crew");
    } finally {
      _setTestCrewDeps(null);
    }
  });
});

// ── Group end summary line ────────────────────────────────────────────────────

describe("groupCallEndLine", () => {
  it("formats duration and participant count", async () => {
    const { groupCallEndLine } = await import("../lib/calls/callStateMachine.js");
    const startedAt = new Date("2026-07-19T10:00:00Z").toISOString();
    assert.equal(
      groupCallEndLine({
        startedAt, connectedAt: startedAt,
        endedAt: new Date("2026-07-19T10:38:00Z").toISOString(),
      }, 7),
      "Crew Call ended · 38 min · 7 participants",
    );
    assert.equal(
      groupCallEndLine({
        startedAt, connectedAt: null,
        endedAt: new Date("2026-07-19T10:00:20Z").toISOString(),
      }, 1),
      "Crew Call ended · 1 min · 1 participant",
    );
  });
});

/** Re-wire gateway overrides while keeping the current store (mid-test). */
function wireDepsKeepStore(gwOverrides: Partial<CallContextGateway>, failMedia: boolean | "publish" = false) {
  gateway = makeFakeGateway(gwOverrides);
  const keep = store;
  _setTestCallDeps({
    makeGateway: () => gateway,
    makeStore: () => keep,
    roomAdmin: () => ({
      endRoom: async (room: string) => { endedRooms.push(room); },
      muteParticipantAudio: async (room: string, userId: string) => {
        if (failMedia === true) throw new Error("offline");
        mutedInRoom.push({ room, userId });
      },
      removeParticipant: async (room: string, userId: string) => {
        if (failMedia === true) throw new Error("offline");
        removedInRoom.push({ room, userId });
      },
      revokeParticipantPublish: async (room: string, userId: string) => {
        if (failMedia === true || failMedia === "publish") throw new Error("offline");
        publishRevoked.push({ room, userId });
      },
    }),
    mintToken: async (opts: any) => {
      mintedTokens.push({ userId: opts.userId, canPublishAudio: opts.canPublishAudio });
      return "test-token";
    },
    livekitUrl: () => "wss://livekit.test",
  });
}

// ── Incoming-call push preference gate ───────────────────────────────────────

describe("incoming-call push preference gate", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  it("POST /api/calls sends the incoming push when preferences allow", async () => {
    const notified: any[] = [];
    let resolveNotify!: () => void;
    const done = new Promise<void>((r) => { resolveNotify = r; });
    _setTestPushDeps({
      getPrefs: async () => ({
        whoCanCall: "people_i_message", allowRentABuddyCalls: true,
        allowVideoCalls: true, incomingCallNotifications: true,
      }),
      notify: async (_sc, input) => { notified.push(input); resolveNotify(); },
    });
    try {
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 201);
      await done; // push is fire-and-forget — wait for delivery
      assert.equal(notified.length, 1);
      assert.equal(notified[0].userId, CALLEE_ID);
      assert.equal(notified[0].eventType, "call.incoming");
      assert.equal(notified[0].sourceId, r.body.session.id);
      assert.equal(notified[0].params.callKind, "call");
      assert.equal(notified[0].params.threadId, THREAD_ID);
    } finally {
      _setTestPushDeps(null);
    }
  });

  it("POST /api/calls SKIPS the push when incoming_call_notifications is disabled", async () => {
    const notified: any[] = [];
    let resolvePrefs!: () => void;
    const prefsRead = new Promise<void>((r) => { resolvePrefs = r; });
    _setTestPushDeps({
      getPrefs: async () => {
        resolvePrefs();
        return {
          whoCanCall: "people_i_message", allowRentABuddyCalls: true,
          allowVideoCalls: true, incomingCallNotifications: false,
        };
      },
      notify: async (_sc, input) => { notified.push(input); },
    });
    try {
      const r = await req("POST", "/api/calls", startBody);
      assert.equal(r.status, 201, "disabled push never blocks the call itself");
      await prefsRead;
      await new Promise((r2) => setImmediate(r2)); // drain the fire-and-forget chain
      assert.equal(notified.length, 0, "no notification when the callee opted out");
    } finally {
      _setTestPushDeps(null);
    }
  });

  it("deliverIncomingCallPush reports sent/skipped explicitly", async () => {
    const session: any = {
      id: "call-x", callType: "video", contextType: "telegraph_dm",
      contextId: THREAD_ID, threadId: THREAD_ID, startedBy: CALLER_ID,
      status: "ringing", startedAt: new Date().toISOString(), connectedAt: null, endedAt: null,
    };
    const notified: any[] = [];
    _setTestPushDeps({
      getPrefs: async () => ({
        whoCanCall: "people_i_message", allowRentABuddyCalls: true,
        allowVideoCalls: true, incomingCallNotifications: true,
      }),
      notify: async (_sc, input) => { notified.push(input); },
    });
    try {
      const sent = await deliverIncomingCallPush({} as any, CALLEE_ID, session, "@ana");
      assert.equal(sent, true);
      assert.equal(notified[0].params.callKind, "video call");
      assert.equal(notified[0].params.actor, "@ana");
      assert.equal(notified[0].actorId, CALLER_ID, "the caller is stored on the notice, so a late retry can see a block");

      _setTestPushDeps({
        getPrefs: async () => ({
          whoCanCall: "people_i_message", allowRentABuddyCalls: true,
          allowVideoCalls: true, incomingCallNotifications: false,
        }),
        notify: async (_sc, input) => { notified.push(input); },
      });
      const sent2 = await deliverIncomingCallPush({} as any, CALLEE_ID, session, "@ana");
      assert.equal(sent2, false);
      assert.equal(notified.length, 1, "notify not called when disabled");
    } finally {
      _setTestPushDeps(null);
    }
  });
});

// ── Webhook ──────────────────────────────────────────────────────────────────

describe("calls webhook", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    wireDeps();
  });

  it("rejects unsigned/invalid payloads with 401 and processes nothing", async () => {
    let reconciled = 0;
    _setTestWebhookDeps({
      verifier: { receive: async () => { throw new Error("bad signature"); } },
      store: () => { reconciled++; return store; },
      admin: () => ({ endRoom: async () => {} }),
    });
    const r = await req("POST", "/api/calls/webhook", { event: "room_finished" }, CALLER_TOKEN, { authorization: "" });
    assert.equal(r.status, 401);
    assert.equal(reconciled, 0);
  });

  it("verified room_finished reconciles the session; duplicates are no-ops", async () => {
    const s = await store.createSession({
      callType: "voice", contextType: "telegraph_dm", contextId: THREAD_ID,
      threadId: THREAD_ID, roomName: "pcall_test_room", startedBy: CALLER_ID,
      participants: [
        { userId: CALLER_ID, role: "caller", status: "invited" },
        { userId: CALLEE_ID, role: "callee", status: "ringing" },
      ],
    });
    await store.applyTransition(s.id, "ringing", "active", { connectedAt: new Date().toISOString() });

    const evt = { event: "room_finished", room: { name: "pcall_test_room" } };
    _setTestWebhookDeps({
      verifier: { receive: async (raw: string) => JSON.parse(raw) },
      store: () => store,
      admin: () => ({ endRoom: async () => {} }),
    });
    const r1 = await req("POST", "/api/calls/webhook", evt);
    assert.equal(r1.status, 200);
    assert.equal(store.__sessions.get(s.id)!.status, "ended");
    const endedAt = store.__sessions.get(s.id)!.endedAt;

    const r2 = await req("POST", "/api/calls/webhook", evt); // duplicate delivery
    assert.equal(r2.status, 200);
    assert.equal(store.__sessions.get(s.id)!.status, "ended");
    assert.equal(store.__sessions.get(s.id)!.endedAt, endedAt, "duplicate must be a no-op");
    _setTestWebhookDeps(null);
  });

  it("a late room_finished does not end a group room somebody has rejoined; an empty one still ends (D28-3)", async () => {
    const { sweepOpenSessions } = await import("../lib/calls/callReconciler.js");
    _setTestWebhookDeps({
      verifier: { receive: async (raw: string) => JSON.parse(raw) },
      store: () => store,
      admin: () => ({ endRoom: async () => {} }),
    });
    const start = { contextType: "trip_crew", callType: "group_voice", contextId: THREAD_ID };
    const open = async () => {
      const r = await req("POST", "/api/calls", start);
      assert.equal(r.status, 201);
      return store.__sessions.get(r.body.session.id)!;
    };
    const s = await open();
    const finished = () => req("POST", "/api/calls/webhook", { event: "room_finished", room: { name: s.roomName } });
    const joinId = async () => (await store.getParticipant(s.id, CALLER_ID))!.joinId!;
    await req("POST", "/api/calls/webhook", { event: "participant_left", room: { name: s.roomName },
      participant: { identity: CALLER_ID, attributes: { portavaJoin: await joinId() } } });
    assert.equal((await req("POST", `/api/calls/${s.id}/join`, {})).status, 200);
    assert.equal((await finished()).status, 200);
    assert.equal(s.status, "active");

    // Nobody came back: the same event ends the room.
    await store.markParticipantLeft(s.id, CALLER_ID, new Date().toISOString(), await joinId());
    await finished();
    assert.equal(s.status, "ended");

    // A seat that was never closed keeps the event from ending the room; the sweep ends it once the room is gone.
    const stuck = await open();
    await req("POST", "/api/calls/webhook", { event: "room_finished", room: { name: stuck.roomName } });
    assert.equal(stuck.status, "active");
    const later = Date.now() + CALL_CONFIG.GHOST_ACTIVE_GRACE_MS + 1_000;
    await sweepOpenSessions(store, { endRoom: async () => {}, listRoomNames: async () => new Set() }, later);
    assert.equal(stuck.status, "ended");
    _setTestWebhookDeps(null);
  });

  it("a demoted speaker who reconnects with the old token loses the publish grant; other joins cost no call", async () => {
    const revoked: string[] = [];
    _setTestWebhookDeps({
      verifier: { receive: async (raw: string) => JSON.parse(raw) },
      store: () => store,
      admin: () => ({ endRoom: async () => {}, revokeParticipantPublish: async (_r: string, u: string) => { revoked.push(u); } }),
    });
    const id = await startEventRoom();
    assert.equal((await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN)).body.role, "listener");
    const joined = (identity: string, canPublish: boolean) => req("POST", "/api/calls/webhook", {
      event: "participant_joined", room: { name: store.__sessions.get(id)!.roomName }, participant: { identity, permission: { canPublish } },
    });
    await joined(CALLEE_ID, false);
    await joined(CALLER_ID, true); // the host keeps the microphone
    assert.deepEqual(revoked, []);
    assert.equal((await joined(CALLEE_ID, true)).status, 200);
    assert.deepEqual(revoked, [CALLEE_ID]);
    _setTestWebhookDeps(null);
  });
});

// ── Real webhook sequence: caller auto-joins before callee acts ─────────────

describe("caller auto-join does not consume ringing", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  function wireWebhook() {
    _setTestWebhookDeps({
      verifier: { receive: async (raw: string) => JSON.parse(raw) },
      store: () => store,
      admin: () => ({ endRoom: async (room: string) => { endedRooms.push(room); } }),
    });
  }

  it("start → caller participant_joined → callee decline ends as declined", async () => {
    const started = await req("POST", "/api/calls", startBody);
    assert.equal(started.status, 201);
    const id = started.body.session.id;
    const roomName = store.__sessions.get(id)!.roomName;

    wireWebhook();
    const w = await req("POST", "/api/calls/webhook", {
      event: "participant_joined", room: { name: roomName }, participant: { identity: CALLER_ID },
    });
    assert.equal(w.status, 200);
    assert.equal(store.__sessions.get(id)!.status, "ringing", "caller self-join must not activate a direct call");

    const r = await req("POST", `/api/calls/${id}/decline`, undefined, CALLEE_TOKEN);
    assert.equal(r.status, 200);
    assert.equal(store.__sessions.get(id)!.status, "declined");
    _setTestWebhookDeps(null);
  });

  it("start → caller joins → no answer: sweep marks the call missed", async () => {
    const started = await req("POST", "/api/calls", startBody);
    const id = started.body.session.id;
    const roomName = store.__sessions.get(id)!.roomName;

    wireWebhook();
    await req("POST", "/api/calls/webhook", {
      event: "participant_joined", room: { name: roomName }, participant: { identity: CALLER_ID },
    });
    assert.equal(store.__sessions.get(id)!.status, "ringing");

    const { sweepOpenSessions } = await import("../lib/calls/callReconciler.js");
    const swept = await sweepOpenSessions(
      store, { endRoom: async () => {} }, Date.now() + CALL_CONFIG.RING_TIMEOUT_MS + 5_000,
    );
    assert.ok(swept.missed >= 1);
    assert.equal(store.__sessions.get(id)!.status, "missed");
    _setTestWebhookDeps(null);
  });

  it("callee participant_joined DOES activate the call", async () => {
    const started = await req("POST", "/api/calls", startBody);
    const id = started.body.session.id;
    const roomName = store.__sessions.get(id)!.roomName;

    wireWebhook();
    await req("POST", "/api/calls/webhook", {
      event: "participant_joined", room: { name: roomName }, participant: { identity: CALLEE_ID },
    });
    assert.equal(store.__sessions.get(id)!.status, "active");
    _setTestWebhookDeps(null);
  });
});

// ── Sweep ─────────────────────────────────────────────────────────────────────

describe("call sweep", () => {
  it("overdue rings become missed; 4h cap force-ends with room termination", async () => {
    wireDeps();
    const now = Date.now();
    const ringing = await store.createSession({
      callType: "voice", contextType: "telegraph_dm", contextId: THREAD_ID,
      threadId: THREAD_ID, roomName: "pcall_ring", startedBy: CALLER_ID,
      participants: [],
    });
    ringing.startedAt = new Date(now - CALL_CONFIG.RING_TIMEOUT_MS - 5_000).toISOString();
    const longCall = await store.createSession({
      callType: "voice", contextType: "telegraph_dm", contextId: THREAD_ID,
      threadId: THREAD_ID, roomName: "pcall_long", startedBy: CALLER_ID,
      participants: [],
    });
    longCall.status = "active";
    longCall.connectedAt = new Date(now - CALL_CONFIG.MAX_CALL_DURATION_MS - 5_000).toISOString();

    const { sweepOpenSessions } = await import("../lib/calls/callReconciler.js");
    const swept = await sweepOpenSessions(
      store,
      { endRoom: async (room: string) => { endedRooms.push(room); } },
      now,
    );
    assert.ok(swept.missed >= 1);
    assert.ok(swept.capped >= 1);
    assert.equal(store.__sessions.get(ringing.id)!.status, "missed");
    assert.equal(store.__sessions.get(longCall.id)!.status, "ended");
    assert.ok(endedRooms.includes("pcall_long"));
  });
});

// ── Event voice rooms (Phase 5) ──────────────────────────────────────────────

const EVENT_ID = "aabbccdd-1001-2002-3003-aabbccddeeee";
const eventStartBody = { contextType: "event", callType: "group_voice", contextId: EVENT_ID };

/** Start an event room as CALLER (host by fake-gateway default). */
async function startEventRoom() {
  const r = await req("POST", "/api/calls", eventStartBody);
  assert.equal(r.status, 201);
  return r.body.session.id as string;
}

describe("event voice rooms", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  describe("start", () => {
    it("event host starts the room and gets a publish-capable host grant", async () => {
      const r = await req("POST", "/api/calls", eventStartBody);
      assert.equal(r.status, 201);
      assert.equal(r.body.role, "host");
      assert.equal(r.body.canPublishAudio, true);
      assert.equal(mintedTokens.at(-1)!.canPublishAudio, true);
      assert.ok(String(r.body.session.id).length > 0);
    });

    it("attendees (non-staff) cannot start the room — not_event_host", async () => {
      wireDeps({ eventStaffRole: async () => null });
      const r = await req("POST", "/api/calls", eventStartBody);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_event_host");
    });

    it("staff who fail event eligibility cannot start", async () => {
      wireDeps({ eventRoomIneligibility: async () => "trust_ineligible" });
      const r = await req("POST", "/api/calls", eventStartBody);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "trust_ineligible");
    });
  });

  describe("join eligibility (canonical engine, server-side)", () => {
    it("withdraws event roster and restore after attendance is revoked", async () => {
      const id = await startEventRoom();
      const path = `/api/calls/${id}`;
      assert.equal((await req("POST", path + "/join", {}, CALLEE_TOKEN)).status, 200);
      const visible = await req("GET", path, undefined, CALLEE_TOKEN);
      assert.equal(visible.body.participants.length, 2);
      assert.equal(visible.cacheControl, "private, no-store");
      wireDepsKeepStore({ eventRoomIneligibility: async () => "not_event_eligible" });
      const denied = await req("GET", path, undefined, CALLEE_TOKEN);
      assert.equal(denied.body.reason, "not_event_eligible");
      assert.equal(denied.body.participants, undefined);
      assert.deepEqual((await req("GET", "/api/calls/active", undefined, CALLEE_TOKEN)).body, { session: null });
    });

    it("an approved attendee joins as a subscribe-only listener", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventStaffRole: async () => null }); // CALLEE = plain attendee
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.role, "listener");
      assert.equal(r.body.canPublishAudio, false);
      // Enforced at the token grant — not just the response payload.
      assert.deepEqual(mintedTokens.at(-1), { userId: CALLEE_ID, canPublishAudio: false });
    });

    it("a non-attendee / private-event outsider is denied", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventRoomIneligibility: async () => "not_event_eligible" });
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_event_eligible");
    });

    it("an age-ineligible user is denied", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventRoomIneligibility: async () => "age_ineligible" });
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "age_ineligible");
    });

    it("a trust-ineligible user is denied", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventRoomIneligibility: async () => "trust_ineligible" });
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "trust_ineligible");
    });

    it("a removed participant can never rejoin", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : null) });
      assert.equal((await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN)).status, 200);
      const rm = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/remove`, {});
      assert.equal(rm.status, 200);
      wireDepsKeepStore({
        eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : null),
        wasRemovedFromCall: async () => true,
      });
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "removed_from_room");
    });
  });

  describe("raise hand", () => {
    it("refuses a hand after event eligibility is withdrawn without waiting for the roster poll", async () => {
      const id = await startEventRoom();
      const path = "/api/calls/" + id;
      wireDepsKeepStore({ eventStaffRole: async () => null });
      assert.equal((await req("POST", path + "/join", {}, CALLEE_TOKEN)).status, 200);
      wireDepsKeepStore({ eventRoomIneligibility: async () => "not_event_eligible" });
      const r = await req("POST", path + "/hand", { raised: true }, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_event_eligible");
      assert.ok(!(await store.getParticipants(id)).find(p => p.userId === CALLEE_ID)?.handRaisedAt);
    });

    it("a joined listener raises and lowers a hand; state shows in GET /calls/:id", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : null) });
      await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      const up = await req("POST", `/api/calls/${id}/hand`, { raised: true }, CALLEE_TOKEN);
      assert.equal(up.status, 200);
      const got = await req("GET", `/api/calls/${id}`);
      const callee = got.body.participants.find((p: any) => p.userId === CALLEE_ID);
      assert.ok(callee.handRaisedAt);
      const down = await req("POST", `/api/calls/${id}/hand`, { raised: false }, CALLEE_TOKEN);
      assert.equal(down.status, 200);
      const got2 = await req("GET", `/api/calls/${id}`);
      assert.equal(got2.body.participants.find((p: any) => p.userId === CALLEE_ID).handRaisedAt, null);
    });

    it("non-participants cannot raise a hand (call invisible to them)", async () => {
      const id = await startEventRoom();
      const r = await req("POST", `/api/calls/${id}/hand`, { raised: true }, CALLEE_TOKEN);
      assert.equal(r.status, 404);
    });
  });

  describe("moderation (engine-authorized, audit-logged)", () => {
    async function roomWithListener() {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : null) });
      const j = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(j.status, 200);
      return id;
    }

    for (const command of ["mute", "role", "remove"]) {
      it(command + " does not claim media confirmation after a remote failure", async () => {
        const id = await roomWithListener();
        const path = "/api/calls/" + id + "/participants/" + CALLEE_ID + "/";
        if (command === "role") assert.equal((await req("POST", path + command, {role:"speaker"})).status, 200);
        wireDepsKeepStore({ eventStaffRole: async (_e, u) => u === CALLER_ID ? "host" : null }, true);
        const before = store.__audit.length;
        const result = await req("POST", path + command, command === "role" ? {role:"listener"} : {});
        assert.equal(result.status, 503);
        assert.equal(result.body.error, "media_unconfirmed");
        const participant = (await store.getParticipants(id)).find(p => p.userId === CALLEE_ID)!;
        if (command === "mute") assert.equal(store.__audit.length, before);
        if (command === "role") assert.equal(participant.role, "listener");
        if (command === "remove") assert.equal(participant.status, "removed");
      });

      it(command + " ignores a departed target", async () => {
        const id = await roomWithListener();
        await store.setParticipantStatus(id, CALLEE_ID, "left");
        const result = await req("POST", "/api/calls/" + id + "/participants/" + CALLEE_ID + "/" + command,
          command === "role" ? {role:"speaker"} : {});
        assert.equal(result.status, 404);
        assert.equal(store.__audit.length, 0);
      });
    }

    it("host promotes a listener to speaker (audit) and demotion revokes publish", async () => {
      const id = await roomWithListener();
      const up = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/role`, { role: "speaker" });
      assert.equal(up.status, 200);
      assert.deepEqual(store.__audit.at(-1), {
        callId: id, actorId: CALLER_ID, targetId: CALLEE_ID, action: "promote_speaker",
      });
      // Promoted speaker rejoins → publish-capable token.
      const rejoin = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(rejoin.body.role, "speaker");
      assert.equal(mintedTokens.at(-1)!.canPublishAudio, true);

      const down = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/role`, { role: "listener" });
      assert.equal(down.status, 200);
      assert.equal(store.__audit.at(-1)!.action, "demote_speaker");
      assert.deepEqual(mutedInRoom.at(-1)!.userId, CALLEE_ID); // live tracks silenced
      assert.deepEqual(publishRevoked, [{ room: store.__sessions.get(id)!.roomName, userId: CALLEE_ID }],
        "the live connection must lose its publish grant, not only its present tracks (D28-2)");
      const rejoin2 = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(rejoin2.body.role, "listener");
      assert.equal(mintedTokens.at(-1)!.canPublishAudio, false);
    });

    it("a demotion whose publish grant could not be taken away is not reported as done, and can be repeated", async () => {
      const id = await roomWithListener();
      const role = (value: string) => req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/role`, { role: value });
      assert.equal((await role("speaker")).status, 200);
      assert.deepEqual(publishRevoked, [], "a promotion takes nothing away");
      const staff = { eventStaffRole: async (_e: string, u: string) => (u === CALLER_ID ? "host" as const : null) };
      wireDepsKeepStore(staff, "publish");
      const failed = await role("listener");
      assert.deepEqual([failed.status, failed.body.error], [503, "media_unconfirmed"]);
      assert.equal(mutedInRoom.at(-1)!.userId, CALLEE_ID, "the present tracks are muted all the same");
      wireDepsKeepStore(staff);
      assert.equal((await role("listener")).status, 200);
      assert.equal(publishRevoked.length, 1);
    });

    it("an interrupted removal can be sent again: one more provider call, one audit entry (D28-1)", async () => {
      const id = await roomWithListener();
      const staff = { eventStaffRole: async (_e: string, u: string) => (u === CALLER_ID ? "host" as const : null) };
      const remove = () => req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/remove`, {});
      wireDepsKeepStore(staff, true);
      const first = await remove();
      assert.deepEqual([first.status, first.body.error, removedInRoom.length], [503, "media_unconfirmed", 0]);
      wireDepsKeepStore(staff);
      const second = await remove();
      assert.equal(second.status, 200, JSON.stringify(second.body));
      assert.deepEqual(removedInRoom.map((r) => r.userId), [CALLEE_ID]);
      assert.equal((await store.getParticipant(id, CALLEE_ID))!.status, "removed");
      assert.equal(store.__audit.filter((a) => a.action === "remove").length, 1);
    });

    it("a removal that stopped before its audit entry gets the entry on the retry", async () => {
      const id = await roomWithListener();
      await store.setParticipantStatus(id, CALLEE_ID, "removed");
      assert.equal((await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/remove`, {})).status, 200);
      assert.deepEqual(store.__audit.filter((a) => a.action === "remove").map((a) => a.targetId), [CALLEE_ID]);
    });

    it("the sweep disconnects a removed person who is still connected, and nobody else", async () => {
      const { sweepOpenSessions } = await import("../lib/calls/callReconciler.js");
      const id = await roomWithListener();
      const room = store.__sessions.get(id)!.roomName;
      const kicked: string[] = [], asked: string[] = [];
      let live = [CALLER_ID, CALLEE_ID], offline = true;
      const admin = {
        endRoom: async () => { throw new Error("must not end the room"); },
        listParticipantIds: async (r: string) => { asked.push(r); if (offline) throw new Error("offline"); return live; },
        removeParticipant: async (_r: string, userId: string) => { kicked.push(userId); live = live.filter((u) => u !== userId); },
      };
      const sweep = () => sweepOpenSessions(store, admin, Date.now());
      await sweep();
      assert.deepEqual(asked, [], "a room without a removed person costs no provider call");
      await store.setParticipantStatus(id, CALLEE_ID, "removed");
      await sweep(); // provider down: nothing happens, nothing throws
      assert.deepEqual([asked, kicked], [[room], []]);
      offline = false;
      await sweep();
      await sweep();
      assert.deepEqual(kicked, [CALLEE_ID]);
      assert.equal(store.__sessions.get(id)!.status, "active");
    });

    it("listeners cannot moderate — not_room_moderator, no audit entry", async () => {
      const id = await roomWithListener();
      const auditBefore = store.__audit.length;
      const r = await req("POST", `/api/calls/${id}/participants/${CALLER_ID}/role`, { role: "listener" }, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_room_moderator");
      assert.equal(store.__audit.length, auditBefore);
    });

    it("moderation in non-event group rooms is refused", async () => {
      const r0 = await req("POST", "/api/calls", {
        contextType: "trip_crew", callType: "group_voice", contextId: THREAD_ID,
      });
      const r = await req("POST", `/api/calls/${r0.body.session.id}/participants/${CALLEE_ID}/mute`, {});
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_room_moderator");
    });

    it("host mutes a participant — LiveKit admin called and audit written", async () => {
      const id = await roomWithListener();
      const r = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/mute`, {});
      assert.equal(r.status, 200);
      assert.equal(mutedInRoom.at(-1)!.userId, CALLEE_ID);
      assert.deepEqual(store.__audit.at(-1), {
        callId: id, actorId: CALLER_ID, targetId: CALLEE_ID, action: "mute",
      });
    });

    it("host removes a participant — kicked from room, audited, status removed", async () => {
      const id = await roomWithListener();
      const r = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/remove`, {});
      assert.equal(r.status, 200);
      assert.equal(removedInRoom.at(-1)!.userId, CALLEE_ID);
      assert.equal(store.__audit.at(-1)!.action, "remove");
      const row = (await store.getParticipants(id)).find((p) => p.userId === CALLEE_ID)!;
      assert.equal(row.status, "removed");
    });

    it("staff are never moderation targets — cohost cannot remove the host, host cannot mute/remove a cohost", async () => {
      const id = await startEventRoom();
      // CALLEE joins as a cohost (staff).
      wireDepsKeepStore({
        eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : "cohost"),
      });
      const j = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.equal(j.status, 200);
      assert.equal(j.body.role, "cohost");
      const auditBefore = store.__audit.length;

      // Cohost → host: remove and mute both refused.
      const rmHost = await req("POST", `/api/calls/${id}/participants/${CALLER_ID}/remove`, {}, CALLEE_TOKEN);
      assert.equal(rmHost.status, 400);
      assert.equal(rmHost.body.reason, "cannot_moderate_staff");
      const muteHost = await req("POST", `/api/calls/${id}/participants/${CALLER_ID}/mute`, {}, CALLEE_TOKEN);
      assert.equal(muteHost.status, 400);
      assert.equal(muteHost.body.reason, "cannot_moderate_staff");

      // Host → cohost: also refused (moderation flows only downward).
      const rmCohost = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/remove`, {});
      assert.equal(rmCohost.status, 400);
      assert.equal(rmCohost.body.reason, "cannot_moderate_staff");
      const muteCohost = await req("POST", `/api/calls/${id}/participants/${CALLEE_ID}/mute`, {});
      assert.equal(muteCohost.status, 400);
      assert.equal(muteCohost.body.reason, "cannot_moderate_staff");

      // No audit entries, no LiveKit admin calls, host still joinable state.
      assert.equal(store.__audit.length, auditBefore);
      const host = (await store.getParticipants(id)).find((p) => p.userId === CALLER_ID)!;
      assert.notEqual(host.status, "removed");
    });

    it("listeners cannot end the room; the host can (audited end_room)", async () => {
      const id = await roomWithListener();
      const denied = await req("POST", `/api/calls/${id}/end`, {}, CALLEE_TOKEN);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.reason, "not_room_moderator");
      assert.equal(store.__sessions.get(id)!.status, "active");

      const ended = await req("POST", `/api/calls/${id}/end`, {});
      assert.equal(ended.status, 200);
      assert.equal(store.__sessions.get(id)!.status, "ended");
      assert.equal(store.__audit.at(-1)!.action, "end_room");
      assert.ok(endedRooms.length >= 1);
    });
  });

  describe("event room presence (GET /api/calls/group/event/:id)", () => {
    it("returns the live room + listening count to eligible users", async () => {
      const id = await startEventRoom();
      wireDepsKeepStore({ eventStaffRole: async (_e, u) => (u === CALLER_ID ? "host" : null) });
      await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      const r = await req("GET", `/api/calls/group/event/${EVENT_ID}`, undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.session.id, id);
      assert.equal(r.cacheControl, "private, no-store");
      assert.equal(r.body.participantCount, 2);
      assert.equal(r.body.canStart, false);
      const host = await req("GET", `/api/calls/group/event/${EVENT_ID}`);
      assert.equal(host.body.canStart, true);
    });

    it("room state is invisible outside the event context", async () => {
      await startEventRoom();
      wireDepsKeepStore({ eventRoomIneligibility: async () => "not_event_eligible" });
      const r = await req("GET", `/api/calls/group/event/${EVENT_ID}`, undefined, CALLEE_TOKEN);
      assert.equal(r.status, 403);
      assert.equal(r.body.reason, "not_event_eligible");
      assert.equal(r.cacheControl, "private, no-store");
    });

    for (const source of ["findOpenGroupSession", "getParticipants"] as const) {
      it(`refuses an unavailable ${source} instead of announcing an empty room`, async () => {
        await startEventRoom();
        store[source] = async () => { throw Object.assign(new Error("Call status unavailable"), { code: "degraded_unavailable", status: 503 }); };
        const reply = await req("GET", `/api/calls/group/event/${EVENT_ID}`);
        assert.equal(reply.status, 503, JSON.stringify(reply.body));
        assert.equal(reply.cacheControl, "private, no-store");
        assert.equal(reply.body.participantCount, undefined);
        assert.equal(reply.body.canStart, undefined);
      });
    }
    it("no open room → session null, count 0, canStart still present (host true)", async () => {
      const r = await req("GET", `/api/calls/group/event/${EVENT_ID}`);
      assert.equal(r.status, 200);
      assert.equal(r.body.session, null);
      assert.equal(r.body.participantCount, 0);
      assert.equal(r.body.canStart, true, "host must see the Start affordance when no room exists");
    });

    it("no open room → plain attendee gets canStart false", async () => {
      wireDeps({ eventStaffRole: async () => null });
      const r = await req("GET", `/api/calls/group/event/${EVENT_ID}`, undefined, CALLEE_TOKEN);
      assert.equal(r.status, 200);
      assert.equal(r.body.session, null);
      assert.equal(r.body.canStart, false);
    });
  });

  describe("start notification (restrained, preference-gated)", () => {
    it("announceEventRoomStarted notifies the audience once, excluding the starter and opted-out users", async () => {
      const { announceEventRoomStarted, _setTestEventDeps } = await import("../lib/calls/callSignaling.js");
      const AUD_A = "aabbccdd-1001-2002-3003-aabbccdd2001";
      const AUD_B = "aabbccdd-1001-2002-3003-aabbccdd2002";
      // Fake sc serving the event audience tables.
      function tableBuilder(table: string): any {
        const rows =
          table === "event_roles" ? [{ user_id: AUD_A }]
          : table === "event_rsvps" ? [{ user_id: AUD_B, status: "going" }]
          : [];
        const b: any = new Proxy(function () {}, {
          get(_t, prop) {
            if (prop === "then") return (onF: any) => Promise.resolve({ data: rows, error: null }).then(onF);
            if (prop === "maybeSingle" || prop === "single") {
              return () => Promise.resolve({
                data: table === "events" ? { host_id: CALLER_ID, title: "Sunset Rooftop Mixer" } : null,
                error: null,
              });
            }
            return () => b;
          },
        });
        return b;
      }
      const sc: any = { from: (t: string) => tableBuilder(t) };
      const notified: any[] = [];
      _setTestEventDeps({
        getPrefs: async (_sc: any, uid: string) => ({
          whoCanCall: "people_i_message", allowRentABuddyCalls: true, allowVideoCalls: true,
          incomingCallNotifications: uid !== AUD_B, // B opted out
        }),
        notify: async (_sc: any, input: any) => { notified.push(input); },
      } as any);
      try {
        await announceEventRoomStarted(sc, {
          id: "call-evt-1", callType: "group_voice", contextType: "event", contextId: EVENT_ID,
          threadId: null, startedBy: CALLER_ID, status: "active",
          startedAt: new Date().toISOString(), connectedAt: new Date().toISOString(),
          endedAt: null, roomName: "pcall_evt",
        } as any, CALLER_ID);
        // Starter (host) excluded; AUD_B opted out → exactly one notification.
        assert.equal(notified.length, 1);
        assert.equal(notified[0].userId, AUD_A);
        assert.equal(notified[0].eventType, "call.event_room_started");
        assert.equal(notified[0].params.eventTitle, "Sunset Rooftop Mixer");
      } finally {
        _setTestEventDeps(null);
      }
    });
  });
});

// ── Real store adapter projection guard ──────────────────────────────────────
// The reviewer-flagged bug class: hand_raised_at written by /hand but missing
// from the read projection. This pins the LIVE adapter's participant select.
describe("callStoreAdapter participant projection", () => {
  it("getParticipants selects hand_raised_at and maps it to handRaisedAt", async () => {
    const { makeCallStore } = await import("../lib/calls/callStoreAdapter.js");
    let selected = "";
    const sc: any = {
      from: () => ({
        select: (cols: string) => {
          selected = cols;
          return {
            eq: async () => ({
              data: [{
                call_id: "c1", user_id: "u1", role: "listener", status: "joined",
                invited_at: null, joined_at: null, left_at: null,
                hand_raised_at: "2026-07-19T00:00:00.000Z",
              }],
              error: null,
            }),
          };
        },
      }),
    };
    const rows = await makeCallStore(sc).getParticipants("c1");
    assert.ok(selected.includes("hand_raised_at"), "participant read projection must include hand_raised_at");
    assert.equal(rows[0]!.handRaisedAt, "2026-07-19T00:00:00.000Z");
  });
});

// ── Phase 6 hardening: route-level race & security cases ────────────────────

describe("direct-call double-tap dedupe", () => {
  beforeEach(() => wireDeps());

  it("a second start while the first is still ringing reuses the SAME session (no second ring)", async () => {
    let pushes = 0;
    _setTestPushDeps({
      getPrefs: async () => ({
        whoCanCall: "people_i_message", allowRentABuddyCalls: true,
        allowVideoCalls: true, incomingCallNotifications: true,
      } as any),
      notify: async () => { pushes++; },
    });
    try {
      const first = await req("POST", "/api/calls", startBody);
      assert.equal(first.status, 201);
      const second = await req("POST", "/api/calls", startBody);
      assert.equal(second.status, 200, "dedupe returns a grant, not a new creation");
      assert.equal(second.body.session.id, first.body.session.id);
      assert.equal(store.__sessions.size, 1, "exactly one session exists");
      // Give the fire-and-forget push a beat, then confirm one delivery max.
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(pushes <= 1, `duplicate start must not re-push (got ${pushes})`);
    } finally {
      _setTestPushDeps(null);
    }
  });

  it("after the call ends, a new start creates a fresh session again", async () => {
    const first = await req("POST", "/api/calls", startBody);
    await req("POST", `/api/calls/${first.body.session.id}/end`, undefined, CALLER_TOKEN);
    const again = await req("POST", "/api/calls", startBody);
    assert.equal(again.status, 201);
    assert.notEqual(again.body.session.id, first.body.session.id);
  });
});

describe("callGatewayAdapter — startsInLastHour error path", () => {
  it("returns MAX_STARTS_PER_HOUR (fail-closed) when the count query errors", async () => {
    // Simulate a DB outage: the count query returns an error.
    const errorClient: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            gte: () => Promise.resolve({ count: null, error: { message: "connection refused" } }),
          }),
        }),
      }),
    };
    const gw = makeCallGateway(errorClient);
    const result = await gw.startsInLastHour("any-user-id");
    assert.equal(
      result,
      CALL_CONFIG.MAX_STARTS_PER_HOUR,
      "fail-closed: must return the ceiling so callers deny the start, not 0",
    );
  });

  it("call start is denied 429 when the DB count query errors (fail-closed end-to-end)", async () => {
    // Gateway throws the ceiling value when the count errors — route must deny.
    wireDeps({ startsInLastHour: async () => CALL_CONFIG.MAX_STARTS_PER_HOUR });
    _resetRateLimit(); // fresh instance: no in-memory history
    const r = await req("POST", "/api/calls", startBody);
    assert.equal(r.status, 429);
    assert.equal(r.body.reason, "rate_limited");
    assert.equal(store.__sessions.size, 0, "no session created when ceiling is hit via fail-closed");
  });
});

// ── callGatewayAdapter DB error paths (fail-closed) ──────────────────────────

/**
 * Builds a Supabase-style fake client whose query chains always resolve to a
 * DB error at every terminal step (then / maybeSingle / single / limit).
 * Used to verify that each gateway method denies access rather than granting
 * it when the database is unavailable.
 */
function makeAlwaysErrorClient(message = "simulated DB outage"): any {
  const errResult = { data: null, error: { message }, count: null };
  const chain: any = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (onF: any) => Promise.resolve(errResult).then(onF);
      if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(errResult);
      if (prop === "limit") return () => Promise.resolve(errResult);
      return () => chain;
    },
    apply() { return chain; },
  });
  return { from: () => chain };
}

describe("callGatewayAdapter — DB error paths (fail-closed)", () => {
  it("getCallPreferences returns deny-all when the preferences query errors", async () => {
    const gw = makeCallGateway(makeAlwaysErrorClient());
    const prefs = await gw.getCallPreferences("any-user-id");
    assert.equal(prefs.whoCanCall, "nobody",
      "fail-closed: DB outage must deny all callers, not fall back to permissive defaults");
    assert.equal(prefs.allowRentABuddyCalls, false,
      "fail-closed: RAB calls must be denied when preferences cannot be read");
    assert.equal(prefs.allowVideoCalls, false,
      "fail-closed: video calls must be denied when preferences cannot be read");
  });

  it("call start is denied (403 not_allowed_to_call) when the preferences query errors", async () => {
    // Route-level confirmation: fail-closed preferences → whoCanCall=no_one → deny.
    wireDeps({
      getCallPreferences: async () => ({
        whoCanCall: "nobody" as const,
        allowRentABuddyCalls: false,
        allowVideoCalls: false,
      }),
    });
    const r = await req("POST", "/api/calls", startBody);
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "callee_calls_disabled",
      "fail-closed preferences must cause the engine to deny the start");
    assert.equal(store.__sessions.size, 0, "no session persisted when denied by fail-closed preferences");
  });

  it("wasRemovedFromCall says that it could not read, not that somebody was removed, when the query errors or throws", async () => {
    const throwing: any = { from: () => { throw new Error("simulated DB outage"); } };
    for (const client of [makeAlwaysErrorClient(), throwing]) {
      assert.equal(await makeCallGateway(client).wasRemovedFromCall("call-id", "user-id"), "unreadable");
    }
  });

  it("join is denied when the removal could not be read (503 to try again), and when there was one (403)", async () => {
    // Fail-closed either way: a kicked participant must not get back in during a DB outage.
    const id = (await req("POST", "/api/calls", groupStartBody)).body.session.id;
    const unread = makeCallGateway(makeAlwaysErrorClient());
    for (const [wasRemovedFromCall, answer] of [
      [(callId: string, userId: string) => unread.wasRemovedFromCall(callId, userId), [503, "degraded_unavailable", true]],
      [async () => true, [403, "removed_from_room", undefined]],
    ] as const) {
      wireDepsKeepStore({ wasRemovedFromCall });
      const tokens = mintedTokens.length;
      const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
      assert.deepEqual([r.status, r.body.reason, r.body.retryable], answer);
      assert.deepEqual([r.body.token, mintedTokens.length], [undefined, tokens], "must lock out the user, not let them rejoin silently");
      assert.equal(await store.getParticipant(id, CALLEE_ID), null, "and no seat is taken");
    }
  });

  it("lastDeclineAt returns a current timestamp (fail-closed) when the query errors", async () => {
    const before = Date.now();
    const gw = makeCallGateway(makeAlwaysErrorClient());
    const result = await gw.lastDeclineAt("caller-id", "callee-id", "thread-id");
    const after = Date.now();
    assert.ok(result !== null,
      "fail-closed: must return a timestamp, not null, so the cooldown is enforced");
    assert.ok(result! >= before && result! <= after,
      "fail-closed: timestamp must be current so the caller waits the full cooldown");
  });

  it("call start is denied (429 redial_cooldown) when the decline-history query errors", async () => {
    // Route-level: fail-closed lastDeclineAt → cooldown enforced.
    wireDeps({ lastDeclineAt: async () => Date.now() - 1_000 }); // 1 s ago = within cooldown
    _resetRateLimit();
    const r = await req("POST", "/api/calls", startBody);
    assert.equal(r.status, 429);
    assert.equal(r.body.reason, "redial_cooldown",
      "fail-closed lastDeclineAt must impose the cooldown, not allow immediate redial");
  });

  it("isActiveCrewMember returns false (denied) when requireTripMember throws", async () => {
    const throwingClient: any = {
      from: () => { throw new Error("simulated DB outage"); },
    };
    const gw = makeCallGateway(throwingClient);
    const result = await gw.isActiveCrewMember("trip-id", "user-id");
    assert.equal(result, false,
      "fail-closed: a DB outage must never silently grant crew membership");
  });

  it("group start is denied (403 not_crew_member) when isActiveCrewMember errors", async () => {
    // Route-level: fail-closed isActiveCrewMember → engine returns not_crew_member.
    wireDeps({ isActiveCrewMember: async () => false });
    const r = await req("POST", "/api/calls", {
      contextType: "trip_crew", callType: "group_voice", contextId: "trip-1",
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "not_crew_member",
      "fail-closed isActiveCrewMember must deny the group start, not let it proceed");
    assert.equal(store.__sessions.size, 0, "no session persisted when denied by fail-closed crew check");
  });

  it("eventRoomIneligibility returns 'not_event_eligible' (denied) when an event query throws", async () => {
    const throwingClient: any = {
      from: () => { throw new Error("simulated DB outage"); },
    };
    const gw = makeCallGateway(throwingClient);
    const result = await gw.eventRoomIneligibility("event-id", "user-id");
    assert.equal(result, "not_event_eligible",
      "fail-closed: a DB outage must never silently grant event room access");
  });

  it("event room join is denied (403 not_event_eligible) when eventRoomIneligibility errors", async () => {
    // Route-level: fail-closed eventRoomIneligibility → engine denies join.
    const id = await startEventRoom();
    wireDepsKeepStore({ eventRoomIneligibility: async () => "not_event_eligible" });
    const r = await req("POST", `/api/calls/${id}/join`, {}, CALLEE_TOKEN);
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "not_event_eligible",
      "fail-closed eventRoomIneligibility must deny the join, not let it proceed silently");
  });
});

describe("block landing mid-ring", () => {
  beforeEach(() => wireDeps());

  it("accept is denied, without naming the block, when a block lands between start and accept", async () => {
    const r = await req("POST", "/api/calls", startBody);
    assert.equal(r.status, 201);
    const id = r.body.session.id;
    // The block lands mid-ring: the engine's join-time re-check must catch it.
    wireDepsKeepStore({ isBlockedEither: async () => true });
    const accept = await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
    assert.equal(accept.status, 403);
    assert.equal(accept.body.reason, "messaging_not_permitted");
    assert.equal(store.__sessions.get(id)!.status, "ringing", "session stays for the block hook / sweep to settle");
  });

  it("an ended session can never be reused for a fresh grant", async () => {
    const r = await req("POST", "/api/calls", startBody);
    const id = r.body.session.id;
    await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
    await req("POST", `/api/calls/${id}/end`, undefined, CALLER_TOKEN);
    const again = await req("POST", `/api/calls/${id}/accept`, {}, CALLEE_TOKEN);
    assert.equal(again.status, 403);
    assert.equal(again.body.reason, "room_terminated");
  });
});

describe("a call that could not be read", () => {
  const CALL = "aabbccdd-1001-2002-3003-aabbccdd2001", PATH = `/api/calls/${CALL}`;
  type Seats = Array<[string, string]>;
  const DIRECT: Seats = [[CALLER_ID, "joined"], [CALLEE_ID, "ringing"]], GROUP: Seats = [[CALLER_ID, "joined"], [CALLEE_ID, "joined"]];

  /** One call in a small database, read and written by the real store. `failing` numbers the reads of the call that fail. */
  function stored(status: string, seats: Seats, failing: number[], meanwhile?: string) {
    const contextType = seats === DIRECT ? "telegraph_dm" : "trip_crew", now = new Date().toISOString();
    let changes = 0;
    const w = world({
      fail: (op) => {
        if (op.table !== "call_sessions") return false;
        if (op.kind === "update" && meanwhile && changes++ === 0) w.tables.call_sessions![0]!.status = meanwhile; // somebody else is first
        return op.kind === "select" && failing.includes(op.n);
      },
      rpc: (_name, args) => {
        const alone = !w.tables.call_participants!.some((p) => p.status === "joined");
        if (alone) Object.assign(w.tables.call_sessions![0]!, { status: "ended", ended_at: args.p_ended });
        return { data: alone, error: null };
      },
    });
    w.tables.call_sessions = [{ id: CALL, call_type: seats === DIRECT ? "voice" : "group_voice", context_type: contextType, context_id: "x", thread_id: THREAD_ID, room_name: "room", started_by: CALLER_ID, status, started_at: now, connected_at: null, ended_at: null }];
    w.tables.call_participants = seats.map(([user_id, seat]) => ({ call_id: CALL, user_id, role: "participant", status: seat, join_id: null, join_id_required: false }));
    wireDeps();
    store = makeCallStore(w.sc) as unknown as typeof store;
    wireDepsKeepStore({});
    return w;
  }
  beforeEach(() => { _setTestClient(makeFakeAuthClient(), true); _setTestServiceClient(makeFakeAuthClient()); });

  for (const [action, method, path, token, status, seats] of [
    ["accept", "POST", "/accept", CALLEE_TOKEN, "ringing", DIRECT], ["decline", "POST", "/decline", CALLEE_TOKEN, "ringing", DIRECT],
    ["end", "POST", "/end", CALLER_TOKEN, "active", DIRECT], ["join", "POST", "/join", CALLER_TOKEN, "active", DIRECT],
    ["leave", "POST", "/leave", CALLER_TOKEN, "active", GROUP], ["open", "GET", "", CALLER_TOKEN, "active", DIRECT],
    ["mute", "POST", `/participants/${CALLEE_ID}/mute`, CALLER_TOKEN, "active", GROUP],
  ] as const) {
    it(`${action}: a failed read is a 503 to try again, not "no such call", and changes nothing`, async () => {
      const w = stored(status, seats, [1]);
      const r = await req(method, `${PATH}${path}`, method === "GET" ? undefined : {}, token);
      assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true], JSON.stringify(r.body));
      assert.deepEqual([w.writes, w.tables.call_sessions![0]!.status, mintedTokens], [[], status, []]);
    });
  }

  it("a call that does not exist is still not found", async () => {
    const w = stored("active", DIRECT, []);
    w.tables.call_sessions = [];
    for (const action of ["accept", "end", "join"]) {
      const r = await req("POST", `${PATH}/${action}`, {}, CALLEE_TOKEN);
      assert.deepEqual([r.status, r.body.reason], [404, "context_not_found"], action);
    }
  });

  for (const [action, token, before, seats, after] of [
    ["accept", CALLEE_TOKEN, "ringing", DIRECT, "active"], ["decline", CALLEE_TOKEN, "ringing", DIRECT, "declined"],
    ["end", CALLER_TOKEN, "ringing", DIRECT, "canceled"], ["end", CALLER_TOKEN, "active", DIRECT, "ended"],
    ["leave", CALLER_TOKEN, "active", GROUP, "active"], ["leave", CALLER_TOKEN, "active", [[CALLER_ID, "joined"], [CALLEE_ID, "left"]] as Seats, "ended"],
  ] as const) {
    it(`${action} of a call that is ${before}: the change stands when only the read after it fails (${after})`, async () => {
      const w = stored(before, seats, [2]);
      const r = await req("POST", `${PATH}/${action}`, {}, token);
      assert.deepEqual([r.status, action === "accept" ? r.body.session?.status : r.body.status, w.tables.call_sessions![0]!.status], [200, after, after], JSON.stringify(r.body));
      if (action === "accept") assert.equal(r.body.token, "test-token");
    });
  }

  for (const [action, token, meanwhile] of [["accept", CALLEE_TOKEN, "canceled"], ["decline", CALLEE_TOKEN, "active"], ["end", CALLER_TOKEN, "active"]] as const) {
    it(`${action}: when somebody else was first and the read after it fails, nothing is claimed`, async () => {
      stored("ringing", DIRECT, [2], meanwhile);
      const r = await req("POST", `${PATH}/${action}`, {}, token);
      assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true], JSON.stringify(r.body));
    });
  }

  for (const [action, token, status, seats] of [["accept", CALLEE_TOKEN, "ringing", DIRECT], ["join", CALLER_TOKEN, "active", GROUP]] as const) {
    it(`${action}: whether the call is over could not be read: a 503 to try again, not "it is over", and nothing changes`, async () => {
      for (const [failing, stands, answer] of [[[2], status, [503, "degraded_unavailable", true]], [[], "ended", [403, "room_terminated", undefined]]] as const) {
        const w = stored(status, seats, [...failing]);
        const real = makeCallGateway(w.sc);
        wireDepsKeepStore({ isSessionTerminated: async (id) => { if (stands === "ended") w.tables.call_sessions![0]!.status = "ended"; return real.isSessionTerminated(id); } });
        const r = await req("POST", `${PATH}/${action}`, {}, token);
        assert.deepEqual([r.status, r.body.reason, r.body.retryable], answer, JSON.stringify(r.body));
        assert.deepEqual([w.writes, w.tables.call_sessions![0]!.status], [[], stands]);
      }
    });
  }

  for (const [what, body, seats] of [
    ["a direct call", { contextType: "telegraph_dm", callType: "voice", threadId: THREAD_ID, calleeId: CALLEE_ID }, DIRECT],
    ["a crew call", { contextType: "trip_crew", callType: "group_voice", contextId: "x" }, GROUP],
  ] as const) {
    it(`start of ${what}: whether there is one already could not be read: a 503 to try again, and none is made`, async () => {
      const w = stored("active", seats, [1]);
      const r = await req("POST", "/api/calls", body);
      assert.deepEqual([r.status, r.body.reason, r.body.retryable], [503, "degraded_unavailable", true], JSON.stringify(r.body));
      assert.deepEqual([w.writes, w.tables.call_sessions!.length, mintedTokens], [[], 1, []]);
    });
  }

  it("start of a direct call: a fault that is not a failed read is still a 500", async () => {
    stored("ringing", DIRECT, []);
    store.findOpenDirectSessionsBetween = async () => { throw new TypeError("a mistake"); };
    const r = await req("POST", "/api/calls", { contextType: "telegraph_dm", callType: "voice", threadId: THREAD_ID, calleeId: CALLEE_ID });
    assert.deepEqual([r.status, r.body.error], [500, "internal_error"]);
  });
});

describe("event room control receipts", () => {
  it("separates unavailable media, empty audio, partial mute and a verified removal", async (t) => {
    const { RoomServiceClient } = await import("livekit-server-sdk");
    const { makeRoomAdmin } = await import("../lib/calls/livekitService.js");
    const media = makeRoomAdmin({url:"http://127.0.0.1:9",apiKey:"local",apiSecret:"local"});
    const sdk = RoomServiceClient.prototype;
    let roster: unknown[] | null = null;
    t.mock.method(sdk, "listParticipants", async () => {
      if (!roster) throw new Error("offline");
      return roster;
    });
    const attempted: string[] = [];
    t.mock.method(sdk, "mutePublishedTrack", async (_room:string, _id:string, sid:string) => {
      attempted.push(sid);
      return {sid, muted:sid !== "two"};
    });
    t.mock.method(sdk, "removeParticipant", async () => { throw new Error("endpoint not found"); });
    const mute = () => media.muteParticipantAudio("room", "one");
    const remove = () => media.removeParticipant("room", "one");
    await assert.rejects(mute);
    await assert.rejects(remove);
    roster = [{identity:"one", tracks:[{type:0,sid:"two"},{type:0,sid:"one"},{type:1,sid:"skip"}]}];
    await assert.rejects(mute);
    assert.deepEqual(attempted, ["two","one"]);
    await assert.rejects(remove);
    roster = [{identity:"one",tracks:[{type:0,sid:"one"}]}];
    await mute();
    roster = [];
    await remove();
    await mute();
    assert.deepEqual(attempted, ["two","one","one"]);
  });

  it("takes the publish grant away with a confirmed receipt, or confirms that nobody is there", async (t) => {
    const { RoomServiceClient } = await import("livekit-server-sdk");
    const { makeRoomAdmin } = await import("../lib/calls/livekitService.js");
    const media = makeRoomAdmin({url:"http://127.0.0.1:9",apiKey:"local",apiSecret:"local"});
    const sdk = RoomServiceClient.prototype;
    let reply: any = null, roster: any[] | null = null; const sent: unknown[] = [];
    t.mock.method(sdk, "updateParticipant", async (...args: unknown[]) => { sent.push(args); if (!reply) throw new Error("participant not found"); return reply; });
    t.mock.method(sdk, "listParticipants", async () => { if (!roster) throw new Error("offline"); return roster; });
    const revoke = () => media.revokeParticipantPublish("room", "one");
    await assert.rejects(revoke, "no reply and no roster");
    roster = [{identity:"one", permission:{canPublish:true}}];
    await assert.rejects(revoke, "still able to publish");
    reply = {identity:"one", permission:{canPublish:true}};
    await assert.rejects(revoke, "a receipt that still grants publishing");
    reply = {identity:"one", permission:{canPublish:false}};
    await revoke();
    assert.deepEqual(sent.at(-1), ["room", "one", {permission:{canSubscribe:true, canPublish:false, canPublishData:true}}]);
    reply = null; roster = [{identity:"two", permission:{canPublish:true}}];
    await revoke();
    assert.deepEqual(await media.listParticipantIds("room"), ["two"]);
  });

  it("checks each participant write receipt and protects removal across a concurrent leave", async () => {
    const { makeCallStore } = await import("../lib/calls/callStoreAdapter.js");
    const filters = new Map<string,unknown>();
    let receipt: Record<string,unknown> | null = null;
    const query = {
      update() { filters.clear(); return this; },
      eq(key:string, value:unknown) { filters.set(key,value); return this; },
      in(key:string, values:string[]) { filters.set(key,values); return this; },
      select() { return this; },
      async single() { return { data:receipt, error:null }; },
    };
    const adapter = makeCallStore({from: () => query} as any);
    const cases = [
      { write: () => adapter.setParticipantStatus("room","one","removed"), row:{status:"removed"} },
      { write: () => adapter.setParticipantRole("room","one","speaker"), row:{role:"speaker"} },
      { write: () => adapter.setHandRaised("room","one",true,"listener"), row:{hand_raised_at:"2026-12-16T15:00:00Z"} },
    ];
    for (const test of cases) {
      receipt = null;
      await assert.rejects(test.write);
      assert.deepEqual(filters.get("status"), "status" in test.row ? ["joined","left"] : "joined");
      assert.equal(filters.get("user_id"), "one");
      assert.equal(filters.get("call_id"), "room");
      assert.deepEqual(filters.get("role"), 'hand_raised_at' in test.row ? "listener" : ["speaker","listener","participant"]);
      receipt = {user_id:"other", ...test.row};
      await assert.rejects(test.write);
      receipt = {user_id:"one", ...test.row};
      await test.write();
    }
  });
});

// ── A new room nobody was admitted to, while the database does not answer ─────
// The plain read and close are for a database without the two functions of 4339. After a timeout the functions may
// still work for somebody else, who would be thrown out of a room that a read a moment earlier called empty.

const failure = (code: string, message: string) => Object.assign(new Error(message), { code });
const MISSING = failure("PGRST202", "Could not find the function"), TIMEOUT = failure("57014", "canceling statement due to statement timeout");

describe("a new group room without its starter (4339)", () => {
  beforeEach(() => {
    _setTestClient(makeFakeAuthClient(), true);
    _setTestServiceClient(makeFakeAuthClient());
    wireDeps();
  });

  for (const [name, admission, close, left] of [
    ["both functions are missing: closed after a plain read", MISSING, MISSING, "ended"],
    ["the admission timed out, the atomic close works: closed by it", TIMEOUT, null, "ended"],
    ["the functions are missing, but the close timed out: left to the sweep", MISSING, TIMEOUT, "active"],
    ["the admission timed out and the close is missing: left to the sweep", TIMEOUT, MISSING, "active"],
    ["both timed out: left to the sweep", TIMEOUT, TIMEOUT, "active"],
  ] as const) {
    it(name, async () => {
      store.admitGroup = async () => { throw admission; };
      const apply = store.applyTransition.bind(store);
      store.applyTransition = async (id, from, to, patch, onlyIfEmpty) => {
        if (onlyIfEmpty && close) throw close;
        return apply(id, from, to, patch, onlyIfEmpty);
      };
      const r = await req("POST", "/api/calls", groupStartBody);
      assert.ok(r.status >= 500, JSON.stringify(r.body));
      assert.deepEqual([...store.__sessions.values()].map((s) => s.status), [left]);
      assert.deepEqual(store.__history, []);
    });
  }

  it("tells a function that is not there from one that gave no answer", async () => {
    const { isGroupFunctionUnavailable, makeCallStore } = await import("../lib/calls/callStoreAdapter.js");
    const iso = new Date().toISOString();
    for (const [error, missing] of [
      [{ code: "PGRST202", message: "Could not find the function" }, true],
      [{ code: "42883", message: "function does not exist" }, true],
      [{ code: "SCHEMA_MISSING", message: "This feature is awaiting its database upgrade." }, true],
      [{ code: "42501", message: "permission denied for function NAME" }, true],
      [{ code: "42501", message: "permission denied for function another_one" }, false],
      [{ code: "SCHEMA_UNKNOWN", message: "Database readiness unavailable." }, false],
      [{ code: "57014", message: "canceling statement due to statement timeout" }, false],
      [{ code: "", message: "TypeError: fetch failed" }, false],
    ] as const) {
      for (const [fn, run] of [
        ["admit_group_call", (s: CallStoreEx) => s.admitGroup("call", CALLER_ID, "join", "host", undefined, true)],
        ["end_empty_group_call", (s: CallStoreEx) => s.applyTransition("call", "active", "ended", { endedAt: iso }, true)],
      ] as const) {
        const answer = { ...error, message: error.message.replace("NAME", fn) };
        await assert.rejects(run(makeCallStore({ rpc: async () => ({ data: null, error: answer }) } as never)), (err: any) => {
          assert.equal(isGroupFunctionUnavailable(err, fn), missing, `${fn}: ${answer.code} ${answer.message}`);
          assert.deepEqual([err.code, err.status, err.message], ["degraded_unavailable", 503, "Call status is temporarily unavailable."]);
          return true;
        });
      }
    }
  });
});
