/**
 * Who is looking at a gem, with the circles that count for them.
 *
 * A gem with visibility circle_only ("My circle") is shown to the people in its
 * submitter's circle: circle_memberships has a row with user_id = the submitter
 * and other_id = the viewer, and no block stands between the two. Being the owner
 * of a circle the submitter is in gives nothing, and neither does a friendship. A
 * gem without a submitter is in nobody's circle.
 *
 * CLOSED BY DEFAULT. A reader that passes a plain user id to the rules in
 * HiddenGemPrivacyGuard.ts sees public gems and its own, as before. Only a
 * GemViewer, which carries the circles read for this request, opens a circle_only
 * gem. So a reader nobody has looked at stays closed, and each one that opens says
 * so where it makes its GemViewer.
 *
 * The circles are read for each request and are kept nowhere: somebody taken out
 * of the circle loses the gem with the next answer. Do not put a GemViewer, or
 * anything decided with one, into a cache that outlives the request.
 *
 * null from the readers below means "could not be read". The caller then answers
 * "try again" and never as if the viewer were in no circle.
 */
import { withoutBlockedMembers } from "../../lib/circleMembers.js";
import { afterKey, readWhole } from "../../lib/feedReads.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { gemWithdrawn } from "./gemWithdrawal.js";

const logger = rootLogger.child({ service: "gemViewer" });

export interface GemViewer {
  /** null: signed out. */
  readonly id: string | null;
  /** The people whose circle the viewer is in. The viewer is never in it. */
  readonly circles: ReadonlySet<string>;
}

/** What the gem rules accept. A plain id sees public gems and its own. */
export type GemReader = GemViewer | string | null | undefined;

export const gemReaderId = (reader: GemReader): string | null =>
  (typeof reader === "string" ? reader : reader?.id) || null;

type GemRow = { visibility?: string | null; submitted_by?: string | null; moderation_status?: string | null };

/** Does this gem open through a circle of the reader's? Never for a plain id. */
export function gemShownByCircle(gem: GemRow, reader: GemReader): boolean {
  return typeof reader === "object" && reader !== null && !!reader.id
    && gem.visibility === "circle_only" && !gemWithdrawn(gem)
    && !!gem.submitted_by && reader.circles.has(gem.submitted_by);
}

/** Owners asked for in one read: the filter travels in the URL. */
const OWNERS_PER_READ = 100;
const NOBODY: ReadonlySet<string> = new Set();

/** The owners, of `among` or of all, whose circle this person is in. Read whole: PostgREST cuts at 1000 rows without saying so. */
async function circleOwners(sc: any, viewerId: string, among: readonly string[] | null): Promise<Set<string> | null> {
  const memberships = () => {
    const q = sc.from("circle_memberships").select("user_id", { count: "exact" }).eq("other_id", viewerId);
    return among ? q.in("user_id", among) : q;
  };
  try {
    const rows = await readWhole<{ user_id: string }>(
      (after, size) => afterKey(memberships().order("user_id", { ascending: true }).limit(size), "user_id", after),
      (row) => String(row.user_id),
      { first: memberships },
    );
    const read = rows.ok ? { data: rows.value, error: null } : { data: null, error: rows.error };
    // The blocks are asked once the list is whole, so they cannot make a page look like the last one.
    const { data, error } = await withoutBlockedMembers<{ data: unknown; error: unknown }>(sc, { memberId: viewerId }, Promise.resolve(read));
    if (error || !Array.isArray(data)) {
      logger.warn({ err: error, code: "gem_circle_unreadable" }, "circle-only gems: the viewer's circles could not be read — answering try again");
      return null;
    }
    const owners = new Set((data as Array<{ user_id?: unknown }>).map((row) => String(row.user_id ?? "")).filter(Boolean));
    owners.delete(viewerId);
    return owners;
  } catch (err) {
    logger.warn({ err, code: "gem_circle_unreadable" }, "circle-only gems: reading the viewer's circles threw — answering try again");
    return null;
  }
}

/** The viewer with all their circles, for a list. null: could not be read. Signed out: nobody's circle, and nothing is read. */
export async function gemViewerFor(sc: any, viewerId: string | null | undefined): Promise<GemViewer | null> {
  if (!viewerId) return { id: null, circles: NOBODY };
  const circles = await circleOwners(sc, viewerId, null);
  return circles && { id: viewerId, circles };
}

/**
 * The viewer with the circles that matter for these gems, when they are already
 * read: a page, a saved list, a trip's plan. Nothing is read unless one of them is
 * a circle_only gem of somebody else. null: could not be read.
 */
export async function gemViewerAmong(sc: any, viewerId: string | null | undefined, gems: ReadonlyArray<GemRow | null | undefined>): Promise<GemViewer | null> {
  const id = viewerId || null;
  const owners = new Set<string>();
  for (const gem of gems) {
    if (id && gem?.visibility === "circle_only" && gem.submitted_by && gem.submitted_by !== id && !gemWithdrawn(gem)) owners.add(gem.submitted_by);
  }
  return gemViewerAmongOwners(sc, id, [...owners]);
}

/** The same for a list of submitters. */
export async function gemViewerAmongOwners(sc: any, viewerId: string | null | undefined, ownerIds: readonly string[]): Promise<GemViewer | null> {
  const id = viewerId || null;
  const owners = id ? [...new Set(ownerIds)].filter((owner) => owner && owner !== id) : [];
  const circles = new Set<string>();
  for (let i = 0; i < owners.length; i += OWNERS_PER_READ) {
    const found = await circleOwners(sc, id!, owners.slice(i, i + OWNERS_PER_READ));
    if (!found) return null;
    for (const owner of found) circles.add(owner);
  }
  return { id, circles };
}

/** The answer when the circles could not be read. */
export const CIRCLE_UNREADABLE = "We could not check who shares gems with you right now. Please try again shortly.";
