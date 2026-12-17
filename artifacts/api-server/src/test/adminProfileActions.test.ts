/**
 * Admin profile action tests — Phase 3 additions
 *
 * Routes under test (artifacts/api-server/src/routes/admin.ts):
 *   GET    /admin/users/:userId/summary
 *   POST   /admin/users/:userId/verify
 *   POST   /admin/users/:userId/unverify
 *   POST   /admin/users/:userId/warn
 *   POST   /admin/users/:userId/restrict
 *   POST   /admin/users/:userId/suspend
 *   POST   /admin/users/:userId/ban
 *   POST   /admin/users/:userId/restore
 *   DELETE /admin/users/:userId/avatar
 *   DELETE /admin/users/:userId/cover
 *   GET    /admin/reports
 *   POST   /admin/reports/:id/resolve
 *   POST   /admin/reports/:id/dismiss
 *   GET    /admin/deletion-requests
 *   POST   /admin/deletion-requests/:id/execute
 *
 * Run: node --import tsx/esm --test src/test/adminProfileActions.test.ts
 */
import { workerReply } from "./helpers/deletionTransitionFixture.js";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import adminRouter from "../routes/admin.js";

// ── Constants ─────────────────────────────────────────────────────────────────

const FAKE_TOKEN     = "fake.jwt.token";
const TARGET_USER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const ADMIN_USER_ID  = "bbbbbbbb-0000-0000-0000-000000000002";
const REPORT_ID      = "cccccccc-0000-0000-0000-000000000003";
const DELETION_REQ_ID = "dddddddd-0000-0000-0000-000000000004";

const REVIEW = {
  deletionRequestId: DELETION_REQ_ID,
  requestedAt: "2026-10-01T00:00:00.123456+00:00",
  scheduledAt: "2026-10-31T00:00:00.123456+00:00",
};
const PENDING = { deletion_request_id: DELETION_REQ_ID, user_id: TARGET_USER_ID,
  requested_at: REVIEW.requestedAt, scheduled_at: REVIEW.scheduledAt, status: "pending" };
const EXECUTE = `/admin/deletion-requests/${TARGET_USER_ID}/execute`;

// ── HTTP helper ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;
const errorFields: unknown[] = [];

