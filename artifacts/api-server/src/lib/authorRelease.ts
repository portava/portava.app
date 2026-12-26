/**
 * What the author of a post may do with one that is not out: send it out, cancel
 * it, and post a cancelled one again. Asked by the routes behind the page of
 * waiting posts (routes/posts.ts).
 *
 * A post under review leaves the review by a moderator's decision only, whatever
 * its author asks for. The sentences here are shown to the author as they are.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isKillSwitchEngaged } from "./featureFlags.js";
import { isAcceptedTripMember, type ApiErrorCode } from "./http.js";
import type { LocationPrivacyMode } from "./postSchemas.js";

type Log = { warn?: (o: object, m: string) => void; error?: (o: object, m: string) => void };
type Refusal = { code: ApiErrorCode; message: string };
interface OwnPost { id: string; author_id: string; post_status: string | null; visibility: string; trip_id?: string | null; content?: string | null; created_at?: string }

const UNDER_REVIEW = "This post is under review. It goes out only if it is approved.";
const UNDER_REVIEW_AGAIN = "This post was under review when you cancelled it, so it is under review again. It goes out only if it is approved.";
const UNDER_REVIEW_NOT_CANCELLED = "This post is under review, so it can't be cancelled. You can delete it instead.";
const NOT_WAITING = "This post is not waiting to go out, so it cannot be published here.";
const ALREADY_OUT = "This post is already out. You can edit or delete it on your profile.";
const CHANGED_MEANWHILE = "This post has changed in the meantime. Look at the list again.";
export const TAKEN_DOWN_MESSAGE = "A moderator took this post down, so you can't put it back yourself. You can appeal the decision.";
const NOT_CHECKED = "We could not check whether this post may go out. Nothing was changed. Please try again.";

/** It goes out by itself, for a place or a time. */
export function isWaiting(status: string): boolean {
  return status === "pending_location_exit" || status === "pending_delay";
}

/** Why a write that names the state it has read did not happen. */
export function refusedWrite(error: { code?: string; message: string }): Refusal {
  return error.code === "PGRST116" ? { code: "conflict", message: CHANGED_MEANWHILE } : { code: "db_error", message: error.message };
}

/** Null: its author may send it out now. Otherwise why not. */
export async function whyNotOut(sc: SupabaseClient, post: OwnPost, log: Log): Promise<Refusal | null> {
  const status = post.post_status ?? "published";
  if (status === "published" || isWaiting(status)) return null;
  if (status === "pending_safety_review") return { code: "forbidden", message: UNDER_REVIEW };
  if (status !== "canceled") return { code: "forbidden", message: NOT_WAITING };

  // Posting it again is posting: what is asked of a new post is asked here too.
  if (await isKillSwitchEngaged(sc, "disable_posting")) return { code: "feature_disabled", message: "Posting is temporarily disabled" };
  if (post.trip_id && !(await isAcceptedTripMember(sc, post.trip_id, post.author_id))) {
    return { code: "not_member", message: "You are no longer a member of this trip, so this post can't go out there." };
  }
  const open = await reviewIsOpen(sc, post);
  if (open === null) return { code: "degraded_unavailable", message: NOT_CHECKED };
  if (open) {
    const back = await sc.from("posts").update({ post_status: "pending_safety_review" }).eq("id", post.id).eq("post_status", "canceled").select("id").single();
    return back.error ? refusedWrite(back.error) : { code: "forbidden", message: UNDER_REVIEW_AGAIN };
  }
  // One that was cancelled before its copy went with it: whoever may see the post now may not be who could then.
  return (await withdrawPassportCopy(sc, post, log)) ? null : { code: "degraded_unavailable", message: NOT_CHECKED };
}

/** Null: its author may cancel it. Asked twice, it stays cancelled. */
export function whyNotCancelled(status: string | null): Refusal | null {
  if (status === "canceled" || isWaiting(status ?? "")) return null;
  if (status === "pending_safety_review") return { code: "forbidden", message: UNDER_REVIEW_NOT_CANCELLED };
  return (status ?? "published") === "published" ? { code: "conflict", message: ALREADY_OUT } : { code: "forbidden", message: NOT_WAITING };
}

/**
 * A post could once be cancelled while it was under review, and its state then no
 * longer said so. The records do: a moderator's last decision about it, or else
 * that the server itself had held it. Null: unreadable.
 */
