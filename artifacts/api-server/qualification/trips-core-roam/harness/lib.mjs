// Shared helpers for the combined Trips / Core / Roam recovery harness.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawnSync, spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LAB = path.resolve(HERE, "../..");
export const API = path.join(LAB, "src/artifacts/api-server");
export const PGBIN = "/opt/homebrew/opt/postgresql@17/bin";
export const PG = { host: "127.0.0.1", port: 57461, user: "postgres", data: path.join(LAB, "pg/data") };
export const TEMPLATE = process.env.HARNESS_TEMPLATE || "lab_chain_6fe9fdd";

// Deterministic identifiers: every scenario and every replay uses the same names.
export function uid(name) {
  const h = createHash("sha256").update("tcr-v1/" + name).digest();
  h[6] = (h[6] & 0x0f) | 0x40; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
export const PEOPLE = ["O", "A", "R", "H", "X", "M", "T2", "D", "U", "B"];
export const ids = Object.fromEntries([
  ...PEOPLE.map((p) => [p, uid("person/" + p)]),
  ...["PO", "P1", "TRIP", "TRIP2", "TRAIL", "PLAN", "S0", "S1", "S2", "S3", "CTX", "SESS", "DEV", "LAYOUT", "REQ", "QUOTE", "VER",
    "ITEM", "ITEM2", "OUT", "CTL", "POST", "POST2", "LINK", "CLINK", "PAIR", "BK", "ROP", "P2"].map((k) => [k, uid("fact/" + k)]),
]);

export function b64url(buf) { return Buffer.from(buf).toString("base64url"); }
export function jwt(secret, fields) {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })) + "." + b64url(JSON.stringify(fields));
  return head + "." + b64url(createHmac("sha256", secret).update(head).digest());
}

export function pgEnv(db) {
  return { ...process.env, PGHOST: PG.host, PGPORT: String(PG.port), PGUSER: PG.user, PGDATABASE: db, LC_ALL: "en_US.UTF-8",
    PATH: PGBIN + ":" + process.env.PATH };
}
export function psql(db, sqlText, vars = {}) {
  const args = ["-XAtq", "-v", "ON_ERROR_STOP=1"];
  for (const [k, v] of Object.entries(vars)) args.push("-v", `${k}=${v}`);
  const r = spawnSync(PGBIN + "/psql", args, { input: sqlText, encoding: "utf8", env: pgEnv(db), maxBuffer: 64 << 20 });
  if (r.status !== 0) { const e = new Error("psql failed: " + r.stderr.trim()); e.stderr = r.stderr; throw e; }
  return r.stdout.trim();
}
export function psqlTry(db, sqlText) {
  try { return { ok: true, out: psql(db, sqlText) }; } catch (e) { return { ok: false, err: String(e.stderr || e.message).trim() }; }
}
// Destination check before every new connection target: the lab cluster only.
export function verifyCluster() {
  const r = spawnSync(PGBIN + "/psql", ["-XAtq", "-c", "select current_setting('data_directory')||'|'||current_setting('port')||'|'||version()"],
    { encoding: "utf8", env: pgEnv("postgres") });
  if (r.status !== 0) throw new Error("lab cluster unreachable: " + r.stderr);
  const [dir, port] = r.stdout.trim().split("|");
  if (path.resolve(dir) !== path.resolve(PG.data) || Number(port) !== PG.port) throw new Error("unexpected cluster " + r.stdout);
  return r.stdout.trim();
}
export async function freePort() {
  const s = net.createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  s.close();
  await once(s, "close");
  return p;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms, what, step = 25) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("bounded wait expired: " + what);
    await sleep(step);
  }
}
export function sha256(s) { return createHash("sha256").update(s).digest("hex"); }
export function newSecret() { return randomBytes(32).toString("hex"); }

// Child process with line-delimited JSON on stdout and a "go" channel on stdin.
export function child(name, script, env, log) {
  const proc = spawn(process.execPath, ["--import", path.join(HERE, "guard.mjs"), "--import", "tsx/esm", script], {
    cwd: API, env: { ...process.env, ...env, NODE_NO_WARNINGS: "1" }, stdio: ["pipe", "pipe", "pipe"],
  });
  const events = [];
  const waiters = [];
  let buf = "";
  proc.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let ev; try { ev = JSON.parse(line); } catch { ev = { event: "text", line }; }
      events.push(ev); log(name, "out", ev);
      for (const w of [...waiters]) if (w.test(ev)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ev); }
    }
  });
  proc.stderr.on("data", (d) => log(name, "err", String(d)));
  const exited = once(proc, "exit");
  return {
    proc, events, exited, name,
    wait(test, ms, what) {
      const hit = events.find(test);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { test, resolve };
        waiters.push(w);
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`bounded wait expired: ${name} ${what}`)); }, ms);
        exited.then(() => setTimeout(() => { if (waiters.includes(w)) { clearTimeout(t); waiters.splice(waiters.indexOf(w), 1); reject(new Error(`${name} exited before ${what}`)); } }, 50));
        const r = w.resolve; w.resolve = (v) => { clearTimeout(t); r(v); };
      });
    },
    go() { proc.stdin.write("go\n"); },
    kill() { proc.kill("SIGKILL"); return exited; },
  };
}
