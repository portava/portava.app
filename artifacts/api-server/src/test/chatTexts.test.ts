/**
 * What the server writes into chats, and what Rent a Buddy answers, in the language of whoever reads it.
 *
 * One chat, one booking and one card are read by people with different languages. So the real routes are asked for the
 * same data in Vietnamese, Arabic, English and Vietnamese again, in one process and from one store. What must hold:
 * everybody gets their own language, English is to the letter what it was, what people wrote is never touched, and
 * nothing that is stored takes on a reader's language.
 *
 * Run: node --import tsx/esm --test src/test/chatTexts.test.ts
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Router } from "express";
import { ar } from "../i18n/catalogs/ar/index.js";
import { en } from "../i18n/catalogs/en/index.js";
import { vi } from "../i18n/catalogs/vi/index.js";
import { tr, type Catalog, type PluralEntry, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import { createRentABuddyPaymentsRouter } from "../routes/rentABuddyPayments.js";
import { createRefundRequestsRouter } from "../routes/rentABuddyRefundRequests.js";
import rolloutRouter from "../routes/rentABuddyRollout.js";
import specRouter from "../routes/rentABuddySpec.js";
import groupChatRouter from "../routes/groupChat.js";
import messagingRouter from "../routes/messaging.js";
import coordinationRouter from "../routes/telegraphCoordination.js";
import kindsRouter from "../routes/telegraphKinds.js";
import memoryRouter from "../routes/telegraphMemory.js";
import shareRouter from "../routes/telegraphShare.js";
import sharedContextRouter from "../routes/telegraphSharedContext.js";
import searchRouter from "../server/telegraph/searchRoute.js";
import { createFakePaymentProvider } from "../services/payments/FakePaymentProvider.js";
import { guardPaymentProvider } from "../services/payments/PaymentProvider.js";
import { enforcePaymentPolicy } from "../services/payments/providerRegistry.js";
import { createFakeTaxProvider } from "../services/payments/TaxProvider.js";
import type { PaymentSliceDeps } from "../services/payments/bookingPayments/deps.js";
import { REFUND_REASONS, type RefundRequestRow, type RefundRequestStore } from "../services/payments/bookingPayments/refundRequests.js";
import { processPaymentWebhook } from "../services/payments/bookingPayments/webhookProcessor.js";
import { threadTitleForReader } from "../services/telegraph/noticeTexts.js";
import { replyQuoteForSender } from "../services/telegraph/replyQuote.js";
import { buddyAnswerForReader, refundDetailsForReader } from "../services/rentBuddy/buddyTexts.js";
import { keptSentences } from "./helpers/keptSentences.js";
import { createMemoryLedger, createMemoryStore } from "./helpers/memoryBookingPayments.js";
import { makeFakeClient, startRouter } from "./telegraphCertificationHarness.js";

const ME = "aaaaaaaa-0000-4000-8000-000000000001", BOB = "bbbbbbbb-0000-4000-8000-000000000002", CAT = "cccccccc-0000-4000-8000-000000000003";
const uuid = (kind: string, n = 1) => `${kind.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number) => `2026-11-01T12:${String(minute).padStart(2, "0")}:00.000Z`;

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;
const LANGUAGES: ServerLocale[] = ["vi", "ar", "en", "vi"];

/** Letters that no English text has: all that these tests store is written in English. */
const OTHER_LANGUAGE = /[\u0600-\u06ff]|[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

afterEach(() => { _setTestClient(null, false); _setTestServiceClient(null); });

interface Ask { as?: string; method?: string; path: string; body?: unknown; token?: string }

/** The same request in one language after the other. The second Vietnamese reader gets what the first one got, after an Arab and an English one. */
async function inEachLanguage(router: Router, tables: Tables | null, ask: Ask): Promise<Record<"vi" | "ar" | "en", any>> {
  const answers: any[] = [];
  const db = tables && makeFakeClient(tables);
  if (db) { db.rpc = async () => ({ data: null, error: { code: "PGRST202", message: "no such function here" } }); _setTestClient(db as never, true); _setTestServiceClient(db as never); }
  const app = await startRouter(router);
  try {
    for (const language of LANGUAGES) {
      const response = await fetch(app.base + ask.path, {
        method: ask.method ?? "GET", body: ask.body === undefined ? undefined : JSON.stringify(ask.body),
        headers: { authorization: `Bearer ${ask.token ?? ask.as ?? ME}`, "accept-language": language, "content-type": "application/json", "idempotency-key": "one-request" },
      });
      const body = await response.json() as Row;
      assert.ok(response.status < 300, `${ask.path}: ${response.status} ${JSON.stringify(body)}`);
      answers.push(body);
    }
  } finally { await app.close(); }
  if (db) assert.doesNotMatch(JSON.stringify(db._store), OTHER_LANGUAGE, `${ask.path}: something is stored in a reader's language`);
  const [first, arabic, english, again] = answers;
  const steady = (body: any) => JSON.stringify(body, (key, value) => (/^(id|createdAt|updatedAt|generatedAt|from|to)$/.test(key) ? "" : value));
  assert.equal(steady(again), steady(first), `${ask.path}: the second reader of a language got something else`);
  return { vi: first, ar: arabic, en: english };
}

// ── One chat with every kind of line the server writes, and people who write the same words ──

const CHAT = uuid("d"), CIRCLE = uuid("d", 2), TRIP = uuid("e"), MEETUP = uuid("9"), GEM = uuid("9", 2);
const POLICY = "Free cancellation up to 24h before start. After that, a 50% fee may apply.", REMINDER = "Always meet in public places. Share your itinerary with someone you trust.";
/** The number of a line, who sent it, what is stored, and which line it answers. */
const LINES: [n: number, sender: string, msgType: string, subtype: string | null, body: string, answers?: number][] = [
  [1, BOB, "system", "call_started", "Bob started a Crew Call."],
  [2, BOB, "system", "call_missed", "Missed video call"],
  [3, ME, "system", "call_ended", "Crew Call ended · 38 min · 2 participants"],
  [4, BOB, "system", "rent_buddy_extra_time", "2 extra hours added — new total: 6h"],
  [5, BOB, "text", null, "Call failed"],
  [6, BOB, "text", null, "Missed it", 2],
  [7, BOB, "text", null, "What failed?", 5],
  [8, BOB, "card", "hidden_gem", JSON.stringify({ type: "hidden_gem_card", gemId: GEM, name: "Secret garden" })],
  [9, BOB, "text", "meetup", JSON.stringify({ type: "meetup_card", meetupId: MEETUP, title: "Old title" })],
  [10, CAT, "location", "exact", JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: { label: "Home", precision: "exact", lat: 1, lng: 2 } })],
  [11, BOB, "gif", null, JSON.stringify({ kind: "GIF", envelopeVersion: "1", schema: "gif.v2", payload: { providerId: "x1" } })],
];
const message = (n: number) => uuid("f", n);
const chat = (): Tables => ({
  feature_flags: [], message_translations: [], hidden_gems: [], message_edits: [], rent_buddy_bookings: [], blocks: [{ blocker_id: ME, blocked_id: CAT }],
  profiles: [[ME, "alice"], [BOB, "bob"], [CAT, "cat"]].map(([id, handle]) => ({ id, handle, name: handle, account_status: "active" })),
  message_threads: [
    { id: CHAT, thread_type: "trip", trip_id: TRIP, status: "active", is_e2ee: false, title: "Mom's Circle", last_message_at: at(30), created_at: at(0) },
    { id: CIRCLE, thread_type: "circle", circle_owner_id: BOB, status: "active", is_e2ee: false, title: "Bob's Trusted Circle", last_message_at: at(20), created_at: at(0) },
  ],
  message_thread_members: [[CHAT, ME], [CHAT, BOB], [CHAT, CAT], [CIRCLE, ME], [CIRCLE, BOB]].map(([thread_id, user_id]) => ({ thread_id, user_id, role: "member", left_at: null, joined_at: "2026-10-01T00:00:00Z", last_read_at: null, archived_at: null, muted_at: null })),
  trips: [{ id: TRIP, owner_id: ME, title: "Mom's Circle", destination_city: "Hue", status: "upcoming", visibility: "private" }],
  trip_members: [ME, BOB, CAT].map((user_id) => ({ trip_id: TRIP, user_id, status: "accepted", role: "member" })),
  messages: [
    ...LINES.map(([n, sender_id, msg_type, subtype, body, answers]) => ({ id: message(n), thread_id: CHAT, sender_id, msg_type, subtype, body, deleted_at: null, created_at: at(n), reply_to_id: answers ? message(answers) : null })),
    { id: message(20), thread_id: CIRCLE, sender_id: BOB, msg_type: "system", subtype: "call_ended", body: "Voice call · 4 min", deleted_at: null, created_at: at(20) },
  ],
  // A title that is also one of our lines: it stays what its host wrote.
  meetups: [{ id: MEETUP, creator_id: ME, title: "Voice call", location_name: "Hang Be", starts_at: at(40), status: "cancelled", visibility: "private", trip_id: null, circle_owner_id: null, chat_thread_id: null }],
  saved_messages: [2, 5, 9].map((n) => ({ user_id: ME, message_id: message(n), saved_at: at(40 + n) })),
});
const placeWithheld = (label: string) => JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: { label, precision: "area" } });
/** What each reader sees of a line; the lines that are not here were written by people. */
const SEEN: Record<number, Record<"vi" | "ar" | "en", string>> = {
  1: { vi: "Bob đã bắt đầu cuộc gọi nhóm.", ar: "بدأت مكالمة الطاقم بمبادرة من \u2068Bob\u2069.", en: "Bob started a Crew Call." },
  2: { vi: "Cuộc gọi video nhỡ", ar: "مكالمة فيديو فائتة", en: "Missed video call" },
  3: { vi: "Cuộc gọi nhóm đã kết thúc · 38 phút · 2 người tham gia", ar: "انتهت مكالمة الطاقم · \u206838 دقيقة\u2069 · \u2068مشاركان\u2069", en: "Crew Call ended · 38 min · 2 participants" },
  4: { vi: "Đã thêm 2 giờ — tổng mới: 6 giờ", ar: "أُضيفت ساعتان — المجموع الجديد: \u20686 ساعات\u2069", en: "2 extra hours added — new total: 6h" },
  8: { vi: "Một viên ngọc ẩn được chia sẻ, hiện không thể hiển thị.", ar: "جوهرة خفية مُشارَكة لا يمكن عرضها الآن.", en: "A shared hidden gem that can’t be shown right now." },
  9: { vi: "Buổi gặp mặt “Voice call” đã bị hủy.", ar: "أُلغي اللقاء “\u2068Voice call\u2069”.", en: "The meetup “Voice call” was cancelled." },
  10: { vi: placeWithheld("Đã chia sẻ vị trí"), ar: placeWithheld("تمت مشاركة الموقع"), en: placeWithheld("Location shared") },
  11: { vi: "Đã gửi ảnh GIF — hãy cập nhật ứng dụng để xem", ar: "أُرسلت صورة GIF — يُرجى تحديث التطبيق لعرضها", en: "Sent a GIF — update the app to view it" },
};
const written = (n: number) => LINES.find(([line]) => line === n)![4];
const seen = (n: number, language: "vi" | "ar" | "en") => SEEN[n]?.[language] ?? written(n);

