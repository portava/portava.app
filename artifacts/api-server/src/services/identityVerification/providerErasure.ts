/**
 * Asking the identity provider to delete ITS copy, before we delete ours.
 *
 * ── WHY THIS IS A SEPARATE FILE AND NOT THREE LINES IN THE CASCADE ──────────
 * verified-foundation-plan.md V-7 reads: "Account-deletion flow calls
 * `provider.requestProviderDeletion()` **then** deletes the user's
 * `identity_verifications` rows."
 *
 * The word "then" is the whole requirement. The row holds the only handles anyone
 * has on the provider's copy of the government-ID check: the reference, or the
 * session id until the provider reports. Once nothing names it, that handle is gone and the images at Stripe or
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
 *     naming the refs, and proceeds. It stops only before the sign-in identity.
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
  providerFactory: () => IdentityVerificationProvider = getIdentityProvider, journal?: IdentityRedactionJournal, onRead?: (ids: string[]) => void,
): Promise<ProviderErasureResult> {
  const { data, error } = await db
    .from("identity_verifications")
    .select("id, provider, provider_mode, provider_verification_ref, provider_session_id")
    .eq("user_id", userId);

  if (error) {
    throw keepReferences(new Error(
      `read identity_verifications for provider erasure: ${error.message} — ` +
        `REFUSING to report 'nothing to redact' about a table that could not be read`,
    ));
  }

  // A session the vendor has not reported on yet may already hold documents, and
  // its own id is then the only thing that names them.
  const stored = vendorHandles((data ?? []) as VerificationRow[]); onRead?.((data ?? []).map((row) => row.id)); // only these were considered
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
      if (isPaymentsLiveModeRefusal(err)) refusedByGuard++; failures.push(journal ? String(err?.message ?? err).replaceAll(ref, "[reference]") : `${ref}: ${err?.message ?? String(err)}`); failed.push(ref); keep ||= mustKeepReferences(err);
    }
  }

  if (failures.length > 0) {
    // Without a journal the refs are in the message on purpose: the rows that hold
    // them are about to be deleted. With one they stay out, because whoever reads
    // this also reads whose account it was.
    const failure = new ProviderErasureFailure(
      `provider erasure failed for ${failures.length} of ${refs.length} reference(s) — ` +
        `${refusedByGuard > 0 ? `${GUARD_REFUSED_TEXT} ` : ""}${journal ? "" : "redact by hand "}at the provider: ${failures.join("; ")}`, refusedByGuard > 0, failed,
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
// RETRIABLE failure carrying every ref — never a silent success. In a permanent
// deletion the journal keeps the reference, the next attempt asks again, and the
// identity stays until then (AccountDeletionService). A content-only erasure has
// no journal: it records the step failure, surfaces the refs in a warning and
// proceeds.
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
import { IDENTITY_COPY_UNSETTLED, keepReferences, type IdentityRedactionJournal, type RedactionTarget } from "../accountDeletion/identityRedactionJournal.js";

/** Stored references, plus any an earlier attempt could not settle and whose row
 * is already gone. Without those, a retry reports "nothing to redact". */
async function redactionTargets(
  stored: readonly RedactionTarget[],
  journal: IdentityRedactionJournal | undefined,
): Promise<RedactionTarget[]> {
  const targets: RedactionTarget[] = [];
  // Two rows can hold one reference. It is asked for once.
  for (const owed of [...stored, ...((await journal?.outstanding()) ?? [])]) {
    if (!targets.some((t) => t.provider === owed.provider && t.reference === owed.reference)) targets.push(owed);
  }
  return targets;
}

export type Redactor = Pick<IdentityVerificationProvider, "requestProviderDeletion"> & { name?: string };
/** The factory refuses an unset or unknown provider. That must fail each
 * reference by name, not lose them all: their rows are deleted either way. */
export function configuredProvider(factory: () => IdentityVerificationProvider): Redactor {
  try { return factory(); }
  catch (err: any) {
    return { requestProviderDeletion: async () => { throw neverSent(`no identity provider is usable (${err?.message ?? String(err)})`, "provider_not_usable"); } };
  }
}
const neverSent = (why: string, reason: string) => Object.assign(new Error(`not sent: ${why}`), { notSent: true, reason });

