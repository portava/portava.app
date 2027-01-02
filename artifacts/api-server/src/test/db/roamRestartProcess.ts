/**
 * One API server or one coordinator worker in its own process, for roamRestartWorld.ts. Not a test file.
 *
 * The API mounts the real Roam, Trips and Rent-a-Buddy routers and the signed payment webhook. The worker makes one
 * round of the production loop over the production transport. Neither holds anything that has to survive: the
 * database is reached through PostgREST, and the payment processor lives in the parent, as a separate company would.
 * Everything arrives over IPC from the parent; run by itself this file does nothing.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";

import { _setTestClient } from "../../lib/http.ts";
import { fakePaymentProviderPermitted } from "../../lib/paymentsMode.ts";
import { createFakePaymentProvider, FAKE_CAPABILITIES } from "../../services/payments/FakePaymentProvider.ts";
import { guardPaymentProvider, type PaymentProvider } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy, paymentPolicyFromEnv, sharedFakePaymentProvider } from "../../services/payments/providerRegistry.ts";
import { gatewayClient } from "./roamLocalGateway.ts";

export type Start = { mode: "api" | "worker"; origin: string; service: string; tokens: Record<string, string>; base?: string; token?: string; principal?: string; hold?: string };
if (!process.send) throw new Error("roamRestartProcess runs only as a child of roamRestartWorld");
const send = (m: unknown) => process.send!(m);

async function api(cfg: Start) {
  assert.ok(fakePaymentProviderPermitted(), "the synthetic processor runs only under the local test runner");
  let asked = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  process.on("message", (m: { answer?: number; value?: unknown; error?: string }) => {
    const w = m.answer === undefined ? undefined : waiting.get(m.answer);
    if (!w) return;
    waiting.delete(m.answer!);
    if (m.error === undefined) w.resolve(m.value); else w.reject(new Error(m.error));
  });
  const remote = (method: string) => (...args: unknown[]) => new Promise((resolve, reject) => { waiting.set(++asked, { resolve, reject }); send({ ask: asked, method, args }); });
  // Which markets the processor serves is a table, not a record. Everything it remembers is asked for over IPC.
  const processor = new Proxy({ id: "fake", capabilities: () => FAKE_CAPABILITIES, marketSupport: createFakePaymentProvider().marketSupport } as Record<string, unknown>, {
    get: (known, key) => typeof key !== "string" || key in known ? known[key as string] : key === "then" ? undefined : remote(key),
  }) as unknown as PaymentProvider;
  const payments = await import("../../routes/rentABuddyPayments.ts");
  const provider = enforcePaymentPolicy(guardPaymentProvider(processor, () => null), paymentPolicyFromEnv());
  const deps = (sc: unknown) => ({ ...payments.productionPaymentDeps(sc), provider });
  // What a cancellation asks of the processor by itself goes to the same one.
  (await import("../../services/payments/bookingPayments/cancelledBookingPayment.ts"))._setTestStopDeps(deps);
  const app = express();
  app.use((req, _res, next) => { const log = { warn() {}, error() {}, debug() {}, info() {}, child: () => log }; Object.assign(req, { log }); next(); });
  app.post("/api/payments/webhooks/:endpoint", payments.paymentWebhookRawParser, payments.createPaymentWebhookHandler(deps));
  app.use(express.json());
  for (const router of [(await import("../../routes/roamOutings.ts")).default, (await import("../../routes/trips.ts")).default, (await import("../../routes/rentABuddy.ts")).default,
    (await import("../../routes/rentABuddyMarketplace.ts")).default, payments.createRentABuddyPaymentsRouter(deps)]) app.use("/api", router);
  // A payment that reached a processor of this process's own would be lost with it.
  app.get("/own-processor", (_req, res) => { res.json({ events: sharedFakePaymentProvider()!.control.webhooks.pending().length }); });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  send({ ready: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}

async function worker(cfg: Start, client: ReturnType<typeof gatewayClient>) {
  const { runMixedRecovery, runRoamCoordinator } = await import("../../server/trips/roamCoordinator.ts");
  const { roamTripsOwner } = await import("../../services/roam/TripsCoordination.ts");
  const real = roamTripsOwner(cfg.base!, async () => cfg.token!);
  /** With `hold`, the owner has committed and answered; this worker never reads the answer. */
  const after = async <T>(action: string, reply: Promise<T>) => {
    const got = await reply;
    if (cfg.hold === action) { send({ held: action }); await new Promise(() => {}); }
    return got;
  };
  const owner = { rabCommand: (booking: string, action: "reconcile" | "execute", operation: string) => after(`buddy ${action}`, real.rabCommand(booking, action, operation)),
    command: (link: string, action: "reserve" | "execute" | "reconcile" | "fence", op: { operation: string; review: string; claim?: string }) => after(`roam ${action}`, real.command(link, action, op)) };
  const mixed = await runMixedRecovery(client as never, cfg.principal!, owner), core: string[] = [];
  for (let n = 0; n < 16 && core.at(-1) !== "idle"; n++) core.push(await runRoamCoordinator(client as never, cfg.principal!, owner));
  send({ result: { mixed, core } });
}

// Without the parent there is nobody to serve.
process.once("disconnect", () => process.exit());
process.once("message", (cfg: Start) => {
  const client = gatewayClient(cfg.origin, cfg.service, (token) => cfg.tokens[token] ?? null);
  _setTestClient(client, true);
  (cfg.mode === "api" ? api(cfg) : worker(cfg, client).then(() => { process.disconnect(); })).catch((err) => { send({ failed: String(err?.stack ?? err) }); process.exitCode = 1; process.disconnect(); });
});
send({ up: true });
