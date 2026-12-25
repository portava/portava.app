/**
 * Every notice is written in the language of the person who gets it.
 *
 * The senders here are the real ones, through the real NotificationService, router and push code; only the database
 * and the push provider are stand-ins. What is compared is what is stored and what reaches the phones.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeFakeClient, type FakeClient } from "./telegraphCertificationHarness.js";
import { en } from "../i18n/catalogs/en/index.js";
import { vi } from "../i18n/catalogs/vi/index.js"; import { ko } from "../i18n/catalogs/ko/index.js"; import { zh } from "../i18n/catalogs/zh/index.js"; import { es } from "../i18n/catalogs/es/index.js"; import { pt } from "../i18n/catalogs/pt/index.js"; import { fr } from "../i18n/catalogs/fr/index.js"; import { ja } from "../i18n/catalogs/ja/index.js"; import { th } from "../i18n/catalogs/th/index.js";
import { ar } from "../i18n/catalogs/ar/index.js";
import { SERVER_LOCALES, tr, type Catalog, type MessageKey, type PluralEntry, type ServerLocale } from "../i18n/index.js";
import { REDACTION_MARKS } from "../compass/CompassNotificationEngine.js";
import { _setTestFetch } from "../lib/push.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { runOnce as runTripReminders } from "../server/trips/projectionWorkers/tripReminderScheduler.js";
import { waitlistOfferWords } from "../lib/pushRetrySafety.js";
import { opportunityEventFor, type ActionUniverseDiff } from "../services/airport/LayoverEventReplanner.js";
import { changesOf } from "../services/airport/LayoverOpportunityNotifier.js"; import { tellOthersOfRemoval, wordsFor } from "../services/airport/LayoverFlightNotice.js"; import { rowToFlightSegment } from "../domain/trips/services/TripFlightSegments.js"; import { formatDate } from "../i18n/format.js";
import { RETURN_ESCALATION_LADDER } from "../services/airport/LayoverReturnEscalation.js";
import { databaseNoticeIn } from "../services/notifications/databaseNotices.js";
import { LANGUAGE_WAIT_MS, noticeDate, noticeList } from "../services/notifications/noticeLanguage.js";
import { NotificationDigestService } from "../services/notifications/NotificationDigestService.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { TEMPLATES } from "../services/notifications/NotificationTemplateService.js";
import { notifyMeetupInvited, notifyPostCommented } from "../services/notifications/socialActivityNotifier.js"; import { NotificationRouter } from "../services/notifications/NotificationRouter.js"; import { carryOutMatch } from "../services/moderation/returningAccounts.js";
import { creditAndAskAfterTrip } from "../services/passport/tripEndAwards.js";
import { notifySafetySignal } from "../services/telegraph/safetyNotifications.js";

const ALICE = "7a000000-0000-4000-8000-000000000001"; // acts; reads English
const BEN = "7a000000-0000-4000-8000-000000000002";   // reads English: no language is stored
const CHI = "7a000000-0000-4000-8000-000000000003";   // Vietnamese
const DALIA = "7a000000-0000-4000-8000-000000000004"; // Arabic
const THREAD = "7a000000-0000-4000-8000-0000000000d1";
const TRIP = "7a000000-0000-4000-8000-0000000000d2";
const token = (name: string) => `ExponentPushToken[${name}]`;
const PHONE = { [ALICE]: token("alice"), [BEN]: token("ben"), [CHI]: token("chi"), [DALIA]: token("dalia") } as const;
/** A name or title inside an Arabic sentence is set apart by two invisible marks. */
const set = (words: string) => `\u2068${words}\u2069`;

