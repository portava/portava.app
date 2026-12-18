/**
 * Asking the identity provider to delete ITS copy, before we delete ours.
 *
 * ── WHY THIS IS A SEPARATE FILE AND NOT THREE LINES IN THE CASCADE ──────────
 * verified-foundation-plan.md V-7 reads: "Account-deletion flow calls
 * `provider.requestProviderDeletion()` **then** deletes the user's
 * `identity_verifications` rows."
 *
 * The word "then" is the whole requirement. `provider_verification_ref` is the
 * only handle anyone has on the provider's copy of the government-ID check; the
 * moment the row is deleted that handle is gone and the images at Stripe or
 * Persona become unredactable — by us, and by the user, permanently. So the
 * read, the request and the delete are ordered, and the ordering has to be
 * assertable from outside. It is, in
 * `src/test/verificationProviderErasure.test.ts`.
 *
 * `requestProviderDeletion` was declared at types.ts:101, implemented as a
 * no-op by the mock, mapped for both real vendors in providers.ts comments —
 * and called from nowhere in this repository. Erasure removed our opaque
 * reference and left the document with the vendor. That is the one part of a
 * user's data they cannot reach themselves.
 *
 * ── THE TWO FAILURE DIRECTIONS, AND WHY THEY ARE NOT SYMMETRIC ──────────────
 * This function THROWS on anything it cannot complete, so the caller's `step()`
 * records a named failure instead of a silent success. It does not, and must
 * not, decide what the caller does with that:
 *
 *   * A provider that is down must NOT block the erasure. A user's right to
 *     have Portava's copy deleted does not depend on a vendor being up, and
 *     refusing would keep their data here indefinitely for a reason that is not
 *     theirs. The cascade therefore records the failed step, raises a warning
 *     naming the refs, and proceeds.
 *   * An UNREADABLE `identity_verifications` is different in kind and is the
 *     reason `error` is bound below. supabase-js RESOLVES on a database error,
 *     so an unbound read makes a table that could not be read look exactly like
 *     a user who never verified — `data: null`, no rows, nothing to redact —
 *     and the rows would then be deleted having never been offered to the
 *     provider, with the step reporting ok.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IdentityVerificationProvider } from "./types.js";
import { getIdentityProvider } from "./providers.js";

export interface ProviderErasureResult {
  /** Opaque provider references found for this user, in read order. */
  refs: string[];
  /** How many the provider confirmed it would redact. */
  requested: number;
}

/**
 * Ask the configured provider to redact every verification reference this user
 * has. Returns the refs so the caller can name them if a later step fails.
 *
 * @param providerFactory injected only by tests; production always uses the
 *   env-driven factory, which refuses the mock in production (invariant 4).
 * @param journal present for a permanent deletion: each request is sent at most once. */
export async function requestProviderDeletionForUser(
  db: SupabaseClient,
  userId: string,
  providerFactory: () => IdentityVerificationProvider = getIdentityProvider, journal?: IdentityRedactionJournal,
): Promise<ProviderErasureResult> {
  const { data, error } = await db
    .from("identity_verifications")
    .select("id, provider, provider_verification_ref")
    .eq("user_id", userId)
    .not("provider_verification_ref", "is", null);

  if (error) {
    throw keepReferences(new Error(
      `read identity_verifications for provider erasure: ${error.message} — ` +
        `REFUSING to report 'nothing to redact' about a table that could not be read`,
    ));
  }

  const stored = ((data ?? []) as Array<{ provider?: string | null; provider_verification_ref?: string | null }>)
    .filter((r) => typeof r.provider_verification_ref === "string" && r.provider_verification_ref.length > 0);
  const targets = await redactionTargets(stored, journal), refs = targets.map((t) => t.reference);

  // Nothing to redact: do not build the provider. In production the factory
  // THROWS for the default IDENTITY_PROVIDER=mock (invariant 4), so consulting
  // it here would turn "this user never completed a verification" — which is
  // almost every user — into a failed erasure step on every deletion.
  if (refs.length === 0) return { refs: [], requested: 0 };

  const provider = configuredProvider(providerFactory), failed: string[] = [];

  const failures: string[] = []; let refusedByGuard = 0, keep = false; // sandbox-guard refusals (lib/paymentsMode.ts), counted apart
  for (const target of targets) { const ref = target.reference;
    try {
      await sendRedaction(provider, target, journal);
    } catch (err: any) {
      if (isPaymentsLiveModeRefusal(err)) refusedByGuard++; failures.push(`${ref}: ${err?.message ?? String(err)}`); failed.push(ref); keep ||= mustKeepReferences(err);
    }
  }

  if (failures.length > 0) {
    // The refs are in the message on purpose: the rows that hold them are about
    // to be deleted, so this string may be the only surviving record of what
    // still needs redacting at the vendor.
    const failure = new ProviderErasureFailure(
      `provider erasure failed for ${failures.length} of ${refs.length} reference(s) — ` +
        `${refusedByGuard > 0 ? `${GUARD_REFUSED_TEXT} ` : ""}redact by hand at the provider: ${failures.join("; ")}`, refusedByGuard > 0, failed,
    ); throw keep ? keepReferences(failure) : failure;
  }

  return { refs, requested: refs.length };
}