async function reviewIsOpen(sc: SupabaseClient, post: OwnPost): Promise<boolean | null> {
  const [decided, held] = await Promise.all([
    sc.from("moderation_actions").select("action_type, metadata").eq("target_user_id", post.author_id).eq("metadata->>target_id", post.id)
      .in("action_type", ["content_flagged", "content_approved", "content_removed"]).order("created_at", { ascending: false }).limit(1),
    sc.from("delayed_post_location_events").select("id").eq("post_id", post.id).eq("event_type", "credit_rate_limited").limit(1),
  ]);
  if (decided.error || held.error) return null;
  const last = decided.data?.[0];
  return last ? last.action_type !== "content_approved" : (held.data ?? []).length > 0;
}

/**
 * How much of its place a post shows that waits once more until its author has
 * left: no more than it was going to. A hotel, for one, is never named.
 */
export function modeOfWaitingAgain(before: string | null, status: string): LocationPrivacyMode {
  const named = before === null || before === "none" || before.startsWith("delayed_");
  return status !== "canceled" || named ? "delayed_until_exit" : (before as LocationPrivacyMode);
}

/**
 * A cancelled post that is posted again is a new post for whoever reads it: lists
 * go by its date, and one from weeks ago would come up where nobody looks.
 */
export const datePostedAgain = (status: string, nowMs: number): { created_at?: string } => (status === "canceled" ? { created_at: new Date(nowMs).toISOString() } : {});

// ── the copy in the passport ──────────────────────────────────────────────────
//
// It has an audience of its own, which its owner may have made smaller than the
// post's. So it is noted before the copy becomes private, and the copy gets it
// back when the post is out (lib/postReleaseEffects, where every way out ends).

const NOTE = "privacy_changed" as const;

/** One of two audiences does not see it: nobody that both do not have. */
function shared(a: string, b: string): string {
  return a === b || b === "public" ? a : a === "public" ? b : "private";
}

const note = (db: SupabaseClient, post: Pick<OwnPost, "id" | "author_id">, metadata: Record<string, string | null>) =>
  db.from("delayed_post_location_events").insert({ post_id: post.id, user_id: post.author_id, event_type: NOTE, metadata });

/** Nobody but its owner may see the copy. False: that could not be done, and nothing was changed. */
export async function withdrawPassportCopy(db: SupabaseClient, post: OwnPost, log: Log): Promise<boolean> {
  const { data: copy, error } = await db.from("passport_postcards").select("id, visibility").eq("post_id", post.id).eq("user_id", post.author_id).maybeSingle();
  if (!error && (!copy || copy.visibility === "private")) return true;
  const failed = error
    ?? (await note(db, post, { passport_copy: copy!.visibility, audience: post.visibility })).error
    ?? (await db.from("passport_postcards").update({ visibility: "private" }).eq("id", copy!.id)).error;
  if (failed) log.error?.({ err: failed, postId: post.id }, "the passport's copy of a post could not be made private");
  return !failed;
}

/** The copy as it was before it was withdrawn, for nobody who may not see the post, and with the post's text and date as they are now. */
export async function returnPassportCopy(db: SupabaseClient, post: OwnPost, log: Log): Promise<void> {
  const { data, error } = await db.from("delayed_post_location_events").select("metadata")
    .eq("post_id", post.id).eq("event_type", NOTE).not("metadata->passport_copy", "is", null).order("created_at", { ascending: false }).limit(1);
  const held = (data?.[0]?.metadata ?? null) as { passport_copy?: string | null; audience?: string } | null;
  if (error || !held?.passport_copy) { if (error) log.warn?.({ err: error, postId: post.id }, "the passport's copy of a post stays private: its audience could not be read"); return; }
  const visibility = held.passport_copy === held.audience ? post.visibility : shared(held.passport_copy, post.visibility);
  const back = await db.from("passport_postcards").update({ visibility: visibility as never, ...(post.content === undefined ? {} : { caption: post.content }), ...(post.created_at === undefined ? {} : { created_at: post.created_at }) })
    .eq("post_id", post.id).eq("user_id", post.author_id).eq("visibility", "private");
  // Done once. Afterwards the owner's own choice for the copy counts.
  const failed = back.error ?? (await note(db, post, { passport_copy: "", audience: post.visibility })).error;
  if (failed) log.warn?.({ err: failed, postId: post.id }, "the passport's copy of a post could not be given back");
}
