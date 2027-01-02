/**
 * Run with replay.py --observer. Owns a world (PostgreSQL, a writer process and
 * an observer process) and lets the app's own hook and stream client, running
 * under Jest, watch the observer process while the writer is interrupted.
 *
 * The journal stands in for the hosted channel. Nothing reaches the observer
 * unless the app test asks for `deliver`, so a lost event stays lost.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeWorld, gate, ANA, BEN, REQUEST, type World, type Api }
  from "../../../../artifacts/api-server/src/test/helpers/acceptRecoveryWorld.ts";

if (!process.env.LAB_PG) throw new Error("Use the disposable PostgreSQL runner");
const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, "../../../../travel-buddy-standalone");

let world: World | null = null;
let writer: Api, observer: Api;
const notices = () => world!.journal().filter((e) => e.kind === "event" && e.type === "request.cancelled" && e.to.includes(ANA)); // the observer is the sender; the recipient gets their own
const stored = async () => (await world!.gw.rows("message_requests", { id: REQUEST }))[0]?.status;

const actions: Record<string, (body: any) => Promise<unknown>> = {
  async reset({ token }) {
    await world?.close();
    world = await makeWorld();
    world.gw.users.set(token, ANA);
    [writer, observer] = await Promise.all([world.api(), world.api()]);
    return { origin: `http://127.0.0.1:${observer.port}`, viewer: ANA, other: BEN, request: REQUEST, store: world.gw.store.kind };
  },
  /** Withdraw on the writer. `crash` kills it after the commit and before it publishes. */
  async withdraw({ crash }) {
    const held = gate();
    let committedAt = 0;
    world!.gw.after = async (op) => {
      if (op.worker !== writer.name || op.label !== "request:cancelled") return;
      committedAt = Date.now();
      if (crash) await held.arrive();
    };
    const reply = writer.call(ANA, "POST", `/message-requests/${REQUEST}/cancel`);
    if (crash) { await held.reached; await writer.kill(); held.open(); }
    const { status, lost } = await reply;
    world!.gw.after = null;
    // The route writes its HTTP response before synchronously publishing.
    // An IPC acknowledgement on the same worker waits for that JS turn to
    // finish without advancing the clock, manufacturing an event or retrying.
    if (!crash && !lost && status === 200) await writer.advance(0);
    return { committedAt, status, lost: !!lost, stored: await stored(), notices: notices().length };
  },
  /** Hand the writer's actual event to the observer process, `times` over. */
  async deliver({ times = 1 }) {
    const [event] = notices();
    if (!event) throw new Error("the writer published nothing");
    const frame = { type: event.type, payload: event.payload, ts: new Date().toISOString() };
    for (let i = 0; i < times; i++) await observer.deliver(event.to, frame);
    return {};
  },
  /** End the observer's session. `signal` also closes its stream as a live revocation does. */
  async revoke({ token, signal }) {
    world!.gw.users.delete(token);
    if (signal) await observer.terminate(ANA);
    return { revokedAt: Date.now() };
  },
};

const control = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    const answer = await actions[req.url!.slice(1)]!(raw ? JSON.parse(raw) : {});
    res.writeHead(200).end(JSON.stringify(answer));
  } catch (error) {
    res.writeHead(500).end(String((error as Error).stack));
  }
});
control.listen(0, "127.0.0.1");
await once(control, "listening");
try {
  const jest = spawn(process.execPath, ["node_modules/jest/bin/jest.js", "--runInBand", "--forceExit", "--colors=false",
    ...(process.argv[2] ? ["-t", process.argv[2]] : []),
    "--testMatch=<rootDir>/integration/**/*.component.test.tsx", "--runTestsByPath", "integration/withdrawalObserver.component.test.tsx"], {
    cwd: mobile, stdio: "inherit",
    env: { ...process.env, CI: "true", EXPO_NO_DOTENV: "1", LAB_CONTROL: `http://127.0.0.1:${(control.address() as AddressInfo).port}` },
  });
  const [code] = await once(jest, "exit");
  process.exitCode = code ?? 1;
} finally {
  control.close();
  await world?.close();
}
