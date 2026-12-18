/**
 * Lab-only fixture server for the Android postcard upload recovery harness.
 *
 * The REAL postcard routes (routes/postcards.ts: drafts, upload-url, /complete),
 * the REAL resumable transport routes (routes/postcardMediaTransport.ts:
 * upload-session, assemble, DELETE) and the REAL post delete (routes/posts.ts)
 * run against a database replayed from the full migration chain on a throwaway
 * loopback PostgreSQL (test/db/pressedLayoverDb.ts, psql backend). Only the
 * object store and the token→user map are synthetic:
 *
 *   storage  durable on disk (atomic tmp+fsync+rename), an AUTHORITATIVE listing,
 *            signed upload URLs whose tokens expire/revoke, served over local TLS
 *            at /storage/v1/object/upload/sign/post-media/<path>?token=…
 *   api      HTTPS, same app mounting as routes/index.ts for these routers.
 *   control  plain loopback HTTP for the orchestrator: barriers, snapshots, faults.
 *
 * The request log never records a bearer token or a signed-URL token: storage
 * requests are attributed by the owning user id in the object path, API
 * requests by the user the token resolved to.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, fsyncSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { dirname, join } from "node:path";
import express from "express";

const argv = Object.fromEntries(process.argv.slice(2).reduce<string[][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1] ?? ""]] : acc), []));
const STATE_DIR = argv["state-dir"]!; const TLS_DIR = argv["tls-dir"]!;
if (!STATE_DIR || !TLS_DIR) throw new Error("--state-dir and --tls-dir are required");
const STORAGE_ROOT = join(STATE_DIR, "storage", "objects");
const STORAGE_TMP = join(STATE_DIR, "storage", "incoming");
mkdirSync(STORAGE_ROOT, { recursive: true }); mkdirSync(STORAGE_TMP, { recursive: true });
const LOG_FILE = join(STATE_DIR, "request-log.jsonl");
const BUCKET = "post-media";
const SIGNED_PREFIX = `/storage/v1/object/upload/sign/${BUCKET}/`;
const READ_PREFIX = `/storage/v1/object/sign/${BUCKET}/`;
const UPLOAD_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // Supabase's signed upload URL lifetime

process.env["SESSION_SECRET"] ??= "upload-recovery-lab-session-secret";
const { openPressedLayoverDb } = await import("../src/test/db/pressedLayoverDb.ts");
const { _setTestClient } = await import("../src/lib/http.ts");
const { resetSchemaCapabilityMemo } = await import("../src/lib/capability/schemaCapability.ts");
const { layoverServiceAuditContext } = await import("../src/lib/layoverServiceAudit.ts");
const db = await openPressedLayoverDb();
const A = await db.seedUser("traveler_a");
const B = await db.seedUser("traveler_b");
await db.setFlags({ disable_posting: false, disable_media_uploads: false, media_moderation_classifier_enabled: false });
const userLabel = (id: string | null | undefined) => (id === A.id ? "A" : id === B.id ? "B" : id ? "other" : "none");
const tokenUser = (t: string) => db.tokens[t] ?? null;
/** Revoked sessions stay attributable (by user label only) so a late request with one is visible in the log. */
const revoked = new Map<string, string>();
const bearerLabel = (t: string) => tokenUser(t) ? userLabel(tokenUser(t)) : revoked.has(t) ? `${revoked.get(t)}:revoked` : t ? "unknown" : "none";