describe("a chat that people with different languages read", () => {
  it("shows each of them the server's lines in their language, and everybody the words of the others as they are", async () => {
    const answers = await inEachLanguage(messagingRouter, chat(), { path: `/threads/${CHAT}/messages` });
    for (const language of ["vi", "ar", "en"] as const) {
      const messages = answers[language].messages as Row[];
      assert.equal(messages.length, LINES.length);
      for (const shown of messages) {
        const n = Number(shown.id.slice(-2));
        assert.equal(shown.body, seen(n, language), `line ${n} for ${language}`);
        assert.equal(shown.displayBody, shown.body, `line ${n}: what a bubble draws`);
        if (shown.originalBody !== null) assert.equal(shown.originalBody, shown.body, `line ${n}: what its sender's bubble draws`);
        assert.equal(shown.replyToBody, n === 6 ? seen(2, language) : n === 7 ? "Call failed" : null, `what line ${n} answers`);
      }
      // The app offers to call back by this word, because "video" is not in the Arabic line.
      assert.deepEqual(messages.filter((shown) => "callKind" in shown).map((shown) => [Number(shown.id.slice(-2)), shown.callKind]), language === "en" ? [] : [[3, "voice"], [2, "video"], [1, "voice"]]);
      const meetup = messages.find((shown) => shown.id === message(9))!.card;
      assert.deepEqual([meetup.status, meetup.projection.title, meetup.projection.subtitle], ["cancelled", "Voice call", { vi: "Đã hủy · Hang Be · 1 tháng 11, 2026, 12:40", ar: "أُلغي · Hang Be · 1 نوفمبر 2026، 12:40", en: "Cancelled · Hang Be · 1 November 2026, 12:40" }[language]]);
    }
  });

  it("shows them so by every other way: the inbox, saved messages, an old version, the drawer, search, a quote, a group's chat", async () => {
    const inbox = await inEachLanguage(messagingRouter, chat(), { path: "/me/threads" });
    const saved = await inEachLanguage(messagingRouter, chat(), { path: "/me/saved-messages" });
    const edits = await inEachLanguage(messagingRouter, chat(), { path: `/threads/${CHAT}/messages/${message(9)}/edits` });
    const drawer = await inEachLanguage(kindsRouter, chat(), { path: `/threads/${CHAT}/drawer?tab=PLACES` });
    const found = await inEachLanguage(searchRouter, chat(), { path: "/telegraph/search?q=call" });
    const group = await inEachLanguage(groupChatRouter, chat(), { path: `/trips/${TRIP}/chat` });
    for (const language of ["vi", "ar", "en"] as const) {
      const preview = (thread: Row) => [thread.title, thread.lastMessagePreview.body, thread.lastMessagePreview.displayBody];
      assert.deepEqual(inbox[language].threads.map(preview), [
        // A trip that somebody called "Mom's Circle" keeps its name; the chat of a circle was named by us.
        ["Mom's Circle", seen(11, language), seen(11, language)],
        [{ vi: "Vòng kết nối tin cậy của Bob", ar: "دائرة \u2068Bob\u2069 الموثوقة", en: "Bob's Trusted Circle" }[language], ...Array(2).fill({ vi: "Cuộc gọi thoại · 4 phút", ar: "مكالمة صوتية · \u20684 دقائق\u2069", en: "Voice call · 4 min" }[language])],
      ]);
      assert.deepEqual(saved[language].saved.map((one: Row) => one.body), [9, 5, 2].map((n) => seen(n, language)));
      assert.equal(edits[language].currentBody, seen(9, language));
      assert.deepEqual(drawer[language].items.map((one: Row) => [one.id, one.title]), [[message(10), JSON.parse(seen(10, language)).payload.label]]);
      const hits = new Map(found[language].hits.map((hit: Row) => [hit.messageId, hit.snippet]));
      assert.deepEqual([1, 2, 5, 9].map((n) => hits.get(message(n))), [1, 2, 5, 9].map((n) => seen(n, language)), "found by the stored English, shown to the reader");
      assert.deepEqual(group[language].messages.map((one: Row) => one.body), LINES.map(([n]) => seen(n, language)));
      const quoted = async (n: number) => (await replyQuoteForSender(makeFakeClient(chat()), { threadId: CHAT, viewerId: ME, replyToId: message(n), clientHeaders: { "accept-language": language } }) as Row).replyToBody;
      assert.deepEqual([await quoted(2), await quoted(5), await quoted(9), await quoted(10), await quoted(11)], [2, 5, 9, 10, 11].map((n) => seen(n, language)));
    }
    // The titles that nobody chose, and those that somebody did.
    assert.deepEqual([["Trip Chat", "trip"], ["Trip Chat", "group"], ["Linh's Circle", "circle"], ["Linh's Circle", "trip"], ["Circle's Trusted Circle", "circle"], ["Voice call", "circle"]].map(([title, kind]) => threadTitleForReader("vi", title!, kind)),
      ["Trò chuyện chuyến đi", "Trip Chat", "Vòng kết nối của Linh", "Linh's Circle", "Vòng kết nối tin cậy", "Voice call"]);
    // Inside one chat people search for what they read.
    const [own, foreign] = [await inEachLanguage(kindsRouter, chat(), { path: `/threads/${CHAT}/search?q=${encodeURIComponent("cuộc gọi")}` }), await inEachLanguage(kindsRouter, chat(), { path: `/threads/${CHAT}/search?q=missed%20video` })];
    assert.deepEqual([own.vi.results.length, own.en.results.length, foreign.vi.results.length, foreign.en.results.length], [3, 0, 0, 1]);
  });

  it("gives the sentences inside a booking card to each reader, and its chat no name of a person", async () => {
    const tables = chat();
    tables.rent_buddy_bookings = [{ id: GEM, traveler_id: ME, buddy_id: BOB, category: "nightlife", city: "Hanoi", booking_date: "2026-11-05", status: "confirmed" }];
    tables.messages!.push({ id: message(12), thread_id: CHAT, sender_id: BOB, msg_type: "booking_card", subtype: "booking_status_confirmed", body: JSON.stringify({ booking_id: GEM, status: "confirmed", cancellation_policy: POLICY, safety_reminder: REMINDER }), deleted_at: null, created_at: at(12) });
    const answers = await inEachLanguage(messagingRouter, tables, { path: `/threads/${CHAT}/messages` });
    const card = (language: "vi" | "ar" | "en") => JSON.parse(answers[language].messages.find((shown: Row) => shown.id === message(12)).body);
    assert.equal(JSON.stringify(card("en")), JSON.stringify({ booking_id: GEM, status: "confirmed", cancellation_policy: POLICY, safety_reminder: REMINDER, cardSchemaVersion: 1, title: "nightlife in Hanoi", date: "2026-11-05", currentStatus: "confirmed" }));
    assert.deepEqual([card("vi").title, card("vi").cancellation_policy, card("vi").safety_reminder], ["Giải trí về đêm ở Hanoi", tr("vi", "chat.bookingPolicy"), tr("vi", "chat.bookingReminder")]);
    assert.deepEqual([card("ar").title, card("ar").status, card("ar").currentStatus], ["\u2068الحياة الليلية\u2069 في \u2068Hanoi\u2069", "confirmed", "confirmed"]);
  });

  it("names what was shared without a name, and reads the codes under it", async () => {
    const id = (n: number) => uuid("7", n);
    const tables: Tables = {
      ...chat(),
      trips: [{ id: TRIP, owner_id: ME, title: null, destination_city: "Hue", status: "upcoming", visibility: "private" }],
      rent_buddy_bookings: [{ id: id(1), traveler_id: ME, buddy_id: BOB, category: null, city: null, booking_date: "2026-11-05", status: "confirmed" }],
      route_plans: [{ id: id(2), owner_user_id: ME, title: null, route_style: "low_walking", status: "active", is_approximated: true }],
      layover_sessions: [{ id: id(3), user_id: ME, manual_city: "Doha", status: "active" }],
      buddy_services: [{ id: id(4), buddy_id: ME, category: "food", title: null, hourly_rate_usd: 25.5, is_active: true, approved: true }],
      neighborhood_areas: [{ id: id(5), name: null, city_name: "Hanoi", country: "Vietnam", confidence: "high" }],
      user_stamps: [{ id: id(6), user_id: ME, stamp_definition_id: id(7), stamp_definitions: { slug: "verified_traveler" }, visibility: "public", city: null, country: null, source_type: "manual", earned_at: at(1) }],
      stamp_definitions: [{ id: id(7), slug: "verified_traveler", name: "Verified Traveler" }],
      highlights: [{ id: id(8), owner_id: ME, caption: "", visibility: "public", expires_at: "2099-01-01T00:00:00Z" }],
    };
    const refs = [["TRIP", TRIP], ["BOOKING", id(1)], ["ROUTE", id(2)], ["LAYOVER_PLAN", id(3)], ["BUDDY_SERVICE", id(4)], ["NEIGHBORHOOD", id(5)], ["STAMP", id(6)], ["HIGHLIGHT", id(8)]].map(([objectType, objectId]) => ({ objectType, objectId }));
    const answers = await inEachLanguage(shareRouter, tables, { method: "POST", path: `/threads/${CHAT}/share-projections`, body: { refs } });
    const lines = (language: "vi" | "ar" | "en") => answers[language].projections.map((one: Row) => [one.objectType, one.projection?.title, one.projection?.subtitle]);
    assert.deepEqual(lines("en"), [
      ["TRIP", "Trip", "Hue"], ["BOOKING", "Buddy in town", "2026-11-05"], ["ROUTE", "Route", "low_walking · approximate"], ["LAYOVER_PLAN", "Layover in Doha", null],
      ["BUDDY_SERVICE", "Buddy service", "food · $25.5/hr"], ["NEIGHBORHOOD", "Neighborhood", "Hanoi, Vietnam"], ["STAMP", "Verified Traveler", null], ["HIGHLIGHT", "Highlight", null],
    ]);
    assert.deepEqual(lines("vi"), [
      ["TRIP", "Chuyến đi", "Hue"], ["BOOKING", "Bạn đồng hành trong thành phố", "2026-11-05"], ["ROUTE", "Tuyến đường", "ít đi bộ · ước chừng"], ["LAYOVER_PLAN", "Quá cảnh ở Doha", null],
      ["BUDDY_SERVICE", "Dịch vụ bạn đồng hành", "ẩm thực · $25,5/giờ"], ["NEIGHBORHOOD", "Khu phố", "Hanoi, Vietnam"], ["STAMP", tr("vi", "stampName.verified_traveler"), null], ["HIGHLIGHT", "Khoảnh khắc nổi bật", null],
    ]);
    assert.doesNotMatch(lines("ar").flat().filter((text: string | null) => text && !/^[A-Z_]+$|^\d/.test(text)).join(" ").replace(/Hue|Doha|Hanoi, Vietnam/g, ""), /[A-Za-z]/);
  });

  it("explains the safety bar, what is shared and the recap to each member", async () => {
    const needsHelp = { id: message(13), thread_id: CHAT, sender_id: BOB, msg_type: "safety", subtype: "need_help", body: JSON.stringify({ kind: "SAFETY", envelopeVersion: "1", payload: { kind: "need_help", label: "I need help" } }), deleted_at: null, created_at: at(13) };
    const headsUp = { ...needsHelp, id: message(14), subtype: "heads_up", body: JSON.stringify({ kind: "SAFETY", envelopeVersion: "1", payload: { kind: "heads_up", label: "Careful" } }) };
    const allClear = { ...needsHelp, id: message(15), subtype: "all_clear", body: JSON.stringify({ kind: "SAFETY", envelopeVersion: "1", payload: { kind: "all_clear", label: "Fine" } }), created_at: at(15) };
    const now = { created_at: new Date().toISOString() };
    const cases: [Row[], string, "helpOpen" | "headsUpOpen" | "headsUpExpired" | "allClear" | "noSignal"][] = [
      [[needsHelp], "Somebody in this conversation asked for help and no ALL CLEAR has been posted. This mode does not expire with time; it is cleared by a person saying so.", "helpOpen"],
      [[{ ...headsUp, ...now }], "Somebody in this conversation raised a heads-up that has not been cleared.", "headsUpOpen"],
      [[headsUp], "A heads-up was raised more than 60 minutes ago and nothing has been raised since, so the conversation is back to normal.", "headsUpExpired"],
      [[needsHelp, allClear], "The last safety signal in this conversation was an ALL CLEAR.", "allClear"], [[], "No safety signal has been raised in this conversation.", "noSignal"],
    ];
    for (const [rows, english, key] of cases) {
      const answers = await inEachLanguage(coordinationRouter, { ...chat(), messages: rows }, { path: `/threads/${CHAT}/safety-mode` });
      const minutes = /more than (\d+) minutes/.exec(answers.en.reason)?.[1];
      assert.equal(answers.en.reason, minutes ? english.replace("60", minutes) : english);
      assert.equal(answers.vi.reason, tr("vi", `conversation.${key}`, { min: `${minutes} phút` }));
      assert.doesNotMatch(answers.ar.reason, /[A-Za-z]/);
      assert.deepEqual([answers.vi.mode, answers.ar.signals], [answers.en.mode, answers.en.signals], "what the app decides by stays the same");
    }

    const tables = chat();
    tables.rent_buddy_bookings = [{ id: GEM, traveler_id: ME, buddy_id: BOB, category: "food", city: "Hue", booking_date: "2020-01-02", status: "completed" }];
    tables.collections = [{ id: "k1", owner_id: ME }, { id: "k2", owner_id: BOB }];
    tables.collection_items = ["k1", "k2"].map((collection_id) => ({ collection_id, entity_type: "place", entity_id: uuid("6"), saved_at: at(1) }));
    const shared = await inEachLanguage(sharedContextRouter, tables, { path: `/threads/${CHAT}/shared-context` });
    const titles = (language: "vi" | "ar" | "en") => [shared[language].collapsedSummary, ...["unresolved", "past"].flatMap((band) => shared[language].sharedContext[band].map((one: Row) => one.title))];
    assert.deepEqual(titles("en"), ["2 shared plans · 1 past item", "Saved by both — place", "Mom's Circle", "food in Hue"]);
    assert.deepEqual(titles("vi"), ["2 kế hoạch chung · 1 mục đã qua", "Cả hai đã lưu — địa điểm", "Mom's Circle", "Ẩm thực ở Hue"]);
    assert.deepEqual(titles("ar"), ["خطتان مشتركتان · عنصر سابق واحد", "محفوظ لدى الطرفين — \u2068مكان\u2069", "Mom's Circle", "\u2068الطعام والأسواق\u2069 في \u2068Hue\u2069"]);
  });

  it("sums a finished plan up, names a plan without a title, and says where a saved memory came from", async () => {
    const plan = { creator_id: ME, title: null, visibility: "private", trip_id: null, circle_owner_id: null, chat_thread_id: CHAT, status: "confirmed" };
    const photo = { id: message(16), thread_id: CHAT, sender_id: BOB, msg_type: "media", subtype: null, body: null, media_type: "image", media_url: "post-media/a.jpg", deleted_at: null, created_at: at(16) };
    const done = { ...chat(), meetups: [{ ...plan, id: MEETUP, starts_at: at(0), ends_at: at(59) }], messages: [photo], meetup_invites: [{ meetup_id: MEETUP, user_id: BOB, status: "going" }] };
    const recap = await inEachLanguage(memoryRouter, done, { path: `/threads/${CHAT}/recap?curation=photos` });
    const told = (language: "vi" | "ar" | "en") => [recap[language].headline, recap[language].choices.items[0].label];
    assert.deepEqual([told("en"), told("vi"), told("ar")], [["2 people · 1 photo", "Photo"], ["2 người · 1 ảnh", "Ảnh"], ["شخصان · صورة واحدة", "صورة"]]);

    const hour = 3_600_000, ahead = { ...chat(), meetups: [{ ...plan, id: MEETUP, starts_at: new Date(Date.now() + hour).toISOString(), ends_at: new Date(Date.now() + 2 * hour).toISOString() }] };
    const view = await inEachLanguage(coordinationRouter, ahead, { path: `/threads/${CHAT}/coordination` });
    assert.deepEqual([view.en, view.vi, view.ar].map((answer) => answer.coordination.plan.title), ["Plan", "Kế hoạch", "خطة"]);

    const memory = { ...chat(), memories: [{ id: GEM, owner_id: ME, state: "draft" }], telegraph_memory_sources: [{ memory_id: GEM, message_id: message(5) }] };
    const source = await inEachLanguage(memoryRouter, memory, { path: `/me/memory-drafts/${GEM}/source` });
    assert.deepEqual([source.en, source.vi, source.ar].map((answer) => [answer.source.label, answer.source.body]), [["Saved message from Telegraph", "Call failed"], ["Tin nhắn đã lưu từ Telegraph", "Call failed"], ["رسالة محفوظة من تلغراف", "Call failed"]]);
  });
});

