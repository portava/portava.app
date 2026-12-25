/**
 * What a person gave with an appeal (POST /appeals), for the administrators.
 *
 * It is a web link or a photo that was uploaded for it. A link is told as a link, with the host it leads to, and nothing
 * here or in the app loads it. A photo lies in the private bucket: the list only says that there is one, and on request
 * it opens for a minute, as the photos of a report do (lib/reportPhotos.ts), if the appellant uploaded it.
 */
import { postMediaStorageRef } from "./media/postMediaModerationHold.js";
import { openReportPhotos, type ReportPhoto } from "./reportPhotos.js";
import { picturesOf, type AppealRow } from "./appealSubject.js";

export type AppealEvidence =
  | { kind: "none" }
  | { kind: "link"; url: string; host: string }
  /** Something in our own storage, in any spelling. Whose it is and whether it is there is asked when it is opened. */
  | { kind: "photo" }
  /** Neither of the two, such as a script that an earlier version took. It is not passed on. */
  | { kind: "unusable" };

export function isWebLink(v: string): boolean {
  return URL.canParse(v) && /^https?:$/.test(new URL(v).protocol);
}

export function evidenceOf(stored: string | null | undefined): AppealEvidence {
  if (!stored?.trim()) return { kind: "none" };
  if (postMediaStorageRef(stored).kind !== "foreign") return { kind: "photo" };
  if (!isWebLink(stored)) return { kind: "unusable" };
  const { href, host } = new URL(stored); // as a browser reads it, so that what is shown is what opens
  return { kind: "link", url: href, host };
}

/** Null when there is no photo to open. */
export async function openAppealPhoto(sc: any, appeal: { appellant_id: string; evidence_url: string | null }): Promise<ReportPhoto | null> {
  if (evidenceOf(appeal.evidence_url).kind !== "photo") return null;
  const [photo] = await openReportPhotos(sc, { reporter_id: appeal.appellant_id, image_url: appeal.evidence_url });
  return photo ?? null;
}

const MOST = 10;
/** The pictures of what the appeal is about (lib/appealSubject.ts), also of something that is hidden now. Only files of the person who appeals. Null when they could not be read. */
export async function openAppealedPhotos(sc: any, appeal: AppealRow): Promise<ReportPhoto[] | null> {
  const refs = await picturesOf(sc, appeal);
  return refs && (await Promise.all(refs.slice(0, MOST).map((image_url) => openReportPhotos(sc, { reporter_id: appeal.appellant_id, image_url })))).flat();
}