/** Whether the provider in use now can know this copy at all. A reference means
 * nothing to any vendor but the one that issued it, and nothing to a live key if a
 * test key made it. The deletion and the 90-day clean-up both ask here. */
export type CannotAsk = "provider_not_usable" | "other_provider" | "other_mode" | "mode_unknown";
export function cannotAsk(provider: Redactor, target: RedactionTarget): CannotAsk | null {
  if (!provider.name) return "provider_not_usable";
  if (target.provider && target.provider !== provider.name) return "other_provider";
  const now = sessionProviderMode(provider.name);
  if (!now) return "provider_not_usable";
  return !target.mode ? "mode_unknown" : target.mode === now ? null : "other_mode";
}

async function sendRedaction(provider: Redactor, target: RedactionTarget, journal: IdentityRedactionJournal | undefined): Promise<void> {
  const send = async () => {
    const why = cannotAsk(provider, target);
    if (why === "other_provider") throw neverSent(`issued by ${target.provider}, but ${provider.name} is configured`, why);
    if (why === "other_mode") throw neverSent(`made with a ${target.mode} key, and another kind is configured`, why);
    // The other two are asked all the same. A refused key says so itself, before it
    // sends. A copy from before the kind of key was recorded has nobody after this
    // deletion to ask for it, and a wrong key can only be refused.
    await provider.requestProviderDeletion(target.reference);
  };
  return journal ? journal.once(target, send) : send();
}

/** The references a failed erasure leaves open. */
export const unresolvedReferences = (err: unknown): string[] => (err instanceof ProviderErasureFailure ? [...err.refs] : []);
/** What one verification row names at its vendor. The reference arrives with the
 * vendor's first report; until then the session does, and every vendor here is
 * asked by the session's own id. The mock has no copy anywhere to ask about. */
interface VerificationRow { provider?: string | null; provider_mode?: string | null; provider_verification_ref?: string | null; provider_session_id?: string | null }
const vendorHandles = (rows: readonly VerificationRow[]): RedactionTarget[] => rows.filter((r) => r.provider !== "mock")
  .map((r) => ({ provider: r.provider ?? "", reference: r.provider_verification_ref || r.provider_session_id || "", mode: r.provider_mode ?? null })).filter((r) => r.reference !== "");

/** The identity deletion takes the rows and the journal that name a vendor's copy,
 * so this is the last moment anybody could ask. Both are read again: a
 * verification may have started since the vendor step. A copy nobody was asked
 * about, or that the vendor refused and may still be asked for, stops the deletion:
 * the next attempt asks. A request with no answer is never sent again, and one that
 * was refused often enough is not either. The owner ruled that neither stops
 * anything. Such a reference is kept without the person. Returns how many. */
export async function settleVendorCopies(db: SupabaseClient, userId: string, journal: IdentityRedactionJournal): Promise<number> {
  const { data, error } = await db.from("identity_verifications").select("id, provider, provider_verification_ref, provider_session_id").eq("user_id", userId);
  if (error || !Array.isArray(data)) throw new Error("identity verification rows could not be read before the identity deletion");
  const standing = await journal.standing(), known = (t: RedactionTarget) => standing.some((s) => s.provider === t.provider && s.reference === t.reference);
  if (standing.some((s) => s.state === "not_performed" && !s.ended) || vendorHandles(data as VerificationRow[]).some((t) => !known(t))) throw new Error(`${IDENTITY_COPY_UNSETTLED}:not_erased`);
  return keepUnconfirmed(db, standing.filter((s) => s.state !== "accepted"));
}

/** True when a reference was never asked for and only its row still names it. */
export const mustKeepReferences = (err: unknown): boolean => (err as { keepReferences?: unknown } | null)?.keepReferences === true;

/** Nothing beside the two: a person, a request or a time here would lead back to the account. */
export async function keepUnconfirmed(db: SupabaseClient, copies: ReadonlyArray<{ provider: string; reference: string }>): Promise<number> {
  const rows = copies.map(({ provider, reference }) => ({ provider, reference }));
  if (rows.length > 0 && (await db.from("identity_copies_unconfirmed").upsert(rows, { onConflict: "provider,reference", ignoreDuplicates: true })).error) throw new Error(`${IDENTITY_COPY_UNSETTLED}:not_kept`);
  return rows.length;
}
import { sessionProviderMode } from "./currentVerification.js";
