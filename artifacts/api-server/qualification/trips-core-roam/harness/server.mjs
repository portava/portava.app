// Separate API process: the unmodified Roam, Trips (whole-trail reviews, members)
// and Rent-a-Buddy coordination routers over a local PostgREST. Only identity
// verification is synthetic (bearer token -> user id), as in the existing
// mounted Roam exercises. Run with --import guard.mjs --import tsx/esm.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";

const cfg = JSON.parse(process.env.HARNESS_CFG);
const require = createRequire(path.join(process.cwd(), "package.json"));
const src = (p) => import(pathToFileURL(path.resolve("src", p)).href);
const client = require("@supabase/supabase-js").createClient(cfg.origin, cfg.service, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, opts) => fetch(String(input).replace("/rest/v1/", "/"), opts) },
});
client.auth.getUser = async (tok) => {
  const role = Object.keys(cfg.tokens).find((k) => cfg.tokens[k] === tok);
  return { data: { user: role ? { id: cfg.users[role], app_metadata: {}, user_metadata: {} } : null }, error: null };
};
(await src("lib/http.ts"))._setTestClient(client, true);
(await src("lib/supabase.ts"))._setTestServiceClient(client);
const express = require("express");
const app = express();
app.use(express.json());
const roleOf = (req) => {
  const t = req.headers.authorization?.slice(7).trim();
  return Object.keys(cfg.tokens).find((k) => cfg.tokens[k] === t) ?? "none";
};
app.use((req, res, next) => {
  const quiet = () => {};
  req.log = { warn: (d, m) => console.log(JSON.stringify({ event: "warn", msg: m, err: d?.err?.message })), error: (d, m) => console.log(JSON.stringify({ event: "error", msg: m, err: d?.err?.message })), info: quiet, debug: quiet, child() { return this; } };
  const started = Date.now();
  res.on("finish", () => console.log(JSON.stringify({ event: "http", m: req.method, p: req.originalUrl, s: res.statusCode, role: roleOf(req), ms: Date.now() - started })));
  next();
});
app.use("/api", (await src("routes/roamOutings.ts")).default);
app.use("/api", (await src("routes/trips.ts")).default);
app.use("/api", (await src("routes/rentABuddy.ts")).default);
app.use((err, req, res, _next) => {
  console.log(JSON.stringify({ event: "unhandled", p: req.originalUrl, err: String(err?.message ?? err) }));
  res.status(500).json({ error: "internal" });
});
const server = app.listen(cfg.port, "127.0.0.1");
await once(server, "listening");
console.log(JSON.stringify({ event: "listening", port: server.address().port }));
