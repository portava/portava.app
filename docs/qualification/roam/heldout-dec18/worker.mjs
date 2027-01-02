// One coordinator process. The parent kills it at the requested point.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { origin, service, base, token, principal, mode } = JSON.parse(process.env.HELDOUT_WORKER);
const src = (p) => import(pathToFileURL(resolve("src", p)).href);
const store = createRequire(resolve("package.json"))("@supabase/supabase-js").createClient(origin, service, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, opts) => fetch(String(input).replace("/rest/v1/", "/"), opts) },
});
const owner = (await src("services/roam/TripsCoordination.ts")).roamTripsOwner(base, async () => token);
const command = owner.command;
const stopHere = () => { process.send({ ready: true }); return new Promise(() => {}); };
owner.command = async (...args) => {
  if (mode === "killed_early" && args[1] === "reserve") await stopHere();
  const reply = await command(...args);
  if (mode === "killed" && args[1] === "execute") await stopHere();
  return reply;
};
try {
  const { runRoamCoordinator } = await src("server/trips/roamCoordinator.ts");
  process.send({ worker: await runRoamCoordinator(store, principal, owner) });
} catch (error) {
  process.send({ worker: "error", detail: String(error?.message ?? error) });
}
process.disconnect();
