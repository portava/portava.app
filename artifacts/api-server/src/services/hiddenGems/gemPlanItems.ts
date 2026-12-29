/**
 * Copies of a gem that live on outside its own row: the item in a trip's plan, the
 * stop in a route, the snapshot in somebody's saved places. For people who may not
 * see the gem.
 *
 * A plan item copies the gem's name and city, and sometimes its place. That copy is
 * shown under the normal rules of the plan only to people who may see the gem: anybody
 * for a live public one, the submitter and the people in the submitter's circle for
 * circle_only ("My circle"), and the submitter alone for one that is private, waiting
 * for review, closed or withdrawn. Everybody else on the trip gets the withheld slot,
 * whatever the item itself says about its place, and so does whoever added it. The rule
 * is applied by canSeePlanItemLocation (domain/trips/policies/privateAnchorAccess.ts);
 * this module finds the items.
 *
 * A copy is found by the id it holds and not by what it says it was made from: an app
 * may send a gem from the map to the plan as an ordinary "place".
 *
 * When the submitter deletes their account the gem's row goes with it, and nothing says
 * any more whom the gem was for. A copy that is marked as made from a gem is then shown
 * to nobody but the person who added it. The mark is the source of a gem's item, or, for
 * a copy that has to keep the source it was sent with, GEM_COPY_MARK before its id.
 * Copies stored before that mark was written have none.
 */
import { afterKey, readWhole } from "../../lib/feedReads.js";
import { logger as rootLogger } from "../../lib/logger.js";
import { gemShownByCircle, gemViewerAmongOwners } from "./gemViewer.js";
import { gemWithdrawn } from "./gemWithdrawal.js";

const logger = rootLogger.child({ service: "gemPlanItems" });

/** The source of a plan item that is a gem. */
export const GEM_PLAN_SOURCE = "hidden_gem";
/**
 * The source of the submitter's own item for a gem that somebody else already has
 * in the trip's plan. A trip can hold one live item per source and id
 * (trip_plan_items_source_uniq), and the other person's item is not the
 * submitter's consent.
 */
export const GEM_PLAN_SOURCE_BESIDE = "hidden_gem_by_submitter";
export const GEM_PLAN_SOURCES: readonly string[] = [GEM_PLAN_SOURCE, GEM_PLAN_SOURCE_BESIDE];

export const isGemPlanSource = (sourceType: unknown): boolean => GEM_PLAN_SOURCES.includes(String(sourceType));

/**
 * Stands before the gem's id in `trip_plan_items.source_id` and `trip_saved_places.place_id`
 * when nothing else in the row says that it is a gem's. It never leaves the server: the
 * app compares these ids with the ones it sent (`sentCopyId`).
 */
