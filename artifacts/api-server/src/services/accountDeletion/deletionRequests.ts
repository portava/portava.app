import { z } from "zod";
import { assertAccountMediaEmpty } from "./accountMediaDeletion.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface DeletionReview {
  deletionRequestId: string;
  requestedAt: string;
  scheduledAt: string;
}

interface RequestRecord {
  deletion_request_id: string;
  requested_at: string;
  scheduled_at: string;
}

export function reviewedRequest(row: RequestRecord): DeletionReview {
  return { deletionRequestId: row.deletion_request_id, requestedAt: row.requested_at, scheduledAt: row.scheduled_at };
}

function valid(review: DeletionReview) {
  return typeof review.deletionRequestId === "string" && !!review.deletionRequestId
    && typeof review.requestedAt === "string" && Number.isFinite(Date.parse(review.requestedAt))
    && typeof review.scheduledAt === "string" && Number.isFinite(Date.parse(review.scheduledAt));
}

type Action = "schedule" | "cancel" | "reactivate" | "reserve" | "begin";
interface Transition { state: string; request?: string; scheduledAt?: string; token?: string }

async function transition(sc: SupabaseClient, action: Action, user: string, review?: DeletionReview,
                          actor?: string | null, claim?: string): Promise<Transition> {
  if (!user || (review && !valid(review))) return { state: "unverified" };
  const { data, error } = await sc.rpc("account_deletion_transition", {
    p_action: action, p_user: user, p_request: review?.deletionRequestId ?? null,
    p_requested: review?.requestedAt ?? null, p_due: review?.scheduledAt ?? null,
    p_claim: claim ?? null, p_admin: actor ?? null,
  });
  if (error || typeof data?.state !== "string") return { state: "unverified" };
  return data;
}

// Retain the observed cycle across the read/write gap. The procedure locks the
// profile and request together and compares both timestamps at full precision.
export async function changeDeletionHold(sc: SupabaseClient, action: "schedule" | "reactivate" | "cancel",
                                         user: string): Promise<Transition> {
  try {
    let review: DeletionReview | undefined;
    if (action !== "schedule") {
      const { data, error } = await sc.from("user_deletion_requests")
        .select("deletion_request_id,requested_at,scheduled_at,status").eq("user_id",user).maybeSingle();
      if (error) return { state: "unverified" };
      if (data?.status === "pending") review = reviewedRequest(data);
      else if (data && data.status !== "cancelled") return { state: "in_progress" };
      else if (action === "cancel") return { state: "absent" };
    }
    const reply = await transition(sc,action,user,review);
    if (reply.state === "scheduled" && (!reply.request || !reply.scheduledAt || !Number.isFinite(Date.parse(reply.scheduledAt)))) {
      return { state: "unverified" };
    }
    if (review && (reply.state === "cancelled" || reply.state === "reactivated") && reply.request !== review.deletionRequestId) {
      return { state: "unverified" };
    }
    return reply;
  } catch { return { state: "unverified" }; }
}

// Only a pending reservation can expire and be taken over. An executor must
// receive the one matching begin acknowledgement before the first media call.
export async function claimDeletion(sc: SupabaseClient, user: string, review: DeletionReview,
                                    actor: string | null): Promise<string | null> {
  const reserve = await transition(sc, "reserve", user, review, actor);
  if (reserve.state !== "reserved" || reserve.request !== review.deletionRequestId || typeof reserve.token !== "string" || !reserve.token) return null;
  if (!await deletionCheckpoint(sc, "preflight", user, review, reserve.token)) return null;
  const start = await transition(sc, "begin", user, review, actor, reserve.token);
  return start.state === "executing" && start.request === review.deletionRequestId &&
    start.token === reserve.token ? reserve.token : null;
}

export const DELETION_POLICY_VERSION = "d6-2026-08-23";
export const DELETION_WORKER_VERSION = "2026-12-17.1";

type Counts = Record<string, number>;