// ── Rent a Buddy ──

const BUDDY = uuid("1"), RUNNING = uuid("3"), LAYOVER = uuid("3", 2);
const POLICY_REPLY = "Your refund request is under review. Payment disputes must be filed within 72 hours of booking completion.";
const buddyWorld = (): Tables => ({
  feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }], blocks: [], rent_buddy_reviews: [], rent_buddy_user_limits: [], rent_buddy_applications: [], rent_buddy_training_checklist: [], rent_buddy_support_reports: [], rent_buddy_safety_events: [],
  profiles: [ME, BOB].map((id) => ({ id, handle: id === ME ? "alice" : "bob", name: null, account_status: "active", trust_score: 80, phone_verified: true, date_of_birth: "1990-01-01" })),
  rent_buddy_profiles: [{ id: BUDDY, user_id: BOB, display_name: "Linh", status: "active", admin_status: "active", city: "Hanoi", country: "VN", categories: ["nightlife"], hourly_rate_usd: 20, languages: ["en"], buddy_level: "new" }],
  rent_buddy_bookings: [
    { id: RUNNING, buddy_id: BUDDY, traveler_id: ME, status: "in_progress", city: "Hanoi", category: "nightlife", booking_date: "2027-01-02", start_time: "18:00", duration_h: 2, notes: "Public meeting place: my own words", payment_mode: "deposit_plus_cash", total_usd: 40, created_at: at(1) },
    { id: LAYOVER, buddy_id: BUDDY, traveler_id: ME, status: "confirmed", city: "Hanoi", category: "layover", booking_date: "2027-01-02", start_time: "18:00", duration_h: 2, notes: "Public meeting place: Arrivals hall\nI am okay", payment_mode: "full_in_app", total_usd: 60, created_at: at(2) },
  ],
  rent_buddy_admin_response_templates: [
    { id: "t1", category: "refund_request", is_active: true, title: "Refund Request Received", body: POLICY_REPLY },
    { id: "t2", category: "other", is_active: true, title: "Support Request Received", body: "We rewrote this one." },
  ],
  rent_buddy_city_rollouts: Object.keys(STATUS_SAYS).map((status) => ({ id: status, city: `City ${status}`, status, country: "VN" })),
  rent_buddy_earnings_ledger: [{ id: "l1", booking_id: RUNNING, buddy_user_id: BOB, total_booking_usd: 40, is_estimated: true, created_at: at(1) }],
  rent_buddy_fee_rules: [{ buddy_level: "new", platform_fee_basis_points: 1000, traveler_service_fee_usd: 0 }],
  rent_buddy_launch_controls: [{ id: "c1", country_code: "VN", city: "Hanoi", category: null, enabled: true, waitlist_only: false }],
});
const STATUS_SAYS: Record<string, string> = {
  public_mvp: "Rent a Buddy is live in {city}!", waitlist_only: "Rent a Buddy is coming to {city} — join the waitlist to be first!", paused: "Rent a Buddy in {city} is temporarily paused. Check back soon.",
  buddy_applications_open: "Rent a Buddy is accepting Buddy applications in {city}. Traveler bookings open soon.", internal_testing: "Rent a Buddy is in testing in {city}. Join the waitlist for beta access.",
  beta_testing: "Rent a Buddy is in beta in {city}. Check your beta invitation status.", suspended: "Rent a Buddy is not available in {city} at this time.", disabled: "Rent a Buddy is not available in {city} yet.",
};