export const GEM_COPY_MARK = "hidden_gem:";
/** The id a copy holds, if it can be a gem's. Compass writes it as `gem:<id>`, and the app stores that as it stands. */
const COPY_ID = /^((?:hidden_)?gem:|.+:hidden_gem:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const gemIdOf = (sourceId: unknown): string | null => COPY_ID.exec(String(sourceId ?? ""))?.[2]!.toLowerCase() ?? null;
const isMarked = (sourceId: unknown): boolean => !!COPY_ID.exec(String(sourceId ?? ""))?.[1];
const withMark = (id: string): string => (isMarked(id) ? id : `${GEM_COPY_MARK}${id}`);
/**
 * What an accepted opportunity is stored under: its own id, and after it the gem it is a copy of (`copyOf`, from
 * crewCopyOf) or that it is none. So the item closes with its gem in every window, also when the idea has left the list.
 */
export const opportunityCopyId = (experienceId: string, copyOf: string | null): string => `${experienceId}:${copyOf ? `${GEM_COPY_MARK}${gemIdOf(copyOf)}` : NO_GEM}`;
const NO_GEM = "no_gem";
const OF_OPPORTUNITY = /^(.+?)(?::besides:[0-9a-f-]{36})?:(?:no_gem|hidden_gem:[0-9a-f-]{36})$/i; /** The same idea for a second person, beside an item that they may not see: a trip holds one live item per source. */ export const ideaBesides = (experienceId: string, userId: string): string => `${experienceId}:besides:${userId}`;
/** The id as the app sent it, or as it knows the opportunity. */
export const sentCopyId = <T>(id: T): T =>
  (typeof id !== "string" ? id : id.startsWith(GEM_COPY_MARK) && gemIdOf(id) ? id.slice(GEM_COPY_MARK.length) : OF_OPPORTUNITY.exec(id)?.[1] ?? id) as T;
/** The forms in which an id may be stored: a copy from before the mark has none. */
export const storedCopyIds = (id: string): string[] => (gemIdOf(id) ? [...new Set([sentCopyId(id), withMark(id)])] : [id]);
/**
 * Could this row be the copy of a gem? Only its id can tell, whatever `source_type` says. A row whose `source_id`
 * was not selected (undefined; a row without a source has null) cannot be judged, so the answer is yes.
 */
export const mayCopyGem = (row: { source_id?: unknown }): boolean => row.source_id === undefined || gemIdOf(row.source_id) !== null || savedRowOf(row.source_id) !== null;
/**
 * The id of an opportunity ends in the id of the saved place it was made from (`<window>:<trip_saved_places.id>`). An item
 * accepted before opportunityCopyId holds only that, and is judged by the saved place.
 */
const savedRowOf = (sourceId: unknown): string | null => (gemIdOf(sourceId) ? null : /:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(String(sourceId ?? ""))?.[1]!.toLowerCase() ?? null);

/**
 * `closed`: ids of what must not name its gem to this viewer. `unread`: something
 * could not be read, and what could not be decided is in `closed`. `closed` is null
 * when not even the list of the plan's gem items could be read.
 */
export type ClosedGemItems = { closed: ReadonlySet<string> | null; unread: boolean };
/** What a copy is judged by. */
type GemOfCopy = { submitted_by: string | null; visibility: string | null; moderation_status?: string | null; status?: string | null };
/** A live gem's visibility. Anything else (pending, hidden, merged, withdrawn, not known) is there for its submitter alone. */
const liveVisibility = (gem: GemOfCopy): string | null => (gem.status === "active" && !gemWithdrawn(gem) ? gem.visibility : null);
type ClosedCopies = { closed: ReadonlySet<string>; unread: boolean };

/** `source_type` and `creator_id` (who added the copy) decide about a gem that is gone. */
type Sourced = { id: unknown; source_id?: unknown; source_type?: unknown; creator_id?: unknown };
const GEMS_PER_READ = 100;

/**
 * The same rows, those that name an opportunity with the id of the place it was made from. null: the saved places
 * could not be read. A saved place that was removed since tells nothing any more, and its row is given back as it is.
 */
async function withSavedPlaces(sc: any, rows: readonly Sourced[]): Promise<Sourced[] | null> {
  const asked = [...new Set(rows.flatMap((row) => savedRowOf(row.source_id) ?? []))];
  if (!asked.length) return [...rows];
  const placeOf = new Map<string, unknown>();
  try {
    for (let i = 0; i < asked.length; i += GEMS_PER_READ) {
      const { data, error } = await sc.from("trip_saved_places").select("id, place_id").in("id", asked.slice(i, i + GEMS_PER_READ));
      if (error || !Array.isArray(data)) throw error ?? new Error("trip_saved_places answered without rows");
      for (const saved of data) placeOf.set(String(saved.id).toLowerCase(), saved.place_id ?? null);
    }
  } catch (err) {
    logger.warn({ err, code: "gem_opportunities_unreadable" }, "the saved places behind these opportunities could not be read — withholding every row that may be a gem's");
    return null;
  }
  return rows.map((row) => { const saved = savedRowOf(row.source_id); return saved && placeOf.has(saved) ? { ...row, source_id: placeOf.get(saved) } : row; });
}

/**
 * Of these rows (plan items, route stops, saved places), the copies of gems closed to
 * this viewer. Without a viewer: every copy of a gem that is not public, for a page or a
 * list that shows none of them to anybody.
 *
 * A row without a column the decision needs (undefined: it was not selected) is closed, and the answer is `unread`:
 * a reader that forgets one shows too little, and says so, instead of a gem. `creator_id` counts only for a
 * copy whose gem or saved place is gone, `source_type` only for one that has no mark either. gemCopyReaders.test.ts reads the selects.
 */
export async function closedGemCopies(sc: any, viewerId: string | null, sent: readonly Sourced[]): Promise<ClosedCopies> {
  const rows = await withSavedPlaces(sc, sent);
  if (!rows) { // what does not name an opportunity is still judged by its own id
    const others = await closedGemCopies(sc, viewerId, sent.filter((row) => savedRowOf(row.source_id) === null));
    return { closed: new Set([...others.closed, ...sent.flatMap((row) => (savedRowOf(row.source_id) ? [String(row.id)] : []))]), unread: true };
  }
  const unjudged = rows.filter((row) => row.source_id === undefined || (row.id === undefined && mayCopyGem(row)));
  if (unjudged.length) logger.error({ code: "gem_copy_columns_missing", rows: unjudged.length }, "copies of gems: a reader did not select id and source_id — withholding what cannot be judged");
  const copies = rows.filter((row) => gemIdOf(row.source_id) !== null && !unjudged.includes(row)).map((row) => ({ row, id: String(row.id), gemId: gemIdOf(row.source_id)! }));
  // An opportunity whose saved place is gone may be a gem's: nothing tells any more, so only the person who added it reads it.
  const lost = rows.filter((row, i) => row === sent[i] && savedRowOf(row.source_id) && (row.source_type === undefined || row.source_type === "opportunity") && !(viewerId && row.creator_id === viewerId));
  const closed = new Set([...unjudged, ...lost].map((row) => String(row.id)));
  const gemIds = [...new Set(copies.map((copy) => copy.gemId))];
  if (!gemIds.length) return { closed, unread: unjudged.length > 0 };
  const found = new Map<string, GemOfCopy>();
  try {
    for (let i = 0; i < gemIds.length; i += GEMS_PER_READ) {
      const { data, error } = await sc.from("hidden_gems").select("id, submitted_by, visibility, moderation_status, status").in("id", gemIds.slice(i, i + GEMS_PER_READ));
      if (error || !Array.isArray(data)) throw error ?? new Error("hidden_gems answered without rows");
      for (const gem of data) found.set(String(gem.id).toLowerCase(), gem);
    }
  } catch (err) {
    logger.warn({ err, code: "gem_copies_unreadable" }, "the gems behind these copies could not be read — withholding every row that may be one");
    return { closed: new Set([...closed, ...copies.map((copy) => copy.id)]), unread: true };
  }
  const circle: Array<{ id: string; submitter: string | null }> = [];
  for (const { row, id, gemId } of copies) {
    const gem = found.get(gemId);
    if (!gem) {
      if ((row.source_type === undefined || isGemPlanSource(row.source_type) || isMarked(row.source_id)) && !(viewerId && row.creator_id === viewerId)) closed.add(id);
    } else if (!(viewerId && gem.submitted_by === viewerId) && liveVisibility(gem) !== "public") {
      if (liveVisibility(gem) === "circle_only") circle.push({ id, submitter: gem.submitted_by ?? null });
      else closed.add(id);
    }
  }
  if (!circle.length) return { closed, unread: unjudged.length > 0 };
  const viewer = await gemViewerAmongOwners(sc, viewerId, circle.flatMap(({ submitter }) => submitter ?? []));
  for (const { id, submitter } of circle) if (!viewer || !submitter || !viewer.circles.has(submitter)) closed.add(id);
  return { closed, unread: viewer === null || unjudged.length > 0 };
}

/** The items of one trip's plan that are closed to this viewer because of their gem. */
export async function closedGemPlanItems(sc: any, tripId: string, viewerId: string): Promise<ClosedGemItems> {
  try {
    const items = () => sc.from("trip_plan_items").select("id, source_id, source_type, creator_id", { count: "exact" }).eq("trip_id", tripId);
    const read = await readWhole<Sourced>(
      (after, size) => afterKey(items().order("id", { ascending: true }).limit(size), "id", after),
      (row) => String(row.id),
      { first: items },
    );
    if (read.ok) return await closedGemCopies(sc, viewerId, read.value.map((row) => ({ ...row, source_id: row.source_id ?? null, source_type: row.source_type ?? null }))); // both are selected above
    logger.warn({ err: read.error, tripId, code: "gem_plan_items_unreadable" }, "plan: what the items were made from could not be read — withholding what may be a gem");
  } catch (err) {
    logger.warn({ err, tripId, code: "gem_plan_items_unreadable" }, "plan: reading what the items were made from threw — withholding what may be a gem");
  }
  return { closed: null, unread: true };
}

type SavedCopy = { place_id?: unknown; place_data?: unknown };

/**
 * Somebody's own saved places without the copies of gems they may not or no
 * longer see (`place_data` holds the gem's name and city), and without the copies of
 * gems that no longer exist. The map has saved gems without a `type`, so the id
 * decides here too. `unread`: the gems or the circles could not be read; the copies
 * that could not be decided are left out, and the caller must not present the list as
 * complete.
 */
export async function openSavedCopies<T extends SavedCopy>(sc: any, viewerId: string, rows: readonly T[]): Promise<{ rows: T[]; unread: boolean }> {
  const { closed, unread } = await closedGemCopies(sc, viewerId, rows.map((row, i) => (
    { id: i, source_id: row.place_id, source_type: row.place_data === undefined ? undefined : (row.place_data as { type?: unknown } | null)?.type ?? null }
  )));
  return { rows: rows.filter((_, i) => !closed.has(String(i))), unread };
}

type CrewPlace = { place_id?: unknown; user_id?: unknown };

/**
 * A read of trip_saved_places, the list the whole trip reads, as this viewer may see it:
 * without the copies of gems that are closed to them, and with the ids the app knows.
 * Without a viewer: for what the server passes on to the whole crew (a meeting point, an
 * opportunity somebody accepts into the plan), where only a public gem may be named.
 *
 * `query` selects place_id and user_id. The answer has the shape of a read, and gems that
 * cannot be read make it a failed one: the reader does with it what it does with a list
 * it could not read.
 */
export async function readCrewPlaces(sc: any, viewerId: string | null, query: PromiseLike<{ data: unknown; error: any }>): Promise<{ data: any[] | null; error: any }> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) return { data: null, error: error ?? null };
  const rows = data as CrewPlace[];
  const { closed, unread } = await closedGemCopies(sc, viewerId, rows.map((row, i) => ({ id: i, source_id: row.place_id, source_type: null, creator_id: row.user_id }))); // the table has no type: only the mark tells
  if (unread) return { data: null, error: { message: "hidden_gems could not be read" } };
  return { data: rows.filter((_, i) => !closed.has(String(i))).map((row) => ({ ...row, ...(typeof row.place_id === "string" ? { place_id: sentCopyId(row.place_id) } : {}) })), error: null };
}