function req(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const r = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname + url.search,
        method,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${FAKE_TOKEN}`,
          ...(method === "DELETE" ? {} : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Fake client builder ───────────────────────────────────────────────────────

function makeFakeClient(opts: {
  role?: string;
  captureInserts?: any[];
  captureUpdates?: any[];
  profiles?: Record<string, unknown>[];
  reports?: Record<string, unknown>[];
  deletionRequests?: Record<string, unknown>[];
  onAudit?: () => void;
  onAuthDelete?: () => void;
  effects?: string[];
  loseStart?: boolean;
  checkpointFault?: "missing" | "lost" | "wrong-token";
  authReply?: "lost" | "absent" | "missing" | "wrong";
  completionReply?: "lost" | "wrong-count" | "failed";
  accountStates?: Record<string, unknown>[];
}) {
  const {
    role = "admin",
    captureInserts = [],
    captureUpdates = [],
    profiles = [
      { id: ADMIN_USER_ID, role: "admin" },
      { id: TARGET_USER_ID, handle: "target", name: "Target User", avatar_url: null, cover_photo_url: null, role: "user", verified: false, verification_status: "unverified", account_status: "active", created_at: new Date().toISOString() },
    ],
    reports = [
      { id: REPORT_ID, reporter_id: "e1e1e1e1-0000-0000-0000-000000000001", target_type: "user", target_id: TARGET_USER_ID, reason_code: "spam", severity: "low", status: "open", created_at: new Date().toISOString(), reviewed_at: null, reviewed_by: null, moderation_notes: null },
    ],
    deletionRequests = [
      { ...PENDING },
    ],
    accountStates = [],
    failInsertsOn = null as string | null,
  } = opts;

  function builder(table: string, rows: unknown[]) {
    let _rows = [...rows];
    let pendingPatch: Record<string, unknown> | undefined;
    function read() {
      if (pendingPatch) {
        if (opts.completionReply === "failed") return [];
        _rows = _rows.map((row: any) => Object.assign(row, pendingPatch));
        if (opts.completionReply === "wrong-count") Object.assign(_rows[0] as object, { deleted_counts: { incorrect: 2 } });
        if (opts.completionReply) throw new Error("Lost write reply");
      }
      pendingPatch = undefined;
      return _rows;
    }
    let _failed = false;
    const DB_ERR = { message: "simulated audit write failure", code: "XX000" };
    const b: any = {
      select:      () => b,
      insert:      (data: any) => {
        captureInserts.push({ table, data });
        if (table === "moderation_actions") opts.onAudit?.();
        if (failInsertsOn === table) { _failed = true; return b; }
        _rows = Array.isArray(data) ? data : [data];
        return b;
      },
      update:      (data: any) => { captureUpdates.push({ table, data }); if (table === "user_deletion_requests") pendingPatch = data;
        else _rows = _rows.map((r: any) => ({ ...r, ...data }));
        return b; },
      upsert:      (data: any, opts?: any) => { captureUpdates.push({ table, data, op: "upsert", opts }); _rows = Array.isArray(data) ? data : [data]; return b; },
      delete:      () => { opts.effects?.push("delete:" + table); _rows = []; return b; },
      eq:          (col: string, val: unknown) => {
        if (table === "user_deletion_requests") _rows = _rows.filter(row => (row as Record<string, unknown>)[col] === val);
        if (table === "profiles" && col === "id") _rows = _rows.filter(row => (row as { id?: unknown }).id === val);
        return b;
      },
      neq:         () => b,
      is:          () => b,
      ilike:       () => b,
      not:         () => b,
      in:          () => b,
      or:          (expr: string) => {
        if (table === "user_deletion_requests") {
          assert.equal(expr, `user_id.eq.${TARGET_USER_ID},user_id.is.null`);
          _rows = _rows.filter((row: any) => row.user_id === null || row.user_id === TARGET_USER_ID);
        }
        return b;
      },
      gt:          () => b,
      gte:         () => b,
      order:       () => b,
      limit:       (n: number) => { if (table === "user_account_states") _rows = _rows.slice(0, n); return b; },
      range:       () => b,
      then:        (resolve: any) => Promise.resolve(_failed ? { data: null, error: DB_ERR, count: 0 } : { data: read(), error: null, count: _rows.length }).then(resolve),
      maybeSingle: () => Promise.resolve(_failed ? { data: null, error: DB_ERR } : { data: read()[0] ?? null, error: null }),
      single:      () => Promise.resolve(_failed ? { data: null, error: DB_ERR } : { data: { ...(_rows[0] as any ?? {}), id: "new-row-id", performed_by: ADMIN_USER_ID, created_at: new Date().toISOString() }, error: null }),
    };
    return b;
  }

  const storage: any = {
    from: () => ({ remove: () => Promise.resolve({ error: null }) }),
  };

  return {
    from: (table: string) => {
      if (table === "profiles")               return builder(table, profiles);
      if (table === "reports")                return builder(table, reports);
      if (table === "user_deletion_requests") return builder(table, deletionRequests);
      if (table === "user_account_states")    return builder(table, accountStates);
      if (table === "moderation_actions")     return builder(table, []);
      if (table === "trust_restrictions")     return builder(table, []);
      return builder(table, []);
    },
    storage,
    // The cascade's SECURITY DEFINER erasures run as RPCs, not as PostgREST
    // deletes: erase_intel_for_actor (IG-02 append-only contributions) and
    // erase_memory_for_user (derived memory, 2190). erase_derived_memory is a
    // FATAL step for the same reason the auth-user deletion below is — leaving
    // derived personal memory behind after a deletion request is a privacy
    // failure — so without this stub the execute endpoint would (correctly)
    // refuse to mark the request completed.
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn !== "account_deletion_transition" && fn !== "account_deletion_auth_checkpoint") return { data: null, error: null };
      if (opts.checkpointFault === "missing" && fn === "account_deletion_auth_checkpoint") {
        return { data: null, error: { code: "PGRST202" } };
      }
      const reply = workerReply(deletionRequests[0],args);
      if (reply.data.state === "prepared") {
        if (opts.checkpointFault === "lost") throw new Error("Lost checkpoint reply");
        if (opts.checkpointFault === "wrong-token") return { data: { ...reply.data, token: "other" }, error: null };
      }
      if (opts.loseStart && reply.data.state === "executing") throw new Error("Lost start reply");
      return reply;
    },
    auth: {
      getUser: () => Promise.resolve({ data: { user: { id: ADMIN_USER_ID } }, error: null }),
      // The deletion cascade removes the Supabase Auth user as a FATAL step —
      // without this stub the execute endpoint would (correctly) refuse to
      // mark the request completed.
      admin: {
        deleteUser: (_id: string) => {
          opts.effects?.push("auth");
          opts.onAuthDelete?.();
          if (opts.authReply === "lost" || opts.authReply === "absent") return Promise.reject(new Error("Lost Auth reply"));
          if (opts.authReply === "missing") return Promise.resolve({ data: {}, error: null });
          return Promise.resolve({ data: { user: { id: opts.authReply === "wrong" ? ADMIN_USER_ID : _id } }, error: null });
        },
        getUserById: async (id: string) => {
          assert.equal(id, TARGET_USER_ID);
          opts.effects?.push("lookup");
          return { data: { user: null }, error: { status: 404, code: opts.authReply === "absent" ? "user_not_found" : "not_found" } };
        },
        // The ban / suspend / restore session lock (lib/accountModeration.ts).
        updateUserById: (_id: string, _attrs: any) => Promise.resolve({ data: {}, error: null }),
      },
    },
  } as any;
}

function setClient(captureInserts: any[] = [], captureUpdates: any[] = [], extra: Partial<Parameters<typeof makeFakeClient>[0]> = {}) {
  const c = makeFakeClient({ captureInserts, captureUpdates, ...extra });
  _setTestClient(c, true);
  _setTestServiceClient(c);
}

// ── Server setup ──────────────────────────────────────────────────────────────

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => {
    r.log = { info: () => {}, warn: () => {}, error: (fields: unknown) => errorFields.push(fields), debug: () => {} };
    next();
  });
  app.use(adminRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as any;
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => server.close());

// ── Tests: user summary ───────────────────────────────────────────────────────

describe("GET /admin/users/:userId/summary", () => {
  it("uses enforcement state beyond the ten-row display history without changing profile status", async () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ state: "other-" + i, expires_at: null }));
    setClient([], [], { accountStates: [...recent, { state: "banned", expires_at: null }, { state: "suspended", expires_at: null }] });
    const { status, body } = await req("GET", `/admin/users/${TARGET_USER_ID}/summary`);
    assert.equal(status, 200);
    assert.equal(body.profile.account_status, "active");
    assert.deepEqual(body.accountStates, recent);
    assert.equal(body.accessSnapshot.restriction.kind, "banned");
    assert.ok(Number.isFinite(Date.parse(body.accessSnapshot.checkedAt)));
  });

  it("distinguishes revoked history, active interactions-only limits and a malformed suspension end", async () => {
    const ended = { state: "banned", expires_at: "2020-01-01T00:00:00Z" };
    setClient([], [], { accountStates: [ended, { state: "restricted", expires_at: null }] });
    const path = `/admin/users/${TARGET_USER_ID}/summary`;
    const first = await req("GET", path);
    assert.equal(first.body.accessSnapshot.restriction.kind, "none");
    assert.equal(first.body.accessSnapshot.interactionsRestricted, true);
    setClient([], [], { accountStates: [ended, { state: "suspended", expires_at: "bad date" }] });
    assert.equal((await req("GET", path)).body.accessSnapshot.restriction.kind, "suspended");
  });

  it("never presents a truncated enforcement read as an unrestricted account", async () => {
    setClient([], [], { accountStates: Array.from({ length: 60 }, (_, i) => ({ state: i === 59 ? "banned" : "other-" + i })) });
    const { status, body } = await req("GET", `/admin/users/${TARGET_USER_ID}/summary`);
    assert.ok(status >= 500);
    assert.equal(body.profile, undefined);
  });

  it("returns profile + moderation context for admin", async () => {
    setClient();
    const { status, body } = await req("GET", `/admin/users/${TARGET_USER_ID}/summary`);
    assert.equal(status, 200);
    assert.ok(body.profile, "profile should be present");
    assert.ok(Array.isArray(body.accountStates), "accountStates should be array");
    assert.ok(Array.isArray(body.moderationActions), "moderationActions should be array");
    assert.ok(Array.isArray(body.reportsReceived), "reportsReceived should be array");
  });
});

// ── Tests: verify / unverify ──────────────────────────────────────────────────

describe("POST /admin/users/:userId/verify", () => {
  it("returns verified: true and writes audit log", async () => {
    const inserts: any[] = [];
    setClient(inserts);
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/verify`, { reason: "legit account" });
    assert.equal(status, 200);
    assert.equal(body.verified, true);
    const auditInsert = inserts.find((i) => i.table === "moderation_actions");
    assert.ok(auditInsert, "should insert moderation_actions row");
    assert.equal(auditInsert.data.action_type, "verify");
  });
});

