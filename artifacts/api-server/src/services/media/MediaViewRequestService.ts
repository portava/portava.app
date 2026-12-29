/**
 * MediaViewRequestService — Media v2 Phase 10 (§19) Request-a-View.
 *
 * A viewer requests a CURRENT perspective of a place ("show what's happening" /
 * "is the entrance still busy?"). This service is the human-network FRONT of the
 * EXISTING intel mission/coverage machinery: it CONSUMES intel_mission_candidates
 * (2167) + buildMissionCandidate (lib/missionGeneration) to create a NON-CASH
 * targeted coverage task, and it does NOT fork a parallel mission system, touch
 * the intel dispatch gating (intel_missions), or change any existing behaviour.
 *
 * A request is a PROMPT for a fresh observation, never a demand. Every one of the
 * four required controls fails CLOSED:
 *
 *   1. FLAG GATE      media_request_a_view_enabled off / unreadable ⇒ refuse.
 *   2. THROTTLE       per-viewer AND per-place fixed windows (lib/rateLimit);
 *      + DEDUPE       somebody else's OPEN request for the same (place, family)
 *                     refuses it, and so does an UNREADABLE ledger. See the end.
 *   3. SAFETY         a request at or near a restrictive Hidden Gem is delivered
 *                     to nobody, and answered as any other (a refusal would name
 *                     the place). An UNDETERMINED gem lookup is refused.
 *   4. OPT-IN ONLY    only opted-in + eligible + un-blocked contributors are
 *                     selected as recipients; block state that cannot be read
 *                     ⇒ ask nobody.
 *
 * Pre-launch empty (no eligible contributors, no coverage) is normal: the
 * request is still recorded with recipient_count 0 — a graceful, non-erroring
 * outcome, marked `recipientsDetermined: false` when the registry was unread.
 */
import { isFlagEnabled } from "../../lib/featureFlags.js"; import { derivedUuid } from "../memory/memoryIdentity.js";
import { checkRateLimit } from "../../lib/rateLimit.js";
import { fetchBlockedSet } from "../../lib/blocks.js";
import { buildMissionCandidate } from "../../lib/missionGeneration.js";
import {
  loadGemPlaceContext,
  gemCeilingAtPlace,
} from "../../lib/mediaLocationVisibility.js";
import {
  selectEligibleRecipients,
  isDuplicateOpenRequest,
  requestSafetyDecision, viewRequestState, VIEW_REQUEST_OPEN_MS,
  VIEW_REQUEST_PER_VIEWER_LIMIT,
  VIEW_REQUEST_PER_PLACE_LIMIT,
  VIEW_REQUEST_WINDOW_MS,
  type ContributorOptIn,
  type OpenRequestRow,
} from "../../lib/mediaViewRequest.js";

export const REQUEST_A_VIEW_FLAG = "media_request_a_view_enabled";

const VIEWER_LIMITER = "media_view_request_viewer";
const PLACE_LIMITER = "media_view_request_place";

export interface CreateViewRequestInput {
  requesterId: string;
  subjectId: string;          // canonical places.id
  claimFamily: string;        // e.g. "crowd.level"
  question: string;           // e.g. "Is the entrance still busy?"
  city?: string | null;
  zoneId?: string | null;
  /** Optional coordinate of the target, used only for gem-proximity safety. */
  lat?: number | null;
  lng?: number | null;
  /** Coverage-gap score (0..1) that motivated the request; default mid. */
  coverageScore?: number | null;
}

export type ViewRequestRefusal =
  | "disabled"
  | "rate_limited"
  | "duplicate"
  // and none for "near a hidden gem": see SAFETY above
  | "safety_undetermined";

export interface CreateViewRequestResult extends ViewRequestRecipientDetermination {
  ok: boolean;
  reason?: ViewRequestRefusal | "db_error";
  /** The media_view_requests ledger row id (on success). */
  requestId?: string;
  /** The intel_mission_candidates row this request created (on success). */
  missionCandidateId?: string;
  /** How many opted-in + eligible + un-blocked contributors there are to ask. */
  recipientCount?: number;
  /** The recipient ids (never contains a non-opted-in / blocked contributor). */
  recipients?: string[];
}

/**
 * Create a Request-a-View. Returns a structured refusal (never throws for a
 * gate) so the route can map it to an HTTP status.
 */