/** Words that only an English sentence has. Names, codes and the few words the translations keep are taken out first. */
const ENGLISH = /\b(?:the|your|you|and|are|was|for|with|this|that|have|not|booking|payment|refund|meetup|traveler|safety|please)\b/i;
const inLanguage = (language: "vi" | "ar", text: string) => {
  const rest = text.replace(/Rent a Buddy|Portava|City \w+|Hanoi/g, "");
  assert.doesNotMatch(rest, language === "ar" ? /[A-Za-z]/ : ENGLISH, `${language}: ${text}`);
};

describe("Rent a Buddy", () => {
  it("says its rules, checklists, sections and safety steps in the reader's language", async () => {
    const asks: [Router, Ask, places: (answer: any) => string[]][] = [
      [rentABuddyRouter, { path: "/rent-a-buddy/me/training-checklist" }, (a) => a.checklist.map((one: Row) => one.label)],
      [rentABuddyRouter, { path: "/rent-a-buddy/me/posting-defaults" }, (a) => [a.safetyNote]],
      [rentABuddyRouter, { path: "/rent-a-buddy/me/eligibility" }, (a) => Object.values(a.disclaimers)],
      [rentABuddyRouter, { path: "/rent-a-buddy/availability/location?country=VN&city=Hanoi" }, (a) => Object.values(a.disclaimers)],
      [rentABuddyRouter, { path: `/rent-a-buddy/bookings/${LAYOVER}` }, (a) => [a.policyText]],
      [rentABuddyRouter, { method: "POST", path: `/rent-a-buddy/bookings/${RUNNING}/safety/emergency-phrase`, body: {} }, (a) => [a.prompt, ...a.options.map((one: Row) => one.label)]],
      [marketplaceRouter, { path: "/rent-a-buddy/sections?city=Hanoi" }, (a) => a.sections.map((one: Row) => one.title)],
      [specRouter, { as: BOB, path: "/rent-a-buddy/me/profile/checklist" }, (a) => a.checklist.map((one: Row) => one.label)],
    ];
    for (const [router, ask, places] of asks) {
      const answers = await inEachLanguage(router, buddyWorld(), ask);
      assert.ok(places(answers.en).length > 0 && places(answers.en).every((text) => Object.values((en as unknown as Catalog).buddy!).includes(text)), `${ask.path} in English: ${places(answers.en)}`);
      for (const language of ["vi", "ar"] as const) {
        assert.deepEqual(places(answers[language]).length, places(answers.en).length);
        places(answers[language]).forEach((text) => inLanguage(language, text));
        // Everything else in the answer is the same: ids, keys, flags.
        const without = (answer: any) => { let text = JSON.stringify(answer); for (const place of places(answer)) text = text.replace(JSON.stringify(place), '""'); return text; };
        if (!ask.path.includes(LAYOVER)) assert.equal(without(answers[language]), without(answers.en));
      }
    }
    const price = await inEachLanguage(marketplaceRouter, buddyWorld(), { path: "/rent-a-buddy/pricing/suggestion?city=Hanoi&category=nightlife" });
    assert.match(price.en.label, /^Suggested range: \$\d+–\$\d+ for nightlife in Hanoi$/);
    assert.match(price.vi.label, /^Khoảng giá gợi ý: \$\d+–\$\d+ cho giải trí về đêm ở Hanoi$/);
  });

  it("says whether it is offered in a city", async () => {
    for (const [status, english] of Object.entries(STATUS_SAYS)) {
      const answers = await inEachLanguage(rolloutRouter, buddyWorld(), { path: `/rent-buddy/launch-status?city=${encodeURIComponent(`City ${status}`)}` });
      assert.equal(answers.en.message, english.replace("{city}", `City ${status}`));
      assert.ok(answers.vi.message.includes(`City ${status}`) && answers.vi.message !== answers.en.message);
      inLanguage("vi", answers.vi.message);
      inLanguage("ar", answers.ar.message);
      assert.equal(answers.vi.status, status);
    }
  });

  it("puts only our line of a layover's notes into the reader's language, and only a reply of support that nobody rewrote", async () => {
    const answers = await inEachLanguage(rentABuddyRouter, buddyWorld(), { path: "/rent-a-buddy/bookings" });
    const notes = (language: "vi" | "ar" | "en") => answers[language].bookings.map((one: Row) => one.notes);
    assert.deepEqual(notes("en"), ["Public meeting place: Arrivals hall\nI am okay", "Public meeting place: my own words"]);
    assert.deepEqual(notes("vi"), ["Địa điểm gặp công cộng: Arrivals hall\nI am okay", "Public meeting place: my own words"]);
    const reply = async (category: string) => {
      const told = await inEachLanguage(rentABuddyRouter, buddyWorld(), { method: "POST", path: `/rent-a-buddy/bookings/${RUNNING}/support/report`, body: { category, details: "Contact support" } });
      assert.equal(told.vi.report.details, "Contact support", "what the traveller wrote");
      return [told.en.templateResponse, told.vi.templateResponse];
    };
    assert.deepEqual(await reply("refund_request"), [{ title: "Refund Request Received", body: POLICY_REPLY }, { title: tr("vi", "buddy.reply_refund_request"), body: tr("vi", "buddy.replyBody_refund_request") }]);
    assert.deepEqual((await reply("other"))[1], { title: tr("vi", "buddy.reply_other"), body: "We rewrote this one." });
    // An offer's `message` is what its Buddy wrote, also when it is a sentence of ours.
    const offer = { offer: { message: "Contact support" }, label: "I am okay" };
    assert.deepEqual((buddyAnswerForReader("vi", { offer: offer.offer }) as Row).offer, offer.offer);
  });

  it("says to a Buddy what the shown money is and is not", async () => {
    const summary = await inEachLanguage(marketplaceRouter, buddyWorld(), { as: BOB, path: "/rent-a-buddy/me/earnings/summary" });
    assert.equal(summary.en.warning, "All figures are estimates. No payment has been collected: in-app charging is not connected, so every collected total is 0. Cash balance is tracked but not charged. Payout system not connected.");
    assert.equal(summary.vi.warning, ["allEstimates", "nothingCollected", "cashNotCharged", "payoutsNotConnected"].map((key) => tr("vi", `buddyMoney.${key}` as "buddyMoney.allEstimates")).join(" "));
    const [dashboard, ledger] = [await inEachLanguage(rentABuddyRouter, buddyWorld(), { as: BOB, path: "/rent-a-buddy/dashboard/earnings/summary" }), await inEachLanguage(marketplaceRouter, buddyWorld(), { as: BOB, path: "/rent-a-buddy/me/earnings/ledger" })];
    assert.deepEqual([dashboard.en.warning, dashboard.en.taxNote, ledger.en.ledger[0].warning], [en.buddyMoney.nothingCollected, en.buddyMoney.taxNote, "Estimated — payout not processed"]);
    for (const answer of [summary.ar.warning, dashboard.ar.warning, dashboard.ar.taxNote, ledger.ar.ledger[0].warning]) inLanguage("ar", answer);
    assert.deepEqual([dashboard.vi.taxNote, ledger.vi.ledger[0].warning], [tr("vi", "buddyMoney.taxNote"), tr("vi", "buddyMoney.notPaidOut")]);
    const paid = "Bookings paid in app show what was credited to you, after commission, refunds and disputes. Other bookings, and the fee shown, are estimates. Cash balance is tracked but not charged.";
    assert.equal((buddyAnswerForReader("vi", { warning: paid }) as Row).warning, `${tr("vi", "buddyMoney.someCollected")} ${tr("vi", "buddyMoney.cashNotCharged")}`);
  });
});