// ── Sandbox-only guard (appended at the foot so every cited line keeps its number) ──
//
// DECISION. Redacting a LIVE session is still possible when a live key is
// explicitly allowed (PAYMENTS_ALLOW_LIVE === "true"): the adapters' key guard
// lets it through and the redact call is made. With live refused, the guard
// throws before any fetch, and this function records that as a named,
// RETRIABLE failure carrying every ref — never a silent success. Whether the
// cascade should then KEEP the identity_verifications rows so a later run can
// retry automatically is a data-retention decision the caller owns
// (AccountDeletionService); today it records the step failure, surfaces the
// refs in a warning and proceeds.
import { isPaymentsLiveModeRefusal } from "../../lib/paymentsMode.js";

const GUARD_REFUSED_TEXT =
  "RETRIABLE: the sandbox guard refused the provider call before anything was sent (a live key without " +
  "PAYMENTS_ALLOW_LIVE=\"true\", or an unrecognised key). If these are live sessions and live use is approved, " +
  "set PAYMENTS_ALLOW_LIVE=true and retry; otherwise";

/** The erasure failure. `retriable` is true when the sandbox guard refused (nothing was sent). */
export class ProviderErasureFailure extends Error {
  readonly code = "provider_erasure_failed" as const;
  constructor(message: string, readonly retriable: boolean, readonly refs: readonly string[] = []) {
    super(message);
    this.name = "ProviderErasureFailure";
  }
}

// ── One request per reference, to the vendor that issued it (2026-12-18) ─────
// Appended at the foot so every cited line keeps its number.
import { keepReferences, type IdentityRedactionJournal, type RedactionTarget } from "../accountDeletion/identityRedactionJournal.js";

/** Stored references, plus any an earlier attempt could not settle and whose row
 * is already gone. Without those, a retry reports "nothing to redact". */
async function redactionTargets(
  stored: ReadonlyArray<{ provider?: string | null; provider_verification_ref?: string | null }>,
  journal: IdentityRedactionJournal | undefined,
): Promise<RedactionTarget[]> {
  const targets: RedactionTarget[] = [];
  // Two rows can hold one reference. It is asked for once.
  for (const owed of [...stored.map((r) => ({ provider: r.provider ?? "", reference: r.provider_verification_ref! })), ...((await journal?.outstanding()) ?? [])]) {
    if (!targets.some((t) => t.provider === owed.provider && t.reference === owed.reference)) targets.push(owed);
  }
  return targets;
}

type Redactor = Pick<IdentityVerificationProvider, "requestProviderDeletion"> & { name?: string };
/** The factory refuses an unset or unknown provider. That must fail each
 * reference by name, not lose them all: their rows are deleted either way. */
function configuredProvider(factory: () => IdentityVerificationProvider): Redactor {
  try { return factory(); }
  catch (err: any) {
    return { requestProviderDeletion: async () => { throw neverSent(`no identity provider is usable (${err?.message ?? String(err)})`); } };
  }
}
const neverSent = (why: string) => Object.assign(new Error(`not sent: ${why}`), { notSent: true });

async function sendRedaction(provider: Redactor, target: RedactionTarget, journal: IdentityRedactionJournal | undefined): Promise<void> {
  const send = async () => {
    // A reference means nothing to any vendor but the one that issued it.
    if (target.provider && provider.name && target.provider !== provider.name) {
      throw neverSent(`issued by ${target.provider}, but ${provider.name} is configured`);
    }
    await provider.requestProviderDeletion(target.reference);
  };
  return journal ? journal.once(target, send) : send();
}

/** The references a failed erasure leaves for a person to check at the vendor. */
export const unresolvedReferences = (err: unknown): string[] => (err instanceof ProviderErasureFailure ? [...err.refs] : []);
/** True when a reference was never asked for and only its row still names it. */
export const mustKeepReferences = (err: unknown): boolean => (err as { keepReferences?: unknown } | null)?.keepReferences === true;
