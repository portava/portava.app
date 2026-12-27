/**
 * May this person open this post? The question of GET /posts/:postId, for everything
 * that hangs on a post: its comments and their answers, likes, stamps, reactions, saves,
 * who liked it, its translation.
 *
 * Each of these doors asked a part of it. Whoever knew the id of a post that was closed to
 * them (by a private or suspended account, a block, or "followers only") could still read
 * and write under it.
 *
 * The caller has read the post by its id and as `status = 'active'`.
 */
import { isExcluded, readPairExclusion } from "./exclusionSet.js";
import { isLiveTripMember } from "./http.js";
import { filterCurrentPostAuthors } from "./postAuthorAudience.js";
import { decidePostReadable, isPostPublished, needsFollowerCheck, needsTripMembershipCheck } from "./postVisibility.js";

/** "unreadable": a read that decides it failed. Never a reason to open the post. */
export type PostRead = "open" | "closed" | "unreadable";

export interface AskedPost { author_id: string; visibility?: string | null; trip_id?: string | null; post_status?: string | null }

export async function readPostAccess(sc: any, viewerId: string, post: AskedPost): Promise<PostRead> {
  if (post.author_id === viewerId) return "open";
  if (!isPostPublished(post)) return "closed";
  try {
    const pair = await readPairExclusion(sc, viewerId, post.author_id);
    if (!pair.ok) return "unreadable";
    if (isExcluded(pair, post.author_id)) return "closed";
    if ((await filterCurrentPostAuthors(sc, viewerId, [post], { throwOnUnavailable: true })).length === 0) return "closed";
    const onTheTrip = needsTripMembershipCheck(post, viewerId) && await isLiveTripMember(sc, post.trip_id!, viewerId);
    let follows = false;
    if (needsFollowerCheck(post, viewerId)) {
      const { data, error } = await sc.from("user_follows").select("follower_id").eq("follower_id", viewerId).eq("following_id", post.author_id).maybeSingle();
      if (error) return "unreadable";
      follows = !!data;
    }
    return decidePostReadable(post, viewerId, onTheTrip, follows).readable ? "open" : "closed";
  } catch { return "unreadable"; }
}
