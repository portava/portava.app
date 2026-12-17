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
  const start = await transition(sc, "begin", user, review, actor, reserve.token);
  return start.state === "executing" && start.request === review.deletionRequestId &&
    start.token === reserve.token ? reserve.token : null;
}
