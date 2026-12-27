/**
 * Invite links over PostgREST and the mounted routes, on the release schema with 4396: the app's
 * public key reads no token, a link made by someone who may not invite admits nobody, a link the
 * owner made still works after a handover, and installing 4396 cancels links as the owner would.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import express from "express";

import { _setTestClient } from "../../lib/http.ts";
import tripsExpansion from "../../routes/trips-expansion.ts";
import { LOCAL_DB_URL, command, exec, kernel, rows, scalar, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const binary = process.env["TRIPS_LOCAL_POSTGREST"];
const listen = async (server: { once: unknown; address(): unknown }) => {
  await once(server as never, "listening");
  return (server.address() as { port: number }).port;
};

it("admits people only through links whose creator could invite", { skip: !LOCAL_DB_URL }, () => onOwnCopy("trip_invite_routes", async (database) => {
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const probe = createServer().listen(0, "127.0.0.1");
  const restPort = await listen(probe);
  await new Promise<void>((done) => probe.close(() => done()));
  const rest = `http://127.0.0.1:${restPort}`;
  const secret = randomBytes(32).toString("hex");
  const jwt = (claims: object) => {
    const body = [{ alg: "HS256", typ: "JWT" }, { ...claims, exp: Math.floor(Date.now() / 1000) + 300 }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
  };
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env,
    PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon",
    PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(restPort), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");
  const service = jwt({ role: "service_role" });

  const names = ["owner", "successor", "co_host", "stranger", "guest", "late_guest", "kernel_guest", "new_guest"] as const;
  const who = Object.fromEntries(names.map((name) => [name, seedUser(`link_${name}`)])) as Record<(typeof names)[number], string>;
  const trip = randomUUID();
  const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(String(url).replace("/rest/v1/", "/"), init) } });
  client.auth.getUser = (async (id?: string) => ({ data: { user: id && Object.values(who).includes(id)
    ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null })) as typeof client.auth.getUser;
  _setTestClient(client, true);
  const kernelOn = (on: boolean) => exec(`INSERT INTO feature_flags(flag,enabled) VALUES('trip_kernel_enabled',${on}) ON CONFLICT (flag) DO UPDATE SET enabled=excluded.enabled`);
  kernelOn(false);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  app.use("/api", tripsExpansion);
  const server = app.listen(0, "127.0.0.1");
  try {
    const api = `http://127.0.0.1:${await listen(server)}/api/trips`;
    let ready = false;
    for (let i = 0; i < 100 && !ready && gateway.exitCode === null; i++) {
      ready = await fetch(`${rest}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false);
      if (!ready) await new Promise((done) => setTimeout(done, 50));
    }
    assert.ok(ready, "Local database gateway is available");

    const call = async (person: string, method: string, path: string, body?: object) => {
      const r = await fetch(`${api}${path}`, { method, headers: { authorization: `Bearer ${person}`, "content-type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
      return { status: r.status, body: (r.status === 204 ? null : await r.json()) as Record<string, unknown> };
    };
    const issue = (actor: string, type: string, payload: object) => {
      const version = Number(scalar(`SELECT version FROM trips WHERE id='${trip}'`) ?? 0);
      const r = kernel(command({ actor_user_id: actor, trip_id: trip, type, payload,
        expected_trip_version: type === "ORGANIZER_HANDOVER" ? version : null }));
      assert.equal(r.ok, true, JSON.stringify(r));
    };
    const joined = (person: string) => scalar(`SELECT count(*) FROM trip_members WHERE trip_id='${trip}' AND user_id='${person}'`);
    const insert = (creator: string) => {
      const token = randomUUID();
      exec(`INSERT INTO trip_invite_links(trip_id,token,created_by) VALUES('${trip}','${token}','${creator}')`);
      return token;
    };
    const refusedLink = async (token: string, label: string) => {
      const preview = await call(who.stranger, "GET", `/invite-link/${token}/preview`);
      const accept = await call(who.stranger, "POST", `/invite-link/${token}/accept`);
      for (const answer of [preview, accept]) {
        assert.equal(answer.status, 403, `${label}: ${JSON.stringify(answer)}`);
        assert.deepEqual(answer.body, { error: "invite_unavailable", message: "This invite isn't available right now." });
      }
      assert.equal(joined(who.stranger), "0", label);
      assert.deepEqual(rows(`SELECT l.use_count, count(a.user_id)::int AS attempts FROM trip_invite_links l
        LEFT JOIN trip_invite_link_attempts a ON a.link_id=l.id WHERE l.token='${token}' GROUP BY 1`), [{ use_count: 0, attempts: 0 }], label);
    };

    issue(who.owner, "CREATE_TRIP", { title: "Private trip", destination_city: "Lisbon", visibility: "private" });
    exec(`INSERT INTO trip_members(trip_id,user_id,role,status) VALUES('${trip}','${who.successor}','member','accepted'),
      ('${trip}','${who.co_host}','co_host','accepted')`);
    const made = await call(who.owner, "POST", `/${trip}/invite-link`);
    assert.equal(made.status, 201, JSON.stringify(made));
    const token = String(made.body["token"]);

    // The public key and any signed-in person, straight at the table and the functions.
    const keys = [null, jwt({ role: "anon" }), ...[who.stranger, who.co_host, who.owner].map((sub) => jwt({ role: "authenticated", sub }))];
    for (const key of keys) {
      const headers: Record<string, string> = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
      for (const [method, path, body] of [
        ["GET", "/trip_invite_links?select=token"],
        ["GET", "/trip_members?select=invite_link:trip_invite_links(token)"],
        ["POST", "/trip_invite_links", { trip_id: trip, token: randomUUID(), created_by: who.stranger }],
        ["PATCH", `/trip_invite_links?trip_id=eq.${trip}`, { expires_at: null }],
        ["POST", "/rpc/claim_invite_link_slot_for_user", { p_link_id: made.body["id"], p_user_id: who.stranger }],
        ["POST", "/trips", { owner_id: who.successor, title: "Not mine", destination_city: "Lisbon" }],
      ] as Array<[string, string, object?]>) {
        const r = await fetch(`${rest}${path}`, { method, headers, body: body && JSON.stringify(body) });
        const answer = await r.text();
        assert.ok([401, 403].includes(r.status), `${method} ${path}: ${r.status} ${answer}`);
        assert.equal(answer.includes(token), false);
      }
    }

    const preview = await call(who.guest, "GET", `/invite-link/${token}/preview`);
    assert.deepEqual([preview.status, preview.body["tripTitle"]], [200, "Private trip"]);
    assert.equal((await call(who.guest, "POST", `/invite-link/${token}/accept`)).status, 201);
    assert.equal(joined(who.guest), "1");

    // Only the owner may make a link through the API, so only the owner's count.
    assert.equal((await call(who.co_host, "POST", `/${trip}/invite-link`)).status, 403);
    await refusedLink(insert(who.stranger), "stranger");
    await refusedLink(insert(who.co_host), "co-host");
    // Someone already on the trip gets the trip, not a refusal, and the link is not used.
    const planted = insert(who.stranger);
    for (const person of [who.guest, who.co_host, who.owner]) {
      const seen = await call(person, "GET", `/invite-link/${planted}/preview`);
      assert.deepEqual([seen.status, seen.body["alreadyMember"], seen.body["tripId"]], [200, true, trip]);
      assert.deepEqual(await call(person, "POST", `/invite-link/${planted}/accept`),
        { status: 200, body: { status: "already_member", tripId: trip, idempotent: true } });
    }
    await refusedLink(planted, "stranger, after people on the trip opened it");
    const early = insert(who.successor);
    await refusedLink(early, "member who becomes owner later");

    const offer = randomUUID();
    issue(who.owner, "ORGANIZER_HANDOVER", { action: "offer", offer, successor: who.successor });
    await refusedLink(insert(who.successor), "an offer is not a handover");
    issue(who.successor, "ORGANIZER_HANDOVER", { action: "accept", offer, successor: who.successor });
    assert.equal(scalar(`SELECT owner_id FROM trips WHERE id='${trip}'`), who.successor);

    assert.equal((await call(who.late_guest, "GET", `/invite-link/${token}/preview`)).status, 200);
    assert.equal((await call(who.late_guest, "POST", `/invite-link/${token}/accept`)).status, 201, "made before the handover");
    await refusedLink(insert(who.owner), "made by the former owner after the handover");

    kernelOn(true);
    const next = await call(who.successor, "POST", `/${trip}/invite-link`);
    assert.equal(next.status, 201, JSON.stringify(next));
    await refusedLink(insert(who.stranger), "stranger, kernel on");
    const accepted = await call(who.kernel_guest, "POST", `/invite-link/${String(next.body["token"])}/accept`);
    assert.equal(accepted.status, 201, JSON.stringify(accepted));

    // Back to the first owner: each person's links follow the time in which they owned the trip.
    const back = randomUUID();
    issue(who.successor, "ORGANIZER_HANDOVER", { action: "offer", offer: back, successor: who.owner });
    issue(who.owner, "ORGANIZER_HANDOVER", { action: "accept", offer: back, successor: who.owner });
    assert.equal((await call(who.stranger, "GET", `/invite-link/${String(next.body["token"])}/preview`)).status, 200);
    await refusedLink(early, "made before its creator ever owned the trip");

    // The owner's report and the routes give every link of this trip the same answer.
    const listed = exec(readFileSync(new URL("../../../sql/trip-invite-link-authority.sql", import.meta.url), "utf8"))
      .filter((line) => line.includes(trip)).map((line) => line.split("|")[0]).sort();
    const refusedIds: string[] = [];
    for (const row of rows<{ id: string; token: string }>(`SELECT id, token FROM trip_invite_links WHERE trip_id='${trip}'`)) {
      const { status } = await call(who.stranger, "GET", `/invite-link/${row.token}/preview`);
      assert.ok(status === 200 || status === 403, String(status));
      if (status === 403) refusedIds.push(row.id);
    }
    assert.equal(refusedIds.length, 6);
    assert.deepEqual(listed, refusedIds.sort());

    // 4396 goes live on a database that has these links. First what the owner's own revocation does.
    type Link = Record<string, unknown> & { id: string; token: string; revoked_at: string | null };
    const links = () => rows<Link>(`SELECT l.* FROM trip_invite_links l WHERE trip_id='${trip}' ORDER BY id`);
    const changed = (from: Link[], to: Link[]) => [...new Set(to.flatMap((l, i) => Object.keys(l).filter((k) => JSON.stringify(l[k]) !== JSON.stringify(from[i]![k]))))];
    const byHand = await call(who.owner, "POST", `/${trip}/invite-link`);
    let was = links();
    assert.equal((await call(who.owner, "DELETE", `/${trip}/invite-link/${byHand.body["id"]}`)).status, 204);
    assert.deepEqual(changed(was, links()), ["revoked_at"]);
    const answer = async (linkToken: string) => [await call(who.stranger, "GET", `/invite-link/${linkToken}/preview`), await call(who.stranger, "POST", `/invite-link/${linkToken}/accept`)];
    const revoked = await answer(String(byHand.body["token"]));
    assert.deepEqual(revoked, [0, 1].map(() => ({ status: 410, body: { error: "gone", message: "This invite link has been revoked" } })));

    const crew = `SELECT md5(string_agg(m::text,'' ORDER BY m::text)) FROM trip_members m WHERE trip_id='${trip}'`;
    const before = scalar(crew);
    // Somebody reserved a slot and never finished joining.
    assert.equal(scalar(`SELECT claim_invite_link_slot_for_user('${made.body["id"]}','${who.stranger}')`), "claimed");
    exec(`COMMENT ON TABLE trip_invite_links IS NULL`);
    was = links();
    const migration = readFileSync(new URL("../../migrations/4396_trip_invite_access.sql", import.meta.url), "utf8");
    exec(migration);
    assert.deepEqual(changed(was, links()), ["revoked_at"]);
    for (const on of [true, false]) {
      kernelOn(on);
      for (const link of links()) assert.deepEqual(await answer(link.token), revoked, `${link.id}, kernel ${on}`);
    }
    assert.equal(scalar(crew), before, "people who joined stay, and nobody new joined");
    const list = (await call(who.owner, "GET", `/${trip}/invite-links`)).body as unknown as Array<Record<string, unknown>>;
    assert.equal(list.length, links().length);
    assert.ok(list.every((l) => l["isRevoked"] === true && l["isActive"] === false && l["revokedAt"]), JSON.stringify(list));
    assert.ok((list.find((l) => l["id"] === made.body["id"])!["joiners"] as unknown[]).length > 0, "the list still shows who joined");

    // The owner makes a new one, and it outlives a second install.
    const fresh = await call(who.owner, "POST", `/${trip}/invite-link`);
    assert.equal(fresh.status, 201);
    exec(migration);
    assert.equal((await call(who.new_guest, "GET", `/invite-link/${String(fresh.body["token"])}/preview`)).status, 200);
    assert.equal((await call(who.new_guest, "POST", `/invite-link/${String(fresh.body["token"])}/accept`)).status, 201);
    assert.deepEqual(await answer(token), revoked);
  } finally {
    server.close(); server.closeAllConnections();
    gateway.kill("SIGKILL"); await ended; // PostgREST does not always end on SIGTERM, and it keeps nothing
    _setTestClient(null, false);
  }
}));
