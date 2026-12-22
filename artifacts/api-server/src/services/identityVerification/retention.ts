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

  // First, because the clean-up below ends with an error whenever it keeps a row.
  const forgotten = await db.rpc("forget_settled_identity_requests");
  if (forgotten.error) throw new Error(`Records of settled identity requests could not be removed: ${forgotten.error.message}`);
  const real = await purgeProviderRecords(db, cutoff, nowMs, opts.redactor);
  return { purged: Array.isArray(data) ? data.length + real : null, cutoff };
}

import { getIdentityProvider } from "./providers.js";
import { cannotAsk, configuredProvider, keepUnconfirmed, type Redactor } from "./providerErasure.js";
import { identityRedactionJournal, readRedactionRows, redactionStates, refusalsEnded, type RedactionTarget } from "../accountDeletion/identityRedactionJournal.js";

type RetentionRedactor = (provider: string, mode: string, reference: string) => Promise<void>;
/** This runs every few hours with nobody watching. A refused copy is asked for once
 * a day, and a request nobody answered is given a day before it counts as silence. */
const PAUSE_MS = 24 * 60 * 60 * 1000;

/** Ask for one copy, by the same rule and in the same record as an account deletion
 * (identityRedactionJournal.ts). `done` means that the row may go: the vendor is
 * erasing the copy, or it will never say so, and then its reference is kept without
 * the person. Anything else is the word for why the row stays. */
async function settleCopy(db: SupabaseClient, userId: string, target: RedactionTarget & { mode: string }, now: number, erase: RetentionRedactor | undefined, provider: () => Redactor): Promise<string> {
  const known = redactionStates(await readRedactionRows(db, userId)).find((s) => s.provider === target.provider && s.reference === target.reference);
  const age = known ? now - Date.parse(known.at) : Infinity;
  if (known?.state === "accepted") return "done";
  if (known?.state === "not_performed" ? refusalsEnded(known.refusals) : known && age >= PAUSE_MS) { await keepUnconfirmed(db, [target]); return "done"; }
  if (age < PAUSE_MS) return known?.state === "dispatched" ? "no_answer_yet" : "refused_today";
  // Nothing is sent and nothing is written, so this does not count as a try. The row
  // waits until the right provider and key are configured.
  const why = erase ? null : cannotAsk(provider(), target);
  if (why) return why;
  try { await identityRedactionJournal(db, userId).once(target, () => erase ? erase(target.provider, target.mode, target.reference) : provider().requestProviderDeletion(target.reference)); }
  catch { return "not_confirmed"; }
  return "done";
}

// Walk by id so removing a row never shifts the next page, and a provider
// refusal does not prevent independent records from being processed.
async function purgeProviderRecords(db: SupabaseClient, cutoff: string, now: number, erase?: RetentionRedactor): Promise<number> {
  let cursor: string | undefined, adapter: Redactor | undefined;
  let removed = 0; const held = new Map<string, number>(), hold = (why: string) => void held.set(why, (held.get(why) ?? 0) + 1);
  for (;;) {
    let page = db.from("identity_verifications")
      .select("id, user_id, provider, provider_mode, provider_session_id, provider_verification_ref, status, updated_at")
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
        || !ref || !row.provider_session_id || !row.provider || row.provider === "mock") { hold("unreadable_row"); continue; }
      if (!["live", "test"].includes(row.provider_mode)) { hold("mode_unknown"); continue; }

      // Never redact a reference also held by another attempt, including a
      // newer successful check. A failed lookup cannot establish exclusivity.
      // A deletion that was claimed asks for this copy itself. One that is only
      // pending erases nothing and can be withdrawn, so it changes nothing here.
      const [claimed, ...lookups] = await Promise.all([
        db.from("user_deletion_requests").select("deletion_request_id").eq("user_id", row.user_id).in("status", ["executing", "failed"]).limit(1),
        db.from("identity_verifications").select("id").eq("provider", row.provider)
          .neq("id", row.id).eq("provider_session_id", ref).limit(1),
        db.from("identity_verifications").select("id").eq("provider", row.provider)
          .neq("id", row.id).eq("provider_verification_ref", ref).limit(1),
      ]);
      if (claimed.error || !Array.isArray(claimed.data) || lookups.some(r => r.error || !Array.isArray(r.data))) { hold("unreadable_row"); continue; }
      if (claimed.data.length) continue;
      if (lookups.some(r => r.data!.length)) { hold("shared_reference"); continue; }
      const settled = await settleCopy(db, row.user_id, { provider: row.provider, reference: ref, mode: row.provider_mode }, now, erase, () => adapter ??= configuredProvider(getIdentityProvider)).catch(() => "unreadable_record");
      if (settled !== "done") { hold(settled); continue; }

      // A webhook may have updated the row while the provider answered.
      let removal = db.from("identity_verifications").delete().eq("id", row.id)
        .eq("provider", row.provider).eq("provider_mode", row.provider_mode)
        .eq("provider_session_id", row.provider_session_id).eq("updated_at", row.updated_at)
        .eq("status", row.status).lt("updated_at", cutoff);
      removal = row.provider_verification_ref === null
        ? removal.is("provider_verification_ref", null)
        : removal.eq("provider_verification_ref", row.provider_verification_ref);
      const result = await removal.select("id");
      if (result.error || result.data?.length !== 1 || result.data[0]?.id !== row.id) { hold("row_changed"); continue; }
      removed++;
    }
  }
  const kept = [...held.values()].reduce((sum, n) => sum + n, 0);
  if (kept) throw new Error(`Verification retention kept ${kept} record(s) pending provider or database confirmation (${[...held].map(([why, n]) => `${why} ${n}`).sort().join(", ")})`);
  return removed;
}