// ── log ──────────────────────────────────────────────────────────────────────
let seq = 0;
const log: any[] = [];
function record(entry: Record<string, unknown>) {
  const e = { seq: ++seq, t: Date.now(), ...entry };
  log.push(e);
  appendFileSync(LOG_FILE, JSON.stringify(e) + "\n");
  return e;
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const ownerOfPath = (p: string) => userLabel(p.split("/")[0]);
const partIndexOf = (p: string) => { const m = /\.parts\/(\d{5})$/.exec(p); return m ? Number(m[1]) : null; };

// ── barriers ─────────────────────────────────────────────────────────────────
type Barrier = { id: string; kind: string; index?: number; bytes?: number; user?: string; expireTokens?: boolean; drop?: boolean; reached: boolean; released: boolean; info?: unknown; waiters: Array<() => void>; releasers: Array<() => void>; once: boolean; hits: number };
const barriers = new Map<string, Barrier>();
function matching(kind: string, pred: (b: Barrier) => boolean = () => true): Barrier | null {
  for (const b of barriers.values()) if (b.kind === kind && !b.released && !(b.once && b.reached) && pred(b)) return b;
  return null;
}
async function hold(b: Barrier, info: unknown): Promise<void> {
  b.reached = true; b.hits++; b.info = info;
  record({ server: "barrier", event: "reached", barrier: b.id, kind: b.kind, info });
  for (const w of b.waiters.splice(0)) w();
  if (b.released) return;
  await new Promise<void>((r) => b.releasers.push(r));
  record({ server: "barrier", event: "released", barrier: b.id });
}

// ── synthetic storage ────────────────────────────────────────────────────────
type UploadToken = { path: string; expiresAt: number; minted: number; revoked: boolean; mintedBy: string };
const uploadTokens = new Map<string, UploadToken>();
const readTokens = new Map<string, { path: string; expiresAt: number }>();
let STORAGE_ORIGIN = "";
let mintSeq = 0;
const objPath = (p: string) => {
  if (p.split("/").some((s) => s === "" || s === "." || s === "..")) throw new Error("bad object path");
  return join(STORAGE_ROOT, p);
};
function durableWrite(target: string, bytes: Buffer) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(STORAGE_TMP, randomUUID());
  writeFileSync(tmp, bytes); const fd = openSync(tmp, "r"); fsyncSync(fd); closeSync(fd);
  renameSync(tmp, target);
}
const bucket = {
  async list(prefix: string, _o?: unknown) {
    const dir = objPath(prefix);
    if (!existsSync(dir)) return { data: [], error: null };
    const data = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map((d) =>
      d.isDirectory() ? { name: d.name, id: null, metadata: null } : { name: d.name, id: d.name, metadata: { size: statSync(join(dir, d.name)).size } });
    record({ server: "storage-api", op: "list", path: prefix, entries: data.length });
    return { data, error: null };
  },
  async createSignedUploadUrl(path: string, _o?: { upsert?: boolean }) {
    const token = `ut_${randomBytes(24).toString("hex")}`;
    uploadTokens.set(token, { path, expiresAt: Date.now() + UPLOAD_TOKEN_TTL_MS, minted: ++mintSeq, revoked: false, mintedBy: currentRequestId() ?? "?" });
    record({ server: "storage-api", op: "sign-upload", path, part: partIndexOf(path) });
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return { data: { signedUrl: `${STORAGE_ORIGIN}${SIGNED_PREFIX}${encoded}?token=${token}`, path, token: "redacted" }, error: null };
  },
  async createSignedUrl(path: string, ttlSeconds: number) {
    const token = `rt_${randomBytes(16).toString("hex")}`;
    readTokens.set(token, { path, expiresAt: Date.now() + ttlSeconds * 1000 });
    return { data: { signedUrl: `${STORAGE_ORIGIN}${READ_PREFIX}${path.split("/").map(encodeURIComponent).join("/")}?token=${token}` }, error: null };
  },
  async download(path: string) {
    const f = objPath(path);
    if (!existsSync(f)) { record({ server: "storage-api", op: "download", path, found: false }); return { data: null, error: { message: "Object not found" } }; }
    const bytes = readFileSync(f);
    record({ server: "storage-api", op: "download", path, bytes: bytes.length, sha256: sha(bytes) });
    return { data: new Blob([bytes]), error: null };
  },
  async upload(path: string, body: Buffer, _o?: { contentType?: string; upsert?: boolean }) {
    durableWrite(objPath(path), Buffer.from(body));
    record({ server: "storage-api", op: "upload", path, bytes: body.length, sha256: sha(Buffer.from(body)), writer: currentRequestId() ?? "?" });
    return { data: { path }, error: null };
  },
  async remove(paths: string[]) {
    let removed = 0;
    for (const p of paths) { const f = objPath(p); if (existsSync(f)) { unlinkSync(f); removed++; } }
    record({ server: "storage-api", op: "remove", requested: paths.length, removed, first: paths[0] ?? null });
    return { data: [], error: null };
  },
};
Object.defineProperty(db.client, "storage", { value: { from(name: string) { if (name !== BUCKET) throw new Error(`unexpected bucket ${name}`); return bucket; } } });
/** Which API request is running (async-context scoped, so concurrent requests cannot mislabel a storage write). */
const requestContext = new AsyncLocalStorage<string>();
const currentRequestId = () => requestContext.getStore() ?? null;

