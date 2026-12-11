import { getServiceClient } from "../../lib/supabase.js";
import {
  dispatchRoamOffer,
  type RoamDeliveryProvider,
} from "./AssistedDelivery.js";
import { logger } from "../../lib/logger.js";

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

export function startRoamDeliveryWorker() {
  if (process.env.ROAM_DELIVERY_CHANNEL !== "app_inbox") return;
  let running = false;
  async function poll() {
    if (running) return;
    const client = getServiceClient();
    if (!client) return;
    running = true;
    try {
      const provider = inboxDelivery(client);
      for (let i = 0; i < 16; i++) {
        if ((await dispatchRoamOffer(client, provider, "app_inbox")) === "idle")
          break;
      }
    } catch (err) {
      logger.warn({ err }, "Roam delivery awaiting reconciliation");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void poll(), 5000);
  timer.unref();
  void poll();
  return () => clearInterval(timer);
}
