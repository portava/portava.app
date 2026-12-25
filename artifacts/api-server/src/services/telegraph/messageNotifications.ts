/**
 * Telegraph §19 P2 / §30A.6 — the MESSAGE notification (census-telegraph T256).
 *
 * Spec §19: "P2 Message — Normal direct/group messages — Standard notification
 * policy." §30A.6: "Define notification causes including MESSAGE, MENTION, …,
 * and SAFETY." "Deduplicate notifications by underlying causal event."
 * "Thread notification policy may support ALL, MENTIONS, IMPORTANT, temporary
 * mute, and MUTED. Safety-critical delivery remains governed by the safety
 * policy rather than ordinary mute."
 *
 * ── WHAT WAS MISSING ────────────────────────────────────────────────────────
 * The `telegraph.message` template, its P2 band and its coalescing rule all
 * existed; nothing in the server ever created one. A member who was not looking
 * at the thread was told about an @mention and nothing else. 49780ca56 restated
 * T256 C → W for exactly that.
 *
 * ── WHAT THIS PRODUCES ──────────────────────────────────────────────────────
 * One notification per other active member, for a message a PERSON sent through
 * a send door, under the cause its KIND is (`kindPolicyOf`, foot of file):
 * MESSAGE (`telegraph.message`, P2) — text and the app's cards, media, voice, a
 * share, GIF, album, Memory Note, an ACTION proposal, a safety check-in; LOCATION
 * (`telegraph.location`, P2); an ANNOUNCEMENT as COORDINATION (P1). Never protocol
 * rows (`e2ee_welcome`). SAFETY signals are safetyNotifications.ts's (P0).
 *
 * ── WHO IS TOLD, IN ORDER — and every unknown tells NOBODY ──────────────────
 *   1. The conversation's other ACTIVE members (a failed roster read: nobody).
 *      Never the sender.
 *   2. Minus anyone in a block with the sender, EITHER direction
 *      (`readBlockExclusions`; an unreadable blocks table: nobody).
 *   3. The CAUSE. §15.2's conversation safety mode decides it: while the
 *      conversation is in SAFETY_EVENT (somebody asked for help and no ALL CLEAR
 *      has been posted), a message from THE PERSON WHO ASKED is SAFETY-critical
 *      and its cause is SAFETY, so §30A.6's rule applies — a thread mute or a
 *      MENTIONS-only choice does not silence it. Every other message is
 *      MESSAGE. An unreadable safety state is MESSAGE: overriding somebody's
 *      mute needs evidence, and its absence is not evidence (logged, and
 *      reported in the outcome).
 *   4. Each member's thread choice for that cause — `decideThreadNotification`,
 *      the decision the mention and coordination paths take (MUTED, a temporary
 *      mute, MENTIONS, IMPORTANT all exclude MESSAGE). A failed read of the
 *      choices tells nobody, except a SAFETY message, which the decision
 *      delivers whatever the state.
 * Then the ordinary pipeline: NotificationService.create (dedupe, privacy
 * guard, persist) and NotificationRouter.route (preferences, quiet hours, push).
 *
 * ── BAND AND DEDUPE ─────────────────────────────────────────────────────────
 * The event is `telegraph.message`, §19's P2 in the attention ladder: the
 * source is the THREAD, so a burst in one conversation coalesces inside P2's
 * five minutes (NotificationDeduplicationService rule 1). A SAFETY-cause
 * message coalesces only with other SAFETY-cause messages (source
 * `thread_safety`), never into an ordinary burst it would otherwise be hidden
 * behind. The causal identity is the message itself (`MESSAGE:<id>`): a
 * recipient the same message already notified — as an @mention, through the
 * mention path's own id — is not told twice.
 *
 * ── WHAT A LOCK SCREEN CAN SAY ──────────────────────────────────────────────
 * The sender (their shown name only when they show their real name, else their
 * @handle, else "Someone") and the template's fixed "New message". NEVER THE
 * BODY. The template accepts a `preview`; this producer passes none, by
 * default and on purpose: the notification row is shared by every channel and
 * is persisted, so a preview would copy private message text into a second
 * table that unsend and deletion do not reach, onto a lock screen anyone can
 * read, and — in an end-to-end encrypted conversation — it does not exist to
 * copy. No census row or spec clause allows a preview, and the stored
 * `notification_preferences.message_previews` does not ask for one: switched
 * off, it takes the sender's name out of the alert (NotificationRouter).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isExcluded, readBlockExclusions } from "../../lib/exclusionSet.js";
import { decideThreadNotification, type NotificationCause } from "../../domain/telegraph/policies/threadNotificationPolicy.js";
import { NO_THREAD_CHOICE, readThreadNotificationStates } from "./threadNotificationState.js";
import { projectSafetyMode, type SafetyInputRow, type SafetyModeProjection } from "./safetyMode.js";
import { ABSENT_PARTNER, absentBookingPartner } from "./absentBookingPartner.js"; import { actorLabel, coordinationActOf, notifyCoordinationAct } from "./coordinationNotifications.js";
import type { CreateNotificationInput, NotificationRow } from "../notifications/NotificationService.js"; import { withoutBlockedSeats } from "../../lib/circleSeat.js"; import { noticeLocales } from "../notifications/noticeLanguage.js";
import { causalEventIdOf } from "../notifications/NotificationDeduplicationService.js"; import { isNeedHelpQuickState, notifySafetySignal, safetySignalOfRow, type SafetyNotifyOutcome } from "./safetyNotifications.js"; // wave 5 safety lane

export const MESSAGE_NOTIFICATION_EVENT = "telegraph.message" as const;
export const MESSAGE_NOTIFICATION_SOURCE = "thread" as const;
export const SAFETY_MESSAGE_NOTIFICATION_SOURCE = "thread_safety" as const;

/** How far back the safety read looks — the coordination route's own scan bound (telegraphCoordination.ts COORDINATION_SCAN_LIMIT). */
export const SAFETY_SCAN_LIMIT = 400;

