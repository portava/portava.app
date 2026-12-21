/**
 * An administrator settles a payout whose outcome nobody recorded (owner, 2026-12-18; migration 4394), or compares what
 * the provider has with what is recorded here.
 *
 * A payout that was sent and never answered keeps a mark, and no worker sends it again (payouts.ts). The provider's event
 * settles it at any time. This is for the one no event settled.
 *
 * THEY DECIDE THAT IT IS SETTLED, NEVER HOW. They give a reason and nothing else. The outcome is read from the provider
 * here and worked out from that reading in the database, which also checks the administrator, writes the audit record and
 * changes the payout in one transaction. Anything the reading does not prove is refused and changes nothing.
 *
 * NOTHING IS SENT. This file only reads the provider, so no run of it, repeated or concurrent, can pay anybody twice. A
 * payout that was not sent ends as canceled, its charges are let go, and a later month pays them under a new key.
 *
 * THE MONEY is booked afterwards by settlePayout, the function the provider's own events go through, under the same
 * journal keys: whichever of the two comes first books it, and the other adds nothing. A run that stopped between the two
 * is finished by running it again.
 */
import type { PayoutSearch, PayoutSnapshot } from "../PaymentProvider.js";
import { outcome, refusal, type PaymentSliceDeps, type SliceOutcome } from "./deps.js";
import { readFail, readOk, type MonthlyPayoutRecord, type Read } from "./model.js";
import { settlePayout } from "./payoutSettlement.js";
import { returnRefundFeesOwed } from "./webhookProcessor.js";
import { PAYOUT_COLUMNS, projectPayoutSnapshot, toPayout } from "./supabaseStore.js";

const REFERENCE_KIND = "rab_monthly_payout";
const DAY_MS = 86_400_000;

interface Listed { readonly ref: string; readonly state: string; readonly amountMinor: number; readonly currency: string }

/** The reading, as rab_reconcile_payout takes it and the audit record keeps it. */
export interface PayoutEvidence {
  readonly provider: string;
  /** The account the provider says it read. */
  readonly account: string;
  readonly payoutId: string;
  readonly livemode: boolean;
  /** Every payout the account made since then was read, when `complete`. */
  readonly since: string;
  /** The payouts that carry this payout's reference. */
  readonly matches: readonly Listed[];
  /** No reference of the platform's, and either the same amount and currency or the reference recorded here: it may be this one. */
  readonly unlabelled: readonly Listed[];
  readonly complete: boolean;
  readonly requestIds: readonly string[];
  readonly checkedAt: string;
}

/** What 4394 gives for settling. Separate from the payment store: no other code may settle anything through it. */
export interface PayoutFinance {
  settle(decision: { readonly operatorUserId: string; readonly payout: MonthlyPayoutRecord; readonly reason: string; readonly evidence: PayoutEvidence; readonly snapshot: PayoutSnapshot | null }): Promise<Read<Record<string, unknown>>>;
  /** Every payout recorded for one account of the provider. */
  recorded(provider: string, recipientRef: string): Promise<Read<readonly MonthlyPayoutRecord[]>>;
}

export function supabasePayoutFinance(sc: any): PayoutFinance {
  const read = async <T>(q: PromiseLike<{ data: unknown; error: unknown }>, map: (data: unknown) => T): Promise<Read<T>> => {
    try {
      const { data, error } = await q;
      return error ? readFail("finance read failed") : readOk(map(data));
    } catch {
      return readFail("finance read threw");
    }
  };
  return {
    settle: (d) => read(sc.rpc("rab_reconcile_payout", {
      p_operator: d.operatorUserId, p_payout: d.payout.id, p_reason: d.reason, p_seen: d.payout.updatedAt, p_evidence: d.evidence, p_snapshot: projectPayoutSnapshot(d.snapshot),
    }), (v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : { refused: "unreadable_answer" })),
    recorded: (provider, recipientRef) => read(
      sc.from("rent_buddy_monthly_payouts").select(PAYOUT_COLUMNS).eq("provider", provider).eq("recipient_ref", recipientRef),
      (rows) => (rows as Record<string, unknown>[]).map(toPayout),
    ),
  };
}