export async function createViewRequest(
  sc: any,
  input: CreateViewRequestInput,
): Promise<CreateViewRequestResult> {
  // ── 1. Flag gate (fail-closed) ──────────────────────────────────────────────
  if (!(await isFlagEnabled(sc, REQUEST_A_VIEW_FLAG))) {
    return { ok: false, reason: "disabled" };
  }

  // ── 2a. Throttle: per-viewer, then per-place ───────────────────────────────
  const viewerGate = checkRateLimit(
    VIEWER_LIMITER,
    input.requesterId,
    VIEW_REQUEST_PER_VIEWER_LIMIT,
    VIEW_REQUEST_WINDOW_MS,
  );
  if (!viewerGate.allowed) return { ok: false, reason: "rate_limited" };

  const placeGate = checkRateLimit(
    PLACE_LIMITER,
    input.subjectId,
    VIEW_REQUEST_PER_PLACE_LIMIT,
    VIEW_REQUEST_WINDOW_MS,
  );
  if (!placeGate.allowed) return { ok: false, reason: "rate_limited" };

  // ── 2b. Safety: deliver no request that would pinpoint a protected place ────
  // Fail-closed: an unreadable gem cross-check is UNDETERMINED ⇒ refuse.
  let gemCeiling: string | null = null;
  let gemDetermined = false;
  try {
    // The registered position decides; what the caller says about it can only add.
    const target = {
      placeId: input.subjectId,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
    };
    const near = await loadGemPlaceContext(sc, [target]);
    gemCeiling = gemCeilingAtPlace(near, target);

    gemDetermined = true;
  } catch {
    gemDetermined = false; // fail-closed
  }
  const safety = requestSafetyDecision({ gemCeiling, gemDetermined });
  if (safety.reason === "undetermined") return { ok: false, reason: "safety_undetermined" };
  // Near a hidden gem the request takes every step below, reads, writes, limits and
  // answer, so that nothing tells the caller.
  // Only the stored task differs: it is closed from the start, and a task is
  // dispatched from 'candidate' alone.
  const delivered = safety.safe;

  // ── 2c. Dedupe near-duplicate open requests ────────────────────────────────
  const openRows = await readOpenRequests(sc, input.subjectId, input.claimFamily);
  // `null` ⇒ the ledger was UNREADABLE. It used to arrive as `[]`, which isDuplicateOpenRequest reads as "not a duplicate" — the ONE control of the four whose read failure OPENED it.
  if (openRows === null) return { ok: false, reason: "db_error" };
  const sentBefore = openRows.find((r) => isSameRequest(r, input)); if (!sentBefore && isDuplicateOpenRequest(openRows, { subjectId: input.subjectId, claimFamily: input.claimFamily })) return { ok: false, reason: "duplicate" };

  // ── 3. OPT-IN-ONLY recipient selection (fail-closed on block read) ─────────
  const candidates = await readOptedInContributors(sc, input.city ?? null);
  const blocked = await fetchBlockedSet(sc, input.requesterId); // null ⇒ ask nobody
  const recipients = selectEligibleRecipients({
    candidates: candidates ?? [], // null ⇒ registry unreadable ⇒ ask nobody (unchanged)
    requesterId: input.requesterId,
    blocked,
  }); if (sentBefore) return answerFor(sentBefore, recipients, candidates !== null);

  // ── 4. Create the NON-CASH coverage task in the EXISTING mission store ─────
  const candidate = buildMissionCandidate({
    city: input.city ?? "",
    zoneId: input.zoneId ?? null,
    claimFamily: input.claimFamily,
    trigger: "request_a_view",
    coverageScore: clampScore(input.coverageScore),
    question: input.question,
    budgetUnits: 0, // non-cash, and no budget committed for a viewer prompt
  });

  const missionRow = {
    city: candidate.city,
    zone_id: candidate.zoneId,
    subject_id: input.subjectId,
    claim_family: candidate.claimFamily,
    trigger: candidate.trigger,
    coverage_score: candidate.coverageScore,
    question: candidate.question,
    budget_units: candidate.budgetUnits,
    budget_committed: candidate.budgetCommitted, // false
    cash_amount: candidate.cashAmount,           // 0
    status: delivered ? candidate.status : "aborted", // 'candidate', or never to be dispatched (2167's CHECK has both)
  };
  const missionRes = await sc.from("intel_mission_candidates").insert(missionRow).select().single();
  if (missionRes.error) return { ok: false, reason: "db_error" };
  const missionCandidateId = (missionRes.data as any)?.id as string | undefined;

  // ── Record the request in the media-owned ledger (throttle/dedupe/audit) ───
  const insertAs = (id: string) => sc.from("media_view_requests").insert({
    id,
    requester_id: input.requesterId,
    subject_id: input.subjectId,
    claim_family: input.claimFamily,
    city: input.city ?? null,
    zone_id: input.zoneId ?? null,
    question: input.question,
    mission_candidate_id: missionCandidateId ?? null,
    status: "open", expires_at: new Date(Date.now() + VIEW_REQUEST_OPEN_MS).toISOString(),
    recipient_count: delivered ? recipients.length : 0,
  }).select().single();
  const { ledgerRes, first } = await storeOnce(sc, input, insertAs, openRows); if (ledgerRes.error) await withdrawTask(sc, missionCandidateId);
  if (ledgerRes.error) return !first ? { ok: false, reason: "db_error" } : isSameRequest(first, input) ? answerFor(first, recipients, candidates !== null) : { ok: false, reason: "duplicate" };

  return {
    ok: true,
    requestId: (ledgerRes.data as any)?.id as string | undefined,
    missionCandidateId,
    recipientCount: recipients.length,
    recipients,
    // The discriminator. `recipientCount: 0` is the pre-launch answer AND the
    // answer a failed registry read produced; this is what tells them apart.
    recipientsDetermined: candidates !== null,
  };
}

