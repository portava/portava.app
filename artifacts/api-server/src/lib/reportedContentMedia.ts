/**
 * The photos and videos of a story, highlight, memory or shared moment, for the administrators: when it was reported
 * (GET /admin/moderation/reports/:id/content-photos), and when its owner appeals (GET /appeals/:id/photos).
 *
 * Most of them are nothing but a photo or a video, so nobody can judge them by their words. The files lie in the private
 * bucket. An administrator gets addresses that live for minutes, for one report or appeal at a time and on request, as
 * for the photos of a report (lib/reportPhotos.ts), and only of files that the person who shows them uploaded.
 *
 * What the page shows to others is what may be judged, and no more: a photo that its owner keeps from the others of a
 * memory, or a post that a shared moment does not show, stays closed and is only counted. For a report, what was deleted
 * or taken down is closed as well, like its words in the list (lib/moderationReportSnapshots.ts).
 */
import { POST_REFERENCE_MEDIA_TYPE } from "../services/postDestinations.js";
import { hiddenItemKeys, itemKey } from "../services/memory/memoryItemVisibility.js";
import { isRemovedMoment } from "./places/sharedMoments.js";
import { openReportPhotos, type ReportPhoto } from "./reportPhotos.js";

/** A photo is loaded at once, a video while it plays. */
const VIDEO_OPEN_FOR_S = 10 * 60;
/** At most this many at a time; `more` says that there are others. */
export const MOST_REPORTED_MEDIA = 30;

/** `words`: what stands beside it on the page. `hidden`: the page does not show it to others, so it stays closed here. */
export type ReportedMedia = (ReportPhoto | { state: "hidden" }) & { words: string | null };

export type ReportedContentMedia =
  | { ok: true; photos: ReportedMedia[]; videos: ReportedMedia[]; more: boolean }
  /** This kind has no page of its own. */
  | { ok: false; reason: "other_kind" }
  /** Deleted by its owner, taken down, or never there. For an appeal: not the appellant's, or never there. */
  | { ok: false; reason: "gone" }
  | { ok: false; reason: "unreadable"; table: string; error: unknown };

/** One of them, before it is opened. `by`: whose upload the file must be. Without a `ref` there is nothing that may be opened. */
interface Shown { ref: string | null; by: string | null; type: unknown; words?: unknown; hidden?: boolean }

const unreadable = (table: string, error: unknown): ReportedContentMedia => ({ ok: false, reason: "unreadable", table, error });
const GONE: ReportedContentMedia = { ok: false, reason: "gone" };
const wordsOf = (words: unknown): string | null => (typeof words === "string" && words.trim() ? words.trim() : null);
/** Stories store "video", highlights and memories a type like "video/mp4". */
const isVideo = ({ type }: Shown): boolean => typeof type === "string" && /^video(\/|$)/i.test(type);

async function open(sc: any, one: Shown): Promise<ReportedMedia> {
  if (one.hidden) return { state: "hidden", words: null };
  // Without a name openReportPhotos trusts the address. Nobody checked it here, so nothing opens then.
  const [file] = one.ref && one.by ? await openReportPhotos(sc, { reporter_id: one.by, image_url: one.ref }, isVideo(one) ? VIDEO_OPEN_FOR_S : undefined) : [];
  return { ...(file ?? { state: "not_opened" as const }), words: wordsOf(one.words) };
}

async function openAll(sc: any, all: Shown[]): Promise<ReportedContentMedia> {
  const shown = all.slice(0, MOST_REPORTED_MEDIA), list = (some: Shown[]) => Promise.all(some.map((one) => open(sc, one)));
  const [photos, videos] = await Promise.all([list(shown.filter((one) => !isVideo(one))), list(shown.filter(isVideo))]);
  return { ok: true, photos, videos, more: all.length > shown.length };
}

async function ofMemory(sc: any, id: string, owner: string): Promise<ReportedContentMedia> {
  const { data, error } = await sc.from("memory_items").select("id, media_url, media_type, caption, position").eq("memory_id", id)
    .order("position", { ascending: true }).limit(MOST_REPORTED_MEDIA + 1);
  if (error) return unreadable("memory_items", error);
  const hidden = await hiddenItemKeys(sc, [id]);
  if (!hidden.ok) return unreadable("memory_items", hidden.detail);
  return openAll(sc, ((data ?? []) as any[]).map((item) => ({
    ref: item.media_url, by: owner, type: item.media_type, words: item.caption, hidden: hidden.keys.has(itemKey(id, item.position)),
  })));
}

