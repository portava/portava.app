/**
 * The photos a person attached to a report (POST /moderation/report), for the moderators.
 *
 * They lie in the private bucket and open for nobody but the person who sent them (lib/mediaAccess.ts). A moderator
 * gets an address that lives for a minute, for one report at a time, on request. The list only says how many there are:
 * a private photo is not handed out with every page of it.
 */
import { isExactObjectPath } from "./mediaUrl.js";
import { isOwnStoredFile } from "./mediaPathOwnership.js";
import { provesObjectMissing } from "./media/objectRemoval.js";
import { postMediaStorageRef } from "./media/postMediaModerationHold.js";

/** Long enough to load a picture on a slow connection, too short to pass on. */
const OPEN_FOR_S = 60;
const MOST = 10;

interface PhotoColumns { image_url?: string | null; details?: string | null }

/** The first photo has a column. A later report of the same thing adds its photo to the words (openReportAddition.ts). */
export function photosOfReport({ image_url, details }: PhotoColumns): string[] {
  const added = [...(details ?? "").matchAll(/^Photo: (\S+)$/gm)].map((line) => line[1]!);
  return [...new Set([...(image_url ? [image_url] : []), ...added])].slice(0, MOST);
}

export type ReportPhoto =
  | { state: "ok"; url: string }
  /** The storage says that the file is not there. */
  | { state: "gone" }
  /** Not known: another try may bring it. */
  | { state: "unavailable" }
  /** An address elsewhere, or the file of somebody who did not send this report. It is not opened for anybody. */
  | { state: "not_opened" };

/** `reporter_id` is null once that person's account is deleted. The photo stays as evidence, and only the column counts then. */
export async function openReportPhotos(sc: any, report: PhotoColumns & { reporter_id: string | null }, seconds = OPEN_FOR_S): Promise<ReportPhoto[]> {
  return Promise.all(photosOfReport(report).map(async (ref): Promise<ReportPhoto> => {
    const file = postMediaStorageRef(ref);
    if (file.kind !== "object" || !isExactObjectPath(file.bucket, file.path)) return { state: "not_opened" };
    const sent = report.reporter_id ? isOwnStoredFile(file.bucket, file.path, report.reporter_id) : ref === report.image_url;
    if (!sent) return { state: "not_opened" };
    try {
      const { data, error } = await sc.storage.from(file.bucket).createSignedUrl(file.path, seconds);
      if (data?.signedUrl && !error) return { state: "ok", url: data.signedUrl };
      return { state: await provesObjectMissing(sc, file.bucket, error) ? "gone" : "unavailable" };
    } catch { return { state: "unavailable" }; }
  }));
}
