/**
 * Safe Return when an API process dies in the middle: two real processes on one database, one of
 * them ended with SIGKILL, then started again.
 *
 *   a start          the timer starts once, with one receipt, one event and its original end
 *   a missed check-in  each person is told once: one notice and one push, none lost, none twice,
 *                      when the process dies before the provider is asked or after the push is recorded
 *   a first stamp    two processes that finish it at once leave one record, one stamp, one notice and one push
 *
 * The processes (safeReturnWorkerProcess.ts) run the production routes and jobs through supabase-js
 * and a local PostgREST, on a copy of the test database that is dropped afterwards. Synthetic are
 * the people, their sign-in, and the server that stands for the push provider. Time passes by
 * moving a row's own time, or by the clock given to the push queue. No phone takes part.
 *
 * One moment is left out here. A process that dies after the provider took a safety push and before
 * the result is stored leaves the outcome open, and the push is sent again: the person can get two
 * (owner decision G, RESEND_WHEN_ACCEPTANCE_UNKNOWN). Case K1 of notificationCutover.db.test.ts has it.
 */
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { HAVE_DB, LOCAL_DB_URL, exec, rows, scalar, seedUser, useDatabase } from "./localDb.ts";
import { pressedPostgresServer } from "./pressedPostgres.ts";
import { localGateway, stopped, type Gateway } from "./roamLocalGateway.ts";
import type { Point } from "./safeReturnWorkerProcess.ts";

const WORKER = fileURLToPath(new URL("./safeReturnWorkerProcess.ts", import.meta.url));
const urlFor = (name: string) => { const url = pressedPostgresServer(LOCAL_DB_URL); url.pathname = `/${name}`; return url.toString(); };
const copy = `safe_return_restart_${randomUUID().replaceAll("-", "")}`;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
async function until(what: string, check: () => boolean): Promise<void> {
  for (let n = 0; n < 400; n++) { if (check()) return; await sleep(50); }
  assert.fail(`timed out waiting for ${what}`);
}

