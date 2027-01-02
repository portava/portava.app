/**
 * roamLocalGateway: the installed PostgREST in front of one throwaway database, and the real supabase-js client
 * that reaches it. Used by the Roam suites that go through the mounted routes. Not a test file.
 *
 * The gateway listens on 127.0.0.1, on a port probed here, with a token secret made for this run. The client dials
 * that origin only and follows no redirect. Neither the origin nor the token is read from the environment.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";

import { pressedPostgresServer } from "./pressedPostgres.js";

export type Gateway = Awaited<ReturnType<typeof localGateway>>;
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+$/;

export async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}
export async function stopped(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, "exit");
  child.kill(signal);
  await gone;
}

/** One PostgREST process. `restart` ends it and starts another on the same origin. */
export async function localGateway(database: string) {
  pressedPostgresServer(database);
  const binary = process.env["TRIPS_LOCAL_POSTGREST"];
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  const port = await freePort(), origin = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
  const body = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
  let child!: ChildProcess;
  async function start() {
    child = spawn(binary!, [], { stdio: "ignore", env: { PATH: process.env["PATH"], PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon", PGRST_DB_POOL: "6",
      PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
    for (let n = 0; n < 400 && child.exitCode === null; n++) {
      if (await fetch(`${origin}/feature_flags?limit=0`, { headers: { Authorization: `Bearer ${service}` } }).then((r) => r.ok, () => false)) return child.pid!;
      await new Promise((r) => setTimeout(r, 50));
    }
    await stopped(child, "SIGKILL");
    return assert.fail("the local database gateway never answered");
  }
  await start();
  return { origin, service, pid: () => child.pid!, start, stop: () => stopped(child, "SIGKILL") }; // PostgREST does not always end on SIGTERM, and it keeps nothing
}

/** The client the server uses, on a loopback gateway. `personOf` says whose a bearer token is; only that identity check is synthetic. */
export function gatewayClient(origin: string, service: string, personOf: (token: string) => string | null) {
  assert.match(origin, LOOPBACK);
  const client = createClient(origin, service, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => {
      const at = String(url).replace("/rest/v1/", "/");
      assert.equal(new URL(at).origin, origin);
      return fetch(at, { ...init, redirect: "error" });
    } } });
  client.auth.getUser = (async (token?: string) => {
    const id = token ? personOf(token) : null;
    return { data: { user: id ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null };
  }) as typeof client.auth.getUser;
  return client;
}
