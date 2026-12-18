// One Core worker process. Runs the unmodified production drain sequence
// (runMixedRecovery, then runRoamCoordinator until idle) once, with the
// production transport roamTripsOwner. Barriers are injected only around the
// transport: pause before sending a command, or hold a reply after the owner
// committed it. The harness answers "go" on stdin, or SIGKILLs this process.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import readline from "node:readline";

const cfg = JSON.parse(process.env.WORKER_CFG);
const require = createRequire(path.join(process.cwd(), "package.json"));
const src = (p) => import(pathToFileURL(path.resolve("src", p)).href);
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const lines = readline.createInterface({ input: process.stdin });
const gates = [];
lines.on("line", (l) => { if (l.trim() === "go") gates.shift()?.(); });
const gate = () => new Promise((r) => gates.push(r));

const client = require("@supabase/supabase-js").createClient(cfg.origin, cfg.service, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, opts) => fetch(String(input).replace("/rest/v1/", "/"), opts) },
});
(await src("lib/supabase.ts"))._setTestServiceClient(client);
const { roamTripsOwner } = await src("services/roam/TripsCoordination.ts");
const { runMixedRecovery, runRoamCoordinator } = await src("server/trips/roamCoordinator.ts");
const real = roamTripsOwner(cfg.apiBase, async () => cfg.token);
const pauseBefore = new Set(cfg.pauseBefore ?? []), holdAfter = new Set(cfg.holdAfter ?? []);
async function around(kind, action, send) {
  if (pauseBefore.has(action)) { emit({ event: "paused", phase: action, kind }); await gate(); }
  emit({ event: "sent", phase: action, kind });
  let reply, failure;
  try { reply = await send(); } catch (e) { failure = e; }
  emit({ event: "replied", phase: action, kind, reply: reply ?? null, failure: failure ? { name: failure.constructor?.name, message: failure.message } : null });
  if (holdAfter.has(action)) { emit({ event: "held", phase: action, kind }); await gate(); emit({ event: "released", phase: action }); }
  if (failure) throw failure;
  return reply;
}
const owner = {
  rabCommand: (booking, action, operation) => around("rab", "rab-" + action, () => real.rabCommand(booking, action, operation)),
  command: (link, action, op) => around("roam", action, () => real.command(link, action, op)),
  review: (link) => real.review(link),
};
let mixed;
try { mixed = await runMixedRecovery(client, cfg.principal, owner); }
catch (e) { mixed = e?.constructor?.name === "RoamOwnerRefusal" ? "refused" : e?.constructor?.name === "RoamOwnerPaused" ? "paused" : "error:" + (e?.constructor?.name ?? "") + ":" + (e?.message ?? e); }
emit({ event: "mixed", value: mixed });
const core = [];
if (cfg.drain !== false) {
  try { for (let n = 0; n < 16; n++) { const r = await runRoamCoordinator(client, cfg.principal, owner); core.push(r); if (r === "idle") break; } }
  catch (e) { core.push("error:" + (e?.message ?? e)); }
}
emit({ event: "result", mixed, core });
lines.close();
process.exit(0);
