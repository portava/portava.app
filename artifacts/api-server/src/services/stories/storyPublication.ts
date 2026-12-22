/**
 * One upload becomes at most one Story per account (migration 4410).
 *
 * The database decides. publish_story and cancel_story_publication run under one
 * lock per account and leave a receipt that outlives the Story, so a retry, a lost
 * reply or "Forget" cannot publish an upload twice.
 */
import type { Response } from "express";
import { sendError } from "../../lib/http.js";
import type { AppStorageRef } from "../../lib/mediaUrl.js";

export type PublishOutcome =
  | { outcome: "created" | "repeated"; story: Record<string, unknown> }
  /** Published before and no longer live: expired, deleted, removed or purged. */
  | { outcome: "finished" }
  | { outcome: "cancelled" }
  /** The operation or the upload belongs to a request with other content or audience. */
  | { outcome: "conflict" }
  | { outcome: "unverified" }
  | { outcome: "unavailable" };

export type CancelOutcome =
  | { outcome: "cancelled" | "rate_limited" | "unavailable" }
  | { outcome: "published"; story: Record<string, unknown> | null };

export const uploadKey = (ref: AppStorageRef) => `${ref.bucket}/${ref.path}`;
const unverified = (error: { code?: string } | null) =>
  error?.code === "SCHEMA_MISSING" || error?.code === "SCHEMA_UNKNOWN";
const missing = (error: any) => error?.code === "PGRST202" || error?.code === "42883";
const isRow = (value: any): value is Record<string, unknown> => !!value && typeof value.id === "string";

export async function publishStory(sc: any, owner: string, operation: string | null, ref: AppStorageRef, story: Record<string, unknown>): Promise<PublishOutcome> {
  const call = () => sc.rpc("publish_story", { p_owner: owner, p_operation: operation, p_upload: uploadKey(ref), p_story: story });
  let { data, error } = await call();
  // An insert by an older API version took the upload between our read and our write.
  // Its receipt is committed now, so the second answer is the final one.
  if (error?.code === "23505") ({ data, error } = await call());
  if (unverified(error)) return { outcome: "unverified" };
  if (missing(error)) return { outcome: "unavailable" };
  if (error) throw error;
  if (["created", "repeated"].includes(data?.outcome) && isRow(data.story)) return { outcome: data.outcome, story: data.story };
  if (["finished", "cancelled", "conflict"].includes(data?.outcome)) return { outcome: data.outcome };
  throw new Error("publish_story returned no usable outcome");
}

export async function cancelStoryPublication(sc: any, owner: string, operation: string, ref: AppStorageRef | null): Promise<CancelOutcome> {
  const { data, error } = await sc.rpc("cancel_story_publication", { p_owner: owner, p_operation: operation, p_upload: ref && uploadKey(ref) });
  if (unverified(error) || missing(error)) return { outcome: "unavailable" };
  if (error) throw error;
  if (data?.outcome === "published") return { outcome: "published", story: isRow(data.story) ? data.story : null };
  if (["cancelled", "rate_limited"].includes(data?.outcome)) return { outcome: data.outcome };
  throw new Error("cancel_story_publication returned no usable outcome");
}

/** The published columns only. The function returns the whole row. */
export function pickColumns(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  return Object.fromEntries(columns.split(", ").map((name) => [name, row[name] ?? null]));
}

const REFUSED = {
  finished: { error: "story_already_shared", message: "This story was already shared. It is no longer live." },
  cancelled: { error: "story_share_cancelled", message: "This share was cancelled. Choose the photo or video again to share it." },
  conflict: { error: "story_share_conflict", message: "This upload was already used for a different story." },
} as const;

/** Publish and answer. False only for a missing RPC after the readiness check and a client without an operation ID. */
export async function answerPublication(res: Response, sc: any, owner: string, operation: string | null, ref: AppStorageRef, story: Record<string, unknown>, columns: string): Promise<boolean> {
  const published = await publishStory(sc, owner, operation, ref, story);
  if (published.outcome === "created" || published.outcome === "repeated") {
    res.status(201).json({ ...pickColumns(published.story, columns), viewCount: 0 });
    return true;
  }
  // A mismatched receipt may mean a different version is installed. Never
  // bypass it with a direct insert, including for older clients.
  if (published.outcome === "unverified") {
    sendError(res, "degraded_unavailable", "Story publishing is temporarily unavailable.");
    return true;
  }
  if (published.outcome !== "unavailable") { res.status(409).json(REFUSED[published.outcome]); return true; }
  // A client that relies on its receipt must not be told that it has one.
  if (!operation) return false;
  sendError(res, "degraded_unavailable", "Stories can't be shared right now. Please try again later.");
  return true;
}