/** Which of these ids are gems, as they were sent. null: could not be read. */
export async function gemIdsAmong(sc: any, ids: ReadonlyArray<string | null | undefined>): Promise<ReadonlySet<string> | null> {
  const asked = [...new Set(ids.flatMap((id) => (id && gemIdOf(id) ? [id] : [])))];
  const found = new Set<string>();
  for (let i = 0; i < asked.length; i += GEMS_PER_READ) {
    const { data, error } = await sc.from("hidden_gems").select("id").in("id", [...new Set(asked.slice(i, i + GEMS_PER_READ).map((id) => gemIdOf(id)!))]);
    if (error || !Array.isArray(data)) {
      logger.warn({ err: error, code: "gem_ids_unreadable" }, "whether these places are hidden gems could not be read");
      return null;
    }
    for (const gem of data) found.add(String(gem.id).toLowerCase());
  }
  return new Set(asked.filter((id) => found.has(gemIdOf(id)!)));
}
/** Those of these places that are no gem. null: could not be read. */
export async function withoutGems<T extends { placeId: string | null }>(sc: any, places: readonly T[]): Promise<T[] | null> {
  const gems = await gemIdsAmong(sc, places.map((place) => place.placeId));
  return gems && places.filter((place) => !place.placeId || !gems.has(place.placeId));
}
/** The id of a gem as it is written in a row whose source type says that it is one. */
export const bareGemId = (id: string): string => gemIdOf(id) ?? id;

