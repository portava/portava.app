/**
 * "Safe Return check-in" of the checkout: the traveller is asked, when the
 * session is over, whether they are all right.
 *
 * THE CHOICE travels with POST /rent-a-buddy/bookings as `safeReturnEnabled`, can be
 * changed while the reminder can come (PUT …/safety/safe-return), and is kept in
 * `rent_buddy_emergency_contacts_snapshot` (0134), one row of the traveller for the
 * booking. It is not on the booking itself: the Buddy can read that, and what a person
 * does for their safety is not told to the other one. The Buddy's own row, which /start
 * writes, counts for nothing here.
 *
 * THE REMINDER is sent by the minute loop of safeReturnScheduler.ts, once for a
 * session. It asks and nothing else: it starts no Safe Return timer and tells nobody.
 *
 * WHEN. At the end of the session as booked: its start and its length, with time
 * that was added. A session that is ended before that is asked about 15 minutes
 * after its end and not at once, for the reason in rentBuddyEndingNotices.ts: the
 * two can still stand next to each other. When nobody pressed Start, the booked
 * start counts, where it is known.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { UPCOMING_STATUSES, isOneOf } from "./rentBuddyBookingStatus.js";
import { idOf, reachable, stored } from "./rentBuddyEndingNotices.js";
import { sessionOverAt, withOrBefore4202 } from "./rentBuddySessionNow.js";
import { logger as rootLogger } from "./logger.js";
import { getServiceClient } from "./supabase.js";

const logger = rootLogger.child({ service: "RentBuddySafeReturn" });
const CHOICES = "rent_buddy_emergency_contacts_snapshot";
const REMINDER = "safe_return.reminder";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** Older than this it is not sent any more: nobody is helped by a question about yesterday. */
const TOO_LATE_MS = 4 * HOUR;
/** Bookings read at a time. PostgREST cuts a long answer without a word. */
const PAGE = 100;

type Row = Record<string, any>;
type Log = { error?: (why: object, message: string) => void } | undefined;

async function must(what: string, query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw Object.assign(new Error(`${what}: no answer from the database`), { cause: error });
  return data as Row[];
}

async function keep(db: SupabaseClient, bookingId: string, travelerId: string, on: boolean): Promise<void> {
  const mine = await must("reading the choice", db.from(CHOICES).select("id, safe_return_enabled").eq("booking_id", bookingId).eq("user_id", travelerId));
  if (mine.length === 0) {
    if (!on) return; // no row is "off"
    const made = await must("storing the choice", db.from(CHOICES).insert({ booking_id: bookingId, user_id: travelerId, safe_return_enabled: true }).select("id"));
    if (made.length === 0) throw new Error("the choice was not stored");
  } else if (mine.some((row) => row.safe_return_enabled !== on)) {
    const changed = await must("changing the choice", db.from(CHOICES).update({ safe_return_enabled: on }).eq("booking_id", bookingId).eq("user_id", travelerId).select("id"));
    if (changed.length === 0) throw new Error("the choice was not changed");
  }
}

/**
 * Keeps what the traveller chose at the checkout, and says whether it is stored.
 * The booking is there already and stays: the app tells the person when it is not.
 * A request that is sent again after a lost reply comes here again, and its last
 * word counts. An older app sends nothing, and gets nothing back about it.
 */
export async function keepSafeReturnChoice(
  db: SupabaseClient, log: Log, bookingId: string | undefined, travelerId: string, chosen: unknown,
): Promise<{ safeReturnStored?: boolean }> {
  if (typeof chosen !== "boolean" || !bookingId) return {};
  for (let attempt = 1; ; attempt += 1) {
    try {
      await keep(db, bookingId, travelerId, chosen);
      return { safeReturnStored: true };
    } catch (err) {
      if (attempt < 2) continue;
      log?.error?.({ err, bookingId }, "the Safe Return check-in chosen at the checkout was NOT stored — the traveller is told");
      return { safeReturnStored: false };
    }
  }
}

/** What is stored now, for the traveller alone. Nothing at all when it cannot be read: "off" would be a guess. */
export async function readSafeReturnChoice(db: SupabaseClient, log: Log, bookingId: string, travelerId: string): Promise<{ safeReturnCheckIn?: boolean }> {
  try {
    const mine = await must("reading the choice", db.from(CHOICES).select("safe_return_enabled").eq("booking_id", bookingId).eq("user_id", travelerId));
    return { safeReturnCheckIn: mine.some((row) => row.safe_return_enabled === true) };
  } catch (err) {
    log?.error?.({ err, bookingId }, "the Safe Return check-in of a booking could not be read — the traveller is not told whether it is on");
    return {};
  }
}

/** In one of these a session took place or still can, so the reminder looks at it. */
const LOOKED_AT = [...UPCOMING_STATUSES, "in_progress", "disputed", "no_show_pending", "completed_pending_traveler_confirmation", "completed"];
/** The reminder can still come. After an early end that is so for 15 minutes more, and hours after the end it is not, also when nobody pressed End. */
export const canStillRemind = (b: Row, nowMs = Date.now()): boolean => isOneOf(LOOKED_AT, b.status) && !(nowMs - sessionOverAt(b) >= TOO_LATE_MS);