describe("POST /admin/users/:userId/unverify", () => {
  it("returns verified: false", async () => {
    setClient();
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/unverify`);
    assert.equal(status, 200);
    assert.equal(body.verified, false);
  });
});

// ── Tests: warn ───────────────────────────────────────────────────────────────

describe("POST /admin/users/:userId/warn", () => {
  it("creates a warn moderation_action and returns 201", async () => {
    setClient();
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/warn`, { reason: "repeated spam" });
    assert.equal(status, 201);
    assert.ok(body.action, "should return the action row");
  });

  // For `warn`, the moderation_actions row IS the entire effect — there is no
  // separate state change to fall back on. If that write fails and the endpoint
  // still answers 2xx, an operator sees a warning they believe was recorded and
  // nothing exists. Now that this is a button in the admin UI rather than a
  // hand-crafted request, that is a believable mistake to make.
  it("fails loudly when the moderation_actions write fails — never reports a warn it did not record", async () => {
    const inserts: any[] = [];
    setClient(inserts, [], { failInsertsOn: "moderation_actions" });
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/warn`, { reason: "repeated spam" });

    assert.notEqual(status, 201, "must not report success when nothing was logged");
    assert.equal(status, 500, `expected 500, got ${status}: ${JSON.stringify(body)}`);
    assert.ok(
      String(body?.message ?? "").toLowerCase().includes("audit"),
      `error should name the audit write; got ${JSON.stringify(body)}`,
    );
  });
});

// ── Tests: restrict / suspend / ban / restore ─────────────────────────────────

describe("POST /admin/users/:userId/restrict", () => {
  it("returns restricted: true", async () => {
    setClient();
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/restrict`, { reason: "too many reports" });
    assert.equal(status, 200);
    assert.equal(body.restricted, true);
  });
});