describe("Safe Return across a killed API process", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set", timeout: 600_000 }, () => {
  let gateway: Gateway | undefined, sink: Server | undefined, sinkUrl = "";
  let providerTakes = 0; // milliseconds until a push arrives at the provider, and again until its answer leaves
  const pushes: Array<{ to: string; notice: string }> = [];
  const children: ChildProcess[] = [];
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(copy)); } };

  // ── the two processes ────────────────────────────────────────────────────
  async function startWorker() {
    const child = fork(WORKER, [JSON.stringify({ gateway: gateway!.origin, service: gateway!.service, sink: sinkUrl })], {
      execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { PATH: process.env["PATH"], TMPDIR: process.env["TMPDIR"], NODE_ENV: "test", LOG_LEVEL: "silent" },
    });
    children.push(child);
    let stderr = "";
    child.stderr!.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const seen: Record<string, any>[] = [];
    child.on("message", (m) => { seen.push(m as Record<string, any>); });
    async function hear(what: string, match: (m: Record<string, any>) => boolean): Promise<Record<string, any>> {
      for (let n = 0; n < 1200; n++) {
        const i = seen.findIndex(match);
        if (i >= 0) return seen.splice(i, 1)[0]!;
        if (child.exitCode !== null || child.signalCode !== null) break;
        await sleep(25);
      }
      return assert.fail(`the process never said ${what}\n${stderr}`);
    }
    const { ready } = await hear("ready", (m) => m.ready);
    let asked = 0;
    return {
      pid: child.pid!,
      stopAt: (point: Point, when: "before" | "after") => { child.send({ stop: point, when }); },
      reached: (point: Point) => hear(`it is at ${point}`, (m) => m.at === point),
      release: (point: Point) => { child.send({ release: point }); },
      async run(job: "sweep" | "publish" | "push" | "award", now?: string) {
        const ask = ++asked; child.send({ ask, run: job, now });
        const said = await hear(`${job} has ended`, (m) => m.answer === ask);
        assert.equal(said.error, undefined);
        return said.value;
      },
      /** Starts a pass that is not expected to end. */
      begin(job: "sweep" | "publish" | "award") { child.send({ ask: ++asked, run: job }); },
      async post(path: string, person: string, body: object = {}) {
        const r = await fetch(`http://127.0.0.1:${ready}/api/me/safe-return/sessions${path}`, { method: "POST",
          headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
        return { status: r.status, body: await r.json() as any };
      },
      async kill() { await stopped(child, "SIGKILL"); assert.equal(child.signalCode, "SIGKILL"); },
    };
  }
  type Worker = Awaited<ReturnType<typeof startWorker>>;
  let A: Worker, B: Worker;
  /** What the push queue still holds, and whether a push to that person is already recorded as sent. */
  const openPushes = () => rows<{ id: string; recorded: boolean }>(`SELECT q.id, EXISTS (SELECT FROM public.notification_delivery_attempts a
    WHERE a.user_id=q.user_id AND a.channel='push' AND a.status='sent') AS recorded FROM public.push_retry_queue q WHERE q.status IN ('queued','processing')`);
  let leftByTheDead: string[] = [];
  /** A reaches the point, dies there once `first` is done, and another process takes its place. A request it was working on gets no answer. */
  async function dies(point: Point, when: "before" | "after", work: () => void | Promise<unknown>, first?: () => Promise<void>) {
    const { pid } = A;
    A.stopAt(point, when);
    const request = work();
    const unanswered = request && assert.rejects(request, { name: "TypeError", message: "fetch failed" });
    await A.reached(point);
    await first?.();
    await A.kill();
    await unanswered;
    leftByTheDead = openPushes().map((p) => p.id);
    A = await startWorker();
    assert.notEqual(A.pid, pid);
  }

  before(async () => {
    admin(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}";`);
    // Whoever starts a first timer also gets a Passport stamp, with a notice and a push of its own. These cases count every
    // notice and push there is, so stamps are off in this copy, whatever the database it was made from has.
    exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('passport_stamps_enabled',false) ON CONFLICT (flag) DO UPDATE SET enabled=false;`);
    for (const flag of ["safe_return_enabled", "safe_return_trusted_circle_alerts_enabled", "push_notifications_enabled"])
      exec(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('${flag}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`);
    // The harness replays migrations without receipts. Through the API the notice writer refuses to store until it finds its own.
    const reviewed = migrationContracts.filter(([file]) => /^(4362|4387)_/.test(file));
    assert.equal(reviewed.length, 2);
    exec(reviewed.map(([file, checksum]) => `INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('${file}','${checksum}','ci')
      ON CONFLICT (filename) DO UPDATE SET checksum=EXCLUDED.checksum;`).join("\n"));
    sink = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", async () => {
        await sleep(providerTakes);
        const messages = JSON.parse(body) as Array<{ to: string; data?: { notificationId?: string } }>;
        for (const m of messages) pushes.push({ to: m.to, notice: m.data?.notificationId ?? "" });
        await sleep(providerTakes);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: randomUUID() })) }));
      });
    }).listen(0, "127.0.0.1");
    await once(sink, "listening");
    sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;
    gateway = await localGateway(urlFor(copy));
    [A, B] = await Promise.all([startWorker(), startWorker()]);
  });
  after(async () => {
    for (const child of children) await stopped(child, "SIGKILL");
    await gateway?.stop();
    sink?.closeAllConnections(); sink?.close();
    try { admin(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE);`); } finally { useDatabase(null); }
  });

  // ── people and records ───────────────────────────────────────────────────
  function person(label: string) {
    const id = seedUser(label), phone = `ExponentPushToken[${randomUUID()}]`;
    exec(`INSERT INTO public.notification_devices(user_id,push_token,platform) VALUES ('${id}','${phone}','expo');`);
    return { id, phone };
  }
  const events = (session: string, type: string) => rows<{ id: string }>(`SELECT id FROM public.safe_return_events WHERE session_id='${session}' AND event_type='${type}'`).map((e) => e.id);
  const notices = (session: string) => rows<{ id: string; user_id: string }>(`SELECT id,user_id FROM public.notifications WHERE source_id='${session}'`);
  const pending = (session: string) => rows<{ audience: string }>(`SELECT audience FROM public.safe_return_pending_alerts WHERE session_id='${session}' ORDER BY audience`).map((p) => p.audience);

  // ── a start ──────────────────────────────────────────────────────────────
  const STARTS: Array<[string, Point, "before" | "after", boolean]> = [
    ["before the start is written", "start", "before", false],
    ["after the start is written and before its event", "start", "after", true],
    ["after the event and before its answer", "start-event", "after", true],
  ];
  for (const [what, point, when, started] of STARTS) {
    it(`a process killed ${what} leaves one start with its original end`, async () => {
      const owner = person("srkillstart");
      const { session } = (await A.post("", owner.id, { timerMinutes: 30 })).body;
      await dies(point, when, () => A.post(`/${session.id}/start`, owner.id));
      const row = () => rows<{ status: string; started: string | null; ends: string }>(`SELECT status, timer_start_at::text started, timer_end_at::text ends FROM public.safe_return_sessions WHERE id='${session.id}'`)[0]!;
      const left = row();
      assert.equal(left.status, started ? "active" : "pending");

      const again = await Promise.all([A, B].map((w) => w.post(`/${session.id}/start`, owner.id)));
      assert.deepEqual(again.map((r) => r.status), [200, 200], JSON.stringify(again));
      assert.equal(again.filter((r) => r.body.replayed === true).length, started ? 2 : 1);
      if (started) assert.deepEqual(row(), left);
      assert.equal(Date.parse(row().ends), Date.parse(session.timerEndAt));

      await Promise.all([A.run("publish"), B.run("publish")]);
      const event = events(session.id, "session_started");
      assert.equal(event.length, 1);
      assert.deepEqual(rows(`SELECT r.published_event_id AS event, r.started_at=s.timer_start_at AS start, r.deadline=s.timer_end_at AS "end"
        FROM public.safe_return_start_receipts r JOIN public.safe_return_sessions s ON s.id=r.session_id WHERE s.id='${session.id}'`), [{ event: event[0], start: true, end: true }]);
      assert.deepEqual(notices(session.id), []);
    });
  }

  it("a process killed after it published a start, before the answer, does not publish it twice", async () => {
    const owner = person("srkillpublish");
    const { id } = (await A.post("", owner.id, { timerMinutes: 30 })).body.session;
    await dies("start", "after", () => A.post(`/${id}/start`, owner.id));
    assert.equal(events(id, "session_started").length, 0);
    await dies("publish", "after", () => A.begin("publish"));
    const published = events(id, "session_started");
    assert.equal(published.length, 1);
    await Promise.all([A.run("publish"), B.run("publish")]);
    assert.deepEqual(events(id, "session_started"), published);
  });

  // ── a missed check-in ────────────────────────────────────────────────────
  /** A timer with one contact, a second past its end. */
  async function overdue() {
    const owner = person("srkillowner"), friend = person("srkillfriend");
    const created = await B.post("", owner.id, { timerMinutes: 30, escalationLevel: 1, trustedCircleEnabled: true, contacts: [{ contactMethod: "in_app", contactUserId: friend.id }] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { id } = created.body.session;
    assert.equal((await B.post(`/${id}/start`, owner.id)).status, 200);
    exec(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 second' WHERE id='${id}';`);
    const told = (who: { id: string }) => notices(id).filter((n) => n.user_id === who.id).length;
    const pushed = (who: { phone: string }) => pushes.filter((p) => p.to === who.phone).length;
    return { id, owner, friend, told, pushed };
  }
  type Overdue = Awaited<ReturnType<typeof overdue>>;
  /** Both processes work on, then the push queue looks at what a dead one left. Each person has been told once, and stays told once. */
  async function toldOnce({ id, owner, friend, told, pushed }: Overdue) {
    for (let round = 0; round < 2; round++) {
      await Promise.all([A.run("sweep"), B.run("sweep")]);
      assert.deepEqual(pending(id), []);
      const people = [owner.id, friend.id].map((p) => `'${p}'`).join(",");
      // A living process claims its push before it stores the notice, and records it. Without a record, only a dead one's claim may be left.
      await until("the living processes to record their pushes", () => openPushes().every((p) => p.recorded || leftByTheDead.includes(p.id)));
      const later = new Date(Date.now() + 3 * 60_000).toISOString();
      await Promise.all([A.run("push", later), B.run("push", later)]);
      await until("both pushes", () => pushed(owner) > 0 && pushed(friend) > 0);
      assert.equal(scalar(`SELECT count(*) FROM public.push_retry_queue WHERE user_id IN (${people}) AND status IN ('queued','processing')`), "0");
      assert.deepEqual([told(owner), told(friend)], [1, 1], "one notice each");
      assert.deepEqual([pushed(owner), pushed(friend)], [1, 1], "one push each");
    }
    assert.equal(events(id, "check_in_missed").length, 1, "the miss is in the history once, also when the process that stored it died");
    assert.equal(rows<{ status: string }>(`SELECT status FROM public.safe_return_sessions WHERE id='${id}'`)[0]!.status, "missed");
  }

  it("killed after it recorded the miss, before it told anybody: the other process tells each person once", async () => {
    const t = await overdue();
    await dies("miss", "after", () => A.begin("sweep"));
    assert.deepEqual(notices(t.id), []);
    assert.deepEqual(pending(t.id), ["traveller", "trustedCircle"]);
    await toldOnce(t);
  });

  it("killed after it claimed a waiting alert, before the send: nobody else takes it while the claim lasts, then it goes out once", async () => {
    const t = await overdue();
    await dies("miss", "after", () => A.begin("sweep"));
    await dies("retry-claim", "after", () => A.begin("sweep"));
    assert.deepEqual(notices(t.id), []);
    const [claimed] = rows<{ audience: string }>(`SELECT audience FROM public.safe_return_pending_alerts WHERE session_id='${t.id}' AND attempt=1 AND retry_at > now()`);
    assert.ok(claimed, "the dead process holds one claim");
    const [mine, other] = claimed.audience === "traveller" ? [t.owner, t.friend] : [t.friend, t.owner];
    await B.run("sweep");
    assert.deepEqual([t.told(mine), t.told(other)], [0, 1]);
    assert.deepEqual(pending(t.id), [claimed.audience], "the claimed alert is still owed");
    exec(`UPDATE public.safe_return_pending_alerts SET retry_at=now() WHERE session_id='${t.id}';`); // its minute has passed
    await toldOnce(t);
  });

  for (const [what, when, stored] of [["before", "before", 0], ["after", "after", 1]] as const) {
    it(`killed ${what} the notice is stored, before the push: one notice and one push`, async () => {
      const t = await overdue();
      await dies("notice", when, () => A.begin("sweep"));
      assert.deepEqual([notices(t.id).length, pushes.filter((p) => p.to === t.owner.phone).length], [stored, 0]);
      await toldOnce(t);
    });
  }

  for (const ms of [0, 60, 700]) {
    it(`killed after the push is sent and recorded, before the alert is taken off the list: it is not sent again (provider delay ${ms} ms)`, async () => {
      const t = await overdue();
      providerTakes = ms;
      try {
        await dies("acknowledge", "before", () => A.begin("sweep"), async () => {
          await until("the first push to be recorded", () => openPushes().length === 0 &&
            scalar(`SELECT count(*) FROM public.notification_delivery_attempts WHERE user_id='${t.owner.id}' AND channel='push' AND status='sent'`) === "1");
          assert.deepEqual([t.pushed(t.owner), t.pushed(t.friend)], [1, 0], "one push has been sent when the process dies");
        });
        assert.ok(pending(t.id).includes("traveller"));
        await toldOnce(t);
      } finally { providerTakes = 0; }
    });
  }

  it("a process that was only slow, and sends after the other one did, tells nobody twice", async () => {
    const t = await overdue();
    A.stopAt("notice", "before");
    A.begin("sweep");
    await A.reached("notice");
    await B.run("sweep");
    assert.deepEqual([t.told(t.owner), t.told(t.friend)], [1, 1]);
    A.release("notice");
    await toldOnce(t);
  });

  // ── the stamp of a first timer ───────────────────────────────────────────
  it("two processes finish an interrupted stamp at once: its record, the stamp, one notice and one push are there", async () => {
    const owner = person("srkillstamp");
    const { id } = (await B.post("", owner.id, { timerMinutes: 30 })).body.session;
    assert.equal((await B.post(`/${id}/start`, owner.id)).status, 200); // stamps are still off: this start awards nothing
    // What a process leaves that recorded the award and stopped before the stamp. The oldest start is the first one of a pass.
    exec(`UPDATE public.safe_return_sessions SET timer_start_at=now()-interval '23 hours' WHERE id='${id}';
      INSERT INTO public.stamp_award_events(user_id,stamp_definition_id,source_type,source_id,idempotency_key,status)
        SELECT '${owner.id}',d.id,'safe_return','${id}','${owner.id}:'||d.id||':safe_return:${id}','awarded' FROM public.stamp_definitions d WHERE d.slug='safe_return_ready';
      INSERT INTO public.feature_flags(flag,enabled) VALUES ('stamp_system_v2_enabled',true),('passport_stamps_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true;`);
    A.stopAt("stamp", "before");
    A.begin("award");
    await A.reached("stamp");
    await B.run("award");
    A.release("stamp");
    await A.run("award"); await B.run("award");
    const stored = rows(`SELECT (SELECT count(*)::int FROM public.stamp_award_events WHERE user_id='${owner.id}' AND status='awarded') AS records,
      (SELECT count(*)::int FROM public.user_stamps WHERE user_id='${owner.id}' AND NOT is_revoked) AS stamps`);
    assert.deepEqual([stored, notices(id).length], [[{ records: 1, stamps: 1 }], 1]);
    await until("the push", () => pushes.some((p) => p.to === owner.phone));
    await sleep(500);
    assert.equal(pushes.filter((p) => p.to === owner.phone).length, 1);
  });
});
