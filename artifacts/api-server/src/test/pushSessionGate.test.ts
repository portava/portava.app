/**
 * D38-1 (47-item check; owner decision of 2026-12-22): no push to a phone whose sign-in has ended.
 *
 * lib/pushSessionGate.ts against a stand-in database that keeps rows and applies the filters the code sends, so a
 * wrong filter finds the wrong rows here too. The shared send function (lib/pushWithRetry.ts) and a queued retry's
 * address check are asked here; the router in notificationDispatchRefusal.test.ts.
 *
 * The database suite separately exercises provisional 4414 against synthetic Auth rows.
 */
import { describe, it, beforeEach } from "node:test";
import { logger } from "../lib/logger.js";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { withV2SchemaCapability } from "../lib/capability/v2SchemaCapability.js";
import { migrationContracts } from "../lib/capability/v2MigrationContracts.js";
import { endedSessionAddresses, endedSessionAddressesOf, registeringSessionColumns, sessionColumnsAbsent, registerWithSession, _resetPushSessionGate } from "../lib/pushSessionGate.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { _setTestFetch } from "../lib/push.js";
import { registeredDestinations } from "../lib/pushRetryQueue.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PHONE = "ExponentPushToken[phone]";
const TABLET = "ExponentPushToken[tablet]";
const S_PHONE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const S_TABLET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-12-22T10:00:00.000Z";

type Row = Record<string, unknown>;
interface World {
  db: SupabaseClient; log: string[];
  tables: Record<string, Row[]>;
  /** Session ids that auth.sessions no longer holds. */
  ended: Set<string>;
  fail: { ledger?: "SCHEMA_MISSING" | "SCHEMA_UNKNOWN"; atRpc?: boolean; columns?: boolean; fn?: "missing" | "error"; read?: boolean; remove?: boolean };
}

