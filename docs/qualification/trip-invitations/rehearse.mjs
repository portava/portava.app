/**
 * Rehearses the rollout and the way back of 4325 to 4329, 4427 and 4440 to 4443 with an older and today's API process
 * on one local clone. README.md in this folder has the command and what came out. It never leaves loopback.
 *
 * BEFORE_4325 and BEFORE_4326 name the artifacts/api-server/src folders of the two older versions.
 */
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const api = new URL("../../../artifacts/api-server/src/", import.meta.url);
const { exec, scalar, seedUser, kernel, command, currentDatabaseUrl } = await import(new URL("test/db/localDb.ts", api).href);
const { onOwnCopy } = await import(new URL("test/db/tripInviteCopy.ts", api).href);
const { migration, rollback, script, noticesOff } = await import(new URL("test/db/proposalFixtures.ts", api).href);
const { migrationContracts } = await import(new URL("lib/capability/v2MigrationContracts.ts", api).href);
const { buildApplyStatement, checksumOf, classifyMigration } = await import(new URL("../../../scripts/src/apply-migrations.ts", import.meta.url).href);
const { BEFORE_4325, BEFORE_4326, TRIPS_LOCAL_POSTGREST: binary } = process.env;
assert.ok(BEFORE_4325 && BEFORE_4326 && binary, "Set BEFORE_4325, BEFORE_4326 and TRIPS_LOCAL_POSTGREST");
const TODAY = fileURLToPath(api);

const FILES = [4325, 4326, 4327, 4328, 4329, 4427, 4440, 4441, 4442, 4443];
const nameOf = (n) => readdirSync(new URL("migrations/", api)).find((f) => f.startsWith(`${n}_`));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => console.log(text);
const RELOAD = "NOTIFY pgrst, 'reload schema';";

function install(n) {
  const sql = migration(n), filename = nameOf(n), step = classifyMigration(sql, filename);
  assert.notEqual(step.kind, "refuse", filename);
  exec(buildApplyStatement({ filename, body: step.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "rehearsal" }));
}
const back = (n) => exec(n === 4441 ? noticesOff() : rollback(n));

