import { isLivePlacesCapabilityEnabled } from "../featureFlags.js";

export type MomentRole = "owner" | "manager" | "member";

export async function areSharedMomentsEnabled(sc: any): Promise<boolean> {
  return isLivePlacesCapabilityEnabled(sc, "shared_moments_enabled");
}

export async function momentRole(sc: any, momentId: string, userId: string): Promise<MomentRole | null> {
  const { data, error } = await sc.from("shared_moment_memberships")
    .select("role, status, shared_moments(status)").eq("moment_id", momentId).eq("user_id", userId).maybeSingle(); if (error) throw new MomentAccessUnavailableError(error);
  return (data as any)?.status === "accepted" && !isRemovedMoment((data as any).shared_moments) ? (data as any).role as MomentRole : null;
}

export async function appendMomentAudit(sc: any, momentId: string, actorId: string, eventType: string, metadata: Record<string, unknown> = {}): Promise<void> {
  const { error } = await sc.from("shared_moment_audit_events").insert({
    moment_id: momentId, actor_id: actorId, event_type: eventType, metadata,
  });
  if (error) throw error;
}

/** A moderator took it down. Then nobody has a part in it, its owner included, and it reads as gone. Every list asks for `active`. */
export const isRemovedMoment = (moment: { status?: string | null } | null | undefined): boolean => moment?.status === "removed";

export async function readMoment(sc: any, momentId: string): Promise<{ row: any; error: any }> {
  const { data, error } = await sc.from("shared_moments").select("*").eq("id", momentId).maybeSingle();
  return { row: isRemovedMoment(data) ? null : data, error };
}

export type MomentPreview =
  | { ok: true; row: any; membership: { status: string; role: string } | null }
  /** No such moment, or not open to this person: one answer. */
  | { ok: false; reason: "missing" }
  | { ok: false; reason: "blocks_unreadable" }
  | { ok: false; reason: "unreadable"; table: string; error: any };

/**
 * What somebody may see of a moment without having joined it (GET /shared-moments/:id/preview). Open to an invitee, a
 * requester, a member, the holder of an offered suggestion and, for an ACTIVE approval-required moment, anyone not blocked.
 */
export async function previewMomentFor(sc: any, viewerId: string, momentId: string): Promise<MomentPreview> {
  const { row, error } = await readMoment(sc, momentId);
  if (error) return { ok: false, reason: "unreadable", table: "shared_moments", error };
  if (!row) return { ok: false, reason: "missing" };
  const blocked = await fetchBlockedSet(sc, viewerId);
  if (blocked === null) return { ok: false, reason: "blocks_unreadable" };
  if (blocked.has(row.owner_id)) return { ok: false, reason: "missing" };
  const { data: membership, error: membershipError } = await sc.from("shared_moment_memberships")
    .select("status, role").eq("moment_id", row.id).eq("user_id", viewerId).maybeSingle();
  if (membershipError) return { ok: false, reason: "unreadable", table: "shared_moment_memberships", error: membershipError };
  let open = ["invited", "requested", "accepted"].includes((membership as any)?.status)
    || (row.status === "active" && row.join_policy === "approval_required");
  if (!open) {
    const { data: suggestion, error: suggestionError } = await sc.from("shared_moment_suggestions")
      .select("id").eq("moment_id", row.id).eq("recipient_id", viewerId).eq("status", "offered").limit(1);
    if (suggestionError) return { ok: false, reason: "unreadable", table: "shared_moment_suggestions", error: suggestionError };
    open = ((suggestion ?? []) as any[]).length > 0;
  }
  return open ? { ok: true, row, membership: membership as any } : { ok: false, reason: "missing" };
}

/**
 * May this person see the moment at all: as somebody who joined it (GET /shared-moments/:id), or on its preview?
 * lib/reportTargetAccess.ts asks it: whoever sees a moment may report it, and nobody else.
 */
export async function seesMoment(sc: any, viewerId: string, momentId: string): Promise<{ ok: true } | Exclude<MomentPreview, { ok: true }>> {
  if (!(await areSharedMomentsEnabled(sc))) return { ok: false, reason: "missing" };
  try {
    if (await momentRole(sc, momentId, viewerId)) return { ok: true };
  } catch (err) {
    if (!(err instanceof MomentAccessUnavailableError)) throw err;
    return { ok: false, reason: "unreadable", table: "shared_moment_memberships", error: err.readError };
  }
  return previewMomentFor(sc, viewerId, momentId);
}