interface Phone { to: string; title: string; body: string }
let phones: Phone[] = [];
/** The provider: takes every message, or turns every request away for now. */
function provider(status = 200): void {
  phones = [];
  _setTestFetch((async (_url: string, init: { body: string }) => {
    const messages = JSON.parse(init.body) as Phone[];
    if (status !== 200) return new Response("{}", { status });
    phones.push(...messages.map(({ to, title, body }) => ({ to, title, body })));
    return new Response(JSON.stringify({ data: messages.map((_, i) => ({ status: "ok", id: `t${i}` })) }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch);
}
afterEach(() => _setTestFetch(null));

const reads = (default_language: string | null, id: string, handle: string) => ({ id, handle, display_name: handle, expo_push_token: PHONE[id as keyof typeof PHONE], default_language });
function world(more: Record<string, any[]> = {}): FakeClient {
  return makeFakeClient({
    feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
    profiles: [reads("en", ALICE, "alice"), reads(null, BEN, "ben"), reads("vi", CHI, "chi"), reads("ar", DALIA, "dalia")],
    notification_preferences: [ALICE, BEN, CHI, DALIA].map((user_id) => ({ user_id, push_enabled: true, in_app_enabled: true, digests_enabled: true, quiet_hours_enabled: false })),
    message_thread_members: [ALICE, BEN, CHI, DALIA].map((user_id) => ({ thread_id: THREAD, user_id, left_at: null })),
    trip_members: [ALICE, BEN, CHI, DALIA].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    ...more,
  }, { columnDefaults: { notifications: { created_at: new Date().toISOString() } } });
}
/** How often the languages were asked for. */
const languageReads = (db: FakeClient) => db._observed.selects.filter((s) => s.sel.includes("default_language")).length;
/** The same database, in which only the languages cannot be read. */
function languagesFail(db: FakeClient, how: () => unknown): FakeClient {
  return new Proxy(db, { get: (d, key) => key !== "from" ? d[key as keyof FakeClient] : (table: string) => new Proxy(d.from(table), {
    get: (query, method) => method !== "select" ? query[method] : (columns: string, options: unknown) =>
      table === "profiles" && columns.includes("default_language") ? { in: how } : query.select(columns, options),
  }) });
}

const stored = (db: FakeClient) => Object.fromEntries((db._store.notifications ?? []).map((n) => [n.user_id, [n.title, n.body]]));
const received = () => Object.fromEntries(phones.map((p) => [p.to, [p.title, p.body]]));
const byPhone = (texts: Record<string, string[]>) => Object.fromEntries(Object.entries(texts).map(([id, said]) => [PHONE[id as keyof typeof PHONE], said]));
/** The router answers before the provider does. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
}

const help = { threadId: THREAD, senderId: ALICE, messageId: "7a000000-0000-4000-8000-0000000000e1", signal: "need_help" as const, nowMs: Date.now() };
const HELP = { [BEN]: ["Safety alert", "@alice asked for help"], [CHI]: ["Cảnh báo an toàn", "@alice đang cần giúp đỡ"], [DALIA]: ["تنبيه سلامة", `يطلب ${set("@alice")} المساعدة`] };

describe("one event, three readers", () => {
  it("a call for help is stored and pushed to each in their own language, not in the asker's", async () => {
    const db = world();
    provider();
    await notifySafetySignal(db as never, help);
    await until(() => phones.length === 3);
    assert.deepEqual(stored(db), HELP);
    assert.deepEqual(received(), byPhone(HELP));
    assert.equal(languageReads(db), 1, "one read for everybody");
  });

  it("a call for help reaches a Korean and a Chinese reader in their languages, a list and a time in them written as there", async () => {
    const db = world({ profiles: [reads("en", ALICE, "alice"), reads("ko", CHI, "chi"), reads("zh", DALIA, "dalia"), reads("zh-TW", BEN, "ben")] });
    provider();
    await notifySafetySignal(db as never, help);
    await until(() => phones.length === 3);
    assert.deepEqual(stored(db), { [BEN]: HELP[BEN], [CHI]: ["안전 경보", "@alice님이 도움을 요청했어요"], [DALIA]: ["安全警报", "@alice 请求帮助"] });
    const moment = (locale: ServerLocale) => noticeDate(locale, "2031-05-10T17:05:00Z", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
    assert.deepEqual([moment("ko"), moment("zh"), noticeList("ko", ["쌀국수", "Bún chả"]), noticeList("zh", ["河粉", "Bún chả"])], ["5월 10일 17:05", "5月10日 17:05", "쌀국수, Bún chả", "河粉、Bún chả"]);
    assert.deepEqual([...["es", "pt", "fr", "ja", "th"] as const].map(moment), ["10 may, 17:05", "10 de mai., 17:05", "10 mai, 17:05", "5月10日 17:05", "10 พ.ค. 17:05"]);
    assert.match(noticeDate("th", "2031-05-10T17:05:00Z", { year: "numeric", timeZone: "UTC" }), /2031$/, "not the year 2574 of the Buddhist calendar");
  });

  it("one push to a whole crew is split by language, and a phone two of them share gets it once", async () => {
    const tomorrow = new Date(Date.now() + 24 * 3_600_000).toISOString().slice(0, 10);
    const db = world({ trips: [{ id: TRIP, title: null, owner_id: ALICE, status: "upcoming", start_date: tomorrow, reminder_sent_at: null, reminder_delivered_at: null }] });
    db._store.profiles!.find((p) => p.id === ALICE)!.expo_push_token = PHONE[BEN];
    provider();
    _setTestServiceClient(db as never);
    try { await runTripReminders(); } finally { _setTestServiceClient(null); }
    assert.equal(phones.length, 3);
    assert.deepEqual(received(), byPhone({
      [BEN]: ["Your trip starts tomorrow! 🌍", "Your upcoming trip starts in about 24 hours. Have a great trip!"],
      [CHI]: ["Ngày mai chuyến đi của bạn bắt đầu! 🌍", "Chuyến đi sắp tới của bạn bắt đầu sau khoảng 24 giờ nữa. Chúc bạn có chuyến đi vui vẻ!"],
      [DALIA]: ["رحلتك تبدأ غدًا! 🌍", `${set("رحلتك القادمة")} تبدأ خلال 24 ساعة تقريبًا. رحلة سعيدة!`],
    }));
  });

  it("a loop over people stores each their own text, with the trip's title as its people wrote it", async () => {
    const db = world();
    provider();
    await creditAndAskAfterTrip(db as never, { id: TRIP, title: "Huế với Mẹ" });
    const english = ["How was the trip?", 'Leave a review for "Huế với Mẹ" — your feedback helps the community.'];
    assert.deepEqual(stored(db), {
      [ALICE]: english, [BEN]: english,
      [CHI]: ["Chuyến đi thế nào?", "Hãy để lại đánh giá cho “Huế với Mẹ” — ý kiến của bạn giúp ích cho cộng đồng."],
      [DALIA]: ["كيف كانت الرحلة؟", `شاركنا تقييمك لـ«${set("Huế với Mẹ")}» — رأيك يفيد المجتمع.`],
    });
    assert.equal(languageReads(db), 1);
  });

  it("an invitation to a meetup without a name says so in each language, and one with a name keeps it", async () => {
    const db = world();
    provider();
    await notifyMeetupInvited(db as never, { actorId: ALICE, recipientIds: [BEN, CHI, DALIA], meetupId: TRIP, title: " " });
    assert.deepEqual(stored(db), {
      [BEN]: ["@alice invited you to a meetup", "New meetup invitation"], [CHI]: [tr("vi", "notifications.meetupInviteTitle", { actor: "@alice" }), tr("vi", "notifications.meetupInviteBody")],
      [DALIA]: [tr("ar", "notifications.meetupInviteTitle", { actor: "@alice" }), tr("ar", "notifications.meetupInviteBody")],
    });
    const named = world();
    await notifyMeetupInvited(named as never, { actorId: ALICE, recipientIds: [CHI], meetupId: TRIP, title: "Cà phê" });
    assert.equal(stored(named)[CHI]![1], "Cà phê");
  });

  it("with message previews off the alert says in the reader's language that there is a message, and not from whom", async () => {
    const db = world();
    for (const own of db._store.notification_preferences!) own.message_previews = false;
    provider();
    for (const [userId, sourceId] of [[BEN, "m1"], [CHI, "m2"], [DALIA, "m3"]] as const) {
      const row = await new NotificationService(db as never).create({ userId, eventType: "telegraph.message", sourceType: "message", sourceId, params: { actor: "@alice" } });
      await new NotificationRouter(db as never).route(row!);
    }
    await until(() => phones.length === 3);
    const alert = (locale: ServerLocale) => [tr(locale, "notifications.messageBody"), tr(locale, "notifications.alertWithoutSenderBody")];
    assert.deepEqual(received(), byPhone({ [BEN]: ["New message", "Open the app to see who wrote."], [CHI]: alert("vi"), [DALIA]: alert("ar") }));
    assert.match(JSON.stringify(stored(db)[CHI]), /@alice/, "the notice inside the app keeps its words");
  });

  it("somebody whose new account is looked at reads why in their language", async () => {
    const match = (id: string, user_id: string) => ({ id, user_id, offence: "violence", matched_on: "phone", state: "new", hold: "none", start_score: null, trust_event_id: null });
    const matches = [match("r1", BEN), match("r2", CHI), match("r3", DALIA)];
    const db = world({ ban_return_matches: matches.map((one) => ({ ...one })), trust_restrictions: [] });
    provider();
    for (const one of matches) await carryOutMatch(db, one as never);
    const said = (locale: ServerLocale) => [tr(locale, "notifications.returningTitle"), tr(locale, "notifications.returningLimited")];
    assert.deepEqual(stored(db), { [BEN]: ["About your new account", "Our team is checking your new account. Until then you cannot host, send messages, or join private or nearby plans. If this takes too long, you can object."], [CHI]: said("vi"), [DALIA]: said("ar") });
  });

  it("a flight that a fellow traveler took out of the trip is told in the language of whoever has a layover on it, on the airport's clock", async () => {
    const leaves = new Date(Date.now() + 6 * 3_600_000).toISOString(), segment = { id: "f1", trip_id: TRIP, mode: "flight", carrier_code: "VN", flight_number: "123", departure_airport_iata: "DAD", arrival_airport_iata: "HAN", planned_departure_at: leaves };
    const db = world({ airport_profiles: [{ id: "a1", iata_code: "DAD", name: "Da Nang", timezone: "Asia/Ho_Chi_Minh" }], trips: [{ id: TRIP, title: "Huế", owner_id: ALICE, status: "active" }] });
    provider();
    const flight = rowToFlightSegment(segment);
    const layover = (userId: string, sessionId: string) => ({ sessionId, userId, side: "departure", countsWith: leaves, leavesAt: leaves, returning: false }) as const;
    await tellOthersOfRemoval(db as never, flight, [layover(BEN, "s1"), layover(CHI, "s2"), layover(DALIA, "s3")]);
    const said = (locale: ServerLocale) => Object.values(wordsFor(flight, layover(BEN, "s1"), { what: "removed", at: null, important: false }, "Asia/Ho_Chi_Minh", locale));
    assert.deepEqual(stored(db), { [BEN]: said("en"), [CHI]: said("vi"), [DALIA]: said("ar") });
    assert.deepEqual(said("en"), ["VN123 was taken out of your trip", `Your layover still counts with its departure at ${formatDate("en", leaves, { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}. Open it to check your plans.`]);
    assert.equal(new Set([said("en"), said("vi"), said("ar")].map(String)).size, 3, "three languages");
  });

  it("a push that has to be sent again keeps each reader's text", async () => {
    const db = world();
    provider(429);
    const title = (l: ServerLocale) => tr(l, "tripNotices.cancelledTitle"), body = (l: ServerLocale) => tr(l, "tripNotices.cancelledBody", { trip: tr(l, "tripNotices.aTripFirst") });
    await sendPushWithRetry(db as never, [BEN, CHI, DALIA].map((userId) => ({ userId, tokens: [PHONE[userId as keyof typeof PHONE]] })), { title, body, data: { type: "trip_cancelled", tripId: TRIP } });
    const waiting = Object.fromEntries((db._store.push_retry_queue ?? []).map((r) => [r.user_id, [r.payload.title, r.payload.body]]));
    assert.deepEqual(waiting, {
      [BEN]: ["Trip cancelled", "A trip has been cancelled"],
      [CHI]: ["Chuyến đi đã bị hủy", "Một chuyến đi đã bị hủy"],
      [DALIA]: ["تم إلغاء الرحلة", `تم إلغاء ${set("إحدى الرحلات")}`],
    });
    assert.equal(waitlistOfferWords("en").body, "You're next on the waitlist. Open the event to check the deadline and accept.");
  });

  it("each language's request is answered for its own readers, and nobody waits for the slowest", async () => {
    const db = world();
    let answerVietnamese = (_response: Response): void => {};
    const vietnamese = new Promise<Response>((resolve) => { answerVietnamese = resolve; });
    _setTestFetch((async (_url: string, init: { body: string }) => (JSON.parse(init.body) as Phone[])[0]!.to === PHONE[CHI] ? vietnamese : new Response("{}", { status: 503 })) as unknown as typeof fetch);
    const queued = () => Object.fromEntries((db._store.push_retry_queue ?? []).map((r) => [r.user_id, [r.tokens, !!r.payload.outcomeUnknown]]));
    // Chi's phone is also Ben's second one: it was in the English request, so only Ben's row asks for it again.
    const sent = sendPushWithRetry(db as never, [{ userId: BEN, tokens: [PHONE[BEN], PHONE[ALICE]] }, { userId: CHI, tokens: [PHONE[CHI], PHONE[ALICE]] }], { title: (l: ServerLocale) => tr(l, "tripNotices.cancelledTitle"), body: "x", data: { type: "trip_cancelled", tripId: TRIP } });
    await until(() => Object.keys(queued()).length > 0);
    const early = queued();
    answerVietnamese(new Response("{}", { status: 502 }));
    await sent;
    assert.deepEqual(early, { [BEN]: [[PHONE[BEN], PHONE[ALICE]], false] }, "a refusal is a refusal: another language's lost answer does not make it uncertain");
    assert.deepEqual(queued(), { ...early, [CHI]: [[PHONE[CHI]], true] });
  });

  it("a phone that an English and a Vietnamese reader share gets one push", async () => {
    const db = world();
    provider();
    await sendPushWithRetry(db as never, [CHI, BEN].map((userId) => ({ userId, tokens: [PHONE[CHI]] })), { title: (l: ServerLocale) => tr(l, "tripNotices.cancelledTitle"), body: "x", data: { type: "trip_cancelled", tripId: TRIP } });
    assert.deepEqual(phones.map((p) => [p.to, p.title]), [[PHONE[CHI], "Trip cancelled"]]);
  });

  it("every other safety alert reaches its reader in their language too", async () => {
    const { notifyLiveShareRecipient } = await import("../services/safeReturn/SafeReturnLiveShareNotifier.js");
    const { notifyHost, notifyTripCrew, notifyTrustedCircle, sendMissedCheckIn } = await import("../services/safeReturn/SafeReturnNotificationService.js");
    const { storeNeedHelpHostAlert } = await import("../routes/circle.js");
    const { storeNotices } = await import("../services/notifications/buddySafetyAlertNotifier.js");
    const { notifyLayoverOpportunity } = await import("../services/airport/LayoverOpportunityNotifier.js");
    const { tellCrewOfAbortAuthorized } = await import("../services/layover/LayoverCrewAbortNotice.js");
    const id = (n: number) => `7a000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
    const session = { id: id(1), userId: ALICE, tripId: TRIP, subgroupId: null, planItemId: null, status: "missed", trustedCircleEnabled: true, notifyHostEnabled: true, notifyTripCrewEnabled: true, liveShareEnabled: false, escalationLevel: 3, timerEndAt: "2026-12-24T15:30:00.000Z", lastPromptAt: new Date(Date.now() - 60_000).toISOString() } as never;
    const around = (reader: string) => {
      const member = (user_id: string, session_id: string) => ({ crew_id: "crew-1", user_id, session_id, role: "member", joined_at: new Date(Date.now() - 3_600_000).toISOString(), left_at: null });
      return {
        blocks: [], user_location_state: [], trips: [{ id: TRIP, owner_id: reader, title: "Huế" }], trip_members: [ALICE, reader].map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === reader ? "owner" : "member", status: "accepted" })),
        safe_return_sessions: [{ id: id(1), user_id: ALICE, trip_id: TRIP, subgroup_id: null, plan_item_id: null, status: "missed", trusted_circle_enabled: true, last_prompt_at: (session as { lastPromptAt: string }).lastPromptAt, timer_end_at: "2026-12-24T15:30:00.000Z" }],
        layover_sessions: [{ id: "session-a", user_id: ALICE, status: "active" }], layover_crew_members: [member(ALICE, "session-a"), member(reader, "session-b")],
        layover_crews: [{ id: "crew-1", city: "taoyuan", airport_ref: "TPE", created_by: ALICE, title: "Ramen", status: "open", max_members: 6, expires_at: new Date(Date.now() + 3_600_000).toISOString(), created_at: new Date().toISOString() }],
        location_preferences: [ALICE, reader].map((user_id) => ({ user_id, location_mode: "city_only", sharing_paused: false })), profile_privacy_settings: [], trip_crew_location_preferences: [],
      };
    };
    const alerts: Record<string, (db: never, reader: string) => Promise<unknown>> = {
      "live share": (db, recipientUserId) => notifyLiveShareRecipient(db, { shareId: id(2), sharerId: ALICE, recipientUserId, expiresAt: null }),
      "trusted circle": (db, contactUserId) => notifyTrustedCircle(db, session, [{ id: "c1", contactMethod: "in_app", contactUserId }] as never),
      "host of the trip": (db) => notifyHost(db, session),
      "crew of the trip": (db) => notifyTripCrew(db, session),
      "one's own missed check-in": (db, userId) => sendMissedCheckIn(db, { ...(session as object), userId } as never),
      "need help": (db, reader) => storeNeedHelpHostAlert(db, reader, { actor: "@alice", contextTitle: "Huế", contextType: "trip", contextId: TRIP } as never, ALICE, () => {}),
      "booking alert for the team": (db, reader) => storeNotices(db, "x", new Map([[id(3), reader]]), { eventType: "rent_buddy.safety_alert_open", sourceType: "s", sourceId: id(4) } as never, console as never),
      "back to the gate": (db, reader) => notifyLayoverOpportunity(db, reader, id(5), { event: { eventId: "e", eventType: "flight.departure_delayed", dedupKey: "k" }, notify: { notify: true, priority: "high", reason: "x", returnAction: { from: "explore", to: "leave_now", escalated: true, actionable: true } }, opportunity: null, diff: undefined } as never),
      "crewmate heading back": (db) => tellCrewOfAbortAuthorized(db, { userId: ALICE, sessionId: "session-a", nowMs: Date.now(), request: { requested: true, enabled: true } }),
    };
    const missed: string[] = [];
    for (const [name, alert] of Object.entries(alerts)) for (const [reader, own] of [[BEN, /^[^\u0600-\u06FF\u1E00-\u1EFFăđơư]+$/iu], [CHI, /[\u1E00-\u1EFFăđơư]/iu], [DALIA, /[\u0600-\u06FF]/u]] as const) {
      const db = world(around(reader));
      provider();
      await alert(db as never, reader);
      await until(() => phones.length > 0);
      const [title, body] = stored(db)[reader] ?? [];
      const words = (text: string | undefined) => text?.replace(/Huế|@?alice/g, "");
      if (!own.test(words(title) ?? "") || (body && !own.test(words(body) ?? ""))) missed.push(`${name} ${reader}: ${title} | ${body}`);
    }
    assert.deepEqual(missed, []);
  });

  it("the alert about a missed check-in says what is not known in a sentence of its own, not as a word in the place of the area or the time", async () => {
    const { notifyTrustedCircle } = await import("../services/safeReturn/SafeReturnNotificationService.js");
    const id = "7a000000-0000-4000-8000-000000000190", contacts = [BEN, CHI].map((contactUserId) => ({ id: contactUserId, contactMethod: "in_app", contactUserId }));
    const told = async (city: string | null, timerEndAt: string | null) => {
      const lastPromptAt = new Date(Date.now() - 60_000).toISOString(), session = { id, userId: ALICE, tripId: null, planItemId: null, status: "missed", trustedCircleEnabled: true, escalationLevel: 3, timerEndAt, lastPromptAt };
      const db = world({ blocks: [], user_location_state: city ? [{ user_id: ALICE, city, country: null }] : [], safe_return_sessions: [{ id, user_id: ALICE, status: "missed", trusted_circle_enabled: true, last_prompt_at: lastPromptAt, timer_end_at: timerEndAt }] });
      provider();
      await notifyTrustedCircle(db as never, session as never, contacts as never);
      return [BEN, CHI].map((reader) => stored(db)[reader]?.[1]);
    };
    const at = "2026-12-24T15:30:00.000Z";
    assert.deepEqual(await told("Huế", at), ["They were last in Huế and expected back by 03:30 PM UTC", "Lần cuối họ ở Huế, đáng lẽ phải về trước 15:30 UTC"]);
    assert.deepEqual(await told(null, at), ["They were last in an unknown area and expected back by 03:30 PM UTC", "Không rõ lần cuối họ ở khu vực nào, đáng lẽ phải về trước 15:30 UTC"]);
    for (const none of [null, "not a time"]) assert.deepEqual(await told("Huế", none), ["They were last in Huế. The time they were expected back is not known.", "Lần cuối họ ở Huế. Không rõ họ dự kiến trở về lúc nào."]);
    assert.deepEqual(await told(null, null), ["They were last in an unknown area. The time they were expected back is not known.", "Không rõ lần cuối họ ở khu vực nào và dự kiến trở về lúc nào."]);
    // Every combination of what is known is another sentence in every language, and names exactly what is known.
    const { body } = TEMPLATES.find((template) => template.eventType === "safe_return.trusted_circle_alert")!;
    for (const locale of SERVER_LOCALES) {
      const said = new Set<string>();
      for (const area of ["Đà Nẵng", ""]) for (const missedTime of ["15:30 UTC", ""]) for (const plan of [{}, { place: "Hotel Sun" }, { planUnchecked: "yes" }] as Record<string, string>[]) {
        const text = body({ area, missedTime, ...plan }, locale);
        for (const known of ["Đà Nẵng", "15:30 UTC", "Hotel Sun"]) assert.equal(text.includes(known), [area, missedTime, plan.place].includes(known), `${locale}: ${text}`);
        said.add(text); assert.doesNotMatch(text, / in around /);
      }
      assert.equal(said.size, 12, locale);
    }
  });

  it("a Buddy who was told is found to be told, also when a release has put the notice in better words", async () => {
    const { tellBuddyOfAbort } = await import("../services/layover/LayoverBuddyAbortNotice.js");
    const now = Date.now(), there = new Date(now + 7 * 3_600_000).toISOString(); // the clock of Vietnam
    const [SESSION, BOOKING, PROFILE] = ["1", "2", "3"].map((n) => `7b000000-0000-4000-8000-00000000000${n}`) as [string, string, string];
    const db = world({
      feature_flags: ["push_notifications_enabled", "layover_crew_abort_notify_enabled", "layover_buddy_specialist_enabled", "rent_buddy_enabled"].map((flag) => ({ flag, enabled: true })), blocks: [], trip_crew_location_preferences: [],
      layover_sessions: [{ id: SESSION, user_id: ALICE, status: "active", trip_id: null, departure_time: new Date(now + 5 * 3_600_000).toISOString() }], location_preferences: [ALICE, CHI].map((user_id) => ({ user_id, location_mode: "city_only", sharing_paused: false })),
      layover_buddy_booking_links: [{ booking_id: BOOKING, user_id: ALICE, layover_session_id: SESSION, timezone: "Asia/Ho_Chi_Minh", certified_end_by: new Date(now + 4 * 3_600_000).toISOString() }],
      rent_buddy_bookings: [{ id: BOOKING, buddy_id: PROFILE, traveler_id: ALICE, category: "layover", status: "confirmed", booking_date: there.slice(0, 10), start_time: there.slice(11, 19), duration_h: 3 }], rent_buddy_profiles: [{ id: PROFILE, user_id: CHI }],
    });
    provider();
    const press = () => tellBuddyOfAbort(db as never, { userId: ALICE, sessionId: SESSION, nowMs: now, request: { requested: true, enabled: true } });
    assert.equal((await press()).notifiedCount, 1);
    Object.assign(db._store.notifications![0]!, { body: "Các từ của bản trước." });
    assert.deepEqual([await press(), db._store.notifications!.length], [{ notifiedCount: 1, reason: null }, 1]);
  });

  it("an offer from the waitlist is sent again in its reader's language, whatever an older release had written", async () => {
    const { PushRetryQueue } = await import("../lib/pushRetryQueue.js");
    const EVENT = "7a000000-0000-4000-8000-0000000000f1", late = new Date(Date.now() + 86_400_000).toISOString(), past = new Date(Date.now() - 60_000).toISOString();
    const db = world({
      blocks: [], events: [{ id: EVENT, state: "open", host_id: ALICE, visibility: "public", starts_at: late, circle_id: null, trip_id: null }], event_waitlist: [{ event_id: EVENT, user_id: CHI, offer_expires_at: late }],
      push_retry_queue: [{ id: "q1", user_id: CHI, notification_id: null, tokens: [PHONE[CHI]], status: "queued", attempt_count: 1, max_attempts: 5, next_retry_at: past, created_at: past, updated_at: past, claim_nonce: null, payload: { title: "Có chỗ!", body: "Bạn có 24 giờ.", data: { type: "event_waitlist_offer", eventId: EVENT } } }],
    });
    provider();
    await new PushRetryQueue(db as never).processQueue();
    assert.deepEqual(phones.map((p) => [p.title, p.body]), [[tr("vi", "eventNotices.spotOpenedTitle"), tr("vi", "eventNotices.spotOpenedBody")]]);
  });

  it("a street in somebody's words is taken out of the push, and the mark in its place is in the reader's language", async () => {
    const said = {} as Record<string, string>;
    for (const reader of [BEN, CHI, DALIA]) {
      const db = world();
      provider();
      await notifyPostCommented(db as never, { actorId: ALICE, postId: TRIP, authorId: reader, commentId: THREAD, body: "Meet me at 12 Main Street tonight" });
      await until(() => phones.length === 1);
      said[reader] = phones[0]!.body;
    }
    assert.deepEqual(said, { [BEN]: "Meet me at [address removed] tonight", [CHI]: "Meet me at [đã ẩn địa chỉ] tonight", [DALIA]: "Meet me at [تم إخفاء العنوان] tonight" });
    for (const [mark, english] of Object.entries(REDACTION_MARKS)) assert.equal(tr("en", `safety.${mark}` as MessageKey), english);
  });

  it("digests: every reader's own sentence, and one read of the languages for the whole run", async () => {
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    yesterday.setHours(12, 0, 0, 0);
    const db = world({ notifications: [BEN, CHI, DALIA].flatMap((user_id) => ["Alice posted", "Bob posted"].map((title, i) => ({
      id: `${user_id}-${i}`, user_id, category: "pulse", event_type: "pulse.new_post", priority: "normal", title, body: "New post", created_at: yesterday.toISOString(), dismissed_at: null, expires_at: null,
    }))) });
    provider();
    await new NotificationDigestService(db as never).runForAllUsers();
    const digests = Object.fromEntries(db._store.notifications!.filter((n) => n.event_type === "digest.pulse").map((n) => [n.user_id, [n.title, n.body]]));
    assert.deepEqual(digests, {
      [BEN]: ["Your City Pulse digest", "2 updates — Alice posted, Bob posted"],
      [CHI]: ["Tóm tắt về Nhịp sống", "2 cập nhật — Alice posted, Bob posted"],
      [DALIA]: ["موجز النبض", `تحديثان — ${set(`${set("Alice posted")}، ${set("Bob posted")}`)}`],
    });
    assert.equal(languageReads(db), 1);
  });
});

describe("a language that cannot be read", () => {
  const FAILURES: Record<string, () => unknown> = {
    "answers with an error": async () => ({ data: null, error: { message: "down" } }),
    "throws": () => { throw new Error("down"); },
    "never answers": () => new Promise(() => {}),
  };
  for (const [how, fail] of Object.entries(FAILURES)) {
    it(`does not hold back a call for help when the read ${how}: it goes out in English`, async () => {
      const db = world(), began = Date.now();
      provider();
      await notifySafetySignal(languagesFail(db, fail) as never, help);
      await until(() => phones.length === 3);
      const english = Object.fromEntries([BEN, CHI, DALIA].map((id) => [id, HELP[BEN]!]));
      assert.deepEqual(stored(db), english);
      assert.deepEqual(received(), byPhone(english));
      assert.ok(Date.now() - began < LANGUAGE_WAIT_MS + 1_500, `it took ${Date.now() - began} ms`);
    });
  }

  it("nor the day's digests, which used to wait for as long as the read did", async () => {
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    yesterday.setHours(12, 0, 0, 0);
    const db = world({ notifications: [{ id: "n1", user_id: CHI, category: "pulse", event_type: "pulse.new_post", priority: "normal", title: "Alice posted", body: "New post", created_at: yesterday.toISOString(), dismissed_at: null, expires_at: null }] });
    provider();
    const run = new NotificationDigestService(languagesFail(db, FAILURES["never answers"]!) as never).runForAllUsers().then(() => "done");
    const late = new Promise((resolve) => { setTimeout(() => resolve("still waiting"), LANGUAGE_WAIT_MS + 1_500).unref(); });
    assert.equal(await Promise.race([run, late]), "done");
    assert.equal(db._store.notifications!.find((n) => n.event_type === "digest.pulse")!.title, "Your City Pulse digest");
  });

  it("nor the crew's notice that somebody goes back to the airport, which has two and a half seconds for all of its reads", async () => {
    const { makeLayoverDb, sessionRow } = await import("./helpers/fakeLayoverDb.js");
    const { tellCrewOfAbortWithin } = await import("../services/layover/LayoverCrewAbortNotice.js");
    const now = Date.now(), HOUR = 3_600_000, READ_MS = 160;
    const member = (user_id: string, session_id: string) => ({ crew_id: "crew-1", user_id, session_id, role: "member", joined_at: new Date(now - HOUR).toISOString(), left_at: null });
    const tables: Record<string, any[]> = {
      feature_flags: [{ flag: "layover_crew_abort_notify_enabled", enabled: true }], layover_sessions: [sessionRow({ id: "session-a", user_id: "user-a", status: "active" })],
      layover_crews: [{ id: "crew-1", city: "taoyuan", airport_ref: "TPE", created_by: "user-a", created_session_id: "session-a", title: "Ramen", meeting_point_label: "x", status: "open", max_members: 6, expires_at: new Date(now + 6 * HOUR).toISOString(), created_at: new Date(now - 2 * HOUR).toISOString() }],
      layover_crew_members: [member("user-a", "session-a"), member("user-b", "session-b")], blocks: [], location_preferences: ["user-a", "user-b"].map((user_id) => ({ user_id, location_mode: "city_only", sharing_paused: false })),
      profiles: [{ id: "user-a", handle: "ann", name: "Ann" }, { id: "user-b", handle: "bo", name: "Bo", default_language: "vi" }], profile_privacy_settings: [], trip_crew_location_preferences: [], notifications: [], notification_delivery_attempts: [],
      notification_preferences: [], notification_category_preferences: [], safe_return_sessions: [{ id: "sr-1", user_id: "user-a", status: "active" }], safe_return_contacts: [{ session_id: "sr-1", contact_user_id: "user-b", contact_method: "in_app" }],
    };
    const db = makeLayoverDb(tables, { failures: {} });
    // Every read takes a while, and the one of the languages never comes back.
    const slow = { ...db, from(table: string) {
      const query = db.from(table) as any;
      let columns = "";
      const [select, then, single, maybeSingle] = [query.select.bind(query), query.then.bind(query), query.single.bind(query), query.maybeSingle.bind(query)];
      const wait = () => new Promise<void>((resolve) => { if (!columns.includes("default_language")) setTimeout(resolve, READ_MS); });
      query.select = (asked = "", options?: unknown) => { columns ||= asked; return select(asked, options); };
      query.then = (done: any, failed: any) => wait().then(() => then(done, failed));
      query.single = () => wait().then(() => single());
      query.maybeSingle = () => wait().then(() => maybeSingle());
      return query;
    } };
    const told = await tellCrewOfAbortWithin(slow as never, { userId: "user-a", sessionId: "session-a", nowMs: now, request: { requested: true, enabled: true } });
    assert.deepEqual([told.notifiedCount, told.reason], [1, null]);
  });

  it("nor a notice to one person, whose language the service looks up itself", async () => {
    const db = world();
    const made = await new NotificationService(languagesFail(db, FAILURES["never answers"]!) as never).createDetailed({ userId: CHI, eventType: "safe_return.missed" });
    assert.equal(made.row?.title, "Missed Safe Return check-in");
    const vietnamese = await new NotificationService(world() as never).createDetailed({ userId: CHI, eventType: "safe_return.missed" });
    assert.equal(vietnamese.row?.title, "Bạn đã lỡ check-in Về an toàn", "control");
  });
});

// ── The texts ────────────────────────────────────────────────────────────────

const forms = (entry: string | PluralEntry): Array<[string, string]> => (typeof entry === "string" ? [["", entry]] : Object.entries(entry) as Array<[string, string]>);
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
const words = (text: string) => text.replace(/\{\w+\}/g, " ").replace(/Portava/g, " ").replace(/[^\p{L}]+/gu, " ").trim();

/** The files of the notices. src/test/composedTexts.test.ts compares the values and plural forms of all files. */
const NOTICES = new Set(["notifications", "safety", "bookings", "eventNotices", "tripNotices", "nudges"]);

describe("the catalogs", () => {
  it("every English text exists in every other language, with the same placeholders and every plural form", () => {
    const wrong: string[] = [];
    for (const [language, catalog, plurals] of [["vi", vi, ["other"]], ["ar", ar, ["zero", "one", "two", "few", "many", "other"]], ["ko", ko, ["other"]], ["zh", zh, ["other"]], ["es", es, ["one", "other"]], ["pt", pt, ["one", "other"]], ["fr", fr, ["one", "other"]], ["ja", ja, ["other"]], ["th", th, ["other"]]] as const) {
      for (const [namespace, entries] of Object.entries(en as Catalog).filter(([name]) => NOTICES.has(name))) {
        const translated = (catalog as Catalog)[namespace] ?? {};
        for (const key of Object.keys(translated)) if (!(key in entries!)) wrong.push(`${language} ${namespace}.${key}: not in English`);
        for (const [key, english] of Object.entries(entries!)) {
          const entry = translated[key], at = `${language} ${namespace}.${key}`;
          if (entry === undefined) { wrong.push(`${at}: missing`); continue; }
          if (typeof entry !== typeof english) { wrong.push(`${at}: ${typeof entry}, English is ${typeof english}`); continue; }
          if (typeof entry !== "string" && plurals.some((form) => !entry[form])) wrong.push(`${at}: a plural form is missing`);
          const wanted = new Set(forms(english).flatMap(([, text]) => placeholders(text)));
          for (const [form, text] of forms(entry)) {
            const has = new Set(placeholders(text));
            for (const name of has) if (!wanted.has(name)) wrong.push(`${at} ${form}: {${name}} is not in English`);
            // "One day" and "two days" are words in Arabic, and with nothing to count a sentence can leave out the rest.
            for (const name of wanted) if (!has.has(name) && form !== "zero" && !(name === "count" && ["one", "two"].includes(form))) wrong.push(`${at} ${form}: without {${name}}`);
            if (words(text) && words(text) === words(forms(english).at(-1)![1]) && !(language === "fr" && ["nature", "culture", "shopping"].includes(text))) wrong.push(`${at} ${form}: still English: ${text}`);
            if (!["vi", "es", "pt", "fr"].includes(language) && (language === "ar" ? /[A-Za-z]{2,}/ : /[A-Za-z]{4,}/).test(words(text).replace(/Policy Flags|Telegraph/g, ""))) wrong.push(`${at} ${form}: Latin words: ${text}`);
          }
        }
      }
    }
    assert.deepEqual(wrong, []);
  });

  it("every template is a finished text in every language, with everything it can say and with nothing", () => {
    const wrong: string[] = [];
    for (const template of TEMPLATES) {
      const asked = new Set<string>();
      const spy = (value: string | undefined) => new Proxy({}, { get: (_, name) => { asked.add(String(name)); return value; } }) as Record<string, string>;
      for (const value of ["7", undefined]) for (const locale of SERVER_LOCALES) { template.title(spy(value), locale); template.body(spy(value), locale); }
      const full = Object.fromEntries([...asked].map((name) => [name, "7"]));
      for (const [what, params] of [["everything", full], ["nothing", {}]] as const) {
        for (const part of ["title", "body"] as const) {
          const english = template[part](params, "en");
          for (const locale of SERVER_LOCALES) {
            const text = template[part](params, locale), at = `${template.eventType} ${part} ${locale} with ${what}`;
            if (!text.trim() || /\{\w+\}|undefined|null|NaN/.test(text)) wrong.push(`${at}: ${text}`);
            if (locale !== "en" && words(english) && words(text) === words(english)) wrong.push(`${at}: still English: ${text}`);
          }
          assert.equal(template[part](params), english, "without a language it is English");
        }
      }
    }
    assert.deepEqual(wrong, []);
  });

  it("a layover warning says in English what the ladder says", () => {
    for (const rung of RETURN_ESCALATION_LADDER) assert.equal(tr("en", `safety.returnBody_${rung.requiredAction}`), rung.label);
  });

  it("what is said of a changed flight is whole in every language, with or without its number, a known clock and another day", () => {
    const at = Date.parse("2030-06-01T10:00:00Z"), zone = "Asia/Singapore", wrong: string[] = [];
    const news = [{ what: "time", at: at - 90 * 60_000 }, { what: "time", at: at + 9 * 3_600_000 }, { what: "fits", at }, { what: "cancelled", at: null }, { what: "removed", at: null }] as const;
    for (const side of ["arrival", "departure"] as const) for (const returning of [false, true]) for (const designator of ["SQ638", null]) for (const clock of [zone, null]) for (const one of news) {
      const said = (locale?: ServerLocale) => wordsFor({ designator }, { side, countsWith: new Date(at).toISOString(), returning }, { ...one, important: false } as never, clock, locale);
      const english = said();
      for (const locale of SERVER_LOCALES) for (const part of ["title", "body"] as const) {
        const text = said(locale)[part], where = `${locale} ${part} ${side} ${one.what} ${designator} ${clock} ${returning}: ${text}`;
        if (/\{\w+\}|undefined|null|NaN/.test(text)) wrong.push(where);
        if (part === "title" && designator && !text.includes(designator)) wrong.push(where);
        if (part === "body" && clock && !text.includes("18:00")) wrong.push(where);
        if (locale !== "en" && words(text) === words(english[part])) wrong.push(`still English: ${where}`);
      }
    }
    const leaving = { side: "departure", countsWith: new Date(at).toISOString() } as const, tomorrow = { what: "time", at: at + 9 * 3_600_000, important: false } as const;
    assert.deepEqual(wordsFor({ designator: "SQ638" }, leaving, tomorrow, zone), { title: "SQ638 now leaves at 03:00 on 2 June", body: "Your layover still counts with 18:00 on 1 June. Open it to use the new time." });
    assert.deepEqual(wrong, []);
  });

  it("a layover change is told in other languages from the same facts as in English", () => {
    const none: ActionUniverseDiff = { verdictChanged: false, returnStateChanged: false, tierChanged: false, usableMinutesDelta: 0, deadlineDeltaMinutes: 0, candidatesGained: [], candidatesLost: [], candidatesUnmeasured: [], reasonCodesAdded: [], reasonCodesRemoved: [] };
    const event = { eventId: "e", eventType: "flight.departure_delayed" } as Parameters<typeof opportunityEventFor>[1];
    const changes: Array<Partial<ActionUniverseDiff>> = [
      {}, { verdictChanged: true }, { returnStateChanged: true }, { tierChanged: true }, { candidatesLost: ["a"] }, { candidatesGained: ["a", "b"] }, { reasonCodesAdded: ["SECURITY_WAIT_HIGH"] },
      ...[-10, -9, 9, 10].map((usableMinutesDelta) => ({ usableMinutesDelta })), ...[-5, -4, 4, 5].map((deadlineDeltaMinutes) => ({ deadlineDeltaMinutes })),
      { verdictChanged: true, returnStateChanged: true, tierChanged: true, candidatesLost: ["a"], candidatesGained: ["b"], usableMinutesDelta: -40, deadlineDeltaMinutes: 25, reasonCodesAdded: ["SECURITY_WAIT_HIGH"] },
    ];
    for (const change of changes) {
      const diff = { ...none, ...change };
      assert.deepEqual(changesOf(diff).map(([key, params]) => tr("en", key, params)), opportunityEventFor("s", event, diff)?.why ?? [], JSON.stringify(change));
    }
  });
});

describe("databaseNotices", () => {
  const migrations = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
  const sql = (file: string) => fs.readFileSync(path.join(migrations, file), "utf8").replace(/''/g, "'");
  const notice = (eventType: string, title: string, body: string) => ({ eventType, title, body });

  it("the texts with one meaning are the ones in the migrations, and are read in the reader's language", () => {
    for (const [file, eventType, title, body] of [
      ["4272_rab_exact_slot_alerts.sql", "rent_buddy.exact_slot", "bookings.slotTitle", "bookings.slotBody"],
      ["4364_event_offer_withdrawal_notices.sql", "event.waitlist_offer_withdrawn", "eventNotices.spotWithdrawnTitle", "eventNotices.spotWithdrawnBodyLong"],
      ["4350_roam_inbox_receipts.sql", "roam_last_call", "notifications.outingOfferTitle", "notifications.outingOfferBody"],
    ] as Array<[string, string, MessageKey, MessageKey]>) {
      const written = sql(file);
      for (const text of [eventType, tr("en", title), tr("en", body)]) assert.ok(written.includes(`'${text}'`), `${file} writes ${text}`);
      const english = notice(eventType, tr("en", title), tr("en", body));
      assert.deepEqual(databaseNoticeIn("en", english), english);
      for (const l of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) assert.deepEqual(databaseNoticeIn(l, english), notice(eventType, tr(l, title), tr(l, body)));
    }
  });

  it("a group's places: each of the four texts of the migration, with its numbers", () => {
    const formats = [...sql("4391_roam_withdrawal_hold.sql").matchAll(/format\('(Someone in [^\n]*?)',entry\.party(,mins)?\)/g)];
    assert.equal(formats.length, 4);
    const [held, released, hostHeld, hostReleased] = formats.map(([, text, minutes]) => {
      const numbers = minutes ? ["5", "12"] : ["5"];
      return notice("roam.party_places_held", "English", text!.replace(/%s/g, () => numbers.shift()!));
    });
    const body = (n: typeof held, l: ServerLocale) => databaseNoticeIn(l, n!).body.replace(/[\u2068\u2069]/g, "");
    assert.equal(body(held, "vi"), "Một người trong nhóm bạn đã rút lui. 5 chỗ của nhóm được giữ tối đa 12 phút, rồi sẽ bị hủy trừ khi mọi người đều xác nhận lại.");
    assert.equal(body(released, "vi"), "Một người trong nhóm bạn đã rút lui nên 5 chỗ của nhóm đã bị hủy.");
    assert.equal(body(hostHeld, "ar"), "انسحب شخص من مجموعة عدد أفرادها 5. أماكنهم محجوزة لمدة 12 دقيقة على الأكثر، ثم تُلغى ما لم تؤكد المجموعة كلها من جديد.");
    assert.equal(body(hostReleased, "ar"), "انسحب شخص من مجموعة عدد أفرادها 5، فأُلغي حجز أماكنهم.");
    assert.equal(new Set([held, released, hostHeld, hostReleased].map((n) => databaseNoticeIn("vi", n!).title)).size, 4, "a title for each");
    const other = notice("roam.party_places_held", "Title", "A text nobody knows");
    assert.deepEqual(databaseNoticeIn("vi", other), other, "an unknown text stays as it is");
    assert.deepEqual(databaseNoticeIn("vi", notice("trip.review_prompt", "T", held!.body)), notice("trip.review_prompt", "T", held!.body), "and so does every other notice");
  });
});