function world(devices: Row[], profileCopy: string | null = null): World {
  const w: World = {
    log: [], ended: new Set(), fail: {},
    tables: {
      notification_devices: devices.map((d) => ({ ...d })),
      profiles: [{ id: USER, expo_push_token: profileCopy }],
      rent_buddy_profiles: [{ user_id: USER, expo_push_token: profileCopy }],
    },
    db: null as unknown as SupabaseClient,
  };
  const from = (table: string) => {
    let op: "select" | "update" | "delete" = "select"; let patch: Row = {}; let columns = "";
    const tests: Array<(r: Row) => boolean> = [];
    const run = () => {
      w.log.push(`${op} ${table}${op === "select" ? ` [${columns}]` : ""}`);
      if (table === "notification_devices" && op === "select") {
        if (w.fail.ledger && !w.fail.atRpc) return { data: null, error: { code: w.fail.ledger } };
        if (w.fail.read) return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
        if (w.fail.columns && columns.includes("auth_session_id")) return { data: null, error: { code: "42703", message: "column notification_devices.auth_session_id does not exist" } };
      }
      if (table === "notification_devices" && op === "delete" && w.fail.remove) return { data: null, error: { code: "57014", message: "timeout" } };
      const rows = w.tables[table] ?? []; const hit = rows.filter((r) => tests.every((t) => t(r)));
      if (op === "select") return { data: hit.map((r) => ({ ...r })), error: null, count: hit.length };
      if (op === "update") { for (const r of hit) Object.assign(r, patch); return { data: null, error: null }; }
      w.tables[table] = rows.filter((r) => !hit.includes(r)); return { data: null, error: null };
    };
    const q: Record<string, unknown> = {
      select: (c: string) => { if (op === "select") columns = c; return q; },
      update: (p: Row) => { op = "update"; patch = p; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (c: string, v: unknown) => { tests.push((r) => (c.endsWith("_at") ? Date.parse(String(r[c])) === Date.parse(String(v)) : r[c] === v)); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      not: (c: string, _o: string, v: unknown) => { tests.push((r) => (v === null ? r[c] != null : r[c] !== v)); return q; },
      maybeSingle: async () => { const out = run(); return { data: Array.isArray(out.data) ? out.data[0] ?? null : null, error: out.error }; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  w.db = {
    from,
    rpc: async (name: string, args: { p_session_ids: string[] }) => {
      w.log.push(`rpc ${name} ${args.p_session_ids.join(",")}`);
      if (w.fail.ledger && w.fail.atRpc) return { data: null, error: { code: w.fail.ledger } };
      if (w.fail.fn === "missing") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.auth_sessions_ended(p_session_ids) in the schema cache" } };
      if (w.fail.fn === "error") return { data: null, error: { code: "57014", message: "timeout" } };
      return { data: args.p_session_ids.filter((s) => w.ended.has(s)), error: null };
    },
  } as unknown as SupabaseClient;
  return w;
}

const device = (id: string, token: string, session: string | null, extra: Row = {}): Row =>
  ({ id, user_id: USER, push_token: token, last_used_at: AT, auth_session_id: session, auth_session_at: session ? AT : null, ...extra });
const tokens = (w: World) => (w.tables.notification_devices ?? []).map((d) => d.push_token);

beforeEach(() => _resetPushSessionGate());
/** The person's device addresses that are not left out, in row order. */
const kept = async (w: World): Promise<unknown[]> => { const gone = await endedSessionAddressesOf(w.db, USER); return tokens(w).filter((t) => !gone.has(t as string)); };
/** Send through sendPushWithRetry with the provider counted; answers the addresses it was asked to send to. */
async function sent(w: World, recipients: Array<{ userId: string; tokens: string[] }>): Promise<string[]> {
  const to: string[] = [];
  _setTestFetch((async (_url: unknown, init: { body: string }) => {
    const messages = JSON.parse(init.body) as Array<{ to: string }>; to.push(...messages.map((m) => m.to));
    return { ok: true, status: 200, json: async () => ({ data: messages.map(() => ({ status: "ok", id: "t" })) }) };
  }) as unknown as typeof fetch);
  try { await sendPushWithRetry(w.db, recipients, { title: "t", body: "b" }, { priority: "urgent" }); } finally { _setTestFetch(null); }
  return to.sort();
}

describe("a phone whose sign-in has ended is left out, and nothing is removed (D38-1)", () => {
  it("the reproduction: the phone's session ended and its address stayed; only the tablet is an address now", async () => {
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), [TABLET]);
    // Skipped, not deleted: the next registration from that phone renews the row in place.
    assert.deepEqual([tokens(w), w.tables.profiles![0]!.expo_push_token], [[PHONE, TABLET], PHONE]);
    assert.equal(w.log.some((l) => l.startsWith("delete ") || l.startsWith("update ")), false, w.log.join(" | "));
    // The control: with both sessions alive both phones are addresses.
    const alive = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    assert.deepEqual(await kept(alive), [PHONE, TABLET]);
  });

  it("a sender that read only the profile's copy is stopped at the shared send function, by account and address", async () => {
    // The world answers every flag and preference read with nothing; `urgent` goes out whatever the preferences say.
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET, { user_id: OTHER })], PHONE);
    w.tables.feature_flags = [{ flag: "push_notifications_enabled", enabled: true }];
    w.ended.add(S_PHONE);
    // The same address under another account is not that account's ended phone.
    assert.deepEqual(await sent(w, [{ userId: USER, tokens: [PHONE] }, { userId: OTHER, tokens: [TABLET] }]), [TABLET]);
    w.ended.clear();
    assert.deepEqual(await sent(w, [{ userId: USER, tokens: [PHONE] }, { userId: OTHER, tokens: [TABLET] }]), [PHONE, TABLET].sort());
  });

  it("a retry queued before the sign-out keeps only the tablet of the addresses it stored", async () => {
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    w.ended.add(S_PHONE);
    assert.deepEqual(await registeredDestinations(w.db, USER, [PHONE, TABLET]), [TABLET]);
    const alive = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    assert.deepEqual(await registeredDestinations(alive.db, USER, [PHONE, TABLET]), [PHONE, TABLET]);
  });

  it("several people are asked in one call, and each loses only their own ended phone", async () => {
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET, { user_id: OTHER })]);
    w.ended.add(S_PHONE); w.ended.add(S_TABLET);
    const out = await endedSessionAddresses(w.db, [USER, OTHER, USER]);
    assert.deepEqual([[...out.get(USER)!], [...out.get(OTHER)!]], [[PHONE], [TABLET]]);
    assert.equal(w.log.filter((l) => l.startsWith("rpc ")).length, 1);
  });
});

