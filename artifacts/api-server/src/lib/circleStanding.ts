/**
 * Entering a trusted circle by accepting its invitation, and what a block between two people ends.
 *
 * Both accept routes (routes/friends.ts, routes/requests.ts) use this, so that they cannot differ again. A circle gives
 * its members the owner's circle posts, events, meetups and the circle chat.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { closeCircleChatSeat, repeatUntilDone } from "./chatSync.js";
import { circleAgeRefusal, type CircleAgeRefusal } from "./circleAge.js";
import { isExcluded, readBlockExclusions } from "./exclusionSet.js";
import { sendError } from "./http.js";

type Invitation = { id: string; owner_id: string; recipient_id: string };
type Refusal = { code: "not_found" | "invalid_payload" | "db_error" | "degraded_unavailable"; message: string; err?: unknown };
type Done = { error: unknown };
type Log = { error: (fields: object, message: string) => void; warn: (fields: object, message: string) => void };

const NOT_FOUND: Refusal = { code: "not_found", message: "Circle invite not found" };
const TRY_AGAIN = "We could not check that circle invite right now. Please try again shortly.";
const already = (status: string): Refusal => ({ code: "invalid_payload", message: `Invite is already ${status}` });
const tryAgain = (err: unknown): Refusal => ({ code: "degraded_unavailable", message: TRY_AGAIN, err });

/** The answer to a refusal, the same from every route of a circle invitation. */
export function sendCircleRefusal(res: Parameters<typeof sendError>[0], refused: Refusal | CircleAgeRefusal): void {
  if (refused.code === "age_not_eligible") res.status(403).json({ error: refused.code, reason: refused.reason, message: refused.message });
  else sendError(res, refused.code, refused.message);
}

/**
 * An acceptance by the recipient, whom the caller has checked. After a null the person is in the circle, and the caller
 * starts the chat sync.
 *
 * An invitation that is already accepted is not refused: an acceptance that lost the database after its writes answered
 * "try again", and the repetition has to end in the circle. It then only looks whether that is still true.
 */
export async function acceptCircleInvite(
  sc: SupabaseClient, service: SupabaseClient | null, inv: Invitation & { status: string }, log: Log,
): Promise<Refusal | CircleAgeRefusal | null> {
  if (inv.status === "accepted") return acceptedBefore(sc, inv);
  if (inv.status !== "pending") return (await endLeftovers(sc, inv)) ?? already(inv.status);
  const barred = await circleInviteBarred(sc, inv) ?? await circleAgeRefusal(service, inv.owner_id, inv.recipient_id, log);
  if (barred) return barred;
  const refused = await enterCircle(sc, inv);
  return refused?.message === already("accepted").message ? acceptedBefore(sc, inv) : refused;
}

/** Null when the person who accepted is in the circle. A block that came since ends it, as POST /users/:id/block does. */
async function acceptedBefore(sc: SupabaseClient, inv: Invitation): Promise<Refusal | null> {
  const barred = await circleInviteBarred(sc, inv);
  if (barred?.code === "not_found") {
    const ended = await endCircleStanding(sc, inv.owner_id, inv.recipient_id);
    return ended.error ? tryAgain(ended.error) : barred;
  }
  if (barred) return barred;
  const member = await membershipOf(sc, inv);
  if (member.error) return tryAgain(member.error);
  return member.data ? null : already("accepted"); // no membership: inviting again opens the invitation (POST /circle-invites)
}

const membershipOf = (sc: SupabaseClient, inv: Invitation) => sc.from("circle_memberships")
  .select("other_id").eq("user_id", inv.owner_id).eq("other_id", inv.recipient_id).maybeSingle();

/**
 * Ends a pending invitation: its owner cancels it, or its recipient declines it. The caller has checked who asks.
 *
 * Only an invitation that is still pending is changed. One that was accepted since the caller looked stays accepted, with
 * its membership and its chat, and the answer says so. A pending invitation may have a membership and a chat row from an
 * acceptance that could not be finished; they end with it. If they cannot be ended the answer is "try again", and the
 * repetition finds the invitation as it wanted it and ends what is left.
 */
export async function closeCircleInvite(
  sc: SupabaseClient, inv: Invitation & { status: string }, status: "cancelled" | "declined", log: Log,
): Promise<Refusal | null> {
  let now = inv.status;
  if (now === "pending") {
    const at = new Date().toISOString();
    const { data: changed, error } = await sc.from("circle_invites")
      .update(status === "declined" ? { status, responded_at: at } : { status, updated_at: at }).eq("id", inv.id).eq("status", "pending").select("id");
    if (error) return { code: "db_error", message: error.message, err: error };
    if (Array.isArray(changed) && changed.length === 0) {
      const { data: current, error: readErr } = await sc.from("circle_invites").select("status").eq("id", inv.id).maybeSingle();
      if (readErr) return tryAgain(readErr);
      if (!current) return NOT_FOUND;
      now = current.status;
      if (now === "pending") return tryAgain("still pending");
    } else {
      now = status;
      if (status === "declined") await pauseInvitations(sc, inv, log);
    }
  }
  if (now === "accepted") return already(now);
  return (await endLeftovers(sc, inv)) ?? (now === status || (now === "declined" && status === "cancelled") ? null : already(now)); // this answer does not name a decline: after a block it is the same
}

