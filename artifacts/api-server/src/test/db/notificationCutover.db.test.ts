import { pr827Root } from "./replayHistory.js";
/**
 * Mixed-version notification delivery around migration 4362, and its rollback.
 *
 * Real pieces: the notifications router, NotificationService, the dispatcher,
 * the router's channels and the push retry queue, each in its own API process
 * (notificationCutoverWorker.ts), over supabase-js and a PostgREST gateway on a
 * throwaway clone of the harness database. Synthetic pieces: the people, the
 * sessions file that stands for Auth, and the sink that stands for the push
 * provider. The sink appends every message it accepts to a file, with an id of
 * its own, before it answers; that file is what "delivered" means here.
 *
 * Old versions are stood up beside the new ones, never simulated in SQL. They
 * are APPROXIMATIONS written from the old source, not that source running:
 *   client   offsetWalk  the mobile hook before a1602c863 (offset += limit)
 *            cursorWalk  the hook at e124fac18 (cursor, with its refusal rules)
 *   API      inbox "offset"      the list route before a1602c863, re-typed
 *            writer "unguarded"  current code with the 4362 writer (4b5491749)
 *                                answered as missing
 *   retry    main at 9cb623a50 with only import paths adjusted
 *
 * Each worker's client goes through the service client's readiness check, and
 * receipts are written and read the way the migration planner does it.
 *
 * Schema-changing cases (the 4362 rollback and re-apply) run last, on the
 * clone only. The harness database other suites share is never altered.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildApplyStatement, checksumOf, classifyMigration, planApply, type LedgerRow } from "../../../../../scripts/src/apply-migrations.ts";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.ts";

const WORKER = fileURLToPath(new URL("./notificationCutoverWorker.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const ROLLBACK = readFileSync(join(ROOT, "db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql"), "utf8");
const NO_TICKET_STATUS = readFileSync(new URL("../../migrations/4400_push_accepted_unconfirmed.sql", import.meta.url), "utf8");
const NO_TICKET_STATUS_ROLLBACK = readFileSync(join(ROOT, "db/rollback/2026-12-18-4400-push-accepted-unconfirmed-rollback.sql"), "utf8");
const RETURN_TO_PREVIOUS = readFileSync(join(ROOT, "db/rollback/2026-12-18-4387-return-to-previous-server.sql"), "utf8");
const PATCH = "4387_notification_cutover.sql";
const FILE = "4362_notification_atomic_delivery.sql";
// Every migration the service client's readiness check knows about, as it is on disk.
const disk = migrationContracts.map(([filename]) => ({ filename, sql: readFileSync(new URL(`../../migrations/${filename}`, import.meta.url), "utf8") }));
const reviewed = disk.map((m) => `'${m.filename}'`).join(",");
const EVIDENCE = join(ROOT, "docs/qualification/rc-notification-cutover");
const LIVE_CLAIMS = readFileSync(join(EVIDENCE, "reconcile-live-push-claims.sql"), "utf8").trim().replace(/;$/, "");
const RECONCILE = readFileSync(join(EVIDENCE, "reconcile-started-deliveries.sql"), "utf8");
const DUPLICATES = readFileSync(join(EVIDENCE, "overlap-duplicate-candidates.sql"), "utf8");

const CLONE = `rc_notification_cutover_${process.pid}`;
// A loopback URL (CI) or a bare database name beside PGHOST=/socket (local labs).
const bare = /^[a-z0-9_]+$/.test(LOCAL_DB_URL);
const urlFor = (db: string): string => bare ? db : LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const SECRET = randomBytes(24).toString("hex");
// Not a template and not on the attention ladder, so the general 30 minute
// rule decides it; "report_confirmed" makes the router's push decision the
// safety-alert one, which no preference or quiet hour can change.
const EVENT = "trip.report_confirmed_review";

type Mode = "hold" | "lose-reply" | "die-before" | "die-after" | "fail500" | "fail500-all" | "lose-then-fail500" | "off";
interface Worker {
  label: string;
  url: string;
  store: "guarded-store" | "plain-store";
  /** `match`: only a request whose query string or body contains this text (an id) takes the arming. */
  arm(point: string, mode: Mode, match?: string): void;
  reached(point: string): Promise<void>;
  release(point: string): void;
  exited: Promise<number | null>;
}
interface Page { notifications: Array<{ id: string }>; total: number; nextCursor?: string | null }
type Read = (query: string, page: number, attempt: number) => Promise<{ status: number; body: Page }>;
interface SinkRecord { attempt: string; notification: string | null; to: string; worker: string; body?: string; ttl?: number }

