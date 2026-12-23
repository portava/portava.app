/**
 * StripeConnectProvider — the `PaymentProvider` contract over Stripe Connect,
 * TEST MODE ONLY (owner, OD-PAY-1: "Use Stripe Connect in test mode as the
 * first integration, behind a payment-provider interface"; OD-PAY-11: "keep
 * payments in test mode until payment, identity, and tax readiness are
 * established").
 *
 * ── THIS ADAPTER HAS NEVER SPOKEN TO STRIPE ──────────────────────────────────
 * Every behaviour below is proven against a STUBBED transport
 * (test/helpers/stripeSimulator.ts) that asserts the method, path, form fields,
 * Idempotency-Key and Stripe-Account header of each request and answers in the
 * documented shapes. No request has been sent to api.stripe.com. It is
 * registered `certified: false` (providerRegistry.ts), so no route can reach
 * it; certification needs a TEST secret key, the two webhook signing secrets
 * (platform endpoint, Connect endpoint) and a connected test account, and a
 * sandbox transcript produced with `{ certificationRun: true }`.
 *
 * ── WHAT IS SENT, AND WHERE IT WAS VERIFIED (provider docs, fetched 2026-10-05)
 *   direct charge     POST /v1/payment_intents with `Stripe-Account: <acct>` and
 *                     `application_fee_amount` — docs.stripe.com/connect/direct-charges
 *                     ("must be positive and less than the amount of the charge")
 *   refund            POST /v1/refunds as the connected account, with
 *                     `refund_application_fee` STATED every time ("Application
 *                     fees aren't automatically refunded") — same page
 *   exact fee back    POST /v1/application_fees/:id/refunds on the PLATFORM's
 *                     account, `amount` stated ("You can optionally refund only
 *                     part of an application fee … multiple times, until the
 *                     entire fee has been refunded") — docs.stripe.com/api/fee_refunds/create,
 *                     fetched 2026-12-16. It is announced by
 *                     `application_fee.refunded` on the platform endpoint, which
 *                     must be among that endpoint's enabled events
 *   retries           Stripe forgets an idempotency key "after they're at least
 *                     24 hours old" — docs.stripe.com/api/idempotent_requests,
 *                     same day. A refund carries its request key as metadata, and
 *                     a charge that already has a refund is searched for it first
 *   connected account POST /v1/accounts with `controller[...]` — docs.stripe.com/api/accounts/create
 *                     (`type` is deprecated in favour of `controller`)
 *   onboarding link   POST /v1/account_links, type=account_onboarding
 *   payout            POST /v1/payouts as the connected account; `manual`
 *                     interval needed for a platform-run schedule — docs.stripe.com/connect/manage-payout-schedule
 *                     ("Platforms that manage fraud and dispute liability, or
 *                     have platform controls, can adjust the payout interval")
 *   webhooks          `Stripe-Signature` (t=…,v1=…) over the RAW body, through
 *                     paymentWebhookSignature.ts; one secret per endpoint
 *   markets           stripe.com/global: US, JP, TH listed; PH and VN are NOT.
 *                     Manila and Da Nang cannot be served by direct charges.
 *
 * ── THE CONNECT ACCOUNT CONFIGURATION IS THE OWNER'S, AND HAS NO DEFAULT ─────
 * `STRIPE_CONNECT_ACCOUNT_CONFIGURATION` picks who pays Stripe's fees, who
 * bears negative balances (refunds and disputes the buddy's balance cannot
 * cover) and what dashboard the buddy gets. Those change money outcomes, so
 * the adapter refuses to create a connected account or an onboarding link
 * while the setting is unset or unknown (`capability_not_supported`, naming
 * the setting). Nothing else depends on it.
 *
 * ── NOT MODELLED IN THIS VERSION (said, not hidden) ──────────────────────────
 *   * `settlement` is always null: the balance transaction (Stripe's fee, the
 *     rate) is not read yet, so no provider-fee posting is made from Stripe.
 *   * destination charges, transfers, payout HOLD (Stripe has none: Portava
 *     holds a payout by not requesting it — bookingPayments/payouts.ts),
 *     currency conversion. Each is reported false in `capabilities()`.
 *   * the Stripe API version is not pinned (`Stripe-Version`); pin it at
 *     certification.
 *
 * No npm dependency: `fetch` and form encoding only.
 */
import {
  PAYMENT_CONNECT_WEBHOOK_SECRET_ENV,
  PAYMENT_KEY_ENV,
  PAYMENT_WEBHOOK_SECRET_ENV,
  assertProviderKeyAllowed,
  evaluatePaymentKey,
  webhookLivemodeRefused,
} from "../../lib/paymentsMode.js";
import { verifyPaymentWebhookSignature } from "./paymentWebhookSignature.js";
import {
  paymentDeclined,
  isCurrencyCode,
  paymentFailed,
  paymentNotSent,
  paymentOk,
  paymentRequiresAction,
  paymentUnavailable,
  platformFeeTotalMinor,
  resolveCapture,
  unsupportedMarket,
  validateFeeReturnAgainstIntent,
  validateReturnPlatformFee,
  type AmountComponents,
  type CancelPaymentIntentRequest,
  type CapturePaymentIntentRequest,
  type ChargeModel,
  type ConfirmPaymentIntentRequest,
  type CreatePaymentIntentRequest,
  type CreateRecipientRequest,
  type DeclineReason,
  type DisputeSnapshot,
  type DisputeState,
  type IntentHandle,
  type MarketQuery,
  type MarketSupport,
  type PaymentIntentSnapshot,
  type PaymentIntentState,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type PaymentReference,
  type PaymentRefusal,
  type PaymentResult,
  type PaymentWebhookBody,
  type PaymentWebhookEvent,
  type PayoutHandle,
  type PayoutSearch,
  type PayoutSnapshot,
  type PayoutState,
  type PlatformFee,
  type RecipientOnboardingLink,
  type RecipientOnboardingLinkRequest,
  type RecipientOnboardingState,
  type RecipientSnapshot,
  type RefundPaymentRequest,
  type RefundSearch,
  type DisputeReading,
  type FindDisputeRequest,
  type FindPayoutRequest,
  type FindRefundRequest,
  type RefundReason,
  type RefundSnapshot,
  type RefundState,
  type SeenPayout,
  type RequestPayoutRequest,
  type ReturnPlatformFeeRequest,
  type ReverseOrHoldPayoutRequest,
  type WebhookDelivery,
  type UnreadableDispute,
} from "./PaymentProvider.js";

export const STRIPE_PROVIDER_ID = "stripe" as const;
export const STRIPE_API_ORIGIN = "https://api.stripe.com";

// ─────────────────────────────────────────────────────────────────────────────
// The owner's setting
// ─────────────────────────────────────────────────────────────────────────────

export const STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV = "STRIPE_CONNECT_ACCOUNT_CONFIGURATION" as const;

/**
 * The connected-account configurations the adapter can create, each as the
 * Accounts v1 `controller` fields it sends (docs.stripe.com/connect/accounts-v2/
 * connected-account-configuration, "Accounts v1 controller property map").
 * `losses = application` requires `fees = application` (same page).
 */
export const STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS = Object.freeze({
  /** Stripe's recommendation for direct charges: the buddy has the full Stripe Dashboard; Stripe bears negative balances; Stripe's fee is taken from the buddy's account. */
  full_dashboard_stripe_liable: Object.freeze({ feesPayer: "account", lossesPayments: "stripe", dashboard: "full" }),
  /** Express Dashboard; Stripe bears negative balances; Stripe's fee from the buddy's account. */
  express_stripe_liable: Object.freeze({ feesPayer: "account", lossesPayments: "stripe", dashboard: "express" }),
  /** Express Dashboard; PORTAVA bears negative balances and pays Stripe's fee; Portava controls the payout schedule. */
  express_platform_liable: Object.freeze({ feesPayer: "application", lossesPayments: "application", dashboard: "express" }),
} as const);

export type StripeConnectAccountConfiguration = keyof typeof STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS;

export function connectAccountConfiguration(env: NodeJS.ProcessEnv): StripeConnectAccountConfiguration | null {
  const v = (env[STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV] ?? "").trim();
  return Object.prototype.hasOwnProperty.call(STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS, v) ? (v as StripeConnectAccountConfiguration) : null;
}

const CONFIGURATION_UNSET_DETAIL =
  `${STRIPE_CONNECT_ACCOUNT_CONFIGURATION_ENV} is not set to one of ${Object.keys(STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS).join(", ")}. ` +
  "It decides who pays Stripe's fees, who bears refunds and disputes the buddy's balance cannot cover, and who controls payouts; " +
  "it is the owner's decision and has no default, so no connected account is created.";

