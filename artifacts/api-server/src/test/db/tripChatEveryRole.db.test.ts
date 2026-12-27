/**
 * The chat of a trip is for everybody on the trip, on the real database. 4329 refuses a seat to a co-host and a viewer, and
 * that refusal used to end the whole sync: the chat opened for nobody. 4443 accepts every role of the crew. Until it is
 * installed, one refused person may not stop the others and nobody may lose an open seat. So every case runs twice, with
 * 4443 and with 4329 alone, through both syncs and over PostgREST at the two doors of GET /trips/:tripId/chat.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import express from "express";

import { syncTripChatMembers as fromLib } from "../../lib/chatSync.ts";
import { tripHasEnded } from "../../domain/trips/invariants/tripStatus.ts";
import { _setTestClient } from "../../lib/http.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import groupChat from "../../routes/groupChat.ts";
import messaging from "../../routes/messaging.ts";
import { syncTripChatMembers as fromService } from "../../services/groupChatSync.ts";
import { LOCAL_DB_URL, command, exec, kernel, scalar, seedUser } from "./localDb.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

type Json = Record<string, any>;
const binary = process.env["TRIPS_LOCAL_POSTGREST"];
const listen = async (server: { once: unknown; address(): unknown }) => {
  await once(server as never, "listening");
  return (server.address() as { port: number }).port;
};
const CREW = { member: "member", cohost: "co_host", viewer: "viewer", late: "member" } as const;
type Who = "host" | keyof typeof CREW;

it("the chat of a trip opens for the crew whatever their role, with 4443 and with 4329 alone", { skip: !LOCAL_DB_URL }, (t) => onOwnCopy("trip_chat_roles", async (database) => {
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
  const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) } });
  client.auth.getUser = (async (id?: string) => ({ data: { user: id && people.has(id) ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null })) as typeof client.auth.getUser;
  _setTestClient(client, true); _setTestServiceClient(client);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn: console.warn, error: console.error, debug() {}, info() {} } }); next(); });
  app.use("/api", messaging);
  app.use("/second", groupChat); // routes/index.ts mounts both; messaging answers first
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = `http://127.0.0.1:${await listen(server)}`;
    let ready = false;
    for (let i = 0; i < 100 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((done) => setTimeout(done, 50));
    }
    assert.ok(ready, "Local database gateway is available");
    const ask = async (who: string, path: string) => {
      const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${who}` } });
      return { status: r.status, body: await r.json() as Json };
    };

    /** A trip with an accepted co-host and viewer, and a chat in which nobody has a seat yet. */
    function world(status = "planning", dates = "") {
      const host = person("roles_host"), trip = randomUUID(), thread = randomUUID();
      const made = kernel(command({ trip_id: trip, actor_user_id: host, type: "CREATE_TRIP", payload: { title: "Porto", destination_city: "Porto", visibility: "private" } }));
      assert.equal(made.ok, true, JSON.stringify(made));
      const id = { host } as Record<Who, string>;
      for (const [who, role] of Object.entries(CREW) as Array<[keyof typeof CREW, string]>) {
        id[who] = person(`roles_${who}`);
        exec(`INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('${trip}','${id[who]}','${role}','accepted')`);
      }
      exec(`INSERT INTO public.message_threads(id,thread_type,trip_id,title,status) VALUES ('${thread}','trip','${trip}','Porto','active');
        UPDATE public.trips SET status='${status}'${dates} WHERE id='${trip}'`);
      const names = new Map(Object.entries(id).map(([who, user]) => [user, who]));
      const seats = () => (scalar(`SELECT coalesce(string_agg(user_id||':'||role,',' ORDER BY user_id),'') FROM public.message_thread_members WHERE thread_id='${thread}' AND left_at IS NULL`) ?? "")
        .split(",").filter(Boolean).map((s) => { const [user, role] = s.split(":"); return `${names.get(user!) ?? user}:${role}`; }).sort();
      const seat = (who: Who, role = "member") => exec(`INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at) VALUES ('${thread}','${id[who]}','${role}','2026-01-01T00:00:00Z')`);
      const place = (who: Who, set: string) => exec(`UPDATE public.trip_members SET ${set} WHERE trip_id='${trip}' AND user_id='${id[who]}'`);
      return { id, trip, thread, seats, seat, place };
    }
    const syncs = [["lib/chatSync", (trip: string) => fromLib(trip, client as any)], ["services/groupChatSync", (trip: string) => fromService(client as any, trip)]] as const;
    const doors = [["the door the app uses", "/api"], ["the second door", "/second"]] as const;

    for (const installed of [true, false]) {
      const way = installed ? "with 4443" : "with 4329 alone";
      if (!installed) exec(rollback(4443));
      const everybody = installed ? ["cohost:member", "host:admin", "late:member", "member:member", "viewer:member"] : ["host:admin", "late:member", "member:member"];

      for (const [name, sync] of syncs) {
        await t.test(`${way}, ${name}: a co-host and a viewer without a seat stop nobody${installed ? ", and get one" : ""}`, async () => {
          const at = world();
          assert.equal(await sync(at.trip), at.thread);
          assert.deepEqual(at.seats(), everybody);
          assert.equal(await sync(at.trip), at.thread, "and again");
          assert.deepEqual(at.seats(), everybody);
        });
        await t.test(`${way}, ${name}: whoever has an open seat keeps it when their role changes`, async () => {
          const at = world();
          for (const who of ["member", "late"] as const) at.seat(who);
          at.seat("host", "admin");
          at.place("member", "role='co_host'"); at.place("late", "role='viewer'");
          assert.equal(await sync(at.trip), at.thread);
          assert.deepEqual(at.seats().filter((s) => /^(host|late|member):/.test(s)), ["host:admin", "late:member", "member:member"]);
          assert.equal(scalar(`SELECT count(*) FROM public.message_thread_members WHERE thread_id='${at.thread}' AND user_id IN ('${at.id.member}','${at.id.late}') AND joined_at='2026-01-01T00:00:00Z'`), "2");
        });
        await t.test(`${way}, ${name}: an organizer who hands the trip over and stays as co-host does not close the chat for the others`, async () => {
          const at = world();
          at.seat("host", "admin"); at.seat("member");
          at.place("member", "role='owner'"); at.place("host", "role='co_host'");
          exec(`UPDATE public.trips SET owner_id='${at.id.member}' WHERE id='${at.trip}'`);
          assert.equal(await sync(at.trip), at.thread);
          const seats = at.seats();
          assert.ok(seats.includes("member:admin") && seats.includes("late:member"), JSON.stringify(seats));
          assert.ok(seats.includes(installed ? "host:member" : "host:admin"), `the seat stays open: ${JSON.stringify(seats)}`);
        });
      }

      for (const [name, prefix] of doors) await t.test(`${way}: ${name} opens for the organizer and the members, whoever asks first`, async () => {
        for (const first of ["host", "member", "cohost", "viewer"] as const) {
          const at = world();
          for (const who of [first, "host", "member", "late", "cohost", "viewer"] as const) {
            const r = await ask(at.id[who], `${prefix}/trips/${at.trip}/chat`);
            const waits = !installed && (who === "cohost" || who === "viewer");
            assert.equal(r.status, waits && prefix === "/api" ? 403 : 200, `${who}, after ${first}: ${JSON.stringify(r.body)}`);
          }
          assert.deepEqual(at.seats(), everybody);
        }
      });

      await t.test(`${way}: no seat for an unanswered invitation, an ended place or a stranger`, async () => {
        const at = world(), stranger = person("roles_stranger");
        for (const [who, set] of [["member", "role='invited'"], ["cohost", "status='invited'"], ["viewer", "status='left'"], ["late", "status='removed'"]] as const) {
          at.place(who, set);
          assert.throws(() => at.seat(who), /Trip chat membership changed|duplicate key/, `${who} ${set}`);
        }
        assert.throws(() => exec(`INSERT INTO public.message_thread_members(thread_id,user_id,role) VALUES ('${at.thread}','${stranger}','member')`), /Trip chat membership changed/);
        assert.throws(() => exec(`DELETE FROM public.message_thread_members WHERE thread_id='${at.thread}'; UPDATE public.trip_members SET role='co_host',status='accepted' WHERE trip_id='${at.trip}' AND user_id='${at.id.cohost}';
          INSERT INTO public.message_thread_members(thread_id,user_id,role) VALUES ('${at.thread}','${at.id.cohost}','admin')`), /Trip chat organizer changed/);
      });

      if (installed) await t.test("the record of an ended trip: a co-host and a viewer get its chat while the trip is over, not once it goes on", async () => {
        const record = `permissions='{"access":"retained_record_only"}'`;
        for (const [status, expected] of [["completed", everybody], ["archived", everybody], ["cancelled", everybody], ["planning", ["host:admin", "late:member", "member:member"]], ["active", ["host:admin", "late:member", "member:member"]]] as const) {
          const at = world(status);
          at.place("cohost", record); at.place("viewer", record);
          for (const [name, sync] of syncs) {
            assert.equal(await sync(at.trip), at.thread, `${name}, ${status}`);
            assert.deepEqual(at.seats(), expected, `${name}, ${status}`);
          }
        }
      });
      if (installed) await t.test("the record of a trip that is over by its dates alone: the seat follows the server's own rule, tripHasEnded", async () => {
        const record = `permissions='{"access":"retained_record_only"}'`, others = ["host:admin", "late:member", "member:member"];
        // The day before today on Kiritimati (UTC+14) is over there, and never yet over on Pago Pago (UTC-11).
        const eve = scalar("SELECT ((clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::date-1)::text")!;
        for (const [end_date, timezone, over] of [["2026-01-05", null, true], ["2026-01-05", "No/Such_Zone", true], ["2999-01-05", null, false], [null, null, false],
          [eve, "Pacific/Kiritimati", true], [eve, "Pacific/Pago_Pago", false]] as const) {
          for (const status of ["planning", "active"]) {
            const at = world(status, `,start_date=NULL,end_date=${end_date ? `'${end_date}'` : "NULL"},timezone=${timezone ? `'${timezone}'` : "NULL"}`);
            at.place("cohost", record); at.place("viewer", record);
            const what = `${status}, ends ${end_date} in ${timezone}`;
            assert.equal(tripHasEnded({ status, end_date, timezone }), over, what);
            assert.equal((await ask(at.id.cohost, `/api/trips/${at.trip}/chat`)).status, over ? 200 : 403, what);
            for (const [name, sync] of syncs) {
              assert.equal(await sync(at.trip), at.thread, `${name}, ${what}`);
              assert.deepEqual(at.seats(), over ? everybody : others, `${name}, ${what}`);
            }
          }
        }
      });
    }
    // Back on: the seats that were refused meanwhile come with the next visit, without a repair.
    const waiting = world();
    assert.equal(await fromService(client as any, waiting.trip), waiting.thread);
    exec(migration(4443));
    assert.equal((await ask(waiting.id.viewer, `/api/trips/${waiting.trip}/chat`)).status, 200);
    assert.equal(waiting.seats().length, 5);
  } finally {
    server.close(); server.closeAllConnections();
    gateway.kill(); await ended;
    _setTestClient(null, false); _setTestServiceClient(null);
  }
}));
