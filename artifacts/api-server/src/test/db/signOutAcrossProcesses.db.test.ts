/**
 * signOutAcrossProcesses: a sign-in that ends in one API process, seen by another one with the same database.
 *
 * Each API process remembers a verified sign-in, and nothing tells it what another one did. The promise
 * (lib/hotPathCache.ts, THE CROSS-INSTANCE BOUND, and owner decision D32-1):
 *   the process that revoked        refuses on the next request.
 *   any other process               refuses an ordinary route within 30 seconds, and a sensitive route
 *                                   (lib/sensitiveRoutes.ts) and every DELETE at once.
 * The 30 seconds count from the revocation, also when a check of the other process was on its way at that moment.
 * For sign-out everywhere the app asks the sign-in service itself (its services/auth.ts, endSession), so that no API
 * process is told, and each of them is "any other process".
 *
 * Real: two operating-system processes, the mounted routes, supabase-js, the sign-in memory of each process, PostgREST
 * and the installed tables. auth.sessions decides whether a session is alive.
 * Synthetic: the HTTP face of the sign-in service (`signInService` below, on a loopback port, without signatures), and
 * the clock of each process, which moves only when a case says so.
 * An open message stream ends by its own check: telegraphStreamSessionWatch.test.ts.
 *
 * The personal notification routes (routes/notifications.ts) ask the sign-in service every time, so every process refuses
 * an ended sign-in there at once. An open notification stream asks again before it passes anything on: at the next event
 * of that person it is closed, and the event is not passed on. How long it stays open when nothing happens is not asked
 * here. Synthetic there: the parent carries the signed message by which one API process tells the others of a changed inbox.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { VERIFIED_TOKEN_MAX_TTL_MS } from "../../lib/hotPathCache.js";
import notifications from "../../routes/notifications.js";
import { checksumOf } from "../../../../../scripts/src/apply-migrations.ts";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { migration } from "./proposalFixtures.ts";
import { localGateway, stopped, type Gateway } from "./roamLocalGateway.ts";

const PROMISED_MS = 30_000;
/** Just inside the four seconds that a sign-in check may take (lib/signInCheckLimit.ts). */
const SLOW_MS = 3_900;
/** What another service of ours shows an API process when it hands over a new notice. Made up for this run. */
const INTERNAL = randomUUID();
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** An access token as the sign-in service makes them, without a real signature. */
const accessToken = (user: string, session: string) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: user, session_id: session, exp: Math.floor(Date.now() / 1000) + 3600 })}.unsigned`;
const claims = (header: string | undefined): { sub?: string; session_id?: string } => {
  try { return JSON.parse(Buffer.from(String(header).replace(/^Bearer /, "").split(".")[1]!, "base64url").toString("utf8")); } catch { return {}; }
};

/** What the API and the app ask of the sign-in service, answered from the database. Everything else is handed on to PostgREST. */
async function signInService(w: World, gateway: Gateway) {
  const asked: string[] = [];
  let held: { session: string; decided: () => void; until: Promise<void> } | null = null;
  const server = http.createServer((req, res) => void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), url = new URL(req.url!, "http://127.0.0.1");
    const say = (status: number, value?: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(value === undefined ? undefined : JSON.stringify(value)); };
    if (!url.pathname.startsWith("/auth/v1/")) {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "content-length", "accept-encoding"].includes(k))) as Record<string, string>;
      const answer = await fetch(`${gateway.origin}${url.pathname}${url.search}`, { method: req.method, headers, redirect: "error", ...(body.length ? { body } : {}) });
      const type = answer.headers.get("content-type"), range = answer.headers.get("content-range");
      res.writeHead(answer.status, { ...(type ? { "content-type": type } : {}), ...(range ? { "content-range": range } : {}) });
      res.end(Buffer.from(await answer.arrayBuffer()));
      return;
    }
    const user = async (id: string) => {
      const [row] = await w.root.all<{ id: string; app: unknown }>("SELECT id, coalesce(raw_app_meta_data,'{}'::jsonb) app FROM auth.users WHERE id=$1", [id]);
      return row && { id: row.id, aud: "authenticated", role: "authenticated", app_metadata: row.app, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
    };
    const admin = /^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    if (admin) {
      if (req.headers.authorization !== `Bearer ${gateway.service}`) return say(401, { error_code: "no_authorization", msg: "service key required" });
      if (req.method === "PUT") await w.root.all("UPDATE auth.users SET raw_app_meta_data=coalesce(raw_app_meta_data,'{}'::jsonb)||$2::jsonb WHERE id=$1", [admin, JSON.stringify(JSON.parse(body.toString()).app_metadata ?? {})]);
      return say(200, await user(admin));
    }
    const { sub, session_id } = claims(req.headers.authorization);
    const alive = sub && session_id && await w.root.one<number>("SELECT count(*)::int FROM auth.sessions WHERE id=$1 AND user_id=$2", [session_id, sub]);
    if (url.pathname === "/auth/v1/user" && req.method === "GET") asked.push(session_id!);
    if (held && held.session === session_id) { const slow = held; held = null; const known = await user(sub!); slow.decided(); await slow.until; return alive ? say(200, known) : say(403, { code: 403, error_code: "session_not_found", msg: "held" }); }
    if (!alive) return say(403, { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" });
    if (url.pathname === "/auth/v1/user" && req.method === "GET") return say(200, await user(sub));
    if (url.pathname === "/auth/v1/logout" && req.method === "POST") {
      const scope = url.searchParams.get("scope");
      assert.ok(scope === "global" || scope === "local");
      await w.root.all("DELETE FROM auth.sessions WHERE user_id=$1 AND ($2 OR id=$3)", [sub, scope === "global", session_id]);
      return say(204);
    }
    return say(404, { msg: `not a request of this suite: ${req.method} ${url.pathname}` });
  })().catch((err) => { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ msg: String(err) })); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, /** The sessions it was asked about, in order. */ asked,
    /** The next question about this session is decided at once, and answered only on `arrive`. */
    holdNext(session: string) {
      let decided!: () => void, arrive!: () => void;
      const known = new Promise<void>((r) => { decided = r; });
      held = { session, decided, until: new Promise<void>((r) => { arrive = r; }) };
      return { known, arrive };
    },
    /** The app's own sign-out of one phone. No API process is told. */
    signOut: async (token: string) => assert.equal((await fetch(`${origin}/auth/v1/logout?scope=local`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status, 204),
    /** The app's own sign-out everywhere. */
    signOutEverywhere: async (token: string) => assert.equal((await fetch(`${origin}/auth/v1/logout?scope=global`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status, 204),
    stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

async function apiProcess(origin: string, service: string, inbox = false) {
  const child: ChildProcess = fork(fileURLToPath(new URL("./signOutApiProcess.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], NODE_ENV: "test", LOG_LEVEL: "silent", INTERNAL_API_SECRET: INTERNAL },
  });
  child.send({ origin, service, inbox });
  const said = async () => {
    const ended = new AbortController();
    try {
      return (await Promise.race([once(child, "message", { signal: ended.signal }), once(child, "exit", { signal: ended.signal }).then(() => assert.fail("the API process ended"))]))[0] as { port?: number };
    } finally { ended.abort(); }
  };
  const { port } = await said();
  return {
    pid: child.pid!, child, base: `http://127.0.0.1:${port}/api`,
    async later(ms: number) { const heard = said(); child.send({ advanceMs: ms }); await heard; },
    async ask(token: string, method: string, path: string, body?: unknown) {
      const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, body: await res.json().catch(() => null) as any };
    },
    stop: () => stopped(child, "SIGKILL"),
  };
}
type Api = Awaited<ReturnType<typeof apiProcess>>;

