/**
 * What the two people of a Buddy booking are told when it has ended, 15 minutes
 * later and the same for every ending.
 *
 * WHY LATER. A notice that arrives in the second somebody leaves tells the other
 * person, who may still stand next to them, that a button was pressed. So the
 * ending itself sends nothing. The database writes a row in `rab_ending_notices`
 * in the transaction that ends the booking (4406, trigger rab_queue_ending_notice),
 * whichever route or sweep ended it, and this loop sends from the row when it is
 * 15 minutes old. The row does not say how the session ended, so nothing here can
 * treat one ending differently from another.
 *
 * WHAT WAITS. The notice and its push, the message and the card in the booking's
 * chat, the notices about stamps, and the archiving of the chat.
 *
 * WHAT DOES NOT. The booking's status, its event and the Buddy's counter change at
 * once, as they always did, after every ending alike. The answer to the person who
 * pressed the button, the alert to the administrators and Safe Return do not pass
 * through here at all.
 *
 * ONCE. A row is leased to one server for two minutes and deleted when everything
 * in it has been done. Every message and notice has an id made from the row, so a
 * server that stopped half-way, or two servers at once, cannot send one twice.
 * The push itself is claimed once by NotificationDispatch.
 *
 * THE NOTICES DO NOT WAIT FOR THE CHAT. They go first, and the row remembers that
 * they went (`told`). What is left, the chat or a notice, is tried again without the
 * other, after 2, 4, 8 … minutes and at last every 6 hours. A chat that no longer
 * exists is no chat. A row that failed three times is counted on the health page
 * (routes/health.ts), as a number and nothing else, until it is handled.
 *
 * STILL TRUE. The booking is read again at that moment. One that is in dispute or
 * was taken back sends nothing. One the traveller has confirmed meanwhile does not
 * ask for a confirmation; the confirmation has a row of its own. A person whose
 * account is deleted, deactivated or restricted is told nothing.
 *
 * A BLOCK between the two changes nothing here, on purpose. The notice names
 * nobody, and the traveller needs it to raise a dispute. And a Buddy who did not
 * get the usual notice would learn from its absence that they had been blocked
 * right after the session.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { NotificationService } from "../services/notifications/NotificationService.js"; import { noticeLocales } from "../services/notifications/noticeLanguage.js"; import type { ServerLocale } from "../i18n/index.js";
import { resolveGateAccountRestriction } from "./accountStateGate.js";
import { logger as rootLogger } from "./logger.js";
import { getServiceClient } from "./supabase.js";

import { claimCancellations, finishCancellation, stuckCancellations, type CancellationClaim } from "../services/payments/bookingPayments/reviewedCancellation.js";

const logger = rootLogger.child({ service: "RentBuddyEndingNotices" });

/** How often a server looks for rows that are due. The same wait for every ending. */
export const ENDING_NOTICE_POLL_MS = 5_000;
const MAX_PAGES = 10;
/** Below the two-minute lease, so a delivery that hangs is given up before another server may start it. */
const ATTEMPT_LIMIT_MS = 60_000;

const PENDING = "completed_pending_traveler_confirmation";

interface Due { id: string; booking_id: string; ended_status: string; from_session: boolean; lease: string; told: boolean; attempts: number }
interface Booking {
  id: string; status: string; traveler_id: string; buddy_id: string; telegraph_thread_id: string | null;
  stay_connected_traveler: boolean | null; stay_connected_buddy: boolean | null;
}

