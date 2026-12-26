/**
 * What other people learn from a post being published: the stamp of a city that
 * was visited, and the notices of those who are mentioned. A post that waits
 * must not tell either before it is out, so every way out ends in afterRelease:
 * the publisher, "release now", a change of its privacy, and a moderator.
 *
 * Everything here may be repeated. A city or milestone stamp is given once, a
 * tag is one row per post and person, and nobody is told twice.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isTableAbsentError } from "./tableAbsence.js";
import { upsertCityStamp } from "./stampHelper.js";
import { evaluateAndAwardCriteria } from "./stamps/criteria/index.js";
import { awardStamp } from "../services/passport/StampAwardEngine.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { processTagging } from "../services/tagging/TaggingService.js";
import { userTagText } from "../routes/postEntityMentions.js";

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
  const { data: postcardRows } = await sc.from("passport_postcards")
    .select("location_city, location_country").eq("user_id", userId).eq("stamp_eligible", true);
  const rows = (postcardRows ?? []) as { location_city: string | null; location_country: string | null }[];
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
      db: sc, authorId: ctx.authorId, sourceType: "post", sourceId: row.id, content: userTagText(ctx.content!, ctx.refs),
      ...(postTownWithheld(row) ? {} : { city: ctx.city ?? null, country: ctx.country ?? null }), logger: log as never, resume: true,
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
    const [found, cards, links] = await Promise.all([
      sc.from("posts").select("id, author_id, status, post_status, content, location_city, location_country, location_privacy_mode, postcard_draft_state" as never).eq("id", postId).maybeSingle(),
      sc.from("passport_postcards").select("id, stamp_eligible, stamp_revoked").eq("post_id", postId).maybeSingle(),
      sc.from("post_entity_mentions").select("start_char, end_char").eq("post_id", postId),
    ]);
    if (found.error) throw found.error;
    const post = found.data as any, card = cards.data as any;
    if (!post || post.status !== "active" || post.post_status !== "published") return;
    if (card?.stamp_eligible === true && card.stamp_revoked !== true && post.location_city && !postTownWithheld(post)) {
      await awardVerifiedCity(sc, { userId: post.author_id, postId, postcardId: card.id, city: post.location_city, country: post.location_country ?? null }, log);
    }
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

// A post whose author hid the place (mode `hidden`) names its town in none of this: it earns no stamp of the
// town and no milestone of its places, and its hashtags do not count for the town (owner decision 2026-12-26).
import { postTownWithheld } from "./postSchemas.js";
