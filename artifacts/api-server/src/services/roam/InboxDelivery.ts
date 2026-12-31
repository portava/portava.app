import { getServiceClient } from "../../lib/supabase.js";
import {
  dispatchRoamOffer,
  type RoamDeliveryProvider,
} from "./AssistedDelivery.js";
import { logger } from "../../lib/logger.js";
import { apiShutdown } from "../../lib/apiShutdown.js";
type Client = NonNullable<ReturnType<typeof getServiceClient>>;
export function inboxDelivery(client: Client): RoamDeliveryProvider {
  async function receipt(op: string, offer: string, recipient: string | null) {
    const { data, error } = await client.rpc("roam_inbox_delivery", {
      op,
      offer,
      recipient,
    });
    if (error || !data || data.error || !Object.hasOwn(data, "receipt"))
      throw new Error("Unconfirmed Roam inbox receipt");
    if (
      data.receipt !== null &&
      (typeof data.receipt !== "string" || !data.receipt.trim())
    )
      throw new Error("Invalid Roam inbox receipt");
    return data.receipt as string | null;
  }
  return {
    lookup: (token) => receipt("lookup", token, null),
    async settle(token, recipient) {
      const id = await receipt("settle", token, recipient);
      return id ? { state: "accepted", receipt: id } : { state: "suppressed" };
    },
  };
}

// The worker never supplies recipients. The database selects eligible parties
// and commits the nonexclusive offers and their delivery jobs together.
export async function issueLastCall(client: Client, target: string | null = null): Promise<string[]> {
  const { data, error } = await client.rpc("roam_issue_last_call", { target_outing: target });
  if (error || !Array.isArray(data?.issued) || !data.issued.every((id: unknown) => typeof id === "string"))
    throw new Error("Unconfirmed last-call issuance");
  return data.issued;
}

export function startRoamDeliveryWorker(external?: RoamDeliveryProvider) {
  const channel = process.env.ROAM_DELIVERY_CHANNEL;
  if (channel !== "app_inbox" && !(channel === "external" && external)) return;
  const deliveryChannel: "external" | "app_inbox" = channel;
  let running = false;
  async function poll() {
    if (running) return;
    const client = getServiceClient();
    if (!client) return;
    running = true;
    try {
      if (process.env.ROAM_AUTO_LAST_CALL === "true") {
        try { await issueLastCall(client); }
        catch (err) {
          // Already queued deliveries and uncertain sends still need recovery.
          logger.warn({ err }, "Roam issuance unavailable");
        }
      }
      const provider =
        channel === "app_inbox" ? inboxDelivery(client) : (external ?? null);
      for (let i = 0; i < 16 && !apiShutdown.stopping(); i++) {
        if (
          (await dispatchRoamOffer(client, provider, deliveryChannel)) ===
          "idle"
        )
          break;
      }
    } catch (err) {
      logger.warn({ err }, "Roam delivery awaiting reconciliation");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => apiShutdown.job(poll), 5000);
  timer.unref();
  apiShutdown.job(poll);
  return () => clearInterval(timer);
}