/** A fixed id in the shape of a (version 8) uuid: the same row gives the same message and the same notice. */
export function idOf(row: Pick<Due, "id">, what: string): string {
  const h = createHash("sha256").update(`rab_ending|${row.id}|${what}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function read<T>(what: string, query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw Object.assign(new Error(`${what} could not be read`), { cause: error });
  return data as T;
}

/** May this person be told anything? Throws when that cannot be read, so that the row is tried again. */
export async function reachable(db: SupabaseClient, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const account = await resolveGateAccountRestriction(db, userId, new Date(), "current");
  if (account.state !== "ok") throw new Error("the account state could not be read");
  return account.restriction.kind === "none" && account.accountStatus === "active" ? userId : null;
}

export async function stored(db: SupabaseClient, table: "messages" | "notifications", id: string): Promise<boolean> {
  const found = table === "messages"
    ? await read<unknown[]>("a message", db.from("messages").select("id").eq("id", id))
    : await read<unknown[]>("a notice", db.from("notifications").select("id").eq("id", id));
  return found.length > 0;
}

async function tell(db: SupabaseClient, row: Due, userId: string | null, eventType: string, sourceType: string, params: Record<string, string>, locales: ReadonlyMap<string, ServerLocale>): Promise<void> {
  if (!userId) return;
  const idempotentId = idOf(row, `${eventType}|${userId}`);
  const made = await new NotificationService(db).createDetailed({
    idempotentId, userId, eventType, sourceType, sourceId: row.booking_id, params, locale: locales.get(userId),
  }, "send");
  if (made.row) {
    if (made.dispatchQueued) await dispatchStoredNotice(db, made.row, {});
    else await new NotificationRouter(db).route(made.row); // an adapter without the guarded writer
  } else if (made.refusal === "insert_failed" && !await stored(db, "notifications", idempotentId)) {
    throw new Error("a notice was not stored");
  }
}

interface ChatPart { sender: string | null; subtype: string; text: string; card: string | null; archive: boolean }

/** The message in the booking's chat, and the card after it. `sender` is the person it has always been sent for. */
async function writeInChat(db: SupabaseClient, row: Pick<Due, "id">, booking: Booking, { sender, subtype, text, card: cardStatus }: ChatPart): Promise<void> {
  if (!booking.telegraph_thread_id || !sender) return;
  const { emitBookingCard, emitBookingMilestone } = await import("../routes/rentABuddy.js");
  const message = idOf(row, "message"), card = idOf(row, "card");
  if (!await stored(db, "messages", message)) {
    await emitBookingMilestone(db, booking.id, sender, subtype, text, message);
    if (!await stored(db, "messages", message)) throw new Error("the chat message was not stored");
  }
  if (cardStatus && !await stored(db, "messages", card)) {
    await emitBookingCard(db, booking.id, sender, cardStatus, card);
    if (!await stored(db, "messages", card)) throw new Error("the booking card was not stored");
  }
}

async function archive(db: SupabaseClient, booking: Booking): Promise<void> {
  if (!booking.telegraph_thread_id || (booking.stay_connected_traveler && booking.stay_connected_buddy)) return;
  const { error } = await db.from("message_thread_members").update({ archived_at: new Date().toISOString() })
    .eq("thread_id", booking.telegraph_thread_id).is("archived_at", null);
  if (error) throw Object.assign(new Error("the chat was not archived"), { cause: error });
}

/** What one row asks for: the notices, and what goes into the chat. Nothing is sent here. */
async function plan(db: SupabaseClient, row: Due, booking: Booking): Promise<{ notices: Array<() => Promise<void>>; chat: ChatPart | null }> {
  const profile = await read<{ user_id: string | null } | null>("the Buddy", db.from("rent_buddy_profiles")
    .select("user_id").eq("id", booking.buddy_id).maybeSingle());
  const [traveler, buddy] = await Promise.all([reachable(db, booking.traveler_id), reachable(db, profile?.user_id ?? null)]), locales = await noticeLocales(db, [traveler ?? "", buddy ?? ""]);
  const about = (userId: string | null, eventType: string) => () => tell(db, row, userId, eventType, "booking", { bookingId: booking.id }, locales);

  if (!row.from_session) {
    if (booking.status !== "completed") return { notices: [], chat: null };
    const confirmed = await read<unknown[]>("the booking's events", db.from("buddy_booking_events").select("id")
      .eq("booking_id", booking.id).eq("event", "traveler_confirmed").limit(1));
    if (confirmed.length > 0) {
      return {
        notices: [about(buddy, "rent_buddy.booking_completed")],
        chat: { sender: traveler, subtype: "rent_buddy_completed", text: "Confirmed — booking complete! Thank you for using Rent a Buddy.", card: null, archive: true },
      };
    }
    // The time to confirm ran out (lib/rentBuddyRequestSweeper.ts): both are told.
    return { notices: [about(traveler, "rent_buddy.booking_completed"), about(buddy, "rent_buddy.booking_completed")], chat: null };
  }

  const notices: Array<() => Promise<void>> = [];
  let chat: ChatPart | null = null;
  if (booking.status === row.ended_status) {
    if (row.ended_status === PENDING) {
      notices.push(about(traveler, "rent_buddy.booking_pending_confirmation"));
      // The 24 hours run from the end of the session, not from this message.
      chat = { sender: buddy, subtype: "rent_buddy_pending_confirmation", card: PENDING, archive: false,
        text: "Session finished! Traveler has 24h from the end of the session to review or raise a dispute." };
    } else {
      notices.push(about(buddy, "rent_buddy.booking_completed"));
      chat = { sender: traveler, subtype: "rent_buddy_completed", text: "Booking completed — hope you had a great time!", card: "completed", archive: true };
    }
  }
  const stamps = await read<Array<{ user_id: string; stamp_definitions: { slug: string } | null }>>("the stamps", db.from("user_stamps")
    .select("user_id, stamp_definitions(slug)").eq("source_type", "rent_buddy").eq("source_id", booking.id).eq("is_revoked", false));
  for (const person of [traveler, buddy]) {
    const slugs = stamps.filter((s) => s.user_id === person).map((s) => s.stamp_definitions?.slug ?? "").filter(Boolean).sort();
    if (slugs.length === 0) continue;
    notices.push(() => tell(db, row, person, "passport.stamp_earned", "rent_buddy", person === traveler
      ? { achievement: "rent_a_buddy" } : { stamps: slugs.join(","), count: String(slugs.length) }, locales));
  }
  return { notices, chat };
}

/** Everything one row asks for. Throws when something could not be done: the row stays, and only that is tried again. */
async function deliver(db: SupabaseClient, row: Due): Promise<void> {
  const booking = await read<Booking | null>("the booking", db.from("rent_buddy_bookings")
    .select("id, status, traveler_id, buddy_id, telegraph_thread_id, stay_connected_traveler, stay_connected_buddy")
    .eq("id", row.booking_id).maybeSingle());
  // In dispute, cancelled, or gone: what we were going to say is no longer true.
  if (!booking || (booking.status !== "completed" && booking.status !== PENDING)) return;
  const { notices, chat } = await plan(db, row, booking);

  let failure: unknown;
  if (!row.told) {
    for (const send of notices) await send().catch((err: unknown) => { failure ??= err; });
    if (!failure) {
      const { error } = await db.from("rab_ending_notices").update({ told: true }).eq("id", row.id).eq("lease", row.lease);
      if (error) failure = Object.assign(new Error("it was not recorded that the notices are out"), { cause: error });
    }
  }
  if (chat && booking.telegraph_thread_id) {
    try {
      const there = await read<unknown[]>("the chat", db.from("message_threads").select("id").eq("id", booking.telegraph_thread_id));
      if (there.length > 0) {
        await writeInChat(db, row, booking, chat);
        // Last of all, so that a later attempt does not file the chat away a second time.
        if (chat.archive && !failure) await archive(db, booking);
      }
    } catch (err) { failure ??= err; }
  }
  if (failure) throw failure;
}

async function within(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ATTEMPT_LIMIT_MS} ms`)), ATTEMPT_LIMIT_MS);
    })]);
  } finally { clearTimeout(timer); }
}

