/**
 * D38-1 (47-item check; owner decision of 2026-12-22): no push to a phone whose sign-in has ended.
 *
 * lib/pushSessionGate.ts against a stand-in database that keeps rows and applies the filters the code sends, so a
 * removal that names the wrong row removes nothing here either. The readers that use the gate are asked through
 * their own exported functions (lib/pushRetrySafety.ts); the router and a queued retry are asked in
 * notificationDispatchRefusal.test.ts and pushRetryQueue.test.ts.
 *
 * No database has run this. The two columns and the function come with a draft that has no migration number yet
 * (docs/qualification/rc-notification-cutover/d38-1-ended-session-draft.sql).
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { endedSessionAddresses, endedSessionAddressesOf, recordRegisteringSession, _resetPushSessionGate } from "../lib/pushSessionGate.js";
import { currentPushAddresses, deviceAddressesOf, everyPushAddressOf } from "../lib/pushRetrySafety.js";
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
  fail: { columns?: boolean; fn?: "missing" | "error"; read?: boolean; remove?: boolean };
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

describe("a phone whose sign-in has ended is left out and its registration removed (D38-1)", () => {
  it("the reproduction: the phone's session ended and its address stayed; only the tablet is an address now", async () => {
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    w.ended.add(S_PHONE);
    assert.deepEqual(await currentPushAddresses(w.db, USER), [TABLET]);
    assert.deepEqual(tokens(w), [TABLET], "the ended phone's row is removed");
    assert.deepEqual([w.tables.profiles![0]!.expo_push_token, w.tables.rent_buddy_profiles![0]!.expo_push_token], [null, null], "and so are the copies of its address");
    // The control: with both sessions alive both phones are addresses, and nothing is removed.
    const alive = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    assert.deepEqual((await currentPushAddresses(alive.db, USER)).sort(), [PHONE, TABLET].sort());
    assert.equal(alive.log.some((l) => l.startsWith("delete ") || l.startsWith("update ")), false, alive.log.join(" | "));
  });

  it("the profile's copy of the ended phone's address is left out even when the removal fails", async () => {
    const w = world([device("d1", PHONE, S_PHONE), device("d2", TABLET, S_TABLET)], PHONE);
    w.ended.add(S_PHONE); w.fail.remove = true;
    assert.deepEqual(await everyPushAddressOf(w.db, USER, PHONE), [TABLET]);
    assert.deepEqual((await deviceAddressesOf(w.db, [USER]))?.get(USER), [TABLET]);
    assert.equal(tokens(w).includes(PHONE), true, "the row is still there: the next look tries again");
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
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
    assert.equal(w.log.some((l) => l.startsWith("rpc ")), false);
  });

  it("a registration renewed by a server from before this change is not judged by the session an earlier one recorded", async () => {
    // The older server's upsert wrote a new last_used_at and left both session columns.
    const w = world([device("d1", PHONE, S_PHONE, { last_used_at: "2026-12-22T11:00:00.000Z" })]);
    w.ended.add(S_PHONE);
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
    assert.deepEqual([w.log.some((l) => l.startsWith("rpc ")), tokens(w)], [false, [PHONE]]);
  });

  it("the same instant written with another offset is the same registration", async () => {
    const w = world([device("d1", PHONE, S_PHONE, { last_used_at: "2026-12-22T10:00:00+00:00" })]);
    w.ended.add(S_PHONE);
    assert.deepEqual(await currentPushAddresses(w.db, USER), []);
  });

  it("a registration renewed between the read and the removal stays: it belongs to a later sign-in", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]);
    w.ended.add(S_PHONE);
    const rpc = w.db.rpc.bind(w.db);
    (w.db as unknown as { rpc: unknown }).rpc = async (n: string, a: never) => {
      const out = await rpc(n, a);
      Object.assign(w.tables.notification_devices![0]!, { last_used_at: "2026-12-22T12:00:00.000Z", auth_session_id: S_TABLET, auth_session_at: "2026-12-22T12:00:00.000Z" });
      return out;
    };
    await endedSessionAddressesOf(w.db, USER);
    assert.deepEqual(tokens(w), [PHONE]);
  });
});

describe("a database without the draft changes nothing, and a failed check holds nothing back (D38-1)", () => {
  it("columns missing: every address stays, and the next call within the minute does not ask again", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]); w.fail.columns = true; w.ended.add(S_PHONE);
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
    const asked = w.log.filter((l) => l.includes("auth_session_id")).length;
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
    assert.deepEqual([asked, w.log.filter((l) => l.includes("auth_session_id")).length], [1, 1], w.log.join(" | "));
  });

  it("function missing: every address stays, nothing is removed, and it is remembered", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]); w.fail.fn = "missing"; w.ended.add(S_PHONE);
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
    assert.deepEqual(await currentPushAddresses(w.db, USER), [PHONE]);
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

describe("a registration records the session that made it (D38-1)", () => {
  const jwt = (claims: Row) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;

  it("writes the token's session and the registration's own instant on that row only", async () => {
    const w = world([device("d1", PHONE, null), device("d2", TABLET, null)]);
    assert.equal(await recordRegisteringSession(w.db, USER, "d1", jwt({ session_id: S_PHONE.toUpperCase() }), AT), "recorded");
    assert.deepEqual(w.tables.notification_devices!.map((d) => [d.auth_session_id, d.auth_session_at]), [[S_PHONE, AT], [null, null]]);
  });

  it("a token without the claim empties what an earlier registration recorded", async () => {
    const w = world([device("d1", PHONE, S_PHONE)]);
    assert.equal(await recordRegisteringSession(w.db, USER, "d1", jwt({ sub: USER }), AT), "no_session");
    assert.deepEqual([w.tables.notification_devices![0]!.auth_session_id, w.tables.notification_devices![0]!.auth_session_at], [null, null]);
  });

  it("a row that a later registration has renewed is not written", async () => {
    const w = world([device("d1", PHONE, S_TABLET, { last_used_at: "2026-12-22T12:00:00.000Z", auth_session_at: "2026-12-22T12:00:00.000Z" })]);
    await recordRegisteringSession(w.db, USER, "d1", jwt({ session_id: S_PHONE }), AT);
    assert.equal(w.tables.notification_devices![0]!.auth_session_id, S_TABLET);
  });

  it("a database without the columns is left alone and the registration is not failed", async () => {
    const w = world([device("d1", PHONE, null)]);
    (w.db as unknown as { from: unknown }).from = () => ({ update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: { code: "PGRST204", message: "Could not find the 'auth_session_id' column" } }) }) }) }) });
    assert.equal(await recordRegisteringSession(w.db, USER, "d1", jwt({ session_id: S_PHONE }), AT), "column_absent");
  });
});
