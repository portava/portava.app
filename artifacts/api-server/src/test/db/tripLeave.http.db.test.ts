/**
 * Leaving a trip and coming back, over PostgREST and the mounted routes, with two accounts: the organizer and a traveler
 * who leaves, declines the way back once and accepts it the second time. What was written while they were away is shown
 * to them nowhere, with chat history protection on or off, and through either way of writing (Trip Kernel or not).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import express from "express";

import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { withV2SchemaCapability } from "../../lib/capability/v2SchemaCapability.ts";
import { _setTestClient } from "../../lib/http.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import groupChat from "../../routes/groupChat.ts";
import messaging from "../../routes/messaging.ts";
import requests from "../../routes/requests.ts";
import trips from "../../routes/trips.ts";
import tripsExpansion from "../../routes/trips-expansion.ts";
import { LOCAL_DB_URL, command, exec, kernel, scalar, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

type Json = Record<string, any>;
function chronological(a: Json, b: Json): number {
  // PostgREST omits zero fractional seconds. A locale sort can put "+" after ".".
  const delta = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  assert.ok(Number.isFinite(delta), "both messages must have valid creation times");
  return delta;
}

it("orders whole-second and fractional PostgREST timestamps by the instant sent", () => {
  const sent = { createdAt: "2026-12-27T16:10:15+00:00" };
  const later = { createdAt: "2026-12-27T16:10:15.123+00:00" };
  assert.deepEqual([later, sent].sort(chronological), [sent, later]);
});

const binary = process.env["TRIPS_LOCAL_POSTGREST"];
const LEAVE = "4440_trip_leave.sql";
const listen = async (server: { once: unknown; address(): unknown }) => {
  await once(server as never, "listening");
  return (server.address() as { port: number }).port;
};

it("a traveler leaves, declines the way back, accepts it later, and never sees what was written meanwhile", { skip: !LOCAL_DB_URL }, () => onOwnCopy("trip_leave_routes", async (database) => {
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const probe = createServer().listen(0, "127.0.0.1");
  const restPort = await listen(probe);
  await new Promise<void>((done) => probe.close(() => done()));
  const rest = `http://127.0.0.1:${restPort}`, secret = randomBytes(32).toString("hex");
  const signed = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 900 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env,
    PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon", PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(restPort), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");

  const people = new Set<string>();
  const person = (label: string) => { const id = seedUser(label); people.add(id); return id; };
  /** The service client as the server builds it: it asks for the receipt of each reviewed file first. A new one has read none yet. */
  const connect = () => {
    const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withV2SchemaCapability(rest, (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init)) } });
    client.auth.getUser = (async (id?: string) => ({ data: { user: id && people.has(id) ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null })) as typeof client.auth.getUser;
    _setTestClient(client, true); _setTestServiceClient(client);
  };
  const flag = (name: string, on: boolean) => exec(`INSERT INTO feature_flags(flag,enabled) VALUES('${name}',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=excluded.enabled`);
  const receipt = (file: string, sum: string) => exec(`INSERT INTO schema_migration_ledger(filename,checksum,applied_by) VALUES('${file}','${sum}','ci') ON CONFLICT (filename) DO UPDATE SET checksum=excluded.checksum`);
  for (const [file, sum] of migrationContracts) if (file !== LEAVE) receipt(file, sum);
  exec(`DELETE FROM schema_migration_ledger WHERE filename='${LEAVE}'`); // a copy of a database that recorded it: the first part is without
  connect();

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn: console.warn, error: console.error, debug() {}, info() {} } }); next(); });
  app.use("/api", trips, messaging, requests, groupChat, tripsExpansion); // in the order of routes/index.ts, where both chat files answer /trips/:tripId/chat
  const server = app.listen(0, "127.0.0.1");
  try {
    const api = `http://127.0.0.1:${await listen(server)}/api`;
    let ready = false;
    for (let i = 0; i < 100 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((done) => setTimeout(done, 50));
    }
    assert.ok(ready, "Local database gateway is available");

    const call = async (who: string, method: "GET" | "POST", path: string, body: object = {}, headers: Record<string, string> = {}) => {
      const r = await fetch(`${api}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", ...headers }, body: method === "GET" ? undefined : JSON.stringify(body) });
      const text = await r.text();
      assert.match(r.headers.get("content-type") ?? "", /json/, `${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
      return { status: r.status, body: JSON.parse(text) as Json };
    };
    const ok = async (status: number, answer: ReturnType<typeof call>) => { const a = await answer; assert.equal(a.status, status, JSON.stringify(a.body)); return a.body; };

    async function journey(kernelOn: boolean, protectedChat: boolean) {
      const way = `kernel ${kernelOn ? "on" : "off"}, protection ${protectedChat ? "on" : "off"}`;
      flag("trip_kernel_enabled", kernelOn); flag("telegraph_history_bound_enabled", protectedChat);
      const host = person("leave_host"), guest = person("leave_guest"), stranger = person("leave_stranger"), trip = randomUUID();
      const made = kernel(command({ trip_id: trip, actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Porto", destination_city: "Porto", visibility: "private" } }));
      assert.equal(made.ok, true, JSON.stringify(made));
      const place = () => scalar(`SELECT role::text||'/'||status FROM trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`);
      const invite = () => call(host, "POST", `/trips/${trip}/invite`, { userId: guest });
      /** The traveler opens the invitation in their inbox and answers what they saw. */
      const answer = async (how: "accept" | "decline") => {
        const { items } = await ok(200, call(guest, "GET", "/me/requests"));
        const seen = (items as Json[]).find((i) => i.type === "trip_invite" && i.direction === "incoming" && i.id === trip);
        assert.ok(seen, `${way}: the invitation is in the inbox`);
        return ok(200, call(guest, "POST", `/trips/${trip}/${how}-invite`, {}, { "X-Trip-Invitation-Revision": seen.invitationRevision, "Idempotency-Key": randomUUID() }));
      };
      const chat = (who: string) => call(who, "GET", `/trips/${trip}/chat`);

      await ok(201, invite());
      await answer("accept");
      const thread = String((await ok(200, chat(host))).threadId);
      assert.equal((await ok(200, chat(guest))).threadId, thread);
      const bodies = async (who: string) => ((await ok(200, call(who, "GET", `/threads/${thread}/messages`))).messages as Json[])
        .sort(chronological).map((m) => m.body);
      const say = async (body: string) => { await ok(201, call(host, "POST", `/threads/${thread}/messages`, { body })); };
      await say("Before the departure");
      assert.deepEqual(await bodies(guest), ["Before the departure"], way);

      const asks = (who: string) => ok(200, call(who, "GET", `/trips/${trip}/leave`));
      assert.deepEqual([await asks(guest), await asks(host), await asks(stranger)],
        [{ member: true, canLeave: true }, { member: true, canLeave: false }, { member: false, canLeave: false }], way);
      assert.equal((await ok(409, call(host, "POST", `/trips/${trip}/leave`))).error, "organizer_must_stay");
      assert.equal((await call(stranger, "POST", `/trips/${trip}/leave`)).status, 404);

      assert.deepEqual(await ok(200, call(guest, "POST", `/trips/${trip}/leave`)), { status: "left", tripId: trip });
      assert.equal(place(), "member/left");
      assert.deepEqual(await asks(guest), { member: false, canLeave: false });
      assert.equal((await ok(200, call(guest, "POST", `/trips/${trip}/leave`))).idempotent, true);
      const told = () => scalar(`SELECT count(*) FROM notifications WHERE user_id='${host}' AND event_type='trip.member_left'`);
      for (let i = 0; i < 100 && told() === "0"; i++) await new Promise((done) => setTimeout(done, 50));
      assert.equal(told(), "1", `${way}: the organizer hears it once`);

      /** Every read that can carry a message, asked by the traveler. None may hold a word from before or from the absence. */
      const quiet = async (when: string) => {
        for (const path of [`/trips/${trip}/chat`, `/threads/${thread}/messages`, "/me/threads", "/me/unread-counts", `/trips/${trip}`]) {
          const r = await call(guest, "GET", path);
          assert.ok(r.status < 500, `${way}, ${when}, ${path}: ${r.status} ${JSON.stringify(r.body)}`);
          assert.doesNotMatch(JSON.stringify(r.body), /Before the departure|While away/, `${way}, ${when}, ${path}`);
        }
      };
      const shut = async (when: string, reason?: string) => {
        assert.equal((await ok(403, chat(guest))).reason, reason, when);
        assert.equal((await call(guest, "GET", `/threads/${thread}/messages`)).status, 403, when);
        assert.equal((await call(guest, "POST", `/threads/${thread}/messages`, { body: "Hello?" })).status, 403, when);
        await quiet(when);
      };
      await say("While away, one");
      await shut("after leaving");

      await ok(201, invite());
      assert.equal(place(), "invited/invited");
      await shut("while invited", "pending_invite");
      await answer("decline");
      assert.equal(place(), "member/left", "a declined return leaves the departure as it was");
      await shut("after declining");

      assert.equal((await invite()).status, 403, "not again at once after a decline");
      exec(`UPDATE user_interaction_cooldowns SET expires_at=now()-interval '1 second' WHERE user_id='${host}' AND target_user_id='${guest}'`);
      await say("While away, two");
      await ok(201, invite());
      await answer("accept");
      assert.equal(place(), "member/accepted");
      if (!protectedChat) {
        // Without the protection the chat stays closed, because its earlier interval could be read. 4329 decides that.
        assert.match((await ok(403, chat(guest))).message, /no longer in this trip chat/);
        await shut("after coming back without the protection");
        return;
      }
      assert.equal((await ok(200, chat(guest))).threadId, thread, way);
      assert.deepEqual(await bodies(guest), [], way);
      await quiet("after coming back");
      await say("Welcome back");
      assert.deepEqual(await bodies(guest), ["Welcome back"], way);
      assert.deepEqual(await bodies(host), ["Before the departure", "While away, one", "While away, two", "Welcome back"], way);
      await quiet("with a new message");
      assert.deepEqual(await asks(guest), { member: true, canLeave: true }, `${way}: and may leave again`);
    }

    // The function is there, but its receipt is not: the server offers nothing and changes nothing.
    flag("trip_kernel_enabled", true);
    const host = person("unready_host"), guest = person("unready_guest"), trip = randomUUID();
    assert.equal(kernel(command({ trip_id: trip, actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Porto", destination_city: "Porto", visibility: "private" } })).ok, true);
    exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${trip}','${guest}','member','accepted')`);
    for (const on of [true, false]) {
      flag("trip_kernel_enabled", on);
      assert.deepEqual(await ok(200, call(guest, "GET", `/trips/${trip}/leave`)), { member: true, canLeave: false });
      assert.match((await ok(503, call(guest, "POST", `/trips/${trip}/leave`))).message, /Nothing was changed/);
      assert.equal(scalar(`SELECT status FROM trip_members WHERE trip_id='${trip}' AND user_id='${guest}'`), "accepted");
    }
    receipt(LEAVE, migrationContracts.find(([file]) => file === LEAVE)![1]);

    for (const [kernelOn, protectedChat] of [[true, true], [false, true], [true, false], [false, false]] as const) { connect(); await journey(kernelOn, protectedChat); }
  } finally {
    server.close(); server.closeAllConnections();
    gateway.kill(); await ended;
    _setTestClient(null, false); _setTestServiceClient(null);
  }
}));