export interface EndingNoticePass { handled: number; failed: number }

/** One look at what is due. A row that fails is tried again later, each time after a longer wait, and never holds up the others. */
export async function sendDueEndingNotices(db: SupabaseClient): Promise<EndingNoticePass> {
  const pass: EndingNoticePass = { handled: 0, failed: 0 };
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const due = (await read<Due[] | null>("the endings that are due", db.rpc("rab_claim_ending_notices"))) ?? [];
    await Promise.all(due.map(async (row) => {
      try {
        await within(deliver(db, row));
        const { error } = await db.from("rab_ending_notices").delete().eq("id", row.id).eq("lease", row.lease);
        if (error) throw Object.assign(new Error("a handled row was not removed"), { cause: error });
        pass.handled += 1;
      } catch (err) {
        pass.failed += 1;
        logger.error({ err, bookingId: row.booking_id, attempt: row.attempts }, "what follows the end of a booking was NOT all done — it is tried again, at the latest in six hours");
      }
    }));
    if (due.length === 0) break;
  }
  return pass;
}

// ── Scheduler ─────────────────────────────────────────────────────────────────

/** This many failed attempts are no passing trouble any more: 2 + 4 minutes have gone by. */
const STUCK_AFTER = 3;
const status = { lastRunAt: null as string | null, consecutiveFailures: 0, /** Rows that keep failing, counted once a minute. */ stuck: 0 };
let looks = 0;
export function getEndingNoticeStatus(): Readonly<typeof status> { return { ...status }; }