/**
 * Which of the payouts that carry a record's reference settles it: the one that moved money or still may. Two such ones
 * settle nothing. When every one failed or was canceled, the one recorded here, or else the first. rab_reconcile_payout
 * (4394) picks by the same rule, and refuses a snapshot of any other.
 */
export function settling(matches: readonly PayoutSnapshot[], recordedRef: string | null): PayoutSnapshot | null {
  const live = matches.filter((p) => p.state !== "failed" && p.state !== "canceled");
  return live.length > 1 ? null : live[0] ?? matches.find((p) => p.payoutRef === recordedRef) ?? matches[0] ?? null;
}

/** Why a reading settled nothing, in words an operator can act on. */
const INCONCLUSIVE: Record<string, string> = {
  window_open: "The provider has no such payout yet, and it was marked as possibly sent less than 24 hours ago. It could still arrive. Try again after that.",
  list_incomplete: "This account has more payouts at the provider than could be read, so nothing is proven.",
  old_reading: "The provider was read too long ago.",
  two_payouts_for_one_record: "The provider has more than one payout for this one record that did not fail, so it may have been paid twice. Settle this with the provider first.",
  sent_more_than_once: "The provider has more than one payout for this one record. All of them failed or were canceled, and the record was written less than 24 hours ago, so another could still arrive. Try again after that.",
  unexplained_payout: "The provider has a payout of the same amount, or the one recorded here, and it names no record. It may be this one, so this one stays blocked. Find out what it was for.",
  recorded_payout_not_found: "The provider does not list the payout recorded here.",
  recorded_payout_not_labelled: "The provider lists the payout recorded here, but it does not carry this payout's reference. Find out who made it.",
};
const REFUSED: Record<string, readonly [number, string]> = {
  not_an_administrator: [403, "Only an administrator can settle a payout."],
  invalid_request: [400, "A reason of 5 to 2,000 characters is required."],
  not_found: [404, "Payout not found."],
  payout_changed: [409, "This payout changed while the provider was being read. Run this again."],
  nothing_was_sent: [409, "The provider has no such payout, and it is not marked as possibly sent. There is nothing to settle."],
  too_early: [409, "This payout was marked as possibly sent less than 23 hours ago. Its answer may still come. Try again after that."],
  evidence_does_not_match: [409, "What the provider answered does not match this payout. Nothing was changed."],
  other_payout_recorded: [409, "Another payout of the provider is already recorded here. Nothing was changed."],
  belongs_to_another_payout: [409, "The provider's payout is already recorded on another record. Nothing was changed."],
  amount_differs: [409, "The provider paid out another amount or currency than is recorded here. Nothing was changed."],
  provider_disagrees: [409, "The provider says something else about this payout than is recorded here. Nothing was changed."],
  already_closed: [409, "This payout is closed, and the provider has no such payout. There is nothing to settle."],
  already_decided: [409, "This was settled before, and the payout has changed since. Look at its history."],
};

function evidenceOf(provider: string, s: PayoutSearch, payout: MonthlyPayoutRecord, since: string, checkedAt: string): PayoutEvidence {
  return {
    provider, account: s.recipientRef, payoutId: payout.id, livemode: s.livemode, since,
    matches: s.matches.map((p) => ({ ref: p.payoutRef, state: p.state, amountMinor: p.amount.amountMinor, currency: p.amount.currency })),
    unlabelled: s.seen.filter((p) => p.reference === null && (p.payoutRef === payout.payoutRef || (p.amountMinor === payout.amountMinor && p.currency === payout.currency)))
      .map((p) => ({ ref: p.payoutRef, state: p.state, amountMinor: p.amountMinor, currency: p.currency })),
    complete: s.complete, requestIds: s.requestIds, checkedAt,
  };
}

