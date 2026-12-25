/**
 * What a trip that is over gives its people: the completion stamps, the credit for taking part, and the question
 * "How was the trip?".
 *
 * They used to have one trigger, the PATCH of a trip whose stored status became `completed`, and any edit after the
 * last day did that. Since such an edit no longer ends the trip (statusAfterEdit, domain/trips/invariants/tripStatus.ts)
 * a trip that simply ran to its last day gave nothing to anybody. Now the end by the dates gives them:
 * `runTripEndAwards`, once an hour, called by server/trips/projectionWorkers/tripReminderScheduler.ts. It stores no
 * status and ends no location share. The PATCH keeps working and calls the same functions.
 *
 * NOTHING IS GIVEN TWICE, not by a second run, a second server or the PATCH beside the run:
 *   stamps    stamp_award_events.idempotency_key is unique for (person, stamp, trip), without a time limit
 *   credit    passport_contribution_events_dedup_idx is unique for (person, event, trip), without a time limit
 *   question  one notice for each causal event `TRIP:<id>@completed`. The guarded insert refuses a second one for ONE DAY
 *             only (CAUSAL_DEDUP_WINDOW_MS); that is enough for two writers at the same moment. For later runs the notices
 *             are read here without a time limit, and who has one is not asked again.
 * A failed read gives nothing and is tried again at the next run.
 *
 * Who took part: the accepted owner and members, never somebody who is only invited, has left or was removed. Stamps need
 * a check-in on the trip as before (tripCompletionPresence.ts); the credit and the question do not, also as before. A trip
 * that was written down after its last day gives no credit.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { sendTripPush } from "../../domain/trips/policies/tripPush.js";
import { todayInTimezone } from "../../domain/trips/invariants/tripStatus.js";
import { localClock } from "../../domain/trips/services/TripOperationalPhase.js";
import { NotificationService } from "../notifications/NotificationService.js"; import { noticeLocales, type LocalText } from "../notifications/noticeLanguage.js"; import { SOURCE_LOCALE, tr } from "../../i18n/index.js";
import { tripStatusEventId } from "../notifications/causalEvents.js";
import { recordContributionIfEnabled } from "./PassportContributionService.js";

const log = rootLogger.child({ service: "tripEndAwards" });

export interface EndedTrip {
  id: string;
  title?: string | null;
  destination_city?: string | null;
  created_at?: string | null;
  end_date?: string | null;
  timezone?: string | null;
}

/**
 * Written down when its last day was over already, by the trip's own zone: that says nothing about who travelled
 * together, and anybody can write down as many as they like. The question may still be asked.
 */
const writtenDownAfterwards = (trip: EndedTrip): boolean =>
  !!trip.created_at && !!trip.end_date && todayInTimezone(trip.timezone, new Date(trip.created_at)) > trip.end_date.slice(0, 10);

/**
 * The credit and the question. `actorId` is who ended the trip by hand; nobody did when the dates ended it.
 * True when everybody has both; false when something could not be read or written and is worth another try.
 */