/** What its members added, as the page lists it: the newest first, and only what the owner let in. */
async function ofMoment(sc: any, id: string): Promise<ReportedContentMedia> {
  const { data, error } = await sc.from("shared_moment_contributions").select("id, contributor_id, post_id, media_asset_id, caption, created_at")
    .eq("moment_id", id).eq("status", "approved").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(MOST_REPORTED_MEDIA + 1);
  if (error) return unreadable("shared_moment_contributions", error);
  const added = (data ?? []) as any[], ids = (column: string) => [...new Set(added.map((one) => one[column]).filter(Boolean))] as string[];
  const [postIds, assetIds] = [ids("post_id"), ids("media_asset_id")];
  const none = { data: [], error: null };
  const [posts, assets] = await Promise.all([
    postIds.length ? sc.from("posts").select("id, author_id, content, media_urls, media_type, visibility, status, post_status, publish_at, deleted_at").in("id", postIds) : none,
    assetIds.length ? sc.from("media_assets").select("id, owner_user_id, storage_bucket, storage_path, media_type").in("id", assetIds) : none,
  ]);
  if (posts.error) return unreadable("posts", posts.error);
  if (assets.error) return unreadable("media_assets", assets.error);
  const { postIsFeedVisible } = await import("../routes/sharedMoments.js"); // late: a route reads the libraries, not the other way round
  const byId = (rows: any[]) => new Map(rows.map((row) => [row.id, row]));
  const postOf = byId(posts.data), assetOf = byId(assets.data), now = Date.now();
  return openAll(sc, added.map((one): Shown => {
    const post = postOf.get(one.post_id), asset = assetOf.get(one.media_asset_id);
    if (one.post_id && (!post || post.deleted_at || !postIsFeedVisible(post, now))) return { ref: null, by: null, type: post?.media_type, hidden: true };
    if (post) return { ref: post.media_urls?.[0] ?? null, by: post.author_id, type: post.media_type, words: one.caption ?? post.content };
    return { ref: asset?.storage_path ? `${asset.storage_bucket}/${asset.storage_path}` : null, by: asset?.owner_user_id ?? null, type: asset?.media_type, words: one.caption };
  }));
}

/**
 * What the page of this thing shows, opened for an administrator. A failed read is never told as something that is gone.
 * `appellant`: for an appeal. It opens what is theirs, also when it was taken down, and nothing of anybody else.
 */
export async function openReportedContentMedia(sc: any, kind: string, id: string, appellant?: string): Promise<ReportedContentMedia> {
  const closed = (row: any, away: boolean) => !row || (appellant === undefined ? away : row.owner_id !== appellant);
  switch (kind) {
    case "story": {
      const { data, error } = await sc.from("stories").select("id, owner_id, media_url, media_type, state").eq("id", id).maybeSingle();
      if (error) return unreadable("stories", error);
      if (closed(data, data?.state === "deleted" || data?.state === "removed")) return GONE;
      return openAll(sc, [{ ref: data.media_url, by: data.owner_id, type: data.media_type }]);
    }
    case "highlight": {
      const { data, error } = await sc.from("highlights").select("id, owner_id, media_url, media_type, deleted_at").eq("id", id).maybeSingle();
      if (error) return unreadable("highlights", error);
      if (closed(data, data?.deleted_at != null)) return GONE;
      // One that only leads to a post has no file of its own. The post can be reported by itself.
      return openAll(sc, data.media_type === POST_REFERENCE_MEDIA_TYPE ? [] : [{ ref: data.media_url, by: data.owner_id, type: data.media_type }]);
    }
    case "memory": {
      const { data, error } = await sc.from("memories").select("id, owner_id, state").eq("id", id).maybeSingle();
      if (error) return unreadable("memories", error);
      if (closed(data, data?.state === "deleted" || data?.state === "removed")) return GONE;
      return ofMemory(sc, id, data.owner_id);
    }
    case "shared_moment": {
      const { data, error } = await sc.from("shared_moments").select("id, owner_id, status").eq("id", id).maybeSingle();
      if (error) return unreadable("shared_moments", error);
      if (closed(data, isRemovedMoment(data))) return GONE;
      return ofMoment(sc, id);
    }
    default: return { ok: false, reason: "other_kind" };
  }
}