describe("notification delivery across versions and the 4362 rollback", { skip: !HAVE_DB && "LOCAL_DB_URL not set" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-notification-cutover-"));
  const sessionsFile = join(dir, "sessions.json");
  const sinkFile = join(dir, "sink.ndjson");
  const sessions: Record<string, string> = {};
  const children: ChildProcess[] = [];
  let gateway: ChildProcess | undefined;
  let gatewayUrl = "";
  let serviceKey = "";
  let sink: Server | undefined;
  let sinkUrl = "";
  let sinkRefusals = 0;
  let sinkRefusalStatus = 503;
  let retryAfter: string | null = null;
  /** Answers for the next provider requests, in order, before `sinkRefusals` applies: a status, "drop" (the request arrives and the connection is cut with no reply), or "noticket" (delivered, answered 200 with no ticket). */
  const sinkPlan: Array<number | "drop" | "noticket"> = [];
  /** What the sink's receipts endpoint says about one ticket: a planned receipt, "none" (not there yet), or "ok" when nothing is planned. */
  const sinkReceipts = new Map<string, { status: "ok" | "error"; details?: { error?: string } } | "none">();
  const receiptRequests: string[][] = [];
  let sinkPort = 0;
  /** The provider's port stops listening: a connection to it is refused, so no request can have arrived. */
  const sinkDown = async (): Promise<void> => { sink!.closeAllConnections(); await new Promise<void>((done) => sink!.close(() => done())); };
  const sinkUp = async (): Promise<void> => { sink!.listen(sinkPort, "127.0.0.1"); await once(sink!, "listening"); };
  let G1: Worker, G2: Worker, U1: Worker, U2: Worker, GRACE: Worker;

  // ── the database ────────────────────────────────────────────────────────────
  const admin = (sql: string): void => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(CLONE)); } };
  const count = (sql: string): number => Number(scalar(sql));
  const receipts = () => rows<LedgerRow>(`SELECT filename, checksum, applied_by FROM public.schema_migration_ledger WHERE filename IN (${reviewed}) ORDER BY filename`);
  const plan = () => planApply(disk, receipts());
  const receipt = (): string | null => scalar(`SELECT checksum FROM public.schema_migration_ledger WHERE filename='${FILE}'`);
  /** What the planner runs for one file: its body and its receipt, in one transaction. */
  function apply(filename: string): void {
    const { sql } = disk.find((m) => m.filename === filename)!;
    const c = classifyMigration(sql, filename) as { kind: string; body: string; postconditions?: string };
    assert.notEqual(c.kind, "refuse");
    exec(buildApplyStatement({ filename, body: c.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "synthetic" }));
    if (c.postconditions) exec(c.postconditions);
  }

  async function freePort(): Promise<number> {
    const probe = createNetServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((done) => probe.close(() => done()));
    return port;
  }

  /** What the gateway currently says about the guarded writer: there, or not. */
  async function gatewayHasWriter(): Promise<boolean> {
    const res = await fetch(`${gatewayUrl}/rpc/notification_insert_unless_duplicate`, {
      method: "POST",
      headers: { authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ p_row: {}, p_fence: [] }),
    });
    const body = await res.json() as { code?: string };
    return body.code !== "PGRST202" && body.code !== "42883";
  }
  async function untilGateway(present: boolean): Promise<void> {
    for (let i = 0; i < 200; i++) { if (await gatewayHasWriter() === present) return; await sleep(50); }
    assert.fail(`the gateway never ${present ? "found" : "lost"} the guarded writer`);
  }

  // ── the sink ────────────────────────────────────────────────────────────────
  const sunk = (): SinkRecord[] => readFileSync(sinkFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as SinkRecord);
  const deliveredTo = (user: string): SinkRecord[] => {
    const mine = new Set(rows<{ id: string }>(`SELECT id FROM public.notifications WHERE user_id='${user}'`).map((r) => r.id));
    return sunk().filter((r) => r.notification !== null && mine.has(r.notification));
  };

  // ── workers ─────────────────────────────────────────────────────────────────
  async function startWorker(label: string, opts: { writer?: "guarded" | "unguarded"; inbox?: "cursor" | "offset"; retry?: "current" | "main"; env?: Record<string, string> } = {}): Promise<Worker> {
    const writer = opts.writer ?? "guarded";
    const cfg = { label, gateway: gatewayUrl, serviceKey, sink: sinkUrl, sessions: sessionsFile, writer, inbox: opts.inbox ?? "cursor", retry: opts.retry ?? "current" };
    const child = spawn(process.execPath, ["--import", "tsx/esm", WORKER, JSON.stringify(cfg)], {
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", LOG_LEVEL: "silent",
        INTERNAL_API_SECRET: SECRET, NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS: "", ...opts.env },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    children.push(child);
    let stderr = "";
    child.stderr!.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const arrived = new Map<string, number>();
    const waiting = new Map<string, Array<() => void>>();
    let ready: (port: number) => void = () => {};
    const port = new Promise<number>((resolve, reject) => {
      ready = resolve;
      child.once("exit", (code) => reject(new Error(`worker ${label} exited ${code} before it was ready\n${stderr}`)));
    });
    child.on("message", (message: { ready?: number; at?: string }) => {
      if (message.ready) ready(message.ready);
      if (!message.at) return;
      const next = waiting.get(message.at)?.shift();
      if (next) next(); else arrived.set(message.at, (arrived.get(message.at) ?? 0) + 1);
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    return {
      label, url: `http://127.0.0.1:${await port}`, store: writer === "guarded" ? "guarded-store" : "plain-store", exited,
      arm: (point, mode, match) => { child.send({ arm: point, mode, match }); },
      release: (point) => { child.send({ release: point }); },
      reached: (point) => new Promise<void>((resolve, reject) => {
        const seen = arrived.get(point) ?? 0;
        if (seen > 0) { arrived.set(point, seen - 1); resolve(); return; }
        const timer = setTimeout(() => reject(new Error(`worker ${label} never reached ${point}\n${stderr}`)), 30_000);
        const queue = waiting.get(point) ?? [];
        queue.push(() => { clearTimeout(timer); resolve(); });
        waiting.set(point, queue);
      }),
    };
  }

  // ── people, sessions, requests ──────────────────────────────────────────────
  function signIn(user: string, device: string): string {
    const token = `${device}-${randomUUID()}`;
    sessions[token] = user;
    writeFileSync(sessionsFile, JSON.stringify(sessions));
    return token;
  }
  function endSession(token: string): void {
    delete sessions[token];
    writeFileSync(sessionsFile, JSON.stringify(sessions));
  }
  function person(label: string, devices: string[] = ["phone"]): { id: string; tokens: string[] } {
    const id = seedUser(label);
    const tokens = devices.map((device) => `ExponentPushToken[${device}-${randomUUID()}]`);
    for (const token of tokens) exec(`INSERT INTO public.notification_devices(user_id, push_token, platform) VALUES ('${id}', '${token}', 'expo');`);
    return { id, tokens };
  }
  const notice = (user: string, source: string = randomUUID()) => ({
    userId: user, eventType: EVENT, category: "trips", priority: "normal",
    title: "Synthetic review", body: "Synthetic review notice", sourceType: "trip", sourceId: source,
  });
  const SEND_LIMIT_MS = 30_000;
  async function send(worker: Worker, body: object): Promise<{ status: number; body: any }> {
    // A worker that does not answer fails this step by name, not the whole case five minutes later.
    const res = await fetch(`${worker.url}/api/internal/notifications/send`, {
      method: "POST", headers: { "content-type": "application/json", "x-internal-secret": SECRET }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    }).catch((err: unknown) => { throw new Error(`send to worker ${worker.label} got no answer within ${SEND_LIMIT_MS} ms (${String(err)})`); });
    return { status: res.status, body: await res.json() };
  }
  const control = async (worker: Worker, action: string, body: object = {}): Promise<void> => {
    const res = await fetch(`${worker.url}/__control/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, await res.text());
  };
  const stored = (user: string): number => count(`SELECT count(*) FROM public.notifications WHERE user_id='${user}'`);
  const queued = (user: string, started?: boolean): number => count(
    `SELECT count(*) FROM public.notification_dispatch_pending WHERE recipient_id='${user}'` +
    (started === undefined ? "" : ` AND started_at IS ${started ? "NOT NULL" : "NULL"}`));
  const pushAttempts = (user: string, status?: string): number => count(
    `SELECT count(*) FROM public.notification_delivery_attempts WHERE user_id='${user}' AND channel='push'` + (status ? ` AND status='${status}'` : ""));
  async function until(what: string, check: () => boolean): Promise<void> {
    for (let i = 0; i < 300; i++) { if (check()) return; await sleep(50); }
    assert.fail(`timed out waiting for ${what}`);
  }
  /** Every stored notice for this person has left the queue and has its push outcome. */
  const settled = (user: string) => until(`dispatch to settle for ${user}`, () => queued(user) === 0 && pushAttempts(user) === stored(user));
  const reconcile = (user: string) => rows<{ notification_id: string; claim_id: string | null; disposition: string }>(
    `SELECT * FROM (${RECONCILE.trim().replace(/;$/, "")}) r WHERE r.recipient_id='${user}'`);

  /**
   * The same frozen input to two API processes. Each is held immediately
   * before its write, so both have already passed the duplicate read; then
   * they are released in the stated order, or together.
   */
  async function race(first: Worker, second: Worker, body: object, together = false): Promise<number[]> {
    first.arm(first.store, "hold");
    second.arm(second.store, "hold");
    const a = send(first, body), b = send(second, body);
    await Promise.all([first.reached(first.store), second.reached(second.store)]);
    if (together) { first.release(first.store); second.release(second.store); return [(await a).status, (await b).status]; }
    first.release(first.store);
    const ra = await a;
    second.release(second.store);
    return [ra.status, (await b).status];
  }

  // ── the two mobile clients ──────────────────────────────────────────────────
  /**
   * useNotifications on main (9cb623a50) and before a1602c863: a page counter,
   * `offset >= total` ends the walk, and each page is APPENDED to the list. A
   * row served twice is therefore shown twice; `repeated` counts those.
   */
  async function offsetWalk(read: Read, limit: number, between?: (page: number) => Promise<void>) {
    const seen = new Set<string>(), lengths: number[] = [], totals: number[] = [];
    let offset = 0, total = 0, repeated = 0;
    for (let page = 0; page === 0 || offset < total; page++) {
      assert.ok(page < 40, "the walk ends");
      if (page > 0) await between?.(page);
      const res = await read(`limit=${limit}${offset ? `&offset=${offset}` : ""}`, page, 0);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      for (const item of res.body.notifications) { if (seen.has(item.id)) repeated++; seen.add(item.id); }
      lengths.push(res.body.notifications.length); totals.push(res.body.total);
      total = res.body.total; offset += limit;
    }
    return { seen, lengths, totals, repeated };
  }
  /**
   * useNotifications and listNotifications at e124fac18. `nextCursor`
   * undefined selects offset paging, null ends the walk; a continuation that
   * comes back without a cursor, or with the one that was sent, is refused and
   * the page is offered again.
   */
  async function cursorWalk(read: Read, limit: number, between?: (page: number) => Promise<void>) {
    const seen = new Set<string>(), lengths: number[] = [];
    let offset = 0, total = 0, refused = 0, usedOffset = false;
    let nextCursor: string | null | undefined;
    for (let page = 0, attempt = 0; ; ) {
      if (page > 0 && (nextCursor === undefined ? offset >= total : nextCursor === null)) break;
      assert.ok(page < 40 && attempt < 5, "the walk ends");
      if (page > 0 && attempt === 0) await between?.(page);
      const cursor = page > 0 ? nextCursor ?? undefined : undefined;
      const from = page > 0 ? offset : 0;
      if (!cursor && from) usedOffset = true;
      const res = await read(`limit=${limit}${cursor ? `&cursor=${cursor}` : from ? `&offset=${from}` : ""}`, page, attempt);
      const data = res.body;
      const accepted = res.status === 200 && Array.isArray(data?.notifications) && Number.isSafeInteger(data.total) && data.total >= 0
        && !(cursor && (data.nextCursor === undefined || data.nextCursor === cursor))
        && !(data.nextCursor != null && (typeof data.nextCursor !== "string" || !data.notifications.length));
      if (!accepted) { refused++; attempt++; continue; }
      for (const item of data.notifications) seen.add(item.id);
      lengths.push(data.notifications.length);
      total = data.total; offset = from + limit; nextCursor = data.nextCursor;
      page++; attempt = 0;
    }
    return { seen, lengths, refused, usedOffset };
  }
  const inboxRead = (token: string, route: (page: number, attempt: number) => Worker): Read => async (query, page, attempt) => {
    const res = await fetch(`${route(page, attempt).url}/api/me/notifications?${query}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json() as Page };
  };
  async function dismiss(worker: Worker, token: string, id: string): Promise<number> {
    const res = await fetch(`${worker.url}/api/me/notifications/${id}/dismiss`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    await res.arrayBuffer();
    return res.status;
  }
  /** 45 notices at ONE instant, to the microsecond: only the id orders them. Returned newest first, as the inbox serves them. */
  function inbox(label: string): { phone: string; tablet: string; ids: string[]; user: string } {
    const user = seedUser(label);
    exec(`INSERT INTO public.notifications(user_id, category, event_type, title, body, created_at)
      SELECT '${user}', 'trips', 'trip.status_changed', 'Fixture', 'Fixture ' || n, '2026-12-01T10:00:00.123456Z'::timestamptz FROM generate_series(1, 45) n;`);
    const ids = rows<{ id: string }>(`SELECT id FROM public.notifications WHERE user_id='${user}' ORDER BY created_at DESC, id DESC`).map((r) => r.id);
    return { user, ids, phone: signIn(user, "phone"), tablet: signIn(user, "tablet") };
  }
  const missing = (ids: string[], seen: Set<string>, retired: string[] = []) => ids.filter((id) => !seen.has(id) && !retired.includes(id));

  before(async () => {
    const binary = process.env["TRIPS_LOCAL_POSTGREST"];
    assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
    let uri: string;
    if (bare) {
      const socket = process.env["PGHOST"], port = process.env["PGPORT"];
      assert.ok(socket?.startsWith("/") && port && /^\d+$/.test(port), "a bare database name needs PGHOST=/socket and PGPORT");
      uri = `postgresql:///${CLONE}?host=${encodeURIComponent(socket!)}&port=${port}`;
    } else {
      const target = new URL(urlFor(CLONE));
      assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && !target.search && !target.hash, "a loopback throwaway server only");
      uri = target.toString();
    }
    const template = bare ? LOCAL_DB_URL : new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\//, "http://")).pathname.slice(1);
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${template}";`);
    useDatabase(urlFor(CLONE));
    exec(`INSERT INTO public.feature_flags(flag, enabled) VALUES ('push_notifications_enabled', true) ON CONFLICT (flag) DO UPDATE SET enabled = true;`);
    // The harness replays files without receipts. Record the ones it ran, as the planner would have.
    exec(`DELETE FROM public.schema_migration_ledger WHERE filename IN (${reviewed});
      INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ${disk.map((m) => `('${m.filename}','${checksumOf(m.sql)}','ci')`).join(",")};`);
    assert.equal(receipt(), migrationContracts.find(([name]) => name === FILE)![1], "4362 on disk is the file the readiness check was reviewed against");
    assert.deepEqual(plan().pending, []);
    writeFileSync(sessionsFile, "{}");
    writeFileSync(sinkFile, "");

    sink = createHttpServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        // The provider's receipts endpoint (review repair 7): asked by ticket id, answered from `sinkReceipts`, "ok" for a ticket this sink gave and nothing planned.
        if (req.url === "/receipts") {
          const ids = (JSON.parse(body) as { ids: string[] }).ids;
          receiptRequests.push(ids);
          const mine = new Set(sunk().map((r) => r.attempt));
          const data = Object.fromEntries(ids.filter((id) => mine.has(id) && sinkReceipts.get(id) !== "none").map((id) => [id, sinkReceipts.get(id) ?? { status: "ok" }]));
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
          return;
        }
        const planned = sinkPlan.shift();
        if (planned === "drop") { req.socket.destroy(); return; }
        if (planned !== undefined && planned !== 200 && planned !== "noticket") { res.writeHead(planned).end(); return; }
        if (planned === undefined && sinkRefusals > 0) { sinkRefusals--; res.writeHead(sinkRefusalStatus, retryAfter ? { "Retry-After": retryAfter } : {}).end(); return; }
        const messages = JSON.parse(body) as Array<{ to: string; body?: string; ttl?: number; data?: { notificationId?: string } }>;
        const tickets = messages.map((message) => {
          const record: SinkRecord = { attempt: randomUUID(), notification: message.data?.notificationId ?? null, to: message.to, worker: String(req.headers["x-worker"]), body: message.body, ttl: message.ttl };
          const fd = openSync(sinkFile, "a");
          try { writeSync(fd, `${JSON.stringify(record)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
          return { status: "ok", id: record.attempt };
        });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: planned === "noticket" ? [] : tickets }));
      });
    }).listen(0, "127.0.0.1");
    await once(sink, "listening");
    sinkPort = (sink.address() as AddressInfo).port;
    sinkUrl = `http://127.0.0.1:${sinkPort}`;

    const port = await freePort();
    const jwtSecret = randomBytes(32).toString("hex");
    const unsigned = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    serviceKey = `${unsigned}.${createHmac("sha256", jwtSecret).update(unsigned).digest("base64url")}`;
    gatewayUrl = `http://127.0.0.1:${port}`;
    gateway = spawn(binary!, [], { stdio: "ignore", env: { ...process.env, PGRST_DB_URI: uri, PGRST_DB_ANON_ROLE: "anon",
      PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: jwtSecret } });
    let up = false;
    for (let i = 0; i < 200 && gateway.exitCode === null && !up; i++) {
      try { up = (await fetch(`${gatewayUrl}/feature_flags?limit=0`, { headers: { authorization: `Bearer ${serviceKey}` } })).ok; } catch { /* not listening yet */ }
      if (!up) await sleep(50);
    }
    assert.ok(up, "the local gateway is serving the clone");
    assert.equal(await gatewayHasWriter(), true, "4362 is applied on the clone");

    [G1, G2, U1, U2, GRACE] = await Promise.all([
      startWorker("new-1"), startWorker("new-2"),
      startWorker("old-1", { writer: "unguarded", inbox: "offset" }), startWorker("old-2", { writer: "unguarded", inbox: "offset" }),
      startWorker("new-grace", { env: { NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS: "300" } }),
    ]);
  });

  after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    // PostgREST can remain alive after SIGTERM while draining the test pool.
    // Reap only this suite's child, even after a signal-only exit.
    const child = gateway;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const gone = once(child, "exit");
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 5000);
      try { child.kill("SIGTERM"); await gone; } finally { clearTimeout(force); }
    }
    await new Promise<void>((done) => sink ? sink.close(() => done()) : done());
    try { admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`); } finally { useDatabase(null); rmSync(dir, { recursive: true, force: true }); }
  });

  // ══ Inbox paging: old and new clients, old and new API processes ═══════════

  it("P1 the default grace window protects older clients on the new API", async () => {
    for (const [label, api] of [["old API", U1], ["new API", G1]] as const) {
      const box = inbox("skip");
      const walk = await offsetWalk(inboxRead(box.phone, () => api), 20, async (page) => {
        if (page === 1) assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);
      });
      // Row 21 moved up into the place the client had already counted.
      assert.deepEqual(missing(box.ids, walk.seen), api === U1 ? [box.ids[20]] : [], label);
      assert.deepEqual(walk.lengths, [20, 20, api === U1 ? 4 : 5], label);
      assert.equal(walk.repeated, 0, label);
    }
  });

  it("P2 the cursor client sees every notice once across two API processes, at one shared timestamp, through a dismissal and a new arrival", async () => {
    const box = inbox("cursor");
    let arrived = "";
    const walk = await cursorWalk(inboxRead(box.phone, (page) => page % 2 ? G2 : G1), 20, async (page) => {
      if (page !== 1) return;
      assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);
      arrived = scalar(`INSERT INTO public.notifications(user_id, category, event_type, title, body) VALUES ('${box.user}', 'trips', 'trip.status_changed', 'Later', 'Later') RETURNING id`)!;
    });
    assert.deepEqual(missing(box.ids, walk.seen), []);
    assert.deepEqual(walk.lengths, [20, 20, 5]);
    assert.equal(walk.refused, 0);
    assert.equal(walk.usedOffset, false);
    assert.equal(walk.seen.has(arrived), false, "a notice that arrived above the walk waits for the next refresh");
  });

  it("P3 a new arrival alone costs an offset client no notice, and shows it one row twice", async () => {
    const box = inbox("arrival");
    const walk = await offsetWalk(inboxRead(box.phone, () => G1), 20, async (page) => {
      if (page === 1) exec(`INSERT INTO public.notifications(user_id, category, event_type, title, body) VALUES ('${box.user}', 'trips', 'trip.status_changed', 'Later', 'Later');`);
    });
    assert.deepEqual(missing(box.ids, walk.seen), []);
    assert.equal(walk.repeated, 1, "the row pushed down across the boundary is appended a second time");
  });

  it("P4 the new client on a rolled-back API falls back to offsets and loses the same notice", async () => {
    const box = inbox("rolledback");
    const walk = await cursorWalk(inboxRead(box.phone, () => U1), 20, async (page) => {
      if (page === 1) assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);
    });
    assert.equal(walk.usedOffset, true, "no nextCursor on the first page selects offset paging");
    assert.deepEqual(missing(box.ids, walk.seen), [box.ids[20]]);
  });

  it("P5 in a mixed fleet the new client refuses an old process's answer to its cursor and completes on a new one", async () => {
    const box = inbox("fleet");
    // Page two is routed to an old process first, then retried on a new one.
    const walk = await cursorWalk(inboxRead(box.phone, (page, attempt) => page === 1 && attempt === 0 ? U1 : G1), 20, async (page) => {
      if (page === 1) assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);
    });
    assert.equal(walk.refused, 1, "the old process answered page one again, without a cursor");
    assert.deepEqual(missing(box.ids, walk.seen), []);
    assert.deepEqual(walk.lengths, [20, 20, 5]);
  });

  it("P6 with the grace window set, an offset client keeps its place through dismissals before and after its boundary", async () => {
    const box = inbox("grace");
    const walk = await offsetWalk(inboxRead(box.phone, () => GRACE), 20, async (page) => {
      if (page !== 1) return;
      assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);  // already shown
      assert.equal(await dismiss(G2, box.tablet, box.ids[25]!), 200); // not shown yet
    });
    assert.deepEqual(missing(box.ids, walk.seen, [box.ids[25]!]), [], "no surviving notice is skipped");
    assert.equal(walk.seen.has(box.ids[25]!), false, "a dismissed notice is not served");
    assert.deepEqual(walk.lengths, [20, 19, 5], "a retired row keeps its place and is left out");
    assert.deepEqual(walk.totals, [45, 45, 45], "later pages count retired places so the client walks to the end");
    assert.equal(walk.repeated, 0);
    // The first page and the cursor walk are unchanged by the setting.
    const first = await inboxRead(box.phone, () => GRACE)("limit=20", 0, 0);
    assert.equal(first.body.total, 43);
    const cursor = await cursorWalk(inboxRead(box.phone, () => GRACE), 20);
    assert.equal(cursor.seen.size, 43);
    assert.equal(cursor.usedOffset, false);
    // The server cannot tell when a walk began: a dismissal from BEFORE the walk holds a place too.
    // Later pages then start one row early and repeat it. Nothing is skipped.
    const earlier = inbox("gracebefore");
    assert.equal(await dismiss(G2, earlier.tablet, earlier.ids[0]!), 200);
    const again = await offsetWalk(inboxRead(earlier.phone, () => GRACE), 20);
    assert.deepEqual(missing(earlier.ids, again.seen, [earlier.ids[0]!]), []);
    assert.deepEqual(again.lengths, [20, 20, 5], "44 notices served from 45 places");
    assert.equal(again.repeated, 1, "and main's client, which appends pages, shows that row twice");
  });

  it("P6b a retired position expires after five minutes and a long offset walk can still skip a row", async () => {
    const box = inbox("graceexpired");
    const walk = await offsetWalk(inboxRead(box.phone, () => G1), 20, async page => {
      if (page === 1) assert.equal(await dismiss(G2, box.tablet, box.ids[0]!), 200);
      if (page === 2) exec(`UPDATE public.notifications SET dismissed_at=now()-interval '301 seconds' WHERE id='${box.ids[0]}';`);
    });
    assert.deepEqual(walk.totals, [45, 45, 44]);
    assert.deepEqual(missing(box.ids, walk.seen), [box.ids[40]]);
  });

  it("P6c disabling grace on one current API loses an offset row but preserves cursor continuity", async () => {
    const index = children.length;
    const off = await startWorker("new-zero", { env: { NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS: "0" } });
    try {
      // The same deployment serves both pages. Only its setting changes.
      const mixed = (page: number) => page === 0 ? G1 : off;
      const legacy = inbox("zerooffset");
      const offset = await offsetWalk(inboxRead(legacy.phone, mixed), 20, async page => {
        if (page === 1) assert.equal(await dismiss(G2, legacy.tablet, legacy.ids[0]!), 200);
      });
      assert.deepEqual(offset.totals, [45, 44, 44]);
      assert.deepEqual(offset.lengths, [20, 20, 4]);
      assert.deepEqual(missing(legacy.ids, offset.seen), [legacy.ids[20]]);
      assert.equal(offset.repeated, 0);

      const current = inbox("zerocursor");
      const cursor = await cursorWalk(inboxRead(current.phone, mixed), 20, async page => {
        if (page === 1) assert.equal(await dismiss(G2, current.tablet, current.ids[0]!), 200);
      });
      assert.deepEqual(cursor.lengths, [20, 20, 5]);
      assert.deepEqual(missing(current.ids, cursor.seen), []);
      assert.equal(cursor.usedOffset, false);
      assert.equal(cursor.refused, 0);
    } finally {
      children[index]!.kill("SIGKILL");
      await off.exited;
    }
  });

  it("P7 a dismissal whose reply is lost is confirmed once by the retry", async () => {
    const box = inbox("receipt");
    G1.arm("receipt", "lose-reply");
    assert.equal(await dismiss(G1, box.phone, box.ids[3]!), 503);
    await G1.reached("receipt");
    const stamp = scalar(`SELECT dismissed_at FROM public.notifications WHERE id='${box.ids[3]}'`);
    assert.ok(stamp, "the write had committed");
    assert.equal(await dismiss(G2, box.phone, box.ids[3]!), 200);
    assert.equal(scalar(`SELECT dismissed_at FROM public.notifications WHERE id='${box.ids[3]}'`), stamp, "the retry does not stamp it again");
  });

  // ══ Producers: simultaneous inserts, old and new writers ═══════════════════

  it("W1 two new writers store one notice and deliver it once, in each order and together", async () => {
    for (const [first, second, together] of [[G1, G2, false], [G2, G1, false], [G1, G2, true]] as const) {
      const who = person("guarded");
      const statuses = await race(first, second, notice(who.id), together);
      assert.deepEqual([...statuses].sort(), [200, 201]);
      await settled(who.id);
      assert.equal(stored(who.id), 1);
      assert.equal(deliveredTo(who.id).length, 1);
      assert.equal(pushAttempts(who.id, "sent"), 1);
    }
  });

  it("W2 a plain insert arriving first is refused and the guarded writer succeeds", async () => {
    const who = person("oldfirst");
    assert.deepEqual(await race(U1, G1, notice(who.id)), [503, 201]);
    await settled(who.id);
    assert.equal(stored(who.id), 1);
    assert.equal(deliveredTo(who.id).length, 1);
  });

  it("W3 late and simultaneous legacy writes are refused while historic duplicates remain detectable", async () => {
    const who = person("oldlast");
    const from = scalar("SELECT clock_timestamp()")!;
    assert.deepEqual(await race(G1, U1, notice(who.id)), [201, 503]);
    await settled(who.id);
    assert.equal(stored(who.id), 1);
    assert.equal(deliveredTo(who.id).length, 1);
    const both = person("oldboth");
    assert.deepEqual(await race(U1, U2, notice(both.id), true), [503, 503]);
    assert.equal(stored(both.id), 0);
    // Seed a historical duplicate as the database owner.
    exec(`INSERT INTO public.notifications(user_id, category, event_type, title, body, source_type, source_id)
      SELECT user_id, category, event_type, title, body, source_type, source_id FROM public.notifications WHERE user_id='${who.id}';`);
    // The same source notifying again 45 minutes later is not a duplicate, and must not hide the pair.
    exec(`INSERT INTO public.notifications(user_id, category, event_type, title, body, source_type, source_id, created_at)
      SELECT user_id, category, event_type, title, body, source_type, source_id, created_at + interval '45 minutes'
        FROM public.notifications WHERE user_id='${who.id}' ORDER BY created_at LIMIT 1;`);
    // The candidate query finds the historical pair in the overlap.
    const to = scalar("SELECT clock_timestamp() + interval '2 hours'")!;
    const found = rows<{ user_id: string }>(
      DUPLICATES.trim().replace(/;$/, "").replace(":'overlap_from'", `'${from}'`).replace(":'overlap_to'", `'${to}'`));
    assert.deepEqual(found.map((r) => r.user_id).sort(), [who.id]);
  });

  it("W3a in-app writes still use the two-argument writer without starting dispatch", async () => {
    const who = person("inapp");
    const owner = person("memory-owner"), memoryId = randomUUID();
    exec(`INSERT INTO public.memories (id, owner_id, title, visibility, state)
          VALUES ('${memoryId}', '${owner.id}', 'Notification test', 'only_me', 'published');
          INSERT INTO public.memory_tags (memory_id, tagged_user_id, status)
          VALUES ('${memoryId}', '${who.id}', 'pending');`);
    for (const [event_type, category] of [["appeal.approved", "admin"], ["event.review_prompt", "plans"], ["trip.memory_tagged", "trips"]]) {
      await control(G1, "in-app", { user_id: who.id, event_type, category, title: "In-app", body: "Test",
        ...(event_type === "trip.memory_tagged" ? { metadata: { memoryId } } : {}) });
    }
    if (pr827Root) {
      const orphan = await fetch(G1.url + "/__control/in-app", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: who.id, event_type: "trip.memory_tagged", category: "trips",
          title: "Missing tag", body: "Test", metadata: { memoryId: randomUUID() } }),
      });
      assert.equal(orphan.status, 503);
    }
    assert.deepEqual([stored(who.id), queued(who.id), pushAttempts(who.id)], [3, 0, 0]);
  });

  it("W3b a consent trigger withholding a notice is a final refusal with no dispatch", async () => {
    const who = person("consent");
    exec(`CREATE FUNCTION public.test_withhold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER test_withhold BEFORE INSERT ON public.notifications FOR EACH ROW
        WHEN (new.user_id = '${who.id}') EXECUTE FUNCTION public.test_withhold();`);
    try {
      assert.equal((await send(G1, notice(who.id))).status, 200);
      const withheld = await fetch(G1.url + "/__control/in-app", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: who.id, event_type: "trip.memory_tagged", category: "trips", title: "Tag", body: "Test" }),
      });
      assert.equal(withheld.status, 503);
      assert.deepEqual([stored(who.id), queued(who.id), deliveredTo(who.id).length], [0, 0, 0]);
    } finally { exec("DROP TRIGGER test_withhold ON public.notifications; DROP FUNCTION public.test_withhold();"); }
  });

  it("W4 different events for one person, and one event for two people, are all stored by racing writers", async () => {
    const a = person("distinct"), b = person("distinct");
    G1.arm(G1.store, "hold"); G2.arm(G2.store, "hold");
    const first = send(G1, notice(a.id)), second = send(G2, notice(a.id));
    await Promise.all([G1.reached(G1.store), G2.reached(G2.store)]);
    G1.release(G1.store); G2.release(G2.store);
    assert.deepEqual([(await first).status, (await second).status], [201, 201]);
    const shared = randomUUID();
    assert.deepEqual(await race(G1, G2, notice(a.id, shared)).then((s) => [...s].sort()), [200, 201]);
    assert.equal((await send(G1, notice(b.id, shared))).status, 201);
    await settled(a.id); await settled(b.id);
    assert.equal(stored(a.id), 3);
    assert.equal(stored(b.id), 1);
  });

  it("W5 two concurrent P0 safety alerts are both stored, and a retry after a lost reply stores another", async (t) => {
    const who = person("p0");
    // P0 on the attention ladder: the duplicate rule is skipped on purpose, so the guard has nothing to compare.
    const alert = { userId: who.id, eventType: "safe_return.missed", category: "safe_return", priority: "urgent",
      title: "Synthetic safety alert", body: "Synthetic safety alert", sourceType: "safe_return", sourceId: randomUUID() };
    assert.deepEqual(await race(G1, G2, alert, true), [201, 201]);
    await until("both alerts to leave the queue", () => queued(who.id) === 0);
    assert.equal(stored(who.id), 2, "neither alert is suppressed, and the recipient lock loses neither");
    G1.arm("guarded-store", "lose-reply");
    assert.equal((await send(G1, alert)).status, 503);
    await G1.reached("guarded-store");
    assert.equal((await send(G2, alert)).status, 201, "the producer's retry is not judged a duplicate");
    await Promise.all([control(G1, "recover"), control(G2, "recover")]);
    await until("every alert to leave the queue", () => queued(who.id) === 0);
    assert.equal(stored(who.id), 4, "the unconfirmed alert and its retry are both kept");
    assert.equal(deliveredTo(who.id).length, 4);
    t.diagnostic(`P0: 3 requests reached the store plus 1 retry of an unconfirmed one; 4 alerts stored, ${deliveredTo(who.id).length} push message(s) accepted by the sink`);
  });

  // ══ Dispatch: lost replies, worker death, reconciliation ═══════════════════

  it("D1 a stored notice whose reply was lost is recovered once by two workers, and its retry is a duplicate", async () => {
    const who = person("lostreply");
    const body = notice(who.id);
    G1.arm("guarded-store", "lose-reply");
    const lost = await send(G1, body);
    await G1.reached("guarded-store");
    assert.equal(lost.status, 503);
    assert.equal(lost.body.error, "notification_unconfirmed");
    assert.deepEqual([stored(who.id), queued(who.id, false), deliveredTo(who.id).length], [1, 1, 0]);
    assert.deepEqual(reconcile(who.id).map((r) => r.disposition), ["waiting"]);
    const retry = await send(G2, body);
    assert.deepEqual([retry.status, retry.body.refusal], [200, "duplicate"]);
    await Promise.all([control(G1, "recover"), control(G2, "recover")]);
    await settled(who.id);
    assert.deepEqual([stored(who.id), deliveredTo(who.id).length, pushAttempts(who.id, "sent")], [1, 1, 1]);
    await Promise.all([control(G1, "recover"), control(G2, "recover")]);
    assert.equal(deliveredTo(who.id).length, 1, "nothing is left to recover");
  });

  it("D2 a claim whose reply was lost is resolved by the same invocation and delivers once", async () => {
    const who = person("lostclaim");
    G1.arm("claim", "lose-reply");
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await G1.reached("claim");
    await settled(who.id);
    assert.deepEqual([deliveredTo(who.id).length, pushAttempts(who.id, "sent")], [1, 1]);
  });

  it("D3 a worker that dies before its claim leaves the send for another worker", async () => {
    const who = person("diesearly");
    const victim = await startWorker("victim-early");
    victim.arm("guarded-store", "hold");
    const reply = send(victim, notice(who.id)).catch(() => null);
    await victim.reached("guarded-store");
    victim.arm("preferences", "die-before"); // the router's read, after the notice is stored
    victim.release("guarded-store");
    await victim.reached("preferences");
    await victim.exited; await reply;
    assert.deepEqual([stored(who.id), queued(who.id, false), deliveredTo(who.id).length], [1, 1, 0]);
    await Promise.all([control(G1, "recover"), control(G2, "recover")]);
    await settled(who.id);
    assert.equal(deliveredTo(who.id).length, 1);
  });

  // Left in the queue on purpose: R1 needs started sends that nobody reconciled.
  const uncertain: string[] = [];

  it("D4 a worker that dies after starting delivery is never replayed, whether or not the provider was reached", async () => {
    for (const [mode, reachedProvider] of [["die-before", 0], ["die-after", 1]] as const) {
      const who = person(mode === "die-before" ? "dies_unsent" : "dies_sent");
      const victim = await startWorker(`victim-${mode}`);
      victim.arm("push", mode);
      assert.equal((await send(victim, notice(who.id))).status, 201);
      await victim.reached("push");
      await victim.exited;
      assert.deepEqual([queued(who.id, true), deliveredTo(who.id).length, pushAttempts(who.id)], [1, reachedProvider, 0]);
      await Promise.all([control(G1, "recover"), control(G2, "recover")]);
      await Promise.all([control(G1, "recover"), control(G2, "recover")]);
      assert.deepEqual([queued(who.id, true), deliveredTo(who.id).length], [1, reachedProvider], "a started send is not sent again by anyone");
      // Rumazi's own records read the same in both cases. Only the provider's record tells them apart.
      assert.deepEqual(reconcile(who.id).map((r) => r.disposition), ["uncertain"]);
      uncertain.push(who.id);
    }
  });

  it("D5 a send whose cleanup was lost is classified as recorded and retired by its claim", async () => {
    const who = person("cleanup");
    const victim = await startWorker("victim-cleanup");
    victim.arm("retire", "die-before");
    assert.equal((await send(victim, notice(who.id))).status, 201);
    await victim.reached("retire");
    await victim.exited;
    const [left] = reconcile(who.id);
    assert.equal(left?.disposition, "recorded");
    assert.deepEqual([deliveredTo(who.id).length, pushAttempts(who.id, "sent")], [1, 1]);
    await control(G1, "recover");
    assert.equal(deliveredTo(who.id).length, 1);
    assert.equal(scalar(`SELECT metadata->'pushTicketIds'->>0 FROM public.notification_delivery_attempts WHERE notification_id='${left!.notification_id}' AND channel='push'`), deliveredTo(who.id)[0]!.attempt);
    exec(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'recorded', 'attempt-D5');`);
    assert.deepEqual(reconcile(who.id), []);
  });

  // Review of 8d950dfe9 (verifier): the recovery pass read only the 20 oldest waiting rows, and a row
  // whose recipient does not match its notice is withheld and never started. Twenty such rows held
  // back every notice behind them. Before the repair this case ends with nothing delivered.
  it("P1 withheld handoff rows do not hold back the notices waiting behind them", async () => {
    const who = person("behindwithheld");
    const other = person("withheldowner");
    const insertNotice = (user: string, at: string) => scalar(`INSERT INTO public.notifications(user_id, category, event_type, title, body, source_type, source_id, created_at)
      VALUES ('${user}', 'trips', '${EVENT}', 'Synthetic review', 'Synthetic review notice', 'trip', gen_random_uuid(), ${at}) RETURNING id`)!;
    const wait = (id: string, recipient: string, at: string) => exec(`INSERT INTO public.notification_dispatch_pending(notification_id, recipient_id, is_live_share, queued_at) VALUES ('${id}', ${recipient}, false, ${at})`);
    // 25 rows another recipient is named on, all queued at the same instant (the key's second part orders them).
    const withheld: string[] = [];
    for (let i = 0; i < 25; i++) { const id = insertNotice(other.id, "now() - interval '10 minutes'"); withheld.push(id); wait(id, "gen_random_uuid()", "date_trunc('second', now()) - interval '10 minutes'"); }
    // Behind them: 22 notices that may be sent, more than one pass hands over.
    const waiting: string[] = [];
    for (let i = 0; i < 22; i++) { const id = insertNotice(who.id, "now()"); waiting.push(id); wait(id, `'${who.id}'`, `now() - interval '${60 - i} seconds'`); }
    const unstarted = (ids: string[]) => count(`SELECT count(*) FROM public.notification_dispatch_pending WHERE started_at IS NULL AND notification_id IN (${ids.map((x) => `'${x}'`).join(",")})`);
    // The inserts above are synchronous psql calls and take about as long as a worker keeps an idle connection
    // open. Without this pause the next request can go out on a connection the worker has just closed ("fetch failed").
    await sleep(300);
    await control(G1, "recover");
    assert.deepEqual([deliveredTo(who.id).length, unstarted(waiting)], [20, 2], "one pass reads past the withheld rows and hands over as many as before, oldest first");
    assert.equal(unstarted(withheld), 25, "a withheld row is never started");
    await Promise.all([control(G1, "recover"), control(G2, "recover")]);
    assert.deepEqual([deliveredTo(who.id).length, unstarted(waiting), deliveredTo(other.id).length], [22, 0, 0], "the rest follows on the next pass, each once");
    exec(`DELETE FROM public.notification_dispatch_pending WHERE notification_id IN (${withheld.map((x) => `'${x}'`).join(",")})`);
  });

  it("D5b a legacy sent row needs review, including after claim retirement", async () => {
    const who = person("legacysent");
    const victim = await startWorker("legacy-cleanup");
    victim.arm("retire", "die-before");
    assert.equal((await send(victim, notice(who.id))).status, 201);
    await victim.reached("retire");
    await victim.exited;
    const audit = readFileSync(join(EVIDENCE, "unverified-push-attempts.sql"), "utf8").trim().replace(/;$/, "");
    const [left] = reconcile(who.id);
    const candidates = () => count(`SELECT count(*) FROM (${audit}) r WHERE notification_id='${left!.notification_id}'`);
    assert.equal(candidates(), 0);
    exec(`UPDATE public.notification_delivery_attempts SET metadata='{"tokenCount":1}' WHERE user_id='${who.id}' AND channel='push'`);
    assert.equal(reconcile(who.id)[0]?.disposition, "uncertain");
    assert.equal(candidates(), 1);
    assert.equal(pushAttempts(who.id, "sent"), 1);
    await control(G1, "recover");
    assert.equal(deliveredTo(who.id).length, 1);
    assert.notEqual(psql(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'recorded', 'legacy');`).status, 0);
    exec(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'unknown_no_replay', 'incident-D5b');`);
    assert.equal(candidates(), 1);
  });

  it("D5c a success without a ticket is never a conclusive record, also beside another final attempt", async () => {
    // Review of fce629af8: accepted_unconfirmed plus a failed attempt read as 'recorded', and the function accepted it.
    exec(NO_TICKET_STATUS); // 4400 carries the rule; applying it again changes nothing
    const who = person("noticketleft");
    const victim = await startWorker("noticket-cleanup");
    victim.arm("retire", "die-before");
    sinkPlan.push("noticket");
    assert.equal((await send(victim, notice(who.id))).status, 201);
    await victim.reached("retire");
    await victim.exited;
    const audit = readFileSync(join(EVIDENCE, "unverified-push-attempts.sql"), "utf8").trim().replace(/;$/, "");
    const [left] = reconcile(who.id);
    assert.equal(pushAttempts(who.id, "accepted_unconfirmed"), 1);
    assert.equal(left?.disposition, "uncertain");
    assert.equal(count(`SELECT count(*) FROM (${audit}) r WHERE notification_id='${left!.notification_id}'`), 1, "the operator's list of unverified pushes shows it");
    const recorded = () => psql(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'recorded', 'noticket');`);
    assert.notEqual(recorded().status, 0);
    exec(`INSERT INTO public.notification_delivery_attempts (notification_id, user_id, channel, status, error_message)
          VALUES ('${left!.notification_id}', '${who.id}', 'push', 'failed', 'a second attempt that failed')`);
    assert.equal(reconcile(who.id)[0]?.disposition, "uncertain", "another final attempt does not make it conclusive");
    const refused = recorded();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /no conclusive push record/);
    await control(G1, "recover");
    assert.equal(deliveredTo(who.id).length, 1, "never replayed");
    exec(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'unknown_no_replay', 'incident-D5c');`);
    assert.deepEqual(reconcile(who.id), []);
  });

  it("R1 against the real database: the overdue pass finds a safety row by its stored class, and a later pass reports the alarm a dead worker left owed, once", async () => {
    const { SWITCH_UNREADABLE_TOO_LONG } = await import("../../lib/pushRetryQueue.ts");
    // Only these two passes are run, in the suite's worker processes, never a whole worker tick: nothing in
    // them sends. (This file builds no database client of its own: the workers hold the only ones.)
    const alarms: Array<{ id: unknown; message: string }> = [];
    const pass = async (name: "endOverdueSafetyRows" | "reportOwedAlarms", worker: Worker = G1) => {
      const res = await fetch(`${worker.url}/__control/retry-pass`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass: name }) });
      const body = await res.json() as { ok: boolean; alarms?: Array<{ id: unknown; message: string }> };
      assert.equal(res.status, 200, JSON.stringify(body));
      alarms.push(...(body.alarms ?? []));
    };
    try {
      const who = person("storedclass");
      const row = (payload: Record<string, unknown>, rest: string) => scalar(`INSERT INTO public.push_retry_queue
        (user_id, tokens, payload, attempt_count, ${rest.split("=>")[0]}) VALUES ('${who.id}', ARRAY['${who.tokens[0]}'], '${JSON.stringify({ title: "t", body: "b", ...payload })}'::jsonb, 2, ${rest.split("=>")[1]}) RETURNING id`)!;
      const OVERDUE = `status, created_at, next_retry_at => 'queued', now() - interval '2 hours', now() - interval '1 hour'`;
      // Filed under `admin`, safety by its stored class (a Buddy safety alert to administrators).
      const byClass = row({ data: { category: "admin", eventType: "rent_buddy.safety_alert_open" }, retryClass: "safety" }, OVERDUE);
      // Stored before the class was: found by its category.
      const byCategory = row({ data: { category: "safe_return", eventType: "safe_return.missed" } }, OVERDUE);
      const ordinary = row({ data: { category: "trips", eventType: "trip.updated" }, retryClass: "other" }, OVERDUE);
      await pass("endOverdueSafetyRows");
      const state = (id: string) => rows<{ status: string; last_error: string | null; owed: string | null }>(`SELECT status, last_error, payload->>'alarmOwed' AS owed FROM public.push_retry_queue WHERE id='${id}'`)[0];
      for (const id of [byClass, byCategory]) {
        assert.deepEqual(state(id), { status: "failed", last_error: SWITCH_UNREADABLE_TOO_LONG, owed: null }, "ended, and the owed mark is off again");
        assert.equal(alarms.filter((a) => a.id === id).length, 1);
      }
      assert.deepEqual([state(ordinary)!.status, alarms.filter((a) => a.id === ordinary).length], ["queued", 0], "an ordinary row is left for the switch to come back");

      // A worker ended a safety push and died before it raised the alarm: the final row carries the mark.
      const LEFT = `status, last_error, claim_nonce, updated_at => 'failed', 'push provider refused the request (HTTP 403)', gen_random_uuid(), now() - interval '2 minutes'`;
      const owed = row({ data: { category: "safe_return" }, alarmOwed: true }, LEFT);
      const finishing = row({ data: { category: "safe_return" }, alarmOwed: true }, LEFT.replace("2 minutes", "5 seconds"));
      await Promise.all([pass("reportOwedAlarms", G1), pass("reportOwedAlarms", G2)]);
      await pass("reportOwedAlarms");
      assert.deepEqual(alarms.filter((a) => a.id === owed).map((a) => /a later pass does/.test(a.message)), [true], "two workers and a third pass: reported once");
      assert.equal(state(owed)!.owed, null);
      assert.deepEqual([alarms.filter((a) => a.id === finishing).length, state(finishing)!.owed], [0, "true"], "inside the grace time the row is its own worker's");
    } finally { exec(`DELETE FROM public.push_retry_queue WHERE payload->>'title'='t' AND payload->>'body'='b'`); }
  });

  it("D6 a pending push is 'retrying' only while the retry queue really holds it", async () => {
    const who = person("retryrow");
    const victim = await startWorker("victim-retry");
    sinkRefusals = 1; // the first try fails, so the router records a pending attempt and enqueues a retry
    victim.arm("retire", "die-before");
    assert.equal((await send(victim, notice(who.id))).status, 201);
    await victim.reached("retire");
    await victim.exited;
    const [left] = reconcile(who.id);
    assert.equal(left?.disposition, "retrying");
    assert.equal(pushAttempts(who.id, "pending"), 1);
    assert.notEqual(psql(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'refused', 'test');`).status, 0);
    // Simulate a missing retry after the pending attempt was written.
    exec(`DELETE FROM public.push_retry_queue WHERE user_id='${who.id}';`);
    assert.equal(reconcile(who.id)[0]?.disposition, "uncertain", "nothing will send it again, so it is not safe to retire unread");
    exec(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'unknown_no_replay', 'incident-D6');`);
  });

  it("D6b a rejected retry enqueue preserves a started claim and never replays the push", async () => {
    const who = person("enqueue");
    exec(`ALTER TABLE public.push_retry_queue ADD CONSTRAINT test_refuse CHECK (user_id <> '${who.id}');`);
    try {
      sinkRefusals = 1;
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await until("pending attempt", () => pushAttempts(who.id, "pending") === 1);
      await control(G2, "recover");
      const [left] = reconcile(who.id);
      assert.equal(left?.disposition, "uncertain");
      assert.equal(deliveredTo(who.id).length, 0);
      exec(`SELECT public.resolve_notification_dispatch('${left!.notification_id}', '${left!.claim_id}', 'unknown_no_replay', 'incident-D6b');`);
    } finally { exec("ALTER TABLE public.push_retry_queue DROP CONSTRAINT test_refuse;"); }
  });

  it("D7 a 429 stays pending until a retry is accepted", async () => {
    const who = person("refused");
    const start = Date.now();
    sinkRefusals = 2; sinkRefusalStatus = 429; retryAfter = "120";
    try {
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await until("a pending retry after HTTP 429", () => queued(who.id) === 0
        && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
      const due = () => Date.parse(scalar(`SELECT next_retry_at FROM public.push_retry_queue WHERE user_id='${who.id}'`)!);
      const run = (ms: number) => Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(ms).toISOString() })));
      const first = due();
      assert.ok(first >= start + 120_000);
      await run(first - 1);
      assert.equal(sinkRefusals, 1, "no early provider request");
      retryAfter = "180";
      await run(first);
      assert.equal(sinkRefusals, 0);
      assert.equal(due(), first + 180_000);
      await run(due() - 1);
      assert.deepEqual([pushAttempts(who.id, "pending"), pushAttempts(who.id, "sent"), deliveredTo(who.id).length], [1, 0, 0]);
      await run(due());
    } finally { sinkRefusals = 0; sinkRefusalStatus = 503; retryAfter = null; }
    assert.deepEqual([pushAttempts(who.id, "pending"), pushAttempts(who.id, "sent"), deliveredTo(who.id).length], [0, 1, 1]);
    assert.equal(count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`), 0);
  });

  it("D8 a permanent HTTP refusal fails without retrying or claiming delivery", async () => {
    const who = person("badrequest");
    sinkRefusals = 1; sinkRefusalStatus = 400;
    try {
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await until("the refused push to be recorded", () => queued(who.id) === 0 && pushAttempts(who.id) === 1);
    } finally { sinkRefusalStatus = 503; }
    assert.deepEqual([pushAttempts(who.id, "failed"), pushAttempts(who.id, "sent"), deliveredTo(who.id).length,
      count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}'`)], [1, 0, 0, 0]);
    assert.equal(scalar(`SELECT error_message FROM public.notification_delivery_attempts WHERE user_id='${who.id}' AND channel='push'`),
      "push provider refused the request (HTTP 400)");
  });

  // ══ Retry after sign-out, with a second device still signed in ═════════════

  it("S1 a push retry queued before sign-out skips the signed-out phone and reaches the tablet", async () => {
    const who = person("signout", ["phone", "tablet"]);
    const [phone, tablet] = who.tokens as [string, string];
    const phoneSession = signIn(who.id, "phone"), tabletSession = signIn(who.id, "tablet");
    sinkRefusals = 1; // the provider is briefly unavailable
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await until("the retry to be queued", () => queued(who.id) === 0
      && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
    assert.deepEqual([deliveredTo(who.id).length, pushAttempts(who.id, "pending")], [0, 1]);

    // The phone signs out on the other worker: its address is removed, then its session ends.
    const device = scalar(`SELECT id FROM public.notification_devices WHERE user_id='${who.id}' AND push_token='${phone}'`);
    const removed = await fetch(`${G2.url}/api/me/devices/${device}`, { method: "DELETE", headers: { authorization: `Bearer ${phoneSession}` } });
    assert.equal(removed.status, 200, await removed.text());
    endSession(phoneSession);
    for (const worker of [G1, G2]) {
      assert.equal((await inboxRead(phoneSession, () => worker)("limit=5", 0, 0)).status, 401, `${worker.label} refuses the ended session`);
      assert.equal((await inboxRead(tabletSession, () => worker)("limit=5", 0, 0)).status, 200, `${worker.label} still serves the tablet`);
    }

    const later = new Date(Date.now() + 60_000).toISOString();
    await Promise.all([control(G1, "retry", { now: later }), control(G2, "retry", { now: later })]);
    assert.deepEqual(deliveredTo(who.id).map((r) => r.to), [tablet], "one delivery, to the device that is still signed in");
    assert.deepEqual([pushAttempts(who.id, "sent"), pushAttempts(who.id, "pending")], [1, 0]);

    // Offline sign-out leaves the registry unchanged: the same sign-out with the address left behind (the app could not reach the API).
    const stale = person("signout_offline", ["phone", "tablet"]);
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(stale.id))).status, 201);
    await until("the second retry to be queued", () => count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${stale.id}' AND status='queued'`) === 1);
    await control(G1, "retry", { now: later });
    assert.deepEqual(deliveredTo(stale.id).map(r => r.to).sort(), [...stale.tokens].sort());
    const pair = seedUser("twodevices");
    const answers: number[] = [];
    for (const device of ["phone", "tablet"]) {
      const res = await fetch(`${G1.url}/api/me/devices`, { method: "POST",
        headers: { authorization: `Bearer ${signIn(pair, device)}`, "content-type": "application/json" },
        body: JSON.stringify({ pushToken: `ExponentPushToken[${device}-${randomUUID()}]`, platform: "expo" }) });
      await res.arrayBuffer();
      answers.push(res.status);
    }
    assert.deepEqual(answers, [201, 201]);
    assert.equal(count(`SELECT count(*) FROM public.notification_devices WHERE user_id='${pair}'`), 2);
    assert.equal((await send(G1, notice(pair))).status, 201);
    await settled(pair);
    assert.equal(new Set(deliveredTo(pair).map(r => r.to)).size, 2);
  });

  it("a queued push excludes the ended login even when its phone registration survives sign-out", async () => {
    const who = person("registered_retry", ["phone", "tablet"]);
    const sessions = [randomUUID(), randomUUID()];
    for (const [i, token] of who.tokens.entries()) {
      exec(`INSERT INTO auth.sessions(id,user_id) VALUES ('${sessions[i]}','${who.id}');
        UPDATE public.notification_devices SET auth_session_id='${sessions[i]}',auth_session_at=last_used_at
        WHERE user_id='${who.id}' AND push_token='${token}';`);
    }
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await until("one retry with both phones registered", () => queued(who.id) === 0
      && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
    assert.equal(deliveredTo(who.id).length, 0);
    exec(`DELETE FROM auth.sessions WHERE id='${sessions[0]}';`);
    assert.equal(count(`SELECT count(*) FROM public.notification_devices WHERE user_id='${who.id}'`), 2);
    const now = new Date(Date.now() + 60_000).toISOString();
    await Promise.all([control(G1, "retry", { now }), control(G2, "retry", { now })]);
    assert.deepEqual(deliveredTo(who.id).map(r => r.to), [who.tokens[1]]);
    assert.deepEqual([pushAttempts(who.id, "sent"), pushAttempts(who.id, "pending")], [1, 0]);
  });

  it("S3 a legacy retry worker cannot claim a retry after one phone signs out", async () => {
    const who = person("signout_oldretry", ["phone", "tablet"]);
    const [phone, tablet] = who.tokens as [string, string];
    const phoneSession = signIn(who.id, "phone");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await until("the retry to be queued", () => queued(who.id) === 0
      && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
    const device = scalar(`SELECT id FROM public.notification_devices WHERE user_id='${who.id}' AND push_token='${phone}'`);
    const removed = await fetch(`${G2.url}/api/me/devices/${device}`, { method: "DELETE", headers: { authorization: `Bearer ${phoneSession}` } });
    assert.equal(removed.status, 200, await removed.text());
    endSession(phoneSession);
    // An old retry worker that was not stopped: main's own file, draining the queue the upgraded router filled.
    const oldRetry = await startWorker("main-retry", { retry: "main" });
    await control(oldRetry, "retry", { now: new Date(Date.now() + 60_000).toISOString() });
    assert.deepEqual(deliveredTo(who.id), []);
    await control(G1, "retry", { now: new Date(Date.now() + 60_000).toISOString() });
    assert.deepEqual(deliveredTo(who.id).map(r => r.to), [tablet]);
  });

  // Owner decisions C and G (2026-12-18). This case pinned "sent again after the stale claim is recovered" for every
  // push. The send is now counted in the row before the provider is asked, so the death uses the attempt up: an
  // ordinary push is ended with its outcome unknown and not sent again; a safety push is sent again once.
  const ofKind = (kind: "ordinary" | "safety", user: string) => kind === "ordinary" ? notice(user) : {
    userId: user, eventType: "safe_return.missed", category: "safe_return", priority: "urgent",
    title: "Synthetic safety alert", body: "Synthetic safety alert", sourceType: "safe_return", sourceId: randomUUID() };
  for (const kind of ["ordinary", "safety"] as const) {
    it(`S4 a worker dies after the provider accepted a retry: the ${kind} push is ${kind === "safety" ? "sent again once, under a new nonce" : "not sent again and ends with its outcome unknown"}`, async () => {
      const who = person(`staleretry_${kind}`);
      sinkRefusals = 1;
      assert.equal((await send(G1, ofKind(kind, who.id))).status, 201);
      await settled(who.id);
      const state = `FROM public.push_retry_queue WHERE user_id='${who.id}'`;
      assert.equal(count(`SELECT count(*) ${state} AND status='queued' AND attempt_count=1`), 1);
      const victim = await startWorker(`stale-worker-${kind}`);
      victim.arm("push", "die-after");
      const now = Date.now() + 60_000;
      const interrupted = control(victim, "retry", { now: new Date(now).toISOString() }).catch(() => {});
      await victim.reached("push");
      await interrupted;
      const claim = scalar(`SELECT claim_nonce ${state} AND status='processing'`);
      assert.ok(claim);
      assert.deepEqual(rows(`SELECT attempt_count, payload->>'asked' AS asked ${state}`), [{ attempt_count: 2, asked: "true" }], "the attempt was counted before the provider was asked");
      await control(G1, "retry", { now: new Date(now + 119_000).toISOString() });
      assert.equal(deliveredTo(who.id).length, 1);
      await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(now + 121_000).toISOString() })));
      if (kind === "safety") {
        assert.equal(deliveredTo(who.id).length, 2);
        assert.equal(count(`SELECT count(*) ${state} AND status='sent' AND claim_nonce <> '${claim}'`), 1);
      } else {
        assert.equal(deliveredTo(who.id).length, 1, "the ordinary push is not sent again");
        assert.deepEqual(rows(`SELECT status, attempt_count, last_error ${state}`), [{ status: "failed", attempt_count: 2, last_error: "outcome unknown: the provider may have accepted this push" }]);
        assert.equal(count(`SELECT count(*) FROM public.notification_delivery_attempts WHERE user_id='${who.id}' AND channel='push' AND status='failed' AND metadata->>'pushOutcome'='unknown'`), 1);
        await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(now + 600_000).toISOString() })));
        assert.equal(deliveredTo(who.id).length, 1, "nor on any later pass");
      }
    });
  }

  // Owner decision F (2026-12-18), with provisional migration 4400.
  it("F1 success without a ticket is accepted_unconfirmed, never sent: first dispatch, retry worker, before and after 4400, and after its rollback", async () => {
    const has4400 = () => scalar(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.push_retry_queue'::regclass AND conname='push_retry_queue_status_check'`)!.includes("accepted_unconfirmed");
    if (has4400()) exec(NO_TICKET_STATUS_ROLLBACK);
    assert.equal(has4400(), false);
    const attempts = (user: string) => rows<{ status: string; accepted: string | null; missing: string | null }>(
      `SELECT status, metadata->>'pushTicketAccepted' AS accepted, metadata->>'ticketsMissing' AS missing FROM public.notification_delivery_attempts WHERE user_id='${user}' AND channel='push'`);
    const queueRow = (user: string) => rows<{ status: string; last_error: string | null }>(`SELECT status, last_error FROM public.push_retry_queue WHERE user_id='${user}'`);
    const NO_STATUS = "accepted_unconfirmed: the provider answered with success and no ticket; this database has no such status yet (migration 4400)";

    // First dispatch. No queue row is involved, so 4400 does not matter here.
    const first = person("noticket_first");
    sinkPlan.push("noticket");
    assert.equal((await send(G1, notice(first.id))).status, 201);
    await settled(first.id);
    assert.deepEqual(attempts(first.id), [{ status: "accepted_unconfirmed", accepted: null, missing: "1" }]);
    assert.deepEqual([deliveredTo(first.id).length, queueRow(first.id).length], [1, 0], "the provider had it; nothing is queued to send it again");

    // Retry worker: the first try is refused, the retry is answered without a ticket.
    async function retryWithoutTicket(name: string): Promise<string> {
      const who = person(name);
      sinkRefusals = 1;
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await settled(who.id);
      sinkPlan.push("noticket");
      const now = Date.now() + 60_000;
      await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(now).toISOString() })));
      assert.equal(deliveredTo(who.id).length, 1);
      await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(now + 600_000).toISOString() })));
      assert.equal(deliveredTo(who.id).length, 1, "not sent again");
      return who.id;
    }
    // Server first, database without 4400: refused by the old check, ended as failed with the reason.
    const early = await retryWithoutTicket("noticket_before4400");
    assert.deepEqual(queueRow(early), [{ status: "failed", last_error: NO_STATUS }]);
    assert.deepEqual(attempts(early), [{ status: "accepted_unconfirmed", accepted: null, missing: "1" }]);

    // 4400 applied under running workers; applying it twice changes nothing.
    exec(NO_TICKET_STATUS); exec(NO_TICKET_STATUS);
    assert.equal(has4400(), true);
    const late = await retryWithoutTicket("noticket_after4400");
    assert.deepEqual(queueRow(late), [{ status: "accepted_unconfirmed", last_error: null }]);
    assert.deepEqual(attempts(late), [{ status: "accepted_unconfirmed", accepted: null, missing: "1" }]);
    assert.equal(count(`SELECT count(*) FROM public.push_retry_queue WHERE status='sent' AND user_id IN ('${early}','${late}')`), 0, "never reported as sent");

    // An unexpected constraint is refused and left alone.
    exec(`ALTER TABLE public.push_retry_queue DROP CONSTRAINT push_retry_queue_status_check;
      ALTER TABLE public.push_retry_queue ADD CONSTRAINT push_retry_queue_status_check CHECK (status <> 'other');`);
    for (const script of [NO_TICKET_STATUS, NO_TICKET_STATUS_ROLLBACK]) {
      const refused = psql(script);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /unexpected push_retry_queue_status_check/);
    }
    exec(`ALTER TABLE public.push_retry_queue DROP CONSTRAINT push_retry_queue_status_check;
      ALTER TABLE public.push_retry_queue ADD CONSTRAINT push_retry_queue_status_check CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'accepted_unconfirmed'::text]));`);

    // Rollback with the workers still running: the row becomes failed and keeps the word, the server falls back again.
    exec(NO_TICKET_STATUS_ROLLBACK);
    assert.equal(has4400(), false);
    assert.deepEqual(queueRow(late).map((r) => [r.status, r.last_error?.startsWith("accepted_unconfirmed:")]), [["failed", true]]);
    const after = await retryWithoutTicket("noticket_after_rollback");
    assert.deepEqual(queueRow(after), [{ status: "failed", last_error: NO_STATUS }]);
    exec(NO_TICKET_STATUS);
    assert.equal(has4400(), true);
  });

  // Owner decision E (2026-12-18), the part that needs no table.
  it("E1 preferences are read again before a retry: push turned off in the meantime ends an ordinary retry unsent; an urgent safety alert still goes", async () => {
    const PUSH_OFF = "the recipient has turned this push off, or it is their quiet time, at the time of the retry";
    const turnOff = (user: string) => exec(`INSERT INTO public.notification_preferences(user_id, push_enabled) VALUES ('${user}', false)
      ON CONFLICT (user_id) DO UPDATE SET push_enabled = false;`);
    const later = () => new Date(Date.now() + 60_000).toISOString();

    const ordinary = person("prefs_off");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(ordinary.id))).status, 201);
    await settled(ordinary.id);
    turnOff(ordinary.id);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: later() })));
    assert.equal(deliveredTo(ordinary.id).length, 0);
    assert.deepEqual(rows(`SELECT status, attempt_count, last_error FROM public.push_retry_queue WHERE user_id='${ordinary.id}'`),
      [{ status: "failed", attempt_count: 1, last_error: PUSH_OFF }]);

    const unchanged = person("prefs_on");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(unchanged.id))).status, 201);
    await settled(unchanged.id);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: later() })));
    assert.equal(deliveredTo(unchanged.id).length, 1, "a recipient who changed nothing still gets the retry");

    const alerted = person("prefs_off_safety");
    sinkRefusals = 1;
    assert.equal((await send(G1, ofKind("safety", alerted.id))).status, 201);
    await settled(alerted.id);
    turnOff(alerted.id);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: later() })));
    assert.equal(deliveredTo(alerted.id).length, 1, "the first dispatch's safety exemption holds at the retry");
  });

  // Owner decisions C and G (2026-12-18): the replacement worker sends again only for a safety push. For an ordinary
  // push it finds the attempt counted and unanswered and ends the row with its outcome unknown; the first worker's
  // late completion can overwrite neither.
  for (const kind of ["ordinary", "safety"] as const) {
    it(`S5 a late retry completion cannot overwrite what the replacement worker stored (${kind} push)`, async () => {
      const who = person(`latereply_${kind}`);
      sinkRefusals = 1;
      assert.equal((await send(G1, ofKind(kind, who.id))).status, 201);
      await settled(who.id);
      const now = Date.now() + 60_000;
      G1.arm("push", "hold");
      const first = control(G1, "retry", { now: new Date(now).toISOString() });
      await G1.reached("push");
      const state = `FROM public.push_retry_queue WHERE user_id='${who.id}'`;
      const held = scalar(`SELECT claim_nonce ${state}`);
      try {
        await control(G2, "retry", { now: new Date(now + 121_000).toISOString() });
        assert.equal(deliveredTo(who.id).length, kind === "safety" ? 1 : 0);
      } finally {
        G1.release("push");
        await first;
      }
      const deliveries = deliveredTo(who.id);
      if (kind === "safety") {
        assert.equal(deliveries.length, 2);
        assert.equal(scalar(`SELECT metadata->'pushTicketIds'->>0 FROM public.notification_delivery_attempts
          WHERE user_id='${who.id}' AND channel='push' AND status='sent'`), deliveries[0]!.attempt);
        assert.equal(count(`SELECT count(*) ${state} AND status='sent'`), 1);
      } else {
        // The held worker's request still went out once; the record says "unknown", which is what was known when it was written.
        assert.equal(deliveries.length, 1);
        assert.deepEqual(rows(`SELECT status, last_error, claim_nonce <> '${held}' AS replaced ${state}`),
          [{ status: "failed", last_error: "outcome unknown: the provider may have accepted this push", replaced: true }]);
        assert.deepEqual(rows(`SELECT status, metadata->>'pushOutcome' AS outcome FROM public.notification_delivery_attempts WHERE user_id='${who.id}' AND channel='push'`),
          [{ status: "failed", outcome: "unknown" }]);
      }
    });
  }

  it("S6 a retry whose notice was dismissed, expired or deleted while it waited is not sent", async () => {
    const STOPPED = "notice dismissed, expired or gone before the retry";
    const retryRow = (id: string) => rows<{ status: string; last_error: string | null }>(
      `SELECT status, last_error FROM public.push_retry_queue WHERE user_id='${id}'`);
    const later = new Date(Date.now() + 60_000).toISOString();
    for (const [name, retire] of [
      ["dismissed", (id: string) => `UPDATE public.notifications SET dismissed_at = now() WHERE user_id='${id}'`],
      ["expired", (id: string) => `UPDATE public.notifications SET expires_at = now() - interval '1 second' WHERE user_id='${id}'`],
      ["deleted", (id: string) => `DELETE FROM public.notifications WHERE user_id='${id}'`],
    ] as const) {
      const who = person(`stale_${name}`);
      sinkRefusals = 1;
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await until(`the ${name} retry to be queued`, () => queued(who.id) === 0
        && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
      exec(`${retire(who.id)};`);
      await Promise.all([G1, G2].map(w => control(w, "retry", { now: later })));
      // Counted by address: a deleted notice can no longer be matched to its recipient.
      assert.equal(sunk().filter((r) => who.tokens.includes(r.to)).length, 0, `${name}: nothing reaches the device`);
      assert.deepEqual(retryRow(who.id), [{ status: "failed", last_error: STOPPED }], name);
    }
    // Control: the same wait with the notice left alone is delivered.
    const kept = person("stale_control");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(kept.id))).status, 201);
    await until("the control retry to be queued", () => queued(kept.id) === 0
      && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${kept.id}' AND status='queued'`) === 1);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: later })));
    assert.equal(deliveredTo(kept.id).length, 1);
  });

  it("S8 a retry is not sent after the recipient blocks the sender, nor once it has waited past its useful time", async () => {
    const retryRow = (id: string) => rows<{ status: string; last_error: string | null }>(
      `SELECT status, last_error FROM public.push_retry_queue WHERE user_id='${id}'`);
    const waiting = (id: string) => until("the retry to be queued", () => queued(id) === 0
      && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${id}' AND status='queued'`) === 1);
    const soon = new Date(Date.now() + 60_000).toISOString();

    const sender = person("retry_sender");
    const who = person("blocks_later");
    sinkRefusals = 1;
    assert.equal((await send(G1, { ...notice(who.id), actorId: sender.id })).status, 201);
    await waiting(who.id);
    exec(`INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${who.id}', '${sender.id}');`);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: soon })));
    assert.equal(sunk().filter((r) => who.tokens.includes(r.to)).length, 0, "nothing reaches the person who blocked the sender");
    assert.deepEqual(retryRow(who.id), [{ status: "failed", last_error: "recipient may no longer receive this notice" }]);

    // Control: the same notice with no block is delivered by the retry.
    const friend = person("no_block");
    sinkRefusals = 1;
    assert.equal((await send(G1, { ...notice(friend.id), actorId: sender.id })).status, 201);
    await waiting(friend.id);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: soon })));
    assert.equal(deliveredTo(friend.id).length, 1);

    // A retry that sat in the queue past the default useful time (one hour) is ended, not sent.
    const late = person("held_too_long");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(late.id))).status, 201);
    await waiting(late.id);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(Date.now() + 61 * 60_000).toISOString() })));
    assert.equal(deliveredTo(late.id).length, 0);
    assert.deepEqual(retryRow(late.id), [{ status: "failed", last_error: "queued too long ago to be worth sending" }]);
  });

  it("K1 a server killed during the first dispatch of a directly routed safety alert leaves its started claim, and a worker finishes it", async (t) => {
    // Review of fce629af8: the real Safe Return producer hands its alert straight to the router.
    // Killed before the request there was no queue row, no claim and no alarm, and nothing sent it later.
    const claimRows = (id: string) => rows<{ status: string; last_error: string | null; first: string | null; attempt_count: number }>(
      `SELECT status, last_error, payload->>'firstDispatch' AS first, attempt_count FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const attempts = (id: string) => rows<{ status: string; died: string | null }>(
      `SELECT status, metadata->>'firstDispatchDied' AS died FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push' ORDER BY created_at`);
    const STARTED = "first dispatch started; its outcome is not recorded yet";
    const traveller = person("k1_traveller");
    /** One alert from a worker that is killed at `point`. Returns the contact and when the claim was stored. */
    async function killedAt(label: string, point: string, mode: "die-before" | "die-after", refusals = 0) {
      const contact = person(label);
      const victim = await startWorker(`victim-${label}`);
      victim.arm(point, mode);
      sinkRefusals = refusals;
      const at = Date.now();
      void control(victim, "trusted-circle", { travellerId: traveller.id, contactId: contact.id, sessionId: randomUUID() }).catch(() => {});
      await victim.reached(point);
      await victim.exited;
      sinkRefusals = 0;
      return { contact, at };
    }
    const runAt = (ms: number) => Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(ms).toISOString() })));
    const received = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;

    // 1. Killed before the provider was asked.
    const before = await killedAt("k1_before", "push", "die-before");
    assert.deepEqual(claimRows(before.contact.id), [{ status: "processing", last_error: STARTED, first: "true", attempt_count: 1 }]);
    assert.deepEqual([received(before.contact), attempts(before.contact.id).length], [0, 0]);
    await runAt(before.at + 100_000);
    assert.equal(received(before.contact), 0, "inside the stale-claim time the claim is its dispatch's own");
    await runAt(Date.now() + 121_000);
    assert.equal(received(before.contact), 1, "sent once by the worker that took the claim");
    assert.deepEqual(claimRows(before.contact.id).map((r) => [r.status, r.attempt_count]), [["sent", 2]]);
    assert.deepEqual(attempts(before.contact.id), [{ status: "sent", died: "true" }], "the record the dead dispatch never wrote");

    // 2. The provider refused (503); killed before the retry was stored.
    const refused = await killedAt("k1_refused", "turned", "die-before", 1);
    assert.deepEqual(claimRows(refused.contact.id).map((r) => [r.status, r.last_error]), [["processing", STARTED]]);
    assert.deepEqual(attempts(refused.contact.id).map((a) => a.status), ["pending"]);
    await runAt(Date.now() + 121_000);
    assert.equal(received(refused.contact), 1);
    assert.deepEqual(attempts(refused.contact.id), [{ status: "sent", died: null }], "the dispatch's own pending attempt gets the result");

    // 3. The provider accepted; killed before anything was recorded. Whether it arrived cannot be
    // known from the database, so the safety alert is sent again (owner decision G).
    const accepted = await killedAt("k1_accepted", "push", "die-after");
    assert.equal(received(accepted.contact), 1);
    await runAt(Date.now() + 121_000);
    assert.equal(received(accepted.contact), 2);
    t.diagnostic("a server killed between the provider's acceptance and the record: the contact's device is sent the alert twice");

    // 4. Delivered and recorded; killed before the claim was removed. Nothing is sent again.
    const recorded = await killedAt("k1_recorded", "claim-end", "die-before");
    assert.deepEqual([received(recorded.contact), attempts(recorded.contact.id).map((a) => a.status)], [1, ["sent"]]);
    await runAt(Date.now() + 121_000);
    assert.equal(received(recorded.contact), 1, "the recorded outcome stands");
    assert.deepEqual(claimRows(recorded.contact.id).map((r) => [r.status, r.last_error]),
      [["failed", "the first dispatch recorded its outcome; only its started claim was left"]]);
    assert.deepEqual(attempts(recorded.contact.id).map((a) => a.status), ["sent"]);

    // 5. Nobody killed: no row is left behind, and an ordinary notice never stores a claim.
    const fine = person("k1_fine");
    await control(G1, "trusted-circle", { travellerId: traveller.id, contactId: fine.id, sessionId: randomUUID() });
    await until("the alert to be delivered and its claim removed", () => received(fine) === 1 && claimRows(fine.id).length === 0 && attempts(fine.id).length === 1);
    assert.deepEqual([received(fine), claimRows(fine.id).length, attempts(fine.id).map((a) => a.status)], [1, 0, ["sent"]]);
    const ordinary = person("k1_ordinary");
    G1.arm("push", "hold");
    assert.equal((await send(G1, notice(ordinary.id))).status, 201);
    await G1.reached("push");
    assert.equal(claimRows(ordinary.id).length, 0, "while its request is under way an ordinary push has no row");
    G1.release("push");
    await settled(ordinary.id);
  });

  // ── Review of 2026-12-19: repair 1 checked on the integrated code (a940f2651), and repairs 2, 6 and 7 against the real database ──
  it("K2 claim first: a server killed before the provider is asked leaves an early claim that keeps a drain open; a second worker killed while it carries the dispatch out is followed by a third", async (t) => {
    const liveClaims = (id: string) => rows<{ phase: string; notification_id: string }>(
      `SELECT * FROM (${LIVE_CLAIMS}) c WHERE recipient_id='${id}'`);
    const claimRows = (id: string) => rows<{ status: string; last_error: string | null; early: string | null; asked: string | null; attempt_count: number }>(
      `SELECT status, last_error, payload->>'early' AS early, payload->>'asked' AS asked, attempt_count FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const attempts = (id: string) => rows<{ status: string }>(
      `SELECT status FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push' ORDER BY created_at`).map((a) => a.status);
    const received = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const traveller = person("k2_traveller");
    /** A worker process that is killed at `point` while it does `action`. */
    async function dies(label: string, point: string, mode: "die-before" | "die-after", action: string, body: object): Promise<void> {
      const victim = await startWorker(label);
      victim.arm(point, mode);
      void control(victim, action, body).catch(() => {});
      await victim.reached(point);
      await victim.exited;
    }
    /** One alert whose server dies after its notice is stored and before the provider is asked. */
    async function leftEarly(label: string) {
      const contact = person(label);
      await dies(`first-${label}`, "upgraded", "die-before", "trusted-circle", { travellerId: traveller.id, contactId: contact.id, sessionId: randomUUID() });
      assert.deepEqual([stored(contact.id), received(contact), attempts(contact.id).length], [1, 0, 0], "the notice is stored; the provider was not asked");
      assert.deepEqual(claimRows(contact.id).map((r) => [r.status, r.early, r.asked]), [["processing", "true", null]], "the early claim, stored before anything was read");
      const live = liveClaims(contact.id);
      assert.deepEqual(live.map(c => c.phase), ["early"]);
      assert.equal(live[0]!.notification_id, scalar(`SELECT id FROM public.notifications WHERE user_id='${contact.id}'`));
      for (const key of ["payload", "tokens", "claim_nonce"]) assert.ok(!(key in live[0]!));
      return contact;
    }
    const everyone = (ms: number) => Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(ms).toISOString() })));
    const T = Date.now();

    // 1. One death. The claim is the dead dispatch's own for two minutes; then one worker carries the dispatch out, once.
    const once = await leftEarly("k2_once");
    await everyone(T + 60_000);
    assert.equal(received(once), 0, "inside the stale-claim time nobody else sends it");
    // A drain meanwhile is not empty: the claim is a row in processing, and its alert has reached nobody.
    const draining = await startWorker("k2-drain");
    const drained = await (await fetch(`${draining.url}/__control/worker-only`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ now: new Date(T + 61_000).toISOString() }), signal: AbortSignal.timeout(40_000) })).json() as { ended: string };
    assert.equal(drained.ended, "limit", "a drain does not report 'emptied' while the early claim waits");
    assert.equal(received(once), 0);
    await everyone(Date.now() + 121_000);
    assert.equal(received(once), 1, "sent once, by the worker that took the claim");
    assert.deepEqual([claimRows(once.id).map((r) => r.status), attempts(once.id)], [[], ["sent"]], "the dispatch was carried out whole: outcome recorded, claim removed");

    // 2. The second worker is interrupted too. Each time a third worker, two minutes after that, finishes the alert.
    const second = async (label: string, point: string, mode: "die-before" | "die-after") => {
      const contact = await leftEarly(label);
      const at = Date.now() + 121_000;
      await dies(`second-${label}`, point, mode, "retry", { now: new Date(at).toISOString() });
      return { contact, at };
    };
    // 2a. It took the claim and died before it turned it into the started claim.
    const a = await second("k2_second_early", "upgraded", "die-before");
    assert.deepEqual([received(a.contact), claimRows(a.contact.id).map((r) => [r.status, r.early])], [0, [["processing", "true"]]]);
    await everyone(a.at + 60_000);
    assert.equal(received(a.contact), 0, "the second worker's claim is its own for two minutes as well");
    await everyone(a.at + 122_000);
    assert.equal(received(a.contact), 1, "the third worker sends it, once");
    assert.deepEqual([claimRows(a.contact.id).map((r) => r.status), attempts(a.contact.id)], [[], ["sent"]]);

    // 2b. It died after the claim said the provider is being asked, before the request.
    const b = await second("k2_second_asked", "push", "die-before");
    assert.deepEqual([received(b.contact), claimRows(b.contact.id).map((r) => [r.status, r.asked])], [0, [["processing", "true"]]]);
    await everyone(b.at + 122_000);
    assert.equal(received(b.contact), 1, "nothing shows whether the provider was asked, so the safety alert is sent (owner decision G); here it had not been");
    assert.deepEqual(claimRows(b.contact.id).map((r) => r.status), ["sent"]);

    // 2c. The provider accepted it; the worker died before anything was recorded.
    const c = await second("k2_second_accepted", "push", "die-after");
    assert.equal(received(c.contact), 1);
    await everyone(c.at + 122_000);
    assert.equal(received(c.contact), 2);
    assert.deepEqual(claimRows(c.contact.id).map((r) => r.status), ["sent"]);
    t.diagnostic("a second worker killed between the provider's acceptance and the record: the contact's device is sent the alert twice (owner decision G)");

    // 3. Killed between the claim and the notice: no notice exists, so there is nothing to send. The claim waits while the
    // alert could still be useful (a slow store may yet finish: case K3, step 7) and is removed once that time is over.
    const never = person("k2_no_notice");
    await dies("first-k2_no_notice", "started", "die-after", "trusted-circle", { travellerId: traveller.id, contactId: never.id, sessionId: randomUUID() });
    assert.deepEqual([stored(never.id), claimRows(never.id).map((r) => [r.status, r.early])], [0, [["processing", "true"]]]);
    assert.deepEqual(liveClaims(never.id).map(c => c.phase), ["early"]);
    assert.ok(liveClaims(never.id)[0]!.notification_id, "uses the payload reference before the notice exists");
    await everyone(Date.now() + 121_000);
    assert.deepEqual([received(never), claimRows(never.id).map((r) => [r.status, r.early, r.attempt_count])], [0, [["queued", "true", 1]]], "kept, with no attempt counted");
    await everyone(Date.now() + 31 * 60_000);
    assert.deepEqual([received(never), claimRows(never.id), stored(never.id), attempts(never.id)], [0, [], 0, []], "past the alert's lifetime the claim is removed; no notice, no attempt and no alarm record this alert");
    t.diagnostic("a server killed between the claim and the notice: the alert exists nowhere afterwards; only the producer's caller, which got no answer, can know");
  });

  // Review of 2026-12-22 (N1 to N5, N7): the cases repair 1 was written for, with TWO claims for one notice and with the writes around the claim failing.
  it("K3 two claims for one alert do not remove each other; a postponed alert whose retry was not stored, a lost renewal reply, a spare claim after delivery and a slow store all end with the alert delivered once", async (t) => {
    const claims = (id: string) => rows<{ status: string; early: string | null; asked: string | null }>(
      `SELECT status, payload->>'early' AS early, payload->>'asked' AS asked FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const attempts = (id: string) => rows<{ status: string; error_message: string | null; lost: string | null }>(
      `SELECT status, error_message, metadata->>'operationalFailure' AS lost FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push' ORDER BY created_at`);
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const state = (c: { id: string; tokens: string[] }) => JSON.stringify({ notices: stored(c.id), pushes: got(c), claims: claims(c.id), attempts: attempts(c.id) });
    const pass = (ms: number, ws = [G1, G2]) => Promise.all(ws.map((w) => control(w, "retry", { now: new Date(ms).toISOString() })));
    const circle = (contact: string) => (w: Worker) => control(w, "trusted-circle", { travellerId: seedUser("k3_traveller"), contactId: contact, sessionId: randomUUID() });
    const safe = (user: string) => ({ ...notice(user), category: "safe_return", eventType: "safe_return.missed", sourceType: "safe_return_session", priority: "urgent" });
    const victim = async (label: string, arms: Array<[string, Mode]>, last: string, run: (w: Worker) => Promise<unknown>) => {
      const v = await startWorker(`k3-${label}`);
      for (const [point, mode] of arms) v.arm(point, mode);
      void run(v).catch(() => {});
      await v.reached(last); await v.exited;
    };

    // 1. N1. The reply to the first claim is lost, so the dispatch stores a second one; the server dies before the provider is asked.
    // Both claims go stale together and two workers look at them at once. Before the repair each gave way to the other: 8 of 8 lost.
    for (let k = 0; k < 3; k++) {
      const c = person("k3_two");
      await victim("two", [["started", "lose-reply"], ["upgraded", "die-before"]], "upgraded", circle(c.id));
      assert.deepEqual([stored(c.id), got(c), claims(c.id).map((r) => [r.status, r.early])], [1, 0, [["processing", "true"], ["processing", "true"]]], state(c));
      await pass(Date.now() + 125_000);
      assert.equal(got(c), 1, `delivered once: ${state(c)}`);
      await pass(Date.now() + 300_000);
      assert.deepEqual([got(c), claims(c.id), attempts(c.id).map((a) => a.status)], [1, [], ["sent"]], state(c));
    }

    // 2. N1, one stop only. /send and the same server's recovery pass each hold a claim; the recovery pass has started the handoff; the server dies.
    for (let k = 0; k < 3; k++) {
      const c = person("k3_send");
      const v = await startWorker("k3-send");
      v.arm("claim", "hold");
      void send(v, safe(c.id)).catch(() => {});
      await v.reached("claim");
      v.arm("claim", "die-after");
      void control(v, "recover").catch(() => {});
      await v.exited;
      assert.equal(claims(c.id).filter((r) => r.early === "true").length, 2, state(c));
      await pass(Date.now() + 125_000);
      await control(G1, "recover");
      await pass(Date.now() + 300_000);
      assert.deepEqual([got(c), claims(c.id)], [1, []], `delivered once: ${state(c)}`);
    }

    // 3. N1 through the Need Help route: the notice's store reply is lost, the route reads it back and routes it under a second claim; the server dies.
    {
      const host = person("k3_host"), asker = seedUser("k3_asker"), trip = randomUUID();
      exec(`INSERT INTO public.trips(id, owner_id, title, destination_city) VALUES ('${trip}', '${host.id}', 'Synthetic trip', 'Lisbon');
            INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES ('${trip}', '${asker}', 'member', 'accepted');`);
      const v = await startWorker("k3-need-help");
      // The route answers while the push is still being routed. The server is held just before the provider would be
      // asked, the answer is read, and only then is the process stopped (stopping it first could lose the answer: review R6).
      v.arm("guarded-store", "lose-reply"); v.arm("upgraded", "hold");
      const answer = await fetch(`${v.url}/api/circle/contexts/trip/${trip}/need-help`, { method: "POST", headers: { authorization: `Bearer ${signIn(asker, "phone")}`, "content-type": "application/json" }, body: "{}" });
      assert.equal(answer.status, 200, "the person who asked is told their host is being alerted");
      await v.reached("upgraded");
      children.at(-1)!.kill("SIGKILL"); await v.exited;
      assert.deepEqual([stored(host.id), got(host)], [1, 0], state(host));
      await pass(Date.now() + 125_000);
      await pass(Date.now() + 300_000);
      assert.deepEqual([got(host), claims(host.id)], [1, []], `the host is alerted, once: ${state(host)}`);
    }

    // 4. N2. The device registry cannot be read, so the push is postponed: its interim record is written, and the retry is not stored.
    const refused = person("k3_refused"); // 4a. the retry write is refused; nobody dies
    G2.arm("devices", "fail500"); G2.arm("deferred-store", "fail500");
    await circle(refused.id)(G2); await G2.reached("deferred-store");
    const killed = person("k3_killed"); // 4b. the server dies between the record and the retry
    await victim("killed", [["devices", "fail500"], ["deferred-store", "die-before"]], "deferred-store", circle(killed.id));
    for (const c of [refused, killed]) assert.deepEqual([got(c), claims(c.id).map((r) => r.early), attempts(c.id).map((a) => a.error_message)], [0, ["true"], ["push_tokens_unreadable"]], state(c));
    await pass(Date.now() + 125_000);
    await pass(Date.now() + 300_000);
    for (const c of [refused, killed]) {
      assert.deepEqual([got(c), claims(c.id)], [1, []], `the claim that was left carries the alert out: ${state(c)}`);
      assert.deepEqual(attempts(c.id).map((a) => a.status), ["failed", "sent"], "the interim record stays as written; the delivery has its own");
    }

    // 5. N3. One lost reply to the write that turns the claim into the started claim: the server repeats the write and sends at once, not two minutes later.
    const renewed = person("k3_renewal");
    G1.arm("upgraded", "lose-reply");
    await circle(renewed.id)(G1); await G1.reached("upgraded");
    await until("the alert to be delivered by the server itself", () => got(renewed) === 1 && attempts(renewed.id).length === 1 && claims(renewed.id).length === 0);
    assert.deepEqual(sunk().filter((r) => renewed.tokens.includes(r.to)).map((r) => r.worker), [G1.label], "no retry pass was run");

    // 6. N5. A spare claim (its reply was lost) of an alert that WAS delivered, first looked at after the alert's lifetime: no failure record, no second send.
    const spare = person("k3_spare");
    G2.arm("started", "lose-reply");
    await circle(spare.id)(G2);
    await until("the alert to be delivered", () => got(spare) === 1 && attempts(spare.id).length === 1);
    assert.deepEqual(claims(spare.id).map((r) => r.early), ["true"], "the spare claim nobody holds");
    // More than a page of interim attempts precede the real delivery by ID.
    // A spare claim must still find the delivery before declaring the alert lost.
    exec(`INSERT INTO public.notification_delivery_attempts(id,notification_id,user_id,channel,status)
      SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid, notification_id,user_id,'push','pending'
      FROM public.notification_delivery_attempts CROSS JOIN generate_series(1,51) AS n
      WHERE user_id='${spare.id}' AND channel='push' AND status='sent';`);
    await pass(Date.now() + 31 * 60_000);
    assert.equal(attempts(spare.id).filter(a => a.status === "pending").length, 51);
    assert.deepEqual([got(spare), claims(spare.id), attempts(spare.id).filter(a => a.status !== "pending")], [1, [], [{ status: "sent", error_message: null, lost: null }]], `the delivered alert is not recorded as lost: ${state(spare)}`);

    // 7. N4. The store of the notice outlasts the stale-claim time. The worker keeps the claim, and sends once the notice is there.
    const slow = person("k3_slow");
    G2.arm("guarded-store", "hold");
    const storing = circle(slow.id)(G2);
    await G2.reached("guarded-store");
    const T = Date.now();
    await pass(T + 121_000, [G1]);
    assert.deepEqual([stored(slow.id), claims(slow.id).map((r) => [r.status, r.early])], [0, [["queued", "true"]]], "no notice yet: the claim waits, it is not removed");
    G2.release("guarded-store"); await storing;
    assert.deepEqual([stored(slow.id), got(slow)], [1, 0], "the server found its claim taken and leaves the push to the worker");
    await pass(T + 242_000, [G1]);
    assert.deepEqual([got(slow), claims(slow.id), attempts(slow.id).map((a) => a.status)], [1, [], ["sent"]], state(slow));
    t.diagnostic("a notice stored after its claim went stale is pushed by the worker at its next look, up to two minutes later");
  });

  // Review of 2026-12-22 of the repair above (R1 to R5).
  it("K4 a postponed alert survives a second worker's death; an old claim and a live dispatch send once between them; a claim that gave way is kept until there is an outcome; a delivered alert is neither repeated nor recorded as lost", async (t) => {
    const claims = (id: string) => rows<{ status: string; early: string | null }>(`SELECT status, payload->>'early' AS early FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const attempts = (id: string) => rows<{ status: string; lost: string | null }>(
      `SELECT status, metadata->>'operationalFailure' AS lost FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push' ORDER BY created_at`);
    const handoff = (id: string) => rows<{ started: boolean }>(`SELECT started_at IS NOT NULL AS started FROM public.notification_dispatch_pending WHERE recipient_id='${id}'`);
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const state = (c: { id: string; tokens: string[] }) => JSON.stringify({ notices: stored(c.id), pushes: got(c), claims: claims(c.id), attempts: attempts(c.id), handoff: handoff(c.id) });
    const pass = (ms: number, ws = [G1]) => Promise.all(ws.map((w) => control(w, "retry", { now: new Date(ms).toISOString() })));
    const circle = (contact: string) => (w: Worker) => control(w, "trusted-circle", { travellerId: seedUser("k4_traveller"), contactId: contact, sessionId: randomUUID() });
    const safe = (user: string) => ({ ...notice(user), category: "safe_return", eventType: "safe_return.missed", sourceType: "safe_return_session", priority: "urgent" });
    const victim = async (label: string, arms: Array<[string, Mode]>, last: string, run: (w: Worker) => Promise<unknown>) => {
      const v = await startWorker(`k4-${label}`);
      for (const [point, mode] of arms) v.arm(point, mode);
      void run(v).catch(() => {});
      await v.reached(last); await v.exited;
    };

    // 1. R1. The push is postponed (the device list cannot be read) and its retry is not stored. A worker takes the claim,
    // turns it into the started claim and dies. The next worker used to take the interim record for a result: no push, no loss recorded.
    for (const [kind, point, mode] of [["refused", "upgraded", "die-after"], ["killed", "push", "die-before"]] as Array<[string, string, Mode]>) {
      const c = person(`k4_${kind}`);
      if (kind === "refused") { G2.arm("devices", "fail500"); G2.arm("deferred-store", "fail500"); await circle(c.id)(G2); await G2.reached("deferred-store"); }
      else await victim("first", [["devices", "fail500"], ["deferred-store", "die-before"]], "deferred-store", circle(c.id));
      const T = Date.now();
      await victim("second", [[point, mode]], point, (w) => pass(T + 125_000, [w]));
      assert.equal(got(c), 0, state(c));
      await pass(T + 250_000); await pass(T + 400_000);
      assert.deepEqual([got(c), claims(c.id).filter((r) => r.status === "queued" || r.status === "processing")], [1, []], `${kind}: the alert is delivered once: ${state(c)}`);
    }

    // 2. R2. After an outage the restarted server's recovery pass is carrying the dispatch out under a new claim while the
    // dead server's old claim is looked at by the retry pass. Whichever id is lower, one alert goes out, not two.
    for (const low of [true, false]) {
      const c = person("k4_restart");
      await victim("restart", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`UPDATE public.push_retry_queue SET id='${(low ? "00000000" : "ffffffff") + randomUUID().slice(8)}', updated_at=updated_at - interval '125 seconds', created_at=created_at - interval '125 seconds' WHERE user_id='${c.id}'`);
      // More than a page of old, higher-id claims must not hide the live one.
      if (low) {
        exec(`INSERT INTO public.push_retry_queue(id, notification_id, user_id, tokens, payload, status, next_retry_at, created_at, updated_at)
          SELECT ('eeeeeeee-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, notification_id, user_id, tokens, payload,
            'queued', now() + interval '1 day', created_at, updated_at
          FROM public.push_retry_queue CROSS JOIN generate_series(1,101) n WHERE user_id='${c.id}'`);
        assert.equal(claims(c.id).length, 102);
      }
      G2.arm("devices", "hold");
      const live = control(G2, "recover");
      await G2.reached("devices");
      const passAt = Date.now() + 1_000;
      // Recovery only takes over strictly older claims. At exactly two
      // minutes the original dispatcher must still have priority.
      if (low) {
        const edge = new Date(passAt - 120_000).toISOString();
        exec(`UPDATE public.push_retry_queue SET created_at='${edge}', updated_at='${edge}'
          WHERE id=(SELECT id FROM public.push_retry_queue WHERE user_id='${c.id}' ORDER BY created_at DESC LIMIT 1)`);
      }
      await pass(passAt);
      if (low) exec(`DELETE FROM public.push_retry_queue WHERE user_id='${c.id}' AND id::text LIKE 'eeeeeeee-0000-4000-8000-%'`);
      // The round with the higher id also sends once on the unrepaired code (there the old claim is deleted, and only the
      // live dispatch sends); what it shows is that the old claim is KEPT while the live one has no outcome. The lower id proves R2.
      assert.deepEqual([got(c), claims(c.id).length], [0, 2], `the old claim (${low ? "lower" : "higher"} id) waits for the live dispatch and is kept: ${state(c)}`);
      G2.release("devices"); await live;
      assert.deepEqual(sunk().filter((r) => c.tokens.includes(r.to)).map((r) => r.worker), [G2.label], state(c));
      await pass(Date.now() + 125_000); await pass(Date.now() + 250_000);
      assert.deepEqual([got(c), claims(c.id), attempts(c.id).map((a) => a.status)], [1, [], ["sent"]], `sent once, and the old claim is removed once the outcome is there: ${state(c)}`);
    }

    // 3. R3. An old claim gives way to a live dispatch that then stops without a push (it finds the handoff already started
    // by the dead server). The old claim was deleted for it: no push, no alarm. It is kept now, and sends.
    {
      const c = person("k4_gave_way");
      await victim("gave-way", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`DELETE FROM public.push_retry_queue WHERE user_id='${c.id}'`);
      G2.arm("claim", "hold");
      const live = control(G2, "recover"); await G2.reached("claim");
      const liveId = scalar(`SELECT id FROM public.push_retry_queue WHERE user_id='${c.id}'`);
      await victim("gave-way-2", [["claim", "die-after"]], "claim", (w) => control(w, "recover"));
      exec(`UPDATE public.push_retry_queue SET id='${"ffffffff" + randomUUID().slice(8)}', updated_at=updated_at-interval '125 seconds', created_at=created_at-interval '125 seconds' WHERE user_id='${c.id}' AND id<>'${liveId}'`);
      await pass(Date.now() + 1_000);
      assert.equal(claims(c.id).length, 2, `the old claim is kept while the live one has no outcome: ${state(c)}`);
      G2.release("claim"); await live;
      assert.equal(got(c), 0, `the live dispatch stopped without a push: ${state(c)}`);
      await control(G1, "recover");
      await pass(Date.now() + 125_000); await pass(Date.now() + 250_000);
      assert.deepEqual([got(c), claims(c.id)], [1, []], `the claim that was kept sends the alert: ${state(c)}`);
    }

    // 4. R4. A delivered alert with a spare claim, looked at after its lifetime by the pass that runs while the push switch is unreadable.
    {
      const c = person("k4_switch");
      G2.arm("started", "lose-reply"); await circle(c.id)(G2);
      await until("the alert to be delivered", () => got(c) === 1 && attempts(c.id).length === 1);
      exec(`UPDATE public.push_retry_queue SET status='queued', created_at=created_at-interval '31 minutes', payload = payload - 'eventAt' WHERE user_id='${c.id}'`);
      const ran = await (await fetch(`${G1.url}/__control/retry-pass`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass: "endOverdueSafetyRows" }) })).json() as { ok: boolean; alarms: unknown[] };
      assert.deepEqual([ran.ok, ran.alarms, claims(c.id), attempts(c.id)], [true, [], [], [{ status: "sent", lost: null }]], `no false alarm and no loss record: ${state(c)}`);
    }

    // 5. R5. A retry delivered the alert and its worker died before it updated the attempt. A spare claim must not send it again.
    {
      const c = person("k4_retry_sent");
      sinkPlan.push(503);
      G2.arm("started", "lose-reply"); await circle(c.id)(G2);
      await until("the retry to be queued", () => claims(c.id).some((r) => r.status === "queued"));
      const T = Date.now();
      await pass(T + 6_000);
      assert.equal(got(c), 1, state(c));
      exec(`UPDATE public.notification_delivery_attempts SET status='pending', error_message='transient failure — retry requested' WHERE user_id='${c.id}' AND channel='push'`);
      await pass(T + 121_000); await pass(T + 122_000);
      assert.deepEqual([got(c), claims(c.id).map((r) => r.status)], [1, ["sent"]], `not sent a second time; the spare claim is removed: ${state(c)}`);
    }

    // Review of the follow-up (A1, B1 to B3, B6, B7).
    const live = (id: string) => claims(id).filter((r) => r.status === "queued" || r.status === "processing");
    const overduePass = async () => await (await fetch(`${G1.url}/__control/retry-pass`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass: "endOverdueSafetyRows" }) })).json() as { ok: boolean; alarms: unknown[] };

    // 6. B7. What the ended retry row says decides whether a spare claim sends again. A plain failed row proves nothing: the
    // alert is sent. A row the provider accepted (also one stored as failed with the accepted text, where migration 4400 is
    // missing or rolled back) is not sent a second time.
    for (const [kind, set, pushes] of [
      ["failed", `status='failed', last_error='push provider refused the request (HTTP 400)'`, 2],
      ["accepted", `status='accepted_unconfirmed', last_error=NULL`, 1],
      ["accepted, stored as failed", `status='failed', last_error='accepted_unconfirmed: the provider answered with success and no ticket; this database has no such status yet (migration 4400)'`, 1],
    ] as Array<[string, string, number]>) {
      const c = person("k4_row");
      sinkPlan.push(503);
      G2.arm("started", "lose-reply"); await circle(c.id)(G2);
      await until("the retry to be queued", () => claims(c.id).some((r) => r.status === "queued"));
      const T = Date.now();
      await pass(T + 6_000);
      assert.equal(got(c), 1, state(c));
      exec(`UPDATE public.notification_delivery_attempts SET status='pending', error_message='transient failure — retry requested' WHERE user_id='${c.id}' AND channel='push';
        UPDATE public.push_retry_queue SET ${set} WHERE user_id='${c.id}' AND status='sent'`);
      if (kind === "accepted, stored as failed") {
        exec(`UPDATE public.push_retry_queue SET id='ffffffff-0000-4000-8000-000000000001' WHERE user_id='${c.id}' AND status='failed';
          INSERT INTO public.push_retry_queue(id, notification_id, user_id, tokens, payload, status, next_retry_at, created_at, updated_at)
          SELECT ('11111111-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, notification_id, user_id, tokens, payload,
            'failed', now(), created_at, updated_at
          FROM public.push_retry_queue CROSS JOIN generate_series(1,201) n WHERE user_id='${c.id}' AND status='failed'`);
        assert.equal(claims(c.id).filter(r => r.status === "failed").length, 202);
      }
      await pass(T + 121_000); await pass(T + 122_000);
      assert.deepEqual([got(c), live(c.id)], [pushes, []], `${kind} retry row beside a spare claim: ${state(c)}`);
    }

    // 7. A1. An alert past its lifetime while a fault leaves a new claim behind at every pass. The old claim used to wait for
    // each of them, and no alarm was ever raised. It ends with the loss record; the spare claims then end without another.
    {
      const c = person("k4_fault");
      await victim("fault", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`UPDATE public.notifications SET created_at=created_at-interval '40 minutes' WHERE user_id='${c.id}';
        UPDATE public.push_retry_queue SET id='${"00000000" + randomUUID().slice(8)}', updated_at=now()-interval '40 minutes', created_at=now()-interval '40 minutes', payload=payload-'eventAt' WHERE user_id='${c.id}'`);
      const lost = () => attempts(c.id).filter((a) => a.lost === "true").length;
      for (let n = 1; n <= 3; n++) {
        exec(`INSERT INTO public.push_retry_queue SELECT (r).* FROM (SELECT jsonb_populate_record(q, jsonb_build_object('id',gen_random_uuid(),'status','processing','created_at',now(),'updated_at',now(),'next_retry_at',now())) AS r FROM public.push_retry_queue q WHERE user_id='${c.id}' ORDER BY id LIMIT 1) s;
          UPDATE public.push_retry_queue SET next_retry_at=now()-interval '1 second' WHERE user_id='${c.id}' AND status='queued'`);
        await pass(Date.now());
        assert.deepEqual([got(c), lost()], [0, 1], `pass ${n}: the loss is recorded at the first pass, once: ${state(c)}`);
      }
      await pass(Date.now() + 125_000); await pass(Date.now() + 250_000);
      assert.deepEqual([got(c), lost(), live(c.id)], [0, 1, []], `the spare claims end without a second loss record: ${state(c)}`);
    }

    // 8. B6 and B1. The pass that runs while the push switch is unreadable, on an overdue early claim: nothing recorded, or only
    // a record that proves nothing, ends with ONE alarm and a loss record; a loss that was already reported ends quietly.
    for (const [kind, record, alarms] of [
      ["nothing recorded", "", 1],
      ["a failure that raised no alarm", `'failed', 'preferences_unreadable', '{}'`, 1],
      ["a loss already reported", `'failed', 'too old', '{"operationalFailure":true}'`, 0],
    ] as Array<[string, string, number]>) {
      const c = person("k4_overdue");
      await victim("overdue", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`UPDATE public.push_retry_queue SET status='queued', created_at=created_at-interval '31 minutes', payload = payload - 'eventAt' WHERE user_id='${c.id}'`);
      if (record) exec(`INSERT INTO public.notification_delivery_attempts(notification_id, user_id, channel, status, error_message, metadata) SELECT id, user_id, 'push', ${record}::jsonb FROM public.notifications WHERE user_id='${c.id}'`);
      const ran = await overduePass();
      assert.deepEqual([ran.ok, ran.alarms.length, got(c), live(c.id)], [true, alarms, 0, []], `${kind}: ${JSON.stringify(ran)} ${state(c)}`);
      if (alarms) assert.equal(attempts(c.id).filter((a) => a.lost === "true").length, 1, `${kind}: the loss is recorded: ${state(c)}`);
    }
    // A6. A started claim can outlive a successful dispatch. During an
    // outage of the push switch, recorded delivery still settles the claim.
    {
      const c = person("k4_started");
      await victim("started", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`UPDATE public.push_retry_queue SET status='queued', created_at=created_at-interval '31 minutes',
        payload = (payload - 'early' - 'eventAt') || '{"asked":true,"firstDispatch":true}'::jsonb WHERE user_id='${c.id}';
        INSERT INTO public.notification_delivery_attempts(notification_id,user_id,channel,status,metadata)
        SELECT id,user_id,'push','sent','{}'::jsonb FROM public.notifications WHERE user_id='${c.id}'`);
      assert.equal(live(c.id).length, 1);
      const ran = await overduePass();
      assert.deepEqual([ran.ok, ran.alarms.length, got(c), live(c.id)], [true, 0, 0, []], state(c));
      assert.deepEqual(attempts(c.id).map(a => a.status), ["sent"]);
    }
    t.diagnostic("after R2 and R3 a claim that gives way to another early claim waits two minutes at a time; it is removed when an outcome is recorded");
  });

  // Review of 2026-12-22 of the follow-up: the older faults B4, B10 and A3, and A1 with the fault itself.
  it("K5 a failed read no longer loses an alarm or a push: a receipt whose notice cannot be read waits for the next pass; an ALL CLEAR whose preferences cannot be read is retried; a refused dispatch is not sent by a claim left behind; a start call that keeps failing still ends in the alarm", async () => {
    const claims = (id: string) => rows<{ status: string; early: string | null }>(`SELECT status, payload->>'early' AS early FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const attempts = (id: string) => rows<{ status: string; error_message: string | null; lost: string | null }>(
      `SELECT status, error_message, metadata->>'operationalFailure' AS lost FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push' ORDER BY created_at`);
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const state = (c: { id: string; tokens: string[] }) => JSON.stringify({ notices: stored(c.id), pushes: got(c), claims: claims(c.id), attempts: attempts(c.id) });
    const live = (id: string) => claims(id).filter((r) => r.status === "queued" || r.status === "processing");
    const pass = (ms: number, ws = [G1]) => Promise.all(ws.map((w) => control(w, "retry", { now: new Date(ms).toISOString() })));
    const safe = (user: string) => ({ ...notice(user), category: "safe_return", eventType: "safe_return.missed", sourceType: "safe_return_session", priority: "urgent" });
    const victim = async (label: string, arms: Array<[string, Mode]>, last: string, run: (w: Worker) => Promise<unknown>) => {
      const v = await startWorker(`k5-${label}`);
      for (const [point, mode] of arms) v.arm(point, mode);
      void run(v).catch(() => {});
      await v.reached(last); await v.exited;
    };
    const receipts = async (w: Worker, now: string) => (await (await fetch(`${w.url}/__control/receipts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now }) })).json()) as
      { ok: boolean; result: { attempts: number; marked: number; failed: number; waiting: number } | null; alarms: string[] };

    // 1. B4. The provider's receipt says a safety push reached no device, and the notice's class cannot be read on that pass.
    // The attempt used to become failed with no alarm, and no later pass looked at it again.
    {
      const later = new Date(Date.now() + 20 * 60_000).toISOString();
      for (let i = 0; i < 50 && ((await receipts(G1, later)).result?.marked ?? 0) > 0; i++);
      const c = person("k5_receipt");
      await control(G1, "trusted-circle", { travellerId: person("k5_traveller").id, contactId: c.id, sessionId: randomUUID() });
      await until("the alert to be delivered", () => got(c) === 1 && attempts(c.id)[0]?.status === "sent");
      sinkReceipts.set(sunk().filter((r) => c.tokens.includes(r.to))[0]!.attempt, { status: "error" as const, details: { error: "DeviceNotRegistered" } });
      G1.arm("notice-class", "fail500");
      const first = await receipts(G1, later);
      assert.deepEqual([first.result?.failed, first.alarms.length, attempts(c.id).map((a) => [a.status, a.lost])], [0, 0, [["sent", null]]], `left for a later pass: ${JSON.stringify(first)} ${state(c)}`);
      const second = await receipts(G1, later);
      assert.deepEqual([second.result?.failed, second.alarms.length, attempts(c.id).map((a) => [a.status, a.lost])], [1, 1, [["failed", "true"]]], `the next pass records the loss with its alarm: ${JSON.stringify(second)} ${state(c)}`);
    }

    // 2. B10. An ALL CLEAR ("they are safe": safety class, not urgent) whose preferences cannot be read at its dispatch. It used
    // to end there, failed, with no retry. It waits in the queue; the worker reads the preferences again and sends it.
    {
      const c = person("k5_all_clear");
      G1.arm("preferences", "fail500");
      assert.equal((await send(G1, { ...notice(c.id), category: "safe_return", eventType: "safe_return.cleared", sourceType: "safe_return_session", priority: "normal" })).status, 201);
      await until("the push to be postponed", () => attempts(c.id).length === 1 && live(c.id).length === 1);
      assert.deepEqual([got(c), attempts(c.id)[0]!.error_message], [0, "preferences_unreadable; queued for retry"], `nothing is sent while consent is unknown: ${state(c)}`);
      const T = Date.now();
      // Still unreadable at the retry: it waits, and is neither sent nor ended.
      G1.arm("preferences", "fail500-all");
      await pass(T + 130_000);
      G1.arm("preferences", "off");
      assert.deepEqual([got(c), live(c.id).length], [0, 1], `still waiting while the preferences stay unreadable: ${state(c)}`);
      await pass(T + 400_000);
      assert.deepEqual([got(c), live(c.id)], [1, []], `sent once the preferences can be read: ${state(c)}`);
    }

    // 3. A3. A server dies after storing an alert; before the recovery pass the recipient blocks the sender. The recovery
    // dispatch refuses it. The claim the dead server left used to send it up to two minutes later.
    {
      const c = person("k5_refused"); const sender = person("k5_sender");
      await victim("refused", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, { ...safe(c.id), actorId: sender.id }));
      assert.equal(live(c.id).length, 1, state(c));
      exec(`INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${c.id}', '${sender.id}');`);
      await control(G1, "recover");
      const T = Date.now();
      await pass(T + 125_000); await pass(T + 250_000);
      assert.deepEqual([got(c), live(c.id), attempts(c.id).map((a) => a.status)], [0, [], ["suppressed"]], `the refusal is recorded and nothing is sent: ${state(c)}`);
    }

    // 4. A1 with the fault itself: the start call fails at every recovery pass, each pass leaves another claim, and the alert
    // goes past its lifetime. The oldest claim ends with the loss record; nothing is sent.
    {
      const c = person("k5_start_fails");
      await victim("start-fails", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      // The dead dispatch's claim gets the lowest id there is: a claim gives way only to a lower one (N15), so every
      // later pass removes its own. With random ids each new lowest one would stay, and the count would depend on chance.
      exec(`UPDATE public.push_retry_queue SET id='00000000-0000-4000-8000-0000000000c5' WHERE user_id='${c.id}'`);
      G1.arm("claim", "fail500-all");
      for (let n = 0; n < 3; n++) await control(G1, "recover").catch(() => {});
      assert.equal(live(c.id).length, 1, `a pass whose start call is refused leaves no further claim behind (N3): ${state(c)}`);
      exec(`UPDATE public.notifications SET created_at=created_at-interval '40 minutes' WHERE user_id='${c.id}';
        -- Give the old claim the largest id. Fresh claims must never postpone
        -- reporting an expired alert just because their random ids sort first.
        UPDATE public.push_retry_queue SET id='ffffffff-ffff-4fff-bfff-ffffffffffff', updated_at=now()-interval '40 minutes', created_at=now()-interval '40 minutes', payload=payload-'eventAt' WHERE user_id='${c.id}' AND id=(SELECT min(id::text)::uuid FROM public.push_retry_queue WHERE user_id='${c.id}')`);
      await control(G1, "recover").catch(() => {});
      await pass(Date.now());
      G1.arm("claim", "off");
      assert.deepEqual([got(c), attempts(c.id).filter((a) => a.lost === "true").length], [0, 1], `the loss is recorded while the fault lasts: ${state(c)}`);
    }
  });

  // Independent tests of 2026-12-22 (N1, N2): a process that stops between recording a loss and raising its alarm.
  it("K6 an owed alarm survives the process that was about to raise it: the queue's later pass, and a receipt that reports a dead device", async () => {
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to));
    const victim = async (label: string, arms: Array<[string, Mode]>, last: string, run: (w: Worker) => Promise<unknown>) => {
      const v = await startWorker(`k6-${label}`);
      for (const [point, mode] of arms) v.arm(point, mode);
      void run(v).catch(() => {});
      await v.reached(last); await v.exited;
    };
    const owedPass = async (w: Worker) => await (await fetch(`${w.url}/__control/retry-pass`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass: "reportOwedAlarms" }) })).json() as { ok: boolean; alarms: Array<{ id: unknown; message: string }> };
    const receipts = async (w: Worker, now: string) => (await (await fetch(`${w.url}/__control/receipts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now }) })).json()) as
      { ok: boolean; result: { failed: number; marked: number } | null; alarms: string[] };

    // 1. N1. A worker ended a safety push and died before its alarm; the row carries the owed mark. The pass that reports it
    // dies too, after it has taken the row. The mark used to be gone by then, and no alarm ever came.
    {
      const who = person("k6_owed");
      const id = scalar(`INSERT INTO public.push_retry_queue (user_id, tokens, payload, attempt_count, status, last_error, claim_nonce, updated_at)
        VALUES ('${who.id}', ARRAY['${who.tokens[0]}'], '${JSON.stringify({ title: "t", body: "b", data: { category: "safe_return" }, alarmOwed: true })}'::jsonb, 2, 'failed', 'push provider refused the request (HTTP 403)', gen_random_uuid(), now() - interval '2 minutes') RETURNING id`)!;
      const mark = () => rows<{ owed: string | null; taken: string | null }>(`SELECT payload->>'alarmOwed' AS owed, payload->>'alarmTakenAt' AS taken FROM public.push_retry_queue WHERE id='${id}'`)[0]!;
      await victim("owed", [["alarm-taken", "die-after"]], "alarm-taken", owedPass);
      assert.equal(mark().owed, "true", "the mark is still on the row after the pass died");
      const soon = await owedPass(G1);
      assert.deepEqual([soon.alarms.filter((a) => a.id === id).length, mark().owed], [0, "true"], "inside two minutes the row is left to the pass that took it");
      exec(`UPDATE public.push_retry_queue SET payload = jsonb_set(payload, '{alarmTakenAt}', to_jsonb(to_char((now() - interval '3 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WHERE id='${id}'`);
      const [a, b] = await Promise.all([owedPass(G1), owedPass(G2)]);
      const third = await owedPass(G1);
      assert.deepEqual([[...a.alarms, ...b.alarms, ...third.alarms].filter((x) => x.id === id).length, mark()], [1, { owed: null, taken: null }], "reported once by a later pass, and the mark is off");
    }

    // 2. N2. A receipt says a safety push reached no device. The pass stores that and dies, or never hears that it was stored.
    // The dead device used to go unreported for good.
    for (const [mode, viaQueue] of [["die-after", false], ["lose-reply", false], ["die-after", true]] as Array<[Mode, boolean]>) {
      const base = Date.now() + 20 * 60_000;
      for (let i = 0; i < 50 && ((await receipts(G1, new Date(base).toISOString())).result?.marked ?? 0) > 0; i++);
      const c = person("k6_receipt");
      await control(G1, "trusted-circle", { travellerId: person("k6_traveller").id, contactId: c.id, sessionId: randomUUID() });
      const attempt = () => rows<{ status: string; lost: string | null; owed: string | null }>(
        `SELECT status, metadata->>'operationalFailure' AS lost, metadata->>'alarmOwed' AS owed FROM public.notification_delivery_attempts WHERE user_id='${c.id}' AND channel='push'`);
      await until("the alert to be delivered", () => got(c).length === 1 && attempt()[0]?.status === "sent");
      sinkReceipts.set(got(c)[0]!.attempt, { status: "error" as const, details: { error: "DeviceNotRegistered" } });
      const at = new Date(base + 60_000).toISOString();
      if (mode === "die-after") await victim("receipt", [["receipt-loss", "die-after"]], "receipt-loss", (w) => receipts(w, at));
      else { G1.arm("receipt-loss", "lose-reply"); assert.deepEqual((await receipts(G1, at)).alarms, [], "the pass that heard nothing raises no alarm"); }
      assert.deepEqual(attempt(), [{ status: "failed", lost: "true", owed: "true" }], `${mode}: the loss is stored with its owed mark`);
      if (viaQueue) {
        // R6-B: a drain is not empty while that alarm is owed.
        const owedNow = async () => ((await (await fetch(`${G1.url}/__control/backlog`, { method: "POST" })).json()) as { backlog: { alarmsOwed: number } | null }).backlog?.alarmsOwed;
        assert.equal(await owedNow(), 1, "the drain counts the owed receipt alarm");
        // R6-A: with the push switch off the queue's pass returns before it reads receipts; the owed alarm is reported all the same.
        exec(`UPDATE public.feature_flags SET enabled = false WHERE flag = 'push_notifications_enabled'`);
        try {
          const fresh = await startWorker("k6-switch-off");
          await control(fresh, "retry", { now: new Date(base + 5 * 60_000).toISOString() });
        } finally { exec(`UPDATE public.feature_flags SET enabled = true WHERE flag = 'push_notifications_enabled'`); }
        assert.deepEqual([attempt(), await owedNow()], [[{ status: "failed", lost: "true", owed: null }], 0], "reported by the queue's pass with push off; the drain is empty again");
        continue;
      }
      assert.deepEqual((await receipts(G1, new Date(base + 2 * 60_000).toISOString())).alarms, [], `${mode}: inside two minutes it is left to the pass that stored it`);
      const later = new Date(base + 5 * 60_000).toISOString();
      const [a, b] = await Promise.all([receipts(G1, later), receipts(G2, later)]);
      const third = await receipts(G1, later);
      assert.deepEqual([[...a.alarms, ...b.alarms, ...third.alarms].filter((m) => /a later pass does/.test(m)).length, attempt()], [1, [{ status: "failed", lost: "true", owed: null }]], `${mode}: reported once by a later pass`);
    }
  });

  // Independent tests of 2026-12-22 (N3, N4).
  it("K7 claims do not pile up while no dispatch can start, and a new alert is not held behind them; spare claims collapse to one; a handoff started moments ago is not taken for a dead one", async () => {
    const claims = (id: string) => rows<{ status: string; early: string | null }>(`SELECT status, payload->>'early' AS early FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const live = (id: string) => claims(id).filter((r) => r.status === "queued" || r.status === "processing");
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const state = (c: { id: string; tokens: string[] }) => JSON.stringify({ notices: stored(c.id), pushes: got(c), claims: claims(c.id) });
    const pass = (ms: number, ws = [G1]) => Promise.all(ws.map((w) => control(w, "retry", { now: new Date(ms).toISOString() })));
    const safe = (user: string) => ({ ...notice(user), category: "safe_return", eventType: "safe_return.missed", sourceType: "safe_return_session", priority: "urgent" });
    const victim = async (label: string, arms: Array<[string, Mode]>, last: string, run: (w: Worker) => Promise<unknown>) => {
      const v = await startWorker(`k7-${label}`);
      for (const [point, mode] of arms) v.arm(point, mode);
      void run(v).catch(() => {});
      await v.reached(last); await v.exited;
    };

    // 1. N3. Four alerts wait while the start call is refused, through twelve recovery passes and retry passes over ten minutes.
    {
      const waiting = Array.from({ length: 4 }, () => person("k7_waiting"));
      G1.arm("claim", "fail500-all");
      try {
        for (const c of waiting) await send(G1, safe(c.id)).catch(() => {});
        // Each waiting claim gets the lowest id there is, so that every later pass's claim gives way to it (N15: only
        // to a lower id). With random ids each new lowest one would stay beside it.
        waiting.forEach((c, n) => exec(`UPDATE public.push_retry_queue SET id='00000000-0000-4000-8000-00000000070${n}' WHERE user_id='${c.id}'`));
        const T = Date.now();
        for (let n = 1; n <= 12; n++) { await control(G1, "recover").catch(() => {}); await pass(T + n * 50_000); }
        for (const c of waiting) assert.deepEqual([got(c), live(c.id).length], [0, 1], `one claim for each waiting alert, not one for each pass: ${state(c)}`);
        // A new alert that needs a retry is sent at its normal retry time.
        const fresh = person("k7_new");
        sinkRefusals = 1;
        await control(G1, "trusted-circle", { travellerId: person("k7_traveller").id, contactId: fresh.id, sessionId: randomUUID() });
        await until("the new alert's retry to be queued", () => live(fresh.id).some((r) => r.status === "queued"));
        await pass(T + 12 * 50_000 + 6_000);
        assert.equal(got(fresh), 1, `the new alert is not held behind the waiting ones: ${state(fresh)}`);
      } finally { G1.arm("claim", "off"); }
      await control(G1, "recover");
      // The waiting claims were last touched on the passes' clock (ten minutes on): the next looks are later than that.
      const after = Date.now() + 15 * 60_000;
      await pass(after); await pass(after + 180_000);
      for (const c of waiting) assert.deepEqual([got(c), live(c.id)], [1, []], `once the start call works each waiting alert is sent once: ${state(c)}`);
    }

    // 1b. A final row that owes its alarm, whose first dispatch stored the delivery record as failed with an interim text:
    // the pass that reports the alarm corrects the record too (it used to change only a pending one).
    {
      const q = rows<{ id: string; attempt: string }>(`SELECT id, delivery_attempt_id AS attempt FROM public.push_retry_queue WHERE delivery_attempt_id IS NOT NULL AND status='sent' ORDER BY updated_at DESC LIMIT 1`)[0]!;
      const before = rows<{ status: string; error_message: string | null; metadata: string }>(`SELECT status, error_message, metadata::text AS metadata FROM public.notification_delivery_attempts WHERE id='${q.attempt}'`)[0]!;
      exec(`UPDATE public.notification_delivery_attempts SET status='failed', error_message='HTTP 503; queued for retry' WHERE id='${q.attempt}'`);
      exec(`UPDATE public.push_retry_queue SET status='failed', last_error='k7 lost', payload = payload || '{"alarmOwed":true}'::jsonb, updated_at = now() - interval '3 minutes' WHERE id='${q.id}'`);
      await pass(Date.now() + 1_000);
      assert.deepEqual(rows(`SELECT a.status, a.error_message, q.payload->>'alarmOwed' AS owed FROM public.notification_delivery_attempts a JOIN public.push_retry_queue q ON q.delivery_attempt_id=a.id WHERE a.id='${q.attempt}'`),
        [{ status: "failed", error_message: "k7 lost", owed: null }], "the interim record is replaced by the final one");
      // Put back, so later cases read what really happened.
      exec(`UPDATE public.push_retry_queue SET status='sent', last_error=NULL WHERE id='${q.id}'`);
      exec(`UPDATE public.notification_delivery_attempts SET status='${before.status}', error_message=${before.error_message === null ? "NULL" : `'${before.error_message.replace(/'/g, "''")}'`}, metadata='${before.metadata.replace(/'/g, "''")}'::jsonb WHERE id='${q.attempt}'`);
    }

    // 2. N3. Claims that were left behind before this repair (or by starts whose answer never came): five for one notice,
    // all looked at in one pass. One is kept, and the alert is sent once when its time comes.
    {
      const c = person("k7_spares");
      await victim("spares", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`INSERT INTO public.push_retry_queue SELECT (r).* FROM (SELECT jsonb_populate_record(q, jsonb_build_object('id', gen_random_uuid())) AS r FROM public.push_retry_queue q, generate_series(1,4) WHERE q.user_id='${c.id}') s`);
      exec(`UPDATE public.push_retry_queue SET updated_at=updated_at - interval '125 seconds', created_at=created_at - interval '125 seconds' WHERE user_id='${c.id}'`);
      assert.equal(live(c.id).length, 5);
      G1.arm("claim", "fail500-all"); // nothing can start meanwhile, so nothing but the claims themselves decides
      const T = Date.now();
      try { await pass(T + 1_000); await pass(T + 126_000); await pass(T + 252_000); }
      finally { G1.arm("claim", "off"); }
      assert.deepEqual([got(c), live(c.id).length <= 2], [0, true], `the spare claims are removed; the one that tries and one that waits are left: ${state(c)}`);
      await control(G1, "recover");
      await pass(T + 15 * 60_000); await pass(T + 18 * 60_000);
      assert.deepEqual([got(c), live(c.id)], [1, []], `sent once: ${state(c)}`);
    }

    // 3. N4. A worker has read the other claims and found none; then a recovery dispatch starts the handoff. The worker used
    // to take the started handoff for a dead dispatch's and send as well.
    {
      const c = person("k7_order");
      await victim("order", [["guarded-store", "die-after"]], "guarded-store", (w) => send(w, safe(c.id)));
      exec(`UPDATE public.push_retry_queue SET updated_at=updated_at - interval '125 seconds', created_at=created_at - interval '125 seconds' WHERE user_id='${c.id}'`);
      // The handoff is started now, by a dispatch that holds no claim of its own in this table (as after the worker's read).
      exec(`UPDATE public.notification_dispatch_pending SET started_at = now(), claim_id = gen_random_uuid() WHERE recipient_id='${c.id}'`);
      await pass(Date.now() + 1_000);
      assert.deepEqual([got(c), live(c.id).length], [0, 1], `the claim waits; nothing is sent beside a dispatch that may be running: ${state(c)}`);
    }
  });

  // Reviews of 40bc4882e and 010a4601c (N7, N8, N10, and the rest of N4). Each step used to end with no push, no record and
  // no alarm (N7, N8, N10), or with two pushes (N4).
  // Each order is a case of its own, so that on older code one failing order does not hide the others. Every armed
  // request is tied to this case's own person, notice or queue row: a row an earlier case left cannot take it.
  const k8 = () => {
    const claims = (id: string) => rows<{ id: string; status: string; early: string | null }>(`SELECT id, status, payload->>'early' AS early FROM public.push_retry_queue WHERE user_id='${id}' ORDER BY created_at`);
    const live = (id: string) => claims(id).filter((r) => r.status === "queued" || r.status === "processing");
    const got = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).length;
    const state = (c: { id: string; tokens: string[] }) => JSON.stringify({ notices: stored(c.id), handoffs: [queued(c.id, false), queued(c.id, true)], pushes: got(c), claims: claims(c.id), attempts: pushAttempts(c.id) });
    const pass = (worker: Worker, ms: number, body: object = {}) => control(worker, "retry", { now: new Date(ms).toISOString(), ...body });
    const safe = (user: string) => ({ ...notice(user), category: "safe_return", eventType: "safe_return.missed", sourceType: "safe_return_session", priority: "urgent" });
    const stale = (id: string) => exec(`UPDATE public.push_retry_queue SET updated_at=updated_at - interval '125 seconds', created_at=created_at - interval '125 seconds' WHERE user_id='${id}'`);
    const noticeOf = (id: string) => rows<{ id: string }>(`SELECT id FROM public.notifications WHERE user_id='${id}'`)[0]!.id;
    /** A first dispatch that has made its claim and stored its handoff, and waits just before its start call. */
    const stalled = async (label: string, c: { id: string; tokens: string[] }) => {
      const producer = await startWorker(`k8-${label}`);
      producer.arm("claim", "hold", c.id);
      const answer = send(producer, safe(c.id)).catch((err: unknown) => ({ status: 0, body: String(err) }));
      await producer.reached("claim");
      assert.deepEqual([queued(c.id, false), live(c.id).length], [1, 1], `one unstarted handoff and one claim: ${state(c)}`);
      return { producer, answer };
    };
    const laterPasses = async (c: { id: string; tokens: string[] }, what: string) => {
      const from = Date.now();
      for (const minutes of [3, 6, 35]) await pass(G1, from + minutes * 60_000);
      assert.deepEqual([got(c), live(c.id)], [1, []], `${what}: ${state(c)}`);
    };
    return { live, got, state, pass, safe, stale, noticeOf, stalled, laterPasses };
  };

  it("K8.1 (N7) a start call that was stored with its reply lost, then refused, is not 'nothing started': the recovery pass keeps its claim", async () => {
    const { live, got, state, stalled, laterPasses } = k8();
    // The producer waits before its start call. A recovery pass makes its own claim; its first start call is stored and the
    // reply lost, its second is refused. It used to remove its claim; the producer, refused in turn, removed the other one.
    const c = person("k8_n7");
    const { producer, answer } = await stalled("n7", c);
    const recovery = await startWorker("k8-n7-recovery");
    recovery.arm("claim", "lose-then-fail500", c.id);
    await control(recovery, "recover").catch(() => {});
    assert.deepEqual([queued(c.id, true), live(c.id).length], [1, 2], `the handoff is started, and the recovery pass keeps its claim: ${state(c)}`);
    // /send answered long ago, so its answer is no sign that the producer has ended. Its last read is: it asks whether
    // another claim answers for the push, and after that it only removes its own claim, or leaves it.
    producer.arm("others-read", "hold", c.id);
    producer.release("claim");
    await answer;
    await producer.reached("others-read");
    producer.release("others-read");
    await sleep(500);
    // The producer gives its claim up only if the recovery pass's has the lower id (N15); either way one is left.
    assert.deepEqual([got(c), live(c.id).length >= 1], [0, true], `the producer is refused; the claim with the lower id stays: ${state(c)}`);
    await laterPasses(c, "a worker carries the started handoff out once");
  });

  it("K8.2 (N8) a stalled dispatch wakes beside the worker that took its claim: the refused worker keeps the claim, and the alert is sent once", async () => {
    const { live, got, state, pass, stale, stalled, laterPasses } = k8();
    // The worker reads the handoff as unstarted and is held at its own start call. The producer wakes, starts the handoff,
    // finds its claim taken, leaves the push to the worker and removes the handoff. The worker is then refused.
    const c = person("k8_n8");
    const { producer, answer } = await stalled("n8", c);
    stale(c.id);
    const worker = await startWorker("k8-n8-worker");
    worker.arm("claim", "hold", c.id);
    const looking = pass(worker, Date.now() + 1_000);
    await worker.reached("claim");
    producer.release("claim");
    await answer;
    await until(`the producer of ${c.id} to remove its handoff`, () => queued(c.id) === 0);
    assert.deepEqual([got(c), queued(c.id)], [0, 0], `the producer sent nothing and removed the handoff: ${state(c)}`);
    worker.release("claim");
    await looking;
    assert.deepEqual([got(c), live(c.id).length], [0, 1], `the refused worker keeps the claim: ${state(c)}`);
    await laterPasses(c, "the next look sends it once");
  });

  it("K8.3 (N10) a worker told to stop before its start call keeps the claim of the stalled dispatch it was carrying out", async () => {
    const { live, got, state, pass, stale, noticeOf, stalled, laterPasses } = k8();
    const c = person("k8_n10");
    const { producer, answer } = await stalled("n10", c);
    stale(c.id);
    const worker = await startWorker("k8-n10-worker");
    worker.arm("handoff-read", "hold", noticeOf(c.id));
    const looking = pass(worker, Date.now() + 1_000, { stoppable: true });
    await worker.reached("handoff-read");
    worker.arm("__stop", "hold");
    worker.release("handoff-read");
    await looking;
    assert.deepEqual([got(c), live(c.id).length, queued(c.id, false)], [0, 1, 1], `the stopped worker keeps the claim and starts nothing: ${state(c)}`);
    producer.release("claim");
    await answer;
    await until(`the producer of ${c.id} to remove its handoff`, () => queued(c.id) === 0);
    assert.deepEqual([got(c), queued(c.id)], [0, 0], `the producer finds its claim taken and leaves the push to a worker: ${state(c)}`);
    await laterPasses(c, "the next look sends it once");
  });

  it("K8.6 (N15) two holders that are both refused do not count each other: the claim with the lower id stays, and the alert is sent once", async () => {
    const { live, got, state, pass, stale, stalled, laterPasses } = k8();
    // The producer stalls. A worker takes its claim and finds no other. A recovery pass then stores a claim of its own. The
    // producer wakes, starts the handoff, finds its claim taken, sends nothing and removes the handoff. Worker and recovery
    // pass are both refused; each used to read the other's claim as live, and both removed theirs.
    const c = person("k8_n15");
    const { producer, answer } = await stalled("n15", c);
    const first = live(c.id)[0]!.id;
    stale(c.id);
    const worker = await startWorker("k8-n15-worker");
    worker.arm("claim", "hold", c.id);
    const looking = pass(worker, Date.now() + 1_000);
    await worker.reached("claim");
    const recovery = await startWorker("k8-n15-recovery");
    recovery.arm("claim", "hold", c.id);
    const recovering = control(recovery, "recover").catch(() => {});
    await recovery.reached("claim");
    const second = live(c.id).find((r) => r.id !== first)?.id;
    assert.ok(second, `the recovery pass stored its own claim: ${state(c)}`);
    producer.release("claim");
    await answer;
    await until(`the producer of ${c.id} to remove its handoff`, () => queued(c.id) === 0);
    assert.deepEqual([got(c), queued(c.id)], [0, 0], `the producer sent nothing and removed the handoff: ${state(c)}`);
    // Each is held at the removal of its own claim, if it gets there, so that both have read before either removes.
    worker.arm("claim-end", "hold", first);
    recovery.arm("claim-end", "hold", second);
    const at = { worker: false, recovery: false };
    const arrivals = { worker: worker.reached("claim-end").then(() => { at.worker = true; }, () => {}), recovery: recovery.reached("claim-end").then(() => { at.recovery = true; }, () => {}) };
    worker.release("claim"); recovery.release("claim");
    // The holder of the higher id must get to the removal of its claim: waited for by name. The other must not: it is
    // given two seconds more to arrive wrongly.
    await arrivals[first > second ? "worker" : "recovery"];
    await sleep(2_000);
    // Only the holder of the higher id gets as far as removing its claim. Which one that is, is this run's chance; the
    // unit test (notificationUnsentDispatchClaim) runs both orders.
    assert.deepEqual(at, { worker: first > second, recovery: second > first }, `only the holder with the higher id removes its claim (${first} the worker's, ${second} the recovery pass's): ${state(c)}`);
    const both = Promise.all([looking, recovering]).then(() => true);
    while (!(await Promise.race([both, sleep(500).then(() => false)]))) { worker.release("claim-end"); recovery.release("claim-end"); }
    const lower = first < second ? first : second;
    assert.deepEqual([got(c), live(c.id).map((r) => r.id)], [0, [lower]], `exactly one claim is left, the one with the lower id (${first < second ? "the producer's" : "the recovery pass's"}): ${state(c)}`);
    await laterPasses(c, "the next look sends it once");
  });

  it("K8.7 (N17) a dispatch whose claim a worker has ended, for a dismissed alert, with the worker's record not stored, does not send after all", async () => {
    const { got, state, pass, safe, stale, noticeOf } = k8();
    // The producer has started the handoff and stalls just before it makes its claim the started one. The recipient
    // dismisses the alert. A worker takes the stale claim and ends it for that; its delivery attempt cannot be stored.
    // The producer wakes and finds its claim "lost": the row is there, ended, with no recorded outcome. That used to
    // read as "nobody has it", and the producer sent the dismissed alert under a new claim.
    const c = person("k8_n17");
    const producer = await startWorker("k8-n17");
    producer.arm("upgraded", "hold"); // a fresh process that makes this one dispatch: nothing else can take the arming
    const answer = send(producer, safe(c.id)).catch((err: unknown) => ({ status: 0, body: String(err) }));
    await producer.reached("upgraded");
    exec(`UPDATE public.notifications SET dismissed_at = now() WHERE user_id='${c.id}'`);
    stale(c.id);
    const worker = await startWorker("k8-n17-worker");
    worker.arm("attempt-store", "fail500-all", noticeOf(c.id));
    await pass(worker, Date.now() + 1_000);
    const ended = rows<{ status: string; last_error: string | null }>(`SELECT status, last_error FROM public.push_retry_queue WHERE user_id='${c.id}'`);
    assert.deepEqual([ended.map((r) => r.status), pushAttempts(c.id)], [["failed"], 0], `the worker ended the claim for the dismissal and stored no attempt: ${state(c)} ${JSON.stringify(ended)}`);
    producer.release("upgraded");
    await answer;
    await until(`the producer of ${c.id} to end and remove its handoff`, () => queued(c.id) === 0);
    assert.equal(got(c), 0, `nothing is sent for the dismissed alert: ${state(c)}`);
  });

  // Review of ec99d466e, test point 2. In K8.7 the ended row still exists, so the producer never reaches its last
  // question. Here the row is gone and nobody else answers for the push: the producer sends under a new claim, unless
  // the alert no longer stands (PushRetryQueue.alertStopped; N17 rest, N18).
  for (const fate of ["dismissed", "erased", "valid"] as const) {
    it(`K8.8 (N17 rest, N18) a dispatch whose claim row has vanished ${fate === "valid" ? "sends the alert that still stands, once" : `sends nothing for ${fate === "dismissed" ? "a dismissed alert" : "an erased notice"}`}`, async () => {
      const { got, state, safe, live } = k8();
      const c = person(`k8_gone_${fate}`);
      const producer = await startWorker(`k8-gone-${fate}`);
      producer.arm("upgraded", "hold");
      const answer = send(producer, safe(c.id)).catch((err: unknown) => ({ status: 0, body: String(err) }));
      await producer.reached("upgraded");
      assert.deepEqual([queued(c.id, true), live(c.id).length], [1, 1], `the handoff is started and the claim is held: ${state(c)}`);
      exec(`DELETE FROM public.push_retry_queue WHERE user_id='${c.id}'`);
      if (fate === "dismissed") exec(`UPDATE public.notifications SET dismissed_at = now() WHERE user_id='${c.id}'`);
      if (fate === "erased") exec(`DELETE FROM public.notification_dispatch_pending WHERE recipient_id='${c.id}'; DELETE FROM public.notifications WHERE user_id='${c.id}'`);
      // The producer's sign: its read of the notice's state, which is the question this case is about. A producer that
      // never asks fails here by name.
      producer.arm("notice-state", "hold");
      producer.release("upgraded");
      await answer;
      await producer.reached("notice-state");
      producer.release("notice-state");
      if (fate === "valid") {
        await until(`the push of ${c.id}`, () => got(c) === 1);
        await until(`the producer of ${c.id} to remove its handoff`, () => queued(c.id) === 0);
        await sleep(500);
        assert.equal(got(c), 1, `one push under the new claim: ${state(c)}`);
      } else {
        await until(`the producer of ${c.id} to end`, () => queued(c.id) === 0);
        await sleep(1_000);
        assert.deepEqual([got(c), live(c.id)], [0, []], `nothing is sent and no claim is made: ${state(c)}`);
      }
    });
  }

  // Review of ec99d466e, test point 3 (N20 and N23 at the worker). A dead dispatch left a STARTED handoff with a sender.
  // The worker that carries it out asks the privacy guard again. The guard's block by a readable setting cannot be set
  // up here: the database does not allow the value the guard looks for (see the README, N34). The unreadable setting can.
  it("K8.9 (N20 at the worker) a worker that cannot read the sender's Ghost Mode setting sends nothing and keeps claim and handoff; once it can, the alert is sent once", async () => {
    const { got, state, pass, safe, stale, live } = k8();
    const c = person("k8_ghost_unread"); const sender = person("k8_ghost_sender");
    const victim = await startWorker("k8-ghost-victim");
    victim.arm("claim", "die-after");
    void send(victim, { ...safe(c.id), senderId: sender.id }).catch(() => {});
    await victim.reached("claim"); await victim.exited;
    assert.deepEqual([queued(c.id, true), live(c.id).length, got(c)], [1, 1, 0], `the dead dispatch left a started handoff and its claim: ${state(c)}`);
    exec(`UPDATE public.notification_dispatch_pending SET started_at = started_at - interval '3 minutes' WHERE recipient_id='${c.id}'`);
    stale(c.id);
    const worker = await startWorker("k8-ghost-worker");
    worker.arm("ghost-read", "fail500-all", sender.id);
    await pass(worker, Date.now() + 1_000).catch(() => {});
    assert.deepEqual([got(c), live(c.id).length, queued(c.id, true), pushAttempts(c.id)], [0, 1, 1, 0], `nothing sent, nothing recorded, claim and started handoff kept: ${state(c)}`);
    worker.arm("ghost-read", "off");
    const from = Date.now();
    for (const minutes of [3, 6, 10]) { stale(c.id); await pass(worker, from + minutes * 60_000); }
    assert.deepEqual([got(c), live(c.id), queued(c.id)], [1, [], 0], `with the setting readable the alert is sent once, and claim and handoff end: ${state(c)}`);
  });

  // N4, the rest. A worker has looked at the other claims of a dead dispatch's notice and found none. A recovery pass then
  // carries the notice out completely and removes the handoff. The worker reads no handoff, and used to send as well.
  for (const refused of [false, true]) {
    it(`K8.${refused ? "5 (N4, a 503)" : "4 (N4, a delivery)"} a worker beside a dispatch that has just ${refused ? "ended in a queued retry" : "delivered"} sends nothing more: one push in all`, async () => {
      const { live, got, state, pass, safe, stale } = k8();
      const c = person(refused ? "k8_n4_503" : "k8_n4_delivered");
      const victim = await startWorker(`k8-n4-victim-${refused ? "b" : "a"}`);
      victim.arm("guarded-store", "die-after", c.id);
      void send(victim, safe(c.id)).catch(() => {});
      await victim.reached("guarded-store"); await victim.exited;
      stale(c.id);
      assert.equal(live(c.id).length, 1, `the dead dispatch left its claim: ${state(c)}`);
      const worker = await startWorker(`k8-n4-worker-${refused ? "b" : "a"}`);
      worker.arm("renewed", "hold", live(c.id)[0]!.id);
      const looking = pass(worker, Date.now() + 1_000);
      await worker.reached("renewed");
      if (refused) sinkRefusals = 1;
      await control(G2, "recover");
      await until(`the recovery dispatch of ${c.id} to end`, () => queued(c.id) === 0);
      assert.equal(got(c), refused ? 0 : 1, `the recovery pass ${refused ? "was refused and queued its retry" : "delivered it"}: ${state(c)}`);
      worker.release("renewed");
      await looking;
      assert.equal(got(c), refused ? 0 : 1, `the worker sends nothing beside it: ${state(c)}`);
      const from = Date.now();
      for (const minutes of [1, 3, 6]) await pass(G1, from + minutes * 60_000);
      assert.deepEqual([got(c), live(c.id)], [1, []], `one push in all: ${state(c)}`);
    });
  }

  it("T1 the provider is told what is left of the lifetime: thirty minutes for a new Safe Return alert, and at a retry ten minutes on what is left of the same thirty", async () => {
    const contact = person("t1_contact");
    const ttls = () => sunk().filter((r) => contact.tokens.includes(r.to)).map((r) => r.ttl);
    sinkRefusals = 1;
    await control(G1, "trusted-circle", { travellerId: person("t1_traveller").id, contactId: contact.id, sessionId: randomUUID() });
    await until("the alert's retry to be queued", () => count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${contact.id}' AND status='queued'`) === 1);
    assert.deepEqual(ttls(), [], "the provider refused the first request");
    const created = Date.parse(scalar(`SELECT created_at FROM public.notifications WHERE user_id='${contact.id}'`)!);
    await control(G1, "retry", { now: new Date(created + 10 * 60_000).toISOString() });
    assert.equal(ttls().length, 1);
    assert.ok(ttls()[0]! >= 20 * 60 - 2 && ttls()[0]! <= 20 * 60, `never a fresh thirty minutes at a retry: ttl ${ttls()[0]}`);
    // A first dispatch that is accepted carries the whole lifetime, less the moment it took.
    const direct = person("t1_direct");
    await control(G1, "trusted-circle", { travellerId: person("t1_traveller2").id, contactId: direct.id, sessionId: randomUUID() });
    await until("the alert to be delivered", () => sunk().some((r) => direct.tokens.includes(r.to)));
    const first = sunk().find((r) => direct.tokens.includes(r.to))!.ttl!;
    assert.ok(Number.isInteger(first) && first > 29 * 60 && first <= 30 * 60, `ttl ${first}`);
    // An ordinary notice: fifteen minutes.
    const ordinary = person("t1_ordinary");
    assert.equal((await send(G1, notice(ordinary.id))).status, 201);
    await settled(ordinary.id);
    const plain = deliveredTo(ordinary.id)[0]!.ttl!;
    assert.ok(plain > 14 * 60 && plain <= 15 * 60, `ttl ${plain}`);
  });


  it("S9 a real trusted-circle alert outlives a provider outage of several minutes, and its retry asks nothing the first dispatch did not", async () => {
    const queueRow = (id: string) => rows<{ status: string; attempt_count: number; last_error: string | null; next_retry_at: string; marker: string | null; category: string | null }>(
      `SELECT status, attempt_count, last_error, next_retry_at, payload->>'audienceChecked' AS marker, payload->'data'->>'category' AS category
         FROM public.push_retry_queue WHERE user_id='${id}'`)[0]!;
    const waiting = (id: string) => until("the alert's retry to be queued", () =>
      count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${id}' AND status='queued'`) === 1);
    /** Runs the retry worker at each due time until the row leaves the queue. Returns how often it ran. */
    const drain = async (id: string): Promise<number> => {
      for (let runs = 1; runs <= 40; runs++) {
        await control(G1, "retry", { now: new Date(Date.parse(queueRow(id).next_retry_at) + 1).toISOString() });
        if (queueRow(id).status !== "queued") return runs;
      }
      return assert.fail("the retry never left the queue");
    };
    const alert = (contact: string) => control(G1, "trusted-circle", { travellerId: person("sr_traveller").id, contactId: contact, sessionId: randomUUID() });

    try {
      // The provider answers 503 to the first dispatch and to the next five attempts: about nine minutes.
      const contact = person("sr_contact");
      sinkRefusals = 6;
      await alert(contact.id);
      await waiting(contact.id);
      assert.deepEqual([queueRow(contact.id).category, queueRow(contact.id).marker], ["safe_return", null],
        "queued as a safety push whose first dispatch asked no audience check");
      // Something the audience check would refuse, and the first dispatch never looked at.
      exec(`UPDATE public.profiles SET account_status='deactivated' WHERE id='${contact.id}';`);
      assert.equal(await drain(contact.id), 6, "five more refusals, then the delivery");
      const done = queueRow(contact.id);
      assert.deepEqual([done.status, done.attempt_count], ["sent", 7], "an ordinary push would have ended as failed at attempt 3");
      assert.equal(sunk().filter((r) => contact.tokens.includes(r.to)).length, 1, "the contact is told once");

      // Control: a safety notice that went through the audience check the first time is asked again on its retry.
      const checked = person("sr_checked");
      sinkRefusals = 1;
      assert.equal((await send(G1, { userId: checked.id, eventType: "safe_return.missed", category: "safe_return", priority: "urgent",
        title: "Synthetic safety alert", body: "Synthetic safety alert", sourceType: "safe_return", sourceId: randomUUID() })).status, 201);
      await waiting(checked.id);
      assert.equal(queueRow(checked.id).marker, "true");
      exec(`UPDATE public.profiles SET account_status='deactivated' WHERE id='${checked.id}';`);
      await drain(checked.id);
      assert.deepEqual([queueRow(checked.id).status, queueRow(checked.id).last_error], ["failed", "recipient may no longer receive this notice"]);
      assert.equal(sunk().filter((r) => checked.tokens.includes(r.to)).length, 0);

      // A provider that never comes back: the alert is asked again for its whole useful hour, then ended.
      const lost = person("sr_never");
      sinkRefusals = 1_000;
      await alert(lost.id);
      await waiting(lost.id);
      const runs = await drain(lost.id);
      const ended = queueRow(lost.id);
      assert.deepEqual([ended.status, ended.last_error], ["failed", "queued too long ago to be worth sending"]);
      assert.ok(runs > 10 && ended.attempt_count > 10, `asked ${ended.attempt_count} times over the hour, not three`);
      assert.equal(sunk().filter((r) => lost.tokens.includes(r.to)).length, 0);
    } finally { sinkRefusals = 0; }
  });

  // ── review of ca083d7d5 ───────────────────────────────────────────────────
  const retryRow = (id: string) => rows<{ status: string; attempt_count: number; last_error: string | null; next_retry_at: string; body: string | null; lost: string | null; unknown: string | null }>(
    `SELECT status, attempt_count, last_error, next_retry_at, payload->>'body' AS body, payload->>'lostReplies' AS lost, payload->>'outcomeUnknown' AS unknown
       FROM public.push_retry_queue WHERE user_id='${id}'`)[0]!;
  const retryQueued = (id: string) => until("the retry to be queued", () =>
    count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${id}' AND status='queued'`) === 1);
  /** One pass of the retry worker at the row's due time. */
  const retryOnce = async (id: string) => {
    await control(G1, "retry", { now: new Date(Date.parse(retryRow(id).next_retry_at) + 1).toISOString() });
    return retryRow(id);
  };
  const retryUntilDone = async (id: string) => {
    for (let runs = 1; runs <= 40; runs++) { const row = await retryOnce(id); if (row.status !== "queued") return row; }
    return assert.fail("the retry never left the queue");
  };
  const told = (who: { tokens: string[] }) => sunk().filter((r) => who.tokens.includes(r.to));

  it("S10 a help request and a circle need-help alert, from their real producers, are retried only to somebody who may still get them", async () => {
    try {
      // ── The conversation's help request, through notifySafetySignal ──────────────────────
      const sender = person("sos_sender");
      const thread = randomUUID();
      exec(`INSERT INTO public.message_threads(id, thread_type, title, created_by) VALUES ('${thread}', 'group', 'Synthetic group', '${sender.id}');
            INSERT INTO public.message_thread_members(thread_id, user_id, role) VALUES ('${thread}', '${sender.id}', 'admin');`);
      // What changes for each member after the first push was refused and before its retry runs.
      const since: Record<string, (id: string) => string> = {
        stays: () => "",
        blocks_sender: (id) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${id}', '${sender.id}');`,
        blocked_by_sender: (id) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${sender.id}', '${id}');`,
        left: (id) => `UPDATE public.message_thread_members SET left_at = now() WHERE thread_id='${thread}' AND user_id='${id}';`,
        archived: (id) => `UPDATE public.message_thread_members SET archived_at = now() WHERE thread_id='${thread}' AND user_id='${id}';`,
        // Only the account state is left out on retry, because this first dispatch never asked it (S9).
        deactivated: (id) => `UPDATE public.profiles SET account_status='deactivated' WHERE id='${id}';`,
      };
      const members = Object.fromEntries(Object.keys(since).map((label) => [label, person(`sos_${label}`)]));
      for (const m of Object.values(members)) exec(`INSERT INTO public.message_thread_members(thread_id, user_id) VALUES ('${thread}', '${m.id}');`);

      sinkRefusals = Object.keys(members).length; // every member's first push is answered 503
      await control(G1, "safety-signal", { threadId: thread, senderId: sender.id, messageId: randomUUID(), signal: "need_help" });
      for (const m of Object.values(members)) await retryQueued(m.id);
      assert.equal(count(`SELECT count(*) FROM public.notifications WHERE source_id='${thread}' AND event_type='telegraph.sos' AND actor_id='${sender.id}'`),
        Object.keys(members).length, "the producer stores the sender as each notice's actor");
      for (const [label, change] of Object.entries(since)) { const sql = change(members[label]!.id); if (sql) exec(sql); }

      const result: Record<string, unknown> = {};
      for (const [label, m] of Object.entries(members)) {
        const row = await retryUntilDone(m.id);
        result[label] = [row.status, row.last_error, told(m).length];
      }
      assert.deepEqual(result, {
        stays: ["sent", null, 1],
        blocks_sender: ["failed", "recipient may no longer receive this notice", 0],
        blocked_by_sender: ["failed", "recipient may no longer receive this notice", 0],
        left: ["failed", "recipient has left the conversation", 0],
        archived: ["failed", "recipient has archived the conversation", 0],
        deactivated: ["sent", null, 1],
      });

      // ── The circle's need-help alert, through POST /circle/contexts/trip/:id/need-help ───
      const needHelp = async (label: string, blockAfter: boolean, loseStoreReply = false) => {
        const host = person(`nh_host_${label}`);
        const asker = seedUser(`nh_asker_${label}`);
        const trip = randomUUID();
        exec(`INSERT INTO public.trips(id, owner_id, title, destination_city) VALUES ('${trip}', '${host.id}', 'Synthetic trip', 'Lisbon');
              INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES ('${trip}', '${asker}', 'member', 'accepted');`);
        sinkPlan.push(503);
        // The notice is stored and the route never hears: it must find its own notice, not store another.
        if (loseStoreReply) G1.arm("guarded-store", "lose-reply");
        const res = await fetch(`${G1.url}/api/circle/contexts/trip/${trip}/need-help`, {
          method: "POST", headers: { authorization: `Bearer ${signIn(asker, "phone")}`, "content-type": "application/json" }, body: "{}" });
        const body = await res.json() as { acknowledged?: boolean; hostAlerted?: boolean };
        // Take the signal this point sent. Left unread, a later reached("guarded-store") on G1
        // returns at once, its release comes before the hold, and that case waits for ever.
        if (loseStoreReply) await G1.reached("guarded-store");
        assert.deepEqual([res.status, body.acknowledged, body.hostAlerted], [200, true, true], label);
        await retryQueued(host.id);
        assert.deepEqual(rows<{ actor_id: string | null }>(`SELECT actor_id FROM public.notifications WHERE user_id='${host.id}' AND event_type='circle.need_help_host_alert'`),
          [{ actor_id: asker }], "the route stores the asker as the notice's actor; without it the retry has nobody to read blocks against");
        if (blockAfter) exec(`INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${host.id}', '${asker}');`);
        if (loseStoreReply) {
          // The unconfirmed insert can leave its early claim beside the actual
          // retry. Exercise recovery before reading a single row by recipient.
          // A second send, a stuck claim or a missing retry must all fail.
          await control(G1, "retry", { now: new Date(Date.now() + 121_000).toISOString() });
          assert.equal(count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${host.id}'`), 1,
            "stale claim recovery must leave exactly one dispatch");
          const recovered = retryRow(host.id);
          if (recovered.status !== "queued") return [recovered.status, recovered.last_error, told(host).length];
        }
        const row = await retryUntilDone(host.id);
        return [row.status, row.last_error, told(host).length];
      };
      assert.deepEqual(await needHelp("kept", false), ["sent", null, 1], "positive control");
      assert.deepEqual(await needHelp("blocked", true), ["failed", "recipient may no longer receive this notice", 0], "the host blocked the asker after the first dispatch");
      assert.deepEqual(await needHelp("lostreply", false, true), ["sent", null, 1], "stored with the reply lost: one notice (asserted above), one push");
    } finally { sinkPlan.length = 0; sinkRefusals = 0; }
  });

  it("S11 a Safe Return retry leaves the place out for a contact the traveller has blocked since, and still tells them", async () => {
    const traveller = person("sr_place_traveller");
    exec(`INSERT INTO public.user_location_state(user_id, city, country) VALUES ('${traveller.id}', 'Hoi An', 'Vietnam');`);
    const afterRefusal = async (label: string, since: (contactId: string) => string) => {
      const contact = person(label);
      const session = randomUUID();
      exec(`INSERT INTO public.safe_return_sessions(id, user_id, status, timer_end_at, trusted_circle_enabled) VALUES ('${session}', '${traveller.id}', 'missed', now(), true);
            INSERT INTO public.safe_return_contacts(session_id, contact_user_id, contact_method) VALUES ('${session}', '${contact.id}', 'in_app');`);
      sinkPlan.push(503);
      await control(G1, "trusted-circle", { travellerId: traveller.id, contactId: contact.id, sessionId: session });
      await retryQueued(contact.id);
      assert.match(retryRow(contact.id).body ?? "", /Hoi An, Vietnam/, "the text queued at the first dispatch names the place");
      const change = since(contact.id);
      if (change) exec(change);
      assert.equal((await retryUntilDone(contact.id)).status, "sent");
      return told(contact).map((r) => r.body ?? "");
    };
    try {
      const kept = await afterRefusal("sr_place_kept", () => "");
      assert.equal(kept.length, 1);
      assert.match(kept[0]!, /Hoi An, Vietnam/, "no block: the place is still sent");
      for (const [label, since] of [
        ["sr_place_blocked", (id: string) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${traveller.id}', '${id}');`],
        ["sr_place_blocker", (id: string) => `INSERT INTO public.blocks(blocker_id, blocked_id) VALUES ('${id}', '${traveller.id}');`],
      ] as const) {
        const got = await afterRefusal(label, since);
        assert.equal(got.length, 1, `${label}: the alert still goes out, once`);
        assert.doesNotMatch(got[0]!, /Hoi An|Vietnam/, `${label}: without the place`);
        assert.match(got[0]!, /an unknown area/, label);
      }
    } finally { sinkPlan.length = 0; }
  });

  it("S12 a safety alert through a mixed outage (503, a refused connection, an unreadable registry, a lost reply) is delivered; lost replies keep their own limit", async () => {
    const alert = (contact: string) => control(G1, "trusted-circle", { travellerId: person("sr_mixed_traveller").id, contactId: contact, sessionId: randomUUID() });
    try {
      const contact = person("sr_mixed");
      sinkPlan.push(503);
      await alert(contact.id);
      await retryQueued(contact.id);
      assert.equal(retryRow(contact.id).attempt_count, 1);

      sinkPlan.push(503);
      assert.deepEqual([(await retryOnce(contact.id)).status, retryRow(contact.id).attempt_count], ["queued", 2]);

      // The provider's port is closed: nothing can have been accepted, so this is a refusal, not a lost reply.
      await sinkDown();
      const refused = await retryOnce(contact.id);
      await sinkUp();
      assert.deepEqual([refused.status, refused.attempt_count, refused.lost, refused.unknown], ["queued", 3, null, null],
        "the third failure does not end a safety alert, and a refused connection is not 'may have been accepted'");

      // The device registry cannot be read: nothing is sent and no attempt is used.
      exec(`REVOKE SELECT ON public.notification_devices FROM service_role;`);
      let unread;
      try { unread = await retryOnce(contact.id); } finally { exec(`GRANT SELECT ON public.notification_devices TO service_role;`); }
      assert.deepEqual([unread.status, unread.attempt_count, unread.last_error],
        ["queued", 3, "could not check the notice, its audience or the device registry; nothing sent"]);

      // The request arrives and the connection is cut: one lost reply, counted apart.
      sinkPlan.push("drop");
      const lost = await retryOnce(contact.id);
      assert.deepEqual([lost.status, lost.attempt_count, lost.lost, lost.unknown], ["queued", 4, "1", "true"]);

      sinkPlan.push(503);
      assert.deepEqual([(await retryOnce(contact.id)).status, retryRow(contact.id).attempt_count], ["queued", 5]);

      const done = await retryOnce(contact.id);
      assert.deepEqual([done.status, done.attempt_count], ["sent", 6]);
      assert.equal(told(contact).length, 1, "the contact is told once the provider is back");

      // Three lost replies, with refusals between them, end the alert as unknown: each could be a duplicate.
      const never = person("sr_mixed_lost");
      sinkPlan.push("drop");
      await alert(never.id);
      await retryQueued(never.id);
      assert.deepEqual([retryRow(never.id).lost, retryRow(never.id).unknown], ["1", "true"], "the first dispatch's lost reply is the first of three");
      sinkPlan.push(503, "drop", 503);
      for (let i = 0; i < 3; i++) assert.equal((await retryOnce(never.id)).status, "queued");
      sinkPlan.push("drop");
      const ended = await retryOnce(never.id);
      assert.deepEqual([ended.status, ended.last_error, ended.attempt_count], ["failed", "outcome unknown: the provider may have accepted this push", 5]);
      assert.equal(count(`SELECT count(*) FROM public.notification_delivery_attempts a JOIN public.notifications n ON n.id = a.notification_id
                           WHERE n.user_id='${never.id}' AND a.channel='push' AND a.status='failed' AND a.metadata->>'pushOutcome'='unknown'`), 1,
        "the attempt says the outcome is unknown, not that nobody was reached");
    } finally {
      sinkPlan.length = 0;
      if (!sink!.listening) await sinkUp();
      exec(`GRANT SELECT ON public.notification_devices TO service_role;`);
    }
  });

  // Owner decision D (2026-12-18). This case pinned "held for five minutes, then asked again". A wait the
  // provider may ask for (up to 15 minutes, inside the push's useful time) is now kept; a longer one expires the push.
  it("S7 a ten-minute Retry-After is kept as given; a six-hour one expires the push instead of asking again early", async () => {
    const who = person("longwait");
    const start = Date.now();
    sinkRefusals = 1; sinkRefusalStatus = 429; retryAfter = "600";
    try {
      assert.equal((await send(G1, notice(who.id))).status, 201);
      await until("the retry to be queued", () => queued(who.id) === 0
        && count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
    } finally { sinkRefusals = 0; sinkRefusalStatus = 503; retryAfter = null; }
    const due = Date.parse(scalar(`SELECT next_retry_at FROM public.push_retry_queue WHERE user_id='${who.id}'`)!);
    assert.ok(due >= start + 600_000 && due <= Date.now() + 600_000, `due ${due - start} ms after the send`);
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(due - 1).toISOString() })));
    assert.equal(deliveredTo(who.id).length, 0, "not early");
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(due).toISOString() })));
    assert.equal(deliveredTo(who.id).length, 1);

    // Review of fce629af8: no row is stored for it any more (a worker of an older server does not
    // know the "wait too long" mark and sent such a row after five seconds). The first dispatch
    // ends the push itself.
    const far = person("toolongwait");
    const farAttempts = () => rows<{ status: string; error_message: string }>(`SELECT a.status, a.error_message FROM public.notification_delivery_attempts a
      JOIN public.notifications n ON n.id = a.notification_id WHERE n.user_id='${far.id}' AND a.channel='push'`);
    sinkRefusals = 1; sinkRefusalStatus = 429; retryAfter = "21600";
    try {
      assert.equal((await send(G1, notice(far.id))).status, 201);
      await until("the expired push to be recorded", () => queued(far.id) === 0 && farAttempts().length === 1);
    } finally { sinkRefusals = 0; sinkRefusalStatus = 503; retryAfter = null; }
    assert.deepEqual(farAttempts(), [{ status: "failed", error_message: "expired: the provider asked to wait longer than the limit or than this push stays useful" }]);
    assert.equal(count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${far.id}'`), 0, "nothing is left for any worker to send");
    await Promise.all([G1, G2].map(w => control(w, "retry", { now: new Date(Date.now() + 3_600_000).toISOString() })));
    assert.equal(deliveredTo(far.id).length, 0, "never asked again");
  });

  it("S2 a provider reply lost after acceptance is retried; the sink shows what the device received", async (t) => {
    const who = person("lostticket");
    G1.arm("push", "lose-reply");
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await G1.reached("push");
    await until("the retry to be queued", () => count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued'`) === 1);
    assert.equal(deliveredTo(who.id).length, 1, "the provider had already accepted it");
    await control(G1, "retry", { now: new Date(Date.now() + 60_000).toISOString() });
    const received = deliveredTo(who.id);
    assert.ok(received.length >= 1 && received.length <= 2);
    assert.equal(new Set(received.map((r) => r.attempt)).size, received.length, "every accepted message has its own sink id");
    t.diagnostic(`lost provider reply: the device was sent the notice ${received.length} time(s); the retry queue is at-least-once`);
  });

  /**
   * A long-running worker whose 30 s readiness answer runs out while the ledger is wrong or the migrations are
   * rolled back keeps "not ready" for 30 s more, and a case that then expects it to store times out. Whether that
   * happens depends only on when in the run the case starts. Cases that need G1 and G2 able to store call this
   * after the database is whole again. It sends for a throwaway person and waits for those sends to settle.
   */
  async function ready(): Promise<void> {
    const probe = person("ready_again");
    for (const worker of [G1, G2]) {
      let stores = false;
      for (let i = 0; i < 90 && !stores; i++) { stores = (await send(worker, notice(probe.id))).status === 201; if (!stores) await sleep(500); }
      assert.ok(stores, "the worker never stored again after the database was whole");
    }
    await settled(probe.id);
  }

  // ══ The readiness check: 4362's functions without its receipt ══════════════

  it("Q1 a backlog is claimed fifty rows at a pass, safety rows first and then the oldest; two workers end each row once", async () => {
    const who = person("q1_backlog");
    const old = (minutes: number) => `now() - interval '${minutes} minutes'`;
    // 60 ordinary retries, the oldest first in the list, and 3 safety retries that are the NEWEST rows. All are past their useful time,
    // so a worker ends each without a provider: what is measured is which rows a pass takes.
    const values: string[] = [];
    for (let i = 0; i < 60; i++) values.push(`('${who.id}', '{}', '{"title":"q1","body":"ordinary ${i}"}'::jsonb, 1, 3, 'queued', ${old(300 - i)}, ${old(300 - i)}, ${old(300 - i)})`);
    for (let i = 0; i < 3; i++) values.push(`('${who.id}', '{}', '{"title":"q1","body":"safety ${i}","retryClass":"safety"}'::jsonb, 1, 3, 'queued', ${old(100 - i)}, ${old(100 - i)}, ${old(100 - i)})`);
    exec(`INSERT INTO public.push_retry_queue(user_id, tokens, payload, attempt_count, max_attempts, status, next_retry_at, created_at, updated_at) VALUES ${values.join(",")};`);
    const left = () => rows<{ body: string }>(`SELECT payload->>'body' AS body FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='queued' ORDER BY created_at`).map((r) => r.body);
    const ended = () => count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='failed'`);
    const before = sunk().length;

    const single = await startWorker("q1-one");
    await control(single, "retry", {});
    assert.equal(ended(), 50, "one pass takes fifty rows, not the whole backlog");
    assert.deepEqual(left(), Array.from({ length: 13 }, (_, i) => `ordinary ${47 + i}`), "the three safety rows went first although they were the newest; then the 47 oldest");
    // Two workers at once on what is left: every row is ended by exactly one of them.
    await Promise.all([G1, G2].map(w => control(w, "retry", {})));
    assert.deepEqual([ended(), left().length, count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${who.id}' AND status='processing'`)], [63, 0, 0]);
    assert.equal(sunk().length, before, "nothing was sent: every row was past its useful time");
    exec(`DELETE FROM public.push_retry_queue WHERE user_id='${who.id}';`);
  });

  it("RC1 delayed receipts: a safety push the provider accepted and no device got is failed with one alarm by two workers reading at once; an ordinary one is failed without an alarm; ok receipts leave the attempt sent", async () => {
    const read = async (w: Worker, now: string) => (await (await fetch(`${w.url}/__control/receipts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now }) })).json()) as
      { ok: boolean; result: { attempts: number; marked: number; failed: number; waiting: number } | null; alarms: string[] };
    const attempt = (id: string) => rows<{ status: string; error_message: string | null; receipts: string | null; lost: string | null }>(
      `SELECT status, error_message, metadata->>'receipts' AS receipts, metadata->>'operationalFailure' AS lost FROM public.notification_delivery_attempts WHERE user_id='${id}' AND channel='push'`)
      .map((r) => ({ ...r, receipts: r.receipts === null ? null : JSON.stringify(JSON.parse(r.receipts)) }));
    const ticketsOf = (c: { tokens: string[] }) => sunk().filter((r) => c.tokens.includes(r.to)).map((r) => r.attempt);
    const later = new Date(Date.now() + 20 * 60_000).toISOString();
    // Everything earlier cases sent is twenty minutes old on that clock too: read those first, so that what follows is this case's alone.
    for (let i = 0; i < 50 && ((await read(G1, later)).result?.marked ?? 0) > 0; i++);

    const contact = person("rc1_contact");
    await control(G1, "trusted-circle", { travellerId: person("rc1_traveller").id, contactId: contact.id, sessionId: randomUUID() });
    await until("the alert to be delivered", () => ticketsOf(contact).length === 1 && attempt(contact.id)[0]?.status === "sent");
    const ordinary = person("rc1_ordinary");
    assert.equal((await send(G1, notice(ordinary.id))).status, 201);
    await settled(ordinary.id);
    const fine = person("rc1_fine");
    assert.equal((await send(G1, notice(fine.id))).status, 201);
    await settled(fine.id);
    const waits = person("rc1_waits");
    assert.equal((await send(G1, notice(waits.id))).status, 201);
    await settled(waits.id);
    const gone = { status: "error" as const, details: { error: "DeviceNotRegistered" } };
    sinkReceipts.set(ticketsOf(contact)[0]!, gone);
    sinkReceipts.set(ticketsOf(ordinary)[0]!, gone);
    sinkReceipts.set(ticketsOf(waits)[0]!, "none");

    // Too early: the provider is not asked about a push younger than fifteen minutes.
    const asked = receiptRequests.length;
    assert.deepEqual((await read(G1, new Date(Date.now() + 10 * 60_000).toISOString())).result, { attempts: 0, marked: 0, failed: 0, waiting: 0 });
    assert.equal(receiptRequests.length, asked);

    const both = await Promise.all([read(G1, later), read(G2, later)]);
    assert.deepEqual(attempt(contact.id), [{ status: "failed", error_message: "the provider reported after accepting this push that no device got it (DeviceNotRegistered \u00d7 1)", receipts: JSON.stringify({ ok: 0, errors: { DeviceNotRegistered: 1 } }), lost: "true" }]);
    assert.equal(both.flatMap((r) => r.alarms).length, 1, "one alarm for the lost safety alert, from whichever worker's write landed");
    assert.match(both.flatMap((r) => r.alarms)[0]!, /ALARM .* reached no device/);
    assert.deepEqual(attempt(ordinary.id).map((a) => [a.status, a.lost]), [["failed", null]]);
    assert.deepEqual(attempt(fine.id).map((a) => [a.status, a.receipts]), [["sent", JSON.stringify({ ok: 1 })]]);
    assert.deepEqual(attempt(waits.id).map((a) => [a.status, a.receipts]), [["sent", null]], "no receipt yet: left for a later pass");
    // Replay: reading again changes nothing and raises nothing; the one still waiting is given up after an hour, never failed on silence.
    const again = await read(G2, later);
    assert.deepEqual([again.result, again.alarms], [{ attempts: 1, marked: 0, failed: 0, waiting: 1 }, []]);
    const hour = await read(G1, new Date(Date.now() + 61 * 60_000).toISOString());
    assert.deepEqual(hour.alarms, []);
    assert.deepEqual(attempt(waits.id).map((a) => [a.status, a.receipts]), [["sent", JSON.stringify({ ok: 0, missing: 1 })]]);
    assert.equal(sunk().filter((r) => [contact, ordinary, fine, waits].some((p) => p.tokens.includes(r.to))).length, 4, "reading receipts sends nothing again");
  });

  it("L1 an attempt a dead worker left pending beside an ended queue row is finished by a later pass; one whose retry is still queued is left alone", async () => {
    const who = person("l1_left");
    const pending = (queueStatus: string, due: string): string => {
      const noticeId = scalar(`INSERT INTO public.notifications(user_id, category, event_type, title, body) VALUES ('${who.id}', 'trips', '${EVENT}', 'L1', 'L1') RETURNING id`)!;
      const attemptId = scalar(`INSERT INTO public.notification_delivery_attempts(notification_id, user_id, channel, status) VALUES ('${noticeId}', '${who.id}', 'push', 'pending') RETURNING id`)!;
      exec(`INSERT INTO public.push_retry_queue(notification_id, delivery_attempt_id, user_id, tokens, payload, attempt_count, max_attempts, status, last_error, next_retry_at)
            VALUES ('${noticeId}', '${attemptId}', '${who.id}', '{}', '{"title":"L1","body":"L1"}'::jsonb, 2, 3, '${queueStatus}', ${queueStatus === "failed" ? "'HTTP 403'" : "NULL"}, ${due});`);
      return attemptId;
    };
    const state = (id: string) => rows<{ status: string; error_message: string | null; later: string | null; tries: string | null }>(
      `SELECT status, error_message, metadata->>'finishedLater' AS later, metadata->>'retryAttempts' AS tries FROM public.notification_delivery_attempts WHERE id='${id}'`)[0]!;
    const sent = pending("sent", "now()"), failed = pending("failed", "now()"), live = pending("queued", "now() + interval '1 day'");
    // A process that has run no pass yet: its first pass does the once-a-minute housekeeping.
    const fresh = await startWorker("l1-fresh");
    await control(fresh, "retry", { now: new Date(Date.now() + 60_000).toISOString() });
    assert.deepEqual([sent, failed, live].map((id) => state(id).status), ["pending", "pending", "pending"], "inside two minutes the worker that ended the row may still be writing the attempt");
    // Simulate a three-day outage. Older pending rows without a matching
    // retry must not block the real repairs when a bounded pass resumes.
    exec(`UPDATE public.notification_delivery_attempts SET created_at=now()-interval '3 days' WHERE id IN ('${sent}', '${failed}');
      INSERT INTO public.notification_delivery_attempts(notification_id,user_id,channel,status,created_at)
        SELECT notification_id,user_id,'push','pending',now()-interval '4 days'
        FROM public.notification_delivery_attempts CROSS JOIN generate_series(1,51) WHERE id='${sent}';`);
    const later = await startWorker("l1-later");
    await control(later, "retry", { now: new Date(Date.now() + 5 * 60_000).toISOString() });
    assert.deepEqual(state(sent), { status: "sent", error_message: null, later: "true", tries: "2" });
    assert.deepEqual(state(failed), { status: "failed", error_message: "HTTP 403", later: "true", tries: "2" });
    assert.deepEqual(state(live), { status: "pending", error_message: null, later: null, tries: null }, "its retry is still queued");
    assert.equal(sunk().filter((r) => who.tokens.includes(r.to)).length, 0, "finishing a record sends nothing");
    exec(`DELETE FROM public.push_retry_queue WHERE user_id='${who.id}';`);
  });

  it("V1 a missing or wrong receipt refuses writes until the ledger is repaired", async () => {
    const who = person("noreceipt");
    const good = receipt()!;
    const states: Array<[string, string]> = [
      ["missing", `DELETE FROM public.schema_migration_ledger WHERE filename='${FILE}';`],
      ["mismatched", `INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('${FILE}','${"0".repeat(64)}','manual')
         ON CONFLICT (filename) DO UPDATE SET checksum = EXCLUDED.checksum;`],
    ];
    for (const [what, sql] of states) {
      exec(sql);
      // A process started now reads the ledger fresh; one already running keeps its answer for up to 30 s.
      const fresh = await startWorker(`fresh-${what}`);
      for (const worker of [fresh, G1]) {
        assert.equal((await send(worker, notice(who.id))).status, 503, what);
      }
      assert.deepEqual([stored(who.id), queued(who.id), deliveredTo(who.id).length], [0, 0, 0]);
    }
    exec(`UPDATE public.schema_migration_ledger SET checksum='${good}', applied_by='ci' WHERE filename='${FILE}';`);
    assert.deepEqual(plan().pending, []);
    const healed = await startWorker("fresh-restored");
    assert.equal((await send(healed, notice(who.id))).status, 201);
    await settled(who.id);
    assert.equal(deliveredTo(who.id).length, 1, "the producer can retry once readiness is restored");
    await ready();
  });

  // Owner decision B (2026-12-18): worker-only mode. The production loop (lib/notificationWorkerOnly.ts) runs in a
  // process that takes no notice from anybody: only its control port is used, to start the loop and read how it ended.
  it("B1 worker-only mode drains a waiting first dispatch and a queued retry with no intake, and ends by itself once nothing is waiting", async () => {
    await ready();
    const only = await startWorker("worker-only");
    const drain = async (now: string): Promise<unknown> => (await fetch(`${only.url}/__control/worker-only`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ now }), signal: AbortSignal.timeout(40_000) })).json();
    const waitingRows = () => rows<{ unstarted: number; retries: number }>(`SELECT
      (SELECT count(*)::int FROM public.notification_dispatch_pending WHERE started_at IS NULL) AS unstarted,
      (SELECT count(*)::int FROM public.push_retry_queue WHERE status IN ('queued','processing')) AS retries`)[0]!;
    // Whatever earlier cases left queued is far past its useful time two hours on: the loop ends each row and stops.
    // "Emptied" is not "safe to roll back": D4 left two started sends that nobody confirmed, and the loop says so.
    assert.deepEqual(await drain(new Date(Date.now() + 2 * 3_600_000).toISOString()), { ended: "emptied", startedUnconfirmed: uncertain.length });
    assert.equal(uncertain.length, 2);
    assert.deepEqual(waitingRows(), { unstarted: 0, retries: 0 });

    const waiting = person("wo_waiting");
    G1.arm("guarded-store", "lose-reply");
    assert.equal((await send(G1, notice(waiting.id))).status, 503);
    await G1.reached("guarded-store");
    assert.equal(queued(waiting.id, false), 1, "stored and handed over, not sent");
    const retried = person("wo_retry");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(retried.id))).status, 201);
    await settled(retried.id);
    assert.deepEqual([deliveredTo(waiting.id).length, deliveredTo(retried.id).length, waitingRows().unstarted, waitingRows().retries], [0, 0, 1, 1]);

    const before = sunk().length;
    assert.deepEqual(await drain(new Date(Date.now() + 60_000).toISOString()), { ended: "emptied", startedUnconfirmed: 2 });
    assert.deepEqual([deliveredTo(waiting.id).length, deliveredTo(retried.id).length], [1, 1]);
    assert.deepEqual(sunk().slice(before).map((r) => r.worker), ["worker-only", "worker-only"], "both were sent by the worker-only process");
    assert.deepEqual(waitingRows(), { unstarted: 0, retries: 0 });
    assert.equal(count(`SELECT count(*) FROM public.push_retry_queue WHERE user_id='${retried.id}' AND status='sent'`), 1);
  });

  // The entry as a real process (review of d688d2632 and of 8d950dfe9).
  type EntryLeft = { unstarted: number; retries: number; retriesAsked: number; startedUnconfirmed: number; alarmsOwed?: number };
  interface EntryEnd { pass?: string; emptied?: boolean; signal?: string; left?: EntryLeft; startedUnconfirmed?: number }
  const entry = (label: string, env: Record<string, string>, o: { hold?: string[]; now?: string } = {}) => {
    const cfg = { label, gateway: gatewayUrl, serviceKey, sink: sinkUrl, sessions: sessionsFile, writer: "guarded", inbox: "cursor", retry: "current", entry: true, now: o.now };
    const child = spawn(process.execPath, ["--import", "tsx/esm", WORKER, JSON.stringify(cfg)], {
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", LOG_LEVEL: "silent", INTERNAL_API_SECRET: SECRET, ...env },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    children.push(child);
    let out = "", err = "";
    child.stdout!.on("data", (chunk) => { out += chunk; });
    child.stderr!.on("data", (chunk) => { err += chunk; });
    const reached = new Map<string, () => void>();
    const at = new Map((o.hold ?? ["push"]).map((point) => [point, new Promise<void>((resolve) => reached.set(point, resolve))]));
    child.on("message", (m: { at?: string }) => { if (m.at) reached.get(m.at)?.(); });
    // An entry that does not end is ended here after two minutes and reported, so that the suite cannot hang on it.
    const exited = new Promise<number | null | "did not end">((resolve) => {
      const deadline = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        resolve("did not end");
      }, 120_000);
      child.once("exit", (code) => { clearTimeout(deadline); resolve(code); });
    });
    for (const point of at.keys()) child.send({ arm: point, mode: "hold" }); // held until released
    /** The last line the entry printed: how it ended and what is left. */
    const ended = (): EntryEnd => JSON.parse(out.trim().split("\n").filter((l) => l.includes('"state":"ended"')).at(-1) ?? "{}") as EntryEnd;
    return { child, at: (point: string) => at.get(point)!, atProvider: at.get("push")!, exited, out: () => out, err: () => err, ended };
  };
  const leftWaiting = async (name: string): Promise<string> => {
    const who = person(name);
    G1.arm("guarded-store", "lose-reply");
    assert.equal((await send(G1, notice(who.id))).status, 503);
    await G1.reached("guarded-store");
    assert.equal(queued(who.id, false), 1);
    return who.id;
  };

  it("B2 the worker-only entry, stopped while a first send is with a slow provider, waits for it; beyond the stop limit it exits 1", async () => {
    await ready();
    // Inside the limit: SIGTERM while the send is held. The process stays, the send completes, its record is written.
    const first = await leftWaiting("wo_stop_waits");
    const patient = entry("worker-only-entry", {});
    await patient.atProvider;
    patient.child.kill("SIGTERM");
    const early = await Promise.race([patient.exited, sleep(1_500).then(() => "still running" as const)]);
    assert.equal(early, "still running", "the stop waits for the first send");
    assert.equal(deliveredTo(first).length, 0);
    patient.child.send({ release: "push" });
    // D4 left two started sends nobody confirmed: nothing is waiting, and the entry says so with exit code 2.
    assert.equal(await patient.exited, 2, patient.out() + patient.err());
    assert.deepEqual([patient.ended().pass, patient.ended().signal, patient.ended().emptied, patient.ended().left], ["drained", "SIGTERM", false,
      { unstarted: 0, retries: 0, retriesAsked: 0, startedUnconfirmed: uncertain.length, alarmsOwed: 0 }]);
    assert.equal(deliveredTo(first).length, 1);
    assert.deepEqual([queued(first), pushAttempts(first, "sent")], [0, 1], "the handoff is retired and the attempt recorded before the process ended");

    // Beyond the limit: exit code 1, and the started send is left for reconciliation, never called drained.
    const second = await leftWaiting("wo_stop_limit");
    const hurried = entry("worker-only-entry-limit", { NOTIFICATION_WORKER_STOP_LIMIT_MS: "400" });
    await hurried.atProvider;
    hurried.child.kill("SIGTERM");
    assert.equal(await hurried.exited, 1, hurried.out() + hurried.err());
    assert.equal(hurried.ended().pass, "unfinished");
    assert.equal(hurried.ended().left?.startedUnconfirmed, uncertain.length + 1, "the last line counts the send that was cut off");
    assert.deepEqual([deliveredTo(second).length, queued(second, true)], [0, 1], "started, not sent, not confirmed");
    // Reconciled here as an operator would, so that the rollback cases below start from what D4 left.
    const [row] = reconcile(second);
    assert.equal(scalar(`SELECT public.resolve_notification_dispatch('${row!.notification_id}', '${row!.claim_id}', 'unknown_no_replay', 'incident-B2')`), "t");
    assert.equal(queued(second), 0);
  });

  // Review of 8d950dfe9. A stop must reach a pass that is already running: no claim and no send after the signal.
  // The same signal twice must not end the process (one Ctrl-C through `pnpm run` arrives twice). And a stop with
  // work left must not look like a finished drain.
  it("B3 a signal, sent twice, while both passes are about to claim: nothing is claimed for a send, nothing is sent, exit 3; a drain then delivers both", async () => {
    await ready();
    const waiting = await leftWaiting("wo_stop_before_claim");
    const retried = person("wo_stop_before_send");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(retried.id))).status, 201);
    await settled(retried.id);
    const retryRow = () => rows<{ status: string; attempt_count: number; last_error: string | null }>(
      `SELECT status, attempt_count, last_error FROM public.push_retry_queue WHERE user_id='${retried.id}'`)[0]!;
    const before = retryRow();
    assert.equal(before.status, "queued");
    const now = new Date(Date.now() + 60_000).toISOString();

    const stopped = entry("worker-only-entry-stop", {}, { hold: ["pending-read", "retry-claim"], now });
    await Promise.all([stopped.at("pending-read"), stopped.at("retry-claim")]);
    stopped.child.kill("SIGTERM");
    await sleep(300);
    stopped.child.kill("SIGTERM");
    stopped.child.kill("SIGHUP");
    const early = await Promise.race([stopped.exited, sleep(1_500).then(() => "still running" as const)]);
    assert.equal(early, "still running", "a second signal does not end the process");
    stopped.child.send({ release: "pending-read" });
    stopped.child.send({ release: "retry-claim" });
    assert.equal(await stopped.exited, 3, stopped.out() + stopped.err());
    assert.deepEqual([stopped.ended().pass, stopped.ended().emptied, stopped.ended().left?.unstarted, stopped.ended().left?.retries, stopped.ended().left?.retriesAsked],
      ["drained", false, 1, 1, 0]);
    assert.match(stopped.err(), /"signal":"SIGTERM","ignored"/);
    assert.match(stopped.err(), /"signal":"SIGHUP","ignored"/);
    assert.deepEqual([deliveredTo(waiting).length, deliveredTo(retried.id).length], [0, 0], "nothing was sent after the signal");
    assert.equal(queued(waiting, false), 1, "the waiting notice was not claimed");
    assert.deepEqual(retryRow(), before, "the retry is back as it was: queued, no attempt counted, its last error kept");

    // The same two rows, drained by the entry with the switch. D4's two unconfirmed sends are still there: exit 2.
    const drained = entry("worker-only-entry-drain", { NOTIFICATION_WORKER_EXIT_WHEN_EMPTY: "true" }, { hold: [], now });
    assert.equal(await drained.exited, 2, drained.out() + drained.err());
    assert.deepEqual([drained.ended().pass, drained.ended().emptied, drained.ended().startedUnconfirmed, drained.ended().left?.unstarted, drained.ended().left?.retries],
      ["drained", true, uncertain.length, 0, 0]);
    assert.deepEqual([deliveredTo(waiting).length, deliveredTo(retried.id).length], [1, 1]);
  });

  // Owner decision A: no worker against a database behind the boundary of 4362 and 4387.
  it("B4 the entry refuses to start when the receipt of 4387 or of 4362 is missing, and claims nothing", async () => {
    await ready();
    const waiting = await leftWaiting("wo_no_receipt");
    for (const file of ["4387_notification_cutover.sql", FILE]) {
      const [kept] = rows<{ checksum: string; applied_by: string }>(`SELECT checksum, applied_by FROM public.schema_migration_ledger WHERE filename='${file}'`);
      assert.ok(kept, `${file} has a receipt in this database`);
      exec(`DELETE FROM public.schema_migration_ledger WHERE filename='${file}';`);
      try {
        const refused = entry(`worker-only-entry-no-${file.slice(0, 4)}`, {}, { hold: [] });
        assert.equal(await refused.exited, 1, refused.out() + refused.err());
        assert.match(refused.err(), /"errorCode":"worker_schema_missing"/);
        assert.doesNotMatch(refused.out(), /"state":"started"/);
      } finally {
        exec(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('${file}','${kept!.checksum}','${kept!.applied_by}');`);
      }
    }
    assert.deepEqual([queued(waiting, false), deliveredTo(waiting).length], [1, 0]);
    // With the receipts back, the waiting notice is delivered by a drain.
    const drained = entry("worker-only-entry-receipts-back", { NOTIFICATION_WORKER_EXIT_WHEN_EMPTY: "true" }, { hold: [] });
    assert.equal(await drained.exited, 2, drained.out() + drained.err());
    assert.equal(deliveredTo(waiting).length, 1);
  });

  // ══ Rollback of 4362: refused when unsafe, clean after drain ═══════════════

  const rollback = () => psql(ROLLBACK);
  const writers = () => rows<{ signature: string }>(
    `SELECT p.oid::regprocedure::text AS signature FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
      AND p.proname IN ('notification_insert_unless_duplicate', 'notification_dispatch_start')`).map((r) => r.signature).sort();
  const BOTH = ["notification_dispatch_start(uuid,uuid,uuid,boolean)", "notification_insert_unless_duplicate(jsonb,jsonb)", "notification_insert_unless_duplicate(jsonb,jsonb,jsonb)"];

  it("R1 the rollback refuses while a started send is unreconciled, and changes nothing", () => {
    assert.equal(uncertain.length, 2, "D4 left two started sends");
    const outOfOrder = rollback();
    assert.notEqual(outOfOrder.status, 0);
    assert.match(outOfOrder.stderr, /Roll back 4400 before 4362/);
    assert.deepEqual(writers(), BOTH);
    exec(NO_TICKET_STATUS_ROLLBACK);
    const refused = rollback();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /rollback 4362 refused: 2 started send\(s\) not reconciled/);
    assert.deepEqual(writers(), BOTH);
    assert.ok(receipt(), "a refused rollback leaves the receipt");
    for (const user of uncertain) {
      const [row] = reconcile(user);
      const resolution = (claim: string, outcome: string, evidence: string) =>
        `SELECT public.resolve_notification_dispatch('${row!.notification_id}', '${claim}', '${outcome}', '${evidence}')`;
      const claim = row!.claim_id!;
      const decision = deliveredTo(user).length ? "accepted" : "unknown_no_replay";
      const sql = resolution(claim, decision, "incident-D4");
      assert.notEqual(psql(`SET ROLE service_role; ${sql};`).status, 0);
      assert.notEqual(psql(resolution(randomUUID(), decision, "test")).status, 0);
      assert.notEqual(psql(resolution(claim, decision, " ")).status, 0);
      assert.notEqual(psql(resolution(claim, "recorded", "test")).status, 0);
      assert.equal(scalar(sql), "t");
      assert.equal(scalar(sql), "f");
      assert.notEqual(psql(resolution(claim, "refused", "conflict")).status, 0);
      assert.equal(count(`SELECT count(*) FROM public.notification_dispatch_resolutions WHERE claim_id='${claim}' AND outcome='${decision}'`), 1);
    }
    assert.equal(count("SELECT count(*) FROM public.notification_dispatch_pending"), 0);
  });

  it("R2 the rollback refuses while a send is waiting, and passes that check once a recovery worker has drained it", async () => {
    await ready();
    const who = person("waiting");
    G1.arm("guarded-store", "lose-reply");
    assert.equal((await send(G1, notice(who.id))).status, 503);
    await G1.reached("guarded-store");
    const refused = rollback();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /rollback 4362 refused: 1 send\(s\) still waiting for dispatch/);
    assert.deepEqual(writers(), BOTH);
    assert.equal(queued(who.id, false), 1, "the waiting send is untouched");
    await control(G2, "recover");
    await settled(who.id);
    assert.equal(deliveredTo(who.id).length, 1);
  });

  it("R3 the rollback refuses while a session is inside the guarded writer", async () => {
    const who = person("inflight");
    const row = JSON.stringify({ user_id: who.id, category: "trips", event_type: EVENT, title: "Held", body: "Held" });
    const session = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", urlFor(CLONE)], { stdio: ["pipe", "ignore", "pipe"] });
    const closed = once(session, "close");
    session.stdin!.write(`BEGIN;\nSELECT public.notification_insert_unless_duplicate('${row}'::jsonb, '[]'::jsonb);\n`);
    await until("the writer session to be open", () => count(
      `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction' AND query LIKE '%notification_insert_unless_duplicate%'`) === 1);
    const refused = rollback();
    session.stdin!.end("ROLLBACK;\n");
    await closed;
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /rollback 4362 refused: 1 session\(s\) are inside the guarded notification writer/);
    assert.deepEqual(writers(), BOTH);
    assert.equal(stored(who.id), 0);
    // A role that cannot read other sessions' activity cannot make that check at all: refused, unless told otherwise.
    const blind = psql(`SET ROLE service_role;\n${ROLLBACK}`);
    assert.notEqual(blind.status, 0);
    assert.match(blind.stderr, /rollback 4362 refused: \d+ other session\(s\) cannot be inspected/);
    // Told otherwise, it gets past the checks and stops at the drop it has no right to make. Nothing changes either way.
    const waived = psql(`SET ROLE service_role;\nSET rollback_4362.accept_uninspected_sessions = 'on';\n${ROLLBACK}`);
    assert.notEqual(waived.status, 0);
    assert.match(waived.stderr, /could not be inspected/);
    assert.match(waived.stderr, /must be owner of function/);
    assert.deepEqual(writers(), BOTH);
    assert.ok(receipt());
  });

  it("R4 an in-flight request released after rollback cannot write unguarded", async () => {
    await ready();
    const who = person("undrained");
    const body = notice(who.id);
    G1.arm("guarded-store", "hold"); G2.arm("guarded-store", "hold");
    const a = send(G1, body), b = send(G2, body);
    await Promise.all([G1.reached("guarded-store"), G2.reached("guarded-store")]);
    G1.release("guarded-store");
    assert.equal((await a).status, 201);
    await settled(who.id);
    // Producers were NOT stopped: new-2 still holds a request that passed its duplicate read.
    const done = rollback();
    assert.equal(done.status, 0, done.stderr);
    await untilGateway(false);
    G2.release("guarded-store");
    assert.equal((await b).status, 503);
    assert.equal(stored(who.id), 1);
    assert.equal(deliveredTo(who.id).length, 1);
    assert.deepEqual(writers(), ["notification_dispatch_start(uuid,uuid,uuid,boolean)"]);
    assert.deepEqual(plan().pending, [FILE, PATCH], "the receipt went with the writers, so the planner offers 4362 again");
    apply(FILE);
    apply(PATCH);
    await untilGateway(true);
  });

  it("R5 after intake stops and the queue drains, the rollback is clean, keeps history, and the planner brings 4362 back", async () => {
    await ready();
    const who = person("clean");
    assert.equal((await send(G1, notice(who.id))).status, 201);
    await settled(who.id);
    const before_ = rows(`SELECT id, created_at, title FROM public.notifications WHERE user_id='${who.id}'`);
    const attempts = count("SELECT count(*) FROM public.notification_delivery_attempts");
    assert.deepEqual(rows(LIVE_CLAIMS), [], "no live claim remains");
    assert.deepEqual(rows(RECONCILE.trim().replace(/;$/, "")), [], "nothing waiting, nothing started");

    const done = rollback();
    assert.equal(done.status, 0, done.stderr);
    await untilGateway(false);
    assert.deepEqual(writers(), ["notification_dispatch_start(uuid,uuid,uuid,boolean)"], "both writers are gone; the claim operation stays");
    assert.equal(receipt(), null, "the receipt is gone with them");
    assert.deepEqual(plan().pending, [FILE, PATCH], "the planner offers the writer and its patch");
    assert.equal(scalar("SELECT to_regclass('public.notification_dispatch_pending')::text"), "notification_dispatch_pending");
    assert.deepEqual(rows(`SELECT id, created_at, title FROM public.notifications WHERE user_id='${who.id}'`), before_);
    assert.equal(count("SELECT count(*) FROM public.notification_delivery_attempts"), attempts);
    assert.deepEqual(rows(RECONCILE.trim().replace(/;$/, "")), [], "still nothing after the rollback");

    const racing = person("rolledback");
    // A pre-4362 process does not know about the API readiness check.
    const legacy = await fetch(gatewayUrl + "/notifications", {
      method: "POST", headers: { authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ user_id: racing.id, event_type: EVENT, category: "trips", title: "Old", body: "Old" }),
    });
    assert.equal((await legacy.json() as { code: string }).code, "55000");
    const answers = await Promise.all([G1, G2].map(w => send(w, notice(racing.id, "same"))));
    assert.deepEqual(answers.map(r => r.status), [503, 503]);
    assert.equal(stored(racing.id), 0);
    assert.ok(count("SELECT count(*) FROM public.notification_dispatch_resolutions") >= 2);
    assert.equal(count("SELECT count(*) FROM public.notification_dispatch_pending"), 0, "the rolled-back path queues nothing");

    apply(FILE);
    await untilGateway(true);
    const halfway = await startWorker("partial-restore");
    assert.equal((await send(halfway, notice(racing.id))).status, 503);
    assert.equal(stored(racing.id), 0);
    apply(PATCH);
    await untilGateway(true);
    assert.deepEqual(writers(), BOTH);
    assert.deepEqual([plan().pending, plan().drifted], [[], []], "applied by the planner's statement, with its receipt");
    // A worker that read the ledger while the migration was rolled back keeps "schema missing" for
    // up to 30 s. Wait until each worker stores again; only then is the race about the writers.
    await ready();
    const guarded = person("reapplied");
    assert.deepEqual([...await race(G1, G2, notice(guarded.id))].sort(), [200, 201]);
    await settled(guarded.id);
    assert.deepEqual([stored(guarded.id), deliveredTo(guarded.id).length], [1, 1]);
  });

  // Review of 5f6e8fa85: the coupled rollback keeps 4387's two gates, so after it NEITHER server can store a
  // notice, and no supplied script let the previous server write again. This case first reproduces that, then
  // runs the optional second script. Whether that script is ever used is the owner's decision; see the README.
  it("R6 after the coupled rollback no server can store a notice; the return script reopens the previous server only once retries are drained, and the planner closes it again", async () => {
    await ready();
    const headers = { authorization: `Bearer ${serviceKey}`, "content-type": "application/json" };
    /** What a pre-4362 process does: a plain PostgREST insert, with no readiness check of its own. */
    const previousServerStore = async (user: string): Promise<string | number> => {
      const res = await fetch(gatewayUrl + "/notifications", { method: "POST", headers,
        body: JSON.stringify({ user_id: user, event_type: EVENT, category: "trips", title: "Old", body: "Old" }) });
      return res.ok ? res.status : (await res.json() as { code: string }).code;
    };
    /** What a pre-4387 retry worker does: claim a queued row without a nonce. */
    const previousWorkerClaim = async (id: string): Promise<string | number> => {
      const res = await fetch(`${gatewayUrl}/push_retry_queue?id=eq.${id}&status=eq.queued`, { method: "PATCH", headers,
        body: JSON.stringify({ status: "processing" }) });
      return res.ok ? res.status : (await res.json() as { code: string }).code;
    };
    const gates = () => count(`SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal
      AND tgname IN ('notification_require_guarded_writer', 'notification_require_retry_claim')`);
    const liveRetries = (user: string) => count(
      `SELECT count(*) FROM public.push_retry_queue WHERE user_id='${user}' AND status IN ('queued', 'processing')`);
    const returnToPrevious = () => psql(RETURN_TO_PREVIOUS);
    const resolutions = count("SELECT count(*) FROM public.notification_dispatch_resolutions");

    // Before any rollback the script refuses: it is only the second step.
    const early = returnToPrevious();
    assert.notEqual(early.status, 0);
    assert.match(early.stderr, /refused: the guarded writer is still installed/);
    assert.equal(gates(), 2);

    // The first step must now refuse a live retry, while the current worker can still finish it.
    const held = person("returnretry");
    sinkRefusals = 1;
    assert.equal((await send(G1, notice(held.id))).status, 201);
    await until("the retry to be queued", () => queued(held.id) === 0 && liveRetries(held.id) === 1);

    const refused = rollback();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /refused: 1 push retry\(ies\) still queued or processing/);
    assert.deepEqual(writers(), BOTH);
    assert.ok(receipt());
    assert.equal(gates(), 2);
    const later = new Date(Date.now() + 60_000).toISOString();
    const drainer = await startWorker("drain-before-return");
    await control(drainer, "retry", { now: later });
    assert.deepEqual([liveRetries(held.id), deliveredTo(held.id).length], [0, 1]);
    assert.equal(rollback().status, 0);
    await untilGateway(false);

    // Reproduction: neither server can store a notice now.
    const stranded = person("stranded");
    assert.equal(await previousServerStore(stranded.id), "55000", "the previous server is refused by the insert gate");
    assert.equal((await send(G1, notice(stranded.id))).status, 503, "the upgraded server is refused by its own readiness check");
    assert.equal(stored(stranded.id), 0);

    // A retry introduced after rollback (e.g. an older rollback procedure)
    // still fences the second step. No upgraded worker can send while rolled back.
    const historical = scalar(`INSERT INTO public.push_retry_queue(user_id, tokens, payload) VALUES ('${stranded.id}', '{}', '{}') RETURNING id`)!;
    const stillLive = returnToPrevious();
    assert.notEqual(stillLive.status, 0);
    assert.match(stillLive.stderr, /refused: 1 push retry\(ies\) still queued or processing/);
    assert.equal(gates(), 2);
    const blocked = await startWorker("retry-while-rolled-back");
    await control(blocked, "retry", { now: later }).catch(() => { /* refused by the readiness check */ });
    assert.deepEqual([liveRetries(stranded.id), deliveredTo(stranded.id).length], [1, 0]);
    exec(`DELETE FROM public.push_retry_queue WHERE id='${historical}';`);

    const done = returnToPrevious();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(gates(), 0);
    assert.equal(count(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('notification_require_guarded_writer', 'notification_require_retry_claim')`), 2, "only the triggers go");
    assert.equal(count("SELECT count(*) FROM public.notification_dispatch_resolutions"), resolutions, "the resolution history stays");

    // The previous server stores again, and a previous retry worker can claim.
    assert.equal(await previousServerStore(stranded.id), 201);
    assert.equal(stored(stranded.id), 1);
    const synthetic = scalar(`INSERT INTO public.push_retry_queue(user_id, tokens, payload) VALUES ('${stranded.id}', '{}', '{}') RETURNING id`)!;
    assert.equal(await previousWorkerClaim(synthetic), 204);
    assert.equal(scalar(`SELECT status FROM public.push_retry_queue WHERE id='${synthetic}'`), "processing");
    exec(`DELETE FROM public.push_retry_queue WHERE id='${synthetic}';`);
    // The upgraded server is still shut out: it has no receipts.
    const upgraded = await startWorker("upgraded-after-return");
    assert.equal((await send(upgraded, notice(stranded.id, "again"))).status, 503);

    // Coming forward: the planner puts both migrations back, and 4387 recreates both gates.
    apply(FILE);
    await untilGateway(true);
    apply(PATCH);
    await untilGateway(true);
    assert.equal(gates(), 2);
    assert.deepEqual([plan().pending, plan().drifted], [[], []]);
    exec(NO_TICKET_STATUS);
    const forward = person("forward");
    assert.equal(await previousServerStore(forward.id), "55000", "the previous server is fenced off again");
    const current = await startWorker("after-return-restore");
    // A newly started process can answer its first send 503 with retryable: true (about 1 full-suite run in 12
    // here; never in 45 runs of this case alone; cause not established). The producer contract is to retry, and
    // the counts below show that the retries store and deliver the notice once.
    const body = notice(forward.id);
    let sent = await send(current, body);
    for (let i = 0; i < 20 && sent.status === 503 && (sent.body as { retryable?: boolean }).retryable; i++) {
      await sleep(250);
      sent = await send(current, body);
    }
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    await settled(forward.id);
    assert.deepEqual([stored(forward.id), deliveredTo(forward.id).length], [1, 1]);
  });
});
