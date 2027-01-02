/**
 * The payment slice over HTTP: the real routers (routes/rentABuddyPayments.ts)
 * and the real webhook handler with its RAW-body parser, mounted the way app.ts
 * mounts them, with the dependencies injected — the deterministic fake
 * provider, the fake tax provider, and the in-memory store and ledger. Proves
 * the wiring the service suite cannot: auth, the Rent-a-Buddy master flag,
 * admin-only routes, the raw body reaching signature verification intact, and
 * the HTTP status of every answer.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddyPaymentRoutes.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { createRentABuddyPaymentsRouter, createPaymentWebhookHandler, paymentWebhookRawParser, productionPaymentDeps } from "../routes/rentABuddyPayments.js";
import { createFakePaymentProvider, type FakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider, type WebhookDelivery } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import type { RefundRecord } from "../services/payments/bookingPayments/model.js";
import { repeatFailedRefund } from "../services/payments/bookingPayments/failedRefunds.js";
import { requestBookingRefund } from "../services/payments/bookingPayments/refunds.js";
import type { PayoutFinance } from "../services/payments/bookingPayments/payoutReconciliation.js";
import { createMemoryLedger, createMemoryStore, partyIdFor, type MemoryLedger, type MemoryStore } from "./helpers/memoryBookingPayments.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv; // the test runner: a dev host no longer counts (N-2)
const TOKENS: Record<string, string> = { "t-traveler": "traveler-1", "t-buddy": "buddy-user-1", "t-admin": "admin-1", "t-second": "admin-2", "t-stranger": "stranger-9" };
const ROLES: Record<string, string> = { "traveler-1": "user", "buddy-user-1": "user", "admin-1": "admin", "admin-2": "admin", "stranger-9": "user" };

let flags: Record<string, boolean>;
let fake: FakePaymentProvider;
let store: MemoryStore;
let ledger: MemoryLedger;
let deps: PaymentSliceDeps;
/** admin-2 is the only Finance operator. What settling does is proved on the database (rabSinglePayoutPath.db.test.ts). */
const payoutFinance: PayoutFinance = {
  settle: async () => { throw new Error("nothing is settled in this suite"); },
  recorded: async () => ({ ok: true, value: [] }),
};
let server: http.Server;
let base = "";

/** The bookings and Buddy profiles that name an administrator, by table. A list that cannot be read is null. */
let onBookings: Record<string, Record<string, unknown>[] | null> = {};

/** Auth, profiles (role, account_status), feature_flags and the bookings a person is on (nobody here has one) — all the routes read through supabase. */
function authClient() {
  return {
    auth: { getUser: async (token: string) => (TOKENS[token] ? { data: { user: { id: TOKENS[token] } }, error: null } : { data: { user: null }, error: { message: "invalid token" } }) },
    from(table: string) {
      const f: Record<string, unknown> = {};
      const q: any = {
        select: () => q, order: () => q, in: (c: string, v: unknown[]) => { f[c] = v; return q; },
        limit: async () => {
          const rows = table in onBookings ? onBookings[table]! : [];
          if (rows === null) return { data: null, error: { message: "stub" } };
          return { data: rows.filter((r) => Object.entries(f).every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v))), error: null };
        },
        eq: (c: string, v: unknown) => { f[c] = v; return q; },
        maybeSingle: async () => {
          if (table === "feature_flags") return { data: { flag: f["flag"], enabled: !!flags[String(f["flag"])] }, error: null };
          if (table === "profiles") return { data: { id: f["id"], role: ROLES[String(f["id"])] ?? "user", account_status: null }, error: null };
          return { data: null, error: null };
        },
      };
      return q;
    },
  };
}

let keySeq = 0;
/** Every call carries a fresh Idempotency-Key unless `key` is given (or `null` to send none). */
async function call(method: string, path: string, token: string | null, body?: unknown, key?: string | null): Promise<{ status: number; body: any }> {
  const idem: Record<string, string> = key === null ? {} : { "idempotency-key": key ?? `test-key-${++keySeq}-${Date.now()}` };
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...idem, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function postWebhook(d: WebhookDelivery): Promise<number> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  for (const [k, v] of Object.entries(d.headers)) if (typeof v === "string") headers[k] = v;
  const res = await fetch(`${base}/api/payments/webhooks/${d.endpoint}`, { method: "POST", headers, body: d.rawBody });
  await res.text();
  return res.status;
}

async function deliverAllOverHttp(): Promise<number[]> {
  const out: number[] = [];
  for (const d of fake.control.webhooks.deliver()) out.push(await postWebhook(d));
  return out;
}