// ── DB read seams (small, so tests only mock what is used) ─────────────────────

/**
 * The open-request ledger for the dedupe control.
 *
 * Returns `null` — NOT `[]` — when the read did not run. `[]` is a real answer
 * ("no open request for this place + family"), and it is the answer that lets a
 * request through. Making a failed read produce it turned control 2 into the
 * only one of the four that a database outage could open; `null` cannot be
 * handed to isDuplicateOpenRequest at all, so the caller has to decide in the
 * open, and it decides the same way every other control does: refuse.
 */
async function readOpenRequests(
  sc: any,
  subjectId: string,
  claimFamily: string,
): Promise<LedgerRow[] | null> {
  try {
    const { data, error } = await sc
      .from("media_view_requests")
      .select(LEDGER_COLUMNS)
      .eq("subject_id", subjectId).ilike("claim_family", containing(claimFamily)) // judged exactly below; here so that other questions about the place do not use up the 200
      .order("created_at", { ascending: false })
      .limit(200);
    if (error || !Array.isArray(data)) return null;
    const family = claimFamily.trim().toLowerCase();
    const ledger = (data as any[]).map(ledgerRowOf);
    return await closeWhatIsOver(sc,
      ledger.filter((r) => r.claimFamily.trim().toLowerCase() === family),
    );
  } catch {
    return null;
  }
}

/**
 * Load opted-in contributors, scoped to the request's city when given.
 * We select rows already filtered to opted_in AND eligible at the DB, but the
 * pure selector re-checks both (defence in depth: the truth gate is the pure
 * function, not the query).
 *
 * `null` ⇒ the registry could not be read. The fail-closed direction is
 * unchanged — the caller still asks nobody — but "we asked 0 people because 0
 * were eligible" and "we asked 0 people because we could not tell who was" are
 * different facts, and the result now carries which one happened.
 */
async function readOptedInContributors(sc: any, city: string | null): Promise<ContributorOptIn[] | null> {
  try {
    let q = sc
      .from("media_view_request_optins")
      .select("contributor_id, opted_in, eligible, city")
      .eq("opted_in", true)
      .eq("eligible", true)
      .limit(1000);
    if (city) q = q.eq("city", city);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) return null;
    return (data as any[]).map((r) => ({
      contributorId: r.contributor_id,
      optedIn: r.opted_in === true,
      eligible: r.eligible === true,
    }));
  } catch {
    return null;
  }
}

const clampScore = (s: number | null | undefined): number => {
  if (typeof s !== "number" || !Number.isFinite(s)) return 0.5;
  return s < 0 ? 0 : s > 1 ? 1 : s;
};

/**
 * Upsert the caller's OWN opt-in choice. `eligible` is deliberately NOT settable
 * here — a contributor can opt in, but eligibility is service-owned. When the
 * row is created by an opt-in, eligible stays at its column default (false)
 * until a trusted path sets it.
 */
