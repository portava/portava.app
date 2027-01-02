/**
 * 4508, the shared allowance of discretionary pushes, on a real PostgreSQL (retention upgrade R1).
 *
 * The first part asks the database functions from separate sessions at once. The second runs the real NotificationRouter,
 * sendPushWithRetry and retry worker against the database; only the push provider is a stand-in, and every state is read
 * back from another session. Two controls take a protection away and show that the same check then fails.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { HAVE_DB, exec, jsonLiteral, psql, rows, scalar } from "./localDb.js";
import { openBridge, session } from "./asyncPsqlBridge.js";
import { _setTestFetch } from "../../lib/push.js";
import { PushRetryQueue } from "../../lib/pushRetryQueue.js";
import { sendPushWithRetry } from "../../lib/pushWithRetry.js";
import { invalidateFeatureFlagCache as invalidateFlagsCache } from "../../lib/hotPathCache.js";
import { LATE_RESERVATION_MS, giveBackUnanswered, pruneAllowance } from "../../lib/notificationAllowance.js";
import { publishTrialReport, type RawTrialReport } from "../../lib/retentionTaskReport.js";
import { NotificationRouter } from "../../services/notifications/NotificationRouter.js";
import type { NotificationRow } from "../../services/notifications/NotificationService.js";

const FLAG = "notification_shared_allowance_enabled";
const SKIP = !HAVE_DB && "LOCAL_DB_URL not set";
type Unit = { state: string; over_limit: boolean; enforced: boolean; holder: string; kind: string; delivery_key: string; policy_version: string };

const people: string[] = [];
function person(): string {
  const id = randomUUID();
  exec(`INSERT INTO auth.users (id,email) VALUES ('${id}','${id}@local.test'); INSERT INTO public.profiles (id,handle,name) VALUES ('${id}','al_${id.slice(0, 8)}','fixture') ON CONFLICT (id) DO NOTHING;`);
  people.push(id);
  return id;
}
const tag = randomUUID().slice(0, 8);
let policies = 0;
/** A policy of this test run. The numbers are fixtures; no product number exists. */
function policy(windows: unknown): string {
  const version = `t-${tag}-${(policies += 1)}`;
  exec(`INSERT INTO public.notification_allowance_policies(version,windows,note) VALUES ('${version}',${jsonLiteral(windows)},'fixture');`);
  return version;
}
function flag(enabled: boolean, metadata?: unknown): void {
  exec(`UPDATE public.feature_flags SET enabled=${enabled}${metadata === undefined ? "" : `, metadata=${metadata === null ? "NULL" : jsonLiteral(metadata)}`} WHERE flag='${FLAG}';`);
  invalidateFlagsCache();
}
/** Compass's own notices have their own switch, which is asked first. Returns what puts it back. */
function compassNotices(enabled: boolean): () => void {
  const was = scalar("SELECT enabled FROM public.feature_flags WHERE flag='compass_personal_notices_enabled'");
  const set = (v: string) => { exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('compass_personal_notices_enabled',${v}) ON CONFLICT (flag) DO UPDATE SET enabled=excluded.enabled;`); invalidateFlagsCache(); };
  set(String(enabled));
  return () => { if (was === null) exec("DELETE FROM public.feature_flags WHERE flag='compass_personal_notices_enabled';"); else set(was === "t" ? "true" : "false"); invalidateFlagsCache(); };
}
const all = (windows: unknown): string => { const v = policy(windows); flag(true, { mode: "all", policy_version: v }); return v; };
const reserveSql = (who: string, key: string, holder: string, fn = "notification_allowance_reserve") => `SELECT public.${fn}('${who}','${key}','compass.notice.event_match','${holder}');`;
const reserve = (who: string, key: string = `notice:${randomUUID()}`, holder: string = randomUUID()) =>
  JSON.parse(exec(`SET ROLE service_role; ${reserveSql(who, key, holder)}`).at(-1)!) as { outcome: string; reason?: string; hold?: boolean; over_limit?: boolean };
const settle = (key: string, holder: string, outcome: string) => exec(`SET ROLE service_role; SELECT public.notification_allowance_settle('${key}','${holder}','${outcome}');`).at(-1);
const units = (who: string) => rows<Unit>(`SELECT state,over_limit,enforced,holder,kind,delivery_key,policy_version FROM public.notification_allowance_units WHERE recipient_id='${who}' ORDER BY reserved_at, id`);
const states = (who: string) => units(who).map((u) => u.state);
const age = (key: string, by: string) => exec(`UPDATE public.notification_allowance_units SET reserved_at = reserved_at - interval '${by}' WHERE delivery_key='${key}';`);

function cleanUp(): void {
  flag(false, null);
  if (people.length) exec(`DELETE FROM public.notifications WHERE user_id IN (${people.map((p) => `'${p}'`).join(",")}); DELETE FROM public.push_retry_queue WHERE user_id IN (${people.map((p) => `'${p}'`).join(",")}); DELETE FROM auth.users WHERE id IN (${people.map((p) => `'${p}'`).join(",")});`);
  exec(`ALTER TABLE public.notification_allowance_policies DISABLE TRIGGER notification_allowance_policies_keep; DELETE FROM public.notification_allowance_policies WHERE version LIKE 't-${tag}-%'; ALTER TABLE public.notification_allowance_policies ENABLE TRIGGER notification_allowance_policies_keep;`);
}

describe("4508 the decision, asked by several sessions at once", { skip: SKIP }, () => {
  after(cleanUp);
  beforeEach(() => flag(false, null));

  it("starts off with no policy and no trial, and only the service role may ask", () => {
    assert.equal(scalar("SELECT count(*) FROM public.notification_allowance_trials"), "0");
    for (const fn of ["notification_allowance_reserve(uuid,text,text,uuid)", "notification_allowance_settle(text,uuid,text)", "notification_allowance_prune(integer)"]) {
      for (const [role, may] of [["anon", "f"], ["authenticated", "f"], ["service_role", "t"]] as const) assert.equal(scalar(`SELECT has_function_privilege('${role}','public.${fn}','EXECUTE')`), may, `${role} ${fn}`);
    }
    for (const table of ["units", "assignments", "trials", "policies", "objections", "switches"]) {
      for (const verb of ["INSERT", "UPDATE", "DELETE"]) assert.equal(scalar(`SELECT has_table_privilege('service_role','public.notification_allowance_${table}','${verb}')`), "f", `${table} ${verb}`);
      assert.equal(scalar(`SELECT has_table_privilege('authenticated','public.notification_allowance_${table}','SELECT')`), "f", table);
    }
  });

  it("off is the behaviour before: nothing is decided and nothing is written", () => {
    const me = person();
    assert.deepEqual(reserve(me), { outcome: "baseline" });
    assert.deepEqual(units(me), []);
  });

  // Every session keeps its transaction open after the decision, so all of them overlap.
  const race = async (who: string, n: number, fn?: string, sameKey?: string, holder?: string) => {
    const said = await Promise.all(Array.from({ length: n }, () => session(`BEGIN; SET LOCAL ROLE service_role; ${reserveSql(who, sameKey ?? `notice:${randomUUID()}`, holder ?? randomUUID(), fn)} SELECT pg_sleep(0.15); COMMIT;`)));
    for (const r of said) assert.equal(r.status, 0, r.stderr);
    return said.map((r) => JSON.parse(r.lines[0]!) as { outcome: string; reason?: string; hold?: boolean });
  };

  it("eight producers and two units: exactly two get one", async () => {
    const me = person();
    all([{ hours: 24, limit: 2 }]);
    const said = await race(me, 8);
    assert.equal(said.filter((s) => s.outcome === "granted").length, 2);
    assert.equal(said.filter((s) => s.reason === "allowance_spent").length, 6);
    assert.deepEqual(states(me).sort(), ["refused", "refused", "refused", "refused", "refused", "refused", "reserved", "reserved"]);
  });

  it("control: without the lock the same eight all get one", async () => {
    const me = person();
    all([{ hours: 24, limit: 2 }]);
    exec(`DO $x$ DECLARE d text := pg_get_functiondef('public.notification_allowance_reserve(uuid,text,text,uuid)'::regprocedure); w text;
      BEGIN w := regexp_replace(replace(d, 'notification_allowance_reserve(', 'notification_allowance_unlocked('), 'PERFORM pg_advisory_xact_lock[^;]*;', 'PERFORM pg_sleep(0);');
        IF w = replace(d, 'notification_allowance_reserve(', 'notification_allowance_unlocked(') THEN RAISE EXCEPTION 'the lock was not found'; END IF; EXECUTE w; END $x$;
      GRANT EXECUTE ON FUNCTION public.notification_allowance_unlocked(uuid,text,text,uuid) TO service_role;`);
    try { assert.ok((await race(me, 8, "notification_allowance_unlocked")).filter((s) => s.outcome === "granted").length > 2); }
    finally { exec("DROP FUNCTION public.notification_allowance_unlocked(uuid,text,text,uuid);"); }
  });

  it("the last unit of one person does not hold up another person", async () => {
    const [me, you] = [person(), person()];
    all([{ hours: 24, limit: 1 }]);
    const holding = session(`BEGIN; SET LOCAL ROLE service_role; ${reserveSql(me, `notice:${randomUUID()}`, randomUUID())} SELECT pg_sleep(1.5); COMMIT;`);
    await new Promise((r) => setTimeout(r, 400));
    const from = Date.now();
    assert.equal(reserve(you).outcome, "granted");
    assert.ok(Date.now() - from < 1_000);
    await holding;
  });

  it("five retries of one push at once spend one unit; five other dispatches of it get none", async () => {
    const me = person(), key = `notice:${randomUUID()}`, holder = randomUUID();
    all([{ hours: 24, limit: 3 }]);
    assert.ok((await race(me, 5, undefined, key, holder)).every((s) => s.outcome === "granted" && s.hold === true));
    assert.deepEqual(states(me), ["reserved"]);
    assert.ok((await race(me, 5, undefined, key)).every((s) => s.reason === "allowance_already_used"));
    assert.deepEqual(units(me).map((u) => [u.state, u.holder]), [["reserved", holder]]);
  });

  it("a unit is given back once, for a known non-delivery only", async () => {
    const me = person(), key = `notice:${randomUUID()}`, holder = randomUUID();
    all([{ hours: 24, limit: 1 }]);
    reserve(me, key, holder);
    assert.equal(settle(key, randomUUID(), "not_delivered"), "missing", "somebody else's unit");
    assert.equal(reserve(me).reason, "allowance_spent");
    const many = await Promise.all(Array.from({ length: 4 }, () => session(`SET ROLE service_role; SELECT public.notification_allowance_settle('${key}','${holder}','not_delivered');`)));
    assert.deepEqual(many.map((r) => r.lines.at(-1)), ["released", "released", "released", "released"]);
    assert.equal(reserve(me).outcome, "granted");
    assert.equal(reserve(me).reason, "allowance_spent", "one came back, not four");
    assert.equal(settle(key, holder, "accepted"), "released", "a unit that was given back is not taken again by a late report");
  });

  it("an uncertain answer keeps the unit, and the push gets no second send", () => {
    const me = person(), key = `notice:${randomUUID()}`, holder = randomUUID();
    all([{ hours: 24, limit: 1 }]);
    reserve(me, key, holder);
    assert.equal(settle(key, holder, "uncertain"), "uncertain");
    assert.equal(settle(key, holder, "not_delivered"), "uncertain");
    assert.equal(reserve(me, key, holder).reason, "allowance_already_used");
    assert.equal(reserve(me).reason, "allowance_spent");
    assert.equal(settle(key, holder, "accepted"), "accepted", "a later proof of acceptance is kept");
  });

  it("a server that dies inside the decision has taken nothing; one that dies after it has", async () => {
    const me = person();
    all([{ hours: 24, limit: 1 }]);
    const dying = session(`SET application_name='allowance-${tag}'; BEGIN; SET LOCAL ROLE service_role; ${reserveSql(me, `notice:${randomUUID()}`, randomUUID())} SELECT pg_sleep(20); COMMIT;`);
    for (let i = 0; i < 50 && scalar(`SELECT count(*) FROM pg_stat_activity WHERE application_name='allowance-${tag}' AND query LIKE '%pg_sleep%' AND state='active'`) !== "1"; i += 1) await new Promise((r) => setTimeout(r, 50));
    exec(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name='allowance-${tag}';`);
    assert.notEqual((await dying).status, 0);
    assert.deepEqual(units(me), []);
    const key = `notice:${randomUUID()}`;
    assert.equal(reserve(me, key).outcome, "granted"); // and nobody ever settles it
    assert.equal(reserve(me).reason, "allowance_spent");
    age(key, "23 hours 59 minutes");
    assert.equal(reserve(me).reason, "allowance_spent");
    age(key, "2 minutes");
    assert.equal(reserve(me).outcome, "granted", "it leaves with its window");
  });

  it("windows are elapsed hours: every window holds, and no clock or time zone changes them", () => {
    const me = person();
    all([{ hours: 24, limit: 2 }, { hours: 168, limit: 3 }]);
    const keys = Array.from({ length: 3 }, () => `notice:${randomUUID()}`);
    for (const k of keys.slice(0, 2)) { assert.equal(reserve(me, k).outcome, "granted"); age(k, "3 days"); }
    assert.equal(reserve(me, keys[2]).outcome, "granted");
    assert.equal(reserve(me).reason, "allowance_spent", "one in 24 hours, but three in 168");
    age(keys[0]!, "97 hours");
    assert.equal(reserve(me).outcome, "granted", "the week has room again");

    // The last unit is 23 h 59 min old. A zone whose clocks changed in between, and a person who moved, count the same.
    const you = person(), key = `notice:${randomUUID()}`;
    all([{ hours: 24, limit: 1 }]);
    reserve(you, key); age(key, "23 hours 59 minutes");
    const changed = new Date(Date.now() - 12 * 3_600_000), day = (d: Date) => Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000);
    for (const zone of ["UTC", "Pacific/Kiritimati", "Etc/GMT+12", `STD0DST-3,${day(changed)}/0,${(day(changed) + 180) % 365}/0`, `STD0DST3,${day(changed)}/0,${(day(changed) + 180) % 365}/0`]) {
      exec(`INSERT INTO public.notification_preferences(user_id,timezone) VALUES ('${you}','${zone.startsWith("STD") ? "Asia/Tokyo" : zone}') ON CONFLICT (user_id) DO UPDATE SET timezone=excluded.timezone;`);
      const said = exec(`SET timezone='${zone}'; SET ROLE service_role; ${reserveSql(you, `notice:${randomUUID()}`, randomUUID())}`).at(-1)!;
      assert.equal(JSON.parse(said).reason, "allowance_spent", zone);
    }
    age(key, "1 minute");
    assert.equal(reserve(you).outcome, "granted");
  });

  it("a new policy, off and on again, and another server change nothing that was spent or is held", () => {
    const me = person(), key = `notice:${randomUUID()}`, holder = randomUUID();
    const first = all([{ hours: 24, limit: 2 }]);
    reserve(me, key, holder); reserve(me);
    flag(false);
    assert.equal(reserve(me).outcome, "baseline");
    flag(true);
    assert.equal(reserve(me).reason, "allowance_spent", "on again: the two still count");
    const second = all([{ hours: 24, limit: 3 }]);
    assert.equal(reserve(me, key, holder).outcome, "granted", "the held unit goes on under the new policy");
    assert.equal(units(me).find((u) => u.delivery_key === key)!.policy_version, first, "and keeps the policy it was decided under");
    assert.equal(reserve(me).outcome, "granted");
    assert.equal(reserve(me).reason, "allowance_spent");
    assert.equal(units(me).at(-1)!.policy_version, second);
    flag(true, { mode: "nonsense" });
    assert.equal(reserve(me, key, holder).outcome, "granted", "a broken setting does not orphan it");
  });

  it("on without a valid policy or trial refuses, whatever is wrong with it", () => {
    const me = person(), v = policy([{ hours: 24, limit: 100 }]);
    for (const metadata of [null, {}, [], "all", { mode: "all" }, { mode: "all", policy_version: "no-such" }, { policy_version: v }, { mode: "ALL", policy_version: v }, { mode: "observe" }, { mode: "trial" }, { mode: "trial", trial_key: "no-such" }, { mode: ["all"], policy_version: v }]) {
      flag(true, metadata);
      assert.deepEqual(reserve(me), { outcome: "refused", reason: "allowance_misconfigured" }, JSON.stringify(metadata));
    }
    assert.deepEqual(units(me), []);
  });

  it("observe counts and limits nobody", () => {
    const me = person();
    flag(true, { mode: "observe", policy_version: policy([{ hours: 24, limit: 1 }]) });
    assert.deepEqual([reserve(me), reserve(me)].map((r) => [r.outcome, r.hold, r.over_limit]), [["granted", true, false], ["granted", true, true]]);
    assert.ok(units(me).every((u) => !u.enforced));
  });

  it("observe marks what the policy would have held back: as many as it then does", () => {
    const limited = person(), watched = person(), v = policy([{ hours: 24, limit: 1 }]);
    const every10hours = (who: string) => { for (let i = 0; i < 24; i += 1) { reserve(who); exec(`UPDATE public.notification_allowance_units SET reserved_at = reserved_at - interval '10 hours' WHERE recipient_id='${who}';`); } return units(who).filter((u) => u.over_limit).length; };
    flag(true, { mode: "all", policy_version: v }); const refused = every10hours(limited);
    flag(true, { mode: "observe", policy_version: v });
    assert.deepEqual([refused, every10hours(watched)], [16, 16]);
    assert.equal(units(watched).filter((u) => u.state === "reserved").length, 24, "nobody was limited");
    const strict = policy([{ hours: 24, limit: 1 }]), wide = policy([{ hours: 24, limit: 3 }]), me = person();
    flag(true, { mode: "observe", policy_version: strict });
    for (let i = 0; i < 3; i += 1) reserve(me); // the strict policy marks two of them
    flag(true, { mode: "observe", policy_version: wide });
    reserve(me);
    assert.deepEqual(units(me).map((u) => u.over_limit).sort(), [false, true, true, true], "a mark made under another policy says nothing about this one: the fourth is over");
    // What was sent counts in full as soon as the policy is enforced, and a mark made under another policy says nothing.
    flag(true, { mode: "all", policy_version: policy([{ hours: 720, limit: 24 }]) });
    assert.equal(reserve(watched).reason, "allowance_spent");
  });

  it("the switch leaves a record of every change, which nobody edits", () => {
    const last = () => rows<Record<string, unknown>>("SELECT enabled, mode, policy_version, trial_key FROM public.notification_allowance_switches ORDER BY id DESC LIMIT 1")[0];
    const count = () => Number(scalar("SELECT count(*) FROM public.notification_allowance_switches"));
    flag(true, { mode: "trial", trial_key: "x" });
    assert.deepEqual(last(), { enabled: true, mode: "trial", policy_version: null, trial_key: "x" });
    const n = count();
    exec(`UPDATE public.feature_flags SET description = description WHERE flag='${FLAG}'; UPDATE public.feature_flags SET enabled = enabled WHERE flag <> '${FLAG}';`);
    assert.equal(count(), n, "nothing changed, and no other switch is noted");
    for (const odd of [null, [], "x", 3]) flag(true, odd);
    assert.deepEqual([count(), last()], [n + 4, { enabled: true, mode: null, policy_version: null, trial_key: null }]);
    flag(false, null);
    assert.equal(last()!.enabled, false);
    for (const sql of ["DELETE FROM public.notification_allowance_switches", "UPDATE public.notification_allowance_switches SET enabled=true"]) assert.match(psql(`${sql};`).stderr, /only added to/);
  });

  it("the migration's own check still passes once the allowance is in use", () => {
    all([{ hours: 24, limit: 2 }]);
    const sql = readFileSync(new URL("../../migrations/4508_notification_shared_allowance.sql", import.meta.url), "utf8");
    const block = /DO \$post\$[\s\S]*?\$post\$;/.exec(sql)![0];
    assert.equal(psql(block).status, 0);
    assert.notEqual(psql(`BEGIN; GRANT UPDATE ON public.notification_allowance_units TO service_role; ${block} ROLLBACK;`).status, 0, "and it can fail");
  });

  it("a refusal stands when the same push is offered again", () => {
    const me = person(), first = `notice:${randomUUID()}`, second = `notice:${randomUUID()}`;
    all([{ hours: 24, limit: 1 }]);
    reserve(me, first);
    assert.equal(reserve(me, second).reason, "allowance_spent");
    age(first, "25 hours");
    assert.equal(reserve(me, second).reason, "allowance_spent");
    assert.equal(reserve(me).outcome, "granted");
  });

  it("a policy is valid or it is not stored, and never changes", () => {
    for (const bad of [[], {}, [{ hours: 24 }], [{ hours: 0, limit: 1 }], [{ hours: 721, limit: 1 }], [{ hours: 24, limit: 0 }], [{ hours: 24, limit: 101 }], [{ hours: 1.5, limit: 1 }], [{ hours: "24", limit: 1 }],
      [{ hours: 24, limit: 1, per: "day" }], [{ hours: 24, limit: 1 }, { hours: 24, limit: 2 }], [1], Array.from({ length: 5 }, (_, i) => ({ hours: i + 1, limit: 1 }))]) {
      assert.notEqual(psql(`INSERT INTO public.notification_allowance_policies(version,windows,note) VALUES ('t-${tag}-bad',${jsonLiteral(bad)},'x');`).status, 0, JSON.stringify(bad));
    }
    const v = policy([{ hours: 1, limit: 1 }, { hours: 720, limit: 100 }]);
    for (const change of [`UPDATE public.notification_allowance_policies SET windows='[{"hours":1,"limit":9}]' WHERE version='${v}'`, `DELETE FROM public.notification_allowance_policies WHERE version='${v}'`]) assert.match(psql(change).stderr, /never changed or removed/);
  });

  it("refuses an older snapshot and a key that is somebody else's", () => {
    const [me, you] = [person(), person()], key = `notice:${randomUUID()}`;
    all([{ hours: 24, limit: 5 }]);
    reserve(me, key);
    assert.match(psql(`SET ROLE service_role; ${reserveSql(you, key, randomUUID())}`).stderr, /belongs to another recipient/);
    assert.match(psql(`BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE service_role; ${reserveSql(me, `notice:${randomUUID()}`, randomUUID())}`).stderr, /needs READ COMMITTED/);
  });

  it("units go after 30 days and with the account", async () => {
    const [me, you] = [person(), person()], old = `notice:${randomUUID()}`, recent = `notice:${randomUUID()}`;
    all([{ hours: 720, limit: 100 }]);
    reserve(me, old); reserve(me, recent); reserve(you);
    age(old, "721 hours"); age(recent, "719 hours");
    assert.ok(await pruneAllowance(openBridge().client) >= 1);
    assert.deepEqual(units(me).map((u) => u.delivery_key), [recent]);
    exec(`DELETE FROM auth.users WHERE id='${you}';`);
    assert.deepEqual(units(you), []);
  });
});

