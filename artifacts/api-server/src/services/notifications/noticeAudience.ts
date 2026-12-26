/**
 * Who may still receive a stored notice. One function for the first dispatch
 * (NotificationDispatch) and for a late push retry (pushRetryQueue), so the
 * two cannot drift apart. It reads the recipient's account, blocks against
 * the actors, and membership of the trips the notice is about.
 *
 * Throws when a fact cannot be read: the caller defers instead of deciding.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveGateAccountRestriction } from "../../lib/accountStateGate.js";
import { readBlockExclusions, isExcluded } from "../../lib/exclusionSet.js";
import { readAcceptedTripIds } from "../../lib/http.js";

export interface AudienceNotice {
  userId: string;
  actorId?: string | null;
  category?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
}
/** The trip a notice's source names. Undefined: it names none. Null: it should, and does not. */
export function noticeTripId(sourceType?: string | null, sourceId?: string | null): string | null | undefined {
  // "trip_departure" is `<trip>:<person>:<time>`: one source for each departure (routes/tripLeave.ts). "trip_takeover" is `<trip>:<offer>` (routes/tripTakeover.ts).
  return sourceType === "trips" ? sourceId || null : sourceType === "trip_departure" || sourceType === "trip_takeover" ? sourceId?.split(":")[0] || null : undefined;
}

/** What the producer said at send time. A retry no longer has it and passes {}. */
export interface AudienceContext { senderId?: string; tripId?: string }

/** `account: false` leaves out the recipient's account state. Blocks and trip membership are always read. */
export interface AudienceParts { account?: boolean }

export async function noticeAudienceAllowed(db: SupabaseClient, notice: AudienceNotice, context: AudienceContext, parts: AudienceParts = {}): Promise<boolean> {
  const actors = new Set([notice.actorId, context.senderId].filter((id): id is string => !!id));
  const trips = new Set<string>();
  if (context.tripId && (notice.category === "trips" || notice.category === "plans")) trips.add(context.tripId);
  const about = noticeTripId(notice.sourceType, notice.sourceId);
  if (about === null) return false;
  if (about) trips.add(about);
  const [account, blocks, membership] = await Promise.all([
    parts.account === false
      ? { state: "ok" as const, accountStatus: "active", restriction: { kind: "none" as const } }
      : resolveGateAccountRestriction(db, notice.userId, new Date(), "current"),
    readBlockExclusions(db, notice.userId, { among: [...actors] }),
    readAcceptedTripIds(db, [...trips], notice.userId, { liveAudience: true }),
  ]);
  if (account.state !== "ok" || !blocks.ok || membership.unread.size) throw new Error("Audience unconfirmed");
  return account.restriction.kind === "none" && account.accountStatus === "active"
    && ![...actors].some(id => isExcluded(blocks, id))
    && [...trips].every(id => membership.accepted.has(id));
}