export async function setContributorOptIn(
  sc: any,
  contributorId: string,
  optedIn: boolean,
  city: string | null,
): Promise<{ ok: boolean; reason?: string }> {
  const row = {
    contributor_id: contributorId,
    opted_in: optedIn === true,
    city: city ?? null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await sc
    .from("media_view_request_optins")
    .upsert(row, { onConflict: "contributor_id" });
  if (error) return { ok: false, reason: String((error as any).message ?? "db_error") };
  return { ok: true };
}

/**
 * Whether the recipient count in a CreateViewRequestResult was MEASURED.
 *
 * Declared here rather than inline in CreateViewRequestResult because the
 * interface sits above this file's last doc-cited line (182) and
 * may only be edited one line for one line; an `extends` is that one line.
 *
 * `recipientCount: 0` has two causes and they are not the same fact:
 *   • the opt-in registry was read and nobody was eligible — the normal
 *     pre-launch outcome, and a genuine answer;
 *   • the registry could not be read at all, so nobody could be selected.
 * Both ask nobody (the fail-closed direction this service already had). Only
 * the second is a count that was never taken, and only this flag says so.
 */
export interface ViewRequestRecipientDetermination {
  /** false ⇒ the opt-in registry was unreadable, so `recipientCount` is not a measurement. */
  recipientsDetermined?: boolean;
}

// ── One open request for a place, and for how long ─────────────────────────────
//
// A request is over when its task was completed, declined or ran out, or when its time is up (viewRequestState); then the
// place can be asked about again. Until then the person who asked gets the answer they had, and everybody else hears that
// one is open. Two at the same moment: the id of a new row follows from the row before it, so the primary key lets one of
// them store it, and the other takes its own task back.

const LEDGER_COLUMNS = "id, requester_id, subject_id, claim_family, question, status, created_at, expires_at, mission_candidate_id";

interface LedgerRow extends OpenRequestRow {
  id: string; requesterId: string; question: string; createdAt: string | null; expiresAt: string | null; missionCandidateId: string | null;
}

const ledgerRowOf = (r: any): LedgerRow => ({
  id: r.id, requesterId: r.requester_id, subjectId: r.subject_id, claimFamily: String(r.claim_family ?? ""), question: r.question,
  status: r.status, createdAt: r.created_at ?? null, expiresAt: r.expires_at ?? null, missionCandidateId: r.mission_candidate_id ?? null,
});

const isSameRequest = (r: LedgerRow, input: CreateViewRequestInput): boolean =>
  r.status === "open" && r.requesterId === input.requesterId && r.question === input.question;

/** The answer to a request that is stored already: as the first one, with who could be asked now. */
const answerFor = (r: LedgerRow, recipients: string[], recipientsDetermined: boolean): CreateViewRequestResult => ({
  ok: true, requestId: r.id, missionCandidateId: r.missionCandidateId ?? undefined, recipientCount: recipients.length, recipients, recipientsDetermined,
});

/** For ILIKE: contains this text, taken literally. */
const containing = (text: string) => `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`;

/** The rows with what they are by now; an open one that is over is closed in the ledger too, after its task. A task that cannot be read ends nothing. */
async function closeWhatIsOver(sc: any, ledger: LedgerRow[]): Promise<LedgerRow[]> {
  const tasks = ledger.filter((r) => r.status === "open" && r.missionCandidateId).map((r) => r.missionCandidateId!);
  const read = tasks.length ? await sc.from("intel_mission_candidates").select("id, status").in("id", tasks) : null;
  const taskStatus = new Map<string, string>((Array.isArray(read?.data) ? read.data : []).map((t: any) => [t.id, t.status]));
  const out: LedgerRow[] = [], nowMs = Date.now(), now = new Date(nowMs).toISOString();
  for (const r of ledger) {
    const state = r.status === "open" ? viewRequestState({ ...r, taskStatus: taskStatus.get(r.missionCandidateId ?? "") ?? null }, nowMs) : r.status;
    if (state !== r.status && state === "expired" && r.missionCandidateId) { // nobody is asked any more for what nobody waits for; who was asked already may still answer
      const { error } = await sc.from("intel_mission_candidates").update({ status: "expired", updated_at: now }).eq("id", r.missionCandidateId).eq("status", "candidate");
      if (error) { out.push(r); continue; } // then the request keeps its place too: never two tasks to hand out
    }
    if (state !== r.status) await sc.from("media_view_requests").update({ status: state, updated_at: now }).eq("id", r.id).eq("status", "open");
    out.push({ ...r, status: state });
  }
  return out;
}

/** Stores the row after the newest one that was read. `first` is the open request that was stored before it, if there is one. */
async function storeOnce(sc: any, asked: { subjectId: string; claimFamily: string }, insertAs: (id: string) => any, ledger: LedgerRow[]): Promise<{ ledgerRes: any; first: LedgerRow | null }> {
  const family = [asked.subjectId.toLowerCase(), asked.claimFamily.trim().toLowerCase()];
  let before = ledger[0]?.id ?? null, ledgerRes: any;
  for (let step = 0; step < 20; step += 1) {
    const id = derivedUuid("media-view-request-v1", JSON.stringify([...family, before]));
    ledgerRes = await insertAs(id);
    if (ledgerRes.error?.code !== "23505") break;
    const stored = await sc.from("media_view_requests").select(LEDGER_COLUMNS).eq("id", id).maybeSingle();
    if (stored.error || !stored.data) break;
    const [now] = await closeWhatIsOver(sc, [ledgerRowOf(stored.data)]);
    if (now!.status === "open") return { ledgerRes, first: now! };
    before = id; // that one is over already: the next place in the row
  }
  return { ledgerRes, first: null };
}

/** Nobody is asked for a request that was not stored. */
async function withdrawTask(sc: any, id: string | undefined): Promise<void> {
  if (id) await sc.from("intel_mission_candidates").update({ status: "aborted", updated_at: new Date().toISOString() }).eq("id", id).eq("status", "candidate");
}
