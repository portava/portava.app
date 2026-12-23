/**
 * PaymentProvider — the one provider-agnostic contract between Portava and
 * whatever charges, refunds, onboards and pays out.
 *
 * `09_Payment_Architecture.md` §9 named a six-operation payout interface and
 * §11 recorded that no processor was chosen. The owner has since ruled
 * (2026-10-04, "Payments and creator economy"); this contract is built to those
 * rulings and to nothing more:
 *
 *   • "Use Stripe Connect in test mode as the first integration, behind a
 *     payment-provider interface. Don't treat Stripe as worldwide coverage."
 *       → nothing in any signature below names a processor; every provider
 *         answers `capabilities()` and a per-country `marketSupport()`, and an
 *         unsupported market is an `unavailable` answer, never a guess.
 *   • "Make the service provider the seller for their service and, where
 *     supported, use a direct-charge model."
 *       → `chargeModel: "direct"` charges ON THE RECIPIENT'S ACCOUNT with a
 *         SEPARATE platform fee amount (`platformFee`). A provider or market
 *         that cannot do that says so in its capability flags, and
 *         `selectChargeModel` REFUSES by default rather than quietly falling
 *         back to a model in which the platform is the seller.
 *   • "10% platform commission on the pre-tax service price … no platform
 *     commission on tips … keep them configurable by product and market."
 *       → the contract carries NO rate. The caller states the fee as amounts;
 *         the contract only enforces the two structural facts the ruling makes
 *         rate-independent: commission is bounded by the pre-tax SERVICE
 *         component, and there is no field through which a tip could carry one.
 *         The bound holds at capture too: a PARTIAL capture's fee is held to
 *         the original fee scaled to the captured share of the service
 *         (`validateCapturePaymentIntent`), so capturing part of a charge
 *         cannot take commission the whole charge did not allow.
 *   • "Store the original transaction currency and amount, plus any conversion
 *     details; don't assume one currency or payout method works globally."
 *       → every snapshot carries the ORIGINAL `amount` (integer minor units +
 *         ISO 4217) and, once the provider reports it, a `SettlementDetails`
 *         with the settled amount and the rate actually applied, its source and
 *         its timestamp (`09` §8: a settlement rate is not a display rate).
 *   • "Add a tax-provider interface and configure each launch country before
 *     enabling checkout."
 *       → `createPaymentIntent` REQUIRES the `TaxComputation`s for the charge
 *         (TaxProvider.ts); without them the answer is
 *         `unavailable / tax_not_configured`. Shape is checked here;
 *         PROVENANCE — that each was issued by the registered tax provider for
 *         a market in which tax is configured — is checked by the registry
 *         (`providerRegistry.ts enforcePaymentPolicy`), together with the
 *         platform's enabled markets and the provider's market support.
 *   • "Keep payments in test mode until payment, identity, and tax readiness
 *     are established."
 *       → a live or unrecognised key, and a `livemode: true` event, are refused
 *         by `lib/paymentsMode.ts` before any request (providerRegistry.ts).
 *
 * ── EVERY ANSWER IS A TAGGED RESULT ─────────────────────────────────────────
 *   ok               the operation happened as asked
 *   declined         the payer's bank, the provider's risk rules or the
 *                    recipient's standing said no; nothing moved
 *   requires_action  a person must do something first (authenticate a payment,
 *                    finish onboarding); `action` says what
 *   failed           the request was wrong or the provider rejected it
 *                    (`retriable` says whether the same request may be re-sent)
 *   unavailable      this cannot be done here and now: no provider chosen, key
 *                    refused, market or charge model unsupported, tax not
 *                    configured, provider unreachable
 * Each non-ok answer carries a machine `reason` from a closed union and a
 * `detail` for the server log. Nothing is thrown and nothing malformed passes:
 * `guardPaymentProvider` wraps every adapter so that a throw, `undefined`, an
 * invented reason or the wrong object surfaces as `failed / provider_error` —
 * `capabilities()` and `marketSupport()` included. `detail` never carries a
 * key, a signature, a request body or raw configuration text.
 *
 * ── AMOUNTS ─────────────────────────────────────────────────────────────────
 * Integer ISO 4217 minor units and an upper-case currency code, always
 * together (`Money`). No float crosses this boundary. The exponent table is the
 * CONTRACT's (`minorUnitExponent`): zero-, two-, three- and four-decimal
 * currencies mean the same thing to every adapter, and the shared validators
 * refuse an amount finer than a currency can be charged in (a three-decimal
 * currency moves in steps of 10 minor units). The contract does not convert
 * between currencies; a provider does, and reports the rate it applied.
 *
 * ── WHAT THIS FILE IS NOT ────────────────────────────────────────────────────
 * It is not the ledger and the ledger must not import it (pinned by
 * `test/paymentProviderArchitecture.test.ts`). It records nothing, decides no
 * fee, and holds no credential. The Stripe adapter is PAY-T04 and is not here;
 * the adapter-author checklist is in providerRegistry.ts.
 */

import { isPaymentsLiveModeRefusal } from "../../lib/paymentsMode.js";
import type { TaxComputation } from "./TaxProvider.js";

// ─────────────────────────────────────────────────────────────────────────────
// Money
// ─────────────────────────────────────────────────────────────────────────────

/** An amount in integer minor units with its ISO 4217 currency (upper case). */
export interface Money {
  readonly amountMinor: number;
  readonly currency: string;
}

const CURRENCY_CODE = /^[A-Z]{3}$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;

export function isCurrencyCode(v: unknown): v is string {
  return typeof v === "string" && CURRENCY_CODE.test(v);
}

export function isCountryCode(v: unknown): v is string {
  return typeof v === "string" && COUNTRY_CODE.test(v);
}

