// One API process of any version, for rehearse.mjs. It loads the routes of the source folder it is given, talks to a
// loopback PostgREST only, and takes the bearer token as the id of the person who asks.
// Use the production app and signal handler for the current version, leaving the older controls unchanged.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { API_SRC: src, REST: rest, SERVICE: service } = process.env;
assert.match(rest ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
const need = createRequire(join(src, "index.ts")), load = (file) => import(pathToFileURL(join(src, file)).href);
const express = need("express"), { createClient } = need("@supabase/supabase-js");
let send = (url, init) => fetch(String(url).replace("/rest/v1/", "/"), { ...init, redirect: "error" });
// Newer versions ask for the receipt of each reviewed migration first, as lib/supabase.ts does.
if (existsSync(join(src, "lib/capability/v2SchemaCapability.ts"))) {
  const { withV2SchemaCapability } = await load("lib/capability/v2SchemaCapability.ts");
  if (withV2SchemaCapability) send = withV2SchemaCapability(rest, send);
}
const client = createClient(rest, service, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: send } });
client.auth.getUser = async (id) => ({ data: { user: /^[0-9a-f-]{36}$/.test(id ?? "") ? { id, app_metadata: {}, user_metadata: {} } : null }, error: null });
(await load("lib/http.ts"))._setTestClient(client, true);
(await load("lib/supabase.ts"))._setTestServiceClient(client);
const current = process.env.CURRENT_API === "1";
const lifecycle = current ? (await load("lib/apiShutdown.ts")).apiShutdown : null;
const app = current ? (await load("app.ts")).default : express();
if (!current) {
  app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error: (o, m) => console.error(m, o?.err?.message ?? ""), debug() {}, info() {} } }); next(); });
  for (const route of ["trips", "messaging", "requests", "groupChat", "trips-expansion"]) app.use("/api", (await load(`routes/${route}.ts`)).default);
}
if (existsSync(join(src, "routes/tripLeave.ts"))) {
  const { startDepartureNotices } = await load("routes/tripLeave.ts");
  if (lifecycle) lifecycle.startJobs(() => startDepartureNotices());
  else startDepartureNotices?.();
}
const server = app.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
lifecycle?.bind(server);
process.once("disconnect", () => process.exit(1));
