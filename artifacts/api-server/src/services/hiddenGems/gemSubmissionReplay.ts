/**
 * One submission makes one gem, however many times it is sent.
 *
 * A client that loses the reply to POST /api/hidden-gems cannot know whether
 * the gem was saved, so it sends the same submission again under the same
 * `Idempotency-Key`. The gem's own primary key is derived from that key and the
 * authenticated submitter, as lib/mediaViewReceipt.ts does for rank_events: the
 * existing PRIMARY KEY decides which of two simultaneous requests creates the
 * row, and the other is answered with it. No extra column or index is needed.
 *
 * The submitter is part of the id, so one user's key can neither find nor block
 * another user's gem. No header means no promise: an older client keeps the
 * behaviour it had.
 */
import type { Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendError } from "../../lib/http.js";
import { readIdempotencyKey } from "../../lib/idempotencyKey.js";
import { derivedUuid } from "../memory/memoryIdentity.js";
import { applyGemPrivacy } from "./HiddenGemPrivacyGuard.js";
import { approximatePointToStore } from "./gemApproximatePoint.js";
import { getGem, type CreateGemInput } from "./HiddenGemService.js";

type Submission = Omit<CreateGemInput, "submittedBy" | "id">;

/** Stable for one (submitter, key) pair; never an authorization. */
export function gemSubmissionId(userId: string, key: string): string {
  return derivedUuid("hidden-gem-submission-v1", JSON.stringify([userId.toLowerCase(), key]));
}

/**
 * Read the request's key and answer it when its gem already exists.
 *
 * Returns the id to create the gem under (undefined when no key was sent), or
 * null when the response has been sent. Runs before the place and trip checks:
 * a gem that was saved is still the answer after its trip has ended.
 */
export async function openGemSubmission(
  req: Request, res: Response, db: SupabaseClient, userId: string, input: Submission,
): Promise<{ id: string | undefined } | null> {
  const read = readIdempotencyKey(req.headers["idempotency-key"]);
  if (!read.ok) {
    if (read.reason === "idempotency_key_required") return { id: undefined };
    sendError(res, "invalid_payload", read.message);
    return null;
  }
  const id = gemSubmissionId(userId, read.key);
  return (await replayGemSubmission(res, db, userId, id, input)) ? null : { id };
}

/** Answer with the gem this submission already made. False: there is none, and nothing was sent. */
export async function replayGemSubmission(
  res: Response, db: SupabaseClient, userId: string, id: string, input: Submission,
): Promise<boolean> {
  try {
    const gem = (await getGem(db, id, "submission")) as any;
    if (!gem || gem.submitted_by !== userId) return false;
    if (!sameContents(gem, input)) {
      sendError(res, "conflict", "This Idempotency-Key was already used for a different gem");
      return true;
    }
    // Compare creation-only fields server-side. Keep the normal response projection.
    const { visibility, crowd_level, accessibility, source_confirmation, ...standard } = gem;
    const safe = await applyGemPrivacy(standard, db, userId); // null also for a gem removed since: neither shown again nor made twice
    if (!safe) sendError(res, "not_found", "Gem not found");
    else res.status(200).json({ ok: true, gem: safe, replayed: true });
  } catch (err: any) {
    sendError(res, "db_error", err?.message);
  }
  return true;
}

/**
 * Did this key create the gem now being sent? The fields no edit route can
 * change are always compared. The rest are compared only while the row is as it
 * was inserted: after an edit they differ for an honest retry too. The linked
 * place is left out because a place merge can move it. The approximate point is
 * the one sent, or the one the server derived in its place, at submission or when
 * the gem became approximate later.
 */
function sameContents(gem: any, input: Submission): boolean {
  const derived = approximatePointToStore({
    sensitivity_level: "approximate", latitude: input.latitude, longitude: input.longitude,
    approx_latitude: input.approxLatitude, approx_longitude: input.approxLongitude,
  });
  const isDerived = derived !== null && gem.approx_latitude === derived.approx_latitude && gem.approx_longitude === derived.approx_longitude;
  const fixed: Array<[unknown, unknown]> = [
    [gem.category, input.category], [gem.city, input.city],
    [gem.country, input.country], [gem.neighborhood, input.neighborhood],
    [gem.latitude, input.latitude], [gem.longitude, input.longitude],
    ...(isDerived ? [] : [[gem.approx_latitude, input.approxLatitude], [gem.approx_longitude, input.approxLongitude]] as Array<[unknown, unknown]>),
    [gem.image_url, input.imageUrl],
    // The creation API takes a boolean, migration 2057 stores it as text.
    [gem.source_confirmation, input.sourceConfirmation == null ? null : String(input.sourceConfirmation)],
  ];
  const editable: Array<[unknown, unknown]> = gem.updated_at !== gem.created_at ? [] : [
    [gem.name, input.name],
    [gem.visibility, input.visibility ?? "public"], [gem.crowd_level, input.crowdLevel],
    [gem.accessibility, input.accessibility], [gem.description, input.description],
    [JSON.stringify(gem.vibe_tags ?? []), JSON.stringify(input.vibeTags ?? [])],
    [gem.price_range, input.priceRange], [gem.safety_notes, input.safetyNotes],
    [gem.best_time_to_go, input.bestTimeToGo],
    [gem.layover_safe ?? false, input.layoverSafe ?? false],
    [gem.minimum_layover_minutes, input.minimumLayoverMinutes],
    [gem.sensitivity_level, input.sensitivityLevel ?? "public"],
  ];
  return [...fixed, ...editable].every(([saved, sent]) => (saved ?? null) === (sent ?? null));
}