// Since 2026-10-03 (owner decision) a ban / suspension is a user_account_states
// row and NOTHING writes profiles.account_status for moderation: its CHECK admits
// only active | deactivated | pending_deletion | deleted, so the 'suspended' /
// 'banned' writes these tests used to expect were rejected 23514 in every real
// database (the routes could never succeed). Restore revokes the row instead of
// writing 'active' (which would also reactivate a deactivated account).
// moderationAccountState.test.ts pins the full contract.
describe("POST /admin/users/:userId/suspend", () => {
  it("returns suspended: true and writes the suspension row — not profiles.account_status", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/suspend`, { reason: "tos violation", expires_at: null });
    assert.equal(status, 200);
    assert.equal(body.suspended, true);
    const row = updates.find((u) => u.table === "user_account_states" && u.op === "upsert");
    assert.ok(row, "should write user_account_states");
    assert.equal(row.data.state, "suspended");
    assert.equal(row.data.expires_at, null);
    assert.equal(updates.find((u) => u.table === "profiles" && "account_status" in (u.data ?? {})), undefined, "must not write profiles.account_status");
  });
});

describe("POST /admin/users/:userId/ban", () => {
  it("returns banned: true and writes the ban row — not profiles.account_status", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/ban`, { reason: "egregious violation" });
    assert.equal(status, 200);
    assert.equal(body.banned, true);
    const row = updates.find((u) => u.table === "user_account_states" && u.op === "upsert");
    assert.ok(row, "should write user_account_states");
    assert.equal(row.data.state, "banned");
    assert.equal(updates.find((u) => u.table === "profiles" && "account_status" in (u.data ?? {})), undefined, "must not write profiles.account_status");
  });
});