/** The status of an answer. Its body is left unread: an open stream has no end to read to. */
async function statusOf(api: Api, token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${api.base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  await res.body?.cancel();
  return res.status;
}

type Told = [event: string, data: unknown];
/** An open notification stream: what it was told, in order, and whether the server has closed it. */
async function notificationStream(api: Api, token: string) {
  const left = new AbortController();
  const res = await fetch(`${api.base}/me/notifications/stream`, { headers: { Authorization: `Bearer ${token}` }, signal: left.signal });
  assert.equal(res.status, 200);
  const stream = { api, told: [] as Told[], closed: false, leave: () => left.abort(),
    async until(done: () => boolean, what: string) {
      for (let n = 0; !done(); n++) {
        assert.ok(n < 1500, `${what}; it was told ${JSON.stringify(stream.told)}, closed: ${stream.closed}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    } };
  void (async () => {
    let text = "";
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      const frames = (text + chunk).split("\n\n");
      text = frames.pop()!;
      for (const frame of frames.filter((f) => f !== ": ping")) {
        const said = /^event: (.+)\ndata: (.+)$/.exec(frame);
        stream.told.push(said ? [said[1]!, JSON.parse(said[2]!)] : ["not an event", frame]);
      }
    }
    stream.closed = true;
  })().catch((err) => { if (!left.signal.aborted) stream.told.push(["broken off", String(err)]); });
  return stream;
}
type Stream = Awaited<ReturnType<typeof notificationStream>>;

/** An ordinary route: it may answer from what the process remembers. */
const ordinary = async (api: Api, token: string) => (await api.ask(token, "GET", "/me/requests/count")).status;
/** A sensitive route: 400 for a body without a platform, once the person was let in. It changes nothing. */
const sensitive = async (api: Api, token: string) => (await api.ask(token, "POST", "/me/crypto-devices", {})).status;
/** Every DELETE counts as sensitive. This one names a device that does not exist. */
const removal = async (api: Api, token: string) => (await api.ask(token, "DELETE", `/me/crypto-devices/${randomUUID()}`)).status;

describe("a sign-in that ended in one API process is refused by the other", { skip: !HAVE_DB }, () => {
  let w: World, gateway: Gateway, signIn: Awaited<ReturnType<typeof signInService>>, one: Api, two: Api;
  before(async () => {
    w = await bookingOwnerWorld("sign_out");
    gateway = await localGateway(w.url);
    signIn = await signInService(w, gateway);
    [one, two] = await Promise.all([apiProcess(signIn.origin, gateway.service), apiProcess(signIn.origin, gateway.service)]);
    assert.notEqual(one.pid, two.pid);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await one?.stop(); await two?.stop(); await signIn?.stop(); await gateway?.stop(); await w?.close(); });

  /** One person with two signed-in phones. */
  async function phones() {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all("INSERT INTO public.profiles(id,handle,name,date_of_birth) VALUES ($1,$2,'Ana','1990-01-01') ON CONFLICT(id) DO UPDATE SET date_of_birth=excluded.date_of_birth", [id, `ana_${id.slice(0, 8)}`]);
    const phone = async () => {
      const session = randomUUID();
      await w.root.all("INSERT INTO auth.sessions(id,user_id) VALUES ($1,$2)", [session, id]);
      const device = await w.root.one<string>("INSERT INTO public.devices(user_id,platform,auth_session_id) VALUES ($1,'ios',$2) RETURNING id", [id, session]);
      return { session, device, token: accessToken(id, session) };
    };
    return { a: await phone(), b: await phone() };
  }
  type Phone = Awaited<ReturnType<typeof phones>>["a"];
  /** Let in by this process, which remembers it: the second answer asked nobody. */
  async function remembered(api: Api, phone: Phone) {
    assert.equal(await ordinary(api, phone.token), 200);
    const before = signIn.asked.length;
    assert.equal(await ordinary(api, phone.token), 200);
    assert.equal(signIn.asked.length, before, "the second request was answered from memory");
  }
  /** The other process, whose last check was answered at once, lets the phone in for the promised time and not a millisecond longer. */
  async function refusedInTime(api: Api, phone: Phone) {
    await api.later(PROMISED_MS - 1);
    assert.equal(await ordinary(api, phone.token), 200, "remembered until the promised time is over");
    await api.later(1);
    assert.equal(await ordinary(api, phone.token), 401, "refused once the promised time is over");
    assert.equal(await ordinary(api, phone.token), 401, "and it stays refused");
  }
  const alive = (phone: Phone) => w.root.one<number>("SELECT count(*)::int FROM auth.sessions WHERE id=$1", [phone.session]);

  it("the promised time is the one the code keeps", () => assert.equal(VERIFIED_TOKEN_MAX_TTL_MS, PROMISED_MS));

  it("a phone revoked through one process: refused there at once, and by the other within 30 seconds; the other phone stays signed in", async () => {
    const { a, b } = await phones();
    for (const api of [one, two]) for (const phone of [a, b]) await remembered(api, phone);

    const revoked = await one.ask(b.token, "DELETE", `/me/crypto-devices/${a.device}`);
    assert.deepEqual([revoked.status, revoked.body?.ok, revoked.body?.revocation?.steps?.auth_session], [200, true, "done"], JSON.stringify(revoked.body));
    const refused = await one.ask(a.token, "GET", "/me/requests/count");
    assert.deepEqual([refused.status, refused.body?.error, refused.body?.message], [401, "unauthenticated", "This device has been signed out"]);
    assert.deepEqual([await alive(a), await alive(b)], [0, 1], "the first refused call ended the session, so phone A cannot renew its sign-in either");
    await refusedInTime(two, a);
    for (const api of [one, two]) assert.deepEqual([await ordinary(api, b.token), await sensitive(api, b.token)], [200, 400]);
  });

  it("a phone revoked while the other process waits for the answer about it is refused there within 30 seconds of the revocation too", async () => {
    const { a, b } = await phones();
    const slow = signIn.holdNext(a.session);
    const asking = ordinary(two, a.token);
    await slow.known; // the service said "signed in"; the answer is on its way
    assert.equal((await one.ask(b.token, "DELETE", `/me/crypto-devices/${a.device}`)).status, 200);
    await two.later(SLOW_MS);
    slow.arrive();
    assert.equal(await asking, 200, "the check began before the revocation");
    await two.later(PROMISED_MS - SLOW_MS - 1);
    assert.equal(await ordinary(two, a.token), 200, "remembered until the promised time is over");
    await two.later(1);
    assert.equal(await ordinary(two, a.token), 401, "30 seconds after the revocation, not after the answer arrived");
  });

  it("a phone revoked through one process: the other refuses a sensitive route and a DELETE at once, and then everything", async () => {
    for (const ask of [sensitive, removal]) {
      const { a, b } = await phones();
      await remembered(two, a);
      assert.equal(await ask(two, a.token), ask === sensitive ? 400 : 200, "let in before the revocation");
      await remembered(two, a);
      assert.equal((await one.ask(b.token, "DELETE", `/me/crypto-devices/${a.device}`)).status, 200);
      assert.equal(await ordinary(two, a.token), 200, "still remembered: the refusal below is no luck");
      assert.equal(await ask(two, a.token), 401);
      assert.equal(await ordinary(two, a.token), 401, "what was refused once is not remembered any more");
    }
  });

  it("a phone that signs itself out through one process is refused by the other in the same time", async () => {
    const own = await phones();
    for (const api of [one, two]) await remembered(api, own.a);
    assert.equal((await one.ask(own.a.token, "DELETE", `/me/crypto-devices/${own.a.device}`)).status, 200);
    assert.deepEqual([await ordinary(one, own.a.token), await alive(own.a), await alive(own.b)], [401, 0, 1]);
    await refusedInTime(two, own.a);

    const again = await phones();
    await remembered(two, again.a);
    assert.equal((await one.ask(again.a.token, "DELETE", `/me/crypto-devices/${again.a.device}`)).status, 200);
    assert.deepEqual([await sensitive(two, again.a.token), await ordinary(two, again.a.token)], [401, 401]);
  });

  it("sign-out everywhere ends every phone on every process: ordinary routes within 30 seconds, sensitive ones at once", async () => {
    const slow = await phones();
    for (const api of [one, two]) for (const phone of [slow.a, slow.b]) await remembered(api, phone);
    await signIn.signOutEverywhere(slow.a.token);
    assert.deepEqual([await alive(slow.a), await alive(slow.b)], [0, 0]);
    for (const api of [one, two]) {
      await api.later(PROMISED_MS - 1);
      for (const phone of [slow.a, slow.b]) assert.equal(await ordinary(api, phone.token), 200);
      await api.later(1);
      for (const phone of [slow.a, slow.b]) assert.equal(await ordinary(api, phone.token), 401);
    }

    const { a, b } = await phones();
    for (const api of [one, two]) for (const phone of [a, b]) await remembered(api, phone);
    await signIn.signOutEverywhere(a.token);
    for (const api of [one, two]) {
      assert.deepEqual([await ordinary(api, a.token), await ordinary(api, b.token)], [200, 200], "still remembered");
      assert.deepEqual([await sensitive(api, a.token), await removal(api, b.token)], [401, 401]);
      assert.deepEqual([await ordinary(api, a.token), await ordinary(api, b.token)], [401, 401]);
    }
  });

  describe("personal notifications, with an open stream on each process", () => {
    let here: Api, there: Api;
    const open: Stream[] = [];
    before(async () => {
      // A new notice is written only where the ledger has both migrations of its writer. The local replay keeps no ledger.
      for (const [file, n] of [["4362_notification_atomic_delivery.sql", 4362], ["4387_notification_cutover.sql", 4387]] as const) {
        await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum", [file, checksumOf(migration(n))]);
      }
      [here, there] = await Promise.all([apiProcess(signIn.origin, gateway.service, true), apiProcess(signIn.origin, gateway.service, true)]);
      for (const [from, to] of [[here, there], [there, here]] as const) from.child.on("message", (m: { inbox?: unknown }) => { if (m.inbox) to.child.send(m); });
    });
    afterEach(() => { for (const stream of open.splice(0)) stream.leave(); });
    after(async () => { await here?.stop(); await there?.stop(); });

    const personOf = (phone: Phone) => claims(`Bearer ${phone.token}`).sub!;
    const noticesFor = async (person: string, count: number) => (await w.root.all<{ id: string }>(`INSERT INTO public.notifications(user_id,category,event_type,title,body)
      SELECT $1,'trips','trip.plan_updated','Plan '||n,'Changed' FROM generate_series(1,$2::int) n RETURNING id`, [person, count])).map((r) => r.id);

    /** What each personal route answers a phone that is let in. */
    const ROUTES: ReadonlyArray<[method: string, path: string, letIn: number, body?: unknown]> = [
      ["GET", "/me/notifications", 200], ["GET", "/me/notifications/unread-count", 200], ["GET", "/me/notifications/stream", 200],
      ["POST", "/me/notifications/:id/read", 200], ["POST", "/me/notifications/:id/dismiss", 200], ["POST", "/me/notifications/read-all", 200],
      ["GET", "/me/notification-preferences", 200], ["PUT", "/me/notification-preferences", 200, { digestsEnabled: false }],
      ["POST", "/me/devices", 201, { pushToken: "synthetic-push-address", platform: "fcm" }], ["DELETE", "/me/devices/:id", 200],
    ];
    it("the routes asked here are all personal routes of routes/notifications.ts", () => {
      const mounted = notifications.stack.flatMap(({ route }) => route?.path.startsWith("/me/") ? [`${route.stack[0]!.method.toUpperCase()} ${route.path}`] : []);
      assert.deepEqual(ROUTES.map(([method, path]) => `${method} ${path}`).sort(), mounted.sort());
    });

    it("each of them refuses a phone that signed out at once, on both processes, though both still remember it; the other phone is let in", async () => {
      for (const [method, path, letIn, body] of ROUTES) {
        const { a, b } = await phones(), person = personOf(a), [notice] = await noticesFor(person, 1);
        const registration = await w.root.one<string>("INSERT INTO public.notification_devices(user_id,push_token,platform) VALUES ($1,$2,'fcm') RETURNING id", [person, `synthetic-${person}`]);
        const ask = (api: Api, phone: Phone) => statusOf(api, phone.token, method, path.replace(":id", path.includes("/devices/") ? registration : notice!), body);
        const stored = () => Promise.all(["notifications", "notification_devices", "notification_preferences"].map((t) => w.root.all(`SELECT to_jsonb(t) AS stored FROM public.${t} t WHERE user_id=$1`, [person])));
        for (const api of [here, there]) for (const phone of [a, b]) await remembered(api, phone);
        const before = await stored();
        await signIn.signOut(a.token);
        for (const api of [here, there]) {
          assert.equal(await ordinary(api, a.token), 200, "still remembered: the refusal below is no luck");
          assert.equal(await ask(api, a), 401, `${method} ${path}`);
        }
        assert.deepEqual(await stored(), before, `${method} ${path}: a refused phone changes nothing`);
        for (const api of [here, there]) assert.equal(await ask(api, b), letIn, `${method} ${path}`);
      }
    });

    /** What a closed stream says last. The app then stops at once; without it, the app asks once more and is refused. */
    const REFUSAL: Told = ["access.revoked", { type: "access.revoked", status: 401, error: "unauthenticated", reason: null, message: "Please sign in again." }];
    for (const [how, saysWhy, end] of [
      ["is revoked by the other one through one process", true, async (a: Phone, b: Phone) => assert.equal((await here.ask(b.token, "DELETE", `/me/crypto-devices/${a.device}`)).body?.ok, true)],
      ["signs out, and no process is told", false, (a: Phone) => signIn.signOut(a.token)],
    ] as const) it(`a phone that ${how}: the next event closes its streams on both processes and is kept from it; the streams of the other phone are told everything, in order`, async () => {
      const { a, b } = await phones(), person = personOf(a), unread = await noticesFor(person, 12);
      let left = unread.length;
      /** What a stream on each process has to have been told by now. */
      const due = new Map<Api, Told[]>([[here, []], [there, []]]);
      const other = (api: Api) => api === here ? there : here;
      const streams = async (phone: Phone) => { const both = [await notificationStream(here, phone.token), await notificationStream(there, phone.token)]; open.push(...both); return both; };
      const ofA = await streams(a), ofB = await streams(b);
      const told = async (...those: Stream[]) => {
        for (const s of those) { const want = due.get(s.api)!; await s.until(() => s.told.length >= want.length, `${want.length} events are due`); assert.deepEqual([s.told, s.closed], [want, false]); }
      };
      /** Phone B reads the next notice through this process. The number left goes to the streams of this process only. */
      const read = async (api: Api) => {
        const id = unread.shift()!;
        assert.equal(await statusOf(api, b.token, "POST", `/me/notifications/${id}/read`), 200);
        due.get(api)!.push(["notification.read", { id }], ["unread_count.updated", { unreadCount: --left }]);
        due.get(other(api))!.push(["notification.read", { id }]);
      };
      /** A new notice for this person comes in through this process. The others hear only that the inbox changed. */
      const arrives = async (api: Api) => {
        const title = "Only for a phone that is signed in";
        const sent = await fetch(`${api.base}/internal/notifications/send`, { method: "POST", headers: { "x-internal-secret": INTERNAL, "Content-Type": "application/json" },
          body: JSON.stringify({ userId: person, eventType: "trip.plan_updated", title, body: "Dinner is at nine" }) });
        assert.equal(sent.status, 201);
        const { id, category, eventType, priority, body, actionUrl, createdAt, expiresAt } = (await sent.json() as any).notification;
        left += 1;
        due.get(api)!.push(["notification.created", { id, category, eventType, priority, title, body, actionUrl, createdAt, expiresAt }]);
        due.get(other(api))!.push(["inbox.invalidated", {}]);
      };
      for (const api of [here, there]) { await read(api); await told(...ofA, ...ofB); }

      await end(a, b);
      const last = new Map([...due].map(([api, events]) => [api, [...events]]));
      await arrives(here);
      const nothingMore = () => {
        for (const s of ofA) {
          const want = last.get(s.api)!;
          assert.deepEqual(s.told, saysWhy || s.told.length > want.length ? [...want, REFUSAL] : want);
        }
      };
      for (const s of ofA) await s.until(() => s.closed, "an ended sign-in keeps no stream");
      nothingMore();
      await told(...ofB);

      for (const api of [there, here, here, there]) { await read(api); await told(...ofB); }
      // One stream still waits for the answer about its sign-in while the next events come in: it tells them later, in order.
      // The number left is asked for on the side, so that here its place between two other events is open.
      const numberless = (events: Told[]) => events.filter(([event]) => event !== "unread_count.updated");
      for (const api of [here, there]) {
        const slow = signIn.holdNext(b.session);
        await arrives(api);
        await slow.known;
        for (let n = 0; n < 3; n++) await read(api);
        slow.arrive();
        for (const s of ofB) {
          const want = due.get(s.api)!;
          await s.until(() => s.told.length >= want.length, `${want.length} events are due`);
          assert.deepEqual([numberless(s.told), s.told.length, s.closed], [numberless(want), want.length, false]);
        }
      }
      assert.deepEqual(unread, []);
      nothingMore();
      for (const api of [here, there]) assert.deepEqual([await statusOf(api, a.token, "GET", "/me/notifications/stream"), await statusOf(api, b.token, "GET", "/me/notifications/stream")], [401, 200]);
    });
  });
});
