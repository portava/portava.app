import { randomUUID } from "node:crypto";

export interface RoamDeliveryProvider {
  lookup(token: string): Promise<string | null>;
  // The provider must serialize decisions for a token, preserve a prior receipt,
  // and condition a new effect on authorization at commit. A time-out is unknown.
  settle(
    token: string,
    recipient: string,
    authorized: () => Promise<boolean>,
  ): Promise<{ state: "accepted"; receipt: string } | { state: "suppressed" }>;
}
interface DeliveryStore {
  rpc(
    name: "roam_delivery_step",
    args: {
      op: string;
      offer: string | null;
      worker: string;
      proof: string | null;
    },
  ): PromiseLike<{ data: any; error: unknown }>;
}
// The worker entry point is dependency-injected. An unconfigured provider never claims a job.
export async function dispatchRoamOffer(
  store: DeliveryStore,
  provider: RoamDeliveryProvider | null,
  channel: "external" | "app_inbox" = "external",
) {
  if (!provider) return "unconfigured";
  const worker = randomUUID();
  async function step(
    op: string,
    offer: string | null,
    proof: string | null = null,
  ) {
    const { data, error } = await store.rpc("roam_delivery_step", {
      op,
      offer,
      worker,
      proof,
    });
    if (error || !data || data.error)
      throw new Error("Roam delivery state could not be confirmed");
    return data;
  }
  const job = await step(
    channel === "app_inbox" ? "claim_app_inbox" : "claim",
    null,
  );
  if (!job.token) return "idle";
  const receipt = await provider.lookup(job.token);
  const outcome = receipt
    ? { state: "accepted" as const, receipt }
    : await provider.settle(
        job.token,
        job.recipient,
        async () => (await step("authorize", job.token)).allowed === true,
      );
  await step(
    outcome.state,
    job.token,
    outcome.state === "accepted" ? outcome.receipt : null,
  );
  return outcome.state;
}