// ── TLS ──────────────────────────────────────────────────────────────────────
const tls = { key: readFileSync(join(TLS_DIR, "server.key")), cert: readFileSync(join(TLS_DIR, "server.crt")) };

// ── storage HTTPS server ─────────────────────────────────────────────────────
const active = new Map<string, number>(); let maxConcurrentPuts = 0; let connSeq = 0;
const storageServer = https.createServer(tls, (req, res) => {
  const url = new URL(req.url ?? "/", "https://fixture.invalid");
  const conn = ++connSeq;
  const send = (status: number, body: unknown) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); } };
  if (req.method === "GET" && url.pathname.startsWith(READ_PREFIX)) {
    const path = url.pathname.slice(READ_PREFIX.length).split("/").map(decodeURIComponent).join("/");
    const t = readTokens.get(url.searchParams.get("token") ?? "");
    if (!t || t.path !== path || t.expiresAt < Date.now() || !existsSync(objPath(path))) return send(400, { error: "invalid read" });
    const bytes = readFileSync(objPath(path));
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ""));
    if (range) { const a = Number(range[1]), z = Math.min(Number(range[2]), bytes.length - 1); res.writeHead(206, { "content-range": `bytes ${a}-${z}/${bytes.length}` }); res.end(bytes.subarray(a, z + 1)); return; }
    res.writeHead(200); res.end(bytes); return;
  }
  if (req.method !== "PUT" || !url.pathname.startsWith(SIGNED_PREFIX)) { record({ server: "storage", conn, method: req.method, route: url.pathname, status: 404 }); return send(404, { error: "not found" }); }
  const path = url.pathname.slice(SIGNED_PREFIX.length).split("/").map(decodeURIComponent).join("/");
  const owner = ownerOfPath(path); const part = partIndexOf(path);
  const token = uploadTokens.get(url.searchParams.get("token") ?? "");
  const base = { server: "storage", conn, method: "PUT", path, part, user: owner, upsert: req.headers["x-upsert"] ?? null, contentType: req.headers["content-type"] ?? null };
  if (!token || token.path !== path || token.revoked || token.expiresAt <= Date.now()) {
    record({ ...base, event: "rejected", status: 400, reason: !token ? "unknown token" : token.revoked ? "revoked token" : token.path !== path ? "token for another path" : "expired token" });
    req.resume(); return send(400, { statusCode: "403", error: "Unauthorized", message: "invalid signature" });
  }
  if (existsSync(objPath(path)) && req.headers["x-upsert"] !== "true") { req.resume(); record({ ...base, event: "rejected", status: 409 }); return send(409, { error: "Duplicate" }); }
  const tmp = join(STORAGE_TMP, randomUUID());
  const out = createWriteStream(tmp); const hash = createHash("sha256");
  out.on("error", () => { /* an aborted body's temp file is discarded below */ });
  let received = 0; let finished = false; let pausedFor: Barrier | null = null;
  const key = owner; active.set(key, (active.get(key) ?? 0) + 1); maxConcurrentPuts = Math.max(maxConcurrentPuts, [...active.values()].reduce((a, b) => a + b, 0));
  const done = () => active.set(key, Math.max(0, (active.get(key) ?? 1) - 1));
  record({ ...base, event: "begin", contentLength: Number(req.headers["content-length"] ?? -1) });
  req.on("data", (chunk: Buffer) => {
    if (finished) return;
    received += chunk.length; hash.update(chunk); out.write(chunk);
    const b = pausedFor ? null : matching("part-midbody", (x) => (x.index ?? null) === part && received >= (x.bytes ?? 1) && (!x.user || x.user === owner));
    if (b) { pausedFor = b; req.pause(); void hold(b, { path, part, received }).then(() => { pausedFor = null; req.resume(); }); }
  });
  const onClose = () => {
    // IncomingMessage also closes after a complete body ('end'); only an incomplete body is an abort.
    // res 'close' reports a vanished client even while the body is paused at a barrier.
    if (finished || req.complete) return;
    finished = true; done(); out.destroy(); try { unlinkSync(tmp); } catch { /* already gone */ }
    record({ ...base, event: "aborted", bytesReceived: received });
  };
  req.on("close", onClose); res.on("close", onClose);
  req.on("end", () => {
    if (finished) return;
    out.end(async () => {
      if (finished) return; finished = true; done();
      const fd = openSync(tmp, "r"); fsyncSync(fd); closeSync(fd);
      mkdirSync(dirname(objPath(path)), { recursive: true }); renameSync(tmp, objPath(path));
      const receipt = `put-${String(seq + 1).padStart(6, "0")}`;
      const landed = record({ ...base, event: "landed", bytes: received, sha256: hash.digest("hex"), receipt });
      const b = matching("part-landed", (x) => (x.index === undefined || x.index === part) && (!x.user || x.user === owner));
      if (b) await hold(b, { path, part, receipt: landed.receipt });
      const delivered = !res.destroyed && !res.socket?.destroyed;
      send(200, { Key: `${BUCKET}/${path}`, Id: receipt });
      record({ ...base, event: "response", status: 200, receipt, delivered });
    });
  });
});