/** The causal identity of a message (T397): the mention path and this producer name the same event, so one message notifies a person once. */
export function messageCausalEventId(messageId: string): string | undefined {
  return causalEventIdOf({ objectType: "MESSAGE", objectId: messageId }) ?? undefined;
}

/** The app-authored cards the text door carries as `system` rows: a person shared something. `e2ee_welcome` is protocol. */
const NOTIFIABLE_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set(["discovery_card", "post_card", "compass_card", "meetup"]);

/**
 * §6.2 kinds that are an ordinary message (MESSAGE): a GIF, a photo album, a Memory Note, a shared Portava object, and
 * an ACTION — a §8.2 proposal; §30A.6 names no ACTION cause (an owner question, wave 5 safety lane). NOT LOCATION or
 * ANNOUNCEMENT (their own causes, `kindPolicyOf`) and not a SAFETY signal (safetyNotifications.ts); a check-in is a message.
 */
const ORDINARY_TYPED_KINDS: ReadonlySet<string> = new Set(["gif", "media_album", "memory_note", "portava_object", "action"]);

/** True for a row a person sent that an ordinary send door wrote. */
export function isNotifiableMessage(row: { msgType: string | null | undefined; subtype?: string | null }): boolean {
  const t = typeof row.msgType === "string" ? row.msgType : "";
  if (t === "text" || t === "media" || t === "voice" || ORDINARY_TYPED_KINDS.has(t)) return true; if (t === "safety") return row.subtype === "check_in"; // a check-in is reassurance, not a signal (safetyMode.ts rule 2)
  if (t === "system") return typeof row.subtype === "string" && NOTIFIABLE_SYSTEM_SUBTYPES.has(row.subtype);
  return false;
}

export interface MessageNotifyDeps {
  create(input: CreateNotificationInput): Promise<NotificationRow | null>;
  route(row: NotificationRow): Promise<void>;
}

export interface MessageNotifyLog {
  warn(obj: object, msg: string): void;
}

export type MessageNotifyOutcome =
  | {
      readonly status: "notified";
      readonly cause: NotificationCause;
      /** `unreadable` when the safety state could not be read (the cause then stayed MESSAGE). */
      readonly safety: "read" | "unreadable";
      readonly notified: string[];
      readonly withheld: Array<{ userId: string; reason: string }>;
    }
  | { readonly status: "skipped"; readonly reason: "not_a_person_message" | "told_a_moment_ago" }
  | { readonly status: "refused"; readonly stage: "roster" | "blocks" | "thread_policy" | "threw" } | { readonly status: "delegated"; readonly to: "safety"; readonly outcome: SafetyNotifyOutcome };

export interface MessageNotifyInput {
  threadId: string;
  senderId: string;
  messageId: string;
  msgType: string | null | undefined;
  subtype?: string | null;
  nowMs: number; /** Only when an older message is told again: when it was posted. Whoever came into the chat after that is not told of it. */ postedAt?: string;
}

