/**
 * acceptRecoveryWorker — one API process, started by acceptRecoveryWorld.ts and
 * killed by it. Not a test file.
 *
 * It mounts the CURRENT messaging and block routers and lets getServiceClient()
 * build the real supabase-js client against the gateway. Nothing is injected, so
 * a kill takes the whole process: handler, caches and unsent side effects.
 *
 * Realtime has no table, so what this process publishes is appended to a journal
 * file synchronously; a line that is there was published before the process died.
 */
import { appendFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import path from "node:path";

const base = process.env["SUPABASE_URL"] ?? "";
const name = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
if (process.env.NODE_ENV !== "test" || !process.send || !/^api-[1-9]\d*$/.test(name) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base.endsWith(":9")) {
  throw new Error("accept recovery requires a local fixture worker");
}

// A process whose clock can be moved, so a schedule can say "two minutes later"
// without waiting two minutes. Only this process's reading of time changes.
let offset = Number(process.env["LAB_CLOCK_OFFSET_MS"] ?? 0);
const RealDate = Date;
const realPerformanceNow = performance.now.bind(performance);
globalThis.Date = class extends RealDate {
  constructor(...args: any[]) { if (args.length === 0) super(RealDate.now() + offset); else super(...(args as [any])); }
  static override now(): number { return RealDate.now() + offset; }
} as DateConstructor;
performance.now = () => realPerformanceNow() + offset;
process.on("message", (m: any) => { if (typeof m?.advanceMs === "number") { offset += m.advanceMs; process.send?.({ advanced: offset }); } });

process.on("disconnect", () => process.exit()); // the test run is gone; do not outlive it

const journal = process.env["LAB_JOURNAL"]!;
const note = (entry: Record<string, unknown>) => appendFileSync(journal, `${JSON.stringify({ worker: name, ...entry })}\n`);

// index.ts installs the same backstop: fire-and-forget work that throws is
// logged and the process keeps serving.
process.on("unhandledRejection", (reason) => note({ kind: "unhandled", message: String((reason as Error)?.message ?? reason) }));

const source = process.env["LAB_SOURCE_ROOT"]!;
const load = (file: string) => import(pathToFileURL(path.join(source, file)).href);
const { default: express } = await import("express");
const { setBroadcastHook, publishToUsersLocal, terminateUserConnectionsLocal } = await load("lib/telegraphEvents.ts");
const { default: messagingRouter } = await load("routes/messaging.ts");
const { default: blocksRouter } = await load("routes/blocks.ts");
const { default: streamRouter } = await load("routes/telegraphStream.ts");

setBroadcastHook((userIds: string[], event: any) => note({ kind: "event", type: event.type, to: userIds, threadId: event.threadId ?? null, payload: event.payload }));

// What the hosted channel would hand this process: another worker's event, or a revocation.
process.on("message", (m: any) => {
  if (m?.deliver) publishToUsersLocal(m.deliver.to, m.deliver.event);
  else if (typeof m?.terminate === "string") terminateUserConnectionsLocal(m.terminate);
  else return;
  process.send?.({ handled: true });
});

const app = express();
app.use(express.json());
app.use((req: any, _res: any, next: () => void) => {
  const at = (level: string) => (obj: any, msg?: string) => note({ kind: "log", level, msg: msg ?? String(obj), code: obj?.err?.code });
  req.log = { info: at("info"), warn: at("warn"), error: at("error"), debug: () => {} };
  next();
});
app.use("/api", messagingRouter);
app.use("/api", blocksRouter);
app.use("/api", streamRouter);
const server = app.listen(0, "127.0.0.1", () => process.send?.({ port: (server.address() as AddressInfo).port }));