export async function deletionCheckpoint(sc: SupabaseClient, action: "preflight" | "prepare" | "recover",
  user: string, review: DeletionReview, token: string, deleted: Counts = {}, tombstoned: Counts = {},
  checkAfter: string | null = null): Promise<boolean> {
  const { data, error } = await sc.rpc("account_deletion_auth_checkpoint", {
    p_action: action, p_user: user, p_request: review.deletionRequestId, p_requested: review.requestedAt,
    p_due: review.scheduledAt, p_claim: token, p_policy: DELETION_POLICY_VERSION, p_worker: DELETION_WORKER_VERSION,
    p_deleted: deleted, p_tombstoned: tombstoned, p_check_after: checkAfter,
  });
  const verdict = { preflight: "ready", prepare: "prepared", recover: "completed" }[action];
  return !error && data?.state === verdict && data.request === review.deletionRequestId &&
    (action === "recover" || data.token === token);
}

export async function authAbsenceConfirmed(sc: SupabaseClient, user: string): Promise<boolean> {
  const reply = await sc.auth.admin.getUserById(user);
  return reply?.data?.user === null && reply.error?.status === 404 && reply.error.code === "user_not_found";
}

const id = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
const instant = z.string().refine(value => Number.isFinite(Date.parse(value)));
const counts = z.record(z.string(), z.number().int().nonnegative().safe());
const work = z.object({
  user_id: id, deletion_request_id: id, execution_token: id,
  requested_at: instant, scheduled_at: instant, auth_check_after: instant,
  deleted_counts: counts.refine(map => Object.keys(map).every(key => key === "media_assets" || key === "posts")),
  tombstoned_counts: counts.refine(map => Object.keys(map).every(key => key === "posts")),
}).strict();

export const receiptColumns = "deletion_request_id, user_id, status, completed_at, execution_token, execution_started_at, execution_lease_expires_at, executed_by, auth_check_after, policy_version, worker_version, deleted_counts, tombstoned_counts";

export function receiptMatches(row: any, review: DeletionReview, deleted: Counts, tombstoned: Counts, at?: string) {
  const sameCounts = (value: unknown, counts: Counts) =>
    !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(counts).length &&
    Object.entries(counts).every(([key,n]) => (value as Counts)[key] === n);
  return row?.deletion_request_id === review.deletionRequestId && row.status === "completed" &&
    row.user_id === null && row.execution_token === null && row.executed_by === null &&
    row.execution_started_at === null && row.execution_lease_expires_at === null && row.auth_check_after === null &&
    Number.isFinite(Date.parse(row.completed_at)) && (at === undefined || Date.parse(row.completed_at) === Date.parse(at)) &&
    row.policy_version === DELETION_POLICY_VERSION && row.worker_version === DELETION_WORKER_VERSION &&
    sameCounts(row.deleted_counts, deleted) && sameCounts(row.tombstoned_counts, tombstoned);
}

// Only reconcile a fully staged receipt. This path can read Auth but can
// never issue a delete, reacquire execution or repeat the content cascade.
export async function reconcileDeletionReceipts(sc: SupabaseClient) {
  const result = { checked: 0, recovered: 0, unresolved: 0, needsReview: false, unavailable: false };
  try {
    const { data, error } = await sc.rpc("account_deletion_auth_due", {
      p_policy: DELETION_POLICY_VERSION, p_worker: DELETION_WORKER_VERSION,
    });
    if (error || !Array.isArray(data?.checks) || data.checks.length > 10 || typeof data.needs_review !== "boolean") {
      return { ...result, unavailable: true };
    }
    result.needsReview = data.needs_review;
    for (const candidate of data.checks) {
      result.checked++;
      try {
        const item = work.parse(candidate);
        const review = reviewedRequest(item);
        const deleted = item.deleted_counts;
        const tombstoned = item.tombstoned_counts;
        if (!await authAbsenceConfirmed(sc, item.user_id)) continue;
        await assertAccountMediaEmpty(sc, item.user_id);
        try {
          await deletionCheckpoint(sc, "recover", item.user_id, review, item.execution_token, deleted, tombstoned, item.auth_check_after);
        } catch { /* A committed reply can be lost. Always read the original receipt. */ }
        const stored = await sc.from("user_deletion_requests").select(receiptColumns)
          .eq("deletion_request_id", review.deletionRequestId)
          .eq("requested_at", review.requestedAt).eq("scheduled_at", review.scheduledAt).maybeSingle();
        if (!stored.error && receiptMatches(stored.data, review, deleted, tombstoned)) result.recovered++;
      } catch { /* Defer this request. Never include subjects, tokens or raw errors in diagnostics. */ }
    }
    result.unresolved = result.checked - result.recovered;
  } catch { result.unavailable = true; }
  return result;
}