await onOwnCopy("trip_two_servers", async (database) => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  const rest = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
  const signed = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 1800 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;

  // The database as it was before 4325. The other migrations stay: none of them touches an invitation.
  for (const n of [...FILES].reverse()) back(n);
  for (const [file, sum] of migrationContracts) if (!FILES.includes(Number(file.slice(0, 4)))) {
    exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${file}','${sum}','ci') ON CONFLICT (filename) DO UPDATE SET checksum=excluded.checksum`);
  }
  const flag = (name, on) => exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${name}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=excluded.enabled`);
  flag("telegraph_history_bound_enabled", true);

  const gateway = spawn(binary, [], { stdio: "ignore", env: { PATH: process.env.PATH, PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon",
    PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
  const gone = once(gateway, "exit");
  const children = new Set();
  /** Start a server of one version. `drain` ends it the way a deployment does. */
  async function start(label, src) {
    const child = fork(new URL("server.mjs", import.meta.url), [], { execArgv: ["--import", "tsx/esm"], cwd: fileURLToPath(new URL("..", api)),
      env: { PATH: process.env.PATH, NODE_ENV: "test", SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "dummy", API_SRC: src, REST: rest, SERVICE: service },
      stdio: ["ignore", "ignore", process.env.VERBOSE ? "inherit" : "ignore", "ipc"] });
    children.add(child);
    const exit = once(child, "exit");
    const [ready] = await Promise.race([once(child, "message"), exit.then(([code]) => { throw new Error(`${label} ended with ${code}`); })]);
    const ask = async (who, method, path, body = {}, headers = {}) => {
      const r = await fetch(`http://127.0.0.1:${ready.port}/api${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close", ...headers }, body: method === "GET" ? undefined : JSON.stringify(body) });
      const text = await r.text();
      return { status: r.status, body: text.startsWith("{") ? JSON.parse(text) : text };
    };
    const stop = () => { child.kill("SIGTERM"); return exit.then(([code]) => { children.delete(child); return code; }); };
    return { label, ask, stop };
  }
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false)) break;
      assert.ok(i < 200 && gateway.exitCode === null, "the local PostgREST answers");
      await wait(50);
    }
    // Every invitation is made before the rollout, by the older server, and stays pending until its turn.
    const host = seedUser("host"), trip = {}, guests = {};
    const place = (who, on) => scalar(`SELECT role::text||'/'||coalesce(status,'-') FROM trip_members WHERE trip_id='${trip[on]}' AND user_id='${who}'`);
    const cooldown = (who) => scalar(`SELECT count(*) FROM user_interaction_cooldowns WHERE user_id='${host}' AND target_user_id='${who}' AND cooldown_type='trip_invite' AND expires_at>now()+interval '47 hours'`);
    const old = await start("the older server", BEFORE_4325), today = await start("today's server", TODAY);
    for (const on of ["kernel", "direct"]) {
      trip[on] = randomUUID();
      const made = kernel(command({ trip_id: trip[on], actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Porto", destination_city: "Porto", visibility: "private" } }));
      assert.equal(made.ok, true, JSON.stringify(made));
      flag("trip_kernel_enabled", on === "kernel");
      for (const turn of ["before", "drained", "after", "declined", "middle", "back", "backDeclined"]) {
        const guest = guests[`${on}.${turn}`] = seedUser("guest");
        const r = await old.ask(host, "POST", `/trips/${trip[on]}/invite`, { userId: guest });
        assert.equal(r.status, 201, JSON.stringify(r));
      }
    }
    /** Answer what the guest sees now, through this server, for a trip of either way of writing. */
    async function answer(server, on, turn, how, answers = true) {
      flag("trip_kernel_enabled", on === "kernel");
      const guest = guests[`${on}.${turn}`];
      const list = await server.ask(guest, "GET", "/me/requests");
      assert.equal(list.status, 200, `${server.label}: ${JSON.stringify(list.body)}`);
      const seen = list.body.items.find((i) => i.type === "trip_invite" && i.id === trip[on]);
      assert.ok(seen, `${server.label}: the pending invitation is in the list`);
      const headers = { "Idempotency-Key": randomUUID(), ...(seen.invitationRevision ? { "X-Trip-Invitation-Revision": seen.invitationRevision } : {}) };
      const r = await server.ask(guest, "POST", `/me/requests/trip_invite/${trip[on]}/${how}`, {}, headers);
      assert.ok(answers ? r.status === 200 : r.status >= 500, `${server.label}, ${on}, ${turn}: ${r.status} ${JSON.stringify(r.body)}`);
      return r;
    }
    const joined = (on, turn) => assert.equal(place(guests[`${on}.${turn}`], on), "member/accepted", `${on} ${turn}`);
    const refused = (on, turn) => { assert.equal(place(guests[`${on}.${turn}`], on), null); assert.equal(cooldown(guests[`${on}.${turn}`]), "1", `${on} ${turn}: 48 hours`); };

    // 1. Both run on the database from before 4325.
    for (const on of ["kernel", "direct"]) {
      const said = await answer(today, on, "before", "accept", false);
      assert.match(place(guests[`${on}.before`], on), /^invited\//, "today's server changes nothing without the migrations");
      await answer(old, on, "before", "accept"); joined(on, "before");
      say(`1 ${on}: today's server refuses without the migrations (${said.status} ${said.body.error}: ${said.body.message}); the older one answers`);
    }
    // Row 253, control: on the database from before 4329 the older server opens a closed chat again, in two ways.
    const threadOf = (on) => scalar(`SELECT id FROM message_threads WHERE trip_id='${trip[on]}' AND thread_type='trip'`);
    const isOpen = (who, on) => scalar(`SELECT (left_at IS NULL)::text FROM message_thread_members WHERE thread_id='${threadOf(on)}' AND user_id='${who}'`) === "true";
    const chatRow = (who, on) => scalar(`SELECT md5(to_jsonb(m)::text) FROM message_thread_members m WHERE thread_id='${threadOf(on)}' AND user_id='${who}'`);
    const sync = (server, on) => server.ask(host, "GET", `/trips/${trip[on]}/chat`);
    const waiters = () => Number(scalar("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"));
    const until = async (n, what) => { for (let i = 0; waiters() < n; i++) { assert.ok(i < 100, what); await wait(50); } };
    /** Another session that holds what `sql` locks until it is let go. */
    async function hold(sql) {
      const held = spawn("psql", ["-X", "-q", "-At", currentDatabaseUrl()], { stdio: ["pipe", "pipe", "inherit"] });
      held.stdin.write(`BEGIN; ${sql};\n\\echo held\n`);
      for await (const out of held.stdout) if (String(out).includes("held")) break;
      return async () => { held.stdin.end("ROLLBACK;\n"); await once(held, "exit"); };
    }
    /** The older server has read who is on the trip, the person goes, and only then does its write come. */
    async function lateSync(server, on, who, departs) {
      const release = await hold(`SELECT 1 FROM message_thread_members WHERE thread_id='${threadOf(on)}' AND user_id='${who}' FOR UPDATE`);
      const leaving = departs();
      await until(1, "the departure waits for the chat row");
      let answered = false; // the guard of 4329 does not wait: it refuses at once
      const syncing = sync(server, on).finally(() => { answered = true; });
      for (let i = 0; !answered && waiters() < 2; i++) { assert.ok(i < 100, "the older sync waits behind it or is refused"); await wait(50); }
      await release();
      return [await leaving, await syncing];
    }
    const early = guests["direct.before"], kernelEarly = guests["kernel.before"];
    for (const on of ["kernel", "direct"]) assert.equal((await sync(old, on)).status, 200);
    assert.ok(isOpen(early, "direct") && isOpen(kernelEarly, "kernel"));
    assert.equal((await old.ask(early, "POST", `/threads/${threadOf("direct")}/leave`)).status, 200);
    assert.equal(isOpen(early, "direct"), false);
    await sync(old, "direct");
    assert.equal(isOpen(early, "direct"), true, "CONTROL: a chat its member closed is open again after the next sync");
    const [, controlled] = await lateSync(old, "kernel", kernelEarly, () => new Promise((done, fail) => {
      const p = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", currentDatabaseUrl(), "-c", `UPDATE trip_members SET status='left' WHERE trip_id='${trip.kernel}' AND user_id='${kernelEarly}'`], { stdio: "inherit" });
      p.on("exit", (code) => code === 0 ? done() : fail(new Error(`psql ${code}`)));
    }));
    assert.deepEqual([controlled.status, place(kernelEarly, "kernel"), isOpen(kernelEarly, "kernel")], [200, "member/left", true], "CONTROL: a late sync opens the chat of somebody who left the trip");
    say("1 control without 4329: the older server opens the chat again for somebody who closed it, and for somebody who left the trip while a sync was running");

    // 2. Pause and drain. One answer is still running when the older server is told to stop.
    flag("trip_kernel_enabled", false);
    const late = guests["direct.drained"];
    const release = await hold(`SELECT 1 FROM trip_members WHERE trip_id='${trip.direct}' AND user_id='${late}' FOR UPDATE`);
    const running = answer(old, "direct", "drained", "accept");
    await until(1, "the older answer waits for the row");
    const stopped = old.stop();
    await wait(300);
    await assert.rejects(old.ask(host, "GET", "/me/requests"), /fetch failed/, "a stopped server takes no new request");
    assert.equal(waiters(), 1, "the older answer still runs: it is not drained yet");
    await release();
    await running; joined("direct", "drained");
    assert.equal(await stopped, 0);
    assert.equal(await today.stop(), 0);
    say("2 the older server took no new request, finished the running answer and ended; then nothing writes");

    // 3. Install with nobody writing, then start today's server.
    const began = performance.now();
    for (const n of FILES) install(n);
    exec(RELOAD);
    say(`3 ${FILES.join(", ")} installed in ${Math.round(performance.now() - began)} ms`);
    const next = await start("today's server", TODAY);
    for (const on of ["kernel", "direct"]) {
      await answer(next, on, "after", "accept"); joined(on, "after");
      await answer(next, on, "declined", "decline"); refused(on, "declined");
      say(`3 ${on}: today's server accepts one invitation from before and declines another, with its 48 hours`);
    }

    // 4. An older process that somebody forgot, or that comes back, cannot open a closed chat again.
    const stray = await start("a forgotten older server", BEFORE_4325);
    for (const on of ["kernel", "direct"]) {
      flag("trip_kernel_enabled", on === "kernel");
      const leaver = guests[`${on}.after`], quiet = guests[`${on}.drained`];
      exec(`UPDATE trip_members SET role='member',status='accepted' WHERE trip_id='${trip[on]}' AND user_id='${quiet}'`);
      assert.equal((await sync(next, on)).status, 200);
      assert.ok(isOpen(leaver, on) && isOpen(quiet, on));
      assert.equal((await next.ask(quiet, "POST", `/threads/${threadOf(on)}/leave`)).status, 200);
      const closed = chatRow(quiet, on);
      const tried = await sync(stray, on);
      assert.deepEqual([tried.status >= 500, chatRow(quiet, on)], [true, closed], "a chat its member closed stays closed");
      const [left, behind] = await lateSync(stray, on, leaver, () => next.ask(leaver, "POST", `/trips/${trip[on]}/leave`));
      assert.deepEqual([left.status, place(leaver, on), isOpen(leaver, on), behind.status >= 500], [200, "member/left", false, true], JSON.stringify([left.body, behind.body]));
      const gone = chatRow(leaver, on);
      const own = await stray.ask(leaver, "GET", `/trips/${trip[on]}/chat`);
      assert.equal(chatRow(leaver, on), gone, "no field of the closed chat changed");
      assert.equal((await stray.ask(leaver, "GET", `/threads/${threadOf(on)}/messages`)).status, 403);
      assert.equal((await sync(next, on)).status, 200, "today's server still opens the chat for the others");
      say(`4 ${on}: with 4329 and 4440 the older server's sync is refused (${tried.status}, and ${behind.status} while somebody leaves). Both chats stay closed. It answers ${own.status} to the person who left, and 403 to their request for messages`);
    }
    assert.equal(await stray.stop(), 0);

    // 5. The way back, with nobody writing, newest first.
    assert.equal(await next.stop(), 0);
    for (const n of [4443, 4442, 4441, 4440]) back(n);
    exec(script("2026-12-27-4440-return-to-previous-server"));
    for (const n of [4427, 4329, 4328, 4327, 4326]) back(n);
    exec(RELOAD);
    const middle = await start("the server from before 4326", BEFORE_4326);
    for (const on of ["kernel", "direct"]) { await answer(middle, on, "middle", "accept"); joined(on, "middle"); }
    assert.equal(await middle.stop(), 0);
    say("5 4443 to 4326 are off; the server from before 4326 still accepts a pending invitation, with the kernel on and off");
    back(4325);
    exec(RELOAD);
    const again = await start("the older server", BEFORE_4325);
    for (const on of ["kernel", "direct"]) {
      await answer(again, on, "back", "accept"); joined(on, "back");
      await answer(again, on, "backDeclined", "decline"); refused(on, "backDeclined");
      const leaver = guests[`${on}.after`];
      await sync(again, on);
      await again.ask(leaver, "GET", `/trips/${trip[on]}/chat`);
      assert.equal(isOpen(leaver, on), false, "the person who left stays out of the chat on the older server");
      assert.equal((await again.ask(leaver, "GET", `/threads/${threadOf(on)}/messages`)).status, 403);
      say(`5 ${on}: 4325 is off; the older server accepts and declines invitations from before the rollout, and the person who left stays out`);
    }
    assert.equal(await again.stop(), 0);
  } finally {
    for (const child of children) child.kill("SIGKILL");
    gateway.kill(); await gone;
  }
});
say("done");
