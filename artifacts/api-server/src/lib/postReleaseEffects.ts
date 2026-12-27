/**
 * What other people learn from a post being published: the stamps that it earns
 * its author, and the notices of those who are mentioned. A post that waits or is
 * private must not tell either before it is out, so every way out ends in afterRelease:
 * the publisher, "release now", a change of privacy or audience, and the end of a review.
 *
 * Everything here may be repeated. A city or milestone stamp is given once, a
 * tag is one row per post and person, and nobody is told twice.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isTableAbsentError } from "./tableAbsence.js"; import { postsNotReleased } from "./postcardRelease.js";
import { upsertCityStamp } from "./stampHelper.js";
import { evaluateAndAwardCriteria } from "./stamps/criteria/index.js";
import { awardStamp } from "../services/passport/StampAwardEngine.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { processTagging } from "../services/tagging/TaggingService.js";
import { handleText, type userTagText } from "../routes/postEntityMentions.js"; import { returnPassportCopy } from "./authorRelease.js";

type Log = { warn?: (o: object, m: string) => void; error?: (o: object, m: string) => void };
interface Visit { userId: string; postId: string; postcardId: string; city: string; country: string | null }

/**
 * The stamp of a GPS-verified city. The milestones that follow from it are not waited for:
 * city_explorer → first verified city; world_citizen → 20 countries;
 * globe_trotter_5 / globe_trotter_10 → criteria-engine path (countries_visited >= 5/10).
 */
export async function awardVerifiedCity(sc: SupabaseClient, visit: Visit, log: Log): Promise<void> {
  await upsertCityStamp(sc, { userId: visit.userId, locationCity: visit.city, locationCountry: visit.country, postcardId: visit.postcardId }, log as never);
  void awardMilestones(sc, visit).catch(() => {});
}

async function awardMilestones(sc: SupabaseClient, { userId, postId, city, country }: Visit): Promise<void> {
  const { data: cards } = await sc.from("passport_postcards").select("post_id, location_city, location_country").eq("user_id", userId).eq("stamp_eligible", true);
  const waiting = await postsNotReleased(sc, (cards ?? []).map((card) => card.post_id)); // those count when they are published
  const rows = ((cards ?? []) as { post_id: string; location_city: string | null; location_country: string | null }[]).filter((card) => !waiting.ids.has(card.post_id));
  const distinct = (values: (string | null)[]) => new Set(values.map((one) => (one ?? "").toLowerCase().trim()).filter(Boolean)).size;
  const slugs = [
    ...(distinct(rows.map((row) => row.location_city)) >= 1 ? ["city_explorer"] : []),
    ...(distinct(rows.map((row) => row.location_country)) >= 20 ? ["world_citizen"] : []),
  ];
  const [settled, byCriteria] = await Promise.all([
    Promise.allSettled(slugs.map((definitionSlug) =>
      awardStamp(sc, { userId, definitionSlug, sourceType: "posts", sourceId: postId, city, country: country ?? undefined }).then((r) => ({ definitionSlug, ...r })))),
    evaluateAndAwardCriteria(sc, userId, { sourceType: "posts", sourceId: postId, onlySlugs: ["globe_trotter_5", "globe_trotter_10"] }),
  ]);
  const awarded = [
    ...settled.flatMap((r) => (r.status === "fulfilled" && r.value.awarded ? [r.value.definitionSlug] : [])),
    ...byCriteria.filter((one) => one.awarded).map((one) => one.slug),
  ];
  if (awarded.length === 0) return;
  const row = await new NotificationService(sc).create({
    userId, eventType: "passport.stamp_earned", sourceType: "posts", sourceId: postId,
    params: { location: city || country || "your travels", stamps: awarded.join(","), count: String(awarded.length) },
  });
  if (row) await new NotificationRouter(sc).route(row);
}

/**
 * Writes the mentions and hashtags of a published post and tells those who are
 * mentioned. Who may be mentioned is asked now, so a block since it was written
 * counts. Also finishes what an earlier request stopped in (D24-1): somebody
 * with a notice about this post is not told again. Never throws.
 */
export async function tellMentioned(
  sc: SupabaseClient, row: any,
  ctx: { authorId: string; content?: string | null; refs: Parameters<typeof userTagText>[1]; city?: string | null; country?: string | null; notify?: boolean }, log: Log,
): Promise<void> {
  if (row.status !== "active" || (row.post_status ?? "published") !== "published") return;
  if (!(ctx.content ?? "").trim() || row.content !== ctx.content) return; // edited since: the retry no longer describes it
  try {
    const tagged = await processTagging({
      db: sc, authorId: ctx.authorId, sourceType: "post", sourceId: row.id, content: await handleText(sc, row.id, ctx.content!, ctx.refs),
      ...(await hidesItsTown(sc, row) ? {} : { city: ctx.city ?? null, country: ctx.country ?? null }), logger: log as never, resume: true,
    });
    if (tagged.length === 0 || ctx.notify === false) return;
    const { data: told, error } = await sc.from("notifications").select("user_id")
      .eq("source_type", "post").eq("source_id", row.id).eq("event_type", "pulse.user_tagged").in("user_id", tagged);
    if (error) throw error;
    const done = new Set(((told ?? []) as any[]).map((n) => n.user_id));
    const waiting = tagged.filter((id) => !done.has(id));
    if (waiting.length === 0) return;
    const { data: tagger } = await sc.from("profiles").select("handle").eq("id", ctx.authorId).maybeSingle();
    const taggerHandle = (tagger as any)?.handle ?? "someone";
    await Promise.allSettled(waiting.map(async (userId) => {
      const sent = await new NotificationService(sc).create({
        userId, eventType: "pulse.user_tagged", actorId: ctx.authorId, sourceType: "post", sourceId: row.id,
        params: { taggerHandle, postId: row.id, context: `@${taggerHandle} mentioned you in a post.` },
      });
      if (sent) await new NotificationRouter(sc).route(sent);
    }));
  } catch (err) {
    log?.warn?.({ err, postId: row.id }, "post tagging could not be finished (non-fatal)");
  }
}