/**
 * Whether the choice may be changed to this. Never to an "on" that no reminder would
 * follow. "Off" is possible while one can come, and always before the end was pressed:
 * time can still be added.
 */
export const mayChangeTo = (on: boolean, b: Row, nowMs = Date.now()): boolean =>
  canStillRemind(b, nowMs) || (!on && isOneOf([...UPCOMING_STATUSES, "in_progress"], b.status));

const COLUMNS = "id, status, traveler_id, booking_date, start_time, duration_h, city, started_at, completed_at, updated_at";
const WITH_4202 = `${COLUMNS}, rab_starts_at, rab_zone`;

/** The bookings of one kind, page by page. */
async function* pages(db: SupabaseClient, narrow: (query: any) => any): AsyncGenerator<Row[]> {
  for (let after: string | null = null; ;) {
    const page: Row[] = await withOrBefore4202(async (all) => {
      const query = narrow(all ? db.from("rent_buddy_bookings").select(WITH_4202) : db.from("rent_buddy_bookings").select(COLUMNS));
      const { data, error } = await (after ? query.gt("id", after) : query).order("id").limit(PAGE);
      if (error || !Array.isArray(data)) throw error ?? new Error("the bookings: no answer from the database");
      return data as Row[];
    });
    if (page.length > 0) yield page;
    if (page.length < PAGE) return;
    after = page[page.length - 1]!.id;
  }
}

/** A session that began after its booked time was over is asked about at its own end too, and so is time added after the question. */
const reminderId = (b: Row) => idOf({ id: `${b.id}|${b.started_at ? "session" : "booked"}|${b.duration_h}` }, `${REMINDER}|${b.traveler_id}`);

async function remind(db: SupabaseClient, b: Row): Promise<void> {
  const made = await new NotificationService(db).createDetailed({
    idempotentId: reminderId(b), userId: b.traveler_id, eventType: REMINDER, sourceType: "booking", sourceId: b.id, params: { bookingId: b.id },
    body: "Your time with your Buddy is over. Are you all right? Tap to open your booking.",
    actionUrl: `/rent-a-buddy/bookings/${b.id}`,
  }, "send");
  if (made.row) {
    if (made.dispatchQueued) await dispatchStoredNotice(db, made.row, {});
    else await new NotificationRouter(db).route(made.row); // an adapter without the guarded writer
  } else if (!await stored(db, "notifications", reminderId(b))) {
    throw new Error("the reminder was not stored");
  }
}

export interface ReminderPass { sent: number; failed: number }

/** One look at the sessions that are over. What fails is tried again a minute later, for as long as it makes sense. */
export async function remindOfEndedSessions(client: SupabaseClient | null = getServiceClient(), nowMs = Date.now()): Promise<ReminderPass> {
  const pass: ReminderPass = { sent: 0, failed: 0 };
  if (!client) return pass;
  const db = client;
  const day = (days: number) => new Date(nowMs + days * 24 * HOUR).toISOString().slice(0, 10);
  const ended = new Date(nowMs - TOO_LATE_MS - HOUR).toISOString(), begun = new Date(nowMs - 48 * HOUR).toISOString();
  const kinds: Array<(query: any) => any> = [
    (q) => q.in("status", ["in_progress", "disputed", "no_show_pending"]).gte("started_at", begun),
    (q) => q.in("status", ["completed_pending_traveler_confirmation", "completed"]).gte("completed_at", ended),
    (q) => q.in("status", ["confirmed", "scheduled"]).gte("booking_date", day(-2)).lte("booking_date", day(1)),
  ];
  for (const kind of kinds) {
    try {
      for await (const page of pages(db, kind)) {
        const due = page.filter((b) => { const late = nowMs - sessionOverAt(b); return late >= 0 && late < TOO_LATE_MS; });
        if (due.length === 0) continue;
        const choices = await must("the choices", db.from(CHOICES).select("booking_id, user_id").in("booking_id", due.map((b) => b.id)).eq("safe_return_enabled", true));
        const wanted = due.filter((b) => choices.some((c) => c.booking_id === b.id && c.user_id === b.traveler_id));
        if (wanted.length === 0) continue;
        const sent = new Set((await must("the reminders", db.from("notifications").select("id").in("id", wanted.map(reminderId)))).map((n) => n.id));
        for (const b of wanted.filter((w) => !sent.has(reminderId(w)))) {
          try {
            if (!await reachable(db, b.traveler_id)) continue;
            await remind(db, b);
            pass.sent += 1;
          } catch (err) {
            pass.failed += 1;
            logger.error({ err, bookingId: b.id }, "the Safe Return reminder of a Buddy session was NOT sent — it is tried again in a minute");
          }
        }
      }
    } catch (err) {
      pass.failed += 1;
      logger.error({ err }, "the Buddy sessions that are over could not be read — their Safe Return reminders wait");
    }
  }
  return pass;
}