describe("POST /admin/users/:userId/restore", () => {
  it("returns restored: true and revokes the restriction rows — not a profiles.account_status write", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("POST", `/admin/users/${TARGET_USER_ID}/restore`, { reason: "appeal approved" });
    assert.equal(status, 200);
    assert.equal(body.restored, true);
    const revoke = updates.find((u) => u.table === "user_account_states" && u.op !== "upsert");
    assert.ok(revoke, "should update user_account_states");
    assert.ok(typeof revoke.data.expires_at === "string", "revocation sets expires_at to now");
    assert.equal(updates.find((u) => u.table === "profiles" && "account_status" in (u.data ?? {})), undefined, "must not write profiles.account_status");
  });
});

// ── Tests: admin media deletion ───────────────────────────────────────────────

describe("DELETE /admin/users/:userId/avatar", () => {
  it("keeps the broken reference without copying its contents to logs or the response", async () => {
    const updates: any[] = [];
    const broken = "broken/PRIVATE_STORED_VALUE?token=secret";
    errorFields.length = 0;
    setClient([], updates, {profiles:[
      {id:ADMIN_USER_ID, role:"admin"},
      {id:TARGET_USER_ID, role:"user", avatar_url:broken},
    ]});
    const { status, body } = await req("DELETE", `/admin/users/${TARGET_USER_ID}/avatar`);
    assert.equal(status,500);
    assert.equal(updates.some(u => u.table === "profiles"),false);
    assert.match(JSON.stringify(body), /Refusing to clear/);
    assert.match(JSON.stringify(errorFields), /"field":"avatar"/);
    assert.doesNotMatch(JSON.stringify({errorFields,body}), /PRIVATE_STORED_VALUE|token=secret/);
  });

  it("nulls avatar_url and returns ok", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("DELETE", `/admin/users/${TARGET_USER_ID}/avatar`);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    const profileUpdate = updates.find((u) => u.table === "profiles");
    assert.ok(profileUpdate, "should update profiles");
    assert.strictEqual(profileUpdate.data.avatar_url, null);
  });
});

describe("DELETE /admin/users/:userId/cover", () => {
  it("nulls cover_photo_url and returns ok", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("DELETE", `/admin/users/${TARGET_USER_ID}/cover`);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    const profileUpdate = updates.find((u) => u.table === "profiles");
    assert.ok(profileUpdate, "should update profiles");
    assert.strictEqual(profileUpdate.data.cover_photo_url, null);
  });
});

// ── Tests: report admin routes ────────────────────────────────────────────────

describe("GET /admin/reports", () => {
  it("returns paginated report list", async () => {
    setClient();
    const { status, body } = await req("GET", "/admin/reports?status=open&page=1&limit=10");
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.reports), "should return reports array");
    assert.ok(typeof body.total === "number", "should return total count");
  });
});

describe("POST /admin/reports/:id/resolve", () => {
  it("marks report resolved and returns updated row", async () => {
    setClient();
    const { status, body } = await req("POST", `/admin/reports/${REPORT_ID}/resolve`, {
      action: "warned_user",
      notes: "User was warned and agreed to comply.",
    });
    assert.equal(status, 200);
    assert.ok(body.report, "should return report row");
  });

  it("returns 400 if action field is missing", async () => {
    setClient();
    const { status } = await req("POST", `/admin/reports/${REPORT_ID}/resolve`, {});
    assert.equal(status, 400);
  });
});

describe("POST /admin/reports/:id/dismiss", () => {
  it("marks report dismissed", async () => {
    setClient();
    const { status, body } = await req("POST", `/admin/reports/${REPORT_ID}/dismiss`, {
      notes: "Report was not actionable.",
    });
    assert.equal(status, 200);
    assert.ok(body.report, "should return report row");
  });
});

// ── Tests: deletion queue ─────────────────────────────────────────────────────

describe("GET /admin/deletion-requests", () => {
  it("returns pending deletion requests", async () => {
    setClient();
    const { status, body } = await req("GET", "/admin/deletion-requests");
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.requests), "should return requests array");
    assert.deepEqual(body.requests, [{ ...PENDING, id: TARGET_USER_ID }]);
    assert.ok(typeof body.total === "number");
  });
});