// ── The real senders ─────────────────────────────────────────────────────────
type Answer = "ok" | "gone" | "refused" | "busy" | "lost" | "no-ticket";
describe("4508 the router, the direct sender and the retry worker on the database", { skip: SKIP }, () => {
  const bridge = SKIP ? (null as never) : openBridge();
  const db = SKIP ? (null as never) : bridge.client;
  let asked: Array<Record<string, unknown>> = [];
  let answers: Answer[] = [];
  let compassBack = () => {};
  /** Also the retries that an earlier case left waiting: every worker here takes whatever is due. */
  const clean = () => { flag(false, null); bridge.faults.length = 0; bridge.log.length = 0; answers = []; asked = []; if (people.length) exec(`DELETE FROM public.push_retry_queue WHERE user_id IN ('${people.join("','")}');`); };
  before(() => {
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const messages = JSON.parse(init.body) as Array<Record<string, unknown>>;
      asked.push(...messages);
      const how = answers.shift() ?? "ok";
      if (how === "lost") throw new Error("socket hang up");
      if (how === "busy") return new Response("busy", { status: 503 });
      if (how === "refused") return new Response("no", { status: 400 });
      if (how === "no-ticket") return new Response("{}", { status: 200 });
      return new Response(JSON.stringify({ data: messages.map(() => how === "gone" ? { status: "error", message: "x", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: randomUUID() }) }), { status: 200 });
    }) as unknown as typeof fetch);
    compassBack = compassNotices(true);
  });
  after(() => { _setTestFetch(null); compassBack(); clean(); cleanUp(); });
  beforeEach(clean);
  afterEach(() => assert.deepEqual(bridge.unmodelled, []));

  const withPhones = (n = 1): string => {
    const id = person();
    exec(`UPDATE public.profiles SET expo_push_token='ExponentPushToken[${id}-0]' WHERE id='${id}';` +
      Array.from({ length: n }, (_, i) => `INSERT INTO public.notification_devices(user_id,push_token) VALUES ('${id}','ExponentPushToken[${id}-${i}]');`).join(""));
    return id;
  };
  /** A stored notice, as a producer leaves it for the router. */
  const notice = (who: string, over: { eventType?: string; category?: string; priority?: string } = {}): NotificationRow => {
    const id = randomUUID(), n = { eventType: "passport.stamp_earned", category: "passport", priority: "normal", ...over };
    exec(`INSERT INTO public.notifications(id,user_id,event_type,category,priority,title,body) VALUES ('${id}','${who}','${n.eventType}','${n.category}','${n.priority}','Title','Body');`);
    return { id, userId: who, actorId: null, title: "Title", body: "Body", actionUrl: null, sourceType: null, sourceId: null, metadata: {}, createdAt: new Date().toISOString(), ...n } as unknown as NotificationRow;
  };
  const route = (n: NotificationRow) => new NotificationRouter(db).route(n);
  const attempts = (n: NotificationRow) => rows<{ status: string; error_message: string | null }>(`SELECT status,error_message FROM public.notification_delivery_attempts WHERE notification_id='${n.id}' AND channel='push' ORDER BY created_at`).map((a) => [a.status, a.error_message]);
  const runWorker = async (who: string) => { exec(`UPDATE public.push_retry_queue SET next_retry_at=now()-interval '1 second' WHERE user_id='${who}' AND status='queued';`); await new PushRetryQueue(db).processQueue(); };
  const review = (eventId = randomUUID()) => ({ title: "How was the event?", body: "Leave a review", data: { eventId, type: "event_review_prompt" } });

  it("off: the same pushes, the same records, no call and no unit", async () => {
    const me = withPhones();
    const a = notice(me), b = notice(me);
    await route(a);
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review());
    const withSwitch = [asked.length, attempts(a)];
    assert.ok(!bridge.log.some((l) => l.path.includes("notification_allowance")));
    exec(`DELETE FROM public.feature_flags WHERE flag='${FLAG}';`); // a database without 4508
    invalidateFlagsCache(); asked = [];
    try {
      await route(b);
      await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review());
      assert.deepEqual([asked.length, attempts(b)], withSwitch);
    } finally { exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('${FLAG}',false);`); }
    assert.deepEqual(withSwitch, [2, [["sent", null]]]);
    assert.deepEqual(units(me), []);
  });

  it("different producers share the allowance, all phones of one push are one unit, and the notice stays in the app", async () => {
    const me = withPhones(3);
    all([{ hours: 24, limit: 2 }]);
    await route(notice(me));
    assert.equal(asked.length, 3);
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review());
    assert.deepEqual(states(me), ["accepted", "accepted"]);
    asked = [];
    const third = notice(me, { eventType: "compass.notice.event_match", category: "compass" });
    await route(third);
    assert.deepEqual(asked, []);
    assert.deepEqual(attempts(third), [["suppressed", "allowance_spent"]]);
    assert.equal(scalar(`SELECT count(*) FROM public.notifications WHERE id='${third.id}' AND dismissed_at IS NULL`), "1");
    assert.equal(scalar(`SELECT status FROM public.notification_delivery_attempts WHERE notification_id='${third.id}' AND channel='in_app'`), "sent");
    assert.deepEqual(await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review()), { sent: 0, errors: [] });
    assert.equal(scalar(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${me}'`), "0");
  });

  it("two producers at one time and one unit: one push", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    await Promise.all([route(notice(me)), route(notice(me)), sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review())]);
    assert.equal(asked.length, 1);
    assert.deepEqual(states(me).sort(), ["accepted", "refused", "refused"]);
  });

  it("one recipient without a unit does not cost the others theirs", async () => {
    const [me, you] = [withPhones(), withPhones()];
    all([{ hours: 24, limit: 1 }]);
    reserve(me);
    const r = await sendPushWithRetry(db, [me, you].map((id) => ({ userId: id, tokens: [`ExponentPushToken[${id}-0]`] })), review());
    assert.equal(r.sent, 1);
    assert.deepEqual(asked.map((m) => m.to), [`ExponentPushToken[${you}-0]`]);
  });

  it("safety, service, messages and bookings go out with nothing left, misconfigured, and with the decision down", async () => {
    const kinds = [["safe_return.missed", "safe_return", "urgent"], ["telegraph.message", "telegraph", "important"], ["rent_buddy.booking_accepted", "rent_buddy", "important"], ["trip.member_removed", "trips", "important"], ["layover.return.leave_now", "airport", "urgent"], ["compass.warning", "compass", "important"]] as const;
    const conditions: Array<[string, (who: string) => void]> = [
      ["spent", (who) => { all([{ hours: 24, limit: 1 }]); reserve(who); }], ["misconfigured", () => flag(true, {})],
      ["down", () => { all([{ hours: 24, limit: 1 }]); bridge.faults.push((q) => q.target.includes("notification_allowance") ? { status: 500, body: { code: "XX000", message: "down" } } : null); }],
    ];
    for (const [name, condition] of conditions) {
      for (const [eventType, category, priority] of kinds) {
        clean();
        const me = withPhones();
        condition(me); // the flag cache is cleared by every change above
        const before = units(me).length, n = notice(me, { eventType, category, priority });
        await route(n);
        assert.equal(asked.length, 1, `${eventType} while ${name}`);
        assert.equal(units(me).length, before, `${eventType} takes no unit`);
      }
      const me = withPhones(), d = notice(me);
      asked = [];
      await route(d);
      if (name !== "spent") assert.deepEqual([asked.length, attempts(d)], [0, [["suppressed", name === "down" ? "allowance_unavailable; queued for retry" : "allowance_misconfigured"]]]);
    }
  });

  it("no way round it by calling it urgent, safety or a digest", async () => {
    all([{ hours: 24, limit: 1 }]);
    for (const over of [{ priority: "urgent" }, { category: "safety", priority: "urgent" }, { category: "admin" }, { eventType: "compass.notice.event_match", category: "safe_return" }, { eventType: "digest.everything", priority: "urgent" }]) {
      const me = withPhones(); // each their own: the Attention Engine's daily budget stays and would answer first
      reserve(me);
      const n = notice(me, over);
      await route(n);
      assert.deepEqual(attempts(n), [["suppressed", "allowance_spent"]], JSON.stringify(over));
      assert.equal(scalar(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${me}' AND status IN ('queued','processing')`), "0", "no claim is left that a worker would send");
    }
    await route(notice(withPhones(), { eventType: "digest.passport", priority: "urgent" })); // a registered digest is in the app only
    assert.deepEqual(asked, []);
  });

  it("what a person switched off, and what never reached the provider, costs nothing", async () => {
    all([{ hours: 24, limit: 5 }]);
    const off = withPhones(), quiet = withPhones(), none = person();
    exec(`INSERT INTO public.notification_preferences(user_id,push_enabled) VALUES ('${off}',false);
      INSERT INTO public.notification_preferences(user_id,quiet_hours_enabled,quiet_start,quiet_end,timezone) VALUES ('${quiet}',true,'00:00','23:59','UTC');`);
    for (const who of [off, quiet, none]) { await route(notice(who)); await sendPushWithRetry(db, { userId: who, tokens: [] }, review()); assert.deepEqual(units(who), []); }
    await sendPushWithRetry(db, { userId: off, tokens: [`ExponentPushToken[${off}-0]`] }, review());
    assert.deepEqual([asked.length, units(off)], [0, []]);
    for (const how of ["refused", "gone"] as const) {
      const me = withPhones(); answers = [how];
      await route(notice(me));
      assert.deepEqual(states(me), ["released"], how);
    }
  });

  it("a retry sends under the unit of its first attempt, and the provider never sees the mark", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    answers = ["busy"];
    const n = notice(me);
    await route(n);
    assert.deepEqual(states(me), ["reserved"]);
    assert.equal(reserve(me).reason, "allowance_spent", "a push that waits keeps its unit");
    const { holder } = units(me)[0]!;
    assert.deepEqual(rows<{ mark: unknown }>(`SELECT payload->'allowance' AS mark FROM public.push_retry_queue WHERE user_id='${me}'`), [{ mark: { key: `notice:${n.id}`, holder } }]);
    await runWorker(me);
    assert.equal(asked.length, 2);
    assert.ok(!JSON.stringify(asked).includes(holder));
    assert.deepEqual(attempts(n), [["sent", null]]);
    assert.deepEqual(units(me).filter((u) => u.state !== "refused").map((u) => [u.state, u.holder]), [["accepted", holder]]);
  });

  it("a retry that is given up gives the unit back; one that was cancelled does too", async () => {
    for (const [why, change] of [
      ["three refusals", ""],
      ["the person switched pushes off", (who: string) => `INSERT INTO public.notification_preferences(user_id,push_enabled) VALUES ('${who}',false);`],
      ["dismissed", (who: string) => `UPDATE public.notifications SET dismissed_at=now() WHERE user_id='${who}';`],
      ["signed out of the phone", (who: string) => `DELETE FROM public.notification_devices WHERE user_id='${who}'; UPDATE public.profiles SET expo_push_token=NULL WHERE id='${who}';`],
      ["too old", (who: string) => `UPDATE public.push_retry_queue SET payload=payload||'{"eventAt":"2020-01-01T00:00:00Z"}' WHERE user_id='${who}';`],
    ] as const) {
      clean();
      const me = withPhones();
      all([{ hours: 24, limit: 1 }]);
      answers = ["busy", "busy", "busy", "busy", "busy"];
      await route(notice(me));
      if (change) exec(change(me));
      for (let i = 0; i < 4; i += 1) await runWorker(me);
      assert.deepEqual(states(me), ["released"], why);
      assert.equal(reserve(me).outcome, "granted", why);
    }
  });

  it("a direct push whose event is gone is not retried, and its unit comes back", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    answers = ["busy"];
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review());
    assert.deepEqual(states(me), ["reserved"]);
    await runWorker(me);
    assert.deepEqual([asked.length, states(me)], [1, ["released"]]);
  });

  it("no answer from the provider: the unit is kept and nothing is sent again", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    answers = ["lost"];
    await route(notice(me));
    await runWorker(me); await runWorker(me);
    assert.equal(asked.length, 1);
    assert.deepEqual(states(me), ["uncertain"]);
    const you = withPhones(); answers = ["no-ticket"]; asked = [];
    await route(notice(you));
    assert.deepEqual([asked.length, states(you)], [1, ["uncertain"]]);
  });

  it("a worker that died while the provider was asked: no second send, and the unit is kept", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    answers = ["busy"];
    await route(notice(me));
    exec(`UPDATE public.push_retry_queue SET payload=payload||'{"asked":true}' WHERE user_id='${me}';`);
    await runWorker(me);
    assert.equal(asked.length, 1);
    assert.deepEqual(states(me), ["uncertain"]);
  });

  it("switched off, or changed, while a push waits: the retry goes out and its unit is settled", async () => {
    for (const change of [() => flag(false), () => flag(true, {}), () => all([{ hours: 1, limit: 1 }])]) {
      clean();
      const me = withPhones();
      all([{ hours: 24, limit: 1 }]);
      answers = ["busy"];
      await route(notice(me));
      change();
      await runWorker(me);
      assert.equal(asked.length, 2);
      assert.deepEqual(states(me), ["accepted"]);
    }
  });

  it("a push that began before the allowance was switched on is charged once by its retry", async () => {
    const me = withPhones();
    answers = ["busy", "busy"];
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, { title: "Milestone", body: "x", data: { type: "stamp_milestone", screen: "passport" } });
    all([{ hours: 24, limit: 1 }]);
    await runWorker(me);
    assert.deepEqual(states(me), ["reserved"]);
    await runWorker(me);
    assert.deepEqual([asked.length, states(me)], [3, ["accepted"]]);
  });

  it("the decision's answer is lost: nothing is sent now, and the retry sends under the unit that was taken", async () => {
    const me = withPhones();
    all([{ hours: 24, limit: 1 }]);
    const lossy = Object.create(db) as typeof db;
    lossy.rpc = (async (name: string, args: unknown) => { const r = await db.rpc(name, args as never); return name === "notification_allowance_reserve" ? { data: null, error: { code: "08006", message: "lost" } } : r; }) as never;
    const n = notice(me);
    await new NotificationRouter(lossy).route(n);
    assert.deepEqual([asked.length, states(me), attempts(n)], [0, ["reserved"], [["suppressed", "allowance_unavailable; queued for retry"]]]);
    await runWorker(me);
    assert.deepEqual([asked.length, states(me), attempts(n)], [1, ["accepted"], [["sent", null]]], "one push, one unit");
    // The same for a push without a notice.
    const you = withPhones(); asked = [];
    await sendPushWithRetry(lossy, { userId: you, tokens: [`ExponentPushToken[${you}-0]`] }, { title: "Milestone", body: "x", data: { type: "stamp_milestone", screen: "passport" } });
    assert.deepEqual([asked.length, states(you)], [0, ["reserved"]]);
    await runWorker(you);
    assert.deepEqual([asked.length, states(you)], [1, ["accepted"]]);
  });

  it("a unit that nobody may have used is given back later, unless its push is in the retry queue after all", async () => {
    const me = withPhones(), payload = { title: "Milestone", body: "x", data: { type: "stamp_milestone" } };
    all([{ hours: 24, limit: 5 }]);
    const lost = { key: `direct:${randomUUID()}`, holder: randomUUID() }, stored = { key: `direct:${randomUUID()}`, holder: randomUUID() };
    await giveBackUnanswered(db, lost); await giveBackUnanswered(db, stored); // neither is there yet
    await new PushRetryQueue(db).enqueue({ notificationId: null, userId: me, tokens: [`ExponentPushToken[${me}-0]`], payload, deliveryAttemptId: null, lastError: "x", eventType: "stamp_milestone", allowance: stored });
    reserve(me, lost.key, lost.holder); reserve(me, stored.key, stored.holder); // one answer that came late, and the worker's own question
    await new Promise((r) => setTimeout(r, LATE_RESERVATION_MS + 1_500));
    assert.deepEqual(Object.fromEntries(units(me).map((u) => [u.holder, u.state])), { [lost.holder]: "released", [stored.holder]: "reserved" });
  });

  it("a worker that no longer has the row asks for no unit", async () => {
    const me = withPhones();
    answers = ["busy"];
    await route(notice(me));
    all([{ hours: 24, limit: 1 }]);
    // The last thing read before the row is written is the switch: another worker takes the row at that moment.
    bridge.faults.push((q) => { if (q.target === "feature_flags" && (q.params.get("flag") ?? "").includes(FLAG)) exec(`UPDATE public.push_retry_queue SET claim_nonce='${randomUUID()}' WHERE user_id='${me}' AND status='processing';`); return null; });
    await runWorker(me);
    assert.deepEqual([asked.length, states(me), bridge.log.filter((l) => l.path.includes("notification_allowance_reserve")).length], [1, [], 0]);
  });

  it("a worker that ends a push gives back what it took, also when a write of its own failed or its claim was lost", async () => {
    for (const how of ["the write before the send fails", "another worker has taken the row"]) {
      clean();
      const me = withPhones(), n = notice(me);
      answers = ["busy"];
      await route(n); // queued while the switch is off: no unit yet
      all([{ hours: 24, limit: 1 }]);
      const lossy = Object.create(db) as typeof db;
      lossy.rpc = (async (name: string, args: unknown) => {
        const r = await db.rpc(name, args as never);
        if (name !== "notification_allowance_reserve") return r;
        if (how.startsWith("another")) exec(`UPDATE public.push_retry_queue SET claim_nonce='${randomUUID()}' WHERE user_id='${me}';`);
        else bridge.faults.push((q) => q.method === "PATCH" && q.target === "push_retry_queue" ? { status: 503, body: { code: "XX000", message: "down" } } : null);
        return r;
      }) as never;
      exec(`UPDATE public.push_retry_queue SET next_retry_at=now()-interval '1 second' WHERE user_id='${me}';`);
      await new PushRetryQueue(lossy).processQueue();
      bridge.faults.length = 0;
      assert.deepEqual([asked.length, states(me)], [1, ["reserved"]], how);
      // The next worker ends the row before it would ask: the notice was dismissed meanwhile.
      exec(`UPDATE public.notifications SET dismissed_at=now() WHERE id='${n.id}'; UPDATE public.push_retry_queue SET status='queued', claim_nonce=NULL WHERE user_id='${me}';`);
      await runWorker(me);
      assert.deepEqual([asked.length, states(me)], [1, ["released"]], how);
    }
  });

  it("an unreadable switch: without 4508 the push goes out as before; with it the database decides", async () => {
    const me = withPhones(), you = withPhones();
    const blind = (absent: boolean) => { bridge.faults.length = 0; bridge.faults.push((q) =>
      q.target === "feature_flags" && (q.params.get("flag") ?? "").includes(FLAG) ? { status: 500, body: { code: "XX000", message: "unreadable" } }
        : absent && q.target.includes("notification_allowance") ? { status: 404, body: { code: "PGRST202", message: "no such function" } } : null); };
    blind(true);
    await route(notice(me));
    assert.deepEqual([asked.length, states(me)], [1, []]);
    blind(false); // the switch is off, which the function reads itself
    await route(notice(me));
    assert.deepEqual([asked.length, states(me)], [2, []]);
    all([{ hours: 24, limit: 1 }]); blind(false); reserve(you); asked = [];
    await route(notice(you));
    assert.deepEqual(asked, []);
  });

  it("the two paths that ask about one event ask once", async () => {
    const me = withPhones(), eventId = randomUUID();
    all([{ hours: 24, limit: 5 }]);
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, review(eventId));
    await sendPushWithRetry(db, { userId: me, tokens: [`ExponentPushToken[${me}-0]`] }, { title: "How was the event?", body: "x", data: { type: "review_prompt", entityType: "event", entityId: eventId } });
    assert.deepEqual([asked.length, states(me)], [1, ["accepted"]]);
  });

  // ── The trial (retention upgrade R3) ───────────────────────────────────────
  describe("the trial of the allowance", () => {
    type Arm = "treatment" | "control";
    let trials = 0;
    const draft = (over: { share?: number; target?: number; windows?: unknown } = {}): string => {
      const key = `t-${tag}-r${(trials += 1)}`, v = policy(over.windows ?? [{ hours: 24, limit: 1 }]);
      exec(`INSERT INTO public.notification_allowance_trials(trial_key,protocol_version,metric_version,policy_version,treatment_share,target_assigned) VALUES ('${key}','allowance-trial/v1','retention-tasks/v1','${v}',${over.share ?? 0.5},${over.target ?? 100000});`);
      return key;
    };
    const switchTo = (key: string, on = true) => flag(on, { mode: "trial", trial_key: key });
    const start = (key: string) => exec(`SELECT public.notification_allowance_trial_start('${key}','fixture approval','fixture baseline','fixture');`);
    const stop = (key: string) => exec(`SELECT public.notification_allowance_trial_stop('${key}','fixture');`);
    const running = (over: Parameters<typeof draft>[0] = {}): string => { const key = draft(over); start(key); switchTo(key); return key; };
    const enrol = (key: string, batch = 100000) => Number(scalar(`SELECT public.notification_allowance_trial_enrol('${key}',${batch})`));
    const arms = (key: string) => scalar(`SELECT string_agg(recipient_id::text||arm||assigned_at::text, ',' ORDER BY recipient_id) FROM public.notification_allowance_assignments WHERE trial_key='${key}'`);
    const report = (key: string) => publishTrialReport(JSON.parse(exec(`SET ROLE service_role; SELECT public.notification_allowance_trial_report('${key}');`).at(-1)!) as RawTrialReport);
    /** People who may take part, written in one statement. */
    const crowd = (n: number): string[] => {
      const ids = Array.from({ length: n }, () => randomUUID());
      exec(`INSERT INTO auth.users(id,email) SELECT x::uuid, x||'@local.test' FROM unnest(ARRAY['${ids.join("','")}']) x;
        INSERT INTO public.profiles(id,handle,name) SELECT x::uuid, 'al_'||replace(x,'-',''), 'fixture' FROM unnest(ARRAY['${ids.join("','")}']) x ON CONFLICT (id) DO NOTHING;
        UPDATE public.profiles SET account_status='active', role='user', expo_push_token='ExponentPushToken['||id||'-0]' WHERE id = ANY (ARRAY['${ids.join("','")}']::uuid[]);
        INSERT INTO public.notification_devices(user_id,push_token) SELECT x::uuid, 'ExponentPushToken['||x||'-0]' FROM unnest(ARRAY['${ids.join("','")}']) x;`);
      people.push(...ids);
      return ids;
    };
    const armOf = (key: string, who: string) => scalar(`SELECT arm FROM public.notification_allowance_assignments WHERE trial_key='${key}' AND recipient_id='${who}'`) as Arm | null;
    /** Somebody of this test's own people in that arm. 30 draws miss an arm once in 10^9. */
    const oneOf = (key: string, among: string[], arm: Arm): string => among.find((id) => armOf(key, id) === arm) ?? assert.fail(`nobody in ${arm}`);
    after(() => exec(`UPDATE public.feature_flags SET enabled=false, metadata=NULL WHERE flag='${FLAG}';
      ALTER TABLE public.notification_allowance_trials DISABLE TRIGGER notification_allowance_trials_keep; ALTER TABLE public.notification_allowance_assignments DISABLE TRIGGER notification_allowance_assignments_keep;
      DELETE FROM public.notification_allowance_units WHERE trial_key LIKE 't-${tag}-%'; DELETE FROM public.notification_allowance_assignments WHERE trial_key LIKE 't-${tag}-%'; DELETE FROM public.notification_allowance_trials WHERE trial_key LIKE 't-${tag}-%';
      ALTER TABLE public.notification_allowance_trials ENABLE TRIGGER notification_allowance_trials_keep; ALTER TABLE public.notification_allowance_assignments ENABLE TRIGGER notification_allowance_assignments_keep;`));
    const stopAny = () => exec(`UPDATE public.notification_allowance_trials SET status='stopped', stopped_at=now() WHERE status='running' AND trial_key LIKE 't-${tag}-%';`);
    beforeEach(stopAny);

    it("does not begin by itself, without an approval, without a baseline, or by the server's role", () => {
      const key = draft(), me = crowd(1)[0]!;
      switchTo(key);
      assert.deepEqual(reserve(me), { outcome: "baseline" }, "a draft changes nothing");
      const refused = (sql: string) => psql(sql).stderr;
      assert.match(refused(`SELECT public.notification_allowance_trial_enrol('${key}',1);`), /nobody is assigned while/);
      for (const [a, b] of [["", "x"], ["x", ""], [" ", " "]]) assert.match(refused(`SELECT public.notification_allowance_trial_start('${key}','${a}','${b}','why');`), /needs a reference to its approval/);
      assert.match(refused(`UPDATE public.notification_allowance_trials SET status='running' WHERE trial_key='${key}';`), /violates check constraint/);
      for (const none of ["approval_reference", "baseline_reference"]) assert.match(refused(`UPDATE public.notification_allowance_trials SET status='running', started_at=now(), approval_reference='a', baseline_reference='b', ${none}=NULL WHERE trial_key='${key}';`.replace(`${none}='a', `, "").replace(`, ${none}='b'`, "")), /violates check constraint/, `a missing ${none} is no approval`);
      for (const call of [`start('${key}','a','b','c')`, `stop('${key}','a')`, `enrol('${key}',1)`, `withdraw('${me}')`]) assert.match(refused(`SET ROLE service_role; SELECT public.notification_allowance_trial_${call};`), /permission denied/, call);
      start(key); flag(false);
      assert.match(refused(`SELECT public.notification_allowance_trial_enrol('${key}',1);`), /nobody is assigned while/, "running, but the switch is off");
      switchTo("another");
      assert.match(refused(`SELECT public.notification_allowance_trial_enrol('${key}',1);`), /nobody is assigned while/, "the switch names another trial");
      assert.match(refused(`SELECT public.notification_allowance_trial_start('${draft()}','a','b','c');`), /one_running/, "one at a time");
      assert.deepEqual([arms(key), units(me)], [null, []]);
    });

    it("draws the arms at the asked share, once for each person, and not above the target", async () => {
      const mine = crowd(400), key = running({ share: 0.25, target: 300 });
      const made = await Promise.all([1, 2, 3].map(() => session(`SELECT public.notification_allowance_trial_enrol('${key}',120);`)));
      assert.deepEqual(made.map((m) => Number(m.lines[0])).sort(), [120, 120, 60], "three operators at once still meet the target");
      assert.equal(enrol(key), 0);
      const r = report(key), t = r.arms.treatment.assigned_now, c = r.arms.control.assigned_now;
      assert.equal(t + c, 300);
      assert.equal(r.allocation.status, "ok", `${t} of 300 at a quarter`);
      assert.deepEqual([r.alarms, r.version_mismatches, r.in_effect, mine.length], [[], 0, true, 400]);
    });

    it("treatment has the allowance, control has every push it had; both are measured alike", async () => {
      const mine = crowd(30), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment"), c = oneOf(key, mine, "control"), outside = crowd(1)[0]!; // came later
      for (const who of [t, c, outside]) for (let i = 0; i < 3; i += 1) await route(notice(who));
      const got = (who: string) => asked.filter((m) => String(m.to).includes(who)).length;
      assert.deepEqual([got(t), got(c), got(outside)], [1, 3, 3]);
      assert.deepEqual([states(t), states(c), states(outside)], [["accepted", "refused", "refused"], ["accepted", "accepted", "accepted"], []]);
      const r = report(key);
      for (const arm of ["treatment", "control"] as const) assert.deepEqual([r.arms[arm].evaluated, r.arms[arm].over_limit], [1, 1], arm);
      assert.deepEqual(r.arms.treatment.exposures, { "accepted/within": 1, "refused/over": 2 });
      assert.deepEqual(r.arms.control.exposures, { "accepted/within": 1, "accepted/over": 2 });
      asked = [];
      await route(notice(t, { eventType: "safe_return.missed", category: "safe_return", priority: "urgent" })); await route(notice(t, { eventType: "telegraph.message", category: "telegraph", priority: "important" }));
      assert.equal(asked.length, 2, "what is not discretionary goes out in the treatment arm too");
    });

    for (const [how, take] of [["the trial is stopped", (key: string) => { stop(key); }], ["the switch is turned off", () => { exec(`UPDATE public.feature_flags SET enabled=false WHERE flag='${FLAG}';`); }]] as const) {
      it(`when ${how}, the next push goes out as before; a restart finds everybody in the same arm`, async () => {
        const mine = crowd(30), key = running(); enrol(key);
        const t = oneOf(key, mine, "treatment"), before = arms(key);
        await route(notice(t)); await route(notice(t));
        assert.equal(asked.length, 1);
        answers = ["busy", "busy"]; // a push of somebody else is waiting for its retry meanwhile
        const waiting = mine.find((id) => id !== t && armOf(key, id) === "treatment")!;
        await route(notice(waiting));
        take(key); // nothing but the operator's own step
        // A server remembers the switch for 15 seconds. This one still believes it is on, so the database has to answer.
        bridge.faults.push((q) => q.target === "feature_flags" && (q.params.get("flag") ?? "").includes(FLAG) ? { status: 200, body: [{ flag: FLAG, enabled: true }] } : null);
        asked = []; bridge.log.length = 0;
        const exposed = scalar(`SELECT count(*) FROM public.notification_allowance_units WHERE trial_key='${key}'`);
        for (let i = 0; i < 3; i += 1) await route(notice(t));
        assert.equal(asked.length, 3, "treatment is back to what it had");
        assert.equal(bridge.log.filter((l) => l.path.includes("notification_allowance_reserve")).length, 3);
        assert.equal(scalar(`SELECT count(*) FROM public.notification_allowance_units WHERE trial_key='${key}'`), exposed, "no new exposure");
        await runWorker(waiting);
        assert.deepEqual(states(waiting), ["accepted"], "the push that held a unit is sent and settled");
        assert.match(psql(`SELECT public.notification_allowance_trial_enrol('${key}',1);`).stderr, /nobody is assigned while/);
        assert.equal(arms(key), before);
        if (report(key).status === "stopped") start(key);
        bridge.faults.length = 0; switchTo(key); enrol(key);
        const gap = report(key);
        assert.deepEqual([gap.alarms, gap.in_effect, gap.out_of_effect!.hours < 1], [["not_in_effect_throughout"], true, true], "the gap stays on record after the restart");
        assert.ok(arms(key)!.length >= before!.length && before!.split(",").every((a) => arms(key)!.includes(a)), "nobody was drawn again");
        asked = [];
        await route(notice(t));
        assert.deepEqual([asked.length, states(t).at(-1)], [0, "refused"], "the unit spent before the stop is still spent");
      });
    }

    it("a trial that is not there refuses instead of sending without a limit, and records no exposure", async () => {
      const me = crowd(1)[0]!;
      switchTo("no-such-trial");
      const n = notice(me);
      await route(n);
      assert.deepEqual([asked.length, attempts(n), units(me)], [0, [["suppressed", "allowance_misconfigured"]], []]);
    });

    it("what has started is not changed: versions, share, target, arms", () => {
      const mine = crowd(30), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment");
      for (const set of ["protocol_version='x'", "metric_version='x'", "treatment_share=0.9", "target_assigned=5", `policy_version='${policy([{ hours: 1, limit: 9 }])}'`, "approval_reference='x'", "status='draft'"])
        assert.match(psql(`UPDATE public.notification_allowance_trials SET ${set} WHERE trial_key='${key}';`).stderr, /a trial that has started/, set);
      for (const set of ["arm='control'", "assigned_at=now()", "policy_version='x'", "arm=NULL"]) assert.notEqual(psql(`UPDATE public.notification_allowance_assignments SET ${set} WHERE trial_key='${key}' AND recipient_id='${t}';`).status, 0, set);
      assert.match(psql(`DELETE FROM public.notification_allowance_trials WHERE trial_key='${key}';`).stderr, /stays on record/);
      assert.match(psql(`DELETE FROM public.notification_allowance_assignments WHERE trial_key='${key}' AND recipient_id='${t}';`).stderr, /only with the account or with a withdrawal/, "or the person could be drawn again");
      assert.equal(armOf(key, t), "treatment");
    });

    it("a wrong version or a wrong kind of exposure is seen", async () => {
      const mine = crowd(30), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment");
      await route(notice(t));
      assert.deepEqual([report(key).version_mismatches, report(key).alarms], [0, []]);
      const other = policy([{ hours: 1, limit: 9 }]);
      exec(`UPDATE public.notification_allowance_units SET policy_version='${other}' WHERE recipient_id='${t}';`);
      assert.deepEqual([report(key).version_mismatches, report(key).alarms], [1, ["versions_differ"]]);
    });

    it("who withdraws or deletes the account leaves as a number, and is not drawn again", async () => {
      const mine = crowd(30), key = running(); enrol(key);
      const [w, d] = mine.filter((id) => armOf(key, id) === "treatment") as [string, string];
      await route(notice(w)); await route(notice(d));
      const was = report(key).arms.treatment;
      exec(`SELECT public.notification_allowance_trial_withdraw('${w}'); SELECT public.notification_allowance_trial_withdraw('${w}'); DELETE FROM auth.users WHERE id='${d}';`);
      enrol(key);
      const r = report(key);
      assert.deepEqual([armOf(key, w), r.arms.treatment.removed], [null, 2]);
      assert.equal(r.arms.treatment.assigned_now, was.assigned_now - 2);
      assert.equal(scalar(`SELECT count(*) FROM public.notification_allowance_assignments WHERE recipient_id='${w}'`), "0", "the assignment is deleted, as the owner ruled for withdrawn consent");
      assert.equal(scalar(`SELECT count(*) FROM public.notification_allowance_units WHERE recipient_id='${w}' AND trial_key IS NOT NULL`), "0");
      asked = [];
      await route(notice(w)); await route(notice(w));
      assert.equal(asked.length, 2, "without the allowance again");
    });

    it("who objects is never drawn: after a withdrawal, before any draw, and while an enrolment is open", async () => {
      const mine = crowd(60), key = running({ target: 1000 });
      const before = mine.slice(0, 10), during = mine[10]!, open = session(`BEGIN; SELECT public.notification_allowance_trial_enrol('${key}',5); SELECT pg_sleep(1.5); COMMIT;`);
      for (const who of before) assert.equal(scalar(`SELECT public.notification_allowance_trial_withdraw('${who}')`), "0");
      await open;
      const open2 = session(`BEGIN; SELECT public.notification_allowance_trial_enrol('${key}',100000); SELECT pg_sleep(1.2); COMMIT;`);
      await new Promise((r) => setTimeout(r, 500));
      await session(`SELECT public.notification_allowance_trial_withdraw('${during}');`);
      await open2;
      assert.deepEqual([...before, during].map((who) => armOf(key, who)), Array(11).fill(null));
      assert.equal(mine.slice(11).filter((who) => armOf(key, who)).length, 49, "everybody else is in");
      const later = mine[20]!;
      exec(`SELECT public.notification_allowance_trial_withdraw('${later}');`);
      stop(key);
      const next = running({ target: 1000 }); enrol(next);
      assert.deepEqual([...before, during, later].map((who) => armOf(next, who)), Array(12).fill(null), "nor in the next trial");
      assert.ok(armOf(next, mine[30]!));
      assert.equal(scalar("SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid='public.notification_allowance_objections'::regclass AND attnum>0 AND NOT attisdropped"), "recipient_id,objected_at", "it names no trial and no arm");
      exec(`DELETE FROM auth.users WHERE id='${later}';`);
      assert.equal(scalar(`SELECT count(*) FROM public.notification_allowance_objections WHERE recipient_id='${later}'`), "0", "it goes with the account");
    });

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const startSql = (key: string) => `SELECT public.notification_allowance_trial_start('${key}','fixture approval','fixture baseline','fixture');`;
    const switchSql = (key: string) => `UPDATE public.feature_flags SET enabled=true, metadata=${jsonLiteral({ mode: "trial", trial_key: key })} WHERE flag='${FLAG}';`;

    it("who objects while the start, the switch and the draw are one open transaction is not drawn", async () => {
      const mine = crowd(5), key = draft({ target: 1000 });
      const open = session(`BEGIN; ${startSql(key)} ${switchSql(key)} SELECT public.notification_allowance_trial_enrol('${key}',100000); SELECT pg_sleep(1.5); COMMIT;`);
      await wait(700);
      const said = await session(`SELECT public.notification_allowance_trial_withdraw('${mine[0]}');`);
      assert.equal((await open).status, 0);
      assert.deepEqual([said.lines[0], armOf(key, mine[0]!), mine.slice(1).filter((who) => armOf(key, who)).length], ["1", null, 4], "it waited, and took the assignment back");
      // An older snapshot would not see what the step waited for.
      for (const step of [`trial_withdraw('${mine[1]}')`, `trial_enrol('${key}',1)`]) assert.match(psql(`BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT public.notification_allowance_${step}; COMMIT;`).stderr, /need READ COMMITTED/, step);
    });

    it("nobody is assigned before the switch came on, also when the draw waited for the start", async () => {
      crowd(5);
      const key = draft({ target: 1000 }), open = session(`BEGIN; ${startSql(key)} SELECT pg_sleep(1); ${switchSql(key)} COMMIT;`);
      await wait(500);
      const made = await session(`SELECT public.notification_allowance_trial_enrol('${key}',100000);`);
      assert.equal((await open).status, 0);
      assert.ok(Number(made.lines[0]) >= 5, made.stderr);
      assert.deepEqual([report(key).out_of_effect, report(key).alarms], [null, []]);
    });

    it("after `observe` under the same policy both arms are judged by the same pushes", () => {
      const mine = crowd(40), v = policy([{ hours: 24, limit: 1 }]), key = draft();
      flag(true, { mode: "observe", policy_version: v });
      for (const who of mine.slice(0, 2)) assert.deepEqual([reserve(who).over_limit, reserve(who).over_limit], [false, true], "recorded, and nothing held back");
      // Everybody: one push 25 hours ago, and one 10 hours ago that was over the limit then.
      exec(`DELETE FROM public.notification_allowance_units WHERE recipient_id = ANY (ARRAY['${mine.join("','")}']::uuid[]);
        INSERT INTO public.notification_allowance_units(recipient_id,delivery_key,kind,holder,state,policy_version,enforced,over_limit,reserved_at,settled_at)
        SELECT x::uuid, 'notice:'||gen_random_uuid(), 'fixture', gen_random_uuid(), 'accepted', '${v}', false, h = 10, now()-make_interval(hours=>h), now() FROM unnest(ARRAY['${mine.join("','")}']) x, unnest(ARRAY[25,10]) h;
        UPDATE public.notification_allowance_trials SET policy_version='${v}' WHERE trial_key='${key}';`);
      start(key); switchTo(key); enrol(key);
      const t = oneOf(key, mine, "treatment"), c = oneOf(key, mine, "control");
      assert.deepEqual([reserve(t).reason, reserve(c).over_limit], ["allowance_spent", true]);
      // What the trial itself let through over the limit is still left out: the policy would have stopped it.
      exec(`UPDATE public.notification_allowance_units SET reserved_at=reserved_at-interval '20 hours' WHERE recipient_id='${c}' AND trial_key IS NULL;`);
      assert.equal(reserve(c).over_limit, false);
    });

    it("does not start with a metric that no installed report counts", () => {
      const key = draft();
      exec(`UPDATE public.notification_allowance_trials SET metric_version='retention-tasks/v1 ' WHERE trial_key='${key}';`);
      assert.match(psql(startSql(key)).stderr, /no installed report counts by 'retention-tasks\/v1 '/);
      assert.equal(scalar(`SELECT status FROM public.notification_allowance_trials WHERE trial_key='${key}'`), "draft");
    });

    it("a trial that was stopped after its last window raises no alarm, and one stopped inside it does", () => {
      const mine = crowd(4), key = running(); enrol(key);
      assert.ok(mine.every((who) => armOf(key, who)));
      const ended = (stopped: number) => {
        exec(`BEGIN; ALTER TABLE public.notification_allowance_switches DISABLE TRIGGER notification_allowance_switches_keep; ALTER TABLE public.notification_allowance_assignments DISABLE TRIGGER notification_allowance_assignments_keep;
          DELETE FROM public.notification_allowance_switches; INSERT INTO public.notification_allowance_switches(changed_at,enabled,mode,trial_key) VALUES (now()-interval '35 days',true,'trial','${key}');
          UPDATE public.notification_allowance_assignments SET assigned_at=now()-interval '34 days' WHERE trial_key='${key}';
          UPDATE public.notification_allowance_trials SET status='stopped', stopped_at=now()-interval '${stopped} days', history=jsonb_build_array(jsonb_build_object('at',now()-interval '35 days','to','running'),jsonb_build_object('at',now()-interval '${stopped} days','to','stopped')) WHERE trial_key='${key}';
          ALTER TABLE public.notification_allowance_switches ENABLE TRIGGER notification_allowance_switches_keep; ALTER TABLE public.notification_allowance_assignments ENABLE TRIGGER notification_allowance_assignments_keep; COMMIT;`);
        return report(key);
      };
      assert.deepEqual([ended(1).out_of_effect, ended(1).alarms], [null, []], "the last D28 window ended five days ago");
      assert.deepEqual([ended(6).out_of_effect!.hours, ended(6).alarms], [24, ["not_in_effect_throughout"]]);
    });

    it("the clean-up waits for nobody, and a withdrawal or the deletion of an account gets through beside it", async () => {
      const mine = crowd(40), key = running(); enrol(key);
      const old = mine.slice(0, 4), count = () => Number(scalar(`SELECT count(*) FROM public.notification_allowance_units WHERE recipient_id = ANY (ARRAY['${old.join("','")}']::uuid[])`));
      for (const who of old) reserve(who);
      exec(`UPDATE public.notification_allowance_units SET reserved_at=reserved_at-interval '721 hours' WHERE recipient_id = ANY (ARRAY['${old.join("','")}']::uuid[]);`);
      // Somebody has the trial: the clean-up leaves its units for the next hour, at once.
      const holds = session(`BEGIN; SELECT public.notification_allowance_trial_withdraw('${old[0]}'); SELECT pg_sleep(1.5); COMMIT;`);
      await wait(600);
      const began = Date.now(), none = await session("SET ROLE service_role; SELECT public.notification_allowance_prune(5000);");
      assert.deepEqual([none.status, count()], [0, 4], none.stderr);
      assert.ok(Date.now() - began < 800, `${Date.now() - began} ms`);
      assert.equal((await holds).status, 0);
      // The clean-up has it: the others wait for it, and both are done.
      const prune = session("BEGIN; SET LOCAL ROLE service_role; SELECT public.notification_allowance_prune(5000); SELECT pg_sleep(1.5); COMMIT;");
      await wait(600);
      const said = await Promise.all([session(`SELECT public.notification_allowance_trial_withdraw('${old[1]}');`), session(`DELETE FROM auth.users WHERE id='${old[2]}';`)]);
      assert.deepEqual([(await prune).status, ...said.map((s) => s.status), count()], [0, 0, 0, 0], said.map((s) => s.stderr).join());
      assert.deepEqual([armOf(key, old[1]!), armOf(key, old[2]!), armOf(key, old[3]!) !== null], [null, null, true]);
    });

    it("a stop and a withdrawal stand alone, so the deletion of an account is never the one that is cancelled", async () => {
      const mine = crowd(12), key = running({ target: 1000 }); enrol(key);
      const [first, second] = mine as [string, string], withdraw = (who: string) => `SELECT public.notification_allowance_trial_withdraw('${who}');`;
      const stopIt = `SELECT public.notification_allowance_trial_stop('${key}','fixture');`, other = draft({ target: 1000 });
      const exists = (who: string) => scalar(`SELECT count(*) FROM auth.users WHERE id='${who}'`), objected = (who: string) => scalar(`SELECT count(*) FROM public.notification_allowance_objections WHERE recipient_id='${who}'`);
      // The trial is held, the account is being deleted, and the next step would ask for that account.
      const open = session(`BEGIN; ${withdraw(first)} SELECT pg_sleep(1.2); ${withdraw(second)} COMMIT;`);
      await wait(400);
      const gone = await session(`DELETE FROM auth.users WHERE id='${second}';`), refused = await open;
      assert.deepEqual([gone.status, exists(second)], [0, "0"], gone.stderr);
      assert.match(refused.stderr, /need a transaction of their own/);
      assert.deepEqual([objected(first), armOf(key, first) !== null], ["0", true], "nothing of the refused transaction stays");
      for (const [why, script] of [
        ["a list in one statement", `SELECT count(public.notification_allowance_trial_withdraw(x)) FROM unnest(ARRAY['${mine[2]}','${mine[3]}']::uuid[]) x;`],
        ["a stop, then a withdrawal", `BEGIN; ${stopIt} ${withdraw(mine[2]!)} COMMIT;`], ["a stop, then the next start", `BEGIN; ${stopIt} ${startSql(other)} COMMIT;`],
        ["an enrolment, then a stop", `BEGIN; SELECT public.notification_allowance_trial_enrol('${key}',1); ${stopIt} COMMIT;`],
      ] as const) assert.match(psql(script).stderr, /need a transaction of their own/, why);
      assert.deepEqual([scalar(`SELECT status FROM public.notification_allowance_trials WHERE trial_key='${key}'`), objected(mine[2]!)], ["running", "0"]);
      // One after the other, each by itself, is the way.
      exec(`${withdraw(mine[2]!)} ${withdraw(mine[3]!)} ${stopIt}`);
      assert.deepEqual([armOf(key, mine[2]!), armOf(key, mine[3]!), scalar(`SELECT status FROM public.notification_allowance_trials WHERE trial_key='${key}'`)], [null, null, "stopped"]);
    });

    it("a withdrawal that is left open ends by itself before a safety notice gives up, and has stored nothing", async () => {
      const mine = crowd(4), key = running(); enrol(key);
      const who = mine[0]!, sos = randomUUID();
      const open = session(`BEGIN; SELECT public.notification_allowance_trial_withdraw('${who}');\n\\! sleep 7\nCOMMIT;\n`);
      await wait(500);
      const began = Date.now(), notice = await session(`SELECT public.notification_insert_unless_duplicate('${JSON.stringify({ id: sos, user_id: who, category: "safety", event_type: "telegraph.sos", priority: "critical", title: "fixture", body: "fixture", source_type: "fixture", source_id: sos })}'::jsonb);`);
      assert.equal(notice.status, 0, notice.stderr);
      assert.ok(Date.now() - began < 4_800, `${Date.now() - began} ms`);
      assert.match((await open).stderr, /idle-in-transaction timeout/);
      assert.deepEqual([scalar(`SELECT count(*) FROM public.notification_allowance_objections WHERE recipient_id='${who}'`), armOf(key, who) !== null, scalar(`SELECT count(*) FROM public.notifications WHERE user_id='${who}'`)], ["0", true, "1"]);
    });

    it("nothing that stays after a withdrawal names the trial or the arm; only how many pushes there were can still tell", async () => {
      const mine = crowd(40), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment"), c = oneOf(key, mine, "control");
      for (const who of [t, t, t, c, c, c]) await route(notice(who));
      for (const who of [t, c]) exec(`SELECT public.notification_allowance_trial_withdraw('${who}');`);
      assert.deepEqual([states(t).length, states(c).length], [1, 3], "until they are deleted after 30 days");
      const left = (who: string) => rows<Record<string, unknown>>(`SELECT DISTINCT state, enforced, over_limit, trial_key, arm FROM public.notification_allowance_units WHERE recipient_id='${who}'`);
      assert.deepEqual(left(t), [{ state: "accepted", enforced: false, over_limit: false, trial_key: null, arm: null }]);
      assert.deepEqual(left(c), left(t));
    });

    it("an open enrolment makes no push of the trial wait, and no safety notice", async () => {
      const mine = crowd(40), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment");
      crowd(20);
      const open = session(`BEGIN; SELECT public.notification_allowance_trial_enrol('${key}',100); SELECT pg_sleep(3); COMMIT;`);
      await new Promise((r) => setTimeout(r, 700));
      const began = Date.now();
      const said = await Promise.all([
        session(`SET ROLE service_role; ${reserveSql(t, `notice:${randomUUID()}`, randomUUID())}`), session(`SET ROLE service_role; ${reserveSql(t, `notice:${randomUUID()}`, randomUUID())}`),
        session(`SET ROLE service_role; SELECT public.notification_insert_unless_duplicate(jsonb_build_object('user_id','${t}','event_type','safe_return.missed','category','safe_return','priority','urgent','title','t','body','b'), '[]'::jsonb) IS NOT NULL;`),
      ]);
      assert.deepEqual(said.map((s) => s.status), [0, 0, 0], said.map((s) => s.stderr).join());
      assert.ok(Date.now() - began < 1_500, `${Date.now() - began} ms`);
      assert.deepEqual(states(t).sort(), ["refused", "reserved"]);
      assert.equal(scalar(`SELECT count(*) FROM public.notifications WHERE user_id='${t}' AND event_type='safe_return.missed'`), "1");
      assert.equal((await open).status, 0);
    });

    it("says what the receipts say about delivery, apart from what the provider accepted, also after 30 days", async () => {
      const mine = crowd(40), key = running({ windows: [{ hours: 24, limit: 4 }] }); enrol(key);
      const t = oneOf(key, mine, "treatment"), sent = [notice(t), notice(t), notice(t)];
      for (const n of sent) await route(n);
      await sendPushWithRetry(db, { userId: t, tokens: [`ExponentPushToken[${t}-0]`] }, review()); // has no delivery record
      const receipts = (n: NotificationRow, said: string, status: string) => exec(`UPDATE public.notification_delivery_attempts SET status='${status}', metadata=metadata||'{"receipts":${said}}' WHERE notification_id='${n.id}' AND channel='push';`);
      receipts(sent[0]!, '{"ok":1}', "sent"); receipts(sent[1]!, '{"ok":0,"errors":{"DeviceNotRegistered":1}}', "failed");
      const was = report(key).arms.treatment;
      assert.deepEqual([was.exposures, was.observed], [{ "accepted/within": 4 }, { reached: 1, not_reached: 1, unknown: 2 }]);
      assert.deepEqual(report(key).arms.control.observed, { reached: 0, not_reached: 0, unknown: 0 });
      exec(`UPDATE public.notification_allowance_units SET reserved_at = reserved_at - interval '721 hours' WHERE recipient_id='${t}';`);
      assert.equal(await pruneAllowance(db), 4);
      assert.deepEqual(report(key).arms.treatment, was);
    });

    it("says when it was not in effect: switched off, set to something else, or stopped", () => {
      crowd(30); const key = running(); enrol(key);
      const gap = (from: string, to: string) => JSON.parse(scalar(`SELECT coalesce(public.notification_allowance_trial_out_of_effect('${key}', ${from}, ${to})::text,'null')`)!) as { since: string; hours: number } | null;
      assert.deepEqual([report(key).out_of_effect, report(key).alarms], [null, []]);
      // The times are set here, as if an operator had acted on those days: on from day 0, off from day 3 to 5, everybody from day 8 to 9, stopped from day 12 to 14.
      const day = (n: number) => `(timestamptz '2026-03-01 12:00Z' + interval '${n} days')`;
      const row = (n: number, on: boolean, mode: string, trial: string | null) => `(${day(n)},${on},'${mode}',${trial === null ? "NULL" : `'${trial}'`})`;
      exec(`BEGIN; ALTER TABLE public.notification_allowance_switches DISABLE TRIGGER notification_allowance_switches_keep; DELETE FROM public.notification_allowance_switches;
        INSERT INTO public.notification_allowance_switches(changed_at,enabled,mode,trial_key) VALUES ${[row(0, true, "trial", key), row(3, false, "trial", key), row(5, true, "trial", key), row(8, true, "all", null), row(9, true, "trial", key)].join(",")};
        ALTER TABLE public.notification_allowance_switches ENABLE TRIGGER notification_allowance_switches_keep;
        UPDATE public.notification_allowance_trials SET history=jsonb_build_array(jsonb_build_object('at',${day(-1)},'to','running'),jsonb_build_object('at',${day(12)},'to','stopped'),jsonb_build_object('at',${day(14)},'to','running')) WHERE trial_key='${key}'; COMMIT;`);
      assert.deepEqual([gap(day(0), day(3)), gap(day(5), day(8)), gap(day(9), day(12)), gap(day(14), day(50))], [null, null, null, null]);
      assert.deepEqual([gap(day(1), day(4))!.hours, gap(day(1), day(10))!.hours, gap(day(1), day(50))!.hours], [24, 72, 120]);
      assert.equal(Date.parse(gap(day(4), day(50))!.since), Date.parse("2026-03-05T12:00:00Z"));
      assert.equal(gap(day(-2), day(0))!.hours, 48, "before the switch was on");
      assert.ok(report(key).alarms.includes("not_in_effect_throughout") || report(key).out_of_effect === null);
    });

    it("units that are deleted after 30 days stay in the trial's numbers", async () => {
      const mine = crowd(30), key = running(); enrol(key);
      const t = oneOf(key, mine, "treatment"), c = oneOf(key, mine, "control");
      for (const who of [t, t, c, c]) await route(notice(who));
      const was = report(key).arms;
      exec(`UPDATE public.notification_allowance_units SET reserved_at = reserved_at - interval '721 hours' WHERE recipient_id IN ('${t}','${c}');`);
      await pruneAllowance(db);
      assert.deepEqual([units(t), units(c)], [[], []]);
      assert.deepEqual(report(key).arms, was);
    });

    it("two people of one trip keep their own arms: an assignment belongs to a person, and no other step makes one", () => {
      assert.equal(scalar("SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid='public.notification_allowance_assignments'::regclass AND attnum>0 AND NOT attisdropped"),
        "trial_key,recipient_id,arm,assigned_at,protocol_version,policy_version,first_evaluated_at,first_over_limit_at");
      assert.equal(scalar("SELECT string_agg(proname, ',') FROM pg_proc WHERE prosrc ~ 'INSERT INTO public.notification_allowance_assignments'"), "notification_allowance_trial_enrol");
    });
  });
});