/**
 * What a place somebody sends is to them. "own": their gem, and not public. "circle": a
 * "My circle" gem they see. "unseen": a gem that does not exist for them, which nothing
 * may tell them. "none": not a gem.
 */
type SentGem = "none" | "public" | "own" | "circle" | "unseen" | "unread";

async function sentGemFor(sc: any, userId: string, id: string | null | undefined): Promise<SentGem> {
  const gemId = gemIdOf(id);
  if (!gemId) return "none";
  const { data, error } = await sc.from("hidden_gems").select("submitted_by, visibility, moderation_status, status").eq("id", gemId).maybeSingle();
  if (error) {
    logger.warn({ err: error, code: "gem_for_crew_unreadable" }, "whether this place is a hidden gem could not be read");
    return "unread";
  }
  if (!data) return "none";
  if (liveVisibility(data) === "public") return "public";
  if (data.submitted_by === userId) return "own";
  if (liveVisibility(data) !== "circle_only") return "unseen";
  const viewer = await gemViewerAmongOwners(sc, userId, data.submitted_by ? [data.submitted_by] : []);
  return viewer === null ? "unread" : gemShownByCircle(data, viewer) ? "circle" : "unseen";
}

/**
 * May this person put the place on a list the whole trip reads (trip_saved_places), and
 * under which id is it stored? Not when it is somebody else's "My circle" gem: the crew
 * are other people. The submitter may list their own, and alone sees it there while it is
 * not public (readCrewPlaces). "unread": it could not be decided.
 *
 * Only somebody who sees the gem is told "no". For anybody else the id is one nobody
 * knows, and what they save is the name they typed: a refusal would confirm the gem.
 */