export async function creditAndAskAfterTrip(sc: SupabaseClient, trip: EndedTrip, actorId?: string): Promise<boolean> {
  const eventId = tripStatusEventId(trip.id, "completed"); // census-telegraph T397: the trip's completion, whoever reports it
  if (!eventId) return false;
  const members = await sc.from("trip_members").select("user_id").eq("trip_id", trip.id)
    .in("role", ["owner", "member"]).eq("status", "accepted");
  if (members.error || !Array.isArray(members.data)) {
    log.warn({ err: members.error, tripId: trip.id }, "trip end: the members could not be read; nobody is credited or asked");
    return false;
  }
  const memberIds = [...new Set((members.data as Array<{ user_id: string }>).map((m) => m.user_id))];
  if (memberIds.length === 0) return true;

  const [asked, credited] = await Promise.all([
    sc.from("notifications").select("user_id").eq("metadata->>causal_event_id", eventId).in("user_id", memberIds),
    sc.from("passport_contribution_events").select("user_id").eq("event_type", "trip_crew_participation").eq("source_id", trip.id).in("user_id", memberIds),
  ]);
  if (asked.error || !Array.isArray(asked.data) || credited.error || !Array.isArray(credited.data)) {
    log.warn({ err: asked.error ?? credited.error, tripId: trip.id }, "trip end: who was already credited or asked could not be read; nobody is credited or asked");
    return false;
  }
  const without = (rows: unknown[]) => {
    const has = new Set((rows as Array<{ user_id: string }>).map((r) => r.user_id));
    return memberIds.filter((id) => !has.has(id));
  };

  // §20 ledger (TABLE 21): a trip that is over is the verified moment for `trip_crew_participation`, a positive event
  // that adds to the contributor level.
  const credits = await Promise.all((writtenDownAfterwards(trip) ? [] : without(credited.data)).map(async (uid) => {
    return recordContributionIfEnabled(sc, {
      userId: uid,
      eventType: "trip_crew_participation",
      sourceType: "trips",
      sourceId: trip.id,
      verificationLevel: "crew",
      metadata: { city: trip.destination_city ?? null, category: "trip" },
    });
  }));

  // Through NotificationService, so that the privacy guard and the dedupe run. NotificationRouter.route() is not called:
  // the push goes through sendTripPush, and only to people whose notice was written (T397).
  const tripTitle = trip.title ?? tr(SOURCE_LOCALE, "tripNotices.yourTrip"); // in the data only, which no screen shows
  const title: LocalText = (l) => tr(l, "tripNotices.reviewTitle");
  const body: LocalText = (l) => tr(l, "tripNotices.reviewBody", { trip: trip.title ?? tr(l, "tripNotices.yourTrip") });
  const notices = new NotificationService(sc), toAsk = without(asked.data), locales = await noticeLocales(sc, toAsk);
  const told: string[] = [];
  let everybodyAsked = true;
  for (const uid of toAsk) {
    const made = await notices.createDetailed({
      userId: uid, locale: locales.get(uid),
      actorId,
      eventType: "trip.review_prompt",
      category: "trips",
      title,
      body,
      sourceType: "trips",
      sourceId: trip.id,
      tripId: trip.id,
      causalEventId: eventId,
      actionUrl: `/review/trip/${trip.id}`,
      metadata: { entityType: "trip", entityId: trip.id, entityName: tripTitle },
    }).catch(() => ({ row: null, refusal: "insert_failed" as const }));
    if (made.row) told.push(uid);
    else if (made.refusal !== "privacy_blocked") everybodyAsked = false; // the next run reads again who has the notice
  }
  if (told.length > 0) {
    // Push tokens live on profiles.expo_push_token (notification_devices is empty)
    const { data: devices, error: devicesErr } = await sc.from("profiles").select("id, expo_push_token").in("id", told);
    if (devicesErr) log.warn({ err: devicesErr, tripId: trip.id }, "trip end: push addresses unreadable; the question is in the app only");
    const recipients = ((devices ?? []) as Array<{ id: string; expo_push_token: string | null }>).map((d) => ({ userId: d.id, tokens: [d.expo_push_token], locale: locales.get(d.id) }));
    if (recipients.length > 0) {
      await sendTripPush(sc, recipients, { title, body, data: { type: "review_prompt", entityType: "trip", entityId: trip.id, entityName: tripTitle } })
        .catch((err: unknown) => log.warn({ err, tripId: trip.id }, "trip end: the push for the question failed; the question is in the app"));
    }
  }
  return everybodyAsked && credits.every(Boolean);
}