// ─────────────────────────────────────────────────────────────────────────────
// Capabilities and markets
// ─────────────────────────────────────────────────────────────────────────────

export const STRIPE_CAPABILITIES: PaymentProviderCapabilities = Object.freeze({
  chargeModels: Object.freeze(["direct"]) as readonly ChargeModel[],
  manualCapture: true,
  partialCapture: true,
  partialRefund: true,
  platformFeeRefund: true,
  exactPlatformFeeReturn: true,
  connectedAccounts: true,
  transfers: false,
  payouts: true,
  payoutHold: false,
  payoutReversal: true,
  currencyConversion: false,
  signedWebhooks: true,
});

/**
 * Countries the adapter declares, each with the one currency it charges and
 * settles in (no conversion is modelled). Source: stripe.com/global, fetched
 * 2026-10-05 (US, JP, TH listed; PH and VN absent). Every currency here has
 * the ISO 4217 exponent on Stripe's wire (USD 2, JPY 0, THB 2), so amounts
 * cross unconverted. A country is offered only when the platform ALSO enables
 * it (PAYMENTS_ENABLED_MARKETS, providerRegistry.ts), which is empty by default.
 */
export const STRIPE_DOCUMENTED_MARKETS: Readonly<Record<string, string>> = Object.freeze({ US: "USD", JP: "JPY", TH: "THB" });

// ─────────────────────────────────────────────────────────────────────────────
// Transport
// ─────────────────────────────────────────────────────────────────────────────

export interface StripeRequest {
  readonly method: "GET" | "POST";
  /** e.g. `/v1/payment_intents`. */
  readonly path: string;
  /** Query string pairs (GET expansions). */
  readonly query: ReadonlyArray<readonly [string, string]>;
  /** Form-encoded body pairs (POST), in order. */
  readonly form: ReadonlyArray<readonly [string, string]>;
  /** `Authorization`, `Idempotency-Key`, `Stripe-Account`, `Content-Type`. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface StripeResponse {
  readonly status: number;
  readonly body: unknown;
  /** Stripe's id for the request (its `Request-Id` header), kept as evidence of what was read. */
  readonly requestId?: string | null;
  /** When Stripe answered, by its own clock (the HTTP `Date` header). */
  readonly date?: string | null;
}

export type StripeTransport = (req: StripeRequest) => Promise<StripeResponse>;