describe("4508 taken back out", { skip: SKIP }, () => {
  const file = SKIP ? "" : readFileSync(new URL("../../../../../db/rollback/2027-01-02-4508-notification-shared-allowance-rollback.sql", import.meta.url), "utf8");
  const bare = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
  const report = SKIP ? "" : readFileSync(new URL("../../../../../db/rollback/2027-01-02-4509-retention-task-report-rollback.sql", import.meta.url), "utf8"); // reads these tables, so it goes first
  const inside = (setup: string, then: string) => psql(`BEGIN; ${setup} ${bare(report)} ${bare(file)} ${then} ROLLBACK;`);
  it("is refused while the switch is on and once a trial has started; else nothing of it is left", () => {
    assert.match(inside(`UPDATE public.feature_flags SET enabled=true WHERE flag='${FLAG}';`, "").stderr, /switch it off first/);
    assert.match(inside(`INSERT INTO public.notification_allowance_policies(version,windows,note) VALUES ('rb','[{"hours":1,"limit":1}]','x'); INSERT INTO public.notification_allowance_trials(trial_key,protocol_version,metric_version,policy_version,treatment_share,target_assigned) VALUES ('rb','1','retention-tasks/v1','rb',0.5,2); SELECT public.notification_allowance_trial_start('rb','a','b','c');`, "").stderr, /a trial that has started/);
    assert.match(psql(`BEGIN; ${bare(file)} ROLLBACK;`).stderr, /the retention report \(4509\) reads these tables; take it back out first/);
    const someone = randomUUID();
    assert.match(inside(`INSERT INTO auth.users(id,email) VALUES ('${someone}','${someone}@local.test'); SELECT public.notification_allowance_trial_withdraw('${someone}');`, "").stderr, /people have objected/);
    assert.match(inside(`INSERT INTO public.feature_flag_audit_log(flag,old_enabled,new_enabled) VALUES ('${FLAG}',false,true);`, "").stderr, /holds 1 row\(s\) that say who changed/);
    const r = inside("", `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'notification_allowance%') + (SELECT count(*) FROM pg_proc WHERE proname LIKE 'notification_allowance%') + (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'notification_allowance%') + (SELECT count(*) FROM public.feature_flags WHERE flag='${FLAG}');`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim().split("\n").at(-1), "0");
  });
});