describe("what is not known is kept (D38-1)", () => {
  it("a registration without a session is never judged, and the function is not asked", async () => {
    const w = world([device("d1", PHONE, null)]);
    w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), [PHONE]);
    assert.equal(w.log.some((l) => l.startsWith("rpc ")), false);
  });

  it("a registration renewed by a server from before this change is not judged by the session an earlier one recorded", async () => {
    // The older server's upsert wrote a new last_used_at and left both session columns.
    const w = world([device("d1", PHONE, S_PHONE, { last_used_at: "2026-12-22T11:00:00.000Z" })]);
    w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), [PHONE]);
    assert.deepEqual([w.log.some((l) => l.startsWith("rpc ")), tokens(w)], [false, [PHONE]]);
  });

  it("the same instant written with another offset is the same registration", async () => {
    const w = world([device("d1", PHONE, S_PHONE, { last_used_at: "2026-12-22T10:00:00+00:00" })]);
    w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), []);
  });
});

describe("a database without the draft changes nothing, and a failed check holds nothing back (D38-1)", () => {
  for (const atRpc of [false, true]) {
    it(`distinguishes missing and unreadable receipts at the ${atRpc ? "function" : "column"} check`, async t => {
      const warn = t.mock.method(logger, "warn", () => {});
      const w = world([device("d1", PHONE, S_PHONE)]);
      w.ended.add(S_PHONE);
      w.fail = { atRpc, ledger: "SCHEMA_MISSING" };
      await kept(w);
      assert.equal(warn.mock.callCount(), 0);
      w.fail.ledger = "SCHEMA_UNKNOWN";
      await kept(w);
      assert.equal(warn.mock.callCount(), 1);
      w.fail = {};
      assert.deepEqual(await kept(w), [], "filter as soon as the receipt is confirmed");
    });
  }
  it("a missing column on one client cannot disable filtering on another", async () => {
    const old = world([device("d1", PHONE, S_PHONE)]);
    old.fail.columns = true;
    await kept(old);
    const current = world([device("d1", PHONE, S_PHONE)]);
    current.ended.add(S_PHONE);
    assert.deepEqual(await kept(current), []);
  });

  it("columns missing: every address stays, and the next call within the minute does not ask again", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]); w.fail.columns = true; w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), [PHONE]);
    const asked = w.log.filter((l) => l.includes("auth_session_id")).length;
    assert.deepEqual(await kept(w), [PHONE]);
    assert.deepEqual([asked, w.log.filter((l) => l.includes("auth_session_id")).length], [1, 1], w.log.join(" | "));
  });

  it("function missing: every address stays, nothing is removed, and it is remembered", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]); w.fail.fn = "missing"; w.ended.add(S_PHONE);
    assert.deepEqual(await kept(w), [PHONE]);
    assert.deepEqual(await kept(w), [PHONE]);
    assert.deepEqual([w.log.filter((l) => l.startsWith("rpc ")).length, tokens(w)], [1, [PHONE]]);
  });

  for (const how of ["read", "fn"] as const) {
    it(`the check fails for another reason (${how}): every address stays, and it is asked again next time`, async () => {
      const w = world([device("d1", PHONE, S_PHONE)]); w.ended.add(S_PHONE);
      if (how === "fn") w.fail.fn = "error"; else w.fail.read = true;
      assert.deepEqual(await endedSessionAddressesOf(w.db, USER), new Set());
      assert.deepEqual(tokens(w), [PHONE]);
      w.fail.fn = undefined; w.fail.read = false;
      assert.deepEqual([...(await endedSessionAddressesOf(w.db, USER))], [PHONE], "not remembered as missing");
    });
  }
});