/** The production transport: `fetch`, nothing else. Never logs the request. */
export const fetchStripeTransport: StripeTransport = async (req) => {
  const qs = req.query.length > 0 ? `?${new URLSearchParams(req.query.map(([k, v]): [string, string] => [k, v])).toString()}` : "";
  const res = await fetch(`${STRIPE_API_ORIGIN}${req.path}${qs}`, {
    method: req.method,
    headers: req.headers,
    body: req.method === "POST" ? new URLSearchParams(req.form.map(([k, v]): [string, string] => [k, v])).toString() : undefined,
    redirect: "manual", // followed, a redirect would be judged by where it leads, and a 307 would send the request again
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body, requestId: res.headers.get("request-id"), date: res.headers.get("date") };
};

export interface StripeConnectProviderOptions {
  /** Read at CALL time (key, secrets, configuration). Default `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  readonly transport?: StripeTransport;
  /** The time stamped on snapshots read through the API. Default `Date.now`. */
  readonly nowMs?: () => number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** One page of Stripe's refunds, or null when the answer cannot be read as one. A list that does not say whether it ended has not been read to its end. */
const refundList = (body: Obj): Obj[] | null => {
  const data = body["data"];
  return Array.isArray(data) && data.every(isObj) && typeof body["has_more"] === "boolean" ? data : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
/** An object's currency as it is stored here, or null for what is none. */
const disputeAmount = (v: unknown): number | null => { const n = int(v); return n && n < 1e15 ? n : null; };
const currencyOf = (o: Obj): string | null => { const c = str(o["currency"])?.toUpperCase() ?? ""; return /^[A-Z]{3}$/.test(c) ? c : null; };
const isoFromUnix = (v: unknown): string | null => (typeof v === "number" && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null);

const META = {
  refKind: "portava_ref_kind",
  refId: "portava_ref_id",
  service: "portava_service_minor",
  payerFee: "portava_payer_fee_minor",
  tip: "portava_tip_minor",
  tax: "portava_tax_minor",
  commission: "portava_commission_minor",
  platformPayerFee: "portava_platform_payer_fee_minor",
  platformTax: "portava_platform_tax_minor",
  recipient: "portava_ref",
  refundReason: "portava_refund_reason",
  refundRequest: "portava_refund_request",
} as const;

const metaInt = (m: Obj, k: string): number | null => {
  const v = m[k];
  if (typeof v !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
};

/** The most pages of refunds read for one charge. Past them the search says it is not complete. */
const REFUND_PAGES = 10;
/** And of payouts read for one account: a thousand payouts. */
const PAYOUT_PAGES = 10;

const STRIPE_INTENT_STATES: readonly PaymentIntentState[] = [
  "requires_payment_method", "requires_confirmation", "requires_action", "processing", "requires_capture", "succeeded", "canceled",
];
const REFUND_REASONS: readonly RefundReason[] = ["provider_cancelled", "service_unavailable", "safety_issue_upheld", "cancelled_before_service", "support_decision", "price_reduced", "duplicate"];

function declineReasonOf(code: unknown): DeclineReason {
  switch (code) {
    case "insufficient_funds": return "insufficient_funds";
    case "expired_card": return "payment_method_expired";
    case "fraudulent":
    case "stolen_card":
    case "lost_card":
    case "merchant_blacklist":
    case "pickup_card": return "fraud_suspected";
    case "authentication_required":
    case "payment_intent_authentication_failure": return "authentication_failed";
    case "card_declined":
    case "generic_decline":
    case "do_not_honor": return "card_declined";
    default: return "declined_other";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The adapter
// ─────────────────────────────────────────────────────────────────────────────

export function createStripeConnectProvider(options: StripeConnectProviderOptions = {}): PaymentProvider {
  const env = options.env ?? process.env;
  const transport = options.transport ?? fetchStripeTransport;
  const nowMs = options.nowMs ?? (() => Date.now());
  const id = STRIPE_PROVIDER_ID;
  const nowIso = () => new Date(nowMs()).toISOString();

  /** The key, or the refusal. Test keys ONLY, whatever PAYMENTS_ALLOW_LIVE says. Read on every call. */
  const secretKey = (): string | PaymentRefusal => {
    const d = evaluatePaymentKey("stripe", env);
    if (d.refusal === "key_absent") return paymentUnavailable(id, "key_absent", `no Stripe secret key is configured (${PAYMENT_KEY_ENV.stripe}); this adapter sends nothing without one`);
    if (d.refusal === "unknown_key_prefix") return paymentUnavailable(id, "unknown_key_prefix", "the Stripe key has an unrecognised prefix; only documented test/live secret-key prefixes are accepted");
    if (d.mode !== "test") {
      return paymentUnavailable(id, "live_key_not_allowed", "this adapter is TEST MODE ONLY (owner OD-PAY-1 / OD-PAY-11): a live key is refused before any request, whatever PAYMENTS_ALLOW_LIVE says");
    }
    const key = env[PAYMENT_KEY_ENV.stripe] as string;
    assertProviderKeyAllowed("stripe", key, env); // the shared second lock (paymentsMode.ts)
    return key;
  };

  type Call = { ok: true; body: Obj; /** Stripe's own time of the answer, in whole seconds. */ at?: string | null } | { ok: false; refusal: PaymentRefusal; status: number; error: Obj | null };

  const send = async (
    method: "GET" | "POST",
    path: string,
    params: { form?: Array<[string, string]>; query?: Array<[string, string]>; account?: string | null; idempotencyKey?: string | null; /** Filled with Stripe's id for each request it answered. */ requestIds?: string[] } = {},
  ): Promise<Call> => {
    const key = secretKey();
    if (typeof key !== "string") return { ok: false, refusal: key, status: 0, error: null };
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (params.idempotencyKey) headers["Idempotency-Key"] = params.idempotencyKey;
    if (params.account) headers["Stripe-Account"] = params.account;
    let res: StripeResponse;
    try {
      res = await transport({ method, path, query: params.query ?? [], form: params.form ?? [], headers });
    } catch {
      return { ok: false, refusal: paymentUnavailable(id, "provider_unreachable", "Stripe could not be reached", true), status: 0, error: null };
    }
    if (res.status >= 200 && res.status < 300 && isObj(res.body)) {
      if (res.requestId && /^[A-Za-z0-9_-]{1,100}$/.test(res.requestId)) params.requestIds?.push(res.requestId);
      const answered = Date.parse(res.date ?? "");
      return { ok: true, body: res.body, at: Number.isNaN(answered) ? null : new Date(answered).toISOString() };
    }
    const error = isObj(res.body) && isObj(res.body["error"]) ? (res.body["error"] as Obj) : null;
    return { ok: false, refusal: refusalOf(res.status, error), status: res.status, error };
  };

  /** Stripe's error to the contract's. Only CODES cross: never Stripe's message, which can quote request values. */
  const refusalOf = (status: number, error: Obj | null): PaymentRefusal => {
    const code = safeCode(error?.["code"]);
    const type = safeCode(error?.["type"]);
    // Only a 4xx that Stripe finished is a refusal. A success that cannot be read, a redirect and a timeout (408) do not
    // say what became of the request: it may have been carried out.
    if (status < 400 || status === 408 || status >= 500) return paymentUnavailable(id, "provider_unreachable", `Stripe answered ${status || "nothing"}${status < 400 && status ? ", unreadable" : ""}`, true);
    if (status === 429) return paymentUnavailable(id, "rate_limited", "Stripe rate-limited the request", true);
    if (status === 401 || status === 403) return paymentFailed(id, "provider_error", `Stripe refused the key (${status})`);
    // The same key is being worked on right now (docs.stripe.com/error-codes): the first request stands, so this is no refusal of it.
    if (status === 409 || code === "idempotency_key_in_use") return paymentUnavailable(id, "provider_unreachable", "Stripe is still working on this request", true);
    if (type === "idempotency_error") return paymentFailed(id, "idempotency_conflict", "the idempotency key was used before with a different request");
    if (status === 404 || code === "resource_missing") return paymentFailed(id, "not_found", `Stripe: ${code ?? "not found"}`);
    if (code === "payment_intent_unexpected_state" || code === "charge_already_refunded" || code === "payout_not_cancelable" || code === "payouts_not_allowed") {
      return paymentFailed(id, "illegal_state", `Stripe: ${code}`);
    }
    if (code === "amount_too_large" || code === "refund_amount_too_large") return paymentFailed(id, "amount_exceeds_refundable", `Stripe: ${code}`);
    return paymentFailed(id, "invalid_request", `Stripe: ${type ?? "error"}${code ? `/${code}` : ""}`);
  };

  // ── mapping Stripe objects to the contract's snapshots ─────────────────────

  const componentsOf = (m: Obj): { components: AmountComponents; platformFee: PlatformFee; reference: PaymentReference } | null => {
    const service = metaInt(m, META.service), payerFee = metaInt(m, META.payerFee), tip = metaInt(m, META.tip), tax = metaInt(m, META.tax);
    const commission = metaInt(m, META.commission), pPayer = metaInt(m, META.platformPayerFee), pTax = metaInt(m, META.platformTax);
    const kind = str(m[META.refKind]), refId = str(m[META.refId]);
    if (service === null || payerFee === null || tip === null || tax === null || commission === null || pPayer === null || pTax === null || !kind || !refId) return null;
    return {
      components: { serviceMinor: service, payerFeeMinor: payerFee, tipMinor: tip, taxMinor: tax },
      platformFee: { commissionMinor: commission, payerFeeMinor: pPayer, taxMinor: pTax },
      reference: { kind, id: refId },
    };
  };

  interface FeeFacts { readonly collectedMinor: number; readonly refundedMinor: number }

  const intentSnapshot = (pi: Obj, recipientRef: string, fee: FeeFacts | null, updatedAt: string): PaymentIntentSnapshot | null => {
    const intentRef = str(pi["id"]);
    const state = pi["status"] as PaymentIntentState;
    const amount = int(pi["amount"]);
    const currency = str(pi["currency"]);
    const meta = isObj(pi["metadata"]) ? pi["metadata"] : {};
    const parts = componentsOf(meta);
    if (!intentRef || !STRIPE_INTENT_STATES.includes(state) || amount === null || !currency || !parts) return null;
    const charge = isObj(pi["latest_charge"]) ? pi["latest_charge"] : null;
    const awaitingPayer = state === "requires_payment_method" || state === "requires_confirmation" || state === "requires_action";
    // Stripe states no time of capture. A card reports at once whether it was charged, so a charge that captured by itself was
    // taken when it was made. A manual capture comes later, and other methods, such as bank debits, may report days later.
    const takenAtOnce = charge && (int(pi["amount_received"]) ?? 0) > 0 && pi["capture_method"] !== "manual" &&
      isObj(charge["payment_method_details"]) && charge["payment_method_details"]["type"] === "card";
    const capturedAt = takenAtOnce ? isoFromUnix(charge["created"]) : null;
    const method = charge && (int(pi["amount_received"]) ?? 0) > 0 && isObj(charge["payment_method_details"]) ? charge["payment_method_details"] : null, kind = method ? safeCode(method["type"]) : null;
    const brand = kind === "card" && isObj(method?.["card"]) ? safeCode(method["card"]["brand"]) : null;
    return {
      intentRef,
      chargeModel: "direct",
      recipientRef,
      reference: parts.reference,
      state,
      amount: { amountMinor: amount, currency: currency.toUpperCase() },
      components: parts.components,
      platformFee: parts.platformFee,
      capture: pi["capture_method"] === "manual" ? "manual" : "automatic",
      amountCapturableMinor: int(pi["amount_capturable"]) ?? 0,
      amountCapturedMinor: int(pi["amount_received"]) ?? 0,
      amountRefundedMinor: charge ? int(charge["amount_refunded"]) ?? 0 : 0,
      platformFeeCollectedMinor: fee ? fee.collectedMinor : 0,
      platformFeeRefundedMinor: fee ? fee.refundedMinor : 0,
      settlement: null,
      clientSecret: awaitingPayer ? str(pi["client_secret"]) : null,
      livemode: pi["livemode"] === true,
      updatedAt,
      ...(capturedAt && { capturedAt }),
      ...(kind && { paymentMethod: { kind, brand } }),
    };
  };

  const malformed = (what: string) => paymentFailed(id, "provider_error", `Stripe answered with a ${what} this adapter cannot read, or one this platform did not create`, true);

  /**
   * The intent with its charge expanded and the platform's application fee read: the only way to know the refunded and fee
   * counters. `onForeign` hears of an intent that was read and carries none of this platform's metadata.
   */
  const readIntentFull = async (h: IntentHandle, updatedAt?: string, onFee?: (feeId: string) => unknown, requestIds?: string[], onForeign?: () => unknown): Promise<PaymentResult<PaymentIntentSnapshot>> => {
    if (h.chargeModel !== "direct" || !h.recipientRef) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only");
    const r = await send("GET", `/v1/payment_intents/${encodeURIComponent(h.intentRef)}`, { query: [["expand[]", "latest_charge"]], account: h.recipientRef, requestIds });
    if (!r.ok) return r.refusal;
    const meta = isObj(r.body["metadata"]) ? r.body["metadata"] : {};
    if (str(r.body["id"]) && !Object.values(META).some((k) => k in meta)) { onForeign?.(); return malformed("payment intent"); }
    // A figure that is not there is not a zero: what the Buddy is owed and who bears a loss are worked out from these.
    const charge = isObj(r.body["latest_charge"]) ? r.body["latest_charge"] : null;
    if (int(r.body["amount_received"]) === null || typeof r.body["livemode"] !== "boolean" || (!charge && r.body["latest_charge"] !== null) ||
      (charge && (int(charge["amount_refunded"]) === null || charge["application_fee"] === undefined))) return malformed("payment intent");
    let fee: FeeFacts = { collectedMinor: 0, refundedMinor: 0 };
    const feeId = charge ? str(charge["application_fee"]) : null;
    if (feeId) {
      // Application fees live on the PLATFORM's account: no Stripe-Account header.
      const f = await send("GET", `/v1/application_fees/${encodeURIComponent(feeId)}`, { requestIds });
      // "Not found" is about the fee here. The intent was found, and must not be taken for one that does not exist.
      if (!f.ok) return f.status === 404 ? paymentFailed(id, "provider_error", "the platform's fee on this charge could not be read", true) : f.refusal;
      const collectedMinor = int(f.body["amount"]), refundedMinor = int(f.body["amount_refunded"]);
      if (collectedMinor === null || refundedMinor === null) return malformed("platform fee");
      onFee?.(feeId);
      fee = { collectedMinor, refundedMinor };
    }
    // By Stripe's clock, like its events: one made after this reading is then never older than it.
    const snap = intentSnapshot(r.body, h.recipientRef, fee, updatedAt ?? r.at ?? nowIso());
    return snap ? paymentOk(id, snap) : malformed("payment intent");
  };

  const recipientSnapshot = (a: Obj, updatedAt: string): RecipientSnapshot | null => {
    const recipientRef = str(a["id"]);
    const country = str(a["country"]);
    const currency = str(a["default_currency"]);
    if (!recipientRef || !country || !currency) return null;
    const req = isObj(a["requirements"]) ? a["requirements"] : {};
    const due = Array.isArray(req["currently_due"]) ? (req["currently_due"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const pending = Array.isArray(req["pending_verification"]) ? (req["pending_verification"] as unknown[]).filter((x) => typeof x === "string") : [];
    const disabledReason = str(req["disabled_reason"]);
    const charges = a["charges_enabled"] === true;
    const payouts = a["payouts_enabled"] === true;
    const submitted = a["details_submitted"] === true;
    let onboarding: RecipientOnboardingState;
    if (disabledReason && disabledReason.startsWith("rejected.")) onboarding = "rejected";
    else if (charges && payouts && due.length === 0) onboarding = "verified";
    else if (!submitted) onboarding = "not_started";
    else if (due.length > 0) onboarding = "in_progress";
    else if (pending.length > 0) onboarding = "pending_verification";
    else onboarding = "restricted";
    const meta = isObj(a["metadata"]) ? a["metadata"] : {};
    return {
      recipientRef,
      profileId: str(meta[META.recipient]),
      country: country.toUpperCase(),
      settlementCurrency: currency.toUpperCase(),
      onboarding,
      chargesEnabled: charges,
      payoutsEnabled: payouts,
      requirementsDue: due, // Stripe's requirement CODES (e.g. "individual.id_number"): names of fields, never their values
      requirementsDeadline: isoFromUnix(req["current_deadline"]),
      disabledReason,
      livemode: a["livemode"] === true,
      updatedAt,
    };
  };

  const PAYOUT_STATE: Record<string, PayoutState> = { pending: "pending", in_transit: "in_transit", paid: "paid", failed: "failed", canceled: "canceled" };

  /** A payout Stripe made on the account's own schedule carries no reference of the platform's. */
  const payoutReference = (p: Obj): PaymentReference | null => {
    const meta = isObj(p["metadata"]) ? p["metadata"] : {};
    const kind = str(meta[META.refKind]), refId = str(meta[META.refId]);
    return p["automatic"] === true || !kind || !refId ? null : { kind, id: refId };
  };

  const payoutSnapshot = (p: Obj, recipientRef: string, updatedAt: string): PayoutSnapshot | null => {
    const payoutRef = str(p["id"]);
    const amount = int(p["amount"]);
    const currency = str(p["currency"]);
    const state = PAYOUT_STATE[String(p["status"])];
    if (!payoutRef || amount === null || !currency || !state) return null;
    return {
      payoutRef,
      kind: "payout",
      recipientRef,
      reference: payoutReference(p),
      state,
      amount: { amountMinor: amount, currency: currency.toUpperCase() },
      amountReversedMinor: 0,
      settlement: null,
      failureCode: str(p["failure_code"]),
      expectedArrivalAt: isoFromUnix(p["arrival_date"]),
      livemode: p["livemode"] === true,
      updatedAt,
    };
  };

  const REFUND_STATE: Record<string, RefundState> = { pending: "pending", requires_action: "pending", succeeded: "succeeded", failed: "failed", canceled: "canceled" };

  const refundSnapshot = (r: Obj, recipientRef: string, extra: { feeRefundedMinor: number; fullyRefunded: boolean; charge?: PaymentIntentSnapshot; reason?: RefundReason; lookedUp?: boolean }, updatedAt: string): RefundSnapshot | null => {
    const refundRef = str(r["id"]);
    const intentRef = str(r["payment_intent"]);
    const amount = int(r["amount"]);
    const currency = str(r["currency"]);
    const state = REFUND_STATE[String(r["status"])];
    if (!refundRef || !intentRef || amount === null || !currency || !state) return null;
    const meta = isObj(r["metadata"]) ? r["metadata"] : {};
    const metaReason = meta[META.refundReason] as RefundReason;
    return {
      refundRef,
      intentRef,
      recipientRef,
      requestKey: str(meta[META.refundRequest]),
      state,
      amount: { amountMinor: amount, currency: currency.toUpperCase() },
      platformFeeRefundedMinor: extra.feeRefundedMinor,
      fullyRefunded: extra.fullyRefunded, ...(extra.charge && { chargeRefundedMinor: extra.charge.amountRefundedMinor, chargeReadAt: extra.charge.updatedAt }),
      reason: extra.reason ?? (REFUND_REASONS.includes(metaReason) ? metaReason : "support_decision"),
      livemode: r["livemode"] === true,
      updatedAt, ...(extra.lookedUp && (state === "failed" || state === "canceled") && { lookedUp: true as const }),
    };
  };

  const DISPUTE_STATE: Record<string, DisputeState> = {
    appeal_needs_response: "needs_response", appeal_under_review: "under_review",
    warning_needs_response: "needs_response", needs_response: "needs_response",
    warning_under_review: "under_review", under_review: "under_review",
    won: "won", warning_closed: "won", lost: "lost",
  };

  const disputeSnapshot = (d: Obj, recipientRef: string | null, updatedAt: string): DisputeSnapshot | null => {
    const disputeRef = str(d["id"]);
    const intentRef = str(d["payment_intent"]);
    const amount = disputeAmount(d["amount"]);
    const currency = currencyOf(d);
    const status = str(d["status"]);
    const state = status && Object.hasOwn(DISPUTE_STATE, status) ? DISPUTE_STATE[status] : null;
    if (!disputeRef || !intentRef || !amount || !currency || !isCurrencyCode(currency) || !state) return null;
    return {
      disputeRef, intentRef, recipientRef, state,
      amount: { amountMinor: amount, currency },
      reasonCode: safeCode(d["reason"]) ?? "unknown",
      livemode: d["livemode"] === true,
      updatedAt,
    };
  };

  /** What such a dispute does say. Only for one that names itself and a charge of this platform's. */
  const unreadableDispute = (d: Obj, disputeRef: string, intentRef: string, recipientRef: string | null, updatedAt: string): UnreadableDispute => ({
    unreadable: true, disputeRef, intentRef, recipientRef, state: typeof d["status"] === "string" && Object.hasOwn(DISPUTE_STATE, d["status"]) ? DISPUTE_STATE[d["status"]] ?? null : null,
    amountMinor: disputeAmount(d["amount"]), currency: currencyOf(d), livemode: d["livemode"] === true, updatedAt,
  });

  /** A dispute's intent, from the charge it names where the dispute leaves it out. Null: that charge was made without one, so it is not this adapter's. */
  const disputedIntent = async (d: Obj, account: string, requestIds?: string[]): Promise<{ readonly intentRef: string | null } | PaymentRefusal> => {
    const named = str(d["payment_intent"]), charge = str(d["charge"]);
    if (named) return { intentRef: named };
    if (!charge) return malformed("dispute");
    const c: Call = await send("GET", `/v1/charges/${encodeURIComponent(charge)}`, { account, ...(requestIds && { requestIds }) });
    if (!c.ok) return paymentFailed(id, "provider_error", `the disputed charge could not be read (${c.refusal.status}: ${c.refusal.reason})`, true);
    if (c.body["id"] !== charge) return malformed("charge");
    if (c.body["payment_intent"] === null) return { intentRef: null };
    const intentRef = str(c.body["payment_intent"]);
    return intentRef ? { intentRef } : malformed("charge");
  };

  const marketOf = (country: string): string | null => STRIPE_DOCUMENTED_MARKETS[country] ?? null;

  /** A card error on confirm carries the intent: the decline is answered WITH its snapshot. */
  const declinedFrom = (call: Extract<Call, { ok: false }>, recipientRef: string): PaymentResult<PaymentIntentSnapshot> | null => {
    if (safeCode(call.error?.["type"]) !== "card_error") return null;
    const pi = isObj(call.error?.["payment_intent"]) ? (call.error?.["payment_intent"] as Obj) : null;
    const snap = pi ? intentSnapshot(pi, recipientRef, null, nowIso()) : null;
    const reason = declineReasonOf(call.error?.["decline_code"] ?? call.error?.["code"]);
    return paymentDeclined<PaymentIntentSnapshot>(id, reason, `Stripe declined the payment (${reason})`, snap);
  };

  const provider: PaymentProvider = {
    id,

    capabilities: () => STRIPE_CAPABILITIES,

    marketSupport(query: MarketQuery): MarketSupport {
      const cur = marketOf(query.recipientCountry);
      if (!cur) return unsupportedMarket(id, query, "country_not_supported");
      const presentment = query.presentmentCurrency ?? null;
      const presentmentOk = presentment === null ? null : presentment === cur;
      return {
        provider: id,
        recipientCountry: query.recipientCountry,
        supported: presentmentOk !== false,
        chargeModels: presentmentOk === false ? [] : ["direct"],
        settlementCurrencies: presentmentOk === false ? [] : [cur],
        presentmentCurrencySupported: presentmentOk,
        reason: presentmentOk === false ? "currency_not_supported" : "supported",
      };
    },

    async createPaymentIntent(req: CreatePaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>> {
      if (req.chargeModel !== "direct" || !req.recipientRef) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only (OD-PAY-2)");
      const cur = req.recipientCountry ? marketOf(req.recipientCountry) : null;
      if (!cur) return paymentUnavailable(id, "unsupported_market", `recipients in ${req.recipientCountry ?? "?"} are not served by this adapter`);
      if (cur !== req.amount.currency) return paymentUnavailable(id, "unsupported_currency", `${req.amount.currency} is not charged for a recipient in ${req.recipientCountry}`);
      const fee = platformFeeTotalMinor(req.platformFee);
      const form: Array<[string, string]> = [
        ["amount", String(req.amount.amountMinor)],
        ["currency", req.amount.currency.toLowerCase()],
        ["capture_method", req.capture === "manual" ? "manual" : "automatic"],
        ["automatic_payment_methods[enabled]", "true"],
      ];
      if (fee > 0) form.push(["application_fee_amount", String(fee)]);
      form.push(
        [`metadata[${META.refKind}]`, req.reference.kind],
        [`metadata[${META.refId}]`, req.reference.id],
        [`metadata[${META.service}]`, String(req.components.serviceMinor)],
        [`metadata[${META.payerFee}]`, String(req.components.payerFeeMinor)],
        [`metadata[${META.tip}]`, String(req.components.tipMinor)],
        [`metadata[${META.tax}]`, String(req.components.taxMinor)],
        [`metadata[${META.commission}]`, String(req.platformFee.commissionMinor)],
        [`metadata[${META.platformPayerFee}]`, String(req.platformFee.payerFeeMinor)],
        [`metadata[${META.platformTax}]`, String(req.platformFee.taxMinor)],
      );
      // The payer's profile id is NOT sent: the booking reference is the only subject Stripe holds.
      const r = await send("POST", "/v1/payment_intents", { form, account: req.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      const snap = intentSnapshot(r.body, req.recipientRef, { collectedMinor: 0, refundedMinor: 0 }, nowIso());
      return snap ? paymentOk(id, snap) : malformed("payment intent");
    },

    async confirmPaymentIntent(req: ConfirmPaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>> {
      if (req.intent.chargeModel !== "direct" || !req.intent.recipientRef) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only");
      const recipientRef = req.intent.recipientRef;
      const form: Array<[string, string]> = [];
      if (req.paymentMethodRef) form.push(["payment_method", req.paymentMethodRef]);
      if (req.returnUrl) form.push(["return_url", req.returnUrl]);
      const r = await send("POST", `/v1/payment_intents/${encodeURIComponent(req.intent.intentRef)}/confirm`, { form, account: recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return declinedFrom(r, recipientRef) ?? r.refusal;
      const snap = intentSnapshot(r.body, recipientRef, null, nowIso());
      if (!snap) return malformed("payment intent");
      if (snap.state === "requires_action") {
        const next = isObj(r.body["next_action"]) ? r.body["next_action"] : {};
        const redirect = isObj(next["redirect_to_url"]) ? str(next["redirect_to_url"]["url"]) : null;
        return paymentRequiresAction(id, "payer_authentication_required", "the payer must authenticate this payment",
          { kind: "payer_authentication", clientSecret: snap.clientSecret ?? "", redirectUrl: redirect }, snap);
      }
      if (snap.state === "requires_payment_method") {
        const err = isObj(r.body["last_payment_error"]) ? r.body["last_payment_error"] : {};
        const reason = declineReasonOf(err["decline_code"] ?? err["code"]);
        return paymentDeclined(id, reason, `Stripe declined the payment (${reason})`, snap);
      }
      // succeeded / processing / requires_capture: read the counters back.
      return readIntentFull(req.intent);
    },

    async capturePaymentIntent(req: CapturePaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>> {
      const before = await readIntentFull(req.intent);
      if (before.status !== "ok") return before;
      const cap = resolveCapture(before.value, req);
      const form: Array<[string, string]> = [["amount_to_capture", String(cap.amountMinor)]];
      const fee = platformFeeTotalMinor(cap.platformFee);
      if (fee > 0) form.push(["application_fee_amount", String(fee)]);
      const r = await send("POST", `/v1/payment_intents/${encodeURIComponent(req.intent.intentRef)}/capture`, { form, account: req.intent.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      return readIntentFull(req.intent);
    },

    async cancelPaymentIntent(req: CancelPaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>> {
      if (req.intent.chargeModel !== "direct" || !req.intent.recipientRef) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only");
      // Stripe's reasons: duplicate, fraudulent, requested_by_customer, abandoned. A reason with no honest match is not sent.
      const stripeReason = req.reason === "abandoned" ? "abandoned" : req.reason === "duplicate" ? "duplicate" : req.reason === "requested_by_payer" ? "requested_by_customer" : null;
      const form: Array<[string, string]> = stripeReason ? [["cancellation_reason", stripeReason]] : [];
      const r = await send("POST", `/v1/payment_intents/${encodeURIComponent(req.intent.intentRef)}/cancel`, { form, account: req.intent.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      const snap = intentSnapshot(r.body, req.intent.recipientRef, { collectedMinor: 0, refundedMinor: 0 }, nowIso());
      return snap ? paymentOk(id, snap) : malformed("payment intent");
    },

    getPaymentIntent: (h: IntentHandle) => readIntentFull(h),

    async refundPayment(req: RefundPaymentRequest): Promise<PaymentResult<RefundSnapshot>> {
      const before = await readIntentFull(req.intent);
      if (before.status !== "ok") return paymentNotSent(before.status === "failed" || before.status === "unavailable" ? before : malformed("payment intent"));
      const form: Array<[string, string]> = [["payment_intent", req.intent.intentRef]];
      if (req.amountMinor !== "full") form.push(["amount", String(req.amountMinor)]);
      // STATED every time (docs: "Application fees aren't automatically refunded").
      form.push(["refund_application_fee", req.refundPlatformFee ? "true" : "false"]);
      if (req.reason === "duplicate") form.push(["reason", "duplicate"]);
      form.push([`metadata[${META.refundReason}]`, req.reason], [`metadata[${META.refundRequest}]`, req.idempotencyKey]);
      // Stripe answers a repeated key only for a day. A charge with money already gone back may hold THIS refund: look before asking.
      let made: Obj | null = null, byHand = false;
      let lookedAt = isoFromUnix(Math.floor(nowMs() / 1000));
      // Stripe v1 can forget keys after 24 hours. Use the release's conservative
      // 23-hour send window, measured from the first send, never from a retry's write.
      // An old or uncertain clock allows lookup only, even for a stale charge read.
      const lookupOnly = () => {
        if (req.lookupOnly) return true;
        if (req.firstSentAt === undefined) return false;
        const age = nowMs() - Date.parse(req.firstSentAt);
        return !(age >= 0 && age < 23 * 3_600_000);
      };
      if (before.value.amountRefundedMinor > 0 || req.firstSentAt !== undefined || lookupOnly()) {
        const list = await send("GET", "/v1/refunds", { query: [["payment_intent", req.intent.intentRef], ["limit", "100"]], account: req.intent.recipientRef });
        if (!list.ok) return paymentNotSent(list.refusal); lookedAt = list.at ?? lookedAt;
        const listed = refundList(list.body);
        if (!listed) return paymentNotSent(malformed("list of refunds"));
        const keyOf = (x: Obj) => (isObj(x["metadata"]) ? str(x["metadata"][META.refundRequest]) : null);
        made = listed.find((x) => keyOf(x) === req.idempotencyKey) ?? null;
        // Money that went back without a request of ours, since this one was asked for, may have been given in its place.
        // Five minutes are allowed for clocks once it was sent: rab_settle_refund (4392) allows the same.
        const asked = req.askedAt ?? req.firstSentAt, since = asked === undefined ? null : Math.floor(Date.parse(asked) / 1000) - (req.firstSentAt === undefined ? 0 : 300);
        byHand = since !== null && listed.some((x) => keyOf(x) === null && x["status"] !== "failed" && x["status"] !== "canceled" && !(Number(x["created"]) < since));
        if (!made && list.body["has_more"] === true) return paymentFailed(id, "provider_error", "this charge has more refunds than can be searched for the original request");
        if (made && req.amountMinor !== "full" && int(made["amount"]) !== req.amountMinor) return paymentFailed(id, "idempotency_conflict", "this request already made a refund of another amount");
      }
      if (!made && byHand) {
        const refused = paymentUnavailable(id, "provider_unreachable", "this charge was refunded by hand since this refund was asked for, and only Finance can say whether that was in its place", true);
        return req.firstSentAt === undefined ? paymentNotSent(refused) : refused;
      }
      const whole = before.value.amountCapturedMinor, back = before.value.amountRefundedMinor;
      if (!made && back + (req.amountMinor === "full" ? whole - back : req.amountMinor) > (req.chargeRefundedAtMostMinor ?? Infinity)) {
        const refused = paymentUnavailable(id, "provider_unreachable", "more went back on this charge than is recorded yet, and the payer was paid the rest another way", true);
        return req.firstSentAt === undefined ? paymentNotSent(refused) : refused;
      }
      // Repeat the check after I/O, immediately before a possible write.
      if (!made && lookupOnly()) return paymentUnavailable(id, "provider_unreachable", "no refund was made for this request, and it may no longer be sent", true);
      const r: Call = made ? { ok: true, body: made } : await send("POST", "/v1/refunds", { form, account: req.intent.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      // The fee refunded by THIS refund is what the platform's application fee says now, less what it said before.
      // The refund is made by now: why this read failed says nothing about it, and must not read as its refusal.
      const after = await readIntentFull(req.intent);
      if (after.status !== "ok") return paymentUnavailable(id, "provider_unreachable", `the refund was made, and its charge could not be read again (${after.status}: ${after.reason})`, true);
      const snap = refundSnapshot(r.body, req.intent.recipientRef as string, {
        feeRefundedMinor: Math.max(0, after.value.platformFeeRefundedMinor - before.value.platformFeeRefundedMinor),
        fullyRefunded: after.value.amountCapturedMinor > 0 && after.value.amountRefundedMinor >= after.value.amountCapturedMinor, charge: after.value,
        reason: req.reason, lookedUp: made !== null,
        // The time Stripe said this: when it made the refund, or when the refund was looked up, in whole seconds like its
        // events. A later time would make an event sent while the charge was read again look old, and an earlier one would
        // let an event from before the look-up replace what was found.
      }, (made ? lookedAt : isoFromUnix(r.body["created"])) ?? nowIso());
      return snap ? paymentOk(id, snap) : malformed("refund");
    },

    async findRefund(req: FindRefundRequest): Promise<PaymentResult<RefundSearch>> {
      const { intent: h } = req, account = h.recipientRef;
      if (h.chargeModel !== "direct" || !account) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only");
      // In whole seconds and by Stripe's clock, like its events: one made after this reading is then never older than it.
      let at = isoFromUnix(Math.floor(nowMs() / 1000)) ?? nowIso();
      const requestIds: string[] = [], listed: Obj[] = [];
      let complete = false;
      // Stripe lists the refunds of ONE charge, newest first, a hundred at a time.
      for (let page = 0, after: string | null = null; page < REFUND_PAGES && !complete; page++) {
        const list: Call = await send("GET", "/v1/refunds", { query: [["payment_intent", h.intentRef], ["limit", "100"], ...(after ? [["starting_after", after] as [string, string]] : [])], account, requestIds });
        if (!list.ok) return list.refusal; if (page === 0) at = list.at ?? at;
        const data = refundList(list.body);
        if (!data) return malformed("list of refunds");
        listed.push(...data);
        complete = list.body["has_more"] === false;
        after = str(data.at(-1)?.["id"]);
        if (!complete && !after) return malformed("list of refunds");
      }
      const read = await readIntentFull(h, at, undefined, requestIds);
      if (read.status !== "ok") return read.status === "failed" || read.status === "unavailable" ? read : malformed("payment intent");
      const whole = { feeRefundedMinor: 0, fullyRefunded: read.value.amountCapturedMinor > 0 && read.value.amountRefundedMinor >= read.value.amountCapturedMinor, charge: read.value, lookedUp: true };
      const refunds = listed.map((r) => refundSnapshot(r, account, whole, at));
      if (!refunds.every((r): r is RefundSnapshot => r !== null && r.intentRef === h.intentRef)) return malformed("refund");
      const madeAt = new Map(listed.map((r) => [str(r["id"]), isoFromUnix(r["created"])]));
      if ([...madeAt.values()].some((at) => at === null)) return malformed("refund");
      const asked = refunds.filter((r) => r.requestKey === req.requestKey);
      return paymentOk(id, {
        intent: read.value,
        refund: (asked.length === 1 ? asked[0] : asked.length === 0 && req.refundRef ? refunds.find((r) => r.refundRef === req.refundRef) : null) ?? null,
        seen: refunds.map(({ refundRef, state, amount, requestKey }) => ({ refundRef, state, amount, requestKey: requestKey ?? null, createdAt: madeAt.get(refundRef) as string })),
        complete, requestIds, checkedAt: at,
      });
    },

    async findDispute(req: FindDisputeRequest): Promise<PaymentResult<DisputeReading>> {
      const { intent: h } = req, account = h.recipientRef;
      if (h.chargeModel !== "direct" || !account) return paymentUnavailable(id, "charge_model_not_supported", "this adapter implements direct charges only");
      const askedAt = isoFromUnix(Math.floor(nowMs() / 1000)) ?? nowIso(), requestIds: string[] = [];
      const r: Call = await send("GET", `/v1/disputes/${encodeURIComponent(req.disputeRef)}`, { account, requestIds });
      if (!r.ok) return r.refusal; const at = r.at ?? askedAt; // in whole seconds and by Stripe's clock, as in findRefund
      const about = await disputedIntent(r.body, account, requestIds);
      if (!("intentRef" in about)) return about;
      const dispute = disputeSnapshot({ ...r.body, payment_intent: about.intentRef ?? "" }, account, at);
      if (!about.intentRef) return paymentFailed(id, "not_found", "this dispute is about another payment");
      if (!dispute || typeof r.body["livemode"] !== "boolean") return malformed("dispute");
      if (dispute.intentRef !== h.intentRef) return paymentFailed(id, "not_found", "this dispute is about another payment");
      const read = await readIntentFull(h, at, undefined, requestIds);
      if (read.status !== "ok") return read.status === "failed" || read.status === "unavailable" ? read : malformed("payment intent");
      return paymentOk(id, { dispute, intent: read.value, requestIds, checkedAt: at });
    },

    async returnPlatformFee(req: ReturnPlatformFeeRequest): Promise<PaymentResult<PaymentIntentSnapshot>> {
      const refused = validateReturnPlatformFee(id, req);
      if (refused) return refused;
      const feeIds: string[] = [];
      const before = await readIntentFull(req.intent, undefined, (f) => feeIds.push(f));
      if (before.status !== "ok") return before;
      const invalid = validateFeeReturnAgainstIntent(id, before.value, req);
      if (invalid) return invalid;
      const returned = before.value.platformFeeRefundedMinor, missing = req.totalReturnedMinor - returned;
      if (missing <= 0 || !feeIds[0]) return before;
      // The key names the step as well as the request: two workers that read the same total ask for ONE step, and a later
      // step after the total moved is a new one. Once a step has landed the read above sees it, however old its key is.
      const r = await send("POST", `/v1/application_fees/${encodeURIComponent(feeIds[0])}/refunds`, {
        form: [["amount", String(missing)], [`metadata[${META.refundRequest}]`, req.idempotencyKey]],
        idempotencyKey: `${req.idempotencyKey}:${returned}`, // application fees live on the PLATFORM's account: no Stripe-Account header
      });
      return r.ok ? readIntentFull(req.intent) : r.refusal;
    },

    async createRecipient(req: CreateRecipientRequest): Promise<PaymentResult<RecipientSnapshot>> {
      const config = connectAccountConfiguration(env);
      if (!config) return paymentUnavailable(id, "capability_not_supported", CONFIGURATION_UNSET_DETAIL);
      const cur = marketOf(req.country);
      if (!cur) return paymentUnavailable(id, "unsupported_market", `recipients in ${req.country} are not served by this adapter (stripe.com/global)`);
      if (cur !== req.settlementCurrency) return paymentUnavailable(id, "unsupported_currency", `a recipient in ${req.country} is settled in ${cur} by this adapter`);
      const c = STRIPE_CONNECT_ACCOUNT_CONFIGURATIONS[config];
      const form: Array<[string, string]> = [
        ["country", req.country],
        ["default_currency", req.settlementCurrency.toLowerCase()],
        ["business_type", req.entityType],
        ["controller[fees][payer]", c.feesPayer],
        ["controller[losses][payments]", c.lossesPayments],
        ["controller[stripe_dashboard][type]", c.dashboard],
        ["capabilities[card_payments][requested]", "true"],
        ["capabilities[transfers][requested]", "true"],
        // The platform's opaque reference for the recipient (a payment PARTY id on this platform): no name, no email.
        [`metadata[${META.recipient}]`, req.profileId],
      ];
      const r = await send("POST", "/v1/accounts", { form, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      const snap = recipientSnapshot(r.body, nowIso());
      if (!snap) return malformed("account");
      if (snap.onboarding === "verified") return paymentOk(id, snap);
      return paymentRequiresAction(id, "recipient_onboarding_required", "the recipient must complete Stripe's hosted onboarding",
        { kind: "recipient_onboarding", url: null, requirementsDue: [...snap.requirementsDue] }, snap);
    },

    async createRecipientOnboardingLink(req: RecipientOnboardingLinkRequest): Promise<PaymentResult<RecipientOnboardingLink>> {
      if (!connectAccountConfiguration(env)) return paymentUnavailable(id, "capability_not_supported", CONFIGURATION_UNSET_DETAIL);
      const form: Array<[string, string]> = [
        ["account", req.recipientRef],
        ["refresh_url", req.refreshUrl],
        ["return_url", req.returnUrl],
        ["type", "account_onboarding"],
      ];
      const r = await send("POST", "/v1/account_links", { form, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      const url = str(r.body["url"]);
      const expiresAt = isoFromUnix(r.body["expires_at"]);
      if (!url || !expiresAt) return malformed("account link");
      return paymentOk(id, { recipientRef: req.recipientRef, url, expiresAt });
    },

    async validateRecipient(recipientRef: string): Promise<PaymentResult<RecipientSnapshot>> {
      const r = await send("GET", `/v1/accounts/${encodeURIComponent(recipientRef)}`);
      if (!r.ok) return r.refusal;
      const snap = recipientSnapshot(r.body, nowIso());
      if (!snap) return malformed("account");
      if (snap.onboarding === "rejected") return paymentDeclined(id, "recipient_rejected", "Stripe rejected this connected account", snap);
      if (snap.onboarding === "verified") return paymentOk(id, snap);
      if (snap.onboarding === "pending_verification") {
        return paymentRequiresAction(id, "recipient_verification_pending", "everything due is submitted; Stripe is still verifying",
          { kind: "recipient_onboarding", url: null, requirementsDue: [] }, snap);
      }
      return paymentRequiresAction(id, "recipient_onboarding_required", "the recipient has requirements outstanding with Stripe",
        { kind: "recipient_onboarding", url: null, requirementsDue: [...snap.requirementsDue] }, snap);
    },

    async requestPayout(req: RequestPayoutRequest): Promise<PaymentResult<PayoutSnapshot>> {
      if (req.kind !== "payout") return paymentUnavailable(id, "capability_not_supported", "transfers are not used with direct charges and are not implemented");
      const form: Array<[string, string]> = [
        ["amount", String(req.amount.amountMinor)],
        ["currency", req.amount.currency.toLowerCase()],
        [`metadata[${META.refKind}]`, req.reference.kind],
        [`metadata[${META.refId}]`, req.reference.id],
      ];
      const r = await send("POST", "/v1/payouts", { form, account: req.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) {
        const code = safeCode(r.error?.["code"]);
        if (code === "balance_insufficient") return paymentDeclined<PayoutSnapshot>(id, "insufficient_balance", "the connected account's available balance does not cover this payout");
        if (code === "payouts_not_allowed") return paymentDeclined<PayoutSnapshot>(id, "recipient_not_eligible", "Stripe does not allow payouts for this account yet");
        return r.refusal;
      }
      const snap = payoutSnapshot(r.body, req.recipientRef, nowIso());
      return snap ? paymentOk(id, snap) : malformed("payout");
    },

    async getPayoutStatus(h: PayoutHandle): Promise<PaymentResult<PayoutSnapshot>> {
      if (h.kind !== "payout") return paymentUnavailable(id, "capability_not_supported", "transfers are not implemented");
      const r = await send("GET", `/v1/payouts/${encodeURIComponent(h.payoutRef)}`, { account: h.recipientRef });
      if (!r.ok) return r.refusal;
      const snap = payoutSnapshot(r.body, h.recipientRef, nowIso());
      return snap ? paymentOk(id, snap) : malformed("payout");
    },

    async findPayout(req: FindPayoutRequest): Promise<PaymentResult<PayoutSearch>> {
      const askedAt = isoFromUnix(Math.floor(nowMs() / 1000)) ?? nowIso();
      const requestIds: string[] = [], listed: Obj[] = [];
      // The account first: an empty list proves something only about an account Stripe knows by this id.
      const held = await send("GET", `/v1/accounts/${encodeURIComponent(req.recipientRef)}`, { requestIds });
      // Stripe also answers 403 for an account that the platform has no access to, or has none any more (account_invalid).
      if (!held.ok) return held.status === 403 ? paymentFailed(id, "not_found", "Stripe does not let this key read that account") : held.refusal;
      if (held.body["id"] !== req.recipientRef) return malformed("account");
      // In whole seconds and by Stripe's clock, like its events: one made after this reading is then never older than it.
      const at = held.at ?? askedAt;
      const from: Array<[string, string]> = req.since === null ? [] : [["created[gte]", String(Math.floor(Date.parse(req.since) / 1000))]];
      let complete = false;
      // Every state: Stripe cannot filter by metadata, and the states it documents for `status` leave out `in_transit`.
      for (let page = 0, after: string | null = null; page < PAYOUT_PAGES && !complete; page++) {
        const list: Call = await send("GET", "/v1/payouts", { query: [...from, ["limit", "100"], ...(after ? [["starting_after", after] as [string, string]] : [])], account: req.recipientRef, requestIds });
        if (!list.ok) return list.refusal;
        const data = Array.isArray(list.body["data"]) && (list.body["data"] as unknown[]).every(isObj) ? (list.body["data"] as Obj[]) : null;
        // Stated, not assumed: a list that does not say whether it ended has not been read to its end.
        if (!data || typeof list.body["has_more"] !== "boolean") return malformed("list of payouts");
        listed.push(...data);
        complete = list.body["has_more"] === false;
        after = str(data.at(-1)?.["id"]);
        if (!complete && !after) return malformed("list of payouts");
      }
      const seen = listed.map((p): SeenPayout | null => {
        const payoutRef = str(p["id"]), state = PAYOUT_STATE[String(p["status"])], amount = p["amount"], currency = str(p["currency"]);
        // Below zero, Stripe took money from the recipient's bank to cover a debt. It is never a payout of the platform's.
        if (!payoutRef || !state || !currency || typeof amount !== "number" || !Number.isSafeInteger(amount)) return null;
        return { payoutRef, state, amountMinor: amount, currency: currency.toUpperCase(), reference: payoutReference(p) };
      });
      const { reference } = req;
      const matches = listed.filter((_, i) => reference !== null && seen[i]?.reference?.kind === reference.kind && seen[i]?.reference?.id === reference.id)
        .map((p) => payoutSnapshot(p, req.recipientRef, at));
      if (!seen.every((p): p is SeenPayout => p !== null) || !matches.every((p): p is PayoutSnapshot => p !== null)) return malformed("payout");
      // Only a test key gets this far (secretKey), so what it read is test data.
      return paymentOk(id, { recipientRef: req.recipientRef, matches, seen, complete, livemode: false, requestIds, checkedAt: at });
    },

    async reverseOrHoldPayout(req: ReverseOrHoldPayoutRequest): Promise<PaymentResult<PayoutSnapshot>> {
      if (req.action !== "reverse") {
        return paymentUnavailable(id, "capability_not_supported", "Stripe has no hold on a payout: Portava holds one by not requesting it (bookingPayments/payouts.ts)");
      }
      if (req.payout.kind !== "payout") return paymentUnavailable(id, "capability_not_supported", "transfers are not implemented");
      // A pending payout is cancelled whole (Stripe: only a `pending` payout can be cancelled).
      const r = await send("POST", `/v1/payouts/${encodeURIComponent(req.payout.payoutRef)}/cancel`, { account: req.payout.recipientRef, idempotencyKey: req.idempotencyKey });
      if (!r.ok) return r.refusal;
      const snap = payoutSnapshot(r.body, req.payout.recipientRef, nowIso());
      return snap ? paymentOk(id, snap) : malformed("payout");
    },

    async verifyAndParseWebhook(delivery: WebhookDelivery): Promise<PaymentResult<PaymentWebhookEvent>> {
      const secret = env[delivery.endpoint === "connect" ? PAYMENT_CONNECT_WEBHOOK_SECRET_ENV.stripe : PAYMENT_WEBHOOK_SECRET_ENV.stripe];
      // 1. the signature over the RAW body, with THIS endpoint's secret
      const bad = verifyPaymentWebhookSignature({ provider: id, delivery, headerName: "stripe-signature", secret, nowMs: nowMs() });
      if (bad) return bad;
      // 2. parse
      let event: unknown;
      try {
        event = JSON.parse(delivery.rawBody);
      } catch {
        return paymentFailed(id, "webhook_malformed", "the verified body is not JSON");
      }
      if (!isObj(event) || !str(event["id"]) || !str(event["type"]) || typeof event["created"] !== "number" || !isObj(event["data"]) || !isObj((event["data"] as Obj)["object"])) {
        return paymentFailed(id, "webhook_malformed", "the verified body is not a Stripe event");
      }
      // 3. mode: a live event is refused in this TEST-MODE adapter (and by the shared rule)
      if (event["livemode"] === true || webhookLivemodeRefused(event["livemode"], env)) {
        return paymentUnavailable(id, "livemode_not_allowed", "a live-mode event reached a test-mode adapter; refused");
      }
      // 4. normalise
      const type = event["type"] as string;
      const object = (event["data"] as Obj)["object"] as Obj;
      const accountRef = str(event["account"]);
      const occurredAt = isoFromUnix(event["created"]) as string;
      const base = { provider: id, providerEventId: event["id"] as string, endpoint: delivery.endpoint, providerEventType: type, livemode: false, occurredAt, accountRef };
      const done = (body: PaymentWebhookBody): PaymentResult<PaymentWebhookEvent> => paymentOk(id, { ...base, body });

      /**
       * The event's intent as it is now; `ours: null` when Stripe has no such intent, or this platform did not make it. A read
       * that failed for any other reason is an answer Stripe sends the event again for: to call it "ignored" would mark the
       * event done and lose the capture, refund or fee it was about.
       */
      const reread = async (ref: string, account: string): Promise<{ readonly ours: PaymentIntentSnapshot | null } | PaymentRefusal> => {
        let foreign = false;
        const read = await readIntentFull({ intentRef: ref, chargeModel: "direct", recipientRef: account }, occurredAt, undefined, undefined, () => { foreign = true; });
        if (read.status === "ok") return { ours: read.value };
        if (foreign || (read.status === "failed" && read.reason === "not_found")) return { ours: null };
        return paymentFailed(id, "provider_error", `the intent could not be read again (${read.status}: ${read.reason})`, true);
      };

      // Intents and charges: the event's object lacks the refunded and fee counters, so the intent is RE-READ
      // (providerRegistry.ts checklist item 7), stamped with the event's own time.
      let intentRef = type.startsWith("payment_intent.") ? str(object["id"]) : type.startsWith("charge.") && !type.startsWith("charge.dispute.") && type !== "charge.refund.updated" ? str(object["payment_intent"]) : null;
      let chargedOn = accountRef;
      if (type === "application_fee.refunded") {
        // On the PLATFORM endpoint: the fee names its charge and the account it was taken from.
        const charge = str(object["charge"]);
        chargedOn = str(object["account"]);
        if (!charge || !chargedOn) return done({ kind: "ignored" });
        const c = await send("GET", `/v1/charges/${encodeURIComponent(charge)}`, { account: chargedOn });
        if (!c.ok) return c.status === 404 ? done({ kind: "ignored" }) : paymentFailed(id, "provider_error", `the fee's charge could not be read (${c.refusal.status}: ${c.refusal.reason})`, true);
        intentRef = str(c.body["payment_intent"]);
        if (!intentRef) return done({ kind: "ignored" }); // a charge made without an intent: not one of this adapter's
      }
      if (intentRef) {
        if (!chargedOn) return done({ kind: "ignored" }); // a platform-account charge: not one this direct-charge adapter makes
        const read = await reread(intentRef, chargedOn);
        return "ours" in read ? done(read.ours ? { kind: "payment_intent", intent: read.ours } : { kind: "ignored" }) : read;
      }
      if (type.startsWith("refund.") || type === "charge.refund.updated") {
        if (!accountRef) return done({ kind: "ignored" });
        const piRef = str(object["payment_intent"]);
        let fully = false;
        if (piRef) {
          const read = await reread(piRef, accountRef);
          if (!("ours" in read)) return read;
          if (read.ours) fully = read.ours.amountCapturedMinor > 0 && read.ours.amountRefundedMinor >= read.ours.amountCapturedMinor;
        }
        // The fee a single refund returned is not on the refund object; the MONEY is booked from the intent's counters.
        const snap = refundSnapshot(object, accountRef, { feeRefundedMinor: 0, fullyRefunded: fully }, occurredAt);
        return done(snap ? { kind: "refund", refund: snap } : { kind: "ignored" });
      }
      if (type === "account.updated") {
        const snap = recipientSnapshot(object, occurredAt);
        return done(snap ? { kind: "recipient", recipient: snap } : { kind: "ignored" });
      }
      if (type.startsWith("payout.")) {
        if (!accountRef) return done({ kind: "ignored" }); // the platform's own payouts are not a recipient's
        const snap = payoutSnapshot(object, accountRef, occurredAt);
        return done(snap ? { kind: "payout", payout: snap } : { kind: "ignored" });
      }
      if (type.startsWith("charge.dispute.")) {
        // Never "ignored" for what cannot be read: the event would be done with, and a loss it was about never booked.
        const disputeRef = str(object["id"]);
        if (!accountRef && !str(object["payment_intent"])) return done({ kind: "ignored" }); // a platform-account charge, as above
        const about = await disputedIntent(object, accountRef ?? "");
        if (!("intentRef" in about)) return about;
        if (!about.intentRef) return done({ kind: "ignored" }); // a charge made without an intent: not one of this adapter's
        if (!disputeRef) return malformed("dispute");
        const snap = disputeSnapshot({ ...object, payment_intent: about.intentRef }, accountRef, occurredAt);
        if (snap) return done({ kind: "dispute", dispute: snap });
        // A missing amount cannot be posted as a zero loss. Recover the facts
        // only for this report, without attaching a later state to its timestamp.
        const ref = disputeRef, intent = about.intentRef;
        if (ref && intent && object["status"] === "lost" && accountRef && delivery.endpoint === "connect" && object["livemode"] === false) {
          const read = await send("GET", `/v1/disputes/${encodeURIComponent(ref)}`, { account: accountRef });
          const fresh = read.ok && read.body["livemode"] === false ? disputeSnapshot(read.body, accountRef, occurredAt) : null;
          if (fresh && fresh.disputeRef === ref && fresh.intentRef === intent && fresh.state === "lost") {
            return done({ kind: "dispute", dispute: fresh });
          }
        }
        return done({ kind: "dispute_unreadable", dispute: unreadableDispute(object, disputeRef, about.intentRef, accountRef, occurredAt) });
      }
      return done({ kind: "ignored" });
    },
  };
  return Object.freeze(provider);
}

/** A provider CODE as it may be logged: lowercase token characters only, bounded. */
function safeCode(v: unknown): string | null {
  return typeof v === "string" && /^[a-z0-9_.]{1,64}$/.test(v) ? v : null;
}
