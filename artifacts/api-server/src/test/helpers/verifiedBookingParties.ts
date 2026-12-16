/**
 * A fixture for the booking-creation tests whose SUBJECT is another gate (kill
 * switches, launch controls, blocks, rollout, parity between the five paths).
 *
 * Since 2026-10-05 every creation path also requires BOTH people to hold a
 * current REAL identity verification, be verified adults, and carry no Trust
 * restriction covering the action (lib/rentBuddyIdentityEligibility.ts — owner
 * ruling 2026-10-04, "No unverified bookings"). Those suites' hand-rolled fakes
 * predate the rule and answer nothing for it, so every booking they expected to
 * reach a LATER gate now stops at this one. This wrapper states the missing
 * fact — "these people are verified" — in the shape the real readers query, and
 * nothing else:
 *
 *   identity_verifications, selected with CURRENT_VERIFICATION_COLUMNS
 *     -> one live, verified, adult attempt for a listed user, else none
 *   profiles, selected as exactly "verification_level"
 *     -> 'id_verified' for a listed user (other profiles selects pass through)
 *   trust_restrictions (select "restriction_type")
 *     -> the user's active restriction types from `restrictions`, else none
 *   payment_parties (select "id") + rent_buddy_payment_recipients
 *     -> a listed user has a recipient at the local fake payment provider,
 *        a matching stored capability observation and a writable refresh row.
 *        An unlisted user has no party. The payments option can withhold proof.
 *
 * Every other query — including the verified-MINOR read
 * (lib/travelerVerification.ts readVerifiedAgeSignal, a different select) —
 * reaches the suite's own fake untouched, so a suite that seeds a minor still
 * gets its refusal. The REAL readers run: this supplies rows, it does not stub
 * the decision. `test/rentBuddyIdentityEligibility.test.ts` proves the decision
 * itself, including every refusal.
 */
