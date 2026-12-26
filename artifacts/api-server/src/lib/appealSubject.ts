/**
 * What an appeal is about, for the administrators who decide it (GET /api/appeals, GET /api/appeals/:id/photos).
 *
 * The queue used to give a kind and an id, and nobody can decide on an id. It says now what stands there: the title, the
 * words, the stars of a review, and how it is at present. Pictures open on request only (lib/appealEvidence.ts).
 *
 * A person appeals about something of their own. The door for appeals does not check that, so it is checked here: what
 * belongs to somebody else is not shown, or an appeal would be a way to have a stranger's private memory read. An
 * approval would not touch it either (services/appeals/resolveAppeal.ts matches the owner).
 */
import { readRestrictionSubjects } from "../services/trust/TrustRestrictionService.js";
import { restrictionSentence } from "../services/trust/TrustPrivacyGuard.js";
import { ownBookingsOr500 } from "./adminOwnCases.js";
import { ownReviewPhotos } from "./reviewPhotos.js";

type Row = Record<string, any>;
export interface AppealRow { id: string; appellant_id: string; target_type: string; target_id: string }

export type AppealSubject =
  /** `photos`: how many there are, null when only opening them tells. */
  | { state: "ok"; title: string | null; text: string | null; rating: number | null; status: string | null; photos: number | null }
  /** It belongs to somebody else than the person who appeals. */
  | { state: "not_theirs" }
  | { state: "not_found" }
  | { state: "unavailable" }
  /** Nothing can be shown for this kind, such as a warning. */
  | { state: "unsupported" }
  /** Not for this administrator: it is about a booking of their own. */
  | { state: "closed" };

/** Why this administrator does not decide it. The same rules as refusedOwnAppeal in routes/appeals.ts, told beforehand. */
export type AppealClosed = "own_booking" | "own_buddy_profile" | "own_appeal" | null;
export interface AppealView { about: AppealSubject; closed: AppealClosed }

// Keep each projection visible to the production schema scanner.
function rowsOfKind(sc: any, kind: string, ids: string[]): PromiseLike<{ data: Row[] | null; error: unknown }> | null {
  switch (kind) {
    case "post": return sc.from("posts").select("id, author_id, content, status, deleted_at, post_status, media_count").in("id", ids);
    case "memory": return sc.from("memories").select("id, owner_id, title, caption, state").in("id", ids);
    case "highlight": return sc.from("highlights").select("id, owner_id, caption, deleted_at").in("id", ids);
    case "story": return sc.from("stories").select("id, owner_id, caption, state").in("id", ids);
    case "shared_moment": return sc.from("shared_moments").select("id, owner_id, title, description, status").in("id", ids);
    case "event": case "event_membership": case "no_show": return sc.from("events").select("id, host_id, title, state").in("id", ids);
    case "trip": case "trip_membership": return sc.from("trips").select("id, owner_id, title, status").in("id", ids);
    case "review": return sc.from("reviews").select("id, reviewer_id, entity_type, entity_id, rating, body, state, photos").in("id", ids);
    case "trust_score_event": return sc.from("trust_events").select("id, user_id, event_type, status").in("id", ids);
    case "trust_restriction": return readRestrictionSubjects(sc, ids);
    default: return null;
  }
}

const shown = (parts: Partial<Extract<AppealSubject, { state: "ok" }>>): AppealSubject =>
  ({ state: "ok", title: null, text: null, rating: null, status: null, photos: 0, ...parts });

/** `owner`: whose it is, for a kind that only its owner can appeal about. */
function shapeOf(kind: string, r: Row): { owner: string | null; subject: AppealSubject } {
  const removed = r.deleted_at || r.status === "deleted" ? "removed" : r.status === "hidden" || r.post_status === "private" ? "hidden" : "visible"; // private: rejected by the media review
  switch (kind) {
    case "post": return { owner: r.author_id, subject: shown({ text: r.content || null, status: removed, photos: r.media_count ?? null }) };
    case "memory": return { owner: r.owner_id, subject: shown({ title: r.title || null, text: r.caption || null, status: r.state ?? null, photos: null }) };
    case "highlight": return { owner: r.owner_id, subject: shown({ text: r.caption || null, status: removed, photos: null }) };
    case "story": return { owner: r.owner_id, subject: shown({ text: r.caption || null, status: r.state ?? null, photos: null }) };
    case "shared_moment": return { owner: r.owner_id, subject: shown({ title: r.title || null, text: r.description || null, status: r.status ?? null, photos: null }) };
    case "event": return { owner: r.host_id, subject: shown({ title: r.title, status: r.state ?? null }) };
    case "trip": return { owner: r.owner_id, subject: shown({ title: r.title, status: r.status ?? null }) };
    case "review": return { owner: r.reviewer_id, subject: shown({ text: r.body || null, rating: r.rating ?? null, status: r.state ?? null, photos: ownReviewPhotos(r.photos, r.reviewer_id).length }) };
    case "trust_score_event": return { owner: r.user_id, subject: shown({ title: r.event_type ?? null, status: r.status ?? null }) };
    case "trust_restriction": return { owner: r.user_id, subject: shown({ text: restrictionSentence(r.restriction_type) ?? r.restriction_type, status: r.lifted_at ? "lifted" : "active" }) };
    // A place on somebody else's trip or event.
    default: return { owner: null, subject: shown({ title: r.title, status: r.state ?? r.status ?? null }) };
  }
}