// Reviewed pre-start cancellations have their own immediate queue. Never
// apply the fifteen-minute session-ending delay or archive a cancelled chat.
async function deliverCancellation(db: SupabaseClient, row: CancellationClaim) {
  const booking = await read<Booking | null>("cancelled booking", db.from("rent_buddy_bookings")
    .select("id,status,traveler_id,buddy_id,telegraph_thread_id").eq("id", row.booking_id).maybeSingle());
  if (!booking || booking.status !== "cancelled_by_traveler") return;
  const profile = await read<{user_id: string} | null>("the Buddy", db.from("rent_buddy_profiles")
    .select("user_id").eq("id", booking.buddy_id).maybeSingle());
  if (!profile) throw new Error("Missing Buddy for cancellation");
  const userId = await reachable(db, profile.user_id);
  if (userId) {
    const idempotentId = idOf(row, "traveler-cancelled");
    const made = await new NotificationService(db).createDetailed({
      userId, idempotentId, eventType: "rent_buddy.booking_cancelled_by_traveler",
      sourceType: "booking", sourceId: booking.id, params: { bookingId: booking.id },
    }, "send");
    if (made.row) {
      if (made.dispatchQueued) await dispatchStoredNotice(db, made.row, {});
      else await new NotificationRouter(db).route(made.row);
    } else if (made.refusal !== "privacy_blocked" && !await stored(db, "notifications", idempotentId)) {
      throw new Error("Cancellation notice not confirmed");
    }
  }
  if (booking.telegraph_thread_id) {
    const sender = await reachable(db, booking.traveler_id);
    await writeInChat(db, row, booking, { sender, subtype: "rent_buddy_cancelled", text: "Booking cancelled.", card: "cancelled", archive: false });
  }
}

export async function sendDueCancellations(db: SupabaseClient, booking: string | null = null): Promise<number> {
  const rows = await claimCancellations(db, booking);
  const results = await Promise.allSettled(rows.map(async row => {
    try {
      await within(deliverCancellation(db, row));
      await finishCancellation(db, row);
    } catch (err) {
      logger.error({ err, bookingId: row.booking_id, attempt: row.attempts }, "Cancellation notice will retry");
      throw err;
    }
  }));
  return results.filter(result => result.status === "rejected").length;
}

export async function tickOnce(): Promise<void> {
  const db = getServiceClient();
  if (!db) return; // no service client yet: try again at the next look
  try {
    const [pass, failed] = await Promise.all([sendDueEndingNotices(db), sendDueCancellations(db).catch(err => {
      logger.error({ err }, "Cancellation notices will retry");
      return 1;
    })]);
    pass.failed += failed;
    if (pass.failed > 0 || looks++ % 12 === 0) {
      // A pass that finds nothing due says nothing about the rows that wait for their next attempt.
      const { count, error } = await db.from("rab_ending_notices").select("id", { count: "exact", head: true }).gte("attempts", STUCK_AFTER);
      if (error || count == null) throw Object.assign(new Error("the endings that keep failing could not be counted"), { cause: error });
      // Keep the confirmed ending count visible even when the other queue is unreadable.
      status.stuck = count;
      status.stuck = count + await stuckCancellations(db, STUCK_AFTER);
    }
    status.lastRunAt = new Date().toISOString();
    status.consecutiveFailures = pass.failed > 0 ? status.consecutiveFailures + 1 : 0;
  } catch (err) {
    status.consecutiveFailures += 1;
    // The first failure and then one line a minute, not one every five seconds.
    if (status.consecutiveFailures % 12 === 1) logger.error({ err, failures: status.consecutiveFailures }, "the endings that are due could not be read — nothing is sent about them until they can");
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0; // which loop is current: a stop() and start() during a pass must not leave two loops

export function startEndingNoticeScheduler(): void {
  if (timer !== null) return;
  const mine = ++generation;
  timer = setTimeout(function tick() {
    void tickOnce().finally(() => {
      if (timer !== null && mine === generation) { timer = setTimeout(tick, ENDING_NOTICE_POLL_MS); timer.unref?.(); }
    });
  }, ENDING_NOTICE_POLL_MS);
  timer.unref?.();
}

export function stopEndingNoticeScheduler(): void {
  generation += 1;
  if (timer !== null) { clearTimeout(timer); timer = null; }
}
