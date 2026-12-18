/**
 * One Roam coordinator worker as its own operating-system process, so that a
 * test can kill it. Started by bookingOwnerRoamWorld.ts with child_process.fork;
 * not a test file and never imported.
 *
 * It runs the production loop body (runRoamCoordinator) once, with its own
 * PostgreSQL session for Core and the production transport to the owner. With
 * BOOKING_OWNER_STOP=<function>:<before|after> it reports that it has reached
 * that Core call and then does nothing more: the parent ends it with SIGKILL.
 */
import pg from "pg";

import { runRoamCoordinator } from "../../server/trips/roamCoordinator.ts";
import { roamTripsOwner } from "../../services/roam/TripsCoordination.ts";

type Store = Parameters<typeof runRoamCoordinator>[0];
const env = (name: string) => { const v = process.env[name]; if (!v) throw new Error(`${name} is required`); return v; };
const principal = env("BOOKING_OWNER_PRINCIPAL");
const [stopFn, stopWhen] = (process.env["BOOKING_OWNER_STOP"] ?? "").split(":");
const tell = (message: unknown) => new Promise<void>((done) => process.send!(message, () => done()));
const forever = () => new Promise<never>(() => { setInterval(() => {}, 1 << 30); });

const client = new pg.Client({ connectionString: env("BOOKING_OWNER_DB") });
await client.connect();
await client.query("SET TIME ZONE 'UTC'");
await client.query("SET ROLE service_role");

const calls: Array<{ fn: string; args: Record<string, unknown>; data: unknown }> = [];
const store = { rpc: async (fn: string, args: Record<string, unknown>) => {
  if (!/^[a-z_]+$/.test(fn) || Object.keys(args).some((k) => !/^[a-z_]+$/.test(k))) throw new Error("unexpected call");
  if (fn === stopFn && stopWhen === "before") { await tell({ stopped: `before ${fn}`, calls }); await forever(); }
  const keys = Object.keys(args);
  const values = keys.map((k) => { const v = args[k]; return v !== null && typeof v === "object" ? JSON.stringify(v) : v; });
  const data = (await client.query(`SELECT public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) v`, values)).rows[0].v;
  calls.push({ fn, args, data });
  if (fn === stopFn && stopWhen === "after") { await tell({ stopped: `after ${fn}`, calls }); await forever(); }
  return { data, error: null };
} };

try {
  const result = await runRoamCoordinator(store as unknown as Store, principal, roamTripsOwner(env("BOOKING_OWNER_BASE"), async () => principal));
  await tell({ result, calls });
} catch (err) {
  await tell({ error: String((err as Error)?.message ?? err), calls });
}
await client.end();
process.exit(0);
