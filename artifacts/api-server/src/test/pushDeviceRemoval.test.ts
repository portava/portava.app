/**
 * D38-1, the app's half on the server (owner decision of 2026-12-22): a phone that signed out can finish removing its
 * own push registration with the removal key its registration answered with, and with nothing else.
 *
 * lib/pushDeviceRemoval.ts against a stand-in that keeps rows and applies the filters the code sends. The route
 * (POST /devices/:id/unregister in routes/notifications.ts) only maps the four outcomes to answers.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pushRemovalKey, pushRemovalKeyMatches, removeRegistrationByKey, removalAttemptAllowed, REMOVALS_PER_MINUTE, _resetRemovalAttempts } from "../lib/pushDeviceRemoval.js";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "33333333-3333-4333-8333-333333333333";
const PHONE = "ExponentPushToken[phone]";
const AT = "2026-12-22T10:00:00.000Z";
type Row = Record<string, unknown>;

function world(opts: { failOn?: string; before?: (step: string, tables: Record<string, Row[]>) => void } = {}) {
  const tables: Record<string, Row[]> = {
    notification_devices: [{ id: ID, user_id: USER, push_token: PHONE, last_used_at: "2026-12-22T10:00:00+00:00" }],
    profiles: [{ id: USER, expo_push_token: PHONE }, { id: "other", expo_push_token: PHONE }],
    rent_buddy_profiles: [{ user_id: USER, expo_push_token: PHONE }],
  };
  const log: string[] = [];
  const from = (table: string) => {
    let op = "select"; let patch: Row = {}; const tests: Array<(r: Row) => boolean> = [];
    const run = () => {
      opts.before?.(`${op} ${table}`, tables);
      log.push(`${op} ${table}`);
      if (opts.failOn === `${op} ${table}`) return { data: null, error: { code: "57014", message: "timeout" } };
      const hit = tables[table]!.filter((r) => tests.every((t) => t(r)));
      if (op === "update") for (const r of hit) Object.assign(r, patch);
      if (op === "delete") tables[table] = tables[table]!.filter((r) => !hit.includes(r));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q, update: (p: Row) => { op = "update"; patch = p; return q; }, delete: () => { op = "delete"; return q; },
      eq: (c: string, v: unknown) => { tests.push((r) => (c.endsWith("_at") ? Date.parse(String(r[c])) === Date.parse(String(v)) : r[c] === v)); return q; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
      is: (c: string, v: unknown) => { tests.push((r) => (r[c] ?? null) === v); return q; },
      maybeSingle: async () => { const out = run(); return { data: out.data?.[0] ?? null, error: out.error }; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, tables, log };
}

describe("the removal key of a push registration (D38-1)", () => {
  let had: string | undefined;
  before(() => { had = process.env.SESSION_SECRET; process.env.SESSION_SECRET = "unit-test-session-secret"; });
  after(() => { if (had === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = had; });
  const row = { id: ID, user_id: USER, last_used_at: AT };

  it("is the same for the instant the server wrote and the form the database gives it back in, and never the secret itself", () => {
    const key = pushRemovalKey(row)!;
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(pushRemovalKey({ ...row, last_used_at: "2026-12-22T10:00:00+00:00" }), key);
    assert.equal(key.includes("unit-test-session-secret"), false);
  });

  it("belongs to one row, one owner and one registration", () => {
    const key = pushRemovalKey(row)!;
    assert.equal(pushRemovalKeyMatches(row, key), true);
    assert.equal(pushRemovalKeyMatches({ ...row, id: USER }, key), false);
    assert.equal(pushRemovalKeyMatches({ ...row, user_id: ID }, key), false);
    assert.equal(pushRemovalKeyMatches({ ...row, last_used_at: "2026-12-22T10:00:00.001Z" }, key), false, "a renewed registration has a new key");
    for (const wrong of ["", key.slice(1), `${key}0`, null, 7, key.toUpperCase()]) assert.equal(pushRemovalKeyMatches(row, wrong), false, String(wrong));
  });

  it("there is no key without the secret or with an incomplete row, and then nothing matches", () => {
    assert.equal(pushRemovalKey({ ...row, last_used_at: "not a date" }), null);
    assert.equal(pushRemovalKey({ ...row, user_id: null }), null);
    const key = pushRemovalKey(row)!;
    delete process.env.SESSION_SECRET;
    try { assert.deepEqual([pushRemovalKey(row), pushRemovalKeyMatches(row, key)], [null, false]); }
    finally { process.env.SESSION_SECRET = "unit-test-session-secret"; }
  });

  it("the right key removes the registration and the owner's copies of its address, and nobody else's", async () => {
    const w = world();
    assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey(row)), "removed");
    assert.deepEqual(w.tables.notification_devices, []);
    assert.deepEqual([w.tables.profiles!.map((p) => p.expo_push_token), w.tables.rent_buddy_profiles![0]!.expo_push_token], [[null, PHONE], null]);
    // Asked again (the app's answer was lost): there is nothing left, which is not an error.
    assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey(row)), "absent");
  });

  it("a wrong key changes nothing", async () => {
    const w = world();
    assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey({ ...row, user_id: ID })), "refused");
    assert.deepEqual([w.tables.notification_devices!.length, w.tables.profiles![0]!.expo_push_token, w.log], [1, PHONE, ["select notification_devices"]]);
  });

  it("a key from before the phone was registered again does not remove the new registration", async () => {
    const w = world();
    const old = pushRemovalKey(row);
    w.tables.notification_devices![0]!.last_used_at = "2026-12-22T12:00:00+00:00"; // the next sign-in registered the same row
    assert.equal(await removeRegistrationByKey(w.db, ID, old), "refused");
    assert.equal(w.tables.notification_devices!.length, 1);
  });

  for (const failOn of ["select notification_devices", "update profiles", "update rent_buddy_profiles", "delete notification_devices"]) {
    it(`a failed step (${failOn}) is "unavailable", and the registration is still there to try again`, async () => {
      const w = world({ failOn });
      assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey(row)), "unavailable");
      assert.equal(w.tables.notification_devices!.length, 1);
    });
  }

  it("N55, the reproduction: a registration renewed between the read and the delete keeps its row AND its copies, and the answer is not a removal", async () => {
    let renewed = false;
    const w = world({ before: (step, tables) => {
      // The next sign-in registers the same phone after this call read the row and cleared the copies.
      if (step === "delete notification_devices" && !renewed) { renewed = true; tables.notification_devices![0]!.last_used_at = "2026-12-22T10:05:00+00:00"; }
    } });
    assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey(row)), "refused");
    assert.equal(w.tables.notification_devices!.length, 1);
    assert.deepEqual([w.tables.profiles![0]!.expo_push_token, w.tables.rent_buddy_profiles![0]!.expo_push_token], [PHONE, PHONE]);
  });

  it("N55: a copy the renewing registration already wrote again is not overwritten, and a row removed in between is 'absent'", async () => {
    const NEW = "ExponentPushToken[other]";
    const w = world({ before: (step, tables) => {
      if (step !== "delete notification_devices") return;
      tables.notification_devices![0]!.last_used_at = "2026-12-22T10:05:00+00:00"; tables.profiles![0]!.expo_push_token = NEW;
    } });
    assert.equal(await removeRegistrationByKey(w.db, ID, pushRemovalKey(row)), "refused");
    assert.equal(w.tables.profiles![0]!.expo_push_token, NEW);
    const gone = world({ before: (step, tables) => { if (step === "delete notification_devices") tables.notification_devices = []; } });
    assert.equal(await removeRegistrationByKey(gone.db, ID, pushRemovalKey(row)), "absent");
  });

  it("N59: one caller may ask a bounded number of times a minute, another caller is not affected, and the minute ends", () => {
    _resetRemovalAttempts();
    const t0 = 1_800_000_000_000;
    for (let n = 0; n < REMOVALS_PER_MINUTE; n++) assert.equal(removalAttemptAllowed("203.0.113.7", t0 + n), true);
    const wait = removalAttemptAllowed("203.0.113.7", t0 + 1_000);
    assert.ok(typeof wait === "number" && wait >= 1 && wait <= 60, String(wait));
    assert.equal(removalAttemptAllowed("203.0.113.8", t0 + 1_000), true);
    assert.equal(removalAttemptAllowed("203.0.113.7", t0 + 60_000), true);
    _resetRemovalAttempts();
  });
});