async function defaultDeps(sc: SupabaseClient): Promise<MessageNotifyDeps> {
  const { NotificationService } = await import("../notifications/NotificationService.js");
  const { NotificationRouter } = await import("../notifications/NotificationRouter.js");
  const ns = new NotificationService(sc);
  const nr = new NotificationRouter(sc);
  return { create: (input) => ns.create(input), route: (row) => nr.route(row) };
}

/** Is the sender the person whose unanswered help request holds this conversation in SAFETY_EVENT? null = unreadable. */
async function senderRaisedSafetyEvent(sc: SupabaseClient, threadId: string, senderId: string, nowMs: number): Promise<boolean | null> {
  const projection = await readThreadSafetyMode(sc, threadId, nowMs);
  return projection === null ? null : projection.mode === "SAFETY_EVENT" && projection.raisedBy === senderId;
}

/** The conversation's §15.2 mode from its own safety rows; `excluding` leaves one message out (the mode just BEFORE it). null = unreadable. */
export async function readThreadSafetyMode(sc: SupabaseClient, threadId: string, nowMs: number, excluding?: string): Promise<SafetyModeProjection | null> {
  try {
    const { data, error } = await sc
      .from("messages")
      .select("id, sender_id, created_at, deleted_at, msg_type, subtype, body")
      .eq("thread_id", threadId)
      .in("msg_type", ["safety", "coordination"])
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(SAFETY_SCAN_LIMIT);
    if (error || !Array.isArray(data)) return null;
    return projectSafetyMode({ threadId, rows: (data as SafetyInputRow[]).filter((r) => r.id !== excluding), nowMs });
  } catch { return null; }
}

/** Tell the other members a message arrived, under its kind's cause (a SAFETY signal: safetyNotifications.ts). NEVER
 *  rejects — the doors fire it without awaiting, after the write answered — and a failed gate tells nobody and says which. */
export async function notifyNewMessage(
  sc: SupabaseClient,
  input: MessageNotifyInput,
  opts: { deps?: MessageNotifyDeps; log?: MessageNotifyLog; retryDelaysMs?: readonly number[] } = {},
): Promise<MessageNotifyOutcome> {
  try {
    return await routeByKind(sc, input, opts);
  } catch (err) {
    opts.log?.warn({ err, threadId: input.threadId }, "message notification threw before anyone was told (the message itself was written)");
    return { status: "refused", stage: "threw" };
  }
}