/** How long the owner of a circle cannot invite somebody again who declined: as long as after a declined trip invitation. */
const PAUSE_AFTER_DECLINE_MS = 48 * 60 * 60 * 1000;
const PAUSE = "circle_invite";

/** Written once, by the decline itself, so that repeating the decline does not make the pause longer. The decline stands without it. */
async function pauseInvitations(sc: SupabaseClient, inv: Invitation, log: Log): Promise<void> {
  const { error } = await sc.from("user_interaction_cooldowns").upsert({
    user_id: inv.owner_id, target_user_id: inv.recipient_id, cooldown_type: PAUSE,
    expires_at: new Date(Date.now() + PAUSE_AFTER_DECLINE_MS).toISOString(),
  }, { onConflict: "user_id,target_user_id,cooldown_type" });
  if (error) log.warn({ err: error, inviteId: inv.id }, "circle invite decline: the 48 h pause was not written");
}

/** Whether such a pause is in force now. One that cannot be read is neither "yes" nor "no": the caller sends nothing. The declined invitation says it as well, because the row of the pause is written after it and may be missing. */
export async function circleInvitationsPaused(sc: SupabaseClient, ownerId: string, recipientId: string, invitation?: { status: string; responded_at?: string | null } | null): Promise<boolean | { unreadable: unknown }> {
  if (invitation?.status === "declined" && Date.parse(invitation.responded_at ?? "") + PAUSE_AFTER_DECLINE_MS > Date.now()) return true;
  const { data, error } = await sc.from("user_interaction_cooldowns").select("expires_at")
    .eq("user_id", ownerId).eq("target_user_id", recipientId).eq("cooldown_type", PAUSE).maybeSingle();
  if (error) return { unreadable: error };
  if (!data) return false;
  const until = data.expires_at === null ? Infinity : Date.parse(data.expires_at); // without an end it does not end
  return Number.isNaN(until) ? { unreadable: "a pause without a readable end" } : until > Date.now();
}

/** What a cancelled or declined invitation left behind in the circle. Usually nothing, and then nothing is written. */
async function endLeftovers(sc: SupabaseClient, inv: Invitation): Promise<Refusal | null> {
  const member = await membershipOf(sc, inv);
  const left = member.data ? await leaveCircle(sc, inv.owner_id, inv.recipient_id) : null;
  const seat = left ? null : await closeCircleChatSeat(sc, inv.owner_id, inv.recipient_id); // closed even when the membership is unreadable
  const err = member.error ?? left?.error ?? (seat && !seat.ok ? seat.error : null);
  return err ? tryAgain(err) : null;
}

/**
 * Why this invitation may not be accepted because of a block, or null. Across a block, in either direction, the answer is
 * the one for an invitation that does not exist, so that it does not tell anybody about the block.
 */
export async function circleInviteBarred(sc: SupabaseClient, inv: Invitation): Promise<Refusal | null> {
  const blocked = await readBlockExclusions(sc, inv.recipient_id, { among: [inv.owner_id] });
  if (!blocked.ok) return { code: "degraded_unavailable", message: TRY_AGAIN, err: blocked.reason };
  return isExcluded(blocked, inv.owner_id) ? NOT_FOUND : null;
}

/**
 * The writes of an acceptance. The caller has checked the invitation and circleInviteBarred, and starts the chat sync
 * after a null.
 *
 * The membership goes first: if it fails, nothing has changed and the person can try again. If the invitation cannot be
 * marked afterwards, it is still pending, and the next attempt writes the same membership again. In the other order one
 * failure left an accepted invitation without a membership, which nobody could use or repeat.
 *
 * The invitation may have been cancelled, or the two may have blocked each other, since the caller looked. So only a
 * pending invitation is marked, and the blocks are read once more after the writes; the membership is then taken back.
 * A block that comes after that second read finds everything written and ends it itself (endCircleStanding).
 */