describe("POST /admin/deletion-requests/:id/execute", () => {
  for (const [label, review, expected] of [
    ["missing review", {}, 400],
    ["another request", { ...REVIEW, deletionRequestId: REPORT_ID }, 409],
    ["same row, new cycle", { ...REVIEW, requestedAt: REVIEW.requestedAt.replace("456", "455") }, 409],
    ["rescheduled", { ...REVIEW, scheduledAt: REVIEW.requestedAt }, 409],
  ] as const) {
    it(`refuses ${label} before audit or cascade`, async () => {
      const inserts: any[] = [], updates: any[] = [], effects: string[] = [];
      setClient(inserts, updates, { effects });
      assert.equal((await req("POST", EXECUTE, review)).status, expected);
      assert.deepEqual(inserts.filter(i => i.table === "moderation_actions"), []);
      assert.deepEqual(updates, []);
      assert.deepEqual(effects, []);
    });
  }

  it("rechecks status and authority and refuses a different subject", async () => {
    const effects: string[] = [];
    setClient([], [], { effects, deletionRequests: [{ ...PENDING, status: "cancelled" }] });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
    setClient([], [], { effects });
    assert.equal((await req("POST", `/admin/deletion-requests/${DELETION_REQ_ID}/execute`, REVIEW)).status, 404);
    setClient([], [], { effects, profiles: [{ id: ADMIN_USER_ID, role: "user" }] });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 403);
    assert.deepEqual(effects, []);
  });

  it("retires a review superseded during the audit write before erasing media", async () => {
    const row = { ...PENDING }, updates: any[] = [], effects: string[] = [];
    setClient([], updates, { effects, deletionRequests: [row], onAudit: () => { row.requested_at = REVIEW.scheduledAt; } });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 409);
    assert.deepEqual(updates, []);
    assert.deepEqual(effects, []);
    assert.equal(row.status, "pending");
  });

  it("cannot complete a replacement request or report success from a zero-row update", async () => {
    const row = { ...PENDING };
    setClient([], [], { deletionRequests: [row], onAuthDelete: () => { row.deletion_request_id = REPORT_ID; row.status = "pending"; } });
    const response = await req("POST", EXECUTE, REVIEW);
    assert.ok(response.status >= 500);
    assert.notEqual(response.body.ok, true);
    assert.equal(row.status, "pending");
  });

  for (const [column, replacement] of [
    ["requested_at", REVIEW.scheduledAt], ["scheduled_at", REVIEW.requestedAt],
    ["status", "cancelled"], ["user_id", ADMIN_USER_ID],
  ]) {
    it(`refuses to mark a receipt after ${column} changed during execution`, async () => {
      const row: Record<string, unknown> = { ...PENDING };
      setClient([], [], { deletionRequests: [row], onAuthDelete: () => { row[column] = replacement; } });
      const response = await req("POST", EXECUTE, REVIEW);
      assert.ok(response.status >= 500);
      assert.notEqual(response.body.ok, true);
      assert.notEqual(row.status, "completed");
      assert.equal(row[column], replacement);
    });
  }

  it("completes the same receipt if the auth cascade already cleared its subject", async () => {
    const row: Record<string, unknown> = { ...PENDING };
    setClient([], [], { deletionRequests: [row], onAuthDelete: () => { row.user_id = null; } });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 200);
    assert.equal(row.status, "completed");
    assert.equal(row.user_id, null);
    assert.equal(row.deletion_request_id, DELETION_REQ_ID);
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
  });

  it("refuses erasure before begin if the recovery migration is missing", async () => {
    const effects: string[] = [], row = { ...PENDING };
    setClient([], [], { effects, checkpointFault: "missing", deletionRequests: [row] });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 409);
    assert.equal(row.status, "pending");
    assert.deepEqual(effects, []);
  });

  for (const checkpointFault of ["wrong-token", "lost"] as const) {
    it(`withholds Auth on a ${checkpointFault} checkpoint acknowledgement`, async () => {
      const effects: string[] = [], row = { ...PENDING };
      setClient([], [], { effects, checkpointFault, deletionRequests: [row] });
      assert.equal((await req("POST", EXECUTE, REVIEW)).status, 500);
      assert.equal(row.status, "executing");
      assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
      assert.ok(!effects.includes("auth"));
    });
  }

  it("never starts erasure on a lost begin acknowledgement", async () => {
    const effects: string[] = [], row = { ...PENDING };
    setClient([], [], { effects, loseStart: true, deletionRequests: [row] });
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 409);
    assert.equal(row.status, "executing");
    assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
    assert.deepEqual(effects, []);
  });

  for (const authReply of ["lost","wrong","missing","absent"] as const) {
    it(`requires provider-confirmed absence on ${authReply} Auth reply`, async () => {
      const effects: string[] = [], row = { ...PENDING };
      setClient([], [], { effects, authReply, deletionRequests: [row] });
      const r = await req("POST", EXECUTE, REVIEW);
      assert.equal(r.status, authReply === "absent" ? 200 : 500);
      assert.equal(row.status, authReply === "absent" ? "completed" : "executing");
      assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
      assert.deepEqual(effects.filter(x => x === "auth" || x === "lookup"), ["auth","lookup"]);
    });
  }

  for (const completionReply of ["lost","wrong-count","failed"] as const) {
    it(`reconciles a ${completionReply} completion reply only with matching stored evidence`, async () => {
      const effects: string[] = [], row = { ...PENDING };
      setClient([], [], { effects, completionReply, deletionRequests: [row] });
      const r = await req("POST", EXECUTE, REVIEW);
      assert.equal(r.status, completionReply === "lost" ? 200 : 500);
      assert.equal(row.status, completionReply === "failed" ? "executing" : "completed");
      assert.equal((await req("POST", EXECUTE, REVIEW)).status, 404);
      assert.deepEqual(effects.filter(x => x === "auth"), ["auth"]);
    });
  }

  it("anonymises user data and marks request completed", async () => {
    const updates: any[] = [];
    setClient([], updates);
    const { status, body } = await req("POST", EXECUTE, REVIEW);
    assert.equal(body.userId, TARGET_USER_ID);
    assert.equal(body.deletionRequestId, REVIEW.deletionRequestId);
    assert.equal(body.stepCount, body.steps.length);
    for (const key of ["erase_canonical_account_media", "erase_derived_memory", "anonymise_profile",
      "confirm_account_media_before_auth", "auth_delete_user", "mark_request_completed"]) {
      assert.equal(body.steps.filter((s: any) => s.step === key && s.ok).length, 1);
    }
    assert.equal(body.requestedAt, REVIEW.requestedAt);
    assert.equal(body.scheduledAt, REVIEW.scheduledAt);
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.ok(body.executedAt, "should return executedAt timestamp");
    const profileUpdate = updates.find((u) => u.table === "profiles");
    assert.ok(profileUpdate, "should update profiles");
    assert.equal(profileUpdate.data.account_status, "deleted");
    assert.strictEqual(profileUpdate.data.avatar_url, null);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Admin role guard — non-admin caller gets 403 (profiles.role check)
// ═══════════════════════════════════════════════════════════════════════════════

describe("Admin routes — non-admin caller gets 403 (uses profiles.role, not is_admin)", () => {
  it("caller with role='user' gets 403 on suspend", async () => {
    // ADMIN_USER_ID profile has role='user' → requireAdmin must reject
    setClient([], [], {
      profiles: [
        { id: ADMIN_USER_ID, role: "user" },
        { id: TARGET_USER_ID, role: "user", account_status: "active" },
      ],
    });
    const r = await req("POST", `/admin/users/${TARGET_USER_ID}/suspend`, { reason: "test", expires_in_days: 7 });
    assert.equal(r.status, 403, "non-admin must get 403");
    assert.equal(r.body.error, "forbidden", "error code must be 'forbidden'");
  });

  it("caller with role='user' gets 403 on ban", async () => {
    setClient([], [], {
      profiles: [
        { id: ADMIN_USER_ID, role: "user" },
        { id: TARGET_USER_ID, role: "user", account_status: "active" },
      ],
    });
    const r = await req("POST", `/admin/users/${TARGET_USER_ID}/ban`, { reason: "test" });
    assert.equal(r.status, 403, "non-admin must get 403 on ban");
    assert.equal(r.body.error, "forbidden");
  });

  it("caller with role='moderator' (not 'admin') also gets 403", async () => {
    setClient([], [], {
      profiles: [
        { id: ADMIN_USER_ID, role: "moderator" },
        { id: TARGET_USER_ID, role: "user", account_status: "active" },
      ],
    });
    const r = await req("POST", `/admin/users/${TARGET_USER_ID}/suspend`, { reason: "test", expires_in_days: 1 });
    assert.equal(r.status, 403, "moderator role must not pass admin guard");
  });
});