const refused = (why: string, extra: Record<string, unknown> = {}): SliceOutcome => {
  const [status, message] = REFUSED[why] ?? [503, "This could not be settled now. Nothing was changed."];
  return refusal(status, why, message, extra);
};

/** The provider could not be read, or does not let the platform read this account (any more). */
const unread = (reason: string): SliceOutcome => (reason === "not_found"
  ? refusal(503, "account_not_readable", "The payment provider does not let the platform read this account, so nothing is proven. Nothing was changed.", { reason })
  : refusal(503, "provider_unavailable", "The payment provider could not be read. Nothing was changed.", { reason }));

export interface PayoutReconciliationRequest {
  readonly payoutId: string;
  /** From the verified token, never from the body. The route let an administrator in, and the database asks again beside the write. */
  readonly operatorUserId: string;
  readonly reason: unknown;
}

export async function reconcilePayout(deps: PaymentSliceDeps, finance: PayoutFinance, req: PayoutReconciliationRequest): Promise<SliceOutcome> {
  const reason = typeof req.reason === "string" ? req.reason.trim() : "";
  if (reason.length < 5 || reason.length > 2000) return refused("invalid_request");
  if (!deps.provider.findPayout) return refusal(503, "capability_not_supported", "The payment provider cannot look a payout up.");

  // Twice, because a provider's event or another administrator may settle it while the provider is being read. Reading again
  // then finds it settled, and says so.
  for (let attempt = 1; ; attempt++) {
    const held = await deps.store.getPayout(req.payoutId);
    if (!held.ok) return refusal(503, "degraded_unavailable", "The payout could not be read. Nothing was changed.");
    const payout = held.value;
    if (!payout) return refused("not_found");
    if (payout.provider !== deps.provider.id) return refusal(409, "other_provider", "This payout was made through another payment provider than the one configured.");
    // From a day before it was planned, for clocks that differ.
    const since = new Date(Date.parse(payout.createdAt) - DAY_MS).toISOString();
    const checkedAt = deps.now().toISOString();
    const search = await deps.provider.findPayout({ recipientRef: payout.recipientRef, reference: { kind: REFERENCE_KIND, id: payout.id }, since });
    if (search.status !== "ok") return unread(search.reason);

    const only = settling(search.value.matches, payout.payoutRef);
    const settled = await finance.settle({ operatorUserId: req.operatorUserId, payout, reason, evidence: evidenceOf(deps.provider.id, search.value, payout, since, checkedAt), snapshot: only });
    // No answer is not a refusal: it may have been settled. Running this again finds out.
    if (!settled.ok) return refusal(503, "outcome_unknown", "Whether this was recorded is not known. Run this again to find out.");
    const a = settled.value, why = typeof a["refused"] === "string" ? a["refused"] : null;
    if (why === "payout_changed" && attempt < 2) continue;
    if (why === "not_conclusive") return refusal(409, "not_conclusive", INCONCLUSIVE[String(a["why"])] ?? "The provider's answer does not settle this. Nothing was changed.", { why: a["why"] });
    if (why) return refused(why, { ...(a["state"] !== undefined && { state: a["state"] }), ...(a["providerState"] !== undefined && { providerState: a["providerState"] }) });

    const answer = {
      payoutId: payout.id, outcome: a["outcome"], state: a["state"], payoutRef: only?.payoutRef ?? null,
      reconciliationId: a["reconciliationId"] ?? null, replayed: a["replayed"] === true,
    };
    const unsettled = await settlePayout(deps, payout.id);
    if (unsettled) return refusal(503, "recorded_not_booked", "The payout is settled, and the books and its charges could not be brought up to date yet. Run this again to finish.", { ...answer, unresolved: unsettled.unresolved });
    // What was refunded by hand while nobody knew whether this payout had arrived. The report names a fee that stays here.
    if (a["state"] === "paid") await returnRefundFeesOwed(deps, payout.recipientPartyId, payout.currency);
    return outcome(200, answer);
  }
}

