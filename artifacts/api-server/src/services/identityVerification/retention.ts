/**
 * Retention for identity-verification records.
 *
 * verified-foundation-plan.md V-7: "Retention job: purge failed/expired
 * verification rows older than 90 days."
 *
 * ── WHAT IS PURGED, AND WHAT IS DELIBERATELY NOT ────────────────────────────
 * Exactly the two statuses the plan names: `failed` and `expired`. Not
 * `canceled`, which the plan does not mention and which this file will not
 * decide for it; not `created` / `pending` / `processing`, which are live
 * attempts; and above all **not `verified`**.
 *
 * A `verified` row is not stale data — it is the standing evidence that a
 * government-ID check happened. `lib/travelerVerification.ts` and
 * `routes/rentABuddyRollout.ts` gate real-world introductions on the state it
 * produced, and the plan's own re-verification horizon lives in `expires_at`,
 * not in a purge. Deleting one would silently revoke a user's standing 90 days
 * after they earned it. `purgeExpiredVerificationRecords` therefore names its
 * statuses positively and never filters by "not verified" — a negative filter
 * would sweep in any status added later, including one that means verified.
 *
 * ── WHICH CLOCK ─────────────────────────────────────────────────────────────
 * `updated_at`, not `created_at`. The row's age for retention purposes starts
 * when it reached its terminal state, which is when it stopped being a live
 * attempt and became a record of a failure. A session created 100 days ago and
 * failed yesterday is one day of retained failure data, not 100.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The statuses the plan names. Positive list — see the header. */
export const PURGEABLE_STATUSES: readonly string[] = ["failed", "expired"];

/** The plan's figure. Exported so a test asserts the number, not a re-typed copy. */
export const VERIFICATION_RETENTION_DAYS = 90;

export interface RetentionResult {
  /** Rows deleted, or null when the delete could not be counted. */
  purged: number | null;
  /** The cutoff actually used, for the log line and for tests. */
  cutoff: string;
}

/**
 * Delete `failed` / `expired` verification rows whose terminal state is older
 * than the retention window.
 *
 * Throws on a database error rather than reporting zero: supabase-js RESOLVES
 * on failure, so an unbound error would make a purge that never ran look
 * identical to one that found nothing to do — and a retention job that silently
 * stops running is indistinguishable from one that is working, forever.
 */
export async function purgeExpiredVerificationRecords(
  db: SupabaseClient,
  opts: { now?: number; retentionDays?: number; redactor?: RetentionRedactor } = {},
): Promise<RetentionResult> {
  const retentionDays = opts.retentionDays ?? VERIFICATION_RETENTION_DAYS;
  const nowMs = opts.now ?? Date.now();
  const cutoff = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await db
    .from("identity_verifications")
    .delete()
    .eq("provider", "mock")
    .in("status", PURGEABLE_STATUSES as string[])
    .lt("updated_at", cutoff)
    // A delete with no chained select returns `data: null`, so the affected
    // count is UNKNOWABLE without one. Asking for the ids is what makes the
    // number in the log a measurement rather than an assumption.
    .select("id");

  if (error) {
    throw new Error(`purge identity_verifications (cutoff ${cutoff}): ${error.message}`);
  }

  const real = await purgeProviderRecords(db, cutoff, opts.redactor);
  return { purged: Array.isArray(data) ? data.length + real : null, cutoff };
}

import { getIdentityProvider } from "./providers.js";
import { sessionProviderMode } from "./currentVerification.js";

type RetentionRedactor = (provider: string, mode: string, reference: string) => Promise<void>;

const redact: RetentionRedactor = async (provider, mode, reference) => {
  const adapter = getIdentityProvider();
  if (adapter.name !== provider || sessionProviderMode(provider) !== mode) {
    throw new Error("Verification provider or mode unavailable");
  }
  await adapter.requestProviderDeletion(reference);
};

// Walk by id so removing a row never shifts the next page, and a provider
// refusal does not prevent independent records from being processed.
async function purgeProviderRecords(db: SupabaseClient, cutoff: string, erase: RetentionRedactor = redact): Promise<number> {
  let cursor: string | undefined;
  let removed = 0, held = 0;
  for (;;) {
    let page = db.from("identity_verifications")
      .select("id, provider, provider_mode, provider_session_id, provider_verification_ref, status, updated_at")
      .in("status", PURGEABLE_STATUSES as string[]).lt("updated_at", cutoff)
      .neq("provider", "mock").order("id").limit(100);
    if (cursor) page = page.gt("id", cursor);
    const { data, error } = await page;
    if (error || !Array.isArray(data)) throw new Error("Could not read overdue identity verifications");
    if (!data.length) break;
    for (const row of data) {
      if (!row.id || (cursor && row.id <= cursor)) throw new Error("Invalid verification retention cursor");
      cursor = row.id;
      const ref = row.provider_verification_ref || row.provider_session_id;
      if (!PURGEABLE_STATUSES.includes(row.status) || !(Date.parse(row.updated_at) < Date.parse(cutoff))
        || !ref || !row.provider_session_id || !row.provider || row.provider === "mock"
        || !["live", "test"].includes(row.provider_mode)) { held++; continue; }

      // Never redact a reference also held by another attempt, including a
      // newer successful check. A failed lookup cannot establish exclusivity.
      const lookups = await Promise.all([
        db.from("identity_verifications").select("id").eq("provider", row.provider)
          .neq("id", row.id).eq("provider_session_id", ref).limit(1),
        db.from("identity_verifications").select("id").eq("provider", row.provider)
          .neq("id", row.id).eq("provider_verification_ref", ref).limit(1),
      ]);
      if (lookups.some(r => r.error || !Array.isArray(r.data) || r.data.length)) { held++; continue; }
      try { await erase(row.provider, row.provider_mode, ref); }
      catch { held++; continue; }

      // A webhook may have updated the row while the provider answered.
      let removal = db.from("identity_verifications").delete().eq("id", row.id)
        .eq("provider", row.provider).eq("provider_mode", row.provider_mode)
        .eq("provider_session_id", row.provider_session_id).eq("updated_at", row.updated_at)
        .eq("status", row.status).lt("updated_at", cutoff);
      removal = row.provider_verification_ref === null
        ? removal.is("provider_verification_ref", null)
        : removal.eq("provider_verification_ref", row.provider_verification_ref);
      const result = await removal.select("id");
      if (result.error || result.data?.length !== 1 || result.data[0]?.id !== row.id) { held++; continue; }
      removed++;
    }
  }
  if (held) throw new Error(`Verification retention kept ${held} record(s) pending provider or database confirmation`);
  return removed;
}
