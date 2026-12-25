/**
 * The photos of a review (POST /reviews), for the people who may read it.
 *
 * Owner, 2026-12-25: show them on all reviews, to every signed-in person who may read the review. An anonymous review
 * does not say who wrote it, and neither may its photos.
 *
 * The address of a file names the person who uploaded it and the moment they did (post-media/<person>/<time>.jpg). So a
 * photo of a review has an address of its own: the review, and the place of the photo in it. A review with a name uses
 * the same, so that the address does not tell the two apart. The file's own address stays closed to other people
 * (lib/mediaAccess.ts). If it opened as well, a reader could try the moments before an anonymous review for everybody
 * they suspect, and would learn from the one that opens who wrote it.
 */
import { readPlaceInteraction } from "./discoveryPlaceGovernance.js";
import { postMediaStorageRef } from "./media/postMediaModerationHold.js";
import { isOwnStoredFile } from "./mediaPathOwnership.js";
import { openReportPhotos, type ReportPhoto } from "./reportPhotos.js";

/** Stands in the media address where a bucket would (routes/mediaFile.ts). No bucket has this name. */
export const REVIEW_PHOTOS = "review-photos";

interface StoredFile { bucket: string; path: string }

/** The file behind one entry. Only what the author uploaded counts: an address elsewhere would tell its owner who reads the review. */
function fileOf(ref: unknown, authorId: string): StoredFile | null {
  const file = typeof ref === "string" ? postMediaStorageRef(ref) : null;
  return file?.kind === "object" && file.bucket === "post-media" && isOwnStoredFile(file.bucket, file.path, authorId) ? { bucket: file.bucket, path: file.path } : null;
}
const listOf = (photos: unknown): unknown[] => (Array.isArray(photos) ? photos : []);

/** For the author, who edits the review: the photos as they are stored. */
export function ownReviewPhotos(photos: unknown, authorId: string): string[] {
  return listOf(photos).filter((ref): ref is string => fileOf(ref, authorId) !== null);
}

/** For a reader: an address for each photo. It opens nothing by itself, and only for this reader. Somebody who is not signed in gets none. */
export function reviewPhotoAddresses(review: { id: string; reviewer_id: string; photos?: unknown }, viewerId: string | null): string[] {
  if (!viewerId) return [];
  return listOf(review.photos).flatMap((ref, n) => (fileOf(ref, review.reviewer_id) ? [`/api/media/file/${REVIEW_PHOTOS}/${review.id}/${n}?viewer=${viewerId}`] : []));
}

/**
 * The file that `<review>/<place>` stands for, if this person may read the review now. The rules are those of the lists
 * in routes/reviews.ts: published, of a trip or a place, the place not hidden from them, and the account of the author
 * in use. Whether one of the two has blocked the other, and whether the file itself was taken down, is asked with the
 * file (authorizeReviewPhoto).
 */
export async function reviewPhotoFile(sc: any, viewerId: string, address: string): Promise<StoredFile | "not_found" | "unreadable"> {
  const [, id, place] = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(\d{1,2})$/i.exec(address) ?? [];
  if (!id) return "not_found";
  const { data: review, error } = await sc.from("reviews").select("id, reviewer_id, entity_type, entity_id, state, photos").eq("id", id.toLowerCase()).maybeSingle();
  if (error) return "unreadable";
  const file = review ? fileOf(listOf(review.photos)[Number(place)], review.reviewer_id) : null;
  if (!file || review.state !== "published" || !["trip", "place"].includes(review.entity_type)) return "not_found";
  if (review.entity_type === "place") {
    const visible = await readPlaceInteraction(sc, review.entity_id, viewerId);
    if (visible !== true) return visible === null ? "unreadable" : "not_found";
  }
  const { data: author, error: authorError } = await sc.from("profiles").select("id, account_status").eq("id", review.reviewer_id).maybeSingle();
  if (authorError) return "unreadable";
  return author && (author.account_status ?? "active") === "active" ? file : "not_found";
}

/** Every photo the review names, whatever stands there. A moderator is told of all of them, also of one that no reader is shown. */
export const storedReviewPhotos = (photos: unknown): string[] => listOf(photos).filter((ref): ref is string => typeof ref === "string" && ref !== "");

/**
 * For the moderator of a report about this review: each photo opens for a minute, as the photos of a report do
 * (lib/reportPhotos.ts), if the author uploaded it. A review that is hidden or removed, or whose author's account is not
 * in use, is no exception: that is what they have to judge. The address names the author, also of an anonymous review.
 * So it is only for somebody whom the report tells the author already (GET /admin/moderation/reports/:id/review-photos).
 */
export async function openReportedReviewPhotos(sc: any, review: { reviewer_id: string | null; photos?: unknown }): Promise<ReportPhoto[]> {
  const { reviewer_id: author, photos } = review;
  // Without a sender openReportPhotos trusts the column. Nobody checked whose file a review names, so here nothing opens then.
  return (await Promise.all(storedReviewPhotos(photos).map(async (ref): Promise<ReportPhoto[]> =>
    (author ? openReportPhotos(sc, { reporter_id: author, image_url: ref }) : [{ state: "not_opened" }])))).flat();
}
