import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { getServiceClient } from "../../lib/supabase.js";
import { logger } from "../../lib/logger.js";
import {
  roamTripsOwner,
  RoamOwnerRefusal,
} from "../../services/roam/TripsCoordination.js";

type Store = NonNullable<ReturnType<typeof getServiceClient>>;
export async function runRoamCoordinator(
  store: Store,
  principal: string,
  owner: ReturnType<typeof roamTripsOwner>,
) {
  const claim = randomUUID();
  const { data: job, error } = await store.rpc("roam_core_claim", {
    worker_principal: principal,
    claim,
  });
  if (error) throw error;
  if (!job?.operation) return "idle";
  const operation = { operation: job.operation, review: job.review };
  let state: string,
    receipt = null;
  try {
    let current = await owner.command(job.link, "reconcile", operation);
    if (current.state === "absent")
      current = await owner.command(job.link, "reserve", operation);
    if (current.state === "reserved")
      current = await owner.command(job.link, "execute", operation);
    state = current.state;
    receipt = current.receipt;
  } catch (err) {
    if (!(err instanceof RoamOwnerRefusal)) throw err;
    // The caller can no longer establish current authority. An inaccessible effect is unknown.
    state = "needs_review";
  }
  const saved = await store.rpc("roam_core_finish", {
    key: job.operation,
    claim,
    result: state,
    proof: receipt,
  });
  if (saved.error || !saved.data)
    throw new Error(
      "Roam coordinator lease or outcome requires reconciliation",
    );
  return state;
}
export function startRoamCoordinator() {
  const base = process.env.ROAM_OWNER_API_BASE,
    principal = process.env.ROAM_COORDINATOR_PRINCIPAL,
    file = process.env.ROAM_COORDINATOR_TOKEN_FILE;
  if (!base || !principal || !file) return;
  const owner = roamTripsOwner(base, async () =>
    (await readFile(file, "utf8")).trim(),
  );
  let running = false;
  async function drain() {
    const client = getServiceClient();
    if (running || !client) return;
    running = true;
    try {
      for (let n = 0; n < 16; n++)
        if ((await runRoamCoordinator(client, principal!, owner)) === "idle")
          break;
    } catch (err) {
      logger.warn(
        { err },
        "Roam coordinator will reconcile its original operation",
      );
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void drain(), 5000);
  timer.unref();
  void drain();
  return () => clearInterval(timer);
}
