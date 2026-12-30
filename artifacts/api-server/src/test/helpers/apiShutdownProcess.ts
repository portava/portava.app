// Started only by apiShutdown.test.ts. Use the serving process's actual HTTP
// admission and signal handlers, with a synthetic write released over IPC.
import assert from "node:assert/strict";
import { writeSync } from "node:fs";
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apiShutdown } from "../../lib/apiShutdown.js";
import { departurePass } from "../../server/trips/departureNotices.js";

assert.ok(process.send);
const report = (message: string) => writeSync(1, message + "\n");
const app = express();
app.use(apiShutdown.admit);
app.get("/api/healthz", (_req, res) => { res.json({ status: "ok" }); });
let release!: () => void;
const pending = new Promise<void>(resolve => { release = resolve; });
app.post("/write", express.json(), async (_req, res) => {
  res.once("close", () => { if (!res.writableEnded) process.send!("disconnected"); });
  process.send!("writing");
  await pending;
  report("committed");
  void apiShutdown.track(new Promise<void>(done => {
    setImmediate(() => { report("effect"); done(); });
  }));
  res.json({ saved: true });
});

app.get("/stream", (_req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(": hello\n\n");
  apiShutdown.subscription(res);
});

const server = app.listen(0, "127.0.0.1", (error) => {
  assert.ifError(error);
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  process.send!(bound.port);
});
apiShutdown.bind(server, () => { report("failed pass"); });
apiShutdown.signal.addEventListener("abort", () => process.send!("draining"));
process.once("disconnect", () => process.exit(2));

const db = {
  async rpc(name: string) {
    report(name);
    return name === "claim_trip_departure_notice"
      ? { data: { trip: "trip", person: "guest", membership: "2026-12-30T10:10:10Z", lease: "lease" } }
      : { data: true };
  },
} as unknown as SupabaseClient;
const poll = departurePass(() => db, async () => {
  process.send!("claimed");
  await pending;
  return null;
}, error => { throw error; });

process.on("message", command => {
  if (command === "failures") {
    apiShutdown.job(() => { throw new Error("setup error"); });
    apiShutdown.job(async () => { throw new Error("rejected pass"); });
    apiShutdown.job(() => Promise.reject(new Error("already handled")).catch(() => report("handled")));
    setImmediate(() => process.send!("settled"));
  }
  if (command === "release") release();
  if (command === "poll") apiShutdown.startJobs(() => apiShutdown.job(poll));
  if (command === "delayed") {
    // A startup callback may already be queued when the signal arrives.
    apiShutdown.startJobs(() => report("unexpected startup"));
    setTimeout(() => {
      apiShutdown.job(async () => { report("unexpected pass"); });
      process.send!("ticked");
    }, 0);
  }
});