/** A non-negative safe integer: the only number this contract accepts as an amount. */
export function isMinorUnits(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

export function isMoney(v: unknown): v is Money {
  if (typeof v !== "object" || v === null) return false;
  const m = v as { amountMinor?: unknown; currency?: unknown };
  return isMinorUnits(m.amountMinor) && isCurrencyCode(m.currency);
}

/**
 * ISO 4217 minor-unit exponents that are NOT two. A code absent from this table
 * is treated as a two-decimal currency; whether a provider can charge or settle
 * a currency at all is `marketSupport`'s answer, not this table's.
 *
 * One table, shared by every adapter and the fake, so that "1000" means the
 * same amount of yen or dinar whichever provider is configured. A provider
 * whose API departs from ISO for particular currencies (some treat a
 * zero-decimal currency as two-decimal on the wire) converts at ITS boundary;
 * the contract's amounts are always ISO minor units.
 */
export const CURRENCY_MINOR_UNIT_EXCEPTIONS: Readonly<Record<string, number>> = Object.freeze({
  // zero decimals
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0,
  UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  // three decimals
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  // four decimals
  CLF: 4, UYW: 4,
});

/** The number of minor-unit digits of an ISO 4217 currency (0, 2, 3 or 4). */
export function minorUnitExponent(currency: string): number {
  return Object.prototype.hasOwnProperty.call(CURRENCY_MINOR_UNIT_EXCEPTIONS, currency) ? (CURRENCY_MINOR_UNIT_EXCEPTIONS[currency] as number) : 2;
}

/**
 * The smallest step, in minor units, an amount in this currency may move in.
 *
 * Card schemes and the processors on them carry at most two decimal places, so
 * a currency with three or four minor-unit digits can only be charged in
 * multiples of 10 or 100 minor units (5.125 KWD cannot be charged; 5.120 can).
 * Zero- and two-decimal currencies step by one.
 */
export function minorUnitStep(currency: string): number {
  const exponent = minorUnitExponent(currency);
  return exponent > 2 ? 10 ** (exponent - 2) : 1;
}

/** Is this amount a whole number of the currency's chargeable steps? */
export function isChargeableAmount(amountMinor: number, currency: string): boolean {
  return isMinorUnits(amountMinor) && amountMinor % minorUnitStep(currency) === 0;
}

/**
 * What landed where, and how it got there.
 *
 * `settled` is what reached the RECEIVING balance — the recipient's for a
 * direct or destination charge, the platform's for a platform charge — after
 * the platform fee and after any provider fee debited from that balance.
 * `conversion` is null when presentment and settlement currency are the same.
 * When they differ it is the rate the PROVIDER applied — a decimal string, so
 * no float is involved — with where the rate came from and when (`09` §8). The
 * original amount is never overwritten: it stays on the snapshot's `amount`.
 *
 * `providerFee` is the provider's OWN processing fee and whose balance it was
 * debited from; it is not the platform's fee. `platformFeeSettled` is what the
 * platform's fee became on the PLATFORM's balance, which may be in a different
 * currency from the charge and so carries its own conversion. Both are null
 * until the provider reports them (a provider typically does so on the balance
 * transaction, after capture).
 */
export interface SettlementDetails {
  readonly settled: Money;
  readonly conversion: CurrencyConversion | null;
  readonly providerFee: ProviderFee | null;
  readonly platformFeeSettled: PlatformFeeSettlement | null;
}

export interface ProviderFee {
  /** The provider's processing fee, in the currency of the balance it was taken from. */
  readonly amount: Money;
  /** Whose balance paid it. Under direct charges that is normally the recipient's. */
  readonly paidBy: "recipient" | "platform";
}

export interface PlatformFeeSettlement {
  /** The platform's fee as it landed on the platform's balance. */
  readonly settled: Money;
  /** Null when the fee settled in the charge's own currency. */
  readonly conversion: CurrencyConversion | null;
}

export interface CurrencyConversion {
  readonly fromCurrency: string;
  readonly toCurrency: string;
  /** Units of `toCurrency` per one unit of `fromCurrency`, in MAJOR units, as a decimal string. */
  readonly rate: string;
  /** Who set the rate, e.g. the provider's name. Never `fx_rates` reference data. */
  readonly rateSource: string;
  /** ISO 8601 instant the rate was applied. */
  readonly rateAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tagged results
// ─────────────────────────────────────────────────────────────────────────────

// The reason unions are closed, and they are VALUES as well as types: the guard
// every adapter runs behind checks a returned reason against these lists, so an
// adapter cannot invent one.

export const DECLINE_REASONS = [
  "card_declined",
  "insufficient_funds",
  "authentication_failed",
  "payment_method_expired",
  "fraud_suspected",
  "recipient_not_eligible",
  "recipient_rejected",
  "insufficient_balance",
  "declined_other",
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export const ACTION_REASONS = [
  "payer_authentication_required",
  "payment_method_required",
  "recipient_onboarding_required",
  "recipient_verification_pending",
] as const;
export type ActionReason = (typeof ACTION_REASONS)[number];

export const FAILURE_REASONS = [
  "invalid_request",
  "invalid_amount",
  "invalid_currency",
  "currency_mismatch",
  "fee_exceeds_commissionable_amount",
  "amount_exceeds_capturable",
  "amount_exceeds_refundable",
  "amount_exceeds_reversible",
  "not_found",
  "illegal_state",
  "idempotency_conflict",
  "payout_rejected",
  "signature_invalid",
  "webhook_malformed",
  "provider_error",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const UNAVAILABLE_REASONS = [
  "payments_disabled",
  "provider_not_registered",
  "provider_not_certified",
  "adapter_failed",
  "fake_not_permitted",
  "key_absent",
  "live_key_not_allowed",
  "unknown_key_prefix",
  "livemode_not_allowed",
  "webhook_secret_not_configured",
  "market_not_enabled",
  "unsupported_market",
  "unsupported_currency",
  "charge_model_not_supported",
  "capability_not_supported",
  "tax_not_configured",
  "provider_unreachable",
  "rate_limited",
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

/** What a person must do before the operation can complete. */
export type RequiredAction =
  | {
      /** The payer must authenticate (e.g. a bank challenge). The client completes it with `clientSecret`. */
      readonly kind: "payer_authentication";
      readonly clientSecret: string;
      readonly redirectUrl: string | null;
    }
  | {
      /** The payer must supply (another) payment method. */
      readonly kind: "payment_method";
      readonly clientSecret: string;
    }
  | {
      /** The recipient must complete the provider's hosted onboarding. */
      readonly kind: "recipient_onboarding";
      /** A fresh hosted-onboarding URL when the provider returned one; else request one with `createRecipientOnboardingLink`. */
      readonly url: string | null;
      /** The provider's requirement CODES. Never a document, a number or a date of birth. */
      readonly requirementsDue: readonly string[];
    };

export type PaymentOk<T> = { readonly status: "ok"; readonly provider: string; readonly value: T };
export type PaymentDeclined<T> = {
  readonly status: "declined";
  readonly provider: string;
  readonly reason: DeclineReason;
  readonly detail: string;
  /** The object's state after the decline, when there is one. */
  readonly value: T | null;
};
export type PaymentRequiresAction<T> = {
  readonly status: "requires_action";
  readonly provider: string;
  readonly reason: ActionReason;
  readonly detail: string;
  readonly action: RequiredAction;
  readonly value: T;
};
export type PaymentFailed = {
  readonly status: "failed";
  readonly provider: string;
  readonly reason: FailureReason;
  readonly detail: string;
  /** May the SAME request (same idempotency key) be sent again? */
  readonly retriable: boolean;
  /** Set when THIS call is known to have stopped before its request went out. Absent says nothing either way. */
  readonly notSent?: true;
};
export type PaymentUnavailable = {
  readonly status: "unavailable";
  readonly provider: string;
  readonly reason: UnavailableReason;
  readonly detail: string;
  readonly retriable: boolean;
  /** As on `PaymentFailed`. */
  readonly notSent?: true;
};

/** A non-ok answer that carries no value: what validation and guards produce. */
export type PaymentRefusal = PaymentFailed | PaymentUnavailable;

/** Every answer a provider operation can give. */
export type PaymentResult<T> = PaymentOk<T> | PaymentDeclined<T> | PaymentRequiresAction<T> | PaymentFailed | PaymentUnavailable;

export type PaymentResultStatus = PaymentResult<unknown>["status"];

export const PAYMENT_RESULT_STATUSES: readonly PaymentResultStatus[] = ["ok", "declined", "requires_action", "failed", "unavailable"];

export function paymentOk<T>(provider: string, value: T): PaymentOk<T> {
  return { status: "ok", provider, value };
}
export function paymentDeclined<T>(provider: string, reason: DeclineReason, detail: string, value: T | null = null): PaymentDeclined<T> {
  return { status: "declined", provider, reason, detail, value };
}
export function paymentRequiresAction<T>(provider: string, reason: ActionReason, detail: string, action: RequiredAction, value: T): PaymentRequiresAction<T> {
  return { status: "requires_action", provider, reason, detail, action, value };
}
export function paymentFailed(provider: string, reason: FailureReason, detail: string, retriable = false): PaymentFailed {
  return { status: "failed", provider, reason, detail, retriable };
}
export function paymentUnavailable(provider: string, reason: UnavailableReason, detail: string, retriable = false): PaymentUnavailable {
  return { status: "unavailable", provider, reason, detail, retriable };
}
/** The same refusal, given by a call that stopped before it sent its request. */
export const paymentNotSent = (r: PaymentRefusal): PaymentRefusal => ({ ...r, notSent: true });

// ─────────────────────────────────────────────────────────────────────────────
// Capabilities and markets
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Where the charge is created, and so who the seller of record on the charge is.
 *
 *   direct       the charge is created ON THE RECIPIENT'S ACCOUNT; the recipient
 *                is the seller; the platform takes `platformFee` as a separate
 *                amount. The owner's ruling, "where supported".
 *   destination  the charge is created on the platform's account and the funds
 *                are routed to the recipient less the platform fee. The platform
 *                is the seller on the charge. NOT used unless a caller opts in
 *                (`selectChargeModel`).
 *   platform     the charge is the platform's own (no recipient). For revenue
 *                that has no service provider behind it.
 *
 * The charge model affects who the provider debits for fees, refunds and
 * disputes. It does not settle who the legal merchant of record is in a given
 * country — the owner's ruling says so in as many words.
 */
export type ChargeModel = "direct" | "destination" | "platform";

export const CHARGE_MODELS: readonly ChargeModel[] = ["direct", "destination", "platform"];

/** What a provider can do at all. Static; no I/O. A market may narrow it further (`MarketSupport`). */
export interface PaymentProviderCapabilities {
  /** Charge models this provider implements. Empty means it cannot charge. */
  readonly chargeModels: readonly ChargeModel[];
  /** Authorise now, capture later. */
  readonly manualCapture: boolean;
  /** Capture less than was authorised. */
  readonly partialCapture: boolean;
  readonly partialRefund: boolean;
  /** Return the platform's fee (in proportion) when a charge is refunded. */
  readonly platformFeeRefund: boolean;
  /** Return a STATED amount of the platform's fee, apart from any refund (`returnPlatformFee`). */
  readonly exactPlatformFeeReturn: boolean;
  /** Onboard recipients as connected accounts. */
  readonly connectedAccounts: boolean;
  /** Move platform funds to a recipient's provider balance. */
  readonly transfers: boolean;
  /** Pay a recipient's provider balance out to their bank. */
  readonly payouts: boolean;
  readonly payoutHold: boolean;
  readonly payoutReversal: boolean;
  /** Charge in the payer's currency and settle in the recipient's. */
  readonly currencyConversion: boolean;
  /** Webhooks are signed and `verifyAndParseWebhook` verifies them. */
  readonly signedWebhooks: boolean;
}

export const NO_PAYMENT_CAPABILITIES: PaymentProviderCapabilities = Object.freeze({
  chargeModels: Object.freeze([]) as readonly ChargeModel[],
  manualCapture: false,
  partialCapture: false,
  partialRefund: false,
  platformFeeRefund: false,
  exactPlatformFeeReturn: false,
  connectedAccounts: false,
  transfers: false,
  payouts: false,
  payoutHold: false,
  payoutReversal: false,
  currencyConversion: false,
  signedWebhooks: false,
});

export interface MarketQuery {
  /** ISO 3166-1 alpha-2 of the country the RECIPIENT (the seller) is established in. */
  readonly recipientCountry: string;
  /** The currency the payer would be charged in, when known. */
  readonly presentmentCurrency?: string | null;
}

/** `provider_error`: the provider could not answer (it threw, or answered with something that is not a MarketSupport). */
export type MarketSupportReason = "supported" | "country_not_supported" | "currency_not_supported" | "no_provider" | "provider_error";

/**
 * A provider's answer for ONE country. `supported: false` is a first-class
 * answer — the owner ruled that no single provider is to be represented as
 * universal, so every caller asks before it offers payment in a market.
 */
export interface MarketSupport {
  readonly provider: string;
  readonly recipientCountry: string;
  /** A recipient in this country can be onboarded, charged for and paid out. */
  readonly supported: boolean;
  /** Charge models available for recipients in this country. May be narrower than the provider's. */
  readonly chargeModels: readonly ChargeModel[];
  /** Currencies a recipient in this country can be settled in. */
  readonly settlementCurrencies: readonly string[];
  /** Whether `presentmentCurrency` can be charged here; null when the query named none. */
  readonly presentmentCurrencySupported: boolean | null;
  readonly reason: MarketSupportReason;
}

export function unsupportedMarket(provider: string, query: MarketQuery, reason: MarketSupportReason): MarketSupport {
  return {
    provider,
    recipientCountry: query.recipientCountry,
    supported: false,
    chargeModels: [],
    settlementCurrencies: [],
    presentmentCurrencySupported: query.presentmentCurrency == null ? null : false,
    reason,
  };
}

/**
 * What to do when the direct-charge model is not available for a recipient.
 *
 *   refuse       (default) answer `charge_model_not_supported`. The owner ruled
 *                "where supported, use a direct-charge model" and did not rule
 *                on what replaces it elsewhere; a different model changes who
 *                the seller on the charge is and who the provider debits for
 *                refunds and disputes, so it is not chosen on the owner's behalf.
 *   destination  use destination charges where the provider and market offer
 *                them. Only a caller acting on an owner ruling passes this.
 */
export type ChargeModelFallback = "refuse" | "destination";

export type ChargeModelSelection =
  | { readonly ok: true; readonly chargeModel: ChargeModel }
  | { readonly ok: false; readonly reason: "unsupported_market" | "charge_model_not_supported"; readonly detail: string };

/** Pick the charge model for a recipient: direct where the provider AND the market offer it. */
export function selectChargeModel(
  capabilities: PaymentProviderCapabilities,
  market: MarketSupport,
  fallback: ChargeModelFallback = "refuse",
): ChargeModelSelection {
  if (!market.supported) {
    return { ok: false, reason: "unsupported_market", detail: `${market.provider} does not support recipients in ${market.recipientCountry} (${market.reason})` };
  }
  const offers = (m: ChargeModel) => capabilities.chargeModels.includes(m) && market.chargeModels.includes(m);
  if (offers("direct")) return { ok: true, chargeModel: "direct" };
  if (fallback === "destination" && offers("destination")) return { ok: true, chargeModel: "destination" };
  return {
    ok: false,
    reason: "charge_model_not_supported",
    detail: `${market.provider} cannot create direct charges for recipients in ${market.recipientCountry}, and no fallback model is permitted`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment intents
// ─────────────────────────────────────────────────────────────────────────────

/** The platform's own subject for a payment — a booking, a tip. Never a processor id. */
export interface PaymentReference {
  readonly kind: string;
  readonly id: string;
}

/**
 * What the payer's total is made of. The four parts sum to `amount.amountMinor`
 * exactly; a request whose parts do not add up is refused, so no residual cent
 * can be created at this boundary (`09` §8 "rounding is booked, not dropped").
 */
export interface AmountComponents {
  /** The pre-tax price of the service. The ONLY component a commission may be taken from. */
  readonly serviceMinor: number;
  /** A fee the platform charges the payer on top of the service price. Entirely the platform's. */
  readonly payerFeeMinor: number;
  /** A tip. Carries no platform commission: there is no field that could take one. */
  readonly tipMinor: number;
  readonly taxMinor: number;
}

/**
 * The platform's separate fee on a charge, stated as amounts. The provider
 * receives the SUM (`platformFeeTotalMinor`) as the application fee.
 *
 *   commissionMinor  ≤ components.serviceMinor. The rate that produced it is the
 *                    caller's (configurable by product and market); the bound is
 *                    the contract's, and it is why a tip can never be commissioned.
 *   payerFeeMinor    = components.payerFeeMinor.
 *   taxMinor         = the tax the PLATFORM must remit (the sum of the
 *                    `TaxComputation`s whose `remittedBy` is `platform`). Tax a
 *                    seller remits stays with the seller and is not a fee.
 */
export interface PlatformFee {
  readonly commissionMinor: number;
  readonly payerFeeMinor: number;
  readonly taxMinor: number;
}

export const NO_PLATFORM_FEE: PlatformFee = Object.freeze({ commissionMinor: 0, payerFeeMinor: 0, taxMinor: 0 });

export function platformFeeTotalMinor(fee: PlatformFee): number {
  return fee.commissionMinor + fee.payerFeeMinor + fee.taxMinor;
}

export type CaptureMethod = "automatic" | "manual";

export interface CreatePaymentIntentRequest {
  /** Derived from the EVENT (the booking), not the attempt (`09` §7). */
  readonly idempotencyKey: string;
  readonly reference: PaymentReference;
  /** The payer's profile id. */
  readonly payerProfileId: string;
  /** ISO 3166-1 alpha-2 of the payer's market. */
  readonly payerCountry: string;
  /** The ORIGINAL amount and currency the payer is charged. Never converted by the caller. */
  readonly amount: Money;
  readonly components: AmountComponents;
  readonly chargeModel: ChargeModel;
  /** The recipient's provider account. Required for `direct` and `destination`; null for `platform`. */
  readonly recipientRef: string | null;
  /** ISO 3166-1 alpha-2 of the recipient's market. Required whenever `recipientRef` is. */
  readonly recipientCountry: string | null;
  /** The platform's separate fee. All zero for `platform` charges, where the whole amount is the platform's. */
  readonly platformFee: PlatformFee;
  readonly capture: CaptureMethod;
  /**
   * The tax determination for every part of the charge — one `TaxComputation`
   * per taxed line, from `TaxProvider.computeTax`. Required and non-empty:
   * checkout refuses where tax is not configured.
   */
  readonly tax: readonly TaxComputation[];
}

export type PaymentIntentState =
  | "requires_payment_method"
  | "requires_confirmation"
  | "requires_action"
  | "processing"
  | "requires_capture"
  | "succeeded"
  | "canceled";

export const PAYMENT_INTENT_STATES: readonly PaymentIntentState[] = [
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
  "processing",
  "requires_capture",
  "succeeded",
  "canceled",
];

/** A provider's view of one payment intent at one instant. */
export interface PaymentIntentSnapshot {
  readonly intentRef: string;
  readonly chargeModel: ChargeModel;
  readonly recipientRef: string | null;
  readonly reference: PaymentReference;
  readonly state: PaymentIntentState;
  /** The ORIGINAL amount and currency. Never rewritten by a conversion. */
  readonly amount: Money;
  readonly components: AmountComponents;
  readonly platformFee: PlatformFee;
  readonly capture: CaptureMethod;
  /** Authorised and not yet captured, in `amount.currency`. */
  readonly amountCapturableMinor: number;
  readonly amountCapturedMinor: number;
  readonly amountRefundedMinor: number;
  /** The platform fee actually taken on what was captured. */
  readonly platformFeeCollectedMinor: number;
  readonly platformFeeRefundedMinor: number;
  /** What the recipient (or the platform) was settled, with conversion details; null until the provider reports it. */
  readonly settlement: SettlementDetails | null;
  /** Handed to the client to complete a payer action. Present while one may be needed. */
  readonly clientSecret: string | null;
  /** True for an object in the provider's LIVE mode. This process refuses those unless PAYMENTS_ALLOW_LIVE is "true". */
  readonly livemode: boolean;
  /**
   * ISO 8601: the provider's time for THIS version of the object. It never goes
   * backwards for one object, but it MAY REPEAT: a provider whose clock has
   * one-second resolution, or that stamps the event rather than the object,
   * reports one instant for two changes. Order is therefore never decided by
   * `updatedAt` alone — `paymentEventFold.ts` orders two snapshots of one
   * intent by the counters that only grow (refunded, captured) before time.
   */
  readonly updatedAt: string;
  /**
   * ISO 8601: when the provider took the money, by its own clock. The same in every later reading of the intent, unlike
   * `updatedAt`. Absent when nothing was taken, and when the provider does not say it: the time of a charge that was only
   * authorised, or of a bank debit that is paid days later, is not the time at which its money was taken.
   */
  readonly capturedAt?: string;
  /** What it was paid with: the provider's name for the kind and, for a card, the brand. Never digits, and never stored. Absent when no money was taken. */
  readonly paymentMethod?: { readonly kind: string; readonly brand: string | null };
}

/**
 * How to address an intent after it exists. Under direct charges the object
 * lives on the recipient's account, so the recipient travels with the id.
 */
export interface IntentHandle {
  readonly intentRef: string;
  readonly chargeModel: ChargeModel;
  readonly recipientRef: string | null;
}

export function intentHandle(s: Pick<PaymentIntentSnapshot, "intentRef" | "chargeModel" | "recipientRef">): IntentHandle {
  return { intentRef: s.intentRef, chargeModel: s.chargeModel, recipientRef: s.recipientRef };
}

export interface ConfirmPaymentIntentRequest {
  readonly idempotencyKey: string;
  readonly intent: IntentHandle;
  /** The provider's reference for the payer's payment method, when the server supplies it. */
  readonly paymentMethodRef: string | null;
  /**
   * Where the provider sends the payer back after an off-site step (a bank
   * redirect, an app hand-off). Null when the client completes the action
   * in-app with the client secret. Providers refuse a redirect-based payment
   * method without one.
   */
  readonly returnUrl: string | null;
}

export interface CapturePaymentIntentRequest {
  readonly idempotencyKey: string;
  readonly intent: IntentHandle;
  /** Minor units to capture, or `full` for everything capturable. */
  readonly amountMinor: number | "full";
  /**
   * What a PARTIAL capture is made of and the platform fee on it. Null exactly
   * when `amountMinor` is `full` (the original components and fee apply);
   * required whenever `amountMinor` is a number.
   *
   * A partial capture cannot restate the fee freely — that would let a caller
   * take commission the original charge did not allow. `validateCapturePaymentIntent`
   * holds it to the ORIGINAL fee scaled to the captured share of each component:
   * commission to the captured share of the pre-tax service component and
   * nothing else, so a captured tip still carries none.
   */
  readonly partial: PartialCapture | null;
}

export interface PartialCapture {
  /** The captured amount, by component. Each is at most the original component; they sum to `amountMinor`. */
  readonly components: AmountComponents;
  /** The platform fee on the captured amount, bounded as `validateCapturePaymentIntent` describes. */
  readonly platformFee: PlatformFee;
}

export type CancelReason = "requested_by_payer" | "requested_by_recipient" | "service_unavailable" | "safety" | "abandoned" | "duplicate";

export interface CancelPaymentIntentRequest {
  readonly idempotencyKey: string;
  readonly intent: IntentHandle;
  readonly reason: CancelReason;
}

// ─────────────────────────────────────────────────────────────────────────────
// Refunds
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Why money is going back. The first four are the owner's refund rules
 * (2026-10-04, "Refunds"); `support_decision` covers cancellations after the
 * service began, which the ruling sends to support and local rules.
 */
export type RefundReason =
  | "provider_cancelled"
  | "service_unavailable"
  | "safety_issue_upheld"
  | "cancelled_before_service"
  | "support_decision"
  /** The agreed price of the booking went down, and the difference goes back (changeAccounting.ts). */
  | "price_reduced"
  | "duplicate";

export interface RefundPaymentRequest {
  /** On a retry of an uncertain booking refund: when it was first sent. Local dispatch policy only, never part of the
   * provider's request or key. */
  readonly firstSentAt?: string;
  /** When it was asked for here. Money that went back by hand since then may have been given in its place: nothing is sent. */
  readonly askedAt?: string;
  /** Find what this request already made, and never make it now. The caller has learned that it may no longer be sent. */
  readonly lookupOnly?: true;
  /** Nothing is sent when the charge would have given back more than this in all: the payer was paid the rest another way.
   * Compared with what the provider says is back at that moment, because its reports can be late. Never part of its request. */
  readonly chargeRefundedAtMostMinor?: number;
  readonly idempotencyKey: string;
  readonly intent: IntentHandle;
  /** Minor units to refund in the intent's currency, or `full` for everything not yet refunded. */
  readonly amountMinor: number | "full";
  readonly reason: RefundReason;
  /**
   * Return the platform's fee in proportion to the refund. REQUIRED, with no
   * default: the owner ruled "don't promise that fees … are non-refundable", so
   * each caller states which it is doing.
   */
  readonly refundPlatformFee: boolean;
  /**
   * DESTINATION charges only: pull the refunded amount back from the recipient
   * (reversing the transfer in proportion). False leaves the recipient's funds
   * where they are and the PLATFORM bears the refund. REQUIRED, with no
   * default, for the same reason as `refundPlatformFee`: who bears a refund is
   * not the contract's to choose. Must be false for direct and platform
   * charges, where there is no transfer to reverse.
   */
  readonly reverseTransfer: boolean;
}

/**
 * Bring the platform's fee returned on one refunded charge up to a stated
 * TOTAL. A provider returns a fee "in proportion to the refund", and that
 * proportion counts a tip the fee was never taken on; a reviewed refund states
 * the fee it gives back. A total, not a step: asked again after a lost reply,
 * or after part of it went back with the refund, it returns only what is
 * missing, and nothing once the total is reached. It never takes a fee again.
 */
export interface ReturnPlatformFeeRequest {
  readonly idempotencyKey: string;
  readonly intent: IntentHandle;
  /** Everything returned on this charge once this is done, in the intent's currency. At most the fee collected. */
  readonly totalReturnedMinor: number;
  /** The platform bears its part of a dispute lost on this charge. Without it a fee only goes back beside a refund. */
  readonly lostDispute?: true;
  /** What the caller knows to be refunded on the charge. Less of it at the provider means a refund failed since: no fee goes back for that one. */
  readonly refundedAtLeastMinor?: number;
}

export type RefundState = "pending" | "succeeded" | "failed" | "canceled";

export interface RefundSnapshot {
  readonly refundRef: string;
  readonly intentRef: string;
  readonly recipientRef: string | null;
  /** The idempotency key this refund was asked for under, when the provider reports it: what names a refund whose reply was lost. */
  readonly requestKey?: string | null;
  readonly state: RefundState;
  /** The refunded amount, in the ORIGINAL charge currency. */
  readonly amount: Money;
  readonly platformFeeRefundedMinor: number;
  /** True when, after this refund, nothing captured remains un-refunded. */
  readonly fullyRefunded: boolean;
  /** Everything refunded on the charge as this was read, when the adapter read the charge with it. */
  readonly chargeRefundedMinor?: number;
  /** When the charge was read for that, by the provider's clock where it states one. The refund itself can be older. */
  readonly chargeReadAt?: string;
  readonly reason: RefundReason;
  readonly livemode: boolean;
  readonly updatedAt: string;
  /** It had failed or been cancelled when it was looked up. Nobody knows when: `updatedAt` is the time of the look. */
  readonly lookedUp?: true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Recipients (connected accounts)
// ─────────────────────────────────────────────────────────────────────────────

export type RecipientEntityType = "individual" | "company";

export interface CreateRecipientRequest {
  readonly idempotencyKey: string;
  /** The recipient's profile id. Never sent to the provider as anything but opaque metadata. */
  readonly profileId: string;
  /** ISO 3166-1 alpha-2 of the country the recipient is established in. */
  readonly country: string;
  readonly entityType: RecipientEntityType;
  /** ISO 4217 the recipient wants to be settled in. */
  readonly settlementCurrency: string;
  /** Where the provider sends the recipient after hosted onboarding. */
  readonly returnUrl: string;
  /** Where the provider sends the recipient when the onboarding link expired. */
  readonly refreshUrl: string;
}

/**
 * Where a recipient stands with the provider.
 *
 *   not_started           the account exists; nothing submitted
 *   in_progress           the recipient started hosted onboarding
 *   pending_verification  everything due is submitted; the provider is checking
 *   verified              may be charged for and paid out
 *   restricted            was usable, and the provider has since limited it
 *   rejected              the provider refused the recipient; terminal
 */
export type RecipientOnboardingState = "not_started" | "in_progress" | "pending_verification" | "verified" | "restricted" | "rejected";

export interface RecipientSnapshot {
  readonly recipientRef: string;
  readonly profileId: string | null;
  readonly country: string;
  readonly settlementCurrency: string;
  readonly onboarding: RecipientOnboardingState;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  /** The provider's requirement CODES still due. Codes only: no documents, numbers or dates of birth cross this boundary. */
  readonly requirementsDue: readonly string[];
  /** ISO 8601 by which the requirements must be met, when the provider sets one. */
  readonly requirementsDeadline: string | null;
  readonly disabledReason: string | null;
  readonly livemode: boolean;
  readonly updatedAt: string;
}

export interface RecipientOnboardingLinkRequest {
  /** Links are single-use and short-lived; a retried request must not mint a second one. */
  readonly idempotencyKey: string;
  readonly recipientRef: string;
  readonly returnUrl: string;
  readonly refreshUrl: string;
}

export interface RecipientOnboardingLink {
  readonly recipientRef: string;
  readonly url: string;
  readonly expiresAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Payouts and transfers
// ─────────────────────────────────────────────────────────────────────────────

/**
 *   transfer  platform funds → the recipient's balance WITH THE PROVIDER
 *             (creator earnings, a correction). Not needed for direct charges,
 *             where the recipient's share lands on their balance at capture.
 *   payout    the recipient's balance with the provider → their bank.
 */
export type PayoutKind = "transfer" | "payout";

export interface RequestPayoutRequest {
  /** The platform's idempotency key for this payout (`09` §10). */
  readonly idempotencyKey: string;
  readonly kind: PayoutKind;
  readonly recipientRef: string;
  readonly amount: Money;
  readonly reference: PaymentReference;
}

/**
 * The provider's states. `09` §9.1's platform lifecycle (eligible → requested →
 * approved → instructed → paid, with on_hold / failed / returned / cancelled)
 * is the platform's and lives with the ledger; these are what a provider
 * reports once a payout has been instructed.
 */
export type PayoutState = "pending" | "on_hold" | "in_transit" | "paid" | "failed" | "returned" | "canceled" | "reversed";

export const PAYOUT_STATES: readonly PayoutState[] = ["pending", "on_hold", "in_transit", "paid", "failed", "returned", "canceled", "reversed"];

export interface PayoutSnapshot {
  readonly payoutRef: string;
  readonly kind: PayoutKind;
  readonly recipientRef: string;
  /**
   * The platform's subject for this payout, or NULL for one the PROVIDER
   * initiated (an automatic payout on the recipient's own schedule): the
   * platform did not ask for it, so it has no reference of the platform's.
   */
  readonly reference: PaymentReference | null;
  readonly state: PayoutState;
  /** The ORIGINAL amount and currency requested. */
  readonly amount: Money;
  /** How much of a transfer has been pulled back. Equals the amount once `state` is `reversed`. */
  readonly amountReversedMinor: number;
  /** What reached the recipient, with conversion details; null until the provider reports it. */
  readonly settlement: SettlementDetails | null;
  /** The provider's failure or return CODE, when failed or returned. */
  readonly failureCode: string | null;
  readonly expectedArrivalAt: string | null;
  readonly livemode: boolean;
  readonly updatedAt: string;
}

export interface PayoutHandle {
  readonly payoutRef: string;
  readonly kind: PayoutKind;
  readonly recipientRef: string;
}

export function payoutHandle(s: Pick<PayoutSnapshot, "payoutRef" | "kind" | "recipientRef">): PayoutHandle {
  return { payoutRef: s.payoutRef, kind: s.kind, recipientRef: s.recipientRef };
}

export interface ReverseOrHoldPayoutRequest {
  readonly idempotencyKey: string;
  readonly payout: PayoutHandle;
  /** `hold` stops a payout that has not left; `release` undoes a hold; `reverse` pulls a transfer back or cancels a payout that has not left. */
  readonly action: "hold" | "release" | "reverse";
  /**
   * For `reverse` of a TRANSFER: minor units to pull back (in the transfer's
   * original currency), or `full` for everything not yet reversed. A transfer
   * may be reversed in parts. Must be `full` for every other action and for a
   * payout, which is cancelled whole or not at all.
   */
  readonly amountMinor: number | "full";
}

// ─────────────────────────────────────────────────────────────────────────────
// Disputes (reported by webhook only)
// ─────────────────────────────────────────────────────────────────────────────

export type DisputeState = "needs_response" | "under_review" | "won" | "lost";

export interface DisputeSnapshot {
  readonly disputeRef: string;
  readonly intentRef: string;
  readonly recipientRef: string | null;
  readonly state: DisputeState;
  readonly amount: Money;
  /** The provider's reason CODE. */
  readonly reasonCode: string;
  readonly livemode: boolean;
  readonly updatedAt: string;
}

/** A dispute this platform was told of and could not read in full: what it does not know is null, and nothing is guessed. */
export interface UnreadableDispute {
  readonly unreadable: true;
  readonly disputeRef: string;
  readonly intentRef: string;
  readonly recipientRef: string | null;
  readonly state: DisputeState | null;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly livemode: boolean;
  readonly updatedAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhooks
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Which of the platform's webhook endpoints a delivery arrived on. A marketplace
 * provider delivers events about the PLATFORM's own account and events about
 * its RECIPIENTS' (connected) accounts to two endpoints, each signed with its
 * own secret. The route knows which endpoint it is; the body must not be
 * trusted to say.
 */
export type WebhookEndpoint = "platform" | "connect";

/** A delivery exactly as it arrived. `rawBody` is the bytes as delivered — never a re-serialised object. */
export interface WebhookDelivery {
  readonly rawBody: string;
  readonly headers: Record<string, string | string[] | undefined>;
  /** The endpoint it arrived on, stated by the ROUTE. Selects the signing secret. */
  readonly endpoint: WebhookEndpoint;
}

export type PaymentWebhookBody =
  | { readonly kind: "payment_intent"; readonly intent: PaymentIntentSnapshot }
  | { readonly kind: "refund"; readonly refund: RefundSnapshot }
  | { readonly kind: "recipient"; readonly recipient: RecipientSnapshot }
  | { readonly kind: "payout"; readonly payout: PayoutSnapshot }
  | { readonly kind: "dispute"; readonly dispute: DisputeSnapshot }
  /** Never `ignored`: money may have been taken. The charge is held until a person has looked at it. */
  | { readonly kind: "dispute_unreadable"; readonly dispute: UnreadableDispute }
  /** Signature-verified, and about something this contract does not model. Acknowledge and drop. */
  | { readonly kind: "ignored" };

/**
 * A signature-verified, parsed, mode-checked event.
 *
 * `providerEventId` is the idempotency key for the handler (`09` §7): the same
 * id delivered twice is one event. Events arrive late, twice and out of order;
 * each carries the object's full snapshot at the moment it was produced, and
 * `paymentEventFold.ts` is the order-independent way to combine them.
 */
export interface PaymentWebhookEvent {
  readonly provider: string;
  readonly providerEventId: string;
  /** The endpoint whose secret verified this event. */
  readonly endpoint: WebhookEndpoint;
  /** The provider's own type string, for logs. Do not branch on it; branch on `body.kind`. */
  readonly providerEventType: string;
  readonly livemode: boolean;
  /** ISO 8601, when the provider produced the event (not when it was delivered). */
  readonly occurredAt: string;
  /** The recipient account the event belongs to, for events about objects on a recipient's account. */
  readonly accountRef: string | null;
  readonly body: PaymentWebhookBody;
}

// ─────────────────────────────────────────────────────────────────────────────
// The contract
// ─────────────────────────────────────────────────────────────────────────────

export interface ConfirmedFareMovement {
  kind: "capture" | "refund";
  operation: string;
  amount: Money;
  occurredAt: string;
}

/** What a refund is looked for by: the key it was asked under, or a reference on record or named by a person. */
export interface FindRefundRequest {
  readonly intent: IntentHandle;
  readonly requestKey: string;
  readonly refundRef: string | null;
}

/** One refund of the charge, as the provider lists it. `requestKey` is null for one made by hand at the provider. */
export interface SeenRefund {
  readonly refundRef: string;
  readonly state: RefundState;
  readonly amount: Money;
  readonly requestKey: string | null;
  /** When the provider made it. A refund made before a request was asked for was not made in its place. */
  readonly createdAt: string;
}

/** One dispute, by the provider's own reference, on the charge it is said to be about. */
export interface FindDisputeRequest {
  readonly intent: IntentHandle;
  readonly disputeRef: string;
}

/** What the provider says about that dispute and its charge, read now. It sends nothing. */
export interface DisputeReading {
  readonly dispute: DisputeSnapshot;
  readonly intent: PaymentIntentSnapshot;
  /** The provider's own ids for the requests this was read with. */
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
}

/** Everything the provider says about the refunds of one charge, read now. It sends nothing. */
export interface RefundSearch {
  /** The charge, read AFTER its refunds: money it says went back and no refund here explains was missed or is newer. */
  readonly intent: PaymentIntentSnapshot;
  /** The refund asked for. Null when none matches, or when more than one carries the key. */
  readonly refund: RefundSnapshot | null;
  readonly seen: readonly SeenRefund[];
  /** False when the provider had more refunds than were read: what is missing then proves nothing. */
  readonly complete: boolean;
  /** The provider's own ids for the requests this was read with. */
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
}

/** The payouts of one recipient's account. With a `reference`, also which of them carry it. */
export interface FindPayoutRequest {
  readonly recipientRef: string;
  readonly reference: PaymentReference | null;
  /** ISO 8601. At least every payout made since then is read; null reads them all. */
  readonly since: string | null;
}

/** One payout of the account, as the provider lists it. */
export interface SeenPayout {
  readonly payoutRef: string;
  readonly state: PayoutState;
  /** Below zero when the provider took money FROM the recipient's bank account. */
  readonly amountMinor: number;
  readonly currency: string;
  /** Null for one the platform did not ask for, or that no longer says so. */
  readonly reference: PaymentReference | null;
}

/** Everything the provider says about the payouts of one account, read now. It sends nothing. */
export interface PayoutSearch {
  /** The account the provider says it is, read before its payouts. */
  readonly recipientRef: string;
  /** The payouts that carry the reference asked for. More than one means it was paid more than once. */
  readonly matches: readonly PayoutSnapshot[];
  readonly seen: readonly SeenPayout[];
  /** False when the provider had more payouts than were read: what is missing then proves nothing. */
  readonly complete: boolean;
  readonly livemode: boolean;
  /** The provider's own ids for the requests this was read with. */
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
}

export interface PaymentProvider {
  /**
   * Look for a payout whose answer never came, for Finance to settle (bookingPayments/payoutReconciliation.ts).
   * Optional: without it nothing can be settled by hand.
   */
  findPayout?(req: FindPayoutRequest): Promise<PaymentResult<PayoutSearch>>;
  /**
   * Look for a refund whose answer never came, for Finance to settle (bookingPayments/refundReconciliation.ts).
   * Optional: without it nothing can be settled by hand.
   */
  findRefund?(req: FindRefundRequest): Promise<PaymentResult<RefundSearch>>;
  /** Read one dispute, for Finance to settle reports that contradict each other (bookingPayments/disputeReconciliation.ts). Optional likewise. */
  findDispute?(req: FindDisputeRequest): Promise<PaymentResult<DisputeReading>>;
  /** Authoritative settled operations for one native intent. Absence withholds posting. */
  readFareMovements?(intent: IntentHandle): Promise<readonly ConfirmedFareMovement[] | null>;
  /** Read the original intent behind a refund delivered without a companion intent event. */
  readFareRefundRequest?(refund:RefundSnapshot):Promise<string|null>;
  readRefundParent?(refund: RefundSnapshot): Promise<PaymentIntentSnapshot | null>;
  /** Recorded beside every provider reference the platform stores. */
  readonly id: string;

  /** What this provider can do at all. No I/O. */
  capabilities(): PaymentProviderCapabilities;
  /** Whether, and how, this provider serves recipients in one country. No I/O. */
  marketSupport(query: MarketQuery): MarketSupport;

  createPaymentIntent(req: CreatePaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>>;
  confirmPaymentIntent(req: ConfirmPaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>>;
  capturePaymentIntent(req: CapturePaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>>;
  cancelPaymentIntent(req: CancelPaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>>;
  /** Read an intent's current state — the fallback when a webhook lags or its order is in doubt. */
  getPaymentIntent(intent: IntentHandle): Promise<PaymentResult<PaymentIntentSnapshot>>;

  /** Full (`amountMinor: "full"`) or partial refund of a captured intent. */
  refundPayment(req: RefundPaymentRequest): Promise<PaymentResult<RefundSnapshot>>;
  /** Answers with the intent as it stands: `platformFeeRefundedMinor` is the total returned. */
  returnPlatformFee(req: ReturnPlatformFeeRequest): Promise<PaymentResult<PaymentIntentSnapshot>>;

  /** Create the recipient's account. Normally answers `requires_action`: onboarding is the recipient's to complete. */
  createRecipient(req: CreateRecipientRequest): Promise<PaymentResult<RecipientSnapshot>>;
  createRecipientOnboardingLink(req: RecipientOnboardingLinkRequest): Promise<PaymentResult<RecipientOnboardingLink>>;
  /**
   * Report a recipient's onboarding and verification state. `ok` ONLY when the
   * recipient may be charged for and paid out; otherwise `requires_action`
   * (with what is due) or `declined` (rejected), each carrying the snapshot.
   */
  validateRecipient(recipientRef: string): Promise<PaymentResult<RecipientSnapshot>>;

  requestPayout(req: RequestPayoutRequest): Promise<PaymentResult<PayoutSnapshot>>;
  getPayoutStatus(payout: PayoutHandle): Promise<PaymentResult<PayoutSnapshot>>;
  reverseOrHoldPayout(req: ReverseOrHoldPayoutRequest): Promise<PaymentResult<PayoutSnapshot>>;

  /**
   * Verify the signature over the RAW body, then parse, then check the mode —
   * in that order. Answers `failed / signature_invalid` for a delivery that
   * cannot be proven to come from the provider, `failed / webhook_malformed`
   * for a verified body it cannot read, and `unavailable / livemode_not_allowed`
   * for a verified live-mode event while live is not allowed.
   */
  verifyAndParseWebhook(delivery: WebhookDelivery): Promise<PaymentResult<PaymentWebhookEvent>>;
}

/** The fourteen operations that may reach a provider. `capabilities` and `marketSupport` never do. */
export const PAYMENT_PROVIDER_OPERATIONS = [
  "createPaymentIntent",
  "confirmPaymentIntent",
  "capturePaymentIntent",
  "cancelPaymentIntent",
  "getPaymentIntent",
  "refundPayment",
  "returnPlatformFee",
  "createRecipient",
  "createRecipientOnboardingLink",
  "validateRecipient",
  "requestPayout",
  "getPayoutStatus",
  "reverseOrHoldPayout",
  "verifyAndParseWebhook",
] as const;

export type PaymentProviderOperation = (typeof PAYMENT_PROVIDER_OPERATIONS)[number];

// ─────────────────────────────────────────────────────────────────────────────
// Validation every provider shares
// ─────────────────────────────────────────────────────────────────────────────

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Idempotency keys are opaque, non-empty and bounded (the common provider limit is 255). */
export function isIdempotencyKey(v: unknown): v is string {
  return nonEmpty(v) && (v as string).length <= 255;
}

const CANCEL_REASONS: readonly CancelReason[] = ["requested_by_payer", "requested_by_recipient", "service_unavailable", "safety", "abandoned", "duplicate"];
const REFUND_REASONS: readonly RefundReason[] = ["provider_cancelled", "service_unavailable", "safety_issue_upheld", "cancelled_before_service", "support_decision", "price_reduced", "duplicate"];
const REFUND_STATES: readonly RefundState[] = ["pending", "succeeded", "failed", "canceled"];
const ONBOARDING_STATES: readonly RecipientOnboardingState[] = ["not_started", "in_progress", "pending_verification", "verified", "restricted", "rejected"];
const DISPUTE_STATES: readonly DisputeState[] = ["needs_response", "under_review", "won", "lost"];

function isIntentHandle(v: unknown): v is IntentHandle {
  return isObject(v) && nonEmpty(v["intentRef"]) && CHARGE_MODELS.includes(v["chargeModel"] as ChargeModel) && (v["recipientRef"] === null || nonEmpty(v["recipientRef"]));
}

function isPayoutHandle(v: unknown): v is PayoutHandle {
  return isObject(v) && nonEmpty(v["payoutRef"]) && (v["kind"] === "transfer" || v["kind"] === "payout") && nonEmpty(v["recipientRef"]);
}

/** A refusal when any of `amounts` is not a whole number of the currency's chargeable steps (see `minorUnitStep`). */
function offStep(provider: string, currency: string, amounts: readonly number[], what: string): PaymentRefusal | null {
  const step = minorUnitStep(currency);
  if (step === 1 || amounts.every((a) => a % step === 0)) return null;
  return paymentFailed(provider, "invalid_amount", `${what} must be a multiple of ${step} minor units in ${currency}: only two decimal places of it can be charged`);
}

/**
 * Is this create-intent request one a provider may act on? Returns the refusal,
 * or null. Pure; the guard every provider runs behind calls it before the
 * adapter is reached, so the structural rules hold whatever the adapter does.
 *
 * The rules, in the order they are checked:
 *   1. shape — key, reference, payer, countries, charge model, capture method
 *   2. the amount is positive money, the four components sum to it EXACTLY, and
 *      every part is a whole number of the currency's chargeable steps
 *   3. a recipient is named for `direct`/`destination` and not for `platform`
 *   4. the platform fee: commission ≤ the pre-tax service component; payer fee
 *      equals the payer-fee component; platform-remitted tax ≤ the tax
 *      component; no fee at all on a `platform` charge
 *   5. tax: at least one computation (`tax_not_configured` otherwise), each for
 *      this currency and these markets; they tax the whole pre-tax amount;
 *      their tax sums to the tax component; the platform-remitted part equals
 *      `platformFee.taxMinor`
 *
 * WHAT THIS DOES NOT PROVE. It checks that the tax computations are consistent
 * with the charge. It cannot check where they came from: any object of the
 * right shape passes. Provenance — that each computation was issued by the
 * REGISTERED tax provider for a market in which tax is configured — is enforced
 * by `providerRegistry.ts`, which is the only way a route obtains a provider.
 */
export function validateCreatePaymentIntent(provider: string, req: CreatePaymentIntentRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isObject(req.reference) || !nonEmpty(req.reference.kind) || !nonEmpty(req.reference.id)) {
    return invalid("reference needs a kind and an id");
  }
  if (!nonEmpty(req.payerProfileId)) return invalid("payerProfileId is required");
  if (!isCountryCode(req.payerCountry)) return invalid("payerCountry must be an ISO 3166-1 alpha-2 code in upper case");
  if (!CHARGE_MODELS.includes(req.chargeModel)) return invalid("chargeModel is not one this contract knows");
  if (req.capture !== "automatic" && req.capture !== "manual") return invalid("capture must be automatic or manual");

  if (!isObject(req.amount)) return invalid("amount is required");
  if (!isCurrencyCode(req.amount.currency)) return paymentFailed(provider, "invalid_currency", "amount.currency must be an ISO 4217 code in upper case");
  if (!isMinorUnits(req.amount.amountMinor) || req.amount.amountMinor === 0) {
    return paymentFailed(provider, "invalid_amount", "amount.amountMinor must be a positive integer of minor units");
  }
  const c = req.components;
  if (!isObject(c) || ![c.serviceMinor, c.payerFeeMinor, c.tipMinor, c.taxMinor].every(isMinorUnits)) {
    return paymentFailed(provider, "invalid_amount", "components must be four non-negative integers of minor units");
  }
  if (c.serviceMinor + c.payerFeeMinor + c.tipMinor + c.taxMinor !== req.amount.amountMinor) {
    return paymentFailed(provider, "invalid_amount", "components do not sum to the amount");
  }

  if (req.chargeModel === "platform") {
    if (req.recipientRef !== null || req.recipientCountry !== null) return invalid("a platform charge names no recipient");
  } else {
    if (!nonEmpty(req.recipientRef)) return invalid(`a ${req.chargeModel} charge needs recipientRef`);
    if (!isCountryCode(req.recipientCountry)) return invalid("recipientCountry must be an ISO 3166-1 alpha-2 code in upper case");
  }

  const f = req.platformFee;
  if (!isObject(f) || ![f.commissionMinor, f.payerFeeMinor, f.taxMinor].every(isMinorUnits)) {
    return paymentFailed(provider, "invalid_amount", "platformFee must be three non-negative integers of minor units");
  }
  const granular = offStep(
    provider,
    req.amount.currency,
    [req.amount.amountMinor, c.serviceMinor, c.payerFeeMinor, c.tipMinor, c.taxMinor, f.commissionMinor, f.payerFeeMinor, f.taxMinor],
    "the amount, each component and each part of the platform fee",
  );
  if (granular) return granular;
  if (req.chargeModel === "platform" && platformFeeTotalMinor(f) !== 0) {
    return invalid("a platform charge carries no separate platform fee: the whole amount is the platform's");
  }
  if (f.commissionMinor > c.serviceMinor) {
    return paymentFailed(
      provider,
      "fee_exceeds_commissionable_amount",
      "commission exceeds the pre-tax service component; tips, tax and payer fees are not commissionable",
    );
  }
  if (req.chargeModel !== "platform" && f.payerFeeMinor !== c.payerFeeMinor) {
    return paymentFailed(provider, "invalid_amount", "platformFee.payerFeeMinor must equal components.payerFeeMinor");
  }
  if (f.taxMinor > c.taxMinor) {
    return paymentFailed(provider, "invalid_amount", "platform-remitted tax exceeds the tax component");
  }

  if (!Array.isArray(req.tax) || req.tax.length === 0) {
    return paymentUnavailable(
      provider,
      "tax_not_configured",
      "no tax computation accompanies this charge; checkout refuses where tax is not configured for the market",
    );
  }
  let taxable = 0;
  let tax = 0;
  let platformRemitted = 0;
  for (const t of req.tax) {
    if (!isObject(t) || t.configured !== true) {
      return paymentUnavailable(provider, "tax_not_configured", "a tax computation does not come from a configured market");
    }
    if (!isMinorUnits(t.taxableMinor) || !isMinorUnits(t.taxMinor)) return paymentFailed(provider, "invalid_amount", "a tax computation carries a non-integer amount");
    if (t.currency !== req.amount.currency) return paymentFailed(provider, "currency_mismatch", "a tax computation is in a different currency from the charge");
    if (t.buyerMarket !== req.payerCountry) return invalid("a tax computation was made for a different buyer market");
    if (req.recipientCountry !== null && t.sellerMarket !== req.recipientCountry) return invalid("a tax computation was made for a different seller market");
    taxable += t.taxableMinor;
    tax += t.taxMinor;
    if (t.remittedBy === "platform") platformRemitted += t.taxMinor;
  }
  if (taxable !== req.amount.amountMinor - c.taxMinor) {
    return paymentFailed(provider, "invalid_amount", "the tax computations do not cover the whole pre-tax amount");
  }
  if (tax !== c.taxMinor) return paymentFailed(provider, "invalid_amount", "the tax computations do not sum to the tax component");
  if (req.chargeModel !== "platform" && platformRemitted !== f.taxMinor) {
    return paymentFailed(provider, "invalid_amount", "platformFee.taxMinor must equal the tax the platform remits");
  }
  return null;
}

/** Shape check for a confirm request. Returns the refusal, or null. */
export function validateConfirmPaymentIntent(provider: string, req: ConfirmPaymentIntentRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isIntentHandle(req.intent)) return invalid("intent must name the intent, its charge model and its recipient");
  if (req.paymentMethodRef !== null && !nonEmpty(req.paymentMethodRef)) return invalid("paymentMethodRef is a non-empty string or null");
  if (req.returnUrl !== null && !nonEmpty(req.returnUrl)) return invalid("returnUrl is a non-empty string or null");
  return null;
}

/** floor(fee × part / whole) in integers; 0 when there is no whole to take a share of. */
export function scaledShareMinor(feeMinor: number, partMinor: number, wholeMinor: number): number {
  if (wholeMinor === 0) return 0;
  return Number((BigInt(feeMinor) * BigInt(partMinor)) / BigInt(wholeMinor));
}

/** The parts of an intent a capture is validated against. Every `PaymentIntentSnapshot` has them. */
export type CaptureBasis = Pick<PaymentIntentSnapshot, "state" | "chargeModel" | "amount" | "components" | "platformFee" | "amountCapturableMinor">;

/**
 * Is this capture one a provider may act on, GIVEN the intent it captures?
 * Returns the refusal, or null. Pure. The guard reads the intent and calls
 * this before the adapter's capture is reached.
 *
 * A full capture (`amountMinor: "full"`, `partial: null`) takes the original
 * components and the original fee. A PARTIAL capture states what the captured
 * amount is made of, and its fee is held to the ORIGINAL fee, scaled:
 *
 *   commission  ≤ floor(original commission × captured service / original service)
 *   payer fee   = the captured payer-fee component (which is ≤ the original)
 *   tax         ≤ floor(original platform tax × captured tax / original tax)
 *
 * Each cap is zero when its original component is zero. So an intent that was
 * all tip — commission 0 by the create-time rule — can never yield a fee on any
 * partial capture, and no capture can take more commission than the share of
 * the service it actually captured. Integer arithmetic throughout; the floor
 * favours the recipient.
 */
export function validateCapturePaymentIntent(provider: string, intent: CaptureBasis, req: CapturePaymentIntentRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isIntentHandle(req.intent)) return invalid("intent must name the intent, its charge model and its recipient");
  if (!isObject(intent) || !isObject(intent.components) || !isObject(intent.platformFee) || !isObject(intent.amount)) {
    return paymentFailed(provider, "provider_error", "the intent to capture could not be read", true);
  }
  if (intent.state !== "requires_capture") return paymentFailed(provider, "illegal_state", `a payment intent in state ${String(intent.state)} cannot be captured`);

  if (req.amountMinor === "full") {
    if (req.partial !== null) return invalid("a full capture takes the original components and fee; partial must be null");
    return null;
  }
  if (!isMinorUnits(req.amountMinor) || req.amountMinor === 0) {
    return paymentFailed(provider, "invalid_amount", "amountMinor must be a positive integer of minor units, or full");
  }
  if (req.amountMinor > intent.amountCapturableMinor) return paymentFailed(provider, "amount_exceeds_capturable", "cannot capture more than was authorised");
  const p = req.partial;
  if (!isObject(p)) return invalid("a capture of a stated amount must say what it is made of and the fee on it (partial)");
  const c = p.components;
  const f = p.platformFee;
  if (!isObject(c) || ![c.serviceMinor, c.payerFeeMinor, c.tipMinor, c.taxMinor].every(isMinorUnits)) {
    return paymentFailed(provider, "invalid_amount", "partial.components must be four non-negative integers of minor units");
  }
  if (!isObject(f) || ![f.commissionMinor, f.payerFeeMinor, f.taxMinor].every(isMinorUnits)) {
    return paymentFailed(provider, "invalid_amount", "partial.platformFee must be three non-negative integers of minor units");
  }
  if (c.serviceMinor + c.payerFeeMinor + c.tipMinor + c.taxMinor !== req.amountMinor) {
    return paymentFailed(provider, "invalid_amount", "partial.components do not sum to the captured amount");
  }
  const o = intent.components;
  if (c.serviceMinor > o.serviceMinor || c.payerFeeMinor > o.payerFeeMinor || c.tipMinor > o.tipMinor || c.taxMinor > o.taxMinor) {
    return paymentFailed(provider, "invalid_amount", "a captured component exceeds the original component");
  }
  const granular = offStep(
    provider,
    intent.amount.currency,
    [req.amountMinor, c.serviceMinor, c.payerFeeMinor, c.tipMinor, c.taxMinor, f.commissionMinor, f.payerFeeMinor, f.taxMinor],
    "the captured amount, each component and each part of the platform fee",
  );
  if (granular) return granular;

  if (intent.chargeModel === "platform") {
    if (platformFeeTotalMinor(f) !== 0) return invalid("a platform charge carries no separate platform fee");
    return null;
  }
  if (f.commissionMinor > scaledShareMinor(intent.platformFee.commissionMinor, c.serviceMinor, o.serviceMinor)) {
    return paymentFailed(
      provider,
      "fee_exceeds_commissionable_amount",
      "commission on a partial capture exceeds the original commission scaled to the captured share of the pre-tax service component; a captured tip carries none",
    );
  }
  if (f.payerFeeMinor !== c.payerFeeMinor) {
    return paymentFailed(provider, "invalid_amount", "partial.platformFee.payerFeeMinor must equal the captured payer-fee component");
  }
  if (f.taxMinor > scaledShareMinor(intent.platformFee.taxMinor, c.taxMinor, o.taxMinor)) {
    return paymentFailed(provider, "invalid_amount", "platform-remitted tax on a partial capture exceeds the original scaled to the captured tax");
  }
  return null;
}

/** What a VALID capture takes: the amount, its components and the fee. Call only after `validateCapturePaymentIntent` returned null. */
export function resolveCapture(intent: CaptureBasis, req: CapturePaymentIntentRequest): { amountMinor: number; components: AmountComponents; platformFee: PlatformFee } {
  if (req.amountMinor === "full" || req.partial === null) {
    return { amountMinor: intent.amountCapturableMinor, components: intent.components, platformFee: intent.platformFee };
  }
  return { amountMinor: req.amountMinor, components: req.partial.components, platformFee: req.partial.platformFee };
}

/** Shape check for a cancel request. Returns the refusal, or null. */
export function validateCancelPaymentIntent(provider: string, req: CancelPaymentIntentRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isIntentHandle(req.intent)) return invalid("intent must name the intent, its charge model and its recipient");
  if (!CANCEL_REASONS.includes(req.reason)) return invalid("reason is not one this contract knows");
  return null;
}

/**
 * Shape check for a refund request. Returns the refusal, or null. Who bears
 * the refund must be STATED: `refundPlatformFee` and `reverseTransfer` are both
 * required booleans, and `reverseTransfer` is only meaningful — and only
 * permitted — on a destination charge.
 */
export function validateRefundPayment(provider: string, req: RefundPaymentRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isIntentHandle(req.intent)) return invalid("intent must name the intent, its charge model and its recipient");
  if (!REFUND_REASONS.includes(req.reason)) return invalid("reason is not one this contract knows");
  if (typeof req.refundPlatformFee !== "boolean") return invalid("refundPlatformFee must be stated: true or false");
  if (typeof req.reverseTransfer !== "boolean") return invalid("reverseTransfer must be stated: true or false");
  if (req.reverseTransfer && req.intent.chargeModel !== "destination") {
    return invalid("reverseTransfer applies to destination charges only; a direct or platform charge has no transfer to reverse");
  }
  if (req.amountMinor !== "full" && (!isMinorUnits(req.amountMinor) || req.amountMinor === 0)) {
    return paymentFailed(provider, "invalid_amount", "amountMinor must be a positive integer of minor units, or full");
  }
  return null;
}

/** The parts of an intent a refund of a stated amount is validated against. */
export type RefundBasis = Pick<PaymentIntentSnapshot, "state" | "amount" | "amountCapturedMinor" | "amountRefundedMinor">;

/**
 * Is this refund one a provider may act on, GIVEN the intent it refunds?
 * Returns the refusal, or null. Pure. The request carries no currency, so the
 * amount's granularity and its bound can only be checked against the intent;
 * the guard reads the intent for a refund of a STATED amount and calls this
 * before the adapter is reached. (`full` needs neither check and is not read
 * for: a refund must not be held up by a read that fails.)
 */
export function validateRefundAgainstIntent(provider: string, intent: RefundBasis, req: RefundPaymentRequest): PaymentRefusal | null {
  if (!isObject(intent) || !isObject(intent.amount)) return paymentFailed(provider, "provider_error", "the intent to refund could not be read", true);
  if (intent.state !== "succeeded") return paymentFailed(provider, "illegal_state", `a payment intent in state ${String(intent.state)} has nothing captured to refund`);
  const remaining = intent.amountCapturedMinor - intent.amountRefundedMinor;
  if (remaining <= 0) return paymentFailed(provider, "amount_exceeds_refundable", "cannot refund more than was captured and not yet refunded");
  if (req.amountMinor === "full") return null;
  if (req.amountMinor > remaining) return paymentFailed(provider, "amount_exceeds_refundable", "cannot refund more than was captured and not yet refunded");
  // The remainder may always be refunded whole, whatever its granularity.
  if (req.amountMinor === remaining) return null;
  return offStep(provider, intent.amount.currency, [req.amountMinor], "the refunded amount");
}

/** Shape check for returning a stated fee. Returns the refusal, or null. */
export function validateReturnPlatformFee(provider: string, req: ReturnPlatformFeeRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isIntentHandle(req.intent)) return invalid("intent must name the intent, its charge model and its recipient");
  if (!isMinorUnits(req.totalReturnedMinor)) return paymentFailed(provider, "invalid_amount", "totalReturnedMinor must be a non-negative integer of minor units");
  return null;
}

/** May this fee be returned, GIVEN the charge it was taken on? Only beside a refund or for a lost dispute, and never more than was collected. Pure. */
export function validateFeeReturnAgainstIntent(
  provider: string,
  intent: Pick<PaymentIntentSnapshot, "amountRefundedMinor" | "platformFeeCollectedMinor">,
  req: ReturnPlatformFeeRequest,
): PaymentRefusal | null {
  if (intent.amountRefundedMinor <= 0 && req.lostDispute !== true) return paymentFailed(provider, "illegal_state", "nothing has been refunded on this charge, so no fee goes back");
  if (req.totalReturnedMinor > intent.platformFeeCollectedMinor) return paymentFailed(provider, "amount_exceeds_refundable", "cannot return more of the platform's fee than was collected");
  if (intent.amountRefundedMinor < (req.refundedAtLeastMinor ?? 0)) return paymentUnavailable(provider, "provider_unreachable", "less is refunded on this charge than is recorded: a refund failed, and its report is still to come", true);
  return null;
}

/** Shape check for a payout request. Returns the refusal, or null. */
export function validateRequestPayout(provider: string, req: RequestPayoutRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (req.kind !== "transfer" && req.kind !== "payout") return invalid("kind must be transfer or payout");
  if (!nonEmpty(req.recipientRef)) return invalid("recipientRef is required");
  if (!isObject(req.reference) || !nonEmpty(req.reference.kind) || !nonEmpty(req.reference.id)) {
    return invalid("reference needs a kind and an id");
  }
  if (!isObject(req.amount)) return invalid("amount is required");
  if (!isCurrencyCode(req.amount.currency)) return paymentFailed(provider, "invalid_currency", "amount.currency must be an ISO 4217 code in upper case");
  if (!isMinorUnits(req.amount.amountMinor) || req.amount.amountMinor === 0) {
    return paymentFailed(provider, "invalid_amount", "amount.amountMinor must be a positive integer of minor units");
  }
  return offStep(provider, req.amount.currency, [req.amount.amountMinor], "the amount");
}

/** Shape check for a hold / release / reverse request. Returns the refusal, or null. */
export function validateReverseOrHoldPayout(provider: string, req: ReverseOrHoldPayoutRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!isPayoutHandle(req.payout)) return invalid("payout must name the payout, its kind and its recipient");
  if (req.action !== "hold" && req.action !== "release" && req.action !== "reverse") return invalid("action must be hold, release or reverse");
  if (req.amountMinor === "full") return null;
  if (!isMinorUnits(req.amountMinor) || req.amountMinor === 0) {
    return paymentFailed(provider, "invalid_amount", "amountMinor must be a positive integer of minor units, or full");
  }
  if (req.action !== "reverse" || req.payout.kind !== "transfer") {
    return invalid("only the reversal of a transfer may be partial; every other action takes amountMinor: full");
  }
  return null;
}

/** Shape check for a recipient request. Returns the refusal, or null. */
export function validateCreateRecipient(provider: string, req: CreateRecipientRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!nonEmpty(req.profileId)) return invalid("profileId is required");
  if (!isCountryCode(req.country)) return invalid("country must be an ISO 3166-1 alpha-2 code in upper case");
  if (req.entityType !== "individual" && req.entityType !== "company") return invalid("entityType must be individual or company");
  if (!isCurrencyCode(req.settlementCurrency)) return paymentFailed(provider, "invalid_currency", "settlementCurrency must be an ISO 4217 code in upper case");
  if (!nonEmpty(req.returnUrl) || !nonEmpty(req.refreshUrl)) return invalid("returnUrl and refreshUrl are required");
  return null;
}

/** Shape check for an onboarding-link request. Returns the refusal, or null. */
export function validateRecipientOnboardingLink(provider: string, req: RecipientOnboardingLinkRequest): PaymentRefusal | null {
  const invalid = (detail: string) => paymentFailed(provider, "invalid_request", detail);
  if (!isObject(req)) return invalid("request is not an object");
  if (!isIdempotencyKey(req.idempotencyKey)) return invalid("idempotencyKey must be a non-empty string of at most 255 characters");
  if (!nonEmpty(req.recipientRef)) return invalid("recipientRef is required");
  if (!nonEmpty(req.returnUrl) || !nonEmpty(req.refreshUrl)) return invalid("returnUrl and refreshUrl are required");
  return null;
}

/** Shape check for a webhook delivery. Returns the refusal, or null. */
export function validateWebhookDelivery(provider: string, delivery: WebhookDelivery): PaymentRefusal | null {
  if (!isObject(delivery) || typeof delivery.rawBody !== "string" || !isObject(delivery.headers)) {
    return paymentFailed(provider, "webhook_malformed", "a delivery needs the raw body as a string and its headers");
  }
  if (delivery.endpoint !== "platform" && delivery.endpoint !== "connect") {
    return paymentFailed(provider, "webhook_malformed", "a delivery must say which endpoint it arrived on: platform or connect");
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Shapes of what a provider hands back
// ─────────────────────────────────────────────────────────────────────────────

const isIsoInstant = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

export function isPaymentIntentSnapshot(v: unknown): v is PaymentIntentSnapshot {
  return (
    isObject(v) && nonEmpty(v["intentRef"]) && PAYMENT_INTENT_STATES.includes(v["state"] as PaymentIntentState) && isMoney(v["amount"]) &&
    CHARGE_MODELS.includes(v["chargeModel"] as ChargeModel) && isObject(v["components"]) && isObject(v["platformFee"]) &&
    isMinorUnits(v["amountCapturableMinor"]) && isMinorUnits(v["amountCapturedMinor"]) && isMinorUnits(v["amountRefundedMinor"]) &&
    isMinorUnits(v["platformFeeCollectedMinor"]) && isMinorUnits(v["platformFeeRefundedMinor"]) &&
    typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isRefundSnapshot(v: unknown): v is RefundSnapshot {
  return (
    isObject(v) && nonEmpty(v["refundRef"]) && nonEmpty(v["intentRef"]) && REFUND_STATES.includes(v["state"] as RefundState) && isMoney(v["amount"]) &&
    typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isRecipientSnapshot(v: unknown): v is RecipientSnapshot {
  return (
    isObject(v) && nonEmpty(v["recipientRef"]) && ONBOARDING_STATES.includes(v["onboarding"] as RecipientOnboardingState) && isCountryCode(v["country"]) &&
    typeof v["chargesEnabled"] === "boolean" && typeof v["payoutsEnabled"] === "boolean" && typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isPayoutSnapshot(v: unknown): v is PayoutSnapshot {
  return (
    isObject(v) && nonEmpty(v["payoutRef"]) && nonEmpty(v["recipientRef"]) && (v["kind"] === "transfer" || v["kind"] === "payout") &&
    PAYOUT_STATES.includes(v["state"] as PayoutState) && isMoney(v["amount"]) && isMinorUnits(v["amountReversedMinor"]) &&
    typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isDisputeSnapshot(v: unknown): v is DisputeSnapshot {
  return (
    isObject(v) && nonEmpty(v["disputeRef"]) && nonEmpty(v["intentRef"]) && DISPUTE_STATES.includes(v["state"] as DisputeState) && isMoney(v["amount"]) &&
    typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isUnreadableDispute(v: unknown): v is UnreadableDispute {
  return (
    isObject(v) && v["unreadable"] === true && nonEmpty(v["disputeRef"]) && nonEmpty(v["intentRef"]) &&
    (v["state"] === null || DISPUTE_STATES.includes(v["state"] as DisputeState)) && (v["amountMinor"] === null || isMinorUnits(v["amountMinor"])) &&
    (v["currency"] === null || (typeof v["currency"] === "string" && /^[A-Z]{3}$/.test(v["currency"]))) && typeof v["livemode"] === "boolean" && isIsoInstant(v["updatedAt"])
  );
}

export function isDisputeReading(v: unknown): v is DisputeReading {
  return isObject(v) && isDisputeSnapshot(v["dispute"]) && isPaymentIntentSnapshot(v["intent"]) &&
    Array.isArray(v["requestIds"]) && v["requestIds"].every(nonEmpty) && isIsoInstant(v["checkedAt"]);
}

export function isRefundSearch(v: unknown): v is RefundSearch {
  return (
    isObject(v) && isPaymentIntentSnapshot(v["intent"]) && (v["refund"] === null || isRefundSnapshot(v["refund"])) && typeof v["complete"] === "boolean" &&
    Array.isArray(v["seen"]) && v["seen"].every((s) => isObject(s) && nonEmpty(s["refundRef"]) && REFUND_STATES.includes(s["state"] as RefundState) &&
      isMoney(s["amount"]) && (s["requestKey"] === null || nonEmpty(s["requestKey"])) && isIsoInstant(s["createdAt"])) &&
    Array.isArray(v["requestIds"]) && v["requestIds"].every(nonEmpty) && isIsoInstant(v["checkedAt"])
  );
}

const isReference = (v: unknown): v is PaymentReference => isObject(v) && nonEmpty(v["kind"]) && nonEmpty(v["id"]);

export function isPayoutSearch(v: unknown): v is PayoutSearch {
  return (
    isObject(v) && nonEmpty(v["recipientRef"]) && typeof v["complete"] === "boolean" && typeof v["livemode"] === "boolean" &&
    Array.isArray(v["matches"]) && v["matches"].every(isPayoutSnapshot) &&
    Array.isArray(v["seen"]) && v["seen"].every((s) => isObject(s) && nonEmpty(s["payoutRef"]) && PAYOUT_STATES.includes(s["state"] as PayoutState) &&
      Number.isSafeInteger(s["amountMinor"]) && isCurrencyCode(s["currency"]) && (s["reference"] === null || isReference(s["reference"]))) &&
    Array.isArray(v["requestIds"]) && v["requestIds"].every(nonEmpty) && isIsoInstant(v["checkedAt"])
  );
}

function isOnboardingLink(v: unknown): v is RecipientOnboardingLink {
  return isObject(v) && nonEmpty(v["recipientRef"]) && nonEmpty(v["url"]) && isIsoInstant(v["expiresAt"]);
}

/** Is this a webhook body the contract models, WITH the snapshot its kind promises? */
export function isPaymentWebhookBody(v: unknown): v is PaymentWebhookBody {
  if (!isObject(v)) return false;
  switch (v["kind"]) {
    case "payment_intent":
      return isPaymentIntentSnapshot(v["intent"]);
    case "refund":
      return isRefundSnapshot(v["refund"]);
    case "recipient":
      return isRecipientSnapshot(v["recipient"]);
    case "payout":
      return isPayoutSnapshot(v["payout"]);
    case "dispute":
      return isDisputeSnapshot(v["dispute"]);
    case "dispute_unreadable":
      return isUnreadableDispute(v["dispute"]);
    case "ignored":
      return true;
    default:
      return false;
  }
}

export function isPaymentWebhookEvent(v: unknown): v is PaymentWebhookEvent {
  return (
    isObject(v) && nonEmpty(v["provider"]) && nonEmpty(v["providerEventId"]) && typeof v["providerEventType"] === "string" &&
    (v["endpoint"] === "platform" || v["endpoint"] === "connect") && typeof v["livemode"] === "boolean" && isIsoInstant(v["occurredAt"]) &&
    (v["accountRef"] === null || nonEmpty(v["accountRef"])) && isPaymentWebhookBody(v["body"])
  );
}

function isCapabilities(v: unknown): v is PaymentProviderCapabilities {
  if (!isObject(v) || !Array.isArray(v["chargeModels"]) || !v["chargeModels"].every((m) => CHARGE_MODELS.includes(m as ChargeModel))) return false;
  return Object.keys(NO_PAYMENT_CAPABILITIES).every((k) => k === "chargeModels" || typeof v[k] === "boolean");
}

function isMarketSupport(v: unknown): v is MarketSupport {
  return (
    isObject(v) && typeof v["supported"] === "boolean" && typeof v["recipientCountry"] === "string" &&
    Array.isArray(v["chargeModels"]) && v["chargeModels"].every((m) => CHARGE_MODELS.includes(m as ChargeModel)) &&
    Array.isArray(v["settlementCurrencies"]) && v["settlementCurrencies"].every(isCurrencyCode) &&
    (v["presentmentCurrencySupported"] === null || typeof v["presentmentCurrencySupported"] === "boolean")
  );
}

/** What each operation's `value` must be when it answers `ok` (or carries a value on another status). */
const VALUE_SHAPE: Record<PaymentProviderOperation, (v: unknown) => boolean> = {
  createPaymentIntent: isPaymentIntentSnapshot,
  confirmPaymentIntent: isPaymentIntentSnapshot,
  capturePaymentIntent: isPaymentIntentSnapshot,
  cancelPaymentIntent: isPaymentIntentSnapshot,
  getPaymentIntent: isPaymentIntentSnapshot,
  refundPayment: isRefundSnapshot,
  returnPlatformFee: isPaymentIntentSnapshot,
  createRecipient: isRecipientSnapshot,
  createRecipientOnboardingLink: isOnboardingLink,
  validateRecipient: isRecipientSnapshot,
  requestPayout: isPayoutSnapshot,
  getPayoutStatus: isPayoutSnapshot,
  reverseOrHoldPayout: isPayoutSnapshot,
  verifyAndParseWebhook: isPaymentWebhookEvent,
};

/**
 * Is `v` a well-formed answer for `operation`? The envelope must be one of the
 * five statuses with a reason from the closed unions, and any value it carries
 * must be the shape that operation promises.
 */
export function isPaymentResultFor(operation: PaymentProviderOperation, v: unknown): v is PaymentResult<unknown> {
  if (!isObject(v) || !nonEmpty(v["provider"])) return false;
  const value = VALUE_SHAPE[operation];
  const reason = v["reason"];
  switch (v["status"]) {
    case "ok":
      return value(v["value"]);
    case "declined":
      return (DECLINE_REASONS as readonly unknown[]).includes(reason) && typeof v["detail"] === "string" && (v["value"] === null || value(v["value"]));
    case "requires_action":
      return (ACTION_REASONS as readonly unknown[]).includes(reason) && typeof v["detail"] === "string" && isObject(v["action"]) && typeof v["action"]["kind"] === "string" && value(v["value"]);
    case "failed":
      return (FAILURE_REASONS as readonly unknown[]).includes(reason) && typeof v["detail"] === "string" && typeof v["retriable"] === "boolean";
    case "unavailable":
      return (UNAVAILABLE_REASONS as readonly unknown[]).includes(reason) && typeof v["detail"] === "string" && typeof v["retriable"] === "boolean";
    default:
      return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Providers that only refuse, and the guard every adapter runs behind
// ─────────────────────────────────────────────────────────────────────────────

export const NONE_PAYMENT_PROVIDER_ID = "none" as const;

/**
 * A provider whose every operation answers one `unavailable` refusal. It opens
 * no socket, reads no credential and no argument, and holds no state.
 */
export function refusingPaymentProvider(id: string, reason: UnavailableReason, detail: string, retriable = false): PaymentProvider {
  const refuse = <T>(): Promise<PaymentResult<T>> => Promise.resolve(paymentUnavailable(id, reason, detail, retriable));
  return Object.freeze({
    id,
    capabilities: () => NO_PAYMENT_CAPABILITIES,
    marketSupport: (query: MarketQuery) => unsupportedMarket(id, query, "no_provider"),
    createPaymentIntent: () => refuse<PaymentIntentSnapshot>(),
    confirmPaymentIntent: () => refuse<PaymentIntentSnapshot>(),
    capturePaymentIntent: () => refuse<PaymentIntentSnapshot>(),
    cancelPaymentIntent: () => refuse<PaymentIntentSnapshot>(),
    getPaymentIntent: () => refuse<PaymentIntentSnapshot>(),
    refundPayment: () => refuse<RefundSnapshot>(),
    returnPlatformFee: () => refuse<PaymentIntentSnapshot>(),
    createRecipient: () => refuse<RecipientSnapshot>(),
    createRecipientOnboardingLink: () => refuse<RecipientOnboardingLink>(),
    validateRecipient: () => refuse<RecipientSnapshot>(),
    requestPayout: () => refuse<PayoutSnapshot>(),
    getPayoutStatus: () => refuse<PayoutSnapshot>(),
    reverseOrHoldPayout: () => refuse<PayoutSnapshot>(),
    verifyAndParseWebhook: () => refuse<PaymentWebhookEvent>(),
  });
}

const PAYMENTS_DISABLED_DETAIL =
  "No payment provider is configured (PAYMENT_PROVIDER is unset or `none`). Nothing is charged, refunded or paid out.";

/** The no-money provider: the default. Every operation answers `unavailable / payments_disabled`. */
export const NONE_PAYMENT_PROVIDER: PaymentProvider = refusingPaymentProvider(NONE_PAYMENT_PROVIDER_ID, "payments_disabled", PAYMENTS_DISABLED_DETAIL);

/** Only a short token of letters, digits, `_`, `.` and `-` is ever echoed from a thrown value. */
const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,40}$/;

/** `v` if it is a short safe token, else a fixed marker. Nothing thrown or configured is echoed past this. */
export function safeToken(v: unknown, otherwise = "unrecognised"): string {
  return typeof v === "string" && SAFE_TOKEN.test(v) ? v : otherwise;
}

/**
 * Turn anything an adapter threw into a tagged result. A sandbox-guard refusal
 * (`lib/paymentsMode.ts`) keeps its meaning; everything else is
 * `failed / provider_error`, retriable, with the error's NAME and stable `code`
 * only — and those only when each is a short token of a safe charset, because a
 * message, a name or a code may quote a request, and a request may hold a
 * credential.
 */
export function paymentResultFromThrown(provider: string, err: unknown): PaymentRefusal {
  if (isPaymentsLiveModeRefusal(err)) {
    const refusal: unknown = (err as { decision?: { refusal?: unknown } }).decision?.refusal;
    const reason: UnavailableReason =
      refusal === "unknown_key_prefix"
        ? "unknown_key_prefix"
        : refusal === "key_absent"
          ? "key_absent"
          : refusal === "live_event_not_allowed"
            ? "livemode_not_allowed"
            : "live_key_not_allowed";
    return paymentUnavailable(provider, reason, "refused by the sandbox-only guard before any request was sent");
  }
  const name = err instanceof Error ? safeToken(err.name, "Error") : typeof err;
  const rawCode = isObject(err) ? err["code"] : undefined;
  const code = typeof rawCode === "string" && SAFE_TOKEN.test(rawCode) ? ` code=${rawCode}` : "";
  return paymentFailed(provider, "provider_error", `the provider adapter threw (${name}${code})`, true);
}

/**
 * Wrap a provider so that NOTHING it does can escape as an exception or as a
 * value that is not the contract's:
 *
 *   • before every operation `precheck` may refuse (the registry's key check);
 *   • the request is shape-checked by the shared validators BEFORE the adapter
 *     is reached, and a capture — and a refund of a stated amount — is checked
 *     against the intent it acts on (the guard reads the intent first), so the
 *     fee, bound and granularity rules hold whatever the adapter does;
 *   • a throw, a rejected promise, `undefined`, a missing method, or an answer
 *     that is not a well-formed result for that operation becomes
 *     `failed / provider_error`;
 *   • `capabilities()` and `marketSupport()` are guarded too: an adapter that
 *     throws there, or answers nonsense, has no capabilities and supports no
 *     market.
 *
 * The registry hands out only guarded providers.
 */
export function guardPaymentProvider(inner: PaymentProvider, precheck: () => PaymentRefusal | null): PaymentProvider {
  const target: Record<string, unknown> = isObject(inner) ? (inner as unknown as Record<string, unknown>) : {};
  const id = safeToken(target["id"], "unknown");
  const malformed = (operation: PaymentProviderOperation) =>
    paymentFailed(id, "provider_error", `the provider adapter returned something that is not a ${operation} result`, true);

  /** Call the adapter's own method and shape-check what comes back. Never throws. */
  const call = async (operation: PaymentProviderOperation, arg: unknown): Promise<PaymentResult<unknown>> => {
    try {
      const method = target[operation];
      if (typeof method !== "function") return paymentFailed(id, "provider_error", `the provider adapter does not implement ${operation}`);
      const answer: unknown = await (method as (a: unknown) => unknown).call(inner, arg);
      return isPaymentResultFor(operation, answer) ? answer : malformed(operation);
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  const run = <A, T>(operation: PaymentProviderOperation, validate: ((arg: A) => PaymentRefusal | null) | null) =>
    async (arg: A): Promise<PaymentResult<T>> => {
      try {
        const refusal = precheck() ?? (validate ? validate(arg) : null);
        if (refusal) return refusal;
        return (await call(operation, arg)) as PaymentResult<T>;
      } catch (err) {
        return paymentResultFromThrown(id, err);
      }
    };

  const capture = async (req: CapturePaymentIntentRequest): Promise<PaymentResult<PaymentIntentSnapshot>> => {
    try {
      const refusal = precheck();
      if (refusal) return refusal;
      if (!isObject(req) || !isIntentHandle(req.intent)) return paymentFailed(id, "invalid_request", "intent must name the intent, its charge model and its recipient");
      const read = await call("getPaymentIntent", req.intent);
      if (read.status !== "ok") {
        return read.status === "failed" || read.status === "unavailable" ? read : paymentFailed(id, "provider_error", "the intent to capture could not be read", true);
      }
      const invalid = validateCapturePaymentIntent(id, read.value as PaymentIntentSnapshot, req);
      if (invalid) return invalid;
      return (await call("capturePaymentIntent", req)) as PaymentResult<PaymentIntentSnapshot>;
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  const refund = async (req: RefundPaymentRequest): Promise<PaymentResult<RefundSnapshot>> => {
    try {
      const refusal = precheck() ?? validateRefundPayment(id, req);
      if (refusal) return refusal;
      // Looking up sends nothing, so there is no amount to check against what is left.
      if (req.amountMinor !== "full" && req.lookupOnly !== true) {
        const read = await call("getPaymentIntent", req.intent);
        if (read.status !== "ok") {
          return paymentNotSent(read.status === "failed" || read.status === "unavailable" ? read : paymentFailed(id, "provider_error", "the intent to refund could not be read", true));
        }
        const intent = read.value as PaymentIntentSnapshot;
        const invalid = validateRefundAgainstIntent(id, intent, req);
        // What is left may be short because THIS request already took effect and its reply was lost. Only the provider
        // can tell that from a second refund, by the request's key; it answers with the first one, or refuses the amount.
        const mayBeRepeat = invalid?.status === "failed" && invalid.reason === "amount_exceeds_refundable" && req.amountMinor <= intent.amountRefundedMinor;
        if (invalid && !mayBeRepeat) return invalid;
      }
      return (await call("refundPayment", req)) as PaymentResult<RefundSnapshot>;
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  /** Optional, so it is not one of the operations every adapter answers; guarded like them. */
  const findRefund = async (req: FindRefundRequest): Promise<PaymentResult<RefundSearch>> => {
    try {
      const refusal = precheck();
      if (refusal) return refusal;
      if (!isObject(req) || !isIntentHandle(req.intent) || !isIdempotencyKey(req.requestKey) || (req.refundRef !== null && !nonEmpty(req.refundRef))) {
        return paymentFailed(id, "invalid_request", "a refund is looked for by its charge and the key it was asked under");
      }
      const answer: unknown = await (target["findRefund"] as (r: FindRefundRequest) => unknown).call(inner, req);
      const refused = isObject(answer) && (answer["status"] === "failed" || answer["status"] === "unavailable") && isPaymentResultFor("refundPayment", answer);
      if (refused || (isObject(answer) && answer["status"] === "ok" && isRefundSearch(answer["value"]))) return answer as unknown as PaymentResult<RefundSearch>;
      return paymentFailed(id, "provider_error", "the provider adapter returned something that is not a refund search", true);
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  const findDispute = async (req: FindDisputeRequest): Promise<PaymentResult<DisputeReading>> => {
    try {
      const refusal = precheck();
      if (refusal) return refusal;
      if (!isObject(req) || !isIntentHandle(req.intent) || !nonEmpty(req.disputeRef)) return paymentFailed(id, "invalid_request", "a dispute is read by its charge and its reference");
      const answer: unknown = await (target["findDispute"] as (r: FindDisputeRequest) => unknown).call(inner, req);
      const refused = isObject(answer) && (answer["status"] === "failed" || answer["status"] === "unavailable") && isPaymentResultFor("getPaymentIntent", answer);
      if (refused || (isObject(answer) && answer["status"] === "ok" && isDisputeReading(answer["value"]))) return answer as unknown as PaymentResult<DisputeReading>;
      return paymentFailed(id, "provider_error", "the provider adapter returned something that is not a dispute", true);
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  const findPayout = async (req: FindPayoutRequest): Promise<PaymentResult<PayoutSearch>> => {
    try {
      const refusal = precheck();
      if (refusal) return refusal;
      if (!isObject(req) || !nonEmpty(req.recipientRef) || (req.reference !== null && !isReference(req.reference)) || (req.since !== null && !isIsoInstant(req.since))) {
        return paymentFailed(id, "invalid_request", "a payout is looked for by its recipient and the platform's reference");
      }
      const answer: unknown = await (target["findPayout"] as (r: FindPayoutRequest) => unknown).call(inner, req);
      const refused = isObject(answer) && (answer["status"] === "failed" || answer["status"] === "unavailable") && isPaymentResultFor("getPayoutStatus", answer);
      if (refused || (isObject(answer) && answer["status"] === "ok" && isPayoutSearch(answer["value"]))) return answer as unknown as PaymentResult<PayoutSearch>;
      return paymentFailed(id, "provider_error", "the provider adapter returned something that is not a payout search", true);
    } catch (err) {
      return paymentResultFromThrown(id, err);
    }
  };

  return Object.freeze({
    id,
    ...(typeof target["findRefund"] === "function" && { findRefund }),
    ...(typeof target["findDispute"] === "function" && { findDispute }),
    ...(typeof target["findPayout"] === "function" && { findPayout }),
    capabilities: (): PaymentProviderCapabilities => {
      try {
        const method = target["capabilities"];
        const answer: unknown = typeof method === "function" ? (method as () => unknown).call(inner) : undefined;
        return isCapabilities(answer) ? answer : NO_PAYMENT_CAPABILITIES;
      } catch {
        return NO_PAYMENT_CAPABILITIES;
      }
    },
    marketSupport: (query: MarketQuery): MarketSupport => {
      const asked: MarketQuery = { recipientCountry: isObject(query) && typeof query.recipientCountry === "string" ? query.recipientCountry : "", presentmentCurrency: isObject(query) ? query.presentmentCurrency : null };
      try {
        const method = target["marketSupport"];
        const answer: unknown = typeof method === "function" ? (method as (q: MarketQuery) => unknown).call(inner, query) : undefined;
        return isMarketSupport(answer) ? answer : unsupportedMarket(id, asked, "provider_error");
      } catch {
        return unsupportedMarket(id, asked, "provider_error");
      }
    },
    createPaymentIntent: run<CreatePaymentIntentRequest, PaymentIntentSnapshot>("createPaymentIntent", (r) => validateCreatePaymentIntent(id, r)),
    confirmPaymentIntent: run<ConfirmPaymentIntentRequest, PaymentIntentSnapshot>("confirmPaymentIntent", (r) => validateConfirmPaymentIntent(id, r)),
    capturePaymentIntent: capture,
    cancelPaymentIntent: run<CancelPaymentIntentRequest, PaymentIntentSnapshot>("cancelPaymentIntent", (r) => validateCancelPaymentIntent(id, r)),
    getPaymentIntent: run<IntentHandle, PaymentIntentSnapshot>("getPaymentIntent", (h) => (isIntentHandle(h) ? null : paymentFailed(id, "invalid_request", "intent must name the intent, its charge model and its recipient"))),
    refundPayment: refund,
    returnPlatformFee: run<ReturnPlatformFeeRequest, PaymentIntentSnapshot>("returnPlatformFee", (r) => validateReturnPlatformFee(id, r)),
    createRecipient: run<CreateRecipientRequest, RecipientSnapshot>("createRecipient", (r) => validateCreateRecipient(id, r)),
    createRecipientOnboardingLink: run<RecipientOnboardingLinkRequest, RecipientOnboardingLink>("createRecipientOnboardingLink", (r) => validateRecipientOnboardingLink(id, r)),
    validateRecipient: run<string, RecipientSnapshot>("validateRecipient", (ref) => (nonEmpty(ref) ? null : paymentFailed(id, "invalid_request", "recipientRef is required"))),
    requestPayout: run<RequestPayoutRequest, PayoutSnapshot>("requestPayout", (r) => validateRequestPayout(id, r)),
    getPayoutStatus: run<PayoutHandle, PayoutSnapshot>("getPayoutStatus", (h) => (isPayoutHandle(h) ? null : paymentFailed(id, "invalid_request", "payout must name the payout, its kind and its recipient"))),
    reverseOrHoldPayout: run<ReverseOrHoldPayoutRequest, PayoutSnapshot>("reverseOrHoldPayout", (r) => validateReverseOrHoldPayout(id, r)),
    verifyAndParseWebhook: run<WebhookDelivery, PaymentWebhookEvent>("verifyAndParseWebhook", (d) => validateWebhookDelivery(id, d)),
  });
}