before(async () => {
  const app = express();
  // As app.ts: the webhook BEFORE the JSON parser, so the raw bytes reach the signature check.
  app.post("/api/payments/webhooks/:endpoint", paymentWebhookRawParser, createPaymentWebhookHandler(() => deps));
  app.use(express.json());
  app.use("/api", createRentABuddyPaymentsRouter(() => deps, undefined, undefined, () => payoutFinance));
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

after(() => {
  server.close();
  _setTestClient(null as any, false);
  _setTestServiceClient(null);
});

beforeEach(() => {
  onBookings = {};
  flags = { rent_buddy_enabled: true };
  fake = createFakePaymentProvider({ env: LOCAL });
  const tax = createFakeTaxProvider({ env: LOCAL });
  store = createMemoryStore();
  ledger = createMemoryLedger();
  let n = 0;
  deps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
    tax, store, ledger,
    paymentsOperational: () => ({ operational: true, reason: "ok" }),
    bookingParties: async () => ({ allowed: true }),
    personVerified: async () => "verified",
    newId: () => `id-${++n}`,
    now: () => new Date("2026-08-10T12:00:00.000Z"),
  };
  store.bookings.set("5b0f3c1a-0000-4000-8000-000000000001", {
    bookingId: "5b0f3c1a-0000-4000-8000-000000000001", status: "confirmed", paymentStatus: "not_required", travelerId: "traveler-1",
    buddyProfileId: "bp-1", buddyUserId: "buddy-user-1", serviceCountry: "US", serviceMinor: 4000, currency: "USD",
    startsAt: "2026-08-20T01:00:00.000Z", startBasis: "earliest_possible", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  });
  const c = authClient();
  _setTestClient(c as any, true);
  _setTestServiceClient(c as any);
});

describe("the slice over HTTP, end to end against the fake provider", () => {
  it("onboard -> quote -> checkout -> confirm -> signed webhooks over HTTP -> captured; then a refund", async () => {
    const ob = await call("POST", "/api/rent-a-buddy/me/payouts/onboarding", "t-buddy", { country: "us", settlementCurrency: "usd" });
    assert.equal(ob.status, 200, JSON.stringify(ob.body));
    fake.control.setRecipientOnboarding(ob.body.recipientRef, "verified");
    assert.ok((await deliverAllOverHttp()).every((s) => s === 200));
    const acct = await call("GET", "/api/rent-a-buddy/me/payouts/account", "t-buddy");
    assert.equal(acct.body.payoutsEnabled, true);

    const q = await call("GET", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/quote", "t-traveler");
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.equal(q.body.quote.commission.rate, "10%");
    assert.equal(q.body.quote.total.amountMinor, 4400);

    const co = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", { expectedTotalMinor: 4400 });
    assert.equal(co.status, 201, JSON.stringify(co.body));
    assert.equal(co.body.nextAction, "confirm_payment");
    const cf = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/confirm", "t-traveler", { paymentMethodRef: "fake_pm_card" });
    assert.equal(cf.status, 200, JSON.stringify(cf.body));
    assert.equal(store.bookings.get("5b0f3c1a-0000-4000-8000-000000000001")?.paymentStatus, "pending");

    const statuses = await deliverAllOverHttp();
    assert.ok(statuses.every((s) => s === 200), JSON.stringify(statuses));
    assert.equal(store.bookings.get("5b0f3c1a-0000-4000-8000-000000000001")?.paymentStatus, "captured");
    assert.equal(ledger.balance("user_payable", partyIdFor("buddy-user-1"), "USD"), -3600);

    const rf = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-traveler", { trigger: "cancelled_before_service" });
    assert.equal(rf.status, 202, JSON.stringify(rf.body));
    await deliverAllOverHttp();
    assert.equal(store.bookings.get("5b0f3c1a-0000-4000-8000-000000000001")?.paymentStatus, "refunded");
  });

  it("the RAW body reaches verification: a re-serialised body fails the signature (400), the original passes", async () => {
    const ob = await call("POST", "/api/rent-a-buddy/me/payouts/onboarding", "t-buddy", { country: "US", settlementCurrency: "USD" });
    fake.control.setRecipientOnboarding(ob.body.recipientRef, "verified");
    const [d] = fake.control.webhooks.deliver();
    assert.ok(d);
    const reserialised = { ...d!, rawBody: JSON.stringify(JSON.parse(d!.rawBody), null, 2) };
    assert.equal(await postWebhook(reserialised), 400);
    assert.equal(await postWebhook(d!), 200);
  });
});

describe("HTTP refusals", () => {
  it("no token -> 401; master flag off -> 403 feature_disabled; nothing created", async () => {
    assert.equal((await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", null, {})).status, 401);
    flags = { rent_buddy_enabled: false };
    const r = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", {});
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "feature_disabled");
    assert.equal(store.payments.size, 0);
  });

  it("a traveller cannot claim a safety refund or plan payouts (admin only)", async () => {
    const r = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-traveler", { trigger: "safety_issue_upheld" });
    assert.equal(r.status, 403);
    const p = await call("POST", "/api/admin/rent-a-buddy/payouts/plan", "t-traveler", { period: "2026-07" });
    assert.equal(p.status, 403);
    const path = "/api/admin/rent-a-buddy/payouts/0ea7f5d4-62bc-4a51-948a-52237592fbd6/reconcile";
    const compare = "/api/admin/rent-a-buddy/payout-accounts/acct-1/compare";
    assert.equal((await call("POST", path, "t-traveler", { actor: "admin-1" })).status, 403);
    assert.equal((await call("GET", compare, "t-traveler")).status, 403);
    assert.equal((await call("POST", path, "t-second", { outcome: "paid", reference: "po_typed" })).status, 400, "an outcome is not a reason");
    assert.equal((await call("POST", path.replace("/reconcile", "/resolve-payout"), "t-second", { outcome: "paid", reference: "po_typed", reason: "Provider report 123" })).status, 410, "nobody states an outcome any more");
    assert.equal((await call("POST", path.replace("/reconcile", "/resolve-payout"), "t-traveler", {})).status, 403);
    const ok = await call("POST", "/api/admin/rent-a-buddy/payouts/plan", "t-admin", { period: "2026-07" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it("malformed amounts and unknown triggers are 400; an unknown webhook endpoint is 404", async () => {
    assert.equal((await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", { tipMinor: -5 })).status, 400);
    assert.equal((await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-traveler", { trigger: "because" })).status, 400);
    const res = await fetch(`${base}/api/payments/webhooks/other`, { method: "POST", body: "{}" });
    assert.equal(res.status, 404);
  });
});

describe("the reconcile-payout command against an API that does not behave", () => {
  const id = "0ea7f5d4-62bc-4a51-948a-52237592fbd6";
  const reason = "Verified on provider report 123";
  const command = fileURLToPath(new URL("../scripts/reconcile-payout", import.meta.url));
  const invoke = (args: string[], token = "t-second", api = base + "/api") => new Promise<{
    exit: number | string; stdout: string; stderr: string;
  }>(resolve => {
    execFile(process.execPath, [command, ...args], {
      env: { RAB_API_URL: api, RAB_ADMIN_TOKEN: token }, timeout: 10_000,
    }, (err, stdout, stderr) => resolve({ exit: err ? err.code ?? "signal" : 0, stdout, stderr }));
  });
  const settle = [id, "--reason", reason], compare = ["--compare", "acct_1"];
  async function answeringApi(handle: http.RequestListener, body: (api: string) => Promise<void>) {
    const mock = http.createServer(handle);
    await new Promise<void>(resolve => mock.listen(0, "127.0.0.1", resolve));
    const addr = mock.address();
    assert.ok(addr && typeof addr !== "string");
    try { await body(`http://127.0.0.1:${addr.port}/api`); } finally { mock.close(); }
  }
  it("rejects missing or mismatched confirmations without asking again", async () => {
    const replies: Array<[string[], string]> = [[settle, "not JSON"], [settle, "{}"], [settle, JSON.stringify({ payoutId: id, outcome: "unknown" })],
      [settle, JSON.stringify({ payoutId: "another", outcome: "paid" })], [compare, "{}"], [compare, JSON.stringify({ recipientRef: "acct_2", complete: true, findings: [] })]];
    let calls = 0;
    await answeringApi((req, res) => { req.resume(); res.end(replies[calls++]![1]); }, async (api) => {
      for (let i = 0; i < replies.length; i++) {
        const result = await invoke(replies[i]![0], "dummy", api + "/");
        assert.deepEqual([result.exit, result.stdout, calls], [1, "", i + 1], replies[i]![1]);
      }
    });
  });
  it("does not follow redirects or ask again after losing the response", async () => {
    const paths: string[] = [];
    await answeringApi((req, res) => {
      paths.push(req.url ?? "");
      req.resume();
      req.on("end", () => {
        if (paths.length === 1) res.writeHead(307, { Location: "/redirected" }).end();
        else res.destroy();
      });
    }, async (api) => {
      for (let count = 1; count <= 2; count++) {
        const result = await invoke(settle, "dummy", api);
        assert.deepEqual([result.exit, result.stdout], [1, ""]);
        assert.match(result.stderr, /No confirmation\. Nothing was sent to the provider/);
        assert.deepEqual(paths, Array(count).fill(`/api/admin/rent-a-buddy/payouts/${id}/reconcile`));
      }
    });
  });
  it("a comparison that was cut off, or that found something, is not a clean answer", async () => {
    const of = (over: object) => JSON.stringify({ recipientRef: "acct_1", complete: true, findings: [], ...over });
    const replies: Array<[string, number]> = [[of({}), 0], [of({ findings: [{ finding: "not_ours" }] }), 0], [of({ complete: false }), 1], [of({ findings: [{ finding: "paid_twice" }] }), 1]];
    let calls = 0;
    await answeringApi((req, res) => { req.resume(); res.end(replies[calls++]![0]); }, async (api) => {
      for (const [reply, exit] of replies) assert.equal((await invoke(compare, "dummy", api)).exit, exit, reply);
    });
  });
  it("somebody who is no administrator is told so, and the token is never printed", async () => {
    for (const argv of [settle, compare]) {
      const result = await invoke(argv, "t-traveler");
      assert.deepEqual([result.exit, result.stdout], [1, ""]);
      assert.match(result.stderr, /HTTP 403/);
      assert.doesNotMatch(result.stderr, /t-traveler/);
    }
  });
  it("the command it replaces points to it, and sends nothing", async () => {
    const old = fileURLToPath(new URL("../scripts/resolve-payout", import.meta.url));
    const result = await new Promise<{ exit: unknown; stdout: string; stderr: string }>((done) => execFile(process.execPath,
      [old, id, "--outcome", "paid", "--reference", "po_typed", "--reason", reason], { env: {} }, (err, stdout, stderr) => done({ exit: err?.code ?? 0, stdout, stderr })));
    assert.deepEqual([result.exit, result.stdout], [2, ""]);
    assert.match(result.stderr, /Use: reconcile-payout/);
  });
  it("rejects invalid arguments and missing configuration before sending", async () => {
    for (const argv of [[], [id], [id, "--reason"], [id, "--reason", "  "], [id, "--reason", "why"], ["-".repeat(36), "--reason", reason],
      [id, "--reason", reason, "--reason", reason], [id, "--reason", reason, "--outcome", "paid"], [id, "--outcome", "paid"], [id, "--reference", "po_typed"],
      ["--compare"], ["--compare", "acct 1"], ["--compare", "acct_1", "--reason"]]) {
      assert.equal((await invoke(argv)).exit, 2, JSON.stringify(argv));
    }
    assert.equal((await invoke(settle, "")).exit, 2);
    assert.equal((await invoke(settle, "t-second", "not a URL")).exit, 2);
    assert.equal((await invoke(settle, "t-second", "http://api.example.com/api")).exit, 2);
  });
});

describe("the PRODUCTION binding refuses: no provider is configured and no ledger is bound on this tree", () => {
  it("with PAYMENT_PROVIDER unset, payments are not operational and checkout answers 503 creating nothing", async () => {
    const saved = process.env["PAYMENT_PROVIDER"];
    delete process.env["PAYMENT_PROVIDER"];
    try {
      const prod = productionPaymentDeps(authClient());
      assert.equal(prod.provider.id, "none");
      assert.equal(prod.paymentsOperational().operational, false);
      const { startBookingCheckout } = await import("../services/payments/bookingPayments/checkout.js");
      const r = await startBookingCheckout(prod, { bookingId: "5b0f3c1a-0000-4000-8000-000000000001", actorUserId: "traveler-1" });
      assert.equal(r.httpStatus, 503);
      assert.equal(r.body["error"], "payments_unavailable");
    } finally {
      if (saved !== undefined) process.env["PAYMENT_PROVIDER"] = saved;
    }
  });

  it("the production ledger is #598's posting function: where it is not applied it answers ledger_unavailable, so a money-booking webhook is never acknowledged unbooked", async () => {
    // A database without 3821-3823: PostgREST answers PGRST202 (function not found) to every rpc.
    const noLedger = { ...authClient(), rpc: async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.payment_account_ensure" } }) };
    const prod = productionPaymentDeps(noLedger);
    const r = await prod.ledger.post({
      key: "rabpay:p-1:captured:4400:fee:800", kind: "capture", currency: "USD", occurredAt: "2026-08-10T12:00:00.000Z",
      subjectId: "p-1", bookingId: "b-1", processor: "fake", externalRef: "fake_pi_000001",
      entries: [
        { account: "processor_clearing", partyId: null, amountMinor: 4400, reason: "principal" },
        { account: "platform_revenue", partyId: null, amountMinor: -4400, reason: "platform_fee" },
      ],
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "ledger_unavailable", r.detail);
  });
});

describe("money routes require an Idempotency-Key bound to the caller's payment party (#598 requireIdempotencyKey)", () => {
  async function paid(): Promise<void> {
    const ob = await call("POST", "/api/rent-a-buddy/me/payouts/onboarding", "t-buddy", { country: "US", settlementCurrency: "USD" });
    fake.control.setRecipientOnboarding(ob.body.recipientRef, "verified");
    await deliverAllOverHttp();
    await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", {});
    await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/confirm", "t-traveler", { paymentMethodRef: "fake_pm_card" });
    await deliverAllOverHttp();
  }

  it("no header -> 400 idempotency_key_required on checkout, confirm and refund; nothing is created", async () => {
    for (const [path, body] of [
      ["/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", {}],
      ["/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/confirm", { paymentMethodRef: "fake_pm_card" }],
      ["/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", { trigger: "cancelled_before_service" }],
    ] as const) {
      const r = await call("POST", path, "t-traveler", body, null);
      assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.reason, "idempotency_key_required", path);
    }
    assert.equal(store.payments.size, 0);
  });

  it("a support refund double-submitted with the SAME key is ONE refund; a new key is a new decision", async () => {
    let n = 0;
    deps = { ...deps, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` };
    await paid();
    const paymentId = [...store.payments.keys()][0]!;
    const a = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-admin", { trigger: "support_decision", amountMinor: 500, paymentId, seenRemainingMinor: 4400 }, "support-click-1");
    const b = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-admin", { trigger: "support_decision", amountMinor: 500, paymentId, seenRemainingMinor: 4400 }, "support-click-1");
    assert.equal(a.status, 202, JSON.stringify(a.body));
    assert.equal(b.status, 202, JSON.stringify(b.body));
    assert.equal(store.refunds.size, 1, "the same key is the same refund");
    const c = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-admin", { trigger: "support_decision", amountMinor: 500, paymentId, seenRemainingMinor: 3900 }, "support-click-2");
    assert.equal(c.status, 202, JSON.stringify(c.body));
    assert.equal(store.refunds.size, 2);
  });

  /** Support asks for 5.00 of the only payment, as its list shows the payment at that moment. */
  async function asking() {
    let n = 0;
    deps = { ...deps, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` };
    await paid();
    const shown = async () => (await call("GET", "/api/admin/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payments", "t-admin")).body.payments[0];
    const ask = async (key: string, more: Record<string, unknown> = {}) => {
      const p = await shown();
      return call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-admin", { trigger: "support_decision", amountMinor: 500, paymentId: p.paymentId, seenRemainingMinor: p.remainingMinor, seenFailedRefundIds: p.failedRefunds.map((f: any) => f.refundId), ...more }, key);
    };
    // The app always says what the list shows, and mostly that is 0.
    assert.equal((await ask("support-click-1", { alreadyHasMinor: 0 })).status, 202);
    /** From now on Finance's records say that the traveller has this much of each of these refunds by a bank transfer as well. */
    const hasTwice = (...of: [RefundRecord, number][]) => { deps = { ...deps, transfers: { forBooking: async () => ({ ok: true, value: of.map(([r, amountMinor]) => ({ paymentId: r.bookingPaymentId, refundId: r.id, amountMinor, twice: true as const })) }), keptMinor: async () => ({ ok: true, value: 0 }) } }; };
    return { shown, ask, hasTwice, first: [...store.refunds.values()][0]! };
  }

  /** What support's list says of the money that did not go back through the provider. */
  const outside = (p: any) => [p.paidOutsideMinor, p.confirmedOutsideMinor, p.perhapsTwiceMinor, p.alreadyHasMinor, p.remainingMinor, p.failedRefunds.map((f: any) => [f.amountMinor, f.alreadyHasMinor])];

  it("the traveller already has 5.00 of a refund that failed: support reads how much, and its refund goes out once the request repeats that figure", async () => {
    const { shown, ask, hasTwice, first } = await asking();
    store.refunds.set(first.id, { ...first, state: "failed" });
    assert.deepEqual(outside(await shown()), [0, 0, 0, 0, 4400, [[500, 0]]], "nobody has said so yet");
    hasTwice([first, 300]);
    assert.deepEqual(outside(await shown()), [300, 300, 0, 300, 4100, [[500, 300]]]);
    hasTwice([first, 500]);
    const p = await shown();
    assert.deepEqual(outside(p), [500, 500, 0, 500, 3900, [[500, 500]]], JSON.stringify(p));
    const no = await ask("support-click-2");
    assert.deepEqual([no.status, no.body.error, no.body.refundIds, no.body.hadMinor, no.body.leftMinor, store.refunds.size], [409, "already_has_money", [first.id], 500, 3900, 1], JSON.stringify(no.body));
    for (const alreadyHasMinor of [-500, 5.5, "much"]) { const r = await ask("support-click-2", { alreadyHasMinor }); assert.deepEqual([r.status, store.refunds.size], [400, 1], JSON.stringify(r.body)); }
    for (const alreadyHasMinor of [0, 300]) { const r = await ask("support-click-2", { alreadyHasMinor }); assert.deepEqual([r.status, r.body.hadMinor, store.refunds.size], [409, 500, 1], "another figure than the list has now"); }
    const yes = await ask("support-click-2", { alreadyHasMinor: p.alreadyHasMinor });
    assert.deepEqual([yes.status, store.refunds.size], [202, 2], JSON.stringify(yes.body));
    const second = [...store.refunds.values()][1]!;
    store.refunds.set(second.id, { ...second, state: "failed" });
    hasTwice([first, 500], [second, 200]);
    assert.deepEqual(outside(await shown()), [700, 700, 0, 700, 3700, [[500, 500], [500, 200]]], "each failed refund says its own part, and the payment all of it");
  });

  it("a refund that failed was closed as 5.00 paid outside: the list says how much of it Finance has confirmed, over all its transfers and never more than was entered", async () => {
    const { shown, first } = await asking(), own = { paymentId: first.bookingPaymentId, refundId: first.id };
    store.refunds.set(first.id, { ...first, state: "failed", notRepeatedBy: "00000000-0000-4000-8000-0000000000bb", givenUpMinor: 500, paidOutsideMinor: 500, givenUpByHandMinor: 0 });
    const says = (confirmed: number) => [500, confirmed, 0, 0, 3900, []];
    assert.deepEqual(outside(await shown()), says(0), "a server that does not read the transfers");
    const with_ = async (...value: { paymentId: string; refundId: string; amountMinor: number; short?: true }[]) => { deps = { ...deps, transfers: { forBooking: async () => ({ ok: true, value }), keptMinor: async () => ({ ok: true, value: 0 }) } }; return outside(await shown()); };
    assert.deepEqual(await with_(), says(0));
    assert.deepEqual(await with_({ ...own, amountMinor: 200 }), says(200));
    assert.deepEqual(await with_({ ...own, amountMinor: 200 }, { ...own, amountMinor: 300 }), says(500));
    assert.deepEqual(await with_({ ...own, refundId: "00000000-0000-4000-8000-0000000000cc", amountMinor: 200 }, { ...own, amountMinor: 100, short: true }), says(0), "of another refund, and what this one lacks");
    assert.deepEqual(await with_({ ...own, amountMinor: 900 }), says(500), "read a moment later than the entry");
    deps = { ...deps, transfers: { forBooking: async () => ({ ok: false, detail: "down (stub)" }), keptMinor: async () => ({ ok: true, value: 0 }) } };
    assert.equal((await call("GET", "/api/admin/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payments", "t-admin")).status, 503, "not shown as unconfirmed when nobody could look");
  });

  it("a refund that was closed as paid outside was made after all, and Finance found 3.00 of it twice: the list shows as left what the refund compares with", async () => {
    const { shown, ask, hasTwice, first } = await asking();
    await deliverAllOverHttp();
    store.refunds.set(first.id, { ...store.refunds.get(first.id)!, notRepeatedBy: "00000000-0000-4000-8000-0000000000bb", givenUpMinor: 500, paidOutsideMinor: 500, givenUpByHandMinor: 0 });
    // Until Finance has looked, the whole entry is held back. Whether its transfer was confirmed does not count then, so the list calls it neither.
    const before = await shown();
    assert.deepEqual([before.refundedMinor, outside(before)], [500, [500, 0, 500, 0, 3400, []]], JSON.stringify(before));
    hasTwice([first, 300]);
    const after = await shown();
    assert.deepEqual([after.refundedMinor, outside(after)], [500, [300, 300, 0, 0, 3600, []]], JSON.stringify(after));
    const r = await ask("support-click-2", { amountMinor: 3600 });
    assert.deepEqual([r.status, store.refunds.size], [202, 2], JSON.stringify(r.body));
  });

  it("PAY-P5 O5: the Buddy's refund retried with the SAME key after the provider settled it is that refund (200), not 'No payment was taken'", async () => {
    await paid();
    const a = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-buddy", { trigger: "provider_cancelled" }, "release-click-1");
    assert.equal(a.status, 202, JSON.stringify(a.body));
    await deliverAllOverHttp();
    assert.equal(store.bookings.get("5b0f3c1a-0000-4000-8000-000000000001")?.paymentStatus, "refunded", "premise: settled");
    const b = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", "t-buddy", { trigger: "provider_cancelled" }, "release-click-1");
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.refundId, a.body.refundId);
    assert.equal(b.body.replayed, true);
    assert.equal(store.refunds.size, 1);
  });
});

// ── Verifier F2 (2026-10-06): authorise BEFORE any payment party is ensured ──
describe("F2: a caller who is not a party to the booking creates nothing and learns nothing", () => {
  const routes: Array<[string, string, string, unknown]> = [
    ["checkout", "POST", "payment/checkout", { tipMinor: 0 }],
    ["confirm", "POST", "payment/confirm", { paymentMethodRef: "fake_pm_card" }],
    ["refund", "POST", "payment/refund", { trigger: "cancelled_before_service" }],
    ["quote", "GET", "payment/quote", undefined],
  ];
  for (const [name, method, tail, body] of routes) {
    it(`${name}: a stranger on a REAL booking gets the same 404 as on an unknown id, and no party, account or payment is created`, async () => {
      const real = await call(method, `/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/${tail}`, "t-stranger", body);
      const unknown = await call(method, `/api/rent-a-buddy/bookings/booking-does-not-exist/${tail}`, "t-stranger", body);
      assert.equal(real.status, 404, JSON.stringify(real.body));
      assert.deepEqual([real.status, real.body], [unknown.status, unknown.body], "no 403/404 oracle");
      assert.equal(store.parties.has("stranger-9"), false, "no payment party was ensured for a stranger");
      assert.equal(store.payments.size, 0);
      assert.equal(store.refunds.size, 0);
    });
  }
  it("control: the traveller on the same booking is not refused as a stranger", async () => {
    const r = await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", { tipMinor: 0 });
    assert.notEqual(r.status, 404, JSON.stringify(r.body));
    assert.equal(store.parties.has("traveler-1"), true, "the traveller's own party is bound to their key");
  });
});

// ── A double payment: support is shown the payments and says which one (owner, 2026-12-22) ──
describe("support chooses the payment that is refunded", () => {
  const REFUND = "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/refund", LIST = "/api/admin/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payments";
  const NOBODYS = "00000000-0000-4000-8000-00000000ffff";
  let FIRST = "", SECOND = "";

  async function pay(): Promise<void> {
    await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/checkout", "t-traveler", {});
    await call("POST", "/api/rent-a-buddy/bookings/5b0f3c1a-0000-4000-8000-000000000001/payment/confirm", "t-traveler", { paymentMethodRef: "fake_pm_card" });
    await deliverAllOverHttp();
  }
  /** The first payment is read as ended while the second is made, as when it was reported so and then went through after all. */
  async function paid(times: 1 | 2): Promise<void> {
    let n = 0;
    const ob = await call("POST", "/api/rent-a-buddy/me/payouts/onboarding", "t-buddy", { country: "US", settlementCurrency: "USD" });
    fake.control.setRecipientOnboarding(ob.body.recipientRef, "verified");
    await deliverAllOverHttp();
    const list = store.listPaymentsForBooking.bind(store);
    let hidden: string | null = null;
    deps = { ...deps, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, store: Object.assign(Object.create(store), {
      listPaymentsForBooking: async (id: string) => { const all = await list(id); return all.ok ? { ok: true, value: all.value.map((p) => (p.id === hidden ? { ...p, state: "canceled", intentState: "canceled", amountCapturedMinor: 0 } : p)) } : all; },
    }) };
    await pay();
    FIRST = [...store.payments.keys()][0]!;
    if (times === 2) { hidden = FIRST; store.bookings.set("5b0f3c1a-0000-4000-8000-000000000001", { ...store.bookings.get("5b0f3c1a-0000-4000-8000-000000000001")!, paymentStatus: "not_required" }); await pay(); hidden = null; SECOND = [...store.payments.keys()][1]!; }
    assert.deepEqual([...store.payments.values()].map((p) => [p.attemptNo, p.state, p.amountCapturedMinor]), [1, 2].slice(0, times).map((no) => [no, "succeeded", 4400]), "premise");
  }
  const refund = (body: { paymentId?: string; [k: string]: unknown }, key?: string) => call("POST", REFUND, "t-admin", { trigger: "support_decision", amountMinor: 4400, ...(body.paymentId && { seenRemainingMinor: 4400 }), ...body }, key);
  const refunds = () => [...store.refunds.values()].map((r) => [r.bookingPaymentId, r.amountMinor]);

  it("the list has the date, the method, the amount and what is left of each payment, and nobody but an administrator sees it", async () => {
    await paid(2);
    assert.equal((await refund({ paymentId: SECOND, amountMinor: 1100 })).status, 202);
    await deliverAllOverHttp();
    const r = await call("GET", LIST, "t-admin");
    assert.deepEqual([r.status, r.body.choiceRequired], [200, true], JSON.stringify(r.body));
    assert.deepEqual(r.body.payments.map((p: any) => [p.paymentId, typeof p.paidAt, p.method, p.currency, p.amountMinor, p.refundedMinor, p.remainingMinor, p.inPayout]), [
      [FIRST, "string", { kind: "card", brand: null }, "USD", 4400, 0, 4400, false], [SECOND, "string", { kind: "card", brand: null }, "USD", 4400, 1100, 3300, false],
    ]);
    for (const [who, status] of [["t-traveler", 403], ["t-buddy", 403], [null, 401]] as const) assert.equal((await call("GET", LIST, who)).status, status, String(who));
    assert.equal((await call("GET", LIST.replace("5b0f3c1a-0000-4000-8000-000000000001", "5b0f3c1a-0000-4000-8000-000000000009"), "t-admin")).status, 404);
  });

  it("the provider does not answer: the list says that it does not know the method and the time, and still shows the rest", async () => {
    await paid(1);
    deps = { ...deps, provider: { ...deps.provider, getPaymentIntent: async () => ({ status: "unavailable", provider: "fake", reason: "provider_unreachable", detail: "stub", retriable: true }) as any } };
    const r = await call("GET", LIST, "t-admin");
    assert.deepEqual([r.status, r.body.choiceRequired, r.body.payments.map((p: any) => [p.paidAt, p.method, p.remainingMinor])], [200, false, [[null, null, 4400]]]);
  });

  it("without a choice nothing is refunded; the chosen payment is, and the other one is left as it was", async () => {
    await paid(2);
    const none = await refund({});
    assert.deepEqual([none.status, none.body.error, none.body.paymentIds, refunds()], [409, "payment_choice_required", [FIRST, SECOND], []]);
    assert.equal((await refund({ paymentId: SECOND })).status, 202);
    await deliverAllOverHttp();
    assert.deepEqual([refunds(), store.payments.get(FIRST)!.amountRefundedMinor, store.payments.get(SECOND)!.state], [[[SECOND, 4400]], 0, "refunded"]);
    const again = await refund({ paymentId: SECOND, seenRemainingMinor: 0 });
    assert.deepEqual([again.status, again.body.error, refunds().length], [409, "payment_not_refundable", 1]);
  });

  it("the same request for another payment is no second refund, and asked again without the payment it is still the first one", async () => {
    await paid(2);
    const first = await refund({ paymentId: SECOND, amountMinor: 500 }, "choice-1");
    assert.equal(first.status, 202);
    const other = await refund({ paymentId: FIRST, amountMinor: 500 }, "choice-1");
    assert.deepEqual([other.status, other.body.error, other.body.changed, refunds()], [409, "refund_terms_changed", ["payment"], [[SECOND, 500]]]);
    for (const body of [{ paymentId: SECOND, amountMinor: 500 }, { amountMinor: 500 }]) {
      const r = await refund(body, "choice-1");
      assert.deepEqual([r.status, r.body.refundId, refunds().length], [202, first.body.refundId, 1], JSON.stringify(r.body));
    }
    assert.equal((await refund({ paymentId: FIRST, amountMinor: 500 }, "choice-2")).status, 202, "a new request is a new decision");
  });

  it("an outdated screen: what is left is another sum than was shown, so nothing is sent, and it is once it was looked at again", async () => {
    await paid(2);
    assert.equal((await refund({ paymentId: SECOND, amountMinor: 1100 })).status, 202);
    await deliverAllOverHttp();
    const asked = fake.control.webhooks.pending().length;
    const old = await refund({ paymentId: SECOND, amountMinor: 500 }, "old-screen");
    assert.deepEqual([old.status, old.body.error, old.body.remainingMinor], [409, "payment_changed_since", 3300], JSON.stringify(old.body));
    assert.deepEqual([[...store.refunds.values()].map((r) => r.state), fake.control.webhooks.pending().length, store.payments.get(SECOND)!.amountRefundedMinor], [["succeeded"], asked, 1100]);
    const now = await refund({ paymentId: SECOND, amountMinor: 500, seenRemainingMinor: 3300 }, "old-screen");
    assert.equal(now.status, 202, JSON.stringify(now.body));
    for (const seenRemainingMinor of [undefined, "x", -1]) assert.equal((await refund({ paymentId: SECOND, amountMinor: 500, seenRemainingMinor })).status, 400, String(seenRemainingMinor));
  });

  it("money goes back between the check and the sending: the refund is recorded and stopped, and nothing is sent", async () => {
    await paid(2);
    const insert = deps.store.insertRefund;
    deps = { ...deps, store: Object.assign(Object.create(deps.store), { insertRefund: async (r: any) => {
      const done = await insert(r), p = store.payments.get(SECOND)!;
      store.payments.set(SECOND, { ...p, state: "partially_refunded", amountRefundedMinor: 1100 });
      return done;
    } }) };
    const r = await refund({ paymentId: SECOND, amountMinor: 500 });
    assert.deepEqual([r.status, r.body.error, r.body.remainingMinor, [...store.refunds.values()].map((x) => [x.state, x.refundRef])], [409, "payment_changed_since", 3300, [["refused", null]]], JSON.stringify(r.body));
  });

  it("two refunds of one payment at the same moment, both from the same screen: at most one goes out", async () => {
    await paid(2);
    const both = await Promise.all(["one", "two"].map((key) => refund({ paymentId: SECOND, amountMinor: 1000 }, `same-moment-${key}`)));
    await deliverAllOverHttp();
    assert.ok(both.filter((r) => r.status === 202).length <= 1, JSON.stringify(both.map((r) => r.body)));
    assert.equal(store.payments.get(SECOND)!.amountRefundedMinor, 1000 * both.filter((r) => r.status === 202).length);
  });

  it("a refund that the provider made is shown as refunded before its report arrives, and one that is not answered as under way", async () => {
    await paid(2);
    assert.equal((await refund({ paymentId: FIRST, amountMinor: 1000 }, "answered-1")).status, 202);
    const send = deps.provider.refundPayment.bind(deps.provider);
    deps = { ...deps, provider: { ...deps.provider, refundPayment: async (x: any) => { await send(x); return { status: "unavailable", provider: "fake", reason: "provider_unreachable", detail: "stub", retriable: true } as any; } } };
    await refund({ paymentId: SECOND, amountMinor: 700 }, "unanswered-1").catch(() => null);
    const r = await call("GET", LIST, "t-admin");
    assert.deepEqual(r.body.payments.map((p: any) => [p.refundedMinor, p.refundNotReportedMinor, p.refundUnderWay, p.underWayMinor, p.remainingMinor]), [[1000, 1000, false, 0, 3400], [0, 0, true, 700, 3700]], JSON.stringify(r.body.payments));
    await deliverAllOverHttp();
    const later = (await call("GET", LIST, "t-admin")).body.payments[0];
    assert.deepEqual([later.refundedMinor, later.refundNotReportedMinor, later.remainingMinor], [1000, 0, 3400]);
  });

  it("the list for a payment in a payout, disputed, repaid outside, without money, and one that cannot be read", async () => {
    await paid(2);
    const set = (id: string, over: object) => store.payments.set(id, { ...store.payments.get(id)!, ...over });
    const show = async () => (await call("GET", LIST, "t-admin")).body.payments.map((p: any) => [p.paymentId, p.remainingMinor, p.inPayout, p.paidOutsideMinor]);
    set(FIRST, { payoutId: "00000000-0000-4000-8000-0000000000aa" });
    set(SECOND, { state: "disputed" });
    assert.deepEqual(await show(), [[FIRST, 4400, true, 0], [SECOND, 0, false, 0]]);
    set(FIRST, { payoutId: null });
    set(SECOND, { state: "canceled", amountCapturedMinor: 0 });
    assert.equal((await refund({ paymentId: FIRST, amountMinor: 1100 })).status, 202);
    await deliverAllOverHttp();
    fake.control.failRefund([...store.refunds.values()][0]!.refundRef!);
    await deliverAllOverHttp();
    const failed = [...store.refunds.values()][0]!;
    store.refunds.set(failed.id, { ...failed, notRepeatedBy: "00000000-0000-4000-8000-0000000000bb", paidOutsideMinor: 1100 } as any);
    assert.deepEqual(await show(), [[FIRST, 3300, false, 1100]]);
    deps = { ...deps, store: Object.assign(Object.create(deps.store), { listRefundsForPayment: async () => ({ ok: false, reason: "stub" }) }) };
    assert.equal((await call("GET", LIST, "t-admin")).status, 503);
  });

  it("a refund failed: it is shown, and no payment of the booking is refunded until whoever asks has seen it, before and after one in its place", async () => {
    await paid(2);
    assert.equal((await refund({ paymentId: FIRST, amountMinor: 1100 }, "first-one")).status, 202);
    await deliverAllOverHttp();
    const failed = [...store.refunds.values()][0]!;
    fake.control.failRefund(failed.refundRef!);
    await deliverAllOverHttp();
    const shown = async () => (await call("GET", LIST, "t-admin")).body.payments.map((p: any) => p.failedRefunds.map((f: any) => [f.refundId, f.amountMinor, f.refundedElsewhereSinceMinor]));
    assert.deepEqual(await shown(), [[[failed.id, 1100, 0]], []]);
    const unseen = async (body: { paymentId: string; [k: string]: unknown }, key: string) => {
      const before = store.refunds.size, r = await refund(body, key);
      assert.deepEqual([r.status, r.body.error, r.body.undecidedFailedRefundIds, store.refunds.size], [409, "failed_refund_not_seen", [failed.id], before], JSON.stringify(r.body));
    };
    await unseen({ paymentId: SECOND, amountMinor: 1100 }, "in-its-place");
    assert.equal((await refund({ paymentId: SECOND, amountMinor: 1100, seenFailedRefundIds: [failed.id] }, "in-its-place")).status, 202);
    await deliverAllOverHttp();
    assert.deepEqual(await shown(), [[[failed.id, 1100, 1100]], []]);
    await unseen({ paymentId: FIRST, amountMinor: 1100 }, "first-one");
    await unseen({ paymentId: FIRST, amountMinor: 1100 }, "once-more");
    const lost = await refund({ paymentId: SECOND, amountMinor: 1100 }, "in-its-place");
    assert.deepEqual([lost.status < 300, store.refunds.size], [true, 2], "the answer to the refund that stands can be asked for again");
    for (const seenFailedRefundIds of ["x", ["x"], [1]]) assert.equal((await refund({ paymentId: SECOND, amountMinor: 5, seenFailedRefundIds })).status, 400);
  });

  it("money given back by hand had covered a refund that failed, and 11.00 of it came back: the failed one is shown and has to be seen, but not when the traveller has 11.00 of another refund twice", async () => {
    await paid(2);
    for (const [amountMinor, seenRemainingMinor] of [[1100, 4400], [3300, 3300]] as const) {
      assert.equal((await refund({ paymentId: FIRST, amountMinor, seenRemainingMinor }, `first-one-${amountMinor}`)).status, 202);
      await deliverAllOverHttp();
    }
    const [made, bounced] = [...store.refunds.values()].map((r) => r.id) as [string, string];
    fake.control.failRefund(store.refunds.get(bounced)!.refundRef!);
    await deliverAllOverHttp();
    store.refunds.set(bounced, { ...store.refunds.get(bounced)!, notRepeatedBy: "00000000-0000-4000-8000-0000000000bb", givenUpMinor: 3300, paidOutsideMinor: 0, givenUpByHandMinor: 3300 });
    const p = store.payments.get(FIRST)!;
    // 11.00 by the refund that was made, and what is left of the 33.00 that were given back by hand.
    store.payments.set(FIRST, { ...p, state: "partially_refunded", amountRefundedMinor: 3300 });
    const shown = async () => (await call("GET", LIST, "t-admin")).body.payments.map((x: any) => x.failedRefunds.map((f: any) => f.refundId));
    const no = await refund({ paymentId: SECOND, amountMinor: 1100 }, "of-the-second");
    assert.deepEqual([await shown(), no.status, no.body.error, no.body.undecidedFailedRefundIds], [[[bounced], []], 409, "failed_refund_not_seen", [bounced]], JSON.stringify(no.body));
    deps = { ...deps, transfers: { forBooking: async () => ({ ok: true, value: [{ paymentId: FIRST, refundId: made, amountMinor: 1100, twice: true }] }), keptMinor: async () => ({ ok: true, value: 0 }) } };
    // Nothing more is owed now. A refusal would name a refund that support is not shown, so nobody could ever answer it.
    const yes = await refund({ paymentId: SECOND, amountMinor: 1100 }, "of-the-second");
    assert.deepEqual([await shown(), yes.status, store.refunds.size], [[[], []], 202, 3], JSON.stringify(yes.body));
  });

  it("the other payment was refunded or is disputed: the one that is left is not refunded unless it is named", async () => {
    await paid(2);
    assert.equal((await refund({ paymentId: FIRST })).status, 202);
    await deliverAllOverHttp();
    for (const state of ["refunded", "disputed"] as const) {
      store.payments.set(FIRST, { ...store.payments.get(FIRST)!, state });
      const r = await refund({});
      assert.deepEqual([r.status, r.body.error, r.body.paymentIds, store.refunds.size], [409, "payment_choice_required", [SECOND], 1], state);
    }
  });

  it("the same request for two payments at the same moment: it never goes out for both", async () => {
    await paid(2);
    const insert = deps.store.insertRefund; let stored = 0, go = () => {};
    const both = new Promise<void>((ok) => { go = ok; setTimeout(ok, 2000).unref(); });
    deps = { ...deps, store: Object.assign(Object.create(deps.store), { // Each is recorded only once both have looked for the other and found nothing.
      insertRefund: async (r: any) => { if (++stored === 2) go(); await both; return insert(r); } }) };
    const answers = await Promise.all([FIRST, SECOND].map((paymentId) => refund({ paymentId, amountMinor: 500 }, "one-key-for-two")));
    await deliverAllOverHttp();
    assert.deepEqual([stored, answers.filter((r) => r.status < 300).length <= 1, [...store.payments.values()].filter((p) => p.amountRefundedMinor > 0).length <= 1], [2, true, true], JSON.stringify(answers.map((a) => a.body)));
  });

  it("a review that names no payment: with two that can be refunded none is taken, and a refund it already asked for is answered", async () => {
    await paid(2);
    const review = () => requestBookingRefund(deps, { bookingId: "5b0f3c1a-0000-4000-8000-000000000001", actorUserId: "admin-1", actorIsAdmin: true, trigger: "support_decision", amountMinor: 500, requestKey: "segment/5b0f3c1a-0000-4000-8000-000000000001", reviewed: true });
    const r = await review();
    assert.deepEqual([r.httpStatus, r.body["error"], store.refunds.size], [409, "payment_choice_required", 0]);
    assert.equal((await refund({ paymentId: SECOND, amountMinor: 500 }, "support-500")).status, 202);
    const [row] = [...store.refunds.values()];
    store.refunds.set(row!.id, { ...row!, idempotencyKey: `rab-refund:${SECOND}:support_decision:req:segment/5b0f3c1a-0000-4000-8000-000000000001` });
    const again = await review();
    assert.deepEqual([again.httpStatus < 300, again.body["refundId"], store.refunds.size], [true, row!.id, 1], JSON.stringify(again.body));
  });

  it("an administrator does not refund a booking of their own, as its traveller, group lead or Buddy; another one does, and an unreadable list refunds nothing", async () => {
    await paid(1);
    const row = { id: "5b0f3c1a-0000-4000-8000-000000000001", traveler_id: "traveler-1", group_lead_id: null, buddy_id: "bp-1" };
    const mine = { traveller: { rent_buddy_bookings: [{ ...row, traveler_id: "admin-1" }] }, lead: { rent_buddy_bookings: [{ ...row, group_lead_id: "admin-1" }] },
      buddy: { rent_buddy_bookings: [row], rent_buddy_profiles: [{ id: "bp-1", user_id: "admin-1" }] } };
    for (const [as, rows] of Object.entries(mine)) for (const body of [{ paymentId: FIRST, amountMinor: 500 }, { trigger: "service_unavailable", amountMinor: undefined }, { trigger: "safety_issue_upheld", amountMinor: undefined }]) {
      onBookings = rows;
      const r = await refund(body);
      assert.deepEqual([r.status, r.body.error, store.refunds.size], [403, "own_booking", 0], `${as}: ${JSON.stringify(r.body)}`);
    }
    onBookings = { rent_buddy_bookings: null };
    const unread = await refund({ paymentId: FIRST, amountMinor: 500 });
    assert.deepEqual([unread.status >= 500, store.refunds.size], [true, 0]);
    onBookings = mine.traveller;
    const shown = async (who: string) => { const r = await call("GET", LIST, who); return [r.status, r.body.ownBooking, r.body.payments.length]; };
    assert.deepEqual([await shown("t-admin"), await shown("t-second")], [[200, true, 1], [200, false, 1]]);
    const other = await call("POST", REFUND, "t-second", { trigger: "support_decision", amountMinor: 500, paymentId: FIRST, seenRemainingMinor: 4400 });
    assert.equal(other.status, 202, JSON.stringify(other.body));
  });

  it("a refund that another administrator asked for is not asked for again by one whose booking it is", async () => {
    await paid(1);
    const ask = (who: string) => call("POST", REFUND, who, { trigger: "support_decision", amountMinor: 500, paymentId: FIRST, seenRemainingMinor: 4400 }, "asked-by-another");
    onBookings = { rent_buddy_bookings: [{ id: "5b0f3c1a-0000-4000-8000-000000000001", traveler_id: "admin-1", group_lead_id: null, buddy_id: "bp-1" }] };
    const first = await ask("t-second"), before = structuredClone([...store.refunds.values()]);
    const own = await ask("t-admin");
    assert.deepEqual([first.status, own.status, own.body.error, [...store.refunds.values()]], [202, 403, "own_booking", before]);
    assert.equal((await ask("t-second")).body.refundId, first.body.refundId);
  });

  for (const [who, person, trigger] of [["traveller", "traveler-1", "cancelled_before_service"], ["Buddy", "buddy-user-1", "provider_cancelled"]] as const) {
    it(`the ${who} of a booking who is also an administrator still cancels it as everyone may`, async () => {
      await paid(1);
      ROLES[person] = "admin";
      onBookings = { rent_buddy_bookings: [{ id: "5b0f3c1a-0000-4000-8000-000000000001", traveler_id: "traveler-1", group_lead_id: null, buddy_id: "bp-1" }], rent_buddy_profiles: [{ id: "bp-1", user_id: "buddy-user-1" }] };
      try {
        const token = person === "traveler-1" ? "t-traveler" : "t-buddy";
        assert.equal((await call("POST", REFUND, token, { trigger: "support_decision", amountMinor: 500, paymentId: FIRST, seenRemainingMinor: 4400 })).body.error, "own_booking");
        const r = await call("POST", REFUND, token, { trigger });
        assert.deepEqual([r.status, refunds().length, [...store.refunds.values()][0]!.requestedByRole], [202, 1, person === "traveler-1" ? "traveler" : "buddy"], JSON.stringify(r.body));
      } finally { ROLES[person] = "user"; }
    });
  }

  it("a failed refund is not repeated by an administrator whose booking it is", async () => {
    const booking = { bookingId: "5B0F3C1A-0000-4000-8000-000000000001", provider: "fake" } as any, asked: string[] = [];
    const stub = { ...deps, store: new Proxy({}, { get: (_t, name) => async () => { asked.push(String(name)); return { ok: false, reason: "stub" }; } }) } as any;
    const load = async () => ({ ok: true, value: { refund: { id: "r", provider: "fake", state: "failed", idempotencyKey: "k" }, payment: booking } }) as any;
    const own = await repeatFailedRefund(stub, { load }, "r", new Set(["5b0f3c1a-0000-4000-8000-000000000001"]));
    assert.deepEqual([own.httpStatus, own.body["error"], asked], [403, "own_booking", []]);
    assert.notEqual((await repeatFailedRefund(stub, { load }, "r", new Set())).body["error"], "own_booking");
  });

  it("a payment is named also where there is only one; a payment of no such booking, a wrong id and a choice for a full refund are refused", async () => {
    await paid(1);
    for (const [body, status, error] of [[{ paymentId: NOBODYS }, 404, "payment_not_found"], [{ paymentId: "second" }, 400, "invalid_payload"], [{ paymentId: FIRST, trigger: "service_unavailable" }, 400, "invalid_payload"]] as const) {
      const r = await refund(body);
      assert.deepEqual([r.status, r.body.error, refunds()], [status, error, []], JSON.stringify(r.body));
    }
    assert.equal((await refund({ amountMinor: 1100 })).body.error, "payment_choice_required");
    assert.equal((await refund({ paymentId: FIRST, amountMinor: 1100 })).status, 202);
  });

  it("a booking that did not take place gives back every payment, without a choice", async () => {
    await paid(2);
    assert.equal((await refund({ trigger: "service_unavailable", amountMinor: undefined })).status, 202);
    assert.deepEqual(refunds().map(([id]) => id), [FIRST, SECOND]);
  });
});