// ── Paying, and getting money back ──

const BOOKING = uuid("5"), PAY = `/rent-a-buddy/bookings/${BOOKING}/payment`;
async function shop() {
  const env = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
  const fake = createFakePaymentProvider({ env }), tax = createFakeTaxProvider({ env }), store = createMemoryStore();
  let n = 0;
  const deps: PaymentSliceDeps = {
    provider: enforcePaymentPolicy(guardPaymentProvider(fake, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }), tax, store, ledger: createMemoryLedger(),
    paymentsOperational: () => ({ operational: true, reason: "ok" }), bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: () => `id-${++n}`, now: () => new Date("2026-08-10T12:00:00.000Z"),
  };
  store.bookings.set(BOOKING, {
    bookingId: BOOKING, status: "confirmed", paymentStatus: "not_required", travelerId: ME, buddyProfileId: BUDDY, buddyUserId: BOB, serviceCountry: "US", serviceMinor: 4000, currency: "USD",
    startsAt: "2026-08-20T01:00:00.000Z", startBasis: "earliest_possible", completedAt: null, disputeWindowExpiresAt: null, isTestBooking: false, paymentMode: "full_in_app",
  });
  const router = createRentABuddyPaymentsRouter(() => deps);
  const heard = async () => { for (const delivery of fake.control.webhooks.deliver()) assert.equal((await processPaymentWebhook(deps, delivery)).httpStatus, 200); };
  const account = await inEachLanguage(router, buddyWorld(), { as: BOB, method: "POST", path: "/rent-a-buddy/me/payouts/onboarding", body: { country: "US", settlementCurrency: "USD" } });
  fake.control.setRecipientOnboarding(account.en.recipientRef, "verified");
  await heard();
  return { router, deps, store, heard };
}