// ── API HTTPS server: the real routers ───────────────────────────────────────
resetSchemaCapabilityMemo();
_setTestClient(db.client, true);
const [{ default: postsRouter }, { default: postcardsRouter }, { default: transportRouter }] = await Promise.all([
  import("../src/routes/posts.ts"), import("../src/routes/postcards.ts"), import("../src/routes/postcardMediaTransport.ts"),
]);
let sessionUnsupported = false;
const app = express();
app.use(layoverServiceAuditContext);
app.use(express.json({ limit: "256kb" }));
app.use((req: any, res: any, next: any) => {
  req.log = { error() {}, info() {}, warn() {}, debug() {}, child() { return req.log; } };
  const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/, "");
  const user = bearerLabel(bearer);
  const route = req.path;
  const id = `req-${String(seq + 1).padStart(6, "0")}`;
  const entry = { server: "api", method: req.method, route, user, tokenKnown: Boolean(tokenUser(bearer)) };
  record({ ...entry, event: "begin", request: id });
  let closedEarly = false; let logged = false;
  res.on("close", () => { if (!res.writableFinished) closedEarly = true; });
  res.on("finish", () => { if (!logged) { logged = true; record({ ...entry, event: "response", request: id, status: res.statusCode, delivered: true, body: null }); } });
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const status = res.statusCode;
    const finish = () => {
      const delivered = !closedEarly && !res.destroyed;
      logged = true;
      record({ ...entry, event: "response", request: id, status, delivered, body: summarize(route, body) });
      return delivered ? json(body) : res;
    };
    const kind = /\/upload-session\/assemble$/.test(route) ? "assemble-committed" : /\/complete$/.test(route) ? "complete-committed" : /\/upload-session$/.test(route) && req.method === "POST" ? "session-response" : /^\/api\/postcards\/drafts\//.test(route) ? "shell-committed" : null;
    const b = kind && status >= 200 && status < 300 ? matching(kind, (x) => !x.user || x.user === user) : null;
    if (!b) return finish();
    void (async () => {
      if (b.expireTokens) for (const t of uploadTokens.values()) if (t.mintedBy === id) t.expiresAt = 0;
      await hold(b, { route, status, request: id, expiredTokens: Boolean(b.expireTokens) });
      finish();
    })();
    return res;
  };
  const arrival = /\/upload-session\/assemble$/.test(route) ? "assemble-arrival" : /\/complete$/.test(route) ? "complete-arrival" : null;
  const b = arrival ? matching(arrival, (x) => !x.user || x.user === user) : null;
  const go = () => {
    if (sessionUnsupported && /\/upload-session(\/assemble)?$/.test(route)) { res.status(404).json({ error: null }); return; }
    requestContext.run(id, () => next());
  };
  // drop: the request reached the server but is never processed (connection reset on release).
  if (b) void hold(b, { route, request: id }).then(() => { if (b.drop) { record({ ...entry, event: "dropped", request: id }); req.socket?.destroy(); } else go(); }); else go();
});
function summarize(route: string, body: any) {
  if (!body || typeof body !== "object") return body ?? null;
  if (/\/upload-session$/.test(route)) return { totalBytes: body.totalBytes, partCount: body.partCount, receivedParts: body.receivedParts, receivedBytes: body.receivedBytes, complete: body.complete, missingParts: (body.missingParts ?? []).map((p: any) => ({ index: p.index, size: p.size })) };
  if (/\/media\/upload-url$/.test(route)) return { mediaId: body.mediaId, path: body.path, uploadUrl: body.uploadUrl ? "redacted" : null };
  return body;
}
for (const r of [postsRouter, postcardsRouter, transportRouter]) app.use("/api", r as any);
const apiServer = https.createServer(tls, app);

