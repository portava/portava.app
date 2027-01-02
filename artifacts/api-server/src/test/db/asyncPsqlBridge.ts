/**
 * The real supabase-js client over psql, one child process and so one database session for each request. Not a test file.
 * Two requests made at once really run at once, which the blocking helpers of localDb.ts cannot show. The translation of the
 * requests is postgrestSqlBridge.ts's.
 */
import { spawn } from "node:child_process";
import { LOCAL_DB_URL } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine, type Row } from "./postgrestSqlBridge.js";

export interface SessionResult { status: number; lines: string[]; stderr: string }

/** One psql session, without blocking this process. */
export function session(script: string): Promise<SessionResult> {
  return new Promise((done, failed) => {
    const child = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", LOCAL_DB_URL], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", failed);
    child.on("close", (code) => done({ status: code ?? -1, lines: out.split("\n").filter(Boolean), stderr: err }));
    child.stdin.end(script);
  });
}

function asError(stderr: string): Error {
  const m = /ERROR:\s+([0-9A-Z]{5}):\s+(.*)/.exec(stderr);
  return Object.assign(new Error(m?.[2] ?? stderr.trim()), { code: m?.[1] ?? "XX000" });
}

const engine: BridgeEngine = {
  async request(statements, role, claims) {
    const set = `SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) IS NULL`;
    const r = await session(["\\set VERBOSITY verbose", "BEGIN;", `SET LOCAL ROLE ${role};`, `${set};`, ...statements.map((s) => `${s.trim().replace(/;$/, "")};`), "COMMIT;"].join("\n"));
    if (r.status !== 0) throw asError(r.stderr);
    return r.lines.at(-1) ?? "null";
  },
  async query(sql) {
    const r = await session(`\\set VERBOSITY verbose\nSELECT COALESCE(json_agg(t.*), '[]'::json)::text FROM (${sql}) t;`);
    if (r.status !== 0) throw asError(r.stderr);
    return JSON.parse(r.lines.join("\n") || "[]") as Row[];
  },
};

let made = 0;
export function openBridge(): Bridge {
  made += 1;
  return makeBridge(engine, { url: `http://async-psql-${process.pid}-${made}.invalid`, tokens: () => ({}) });
}
