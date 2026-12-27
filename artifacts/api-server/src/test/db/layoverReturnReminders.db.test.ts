/**
 * 4462 and the server's timed layover return reminders on the migrated chain
 * (PostgreSQL), through the real routes, notification store, router and push
 * code. The push provider is a stand-in; nothing leaves this computer.
 *
 *   R0  4462 seeds the switch OFF and adds one column that may be NULL. Off, no pass sends anything.
 *   R1  registering a phone writes what its app reported; a registration by an older app clears it; a client can
 *       read its own row and cannot write the column.
 *   R2  four servers at the same instant, and one that starts afterwards, leave one notice and one push per reminder,
 *       to the new phone only; the overview tells the app that the server sends.
 *   R3  a warning after a changed flight then reaches the older phone only.
 *   R4  the rollback refuses while the switch is on, then removes both; a phone still registers and the pass is off;
 *       4462 applies again, off.
 *
 * Run: LOCAL_DB_URL=… node --import tsx/esm --test src/test/db/layoverReturnReminders.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, startSession, type PressedApp } from "./pressedLayoverApp.js";
import notificationsRouter from "../../routes/notifications.js";
import { _setTestFetch } from "../../lib/push.js";
import { sendDueReturnReminder, serverSendsReturnReminders } from "../../services/airport/LayoverReturnReminders.js";
import { notifyLayoverOpportunity } from "../../services/airport/LayoverOpportunityNotifier.js";

const FORWARD = readFileSync(new URL("../../migrations/4462_layover_server_return_reminders.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(new URL("../../../../../db/rollback/2026-12-27-4462-layover-server-return-reminders-rollback.sql", import.meta.url), "utf8");
const FLAG = "layover_server_return_reminders_enabled";
const MIN = 60_000;

let db: PressedDb, app: PressedApp, ana: PressedUser, layover: string, deadline: number;
let pushed: Array<{ to: string; title: string }> = [];
const phone = (name: string) => `ExponentPushToken[${name}-${ana.id.slice(0, 8)}]`;
const register = (name: string, capabilities?: unknown) => app.call("POST", "/api/me/devices", ana, { pushToken: phone(name), ...(capabilities ? { capabilities } : {}) });
const capable = async (name: string) => (await db.query<{ c: boolean | null }>(`SELECT layover_return_reminders_capable AS c FROM public.notification_devices WHERE push_token='${phone(name)}'`))[0]?.c;
const notices = () => db.query<{ source_type: string; event_type: string }>(`SELECT source_type, event_type FROM public.notifications WHERE user_id='${ana.id}' ORDER BY created_at, id`);
const send = (at: number, since = at - 60 * MIN) => sendDueReturnReminder(db.client, { id: layover, userId: ana.id }, since, () => at);

describe("4462: the server's timed layover return reminders on the migrated chain", { skip: PRESSED_SKIP_REASON }, () => {
  before(async () => {
    db = await openPressedLayoverDb();
    assert.equal(await db.flag(FLAG), false, "R0: seeded off");
    await productionBaseFlags(db);
    await db.setFlags({ airport_mode_enabled: true, push_notifications_enabled: true });
    app = await startPressedLayoverApp(db, { extraRouters: [notificationsRouter] });
    _setTestFetch((async (_url: unknown, init: RequestInit) => {
      const sent = JSON.parse(String(init.body)) as typeof pushed; pushed.push(...sent);
      return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: "ticket" })) }), { status: 200 });
    }) as typeof fetch);
    ana = await db.seedUser("return_reminders");
    layover = (await startSession(app, ana, { iata: "SIN" }, { departsInH: 9 })).id;
    const overview = await app.call("GET", `/api/airport/sessions/${layover}/overview`, ana);
    assert.equal(overview.status, 200, overview.raw);
    deadline = Date.parse(overview.body.offlineBundle.returnDeadline.hardReturnTime);
    assert.equal("serverSends" in overview.body.returnAlertPolicy, false, "R0: the app is not told that the server sends");
  });
  after(async () => { _setTestFetch(null); await app?.close(); await db?.close(); });

  it("R0 the switch is off and the column may be NULL", async () => {
    assert.equal(await serverSendsReturnReminders(db.client), false);
    assert.deepEqual(await db.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='notification_devices' AND column_name='layover_return_reminders_capable'`),
      [{ data_type: "boolean", is_nullable: "YES", column_default: null }]);
  });

  it("R1 a phone's row says what its app reported last", async () => {
    for (const [report, want] of [[{ layoverReturnReminders: true }, true], [undefined, null], [{ iosTimeSensitive: true }, null], [{ layoverReturnReminders: false }, false], [{ iosTimeSensitive: true, layoverReturnReminders: true }, true]] as const) {
      const r = await register("new", report); assert.ok(r.status < 300, r.raw);
      assert.equal(await capable("new"), want, JSON.stringify(report));
    }
    assert.ok((await register("old")).status < 300);
    assert.equal(await capable("old"), null);
    await db.asUser(ana.id, `UPDATE public.notification_devices SET layover_return_reminders_capable=true WHERE push_token='${phone("old")}' RETURNING id`).catch(() => {});
    assert.equal(await capable("old"), null, "a client cannot write it");
  });

  it("R2 several servers and a restart: one notice and one push for each of the two", async () => {
    await db.setFlags({ [FLAG]: true });
    const overview = await app.call("GET", `/api/airport/sessions/${layover}/overview`, ana);
    assert.equal(overview.body.returnAlertPolicy.serverSends, true);
    for (const [at, type] of [[deadline - 30 * MIN, "layover.return.start_heading_back"], [deadline, "layover.return.leave_now"]] as const) {
      pushed = [];
      const outcomes = await Promise.all([1, 2, 3, 4].map(() => send(at)));
      assert.deepEqual(outcomes.sort(), ["already_said", "already_said", "already_said", "sent"]);
      assert.equal(await send(at + MIN), "already_said");
      assert.deepEqual(pushed.map((p) => p.to), [phone("new")]);
      assert.equal((await notices()).filter((n) => n.event_type === type).length, 1);
    }
    assert.equal(await send(deadline + 20 * MIN), "not_due");
  });

  it("R3 a warning after a changed flight then reaches only the phone that the timed one left out", async () => {
    pushed = [];
    await notifyLayoverOpportunity(db.client, ana.id, layover, {
      event: { eventId: "e1", eventType: "flight.departure_delayed", dedupKey: "dk-1" },
      diff: { returnStateBefore: "RETURN_SOON", returnStateAfter: "RETURN_NOW", returnStateChanged: true },
      opportunity: { why: ["x"], reasonCodes: [] },
      notify: { notify: true, priority: "high", reason: "x", returnAction: { from: "start_heading_back", to: "leave_now", fromLevel: 1, toLevel: 2, escalated: true, actionable: true, essential: true } },
    } as any);
    for (let i = 0; i < 100 && pushed.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(pushed.map((p) => p.to), [phone("old")]);
    assert.deepEqual((await notices()).map((n) => n.source_type), ["layover_return_timed", "layover_return_timed", "layover_return"]);
  });

  it("R4 the rollback refuses while the switch is on, removes both, and 4462 applies again, off", async () => {
    await assert.rejects(db.exec(ROLLBACK), /switch layover_server_return_reminders_enabled off first/);
    await db.exec("ROLLBACK");
    await db.setFlags({ [FLAG]: false });
    await db.exec(ROLLBACK);
    assert.equal(await db.flag(FLAG), "absent");
    assert.deepEqual(await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name='notification_devices' AND column_name='layover_return_reminders_capable'`), []);
    assert.deepEqual(await db.query(`SELECT 1 FROM public.schema_migration_ledger WHERE filename='4462_layover_server_return_reminders.sql'`), []);
    assert.equal(await serverSendsReturnReminders(db.client), false);
    const r = await register("new", { iosTimeSensitive: true, layoverReturnReminders: true }); assert.ok(r.status < 300, r.raw);
    assert.deepEqual(await db.query(`SELECT ios_time_sensitive_capable AS c FROM public.notification_devices WHERE push_token='${phone("new")}'`), [{ c: true }]);
    await db.exec(FORWARD);
    assert.equal(await db.flag(FLAG), false);
    assert.equal(await capable("new"), null);
    await assert.rejects(db.exec(FORWARD), /is there already/);
    await db.exec("ROLLBACK");
  });
});