export async function enterCircle(sc: SupabaseClient, inv: Invitation): Promise<Refusal | null> {
  const now = new Date().toISOString();
  const { error: memberErr } = await sc.from("circle_memberships")
    .upsert({ user_id: inv.owner_id, other_id: inv.recipient_id, created_at: now });
  if (memberErr) return { code: "db_error", message: memberErr.message, err: memberErr };

  const { data: marked, error: markErr } = await sc.from("circle_invites")
    .update({ status: "accepted", responded_at: now }).eq("id", inv.id).eq("status", "pending").select("id");
  if (markErr) return { code: "db_error", message: markErr.message, err: markErr };
  if (Array.isArray(marked) && marked.length === 0) {
    const { data: current, error } = await sc.from("circle_invites").select("status").eq("id", inv.id).maybeSingle();
    if (error) return { code: "degraded_unavailable", message: TRY_AGAIN, err: error };
    if (current?.status === "accepted") return already("accepted"); // the same person, twice at once
    const left = await leaveCircle(sc, inv.owner_id, inv.recipient_id);
    return left.error || current?.status === "pending" ? { code: "degraded_unavailable", message: TRY_AGAIN, err: left.error } : NOT_FOUND;
  }

  const barred = await circleInviteBarred(sc, inv);
  if (!barred) return null;
  // Not known whether there is a block: the invitation is open again, and the person can try again.
  const undone = await endCircleStanding(sc, inv.owner_id, inv.recipient_id, barred === NOT_FOUND ? "cancelled" : "pending");
  return undone.error ? { code: "degraded_unavailable", message: TRY_AGAIN, err: undone.error } : barred;
}

/**
 * Ends what `memberId` has in the circle of `ownerId`: a pending or accepted invitation, the membership, the open row in
 * the chat. As in the removal by the owner, the invitation goes before the membership: an accepted invitation without a
 * membership could never be used again. The chat is closed whatever happens to the rest.
 */
export async function endCircleStanding(
  sc: SupabaseClient, ownerId: string, memberId: string, invitation: "cancelled" | "pending" = "cancelled",
): Promise<Done> {
  const updated_at = new Date().toISOString();
  const { error } = await sc.from("circle_invites")
    .update(invitation === "pending" ? { status: "pending", responded_at: null, updated_at } : { status: "cancelled", updated_at })
    .eq("owner_id", ownerId).eq("recipient_id", memberId).in("status", ["pending", "accepted"]);
  if (!error) return leaveCircle(sc, ownerId, memberId);
  await closeCircleChatSeat(sc, ownerId, memberId);
  return { error };
}

/** The chat is closed last: a sync that still saw the membership has written its row by then. */
async function leaveCircle(sc: SupabaseClient, ownerId: string, memberId: string): Promise<Done> {
  const { error } = await sc.from("circle_memberships").delete().eq("user_id", ownerId).eq("other_id", memberId);
  const seat = await closeCircleChatSeat(sc, ownerId, memberId);
  return { error: error ?? (seat.ok ? null : seat.error) };
}

/**
 * How many circle invitations wait for this person, for the badge: those that came after `since`, without the ones across
 * a block, which no list shows (a block that could not end them left them pending). Unreadable blocks make it a failed count.
 */
export async function countPendingCircleInvites(sc: SupabaseClient, userId: string, since: string | null): Promise<{ count: number | null; error: any }> {
  let pending = sc.from("circle_invites").select("owner_id").eq("recipient_id", userId).eq("status", "pending");
  if (since) pending = pending.gt("created_at", since);
  const { data, error } = await pending;
  if (error || !data) return { count: null, error: error ?? { message: "circle invitations unreadable" } };
  const owners = (data as Array<{ owner_id: string }>).map((r) => r.owner_id);
  const blocked = await readBlockExclusions(sc, userId, { among: owners });
  return blocked.ok ? { count: owners.filter((id) => !isExcluded(blocked, id)).length, error: null } : { count: null, error: { message: blocked.reason } };
}

/** The waits before each repetition; the first attempt was the block's own. */
const REPEAT_WAITS_MS = [500, 2_000, 8_000];

/**
 * After a block whose clean-up failed: the clean-up again, a few times. Nobody else would repeat it, and what is left
 * would come back when the block ends. Never rejects, and the answer to the person does not wait for it.
 *
 * It ends only what stands across a block: if the two have unblocked each other meanwhile, a new invitation may have been
 * accepted, and that is not ended.
 */
export async function endCircleStandingSoon(
  sc: SupabaseClient, ownerId: string, memberId: string, log: { error: (fields: object, message: string) => void }, waits: readonly number[] = REPEAT_WAITS_MS,
): Promise<void> {
  await repeatUntilDone(async () => {
    const blocked = await readBlockExclusions(sc, ownerId, { among: [memberId] });
    if (!blocked.ok) throw new Error(blocked.reason);
    if (!isExcluded(blocked, memberId)) return;
    const { error } = await endCircleStanding(sc, ownerId, memberId);
    if (error) throw error;
  }, waits, (err, attempt, attempts) => log.error({ err, ownerId, memberId, attempt, attempts }, "block: ending the circle standing failed again"), true);
}