describe("a booking that is paid in the app", () => {
  it("has a quote, a payment and a refund that each person can read", async () => {
    const { router } = await shop();
    const { vi: quoted, ar: arabic, en: english } = await inEachLanguage(router, buddyWorld(), { path: `${PAY}/quote?tipMinor=500` });
    assert.deepEqual(english.quote.lines.map((line: Row) => line.label), [
      "Service price", "Tip (100% to your Buddy, no platform commission)", "Tax", "Total charged now", "Portava commission (10% of the service price, paid from it — not added to your total)", "Your Buddy receives (service after commission, plus any tip)",
    ]);
    assert.equal(english.quote.refundPolicy, en.buddyMoney.refundPolicy);
    assert.equal(quoted.quote.lines[4].label, "Hoa hồng của Portava (10% giá dịch vụ, trích từ giá đó — không cộng thêm vào tổng của bạn)");
    for (const text of [...arabic.quote.lines.map((line: Row) => line.label), arabic.quote.refundPolicy]) inLanguage("ar", text);
    assert.deepEqual(quoted.quote.lines.map(({ label: _label, ...line }: Row) => line), english.quote.lines.map(({ label: _label, ...line }: Row) => line), "the amounts are the same");

    // Paying is not repeated: each of them pays for a booking of their own, and asks twice for the money back.
    const told = { vi: [] as string[], ar: [] as string[], en: [] as string[] };
    for (const language of ["vi", "ar", "en"] as const) {
      const { router: till, heard, store } = await shop();
      const say = async (path: string, body: Row) => (await answersInTurn(till, [language], { method: "POST", path: PAY + path, body }))[0]!.message;
      await say("/checkout", {});
      told[language].push(await say("/confirm", { paymentMethodRef: "fake_pm_card" }));
      await heard();
      told[language].push(await say("/refund", { trigger: "cancelled_before_service" }), await say("/refund", { trigger: "cancelled_before_service" }));
      assert.equal(store.refunds.size, 1, "one refund, however often it is asked for");
    }
    assert.deepEqual(told.en, ["Payment submitted. Your booking is marked paid when the payment provider confirms it.", "Refund issued. It is final when the payment provider confirms it.", "This refund was already issued."]);
    for (const language of ["vi", "ar"] as const) assert.deepEqual(told[language], [tr(language, "buddyMoney.paymentSubmitted"), tr(language, "buddyMoney.refundIssued"), tr(language, "buddyMoney.refundIssuedBefore")]);
    // Two sentences of the refund code behind one another.
    const both = "Refund issued. It is final when the payment provider confirms it. Another payment attempt for this booking is still open with the payment provider and may still go through. Ask again shortly to have it cancelled.";
    assert.equal((buddyAnswerForReader("vi", { message: both }) as Row).message, `${tr("vi", "buddyMoney.refundIssued")} ${tr("vi", "buddyMoney.stillOpen")}`);
  });

  it("keeps a refund request in English for support, and reads it to the traveller", async () => {
    const { deps } = await shop();
    const queue: RefundRequestRow[] = [];
    const requests: RefundRequestStore = {
      list: async () => ({ ok: true, value: queue }), insert: async (row) => { queue.push(row); return { ok: true }; }, note: async (held, patch) => { Object.assign(queue.find((row) => row.id === held.id)!, patch); return { ok: true }; },
      say: async (held, patch) => { Object.assign(queue.find((row) => row.id === held.id)!, patch); return { ok: true }; }, pass: async () => ({ ok: true }), waiting: async () => ({ ok: true, value: [] }),
    };
    const router = createRefundRequestsRouter(() => deps, () => requests), path = `/rent-a-buddy/bookings/${BOOKING}/refund-request`;
    const [asked] = await answersInTurn(router, ["vi", "ar", "en"], { method: "POST", path, body: { reason: "no_show", details: "I waited an hour.\nReason: Something else" } });
    assert.equal(asked!.request.details, "Lý do: Bạn đồng hành không đến\nI waited an hour.\nReason: Something else");
    await answersInTurn(router, ["vi", "ar", "en"], { method: "POST", path, body: { reason: "wrong_charge", details: "Paid twice" } });
    assert.equal(queue[0]!.details, "Reason: The Buddy did not come\nI waited an hour.\nReason: Something else\n\nAdded 2026-08-10 12:00 UTC: Reason: The amount or the number of payments is wrong\nPaid twice", "stored for support");
    const read = await inEachLanguage(router, buddyWorld(), { path });
    assert.equal(read.en.request.details, queue[0]!.details);
    assert.equal(read.vi.request.details, "Lý do: Bạn đồng hành không đến\nI waited an hour.\nReason: Something else\n\nBổ sung lúc 2026-08-10 12:00 UTC: Lý do: Số tiền hoặc số lần thanh toán không đúng\nPaid twice");
    assert.match(read.ar.request.details, /^السبب: \u2068لم يحضر الرفيق\u2069\nI waited an hour\.\nReason: Something else\n\nأُضيف في/);
    for (const reason of Object.values(REFUND_REASONS)) assert.notEqual(refundDetailsForReader("vi", `Reason: ${reason}`), `Reason: ${reason}`, `a new reason needs its translation: ${reason}`);
    assert.equal(refundDetailsForReader("vi", "Added by Portava: this booking was cancelled, and money was taken for it."), tr("vi", "refundRequest.addedByPortava"));
    // Written into the same queue by hand, in the report form.
    assert.equal(refundDetailsForReader("vi", "Reason: my own words"), "Reason: my own words");
  });
});