describe("a registration writes its session with its address (D38-1)", () => {
  const jwt = (claims: Row) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

  it("the token's session and the registration's own instant go into the same write", () => {
    assert.deepEqual(registeringSessionColumns(jwt({ session_id: S_PHONE.toUpperCase() }), AT), { auth_session_id: S_PHONE, auth_session_at: AT });
  });

  it("a token without the claim writes both empty, so an id from an earlier registration does not speak for this one", () => {
    for (const token of [jwt({ sub: USER }), "not-a-token", null]) assert.deepEqual(registeringSessionColumns(token, AT), { auth_session_id: null, auth_session_at: null });
  });

  it("only a missing column makes the registration repeat without the session", () => {
    assert.equal(sessionColumnsAbsent({ code: "PGRST204", message: "Could not find the 'auth_session_id' column of 'notification_devices' in the schema cache" }), true);
    assert.equal(sessionColumnsAbsent({ code: "42703", message: 'column "auth_session_id" does not exist' }), true);
    assert.equal(sessionColumnsAbsent({ code: "57014", message: "canceling statement due to statement timeout" }), false);
    assert.equal(sessionColumnsAbsent(null), false);
  });

  it("a database without the columns gets exactly one repeat without them; any other error gets none; a success gets none", async () => {
    const run = async (answers: Array<{ data: unknown; error: unknown }>) => {
      const writes: Array<Record<string, unknown>> = [];
      const out = await registerWithSession(async (session) => { writes.push(session); return answers[writes.length - 1]!; }, jwt({ session_id: S_PHONE }), AT);
      return { writes, out };
    };
    const missing = { code: "PGRST204", message: "Could not find the 'auth_session_id' column of 'notification_devices' in the schema cache" };
    const old = await run([{ data: null, error: missing }, { data: { id: "d1" }, error: null }]);
    assert.deepEqual([old.writes, old.out], [[{ auth_session_id: S_PHONE, auth_session_at: AT }, {}], { data: { id: "d1" }, error: null }]);
    // Still missing on the repeat: no third write, and the error is answered.
    const twice = await run([{ data: null, error: missing }, { data: null, error: missing }, { data: { id: "never" }, error: null }]);
    assert.deepEqual([twice.writes.length, twice.out.error], [2, missing]);
    const timeout = { code: "57014", message: "canceling statement due to statement timeout" };
    const other = await run([{ data: null, error: timeout }, { data: { id: "never" }, error: null }]);
    assert.deepEqual([other.writes.length, other.out.error], [1, timeout]);
    const fine = await run([{ data: { id: "d1" }, error: null }]);
    assert.deepEqual([fine.writes, fine.out.data], [[{ auth_session_id: S_PHONE, auth_session_at: AT }], { id: "d1" }]);
  });
  describe("device registration during the 4414 rollout", () => {
    for (const state of ["absent", "installed", "unreadable"] as const) {
      it(`sends only the eligible registration when the receipt is ${state}`, async () => {
        const [filename, checksum] = migrationContracts.find(([name]) => name === "4414_push_ended_sessions.sql")!;
        const base = "https://registration.invalid";
        const sent: unknown[] = [];
        const send = withV2SchemaCapability(base, async (input, init) => {
          const path = new URL(String(input)).pathname;
          if (path === "/rest/v1/schema_migration_ledger") {
            if (state === "unreadable") return new Response(null, { status: 503 });
            return Response.json(state === "installed" ? [{ filename, checksum }] : []);
          }
          assert.equal(path, "/rest/v1/notification_devices");
          sent.push(JSON.parse(String(init?.body)));
          return Response.json({ id: "device" });
        });
        const row = { user_id: "person", last_used_at: AT };
        const result = await registerWithSession(async session => {
          const response = await send(base + "/rest/v1/notification_devices?select=id", {
            method: "POST", body: JSON.stringify({ ...row, ...session }),
          });
          return { error: response.ok ? null : await response.json() };
        }, jwt({ session_id: S_PHONE }), AT);
        if (state === "unreadable") {
          assert.deepEqual(result.error, { code: "SCHEMA_UNKNOWN", message: "Database readiness unavailable." });
          assert.deepEqual(sent, []);
        } else {
          assert.equal(result.error, null);
          assert.deepEqual(sent, [state === "installed" ? { ...row, auth_session_id: S_PHONE, auth_session_at: AT } : row]);
        }
      });
    }
  });
});
