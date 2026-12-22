// Transport for the Trips coordinator. The caller persists the operation and reviewed digest
// before executing. After an interrupted execute it can reconcile or fence that same operation.
import { z } from "zod";
const status = z.object({
  operation: z.string().uuid(),
  state: z.enum(["absent", "reserved", "submitted", "fenced"]),
  active: z.boolean(),
  receipt: z.object({ actionKey: z.string().uuid() }).passthrough().nullable(),
  currentState: z.string().nullable(),
  checkpoint: z.number().int().nullable(),
  memberCheckpoint: z.number().int().nullable(),
});
export class RoamOwnerRefusal extends Error {}
export class RoamOwnerPaused extends Error {}
export function roamTripsOwner(
  base: string,
  accessToken: () => Promise<string>,
) {
  const origin = new URL(base);
  if (
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    (origin.protocol !== "https:" &&
      !(origin.protocol === "http:" && origin.hostname === "127.0.0.1"))
  )
    throw new Error("Invalid Roam owner origin");
  async function post(link: string, body: object, path = "/roam/coordination/") {
    z.string().uuid().parse(link);
    const res = await fetch(
      base.replace(/\/$/, "") + path + link,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: "Bearer " + (await accessToken()),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if ([403, 404, 409].includes(res.status)) {
      const refusal = z.object({ error: z.string() }).safeParse(await res.json().catch(() => null));
      if (refusal.success) {
        if (refusal.data.error === "feature_disabled") throw new RoamOwnerPaused("Roam owner is paused");
        throw new RoamOwnerRefusal("Roam owner requires a fresh review");
      }
      throw new Error("Roam owner outcome is unavailable");
    }
    if (!res.ok) throw new Error("Roam owner returned " + res.status);
    return res.json();
  }
  return {
    async rabCommand(booking:string,action:"reconcile"|"execute",operation:string) {
      const data=z.object({operation:z.string().uuid(),state:z.string(),receipt:z.record(z.string(),z.unknown()).nullable().optional()}).parse(
        await post(booking,{action,operation},"/rent-a-buddy/coordination/"));
      if(data.operation!==operation) throw new Error("Mismatched RAB operation");
      return data;
    },
    async review(link: string) {
      return z
        .object({
          review: z.string().regex(/^[0-9a-f]{64}$/),
          terms: z.record(z.string(), z.unknown()),
          active: z.boolean(),
        })
        .parse(await post(link, { action: "review" }));
    },
    async command(
      link: string,
      action: "reserve" | "execute" | "reconcile" | "fence",
      op: { operation: string; review: string; claim?: string },
    ) {
      const result = status.parse(await post(link, { action, ...op }));
      if (result.operation !== op.operation)
        throw new Error("Mismatched Roam operation");
      return result;
    },
  };
}
