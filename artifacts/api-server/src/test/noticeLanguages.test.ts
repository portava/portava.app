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
import { vi } from "../i18n/catalogs/vi/index.js";
import { ar } from "../i18n/catalogs/ar/index.js";
import { SERVER_LOCALES, tr, type Catalog, type MessageKey, type PluralEntry, type ServerLocale } from "../i18n/index.js";
import { REDACTION_MARKS } from "../compass/CompassNotificationEngine.js";
import { _setTestFetch } from "../lib/push.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { runOnce as runTripReminders } from "../server/trips/projectionWorkers/tripReminderScheduler.js";
import { waitlistOfferBody, WAITLIST_OFFER_BODY } from "../lib/pushRetrySafety.js";
import { opportunityEventFor, type ActionUniverseDiff } from "../services/airport/LayoverEventReplanner.js";
import { changesOf } from "../services/airport/LayoverOpportunityNotifier.js";
import { RETURN_ESCALATION_LADDER } from "../services/airport/LayoverReturnEscalation.js";
import { databaseNoticeIn } from "../services/notifications/databaseNotices.js";
import { LANGUAGE_WAIT_MS } from "../services/notifications/noticeLanguage.js";
import { NotificationDigestService } from "../services/notifications/NotificationDigestService.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { TEMPLATES } from "../services/notifications/NotificationTemplateService.js";
import { notifyPostCommented } from "../services/notifications/socialActivityNotifier.js";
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
    // The worker writes a queued waitlist offer anew, because old ones promised a time. The language it was written in stays.
    for (const l of SERVER_LOCALES) assert.equal(waitlistOfferBody(tr(l, "eventNotices.spotOpenedBody")), tr(l, "eventNotices.spotOpenedBody"));
    assert.equal(waitlistOfferBody("You have 24 hours to accept."), WAITLIST_OFFER_BODY);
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
  it("every English text exists in Vietnamese and Arabic, with the same placeholders and every plural form", () => {
    const wrong: string[] = [];
    for (const [language, catalog, plurals] of [["vi", vi, ["other"]], ["ar", ar, ["zero", "one", "two", "few", "many", "other"]]] as const) {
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
            if (words(text) && words(text) === words(forms(english).at(-1)![1])) wrong.push(`${at} ${form}: still English: ${text}`);
            if (language === "ar" && /[A-Za-z]{2,}/.test(words(text))) wrong.push(`${at} ${form}: Latin words: ${text}`);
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
      for (const l of ["vi", "ar"] as const) assert.deepEqual(databaseNoticeIn(l, english), notice(eventType, tr(l, title), tr(l, body)));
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
