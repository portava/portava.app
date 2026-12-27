/**
 * One API process for withdrawnAcrossProcesses.db.test.ts. Not a test file.
 *
 * The parent names the loopback origin over IPC, and nothing else can be reached from here: no weather, no map data. A
 * token is the id of its person, because who somebody is, is not the question of that suite. The client is the real
 * supabase-js client and is opted in to the memory of a server (lib/hotPathCache.ts). The clock of this process stands
 * still until the parent moves it (`{ advanceMs }`), so that no memory ends by itself.
 */
import type { AddressInfo } from "node:net";
import express from "express";

import { _markHotPathCacheableForTest } from "../../lib/hotPathCache.js";
import { _setTestClient } from "../../lib/http.js";
import { _markPostgrestBackedForTest, _setTestServiceClient } from "../../lib/supabase.js";
import blocks from "../../routes/blocks.js";
import compass from "../../routes/compass.js";
import compassHome from "../../routes/compassHome.js";
import discovery from "../../routes/discovery.js";
import follows from "../../routes/follows.js";
import places from "../../routes/placesCanonical.js";
import profile from "../../routes/profile.js";
import { gatewayClient } from "./roamLocalGateway.ts";

if (process.env.NODE_ENV !== "test" || !process.send) throw new Error("withdrawnApiProcess runs only under its local suite");
let now = Date.now();
Date.now = () => now;
process.on("disconnect", () => process.exit()); // the test run is gone; do not outlive it

process.once("message", ({ origin, service }: { origin: string; service: string }) => {
  const reach = globalThis.fetch;
  globalThis.fetch = (url, init) => new URL(url instanceof Request ? url.url : url).origin === origin ? reach(url, init) : Promise.reject(new Error("outside of this suite"));
  const client = gatewayClient(origin, service, (token) => token);
  _setTestClient(client, true);
  _setTestServiceClient(client);
  _markPostgrestBackedForTest(client);
  _markHotPathCacheableForTest(client);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error() {}, debug() {}, info() {} } }); next(); });
  app.use("/api", blocks, compass, compassHome, discovery, follows, places, profile);
  process.on("message", (m: { advanceMs?: number }) => {
    if (typeof m?.advanceMs !== "number") return;
    now += m.advanceMs;
    process.send!({ now });
  });
  const server = app.listen(0, "127.0.0.1", () => process.send!({ port: (server.address() as AddressInfo).port }));
});