// ── control server ───────────────────────────────────────────────────────────
async function snapshotDb() {
  const ids = `('${A.id}','${B.id}')`;
  const posts = await db.query(`SELECT id, author_id, status, media_count, content FROM public.posts WHERE author_id IN ${ids} ORDER BY created_at`);
  const media = await db.query(`SELECT id, post_id, user_id, processing_status, moderation_status, storage_path, file_size_bytes, width, height FROM public.post_media WHERE user_id IN ${ids} ORDER BY created_at`);
  const passport = await db.query(`SELECT post_id, count(*)::int AS n FROM public.passport_postcards WHERE post_id IN (SELECT id FROM public.posts WHERE author_id IN ${ids}) GROUP BY post_id`);
  const receipts = await db.query(`SELECT * FROM public.postcard_shell_receipts WHERE author_id IN ${ids}`).catch((e: unknown) => [{ error: String(e) }]);
  const label = (r: any) => ({ ...r, author: userLabel(r.author_id ?? r.user_id) });
  return { posts: posts.map(label), media: media.map(label), passport, shellReceipts: receipts.map((r: any) => ({ ...r, author: userLabel(r.author_id) })) };
}
function listing() {
  const out: Array<{ path: string; size: number; sha256: string }> = [];
  const walk = (dir: string, rel: string) => { if (!existsSync(dir)) return; for (const d of readdirSync(dir, { withFileTypes: true })) { const p = rel ? `${rel}/${d.name}` : d.name; if (d.isDirectory()) walk(join(dir, d.name), p); else { const b = readFileSync(join(dir, d.name)); out.push({ path: p, size: b.length, sha256: sha(b) }); } } };
  walk(STORAGE_ROOT, ""); return out.sort((a, b) => a.path.localeCompare(b.path));
}
const control = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://control.invalid");
  const body = await new Promise<any>((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });
  const reply = (status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  try {
    switch (`${req.method} ${url.pathname}`) {
      case "GET /state": return reply(200, { apiOrigin: `https://127.0.0.1:${(apiServer.address() as any).port}`, storageOrigin: STORAGE_ORIGIN, users: { A: { id: A.id, token: A.token }, B: { id: B.id, token: B.token } }, dbReport: db.report, pid: process.pid });
      case "POST /arm": { const b: Barrier = { reached: false, released: false, waiters: [], releasers: [], once: true, hits: 0, ...body }; barriers.set(b.id, b); record({ server: "barrier", event: "armed", barrier: b.id, kind: b.kind, index: b.index ?? null, bytes: b.bytes ?? null, user: b.user ?? null }); return reply(200, { ok: true }); }
      case "GET /wait": {
        const b = barriers.get(url.searchParams.get("id") ?? ""); if (!b) return reply(404, { error: "no barrier" });
        if (!b.reached) await Promise.race([new Promise<void>((r) => b.waiters.push(r)), new Promise((r) => setTimeout(r, Number(url.searchParams.get("timeoutMs") ?? 60000)))]);
        return reply(200, { reached: b.reached, info: b.info ?? null });
      }
      case "POST /release": { const b = barriers.get(body.id); if (b) { b.released = true; for (const r of b.releasers.splice(0)) r(); } return reply(200, { ok: Boolean(b) }); }
      case "POST /release-all": { for (const b of barriers.values()) { b.released = true; for (const r of b.releasers.splice(0)) r(); } return reply(200, { ok: true }); }
      case "POST /session": { const u = body.user === "A" ? A : B; const t = `pressed-token-${u.id}-${randomBytes(6).toString("hex")}`; db.tokens[t] = u.id; record({ server: "control", event: "session-minted", user: body.user }); return reply(200, { token: t }); }
      case "POST /revoke": { const owner = userLabel(db.tokens[body.token]); revoked.set(body.token, owner); delete db.tokens[body.token]; record({ server: "control", event: "session-revoked", user: owner }); return reply(200, { ok: true }); }
      case "POST /expire-upload-tokens": { let n = 0; for (const t of uploadTokens.values()) if (t.expiresAt > Date.now()) { t.expiresAt = 0; n++; } record({ server: "control", event: "upload-tokens-expired", count: n }); return reply(200, { expired: n }); }
      case "POST /damage-object": { const f = objPath(body.path); const b = readFileSync(f); writeFileSync(f, b.subarray(0, body.truncateTo)); record({ server: "control", event: "object-damaged", path: body.path, from: b.length, to: body.truncateTo }); return reply(200, { ok: true }); }
      case "POST /session-unsupported": { sessionUnsupported = Boolean(body.value); record({ server: "control", event: "session-route", unsupported: sessionUnsupported }); return reply(200, { ok: true }); }
      case "POST /sql": { if (!body.negativeControl) return reply(400, { error: "negative controls only" }); await db.exec(body.sql); record({ server: "control", event: "negative-control-sql", sql: body.sql }); return reply(200, { ok: true }); }
      case "POST /mark": { record({ server: "control", event: "mark", ...body }); return reply(200, { ok: true }); }
      case "GET /log": { const after = Number(url.searchParams.get("after") ?? 0); return reply(200, log.filter((e) => e.seq > after)); }
      case "GET /snapshot": return reply(200, { log, storage: listing(), db: await snapshotDb(), maxConcurrentPuts, uploadTokensMinted: uploadTokens.size });
      case "POST /shutdown": reply(200, { ok: true }); setTimeout(() => void shutdown(), 20); return;
      default: return reply(404, { error: "unknown control route" });
    }
  } catch (err) { reply(500, { error: err instanceof Error ? err.message : String(err) }); }
});

async function shutdown() {
  for (const b of barriers.values()) { b.released = true; for (const r of b.releasers.splice(0)) r(); }
  await Promise.all([storageServer, apiServer, control].map((s) => new Promise<void>((r) => { s.close(() => r()); (s as any).closeAllConnections?.(); })));
  await db.close(); process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
await new Promise<void>((r) => storageServer.listen(0, "127.0.0.1", r));
STORAGE_ORIGIN = `https://127.0.0.1:${(storageServer.address() as any).port}`;
await new Promise<void>((r) => apiServer.listen(0, "127.0.0.1", r));
await new Promise<void>((r) => control.listen(0, "127.0.0.1", r));
const ready = { control: `http://127.0.0.1:${(control.address() as any).port}`, pid: process.pid };
writeFileSync(join(STATE_DIR, "fixture-ready.json"), JSON.stringify(ready));
console.log(JSON.stringify({ ready }));