/**
 * Every payout of one account at the provider, against what is recorded here. It changes nothing.
 *
 *   paid_twice              more than one payout at the provider carries the same record's reference, not counting those
 *                           that failed or were canceled
 *   unknown_record          it names a payout this database does not have for this account
 *   not_ours                it names none: the recipient's own, or one made by hand
 *   reference_not_recorded  the record has no reference, whatever its state. Also for a payout closed here as failed or
 *                           canceled: it was paid after all, and its charges may be in another payout by now
 *   other_reference         the record names another payout of the provider. Nothing to do for one that failed or was
 *                           canceled when the recorded one is the one that did not
 *   state_differs, amount_differs
 *   not_at_provider         the record names a payout the provider does not list
 *   reference_not_ours      the record names a payout that does not carry this record's reference
 */
export async function comparePayouts(deps: PaymentSliceDeps, finance: PayoutFinance, req: { readonly recipientRef: string }): Promise<SliceOutcome> {
  if (!deps.provider.findPayout) return refusal(503, "capability_not_supported", "The payment provider cannot look a payout up.");
  // The provider first: a payout sent while it is read is then on record, and not called unknown.
  const search = await deps.provider.findPayout({ recipientRef: req.recipientRef, reference: null, since: null });
  if (search.status !== "ok") return unread(search.reason);
  const recorded = await finance.recorded(deps.provider.id, req.recipientRef);
  if (!recorded.ok) return refusal(503, "degraded_unavailable", "The recorded payouts could not be read.");

  const { seen, complete, requestIds, checkedAt } = search.value;
  const records = new Map(recorded.value.map((r) => [r.id, r]));
  const named = (p: (typeof seen)[number]) => (p.reference?.kind === REFERENCE_KIND ? p.reference.id : null);
  const moved = (p: (typeof seen)[number]) => p.state !== "failed" && p.state !== "canceled";
  const findings: Array<Record<string, unknown>> = [];
  for (const p of seen) {
    const id = named(p), record = id === null ? undefined : records.get(id);
    const add = (finding: string) => findings.push({
      finding, payoutRef: p.payoutRef, payoutId: id, providerState: p.state, recordedState: record?.state ?? null, recordedRef: record?.payoutRef ?? null,
      amountMinor: p.amountMinor, recordedMinor: record?.amountMinor ?? null, currency: p.currency,
    });
    if (id === null) { add("not_ours"); continue; }
    if (!record) { add("unknown_record"); continue; }
    if (moved(p) && seen.filter((x) => named(x) === id && moved(x)).length > 1) add("paid_twice");
    if (record.payoutRef === null) add("reference_not_recorded");
    else if (record.payoutRef !== p.payoutRef) add("other_reference");
    // Asked for, and no event heard yet: the provider calls that pending.
    else if (record.state !== p.state && !(record.state === "requested" && p.state === "pending")) add("state_differs");
    if (record.amountMinor !== p.amountMinor || record.currency !== p.currency) add("amount_differs");
  }
  for (const r of recorded.value) {
    const p = seen.find((x) => x.payoutRef === r.payoutRef);
    if (r.payoutRef === null || (p && named(p) === r.id)) continue;
    findings.push({
      finding: p ? "reference_not_ours" : "not_at_provider", payoutRef: r.payoutRef, payoutId: r.id, providerState: p?.state ?? null, recordedState: r.state, recordedRef: r.payoutRef,
      amountMinor: p?.amountMinor ?? null, recordedMinor: r.amountMinor, currency: p?.currency ?? r.currency,
    });
  }
  return outcome(200, { recipientRef: search.value.recipientRef, complete, checkedAt, requestIds, atProvider: seen.length, recorded: recorded.value.length, findings });
}