import { before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { sharedFakePaymentProvider } from "../../services/payments/providerRegistry.js";
import { CURRENT_VERIFICATION_COLUMNS } from "../../services/identityVerification/currentVerification.js";

type Row = Record<string, unknown>;

// These route suites run in isolated node:test workers. Select the registered
// local provider for their duration. Its normal environment guard still runs.
const previousProvider = process.env["PAYMENT_PROVIDER"];
before(() => { process.env["PAYMENT_PROVIDER"] = "fake"; });
after(() => {
  if (previousProvider === undefined) delete process.env["PAYMENT_PROVIDER"];
  else process.env["PAYMENT_PROVIDER"] = previousProvider;
});

function rowsBuilder(rowsFor: (filters: Record<string, unknown>) => Row[] | Promise<Row[]>) {
  const filters: Record<string, unknown> = {};
  let single = false;
  let limit = Infinity;
  const result = async () => {
    const rows = (await rowsFor(filters)).slice(0, limit);
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
  };
  const q: any = {
    select: () => q,
    eq: (c: string, v: unknown) => { filters[c] = v; return q; },
    in: () => q,
    is: () => q,
    or: () => q,
    order: () => q,
    limit: (n: number) => { limit = n; return q; },
    maybeSingle: async () => { single = true; return result(); },
    single: async () => { single = true; return result(); },
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
  };
  return q;
}

export interface VerifiedPartiesOptions {
  /** Active Trust restriction types per user id (e.g. { [buddy]: ["hosting"] }). */
  restrictions?: Record<string, string[]>;
  /** The buddy's payment-provider state per user id, when it is not "ready" (the default for a listed user). */
  payments?: Record<string, "no_party" | "no_recipient" | "onboarding_incomplete" | "charges_disabled" | "capability_inactive" | "provider_revoked" | "unreadable">;
}

/**
 * Wrap a fake supabase client so the listed users read as verified adults. The
 * wrapper keeps every other property of the client (auth, rpc, …).
 */
export function withVerifiedBookingParties<C extends { from: (t: string) => any }>(
  client: C,
  verifiedUserIds: readonly string[] | "everyone",
  options: VerifiedPartiesOptions = {},
): C {
  const listed = new Set(verifiedUserIds === "everyone" ? [] : verifiedUserIds);
  const verified = { has: (id: string) => verifiedUserIds === "everyone" || listed.has(id) };
  const wrapped = Object.create(client) as C;
  const paymentTable = paymentFixture(verified, options);
  (wrapped as any).from = (table: string) => {
    if (table === "payment_parties" || table === "rent_buddy_payment_recipients") return paymentTable(table);
    const inner = client.from(table);
    if (table !== "identity_verifications" && table !== "profiles" && table !== "trust_restrictions") return inner;
    const select = (columns?: string, ...rest: unknown[]) => {
      if (table === "identity_verifications" && columns === CURRENT_VERIFICATION_COLUMNS) {
        return rowsBuilder((f) =>
          verified.has(String(f["user_id"]))
            ? [{
                id: `iv-${String(f["user_id"])}`, provider: "stripe", provider_mode: "live", status: "verified",
                is_over_18: true, document_country: "US", verified_at: "2026-09-01T00:00:00.000Z", created_at: "2026-09-01T00:00:00.000Z",
              }]
            : [],
        );
      }
      if (table === "profiles" && columns === "verification_level") {
        return rowsBuilder((f) => (verified.has(String(f["id"])) ? [{ verification_level: "id_verified" }] : [{ verification_level: "none" }]));
      }
      if (table === "trust_restrictions" && columns === "restriction_type") {
        return rowsBuilder((f) => (options.restrictions?.[String(f["user_id"])] ?? []).map((t) => ({ restriction_type: t })));
      }
      return inner.select(columns, ...rest);
    };
    // A Proxy, not a spread: the suites' fakes keep state on `this`, and some are
    // class instances whose methods a spread would drop.
    return new Proxy(inner, {
      get(target, prop) {
        if (prop === "select") return select;
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  };
  return wrapped;
}

const PARTY_PREFIX = "party-";

/** One isolated set of stored recipient rows for this client, backed by the
 * same local provider instance the real route's registry consults. */
function paymentFixture(verified: { has(id: string): boolean }, options: VerifiedPartiesOptions) {
  const accounts = new Map<string, Promise<Row>>();
  async function seed(id: string): Promise<Row> {
    const provider = sharedFakePaymentProvider();
    if (!provider) throw new Error("The local booking payment provider is unavailable");
    const created = await provider.createRecipient({
      idempotencyKey: randomUUID(), profileId: id, country: "US", settlementCurrency: "USD",
      entityType: "individual", returnUrl: "https://example.test/return", refreshUrl: "https://example.test/refresh",
    });
    if (created.status !== "requires_action" || !created.value) throw new Error("Failed to seed a local payment recipient");
    const ref = created.value.recipientRef;
    const snapshot = provider.control.setRecipientOnboarding(ref, "verified");
    const state = options.payments?.[id];
    if (state === "provider_revoked") provider.control.setRecipientOnboarding(ref, "restricted");
    return {
      party_id: `${PARTY_PREFIX}${id}`, provider: provider.id, recipient_ref: ref,
      country: snapshot.country, settlement_currency: snapshot.settlementCurrency,
      onboarding: state === "onboarding_incomplete" ? "in_progress" : snapshot.onboarding,
      charges_enabled: state === "charges_disabled" ? false : snapshot.chargesEnabled,
      payouts_enabled: snapshot.payoutsEnabled,
      transfers_active: state === "capability_inactive" ? false : snapshot.transfersActive,
      card_payments_active: snapshot.cardPaymentsActive,
      requirements_due: [...snapshot.requirementsDue], provider_updated_at: snapshot.updatedAt,
    };
  }

  return (table: string) => {
    let update: Row | undefined;
    const q = rowsBuilder(async (filters) => {
      if (table === "payment_parties") {
        const id = String(filters["profile_id"]);
        if (options.payments?.[id] === "unreadable") throw new Error("payment party read failed");
        return verified.has(id) && options.payments?.[id] !== "no_party" ? [{ id: `${PARTY_PREFIX}${id}` }] : [];
      }
      const partyId = String(filters["party_id"]);
      if (!partyId.startsWith(PARTY_PREFIX)) return [];
      const id = partyId.slice(PARTY_PREFIX.length);
      if (!verified.has(id) || options.payments?.[id] === "no_recipient") return [];
      if (!accounts.has(id)) accounts.set(id, seed(id));
      const row = await accounts.get(id)!;
      if (!Object.entries(filters).every(([column,value]) => row[column] === value)) return [];
      // The refresh is update-only and matches party, provider and account.
      if (update) Object.assign(row, update);
      return [row];
    });
    q.update = (patch: Row) => { update = patch; return q; };
    return q;
  };
}