async function tellMembers(
  sc: SupabaseClient,
  input: MessageNotifyInput,
  opts: { deps?: MessageNotifyDeps; log?: MessageNotifyLog }, forced?: KindPolicy,
): Promise<MessageNotifyOutcome> {
  const { threadId, senderId, messageId, nowMs } = input;
  const policy = forced ?? kindPolicyOf(input); if (policy === null) return { status: "skipped", reason: "not_a_person_message" };

  // 1. The other active members. Never the sender.
  const { data: roster, error: rosterErr } = await withoutBlockedSeats(sc, { threadId }, sc
    .from("message_thread_members")
    .select(input.postedAt === undefined ? "user_id" : "user_id, joined_at, visible_from_at")
    .eq("thread_id", threadId)
    .is("left_at", null));
  if (rosterErr || !Array.isArray(roster)) return { status: "refused", stage: "roster" };
  const active = [...new Set((roster as unknown as MemberSince[]).map((r) => String(r.user_id ?? "")).filter((id) => id.length > 0 && id !== senderId))]; if (active.length === 0) return tellAbsentBookingPartner(sc, input, policy, opts); const later = input.postedAt === undefined ? new Set<string>() : cameAfter(roster as unknown as MemberSince[], input.postedAt), others = active.filter((id) => !later.has(id));

  // 2. Nobody in a block with the sender, either way. Unknown block state tells nobody.
  const blocks = await readBlockExclusions(sc, senderId, { among: others });
  if (!blocks.ok) return { status: "refused", stage: "blocks" };
  const withheld: Array<{ userId: string; reason: string }> = active.filter((id) => later.has(id)).map((userId) => ({ userId, reason: "joined_after" }));
  const unblocked = others.filter((id) => {
    if (!isExcluded(blocks, id)) return true;
    withheld.push({ userId: id, reason: "blocked" });
    return false;
  });

  // 3. The cause: SAFETY only for the person who asked for help, while it stands.
  const raised = unblocked.length > 0 ? await senderRaisedSafetyEvent(sc, threadId, senderId, nowMs) : false;
  if (raised === null) opts.log?.warn({ threadId }, "message notification: the conversation's safety state is unreadable — the message is notified as an ordinary one (no mute is overridden without evidence)");
  const cause: NotificationCause = raised === true ? "SAFETY" : "MESSAGE";
  // The kind's own cause (LOCATION; an ANNOUNCEMENT as COORDINATION) — unless the person who asked for help sent it:
  // then SAFETY, filed as an ordinary message on its own source, whatever its kind (the rule above).
  const filed: KindPolicy = cause === "SAFETY" ? SAFETY_MODE_POLICY : policy;
  const safety = raised === null ? "unreadable" as const : "read" as const;
  if (unblocked.length === 0) return { status: "notified", cause: filed.cause, safety, notified: [], withheld };

  // 4. Each member's thread choice for that cause.
  const states = await readThreadNotificationStates(sc, threadId, unblocked);
  if (!states.ok && filed.cause !== "SAFETY") return { status: "refused", stage: "thread_policy" };
  const deliverTo = unblocked.filter((id) => {
    const decision = decideThreadNotification({ cause: filed.cause, state: states.ok ? (states.states.get(id) ?? NO_THREAD_CHOICE) : null, nowMs });
    if (!decision.deliver) withheld.push({ userId: id, reason: decision.reason });
    return decision.deliver;
  });
  if (deliverTo.length === 0) return { status: "notified", cause: filed.cause, safety, notified: [], withheld };

  const [actor, locales] = await Promise.all([actorLabel(sc, senderId), noticeLocales(sc, deliverTo)]);
  const deps = opts.deps ?? (await defaultDeps(sc));
  const causalEventId = messageCausalEventId(messageId);
  const notified: string[] = [];
  await Promise.all(deliverTo.map(async (userId) => {
    try {
      const row = await deps.create({
        userId, locale: locales.get(userId),
        eventType: filed.eventType,
        actorId: senderId,
        // The privacy guard's sender key. A LOCATION the sender chose to send in a chat is told even when the sender is otherwise hidden (owner, 2026-12-22, N50/N51); only location.nearby_traveler is held.
        senderId,
        sourceType: filed.sourceType,
        sourceId: filed.sourceIdIs === "message" ? messageId : threadId,
        // No `preview`, no label, no title: each template's fixed words (header).
        params: { actor, threadId },
        metadata: { cause: filed.cause },
        ...(causalEventId ? { causalEventId } : {}),
      });
      if (!row) { withheld.push({ userId, reason: "not_created" }); return; }
      notified.push(userId);
      await deps.route(row);
    } catch (err) {
      opts.log?.warn({ err, threadId }, "message notification failed for one member (the message itself was written)");
    }
  }));
  return { status: "notified", cause: filed.cause, safety, notified, withheld };
}

// ── each kind's cause (§30A.6) — wave 5 safety lane ─────────────────────────

/** How a kind is told: its §30A.6 cause, its template (and so its §19 band) and what its burst coalesces on. */
export interface KindPolicy {
  readonly cause: NotificationCause;
  readonly eventType: string;
  readonly sourceType: string;
  /** The coalescing key: the conversation (a burst is one thing to look at) or each message (each one is news). */
  readonly sourceIdIs: "thread" | "message";
}

export const LOCATION_NOTIFICATION_EVENT = "telegraph.location" as const;
export const ANNOUNCEMENT_NOTIFICATION_EVENT = "telegraph.announcement" as const;

/** §19 P2: an ordinary message. */
const MESSAGE_POLICY: KindPolicy = { cause: "MESSAGE", eventType: MESSAGE_NOTIFICATION_EVENT, sourceType: MESSAGE_NOTIFICATION_SOURCE, sourceIdIs: "thread" };
/** The person who asked for help, while it stands: SAFETY (no mute silences it), P2, never coalesced behind an ordinary burst. */
const SAFETY_MODE_POLICY: KindPolicy = { cause: "SAFETY", eventType: MESSAGE_NOTIFICATION_EVENT, sourceType: SAFETY_MESSAGE_NOTIFICATION_SOURCE, sourceIdIs: "thread" };
/**
 * §30A.6's LOCATION cause, §19's standard policy (P2): IMPORTANT admits it, MENTIONS and a mute do not. Category
 * `location`, so the row is `sensitive` and the words never carry the place; the privacy guard does not hold it for a hidden sender (owner, 2026-12-22, N50/N51).
 */