export async function mayListForCrew(sc: any, userId: string, placeId: string): Promise<{ listed: "yes"; storedId: string } | { listed: "no" } | { listed: "unread" }> {
  const gem = await sentGemFor(sc, userId, placeId);
  if (gem === "unread") return { listed: "unread" };
  if (gem === "circle") return { listed: "no" };
  return { listed: "yes", storedId: gem === "none" ? placeId : withMark(placeId) };
}

/**
 * What the server itself puts into the plan from a place on the trip's list: `copyOf` is
 * the id the copy is stored under when the place is a gem, null when it is not one. "closed": a gem the crew may
 * not be told about (any more).
 */
export async function crewCopyOf(sc: any, placeId: string | null | undefined): Promise<{ copyOf: string | null } | "closed" | "unread"> {
  const gemId = gemIdOf(placeId);
  if (!gemId) return { copyOf: null };
  const { data, error } = await sc.from("hidden_gems").select("submitted_by, visibility, moderation_status, status").eq("id", gemId).maybeSingle();
  if (error) {
    logger.warn({ err: error, code: "gem_for_crew_unreadable" }, "whether this place is a hidden gem could not be read");
    return "unread";
  }
  if (!data) return isMarked(placeId) ? "closed" : { copyOf: null };
  return liveVisibility(data) === "public" ? { copyOf: withMark(sentCopyId(placeId!)) } : "closed";
}

type SentItem = { sourceType: string; sourceId?: string | null };

/**
 * What an item added to a plan has to be stored as when the place is a gem. The app on
 * the phones sends a gem it cannot find among the places as a "place" that anybody on the
 * trip may read. For somebody who sees a gem that is not public (their own, or one of
 * their circle) it becomes what "Add to trip" on the gem's page stores: a gem's item with
 * a private place. Any other gem stays as sent with the mark before its id. The answer to
 * the app does not say so, and the readers go by the gem.
 *
 * The plan holds one live item per source and id. When it already has a gem's item
 * from somebody else, this one is not refused, because that item is private: the
 * submitter's own is stored beside it, and anybody else's keeps the source it was sent
 * with.
 */
export async function asGemPlanItem(sc: any, userId: string, tripId: string, sent: SentItem): Promise<{ sourceType?: string; sourceId: string; locationIsPrivate?: true } | null | "unread"> {
  const gem = await sentGemFor(sc, userId, sent.sourceId);
  if (gem === "unread") return "unread";
  if (gem === "none") return null;
  if (gem === "public" || gem === "unseen") return isGemPlanSource(sent.sourceType) ? null : { sourceId: withMark(sent.sourceId!) };
  const item = { sourceId: gemIdOf(sent.sourceId)!, locationIsPrivate: true as const };
  const { data, error } = await sc.from("trip_plan_items").select("creator_id").eq("trip_id", tripId).eq("source_type", GEM_PLAN_SOURCE).eq("source_id", item.sourceId).is("removed_at", null).limit(1);
  if (error || !Array.isArray(data)) return "unread";
  if (!data.length || data[0].creator_id === userId) return { ...item, sourceType: GEM_PLAN_SOURCE };
  if (gem === "own") return { ...item, sourceType: GEM_PLAN_SOURCE_BESIDE };
  return isGemPlanSource(sent.sourceType) ? item : { ...item, sourceId: withMark(item.sourceId) };
}
