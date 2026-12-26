/**
 * Owner, 2026-12-25: administrators are blocked from clearing entries and caps on their own trust score.
 *
 * Every door through which one entry, flag or cap is decided, tried by the administrator whose own score it is, by a
 * colleague, and while it cannot be read whose it is. What counts is what stands in the tables afterwards. Restoring one's
 * own account would clear them too: that is in moderationAccountState.test.ts. The last test reads the router, so that a
 * new address there has to be put somewhere here.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/adminOwnTrustScore.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { makeSchemaStrictClient, type Row, type Seed } from "./helpers/schemaStrictSupabase.js";
import { noopLog } from "./helpers/failClosedSupabase.js";
import trustAdminRouter from "../routes/trust-admin.js";

const id = (n: number) => `abcdef00-0000-4000-8abc-${String(n).padStart(12, "0")}`;
const ME = id(1), COLLEAGUE = id(2), EVENT = id(3), FLAG = id(4), CAP = id(5);
let tables: Seed, unreadable: string | null, strict: ReturnType<typeof makeSchemaStrictClient>;

beforeEach(() => {
  unreadable = null;
  tables = {
    profiles: [ME, COLLEAGUE].map((p) => ({ id: p, role: "admin", account_status: "active" })),
    trust_events: [{ id: EVENT, user_id: ME, event_type: "no_show", category: "plan_attendance", delta: 6, severity: "minor", status: "pending_review", source_type: "event", reviewed_by: null }],
    trust_reviews: [{ id: FLAG, user_id: ME, review_type: "gaming_suspected", status: "open", source_event_id: null, resolved_by: null }],
    trust_caps: [{ id: CAP, user_id: ME, category: "respect_safety", ceiling_score: 40, reason_code: "admin_override", source_event_id: null, expires_at: null, lifted_at: null, created_at: "2026-12-01T00:00:00Z" }],
    trust_admin_actions: [], trust_profiles: [], trust_settings: [], trust_restrictions: [], admin_access_log: [],
  };
  strict = makeSchemaStrictClient(tables);
  const from = (table: string) => {
    const b = strict.from(table);
    if (table !== unreadable) return b;
    const failed = { data: null, error: { code: "57014", message: "timeout" } };
    b.maybeSingle = async () => failed;
    b.then = (ok: any, no: any) => Promise.resolve(failed).then(ok, no);
    return b;
  };
  _setTestClient({ from, rpc: async () => ({ data: null, error: null }), auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) } } as any, true);
});

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = noopLog; next(); });
  app.use("/api", trustAdminRouter);
  server = http.createServer(app);
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(async () => { server.closeAllConnections(); await new Promise<void>((down) => server.close(() => down())); _setTestClient(null as never, false); });

async function send(as: string, path: string, body: Row) {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
}

/** The address as the router has it, what is sent to it, the table that says whose it is, and what a colleague changes there. */
const DOORS: Array<[what: string, route: string, path: string, body: Row, table: string, changed: [column: string, value: unknown]]> = [
  ["dismissing an entry", "/admin/trust/events/:eventId/dismiss", `/admin/trust/events/${EVENT}/dismiss`, { reason: "synthetic" }, "trust_events", ["status", "dismissed"]],
  ["confirming an entry, which can raise the score", "/admin/trust/events/:eventId/confirm", `/admin/trust/events/${EVENT}/confirm`, { reason: "synthetic" }, "trust_events", ["status", "confirmed"]],
  ["closing a gaming flag", "/admin/trust/gaming-flags/:id/mark-reviewed", `/admin/trust/gaming-flags/${FLAG}/mark-reviewed`, {}, "trust_reviews", ["status", "dismissed"]],
];

for (const [what, , path, body, table, [column, value]] of DOORS) describe(what, () => {
  it("is refused for their own, and changes nothing", async () => {
    const stood = structuredClone(tables), r = await send(ME, path, body);
    assert.deepEqual([r.status, r.body.error], [403, "own_trust"], JSON.stringify(r.body));
    assert.match(r.body.message, /Another administrator/);
    assert.deepEqual([tables, strict.deadColumnErrors], [stood, []]);
  });
  it("is refused while it cannot be read whose it is", async () => {
    const stood = structuredClone(tables);
    unreadable = table;
    const r = await send(ME, path, body);
    assert.deepEqual([r.status, r.body.error, tables], [500, "db_error", stood]);
    assert.match(r.body.message, /Nothing was changed/);
  });
  it("is open to a colleague", async () => {
    const r = await send(COLLEAGUE, path, body);
    assert.deepEqual([r.status, tables[table]![0]![column]], [200, value], JSON.stringify(r.body));
  });
});

describe("lifting a cap", () => {
  const lift = (as: string, whose: string) => send(as, `/admin/trust/users/${whose}/cap/override`, { capId: CAP, reason: "synthetic" });
  it("is refused for their own, however the id is written, and changes nothing", async () => {
    const stood = structuredClone(tables);
    for (const whose of [ME, ME.toUpperCase()]) {
      const r = await lift(ME, whose);
      assert.deepEqual([r.status, r.body.error], [403, "own_trust"], whose);
    }
    // Under another name it is not found, as before: the cap is looked up by its person.
    assert.equal((await lift(ME, COLLEAGUE)).status, 404);
    assert.deepEqual(tables, stood);
  });
  it("is open to a colleague", async () => {
    const r = await lift(COLLEAGUE, ME);
    assert.notEqual(r.body.error, "own_trust");
    assert.equal(tables.trust_caps![0]!.lifted_by, COLLEAGUE);
  });
});

it("every address of the router that changes something is in this file, or named here with its reason", () => {
  const OTHERS: Record<string, string> = {
    "/admin/trust/users/:userId/cap/override": "lifting a cap, above",
    "/admin/trust/users/:userId/restrict": "adds a restriction and takes nothing away",
    "/admin/trust/restrictions/:id/remove": "adminOwnBuddyDecisions.test.ts",
    "/admin/trust/users/:userId/score/override": "sets a cap: it can lower a score and never raise one",
    "/admin/trust/settings/:key": "the same for everybody",
  };
  const changing = (trustAdminRouter as any).stack.filter((l: any) => l.route && !l.route.methods.get).map((l: any) => l.route.path).sort();
  assert.deepEqual(changing, [...DOORS.map(([, route]) => route), ...Object.keys(OTHERS)].sort());
});
