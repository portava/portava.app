import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { getServiceClient } from "../../lib/supabase.js";
import { logger } from "../../lib/logger.js";
import {
  roamTripsOwner,
  RoamOwnerRefusal,
  RoamOwnerPaused,
} from "../../services/roam/TripsCoordination.js";
import { apiShutdown } from "../../lib/apiShutdown.js";
type Store = NonNullable<ReturnType<typeof getServiceClient>>;
export async function runRoamCoordinator(
  store: Store,
  principal: string,
  owner: Pick<ReturnType<typeof roamTripsOwner>,"command">,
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
    if (err instanceof RoamOwnerPaused) return "waiting";
    if (!(err instanceof RoamOwnerRefusal)) throw err;
    // The caller can no longer establish current authority. An inaccessible effect is unknown.
    state = "needs_review";
  }
  const saved = await store.rpc("roam_core_finish_outcome", {
    key: job.operation,
    claim,
    result: state,
    proof: receipt,
  });
  if (saved.error || !saved.data)
    throw new Error(
      "Roam coordinator lease or outcome requires reconciliation",
    );
  return String(saved.data);
}
export async function runMixedRecovery(store:Store,principal:string,owner:Pick<ReturnType<typeof roamTripsOwner>,'command'|'rabCommand'>,
  fareOwners?:import('../../services/payments/trailFareAuthority.js').TrailFareOwners) {
  const claim=randomUUID();
  const {data:job,error}=await store.rpc("trail_mixed_claim",{worker:principal,claim});
  if(error) throw error;
  if(!job?.id) return job?.waiting?"waiting":job?.completed?"completed":"idle";
  const {evaluateReviewedTrip}=await import("../../lib/masterRanking/tripsHandoff.js");
  const verdict=await evaluateReviewedTrip({whole_trail:job.plan,now:Math.floor(Date.now()/1000)});
  if(!("status" in verdict) || verdict.status!=="FEASIBLE") return "waiting";
  async function permitted(effect:string,receipt:Record<string,unknown>|null) {
    const payer=(job.plan.allocations as Record<string,number>[]).flatMap(row=>Object.keys(row).filter(p=>row[p]!>0))[0];
    if(payer) {
      const {reservePartyFunding}=await import('../../services/payments/trailFareAuthority.js');
      const reserved=await reservePartyFunding({actor:payer,target:job.trip,request_id:job.plan.request},
        {version:job.version,quote:job.plan.quote,generation:job.plan.generation,currency:job.plan.binding.currency},fareOwners,"dispatch");
      if(!reserved)return false;
    }
    const check=await store.rpc("trail_mixed_effect_permit",{worker:principal,key:job.id,claim,plan:job.plan,effect,rab_receipt:receipt});
    if(check.error) throw check.error;
    return check.data===true;
  }
  let rab=await owner.rabCommand(job.native.booking,"reconcile",job.rab);
  if(rab.state==="held" && await permitted(job.rab,null)) rab=await owner.rabCommand(job.native.booking,"execute",job.rab);
  if(rab.state!=="confirmed" || !rab.receipt) return "waiting";
  const operation={operation:job.roam,review:job.native.roamReview};
  let roam=await owner.command(job.native.link,"reconcile",operation);
  if(roam.state==="absent" && await permitted(job.roam,rab.receipt)) roam=await owner.command(job.native.link,"reserve",{...operation,claim});
  if(roam.state==="reserved" && await permitted(job.roam,rab.receipt)) await owner.command(job.native.link,"execute",{...operation,claim});
  // The next read uses both native receipts and actual host admission. Replies
  // can be lost after a commit and never certify a completed replacement.
  return "reconciling";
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
      await runMixedRecovery(client, principal!, owner).catch(err=>logger.warn({err},"Mixed replacement awaiting reconciliation"));
      for (let n = 0; n < 16 && !apiShutdown.stopping(); n++)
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
  const timer = setInterval(() => apiShutdown.job(drain), 5000);
  timer.unref();
  apiShutdown.job(drain);
  return () => clearInterval(timer);
}