const LOCATION_POLICY: KindPolicy = { cause: "LOCATION", eventType: LOCATION_NOTIFICATION_EVENT, sourceType: "thread_location", sourceIdIs: "thread" };
/**
 * §30A.5's ANNOUNCEMENT — "operational changes such as meeting-point changes, Trip instructions, and host notices" —
 * is §19's P1 ("Meetup moved … Immediate/high priority"). §30A.6 has no ANNOUNCEMENT cause; COORDINATION is the
 * operational one (IMPORTANT admits it). Each announcement is its own news, so none is coalesced into another.
 */
const ANNOUNCEMENT_POLICY: KindPolicy = { cause: "COORDINATION", eventType: ANNOUNCEMENT_NOTIFICATION_EVENT, sourceType: "thread_announcement", sourceIdIs: "message" };

/** The policy a person's message is told under, or null when it is not one (a protocol row, a coordination write, a safety SIGNAL). */
export function kindPolicyOf(row: { msgType: string | null | undefined; subtype?: string | null }): KindPolicy | null {
  if (isNotifiableMessage(row)) return MESSAGE_POLICY;
  if (row.msgType === "location") return LOCATION_POLICY;
  if (row.msgType === "announcement") return ANNOUNCEMENT_POLICY;
  return null;
}

/**
 * A §6.2 SAFETY signal is the safety producer's: need_help and heads_up always (P0); an ALL CLEAR only when it ENDS a
 * raised mode — read just before it — and otherwise it is an ordinary message. An unreadable mode is no evidence that
 * anything ended, so it overrides no mute (the rule `senderRaisedSafetyEvent` follows).
 */
async function routeByKind(
  sc: SupabaseClient,
  input: MessageNotifyInput,
  opts: { deps?: MessageNotifyDeps; log?: MessageNotifyLog; retryDelaysMs?: readonly number[] },
): Promise<MessageNotifyOutcome> {
  const signal = safetySignalOfRow(input);
  const asSafety = async (): Promise<MessageNotifyOutcome> => ({
    status: "delegated",
    to: "safety",
    outcome: await notifySafetySignal(sc, { threadId: input.threadId, senderId: input.senderId, messageId: input.messageId, signal: signal!, nowMs: input.nowMs }, opts),
  });
  if (signal === "need_help" || signal === "heads_up") return asSafety();
  if (signal === "all_clear") {
    const before = await readThreadSafetyMode(sc, input.threadId, input.nowMs, input.messageId);
    if (before !== null && before.mode !== "NORMAL") return asSafety();
    if (before === null) opts.log?.warn({ threadId: input.threadId }, "ALL CLEAR: the conversation's safety state is unreadable — told as an ordinary message (no mute is overridden without evidence)");
    return tellMembers(sc, input, opts, MESSAGE_POLICY);
  }
  return tellMembers(sc, input, opts);
}

/**
 * §13.1's command bus writes the SAME envelopes the route doors write (threadEnvelopeWrites.ts), so it tells the same
 * people the same thing: NEED_HELP as SAFETY (P0), a §9.1 quick state as COORDINATION (census-telegraph T395), a
 * SHARE_LOCATION as LOCATION. CREATE_DECISION tells nobody, as on the coordination route. Never throws.
 */
export function notifyEnvelopeCommandWrite(
  sc: SupabaseClient,
  input: { threadId: string; senderId: string; kind: string; payload: unknown; row: { id: unknown; created_at?: unknown } },
  opts: { log?: MessageNotifyLog } = {},
): void {
  try {
    const messageId = String(input.row.id);
    const nowMs = Date.parse(String(input.row.created_at)) || Date.now();
    if (isNeedHelpQuickState(input.kind, input.payload)) {
      void notifySafetySignal(sc, { threadId: input.threadId, senderId: input.senderId, messageId, signal: "need_help", nowMs }, opts);
      return;
    }
    const act = coordinationActOf(input.kind, input.payload);
    if (act) {
      void notifyCoordinationAct(sc, { threadId: input.threadId, actorId: input.senderId, act, messageId, nowMs }, opts);
      return;
    }
    // A bus LOCATION is always the `location` row (threadEnvelopeWrites.ts); its precision subtype is not read here.
    if (input.kind === "LOCATION") void notifyNewMessage(sc, { threadId: input.threadId, senderId: input.senderId, messageId, msgType: "location", nowMs }, opts);
  } catch (err) {
    opts.log?.warn({ err, threadId: input.threadId }, "envelope command notification threw (the message itself was written)");
  }
}