/** For whoever took a post out of waiting: only the one whose write did it. Never throws. */
export async function afterRelease(sc: SupabaseClient, postId: string, log: Log): Promise<void> {
  try {
    const [found, cards] = await Promise.all([
      sc.from("posts").select("id, author_id, status, post_status, visibility, category, media_count, media_urls, content, created_at, location_city, location_country, location_privacy_mode, postcard_draft_state" as never).eq("id", postId).maybeSingle(),
      sc.from("passport_postcards").select("id, stamp_eligible, stamp_revoked").eq("post_id", postId).maybeSingle(),
    ]);
    // The links are read after the caption (below): an edit notes their names before it retires them, so one that comes in between has left a note.
    if (found.error) throw found.error;
    const [post] = found.data ? await withPlaceWords<any>(sc, [found.data], null) : [null], card = cards.data as any;
    if (!post || post.status !== "active" || post.post_status !== "published" || post.visibility === "private") return; await returnPassportCopy(sc, post, log); // a private one: when it is opened. The copy: of a post that was cancelled, and posted again
    if (card?.stamp_eligible === true && card.stamp_revoked !== true && post.location_city && !postTownWithheld(post)) {
      // It names the town to everybody. A post for a trip's crew gives none until it is opened.
      if ((post.visibility ?? "public") === "public") await awardVerifiedCity(sc, { userId: post.author_id, postId, postcardId: card.id, city: post.location_city, country: post.location_country ?? null }, log);
    }
    await awardPosting(sc, post, !!card, log);
    const links = await sc.from("post_entity_mentions").select("start_char, end_char").eq("post_id", postId);
    // An unread link could be taken for the handle of a person who is called like the place.
    // Without the table (4375) no post could be published with a link: there are none.
    if (links.error && !isTableAbsentError(links.error) && links.error.code !== "SCHEMA_MISSING") throw links.error;
    const refs = ((links.data ?? []) as any[]).map((one) => ({ type: "place" as const, id: "", startChar: one.start_char, endChar: one.end_char }));
    // A postcard has never told anybody that they are mentioned; its hashtags count from now.
    await tellMentioned(sc, post, { authorId: post.author_id, content: post.content, refs, city: post.location_city, country: post.location_country, notify: !post.postcard_draft_state }, log);
  } catch (err) {
    log?.warn?.({ err, postId }, "the stamps and notices of a released post could not be given");
  }
}

/**
 * The stamps for posting itself: the first post, the tenth, the first postcard.
 * They name no place, but others see them, and when they were earned. A post
 * that is out at once earns them where it is made (routes/posts.ts); one from the
 * postcard composer, or written by a visit to a hidden gem, never did. Never throws.
 */
async function awardPosting(sc: SupabaseClient, post: any, hasPostcard: boolean, log: Log): Promise<void> {
  if (post.postcard_draft_state || post.category === "hidden_gem_checkin") return;
  const tell = async (sourceType: "posts" | "postcards", params: Record<string, string>) => {
    const row = await new NotificationService(sc).create({ userId: post.author_id, eventType: "passport.stamp_earned", sourceType, sourceId: post.id, params });
    if (row) await new NotificationRouter(sc).route(row);
  };
  const out = () => sc.from("posts").select("id", { count: "exact", head: true }).eq("author_id", post.author_id).eq("status", "active").eq("post_status", "published");
  try {
    const [all, withPhoto] = await Promise.all([out(), out().gt("media_count", 0)]);
    const posts = all.count ?? 0, hasPhoto = post.media_count > 0 || (post.media_urls ?? []).length > 0;
    // The counts of awardSocialPostStamps (routes/posts.ts). A scheduled job runs this, so it does not load that file.
    const slugs = [
      ...(hasPostcard ? ["first_postcard"] : []),
      ...(posts >= 1 ? ["first_post"] : []),
      ...(posts >= 10 ? ["storyteller"] : []),
      ...(hasPhoto && (withPhoto.count ?? 0) >= 25 ? ["photographer"] : []),
    ];
    const given: string[] = [];
    for (const definitionSlug of slugs) {
      const { awarded } = await awardStamp(sc, placelessAward({ userId: post.author_id, definitionSlug, sourceType: definitionSlug === "first_postcard" ? "postcards" : "posts", sourceId: post.id }));
      if (awarded) given.push(definitionSlug);
    }
    const social = given.filter((slug) => slug !== "first_postcard");
    if (social.length < given.length) await tell("postcards", { location: FIRST_POSTCARD_STAMP_LOCATION_TEXT });
    if (social.length > 0) await tell("posts", { stamps: social.join(","), count: String(social.length) });
  } catch (err) {
    log?.warn?.({ err, postId: post.id }, "the stamps for posting could not be given");
  }
}
import { FIRST_POSTCARD_STAMP_LOCATION_TEXT, placelessAward } from "../services/passport/nonPresenceStampAwards.js";
// A post whose author hid the place (mode `hidden`) names its town in none of this: it earns no stamp of the
// town and no milestone of its places, and its hashtags do not count for the town (owner decision 2026-12-26).
import { postTownWithheld } from "./postSchemas.js"; import { withPlaceWords } from "./postPlaceWordRead.js";
// The same while its author's sharing is paused or off, and with a "Pulse posts" word that shows no town.
export const hidesItsTown = async (sc: SupabaseClient, post: any): Promise<boolean> => postTownWithheld((await withPlaceWords<any>(sc, [post], null))[0]);
