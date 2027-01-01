/**
 * One API process for signOutAcrossProcesses.db.test.ts. Not a test file.
 *
 * The parent names the loopback origin over IPC, and gatewayClient refuses every other one. The client is the real
 * supabase-js client and asks that origin who a token belongs to. It is opted in to the real sign-in memory
 * (lib/hotPathCache.ts), as the one service client of a server is. The clock of this process stands still until the
 * parent moves it (`{ advanceMs }`), so that a case can say "29.999 seconds later".
 *
 * With `inbox` it also tells the other API processes about a changed inbox, and hears them. The signed message and its
 * check are the real ones (lib/telegraphBroadcast.ts); the parent carries it, as the realtime service does for a server.
 */
import type { AddressInfo } from "node:net";
import express from "express";

import { _markHotPathCacheableForTest } from "../../lib/hotPathCache.js";
import { _setTestClient } from "../../lib/http.js";
import { _markPostgrestBackedForTest, _setTestServiceClient } from "../../lib/supabase.js";
import { wireInboxBroadcast } from "../../lib/telegraphBroadcast.js";
import devices from "../../routes/devices.js";
import notifications from "../../routes/notifications.js";
import requests from "../../routes/requests.js";
import { gatewayClient } from "./roamLocalGateway.ts";

if (process.env.NODE_ENV !== "test" || !process.send) throw new Error("signOutApiProcess runs only under its local suite");
let now = Date.now();
Date.now = () => now;
process.on("disconnect", () => process.exit()); // the test run is gone; do not outlive it

process.once("message", ({ origin, service, inbox }: { origin: string; service: string; inbox: boolean }) => {
  const client = gatewayClient(origin, service, () => null);
  delete (client.auth as { getUser?: unknown }).getUser; // the synthetic one; what remains is the real method
  _setTestClient(client, true);
  _setTestServiceClient(client);
  _markPostgrestBackedForTest(client);
  _markHotPathCacheableForTest(client);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  app.use("/api", devices, requests, notifications);
  process.on("message", (m: { advanceMs?: number }) => {
    if (typeof m?.advanceMs !== "number") return;
    now += m.advanceMs;
    process.send!({ now });
  });
  if (inbox) {
    const channel = {
      on(_type: string, _filter: unknown, hear: (message: unknown) => void) { process.on("message", (m: { inbox?: unknown }) => { if (m?.inbox) hear(m.inbox); }); return channel; },
      async send(message: unknown) { process.send!({ inbox: message }); return "ok"; },
    };
    wireInboxBroadcast(channel as unknown as Parameters<typeof wireInboxBroadcast>[0], service);
  }
  const server = app.listen(0, "127.0.0.1", () => process.send!({ port: (server.address() as AddressInfo).port }));
});