/** The same request several times, for one that changes what the next one finds. */
async function answersInTurn(router: Router, languages: readonly ServerLocale[], ask: Ask): Promise<Row[]> {
  const db = makeFakeClient(buddyWorld());
  _setTestClient(db as never, true);
  _setTestServiceClient(db as never);
  const app = await startRouter(router), answers: Row[] = [];
  for (const language of languages) {
    const response = await fetch(app.base + ask.path, { method: ask.method, body: JSON.stringify(ask.body), headers: { authorization: `Bearer ${ME}`, "accept-language": language, "content-type": "application/json", "idempotency-key": "one-request" } });
    const body = await response.json() as Row;
    assert.ok(response.status < 300, `${ask.path}: ${response.status} ${JSON.stringify(body)}`);
    answers.push(body);
  }
  await app.close();
  return answers;
}

// ── The language files ──

const MINE = ["buddy", "buddyCategory", "buddyMoney", "chat", "chatTitle", "conversation", "refundRequest", "sharedCard"] as const;

describe("the texts of chats and of Rent a Buddy", () => {
  it("have no English word left in them", () => {
    const kept = /Portava|Telegraph|GIF|UTC|escort|video|album|hashtag|beta|tip\b/gi;
    for (const [language, catalog] of [["vi", vi], ["ar", ar]] as [string, unknown][]) for (const namespace of MINE) for (const [key, entry] of Object.entries((catalog as Catalog)[namespace]!)) {
      for (const text of typeof entry === "string" ? [entry] : Object.values(entry as PluralEntry)) {
        const rest = text.replace(/\{\w+\}/g, "").replace(language === "ar" ? /Portava|GIF|UTC/g : kept, "");
        assert.doesNotMatch(rest, language === "ar" ? /[A-Za-z]/ : new RegExp(ENGLISH.source, "i"), `${language} ${namespace}.${key}: ${text}`);
      }
    }
  });

  it("are found for every sentence that the code writes, so that a changed or a new one is noticed", () => {
    const sources: [namespace: string, file: string, fields: string[], except?: RegExp][] = [
      ["chatTitle", "src/lib/displayName.ts", ["circleThreadTitle"]],
      ["buddy", "src/lib/rentaBuddyScanner.ts", ["POLICY_TEXT"]],
      ["buddy", "src/routes/rentABuddy.ts", ["DISCLAIMER_MAIN", "DISCLAIMER_ADULT_SERVICE", "DISCLAIMER_EMERGENCY", "TRAINING_CHECKLIST_ITEMS", "prompt", "safetyNote"]],
      ["buddy", "src/routes/rentABuddyRollout.ts", ["statusToMessage"]],
      ["buddy", "src/routes/rentABuddySpec.ts", ["checklist"]],
      ["buddy", "src/routes/rentABuddyMarketplace.ts", ["sections"]],
      ["buddy", "src/services/rentBuddy/PricingService.ts", ["label"]],
      ["buddyMoney", "src/routes/rentABuddy.ts", ["taxNote"]],
      ["buddyMoney", "src/routes/rentABuddyMarketplace.ts", ["LEDGER_NOT_SETTLED_WARNING", "LEDGER_CREDITED_NOTE"]],
      ["buddyMoney", "src/lib/rentBuddyCollectedMoney.ts", ["NOTHING_COLLECTED_WARNING", "SOME_COLLECTED_WARNING"]],
      ["buddyMoney", "src/services/payments/bookingPayments/bookingQuote.ts", ["label"]],
      ["buddyMoney", "src/services/payments/bookingPayments/refunds.ts", ["message", "STILL_OPEN"], /could not be refunded yet|^Only the Buddy or support|^We can't tell/],
      ["buddyMoney", "src/services/payments/bookingPayments/checkout.ts", ["message"], /declined/],
      ["conversation", "src/services/telegraph/memoryNotes.ts", ["push:0"], /^7 video$/], // the same word in Vietnamese
      ["conversation", "src/services/telegraph/sharedContext.ts", ["push:0"], /^[A-Z_]+$|unavailable$/],
    ];
    const lost: string[] = [];
    for (const [namespace, file, fields, except] of sources) {
      const sentences = keptSentences(file, fields).filter((text) => !/^[a-z\d_]+$/.test(text) && !except?.test(text));
      assert.ok(sentences.length > 0, `nothing found in ${file}`);
      for (const text of sentences) for (const language of ["vi", "ar", "ko", "zh"] as const) if (storedText(language, namespace, text) === text) lost.push(`${language} ${namespace}: ${text} (${file})`);
    }
    assert.deepEqual(lost, []);
  });
});