/** For one page of the queue, one read for each kind. Null after it answered that this administrator's own bookings could not be read. */
export async function readAppealSubjects(req: any, res: any, sc: any, adminId: string, appeals: readonly AppealRow[]): Promise<Map<string, AppealView> | null> {
  const found = new Map<string, Map<string, Row> | null>();
  await Promise.all([...new Set(appeals.map((a) => a.target_type))].map(async (kind) => {
    const ids = [...new Set(appeals.filter((a) => a.target_type === kind).map((a) => a.target_id))], read = rowsOfKind(sc, kind, ids);
    if (!read) return;
    try {
      const { data, error } = await read;
      if (error) req.log?.error?.({ err: error, kind }, "appeals: what they are about could not be read");
      found.set(kind, error || !Array.isArray(data) ? null : new Map(data.map((r) => [String(r.id), r])));
    } catch (err) {
      req.log?.error?.({ err, kind }, "appeals: what they are about could not be read");
      found.set(kind, null);
    }
  }));
  const ofBookings = [...(found.get("review")?.values() ?? [])].some((r) => r.entity_type === "rent_buddy_booking");
  const own = ofBookings ? await ownBookingsOr500(req, res, sc, adminId) : new Set<string>();
  if (!own) return null;

  const viewOf = ({ appellant_id, target_type: kind, target_id }: AppealRow): AppealView => {
    const rows = found.get(kind), ownAppeal = appellant_id === adminId ? "own_appeal" as const : null;
    if (!rows) return { about: { state: rows === null ? "unavailable" : "unsupported" }, closed: ownAppeal };
    const row = rows.get(target_id);
    if (!row) return { about: { state: "not_found" }, closed: ownAppeal };
    if (kind === "review" && row.entity_type === "rent_buddy_booking" && own.has(row.entity_id)) return { about: { state: "closed" }, closed: "own_booking" };
    const { owner, subject } = shapeOf(kind, row);
    return {
      about: owner !== null && owner !== appellant_id ? { state: "not_theirs" } : subject,
      closed: kind === "trust_restriction" && row.restriction_type === "hosting" && row.user_id === adminId ? "own_buddy_profile" : ownAppeal,
    };
  };
  return new Map(appeals.map((appeal) => [appeal.id, viewOf(appeal)]));
}

/**
 * The pictures of what the appeal is about, as they are stored, for lib/appealEvidence.ts. Of a video in a post its still
 * picture. Null when they could not be read, and none for a kind that has no pictures or that is not the appellant's.
 * What has a page of its own, such as a story, is opened as that page shows it (lib/reportedContentMedia.ts).
 */
export async function picturesOf(sc: any, { appellant_id: owner, target_type: kind, target_id: id }: AppealRow): Promise<string[] | null> {
  const list = async (read: PromiseLike<{ data: any; error: unknown }>, of: (row: Row) => unknown): Promise<string[] | null> => {
    const { data, error } = await read;
    return error || !Array.isArray(data) ? null : data.map(of).filter((ref): ref is string => typeof ref === "string" && ref !== "");
  };
  switch (kind) {
    case "review": {
      const { data, error } = await sc.from("reviews").select("id, photos").eq("id", id).eq("reviewer_id", owner).maybeSingle();
      return error ? null : ownReviewPhotos(data?.photos, owner);
    }
    case "post": return list(sc.from("post_media").select("id, media_type, public_url, thumbnail_url, sort_order").eq("post_id", id).eq("user_id", owner).order("sort_order", { ascending: true }), (r) => (r.media_type === "video" ? r.thumbnail_url : r.public_url));
    default: return [];
  }
}