/**
 * momentRole could not read the membership. "You are not a member" is a claim about a person, and a read that failed
 * does not support it. Thrown, as TripAccessUnavailableError (lib/http.ts) and EventAccessUnavailableError
 * (lib/eventViewAccess.ts) are: lib/errorEnvelope.ts answers 503 `degraded_unavailable`, and the client may try again.
 */
export class MomentAccessUnavailableError extends Error {
  readonly status: number = 503;
  readonly code = "degraded_unavailable";
  constructor(readonly readError: { message?: string } | null) {
    super(`the membership of a shared moment could not be read — refusing to answer: ${readError?.message ?? "no reason given"}`);
    this.name = "MomentAccessUnavailableError";
  }
}

import { fetchBlockedSet } from "../blocks.js";

/**
 * The part somebody has in a moment that is still open to them. A block between them and its owner, in either direction,
 * closes it as GET /shared-moments/:id says, so nothing of it may be read, named or added to elsewhere. `momentRole` alone
 * is for leaving it and for reporting it, which a block must not take away. A failed read throws: neither yes nor no.
 */
export async function openMomentRole(sc: any, momentId: string, userId: string): Promise<MomentRole | null> {
  const role = await momentRole(sc, momentId, userId);
  if (!role || role === "owner") return role;
  const [{ row, error }, blocked] = await Promise.all([readMoment(sc, momentId), fetchBlockedSet(sc, userId)]);
  if (error || blocked === null) throw new MomentAccessUnavailableError(error ?? { message: "the block list was not read" });
  return row && !blocked.has(row.owner_id) ? role : null; // one whose owner is gone stays open to the others
}

/**
 * Which of these moments are open to somebody: not taken down, and no block with their owner. Being in one is a question
 * of its own. `null`: it could not be read, which is neither yes nor no.
 */
export async function openMomentIds(sc: any, userId: string, momentIds: string[]): Promise<Set<string> | null> {
  const ids = [...new Set(momentIds)];
  if (ids.length === 0) return new Set();
  const [blocked, { data, error }] = await Promise.all([
    fetchBlockedSet(sc, userId), sc.from("shared_moments").select("id, owner_id, status").in("id", ids)]);
  if (blocked === null || error || !Array.isArray(data)) return null;
  return new Set((data as any[]).filter((m) => !isRemovedMoment(m) && !blocked.has(m.owner_id)).map((m) => m.id as string));
}

interface MomentNotice {
  eventType: string; title: string; body: string; actionUrl: string | null; imageUrl: string | null;
  sourceId: string | null; actorId: string | null; metadata: Record<string, unknown>;
}
/**
 * The notices of one's own list. One about a moment that has closed since says no more than that there was one, and names
 * nobody. It still leads whoever is in the moment to its page, the one place where they can leave it.
 */
export async function withClosedMoments<T extends MomentNotice>(sc: any, userId: string, notices: T[]): Promise<T[]> {
  const momentOf = (n: T) => (n.eventType?.startsWith("shared_moment.") ? n.sourceId : null);
  const ids = [...new Set(notices.map(momentOf).filter((id): id is string => !!id))];
  if (ids.length === 0) return notices;
  const read = await openMomentIds(sc, userId, ids), open = read ?? new Set<string>();
  const closed = ids.filter((id) => !open.has(id));
  if (closed.length === 0) return notices;
  const { data } = read ? await sc.from("shared_moment_memberships").select("moment_id, shared_moments(status)").eq("user_id", userId).eq("status", "accepted").in("moment_id", closed) : { data: [] }; // not read: not known to be closed either
  const within = new Set(((data ?? []) as any[]).filter((m) => !isRemovedMoment(m.shared_moments)).map((m) => m.moment_id as string)); // nobody is in one that was taken down
  return notices.map((n) => {
    const id = momentOf(n);
    if (!id || open.has(id)) return n;
    return { ...n, title: "A Shared Moment", body: within.has(id) ? "It is closed to you now. You can still leave it." : "The details are not available right now.",
      actionUrl: within.has(id) ? n.actionUrl : null, imageUrl: null, sourceId: null, actorId: null, metadata: {} };
  });
}