/** Nobody else is in the conversation. In a booking chat the other person may have used 'Delete for me' (absentBookingPartner.ts). */
async function tellAbsentBookingPartner(
  sc: SupabaseClient, input: MessageNotifyInput, policy: KindPolicy, opts: { deps?: MessageNotifyDeps; log?: MessageNotifyLog },
): Promise<MessageNotifyOutcome> {
  const { threadId, senderId, messageId, nowMs } = input;
  const absent = await absentBookingPartner(sc, threadId, senderId);
  if (absent === "unreadable") return { status: "refused", stage: "roster" };
  if (!absent) return { status: "notified", cause: policy.cause, safety: "read", notified: [], withheld: [] };
  // From here as for a member who is there (steps 3 and 4 of tellMembers).
  const raised = await senderRaisedSafetyEvent(sc, threadId, senderId, nowMs);
  const filed: KindPolicy = raised === true ? SAFETY_MODE_POLICY : policy;
  const told = { status: "notified", cause: filed.cause, safety: raised === null ? "unreadable" : "read" } as const;
  const choice = await readThreadNotificationStates(sc, threadId, [absent.userId], "departed");
  if (!choice.ok && filed.cause !== "SAFETY") return { status: "refused", stage: "thread_policy" };
  const decision = decideThreadNotification({ cause: filed.cause, state: choice.ok ? (choice.states.get(absent.userId) ?? NO_THREAD_CHOICE) : null, nowMs });
  if (!decision.deliver) return { ...told, notified: [], withheld: [{ userId: absent.userId, reason: decision.reason }] };
  const deps = opts.deps ?? (await defaultDeps(sc));
  const causalEventId = messageCausalEventId(messageId);
  const row = await deps.create({
    userId: absent.userId, eventType: filed.eventType, actorId: senderId, senderId,
    sourceType: filed.sourceType, sourceId: filed.sourceIdIs === "message" ? messageId : threadId,
    params: { actor: await actorLabel(sc, senderId), threadId },
    actionUrl: `/rent-a-buddy/bookings/${absent.bookingId}`, // the chat itself refuses them until they come back
    metadata: { cause: filed.cause, [ABSENT_PARTNER]: true }, ...(causalEventId ? { causalEventId } : {}),
  });
  if (row) await deps.route(row);
  return { ...told, notified: row ? [absent.userId] : [], withheld: row ? [] : [{ userId: absent.userId, reason: "not_created" }] };
}

// ── a stored message told again, because its sender repeated it ────────

type MemberSince = { user_id: unknown; joined_at?: unknown; visible_from_at?: unknown };

/** Members whose place in the chat began after the message: its first telling could not reach them, and they may not see it (the rule of the safety re-drive). */
function cameAfter(roster: readonly MemberSince[], postedAt: string): Set<string> {
  const posted = Date.parse(postedAt);
  return new Set(roster.filter((r) => [r.joined_at, r.visible_from_at].some((at) => typeof at === "string" && Date.parse(at) > posted)).map((r) => String(r.user_id ?? "")));
}

/** One telling reads the members, the blocks, the safety rows and the choices. A repetition is not counted by the burst limit, so this is its limit. */
export const TELL_AGAIN_AFTER_MS = 60_000;
/** Message id -> when a repetition last told it, the oldest first. In this process only. */
const toldAgain = new Map<string, number>();

/**
 * For the repetition of a message that is stored already: the server can have
 * stopped before anybody was told of the first one. Whoever has a notification
 * for it gets no second one. At most one telling a minute for each message, except
 * that one which could not find out whom to tell does not count once it has ended.
 */
export async function notifyRepeatedMessage(
  sc: SupabaseClient, input: MessageNotifyInput & { postedAt: string }, opts: { deps?: MessageNotifyDeps; log?: MessageNotifyLog } = {},
): Promise<MessageNotifyOutcome> {
  const { messageId, nowMs } = input;
  const last = toldAgain.get(messageId);
  if (last !== undefined && nowMs - last < TELL_AGAIN_AFTER_MS) return { status: "skipped", reason: "told_a_moment_ago" };
  for (const [id, at] of toldAgain) { if (nowMs - at < TELL_AGAIN_AFTER_MS) break; toldAgain.delete(id); }
  toldAgain.delete(messageId);
  toldAgain.set(messageId, nowMs);
  const outcome = await notifyNewMessage(sc, input, opts);
  if (outcome.status === "refused") toldAgain.delete(messageId);
  return outcome;
}