const HOUR_MS = 60 * 60 * 1000;
/** A trip that ended longer ago than this gets nothing from the run: switching it on asks nobody about old trips. Longer than the longest standstill of the server so far (54 hours, 2026-09-30). */
export const TRIP_END_LOOK_BACK_MS = 72 * HOUR_MS;
/** A trip is served only while its own clock shows 09:00 to 21:59, however late it is served: a stamp may send a push, and many people have set no quiet hours. The look-back holds three such days. */
export const TRIP_END_DAY_HOURS = { from: 9, to: 22 } as const;
/** Trips handled in one run. The rest wait for the next run. */
export const TRIP_END_MAX_PER_RUN = 200;
const PAGE = 500;

/**
 * How often this process has tried each trip of the look-back, by id and last day; DONE when it has everything. Trips
 * tried less often go first, so that some that fail every time cannot keep the others out. Not needed for correctness.
 */
let tries = new Map<string, number>();
const DONE = Infinity;
/** @internal Tests: what a restart does. */
export function _forgetSettledTrips(): void { tries = new Map(); }

interface TripRow extends EndedTrip {
  owner_id: string | null;
  end_date: string;
  timezone: string | null;
}

/** One run: every trip whose last day, in the trip's own zone (UTC when none is stored), ended within the look-back and where it is day now. */
export async function runTripEndAwards(sc: SupabaseClient | null, now: Date): Promise<void> {
  if (!sc) return;
  const nowMs = now.getTime();
  // Stored dates are calendar days, so the read takes a day or two more than the look-back; the zone decides below.
  const from = new Date(nowMs - TRIP_END_LOOK_BACK_MS - 48 * HOUR_MS).toISOString().slice(0, 10);
  const ended: TripRow[] = [];
  for (let after = ""; ;) {
    let page = sc.from("trips")
      .select("id, owner_id, title, destination_city, destination_country, start_date, end_date, status, timezone, created_at")
      .gte("end_date", from).lte("end_date", now.toISOString().slice(0, 10))
      .in("status", ["planning", "upcoming", "active", "completed"]);
    if (after) page = page.gt("id", after);
    const { data, error } = await page.order("id", { ascending: true }).limit(PAGE);
    if (error || !Array.isArray(data)) {
      log.warn({ err: error }, "trip end: the trips could not be read; nothing is given in this run");
      return;
    }
    ended.push(...(data as unknown as TripRow[]));
    if (data.length < PAGE) break;
    after = (data[data.length - 1] as { id: string }).id;
  }
  const overAt = (t: TripRow, ms: number) => todayInTimezone(t.timezone, new Date(ms)) > t.end_date.slice(0, 10);
  const due = ended.filter((t) => overAt(t, nowMs) && !overAt(t, nowMs - TRIP_END_LOOK_BACK_MS));
  const isDay = (t: TripRow) => { const { hour } = localClock(now, t.timezone); return hour >= TRIP_END_DAY_HOURS.from && hour < TRIP_END_DAY_HOURS.to; };
  const keyOf = (t: TripRow) => `${t.id}|${t.end_date}`;
  const triesOf = (t: TripRow) => tries.get(keyOf(t)) ?? 0;
  tries = new Map(due.map((t) => [keyOf(t), triesOf(t)]));

  const open = due.filter((t) => triesOf(t) !== DONE && isDay(t))
    .sort((a, b) => triesOf(a) - triesOf(b) || a.end_date.localeCompare(b.end_date)).slice(0, TRIP_END_MAX_PER_RUN);
  if (open.length === 0) return;
  const { awardTripCompletionStamps } = await import("../../routes/trips.js");
  for (const trip of open) {
    tries.set(keyOf(trip), triesOf(trip) + 1);
    try {
      const askedAll = await creditAndAskAfterTrip(sc, trip);
      const stampsDone = await awardTripCompletionStamps(sc, trip.id, trip.owner_id, trip, log);
      if (askedAll && stampsDone) tries.set(keyOf(trip), DONE);
    } catch (err) {
      log.warn({ err, tripId: trip.id }, "trip end: failed for one trip; it is tried again at the next run");
    }
  }
}
