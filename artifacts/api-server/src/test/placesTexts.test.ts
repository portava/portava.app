/**
 * Check-in, asking for help, and places: what the server says in a successful answer, in the language of whoever asks.
 *
 * Everything goes through the real routes, against tables in memory that all readers share. What must hold everywhere:
 * English readers, and app versions from before the translation, get the sentences they have always had, word for word;
 * Vietnamese and Arabic readers find none of our English words; what is stored or cached stays English, so whoever asks
 * next gets their own language.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test src/test/placesTexts.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, describe, it } from "node:test";
import express, { type Router } from "express";
import { translateFailureAnswers } from "../i18n/errors/failureAnswers.js";
import { tr, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { varyJsonByLanguage } from "../i18n/vary.js";
import { CURRENT_CONSENT_VERSION } from "../lib/circleAccessGuard.js";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { _setTestFetch } from "../lib/push.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { keptSentences } from "./helpers/keptSentences.js";

type Row = Record<string, any>;
type Op = { table: string; kind: "select" | "insert" | "upsert" | "update" | "delete" };
const HOUR = 3_600_000, DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const [LINH, MAI, TRIP, EVENT, PLACE] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];

const UNIQUE: Record<string, string[]> = {
  content_translations: ["entity_type", "entity_id", "target_language"], place_living_cache: ["place_id"], place_ai_summaries: ["place_id"],
  circle_presence: ["user_id", "context_id"], plan_checkins: ["geofence_id", "user_id"], event_rsvps: ["event_id", "user_id"],
};

/** Tables in memory with the filters the routes use; a filter this does not know keeps every row. The token is the user. */
function memoryDb(tables: Record<string, Row[]>, fails: (op: Op) => boolean = () => false, rpc: Record<string, (args: Row) => unknown> = {}) {
  const from = (table: string) => {
    const all = (tables[table] ??= []);
    const tests: ((row: Row) => boolean)[] = [];
    let kind: Op["kind"] = "select", payload: Row[] = [], first = 0, size = Infinity;
    const run = () => {
      if (fails({ table, kind })) return { data: null, error: { code: "57P01", message: "no answer" }, count: null };
      const rows = all.filter((row) => tests.every((test) => test(row)));
      if (kind === "select") return { data: structuredClone(rows.slice(first, first + size)), error: null, count: rows.length };
      if (kind === "update") rows.forEach((row) => Object.assign(row, payload[0]));
      if (kind === "delete") tables[table] = all.filter((row) => !rows.includes(row));
      if (kind === "update" || kind === "delete") return { data: structuredClone(rows), error: null, count: rows.length };
      const written = payload.map((row) => {
        const there = kind === "upsert" && all.find((old) => (UNIQUE[table] ?? ["id"]).every((column) => old[column] === row[column]));
        if (there) return Object.assign(there, row);
        const added = { id: randomUUID(), created_at: new Date().toISOString(), ...row };
        all.push(added);
        return added;
      });
      return { data: structuredClone(written), error: null, count: written.length };
    };
    const one = async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; };
    const keep = (test: (row: Row) => boolean) => { tests.push(test); return q; };
    const write = (as: Op["kind"]) => (rows: Row | Row[] = []) => { kind = as; payload = ([] as Row[]).concat(rows); return q; };
    const known: Record<string, unknown> = {
      insert: write("insert"), upsert: write("upsert"), update: write("update"), delete: write("delete"),
      eq: (c: string, v: unknown) => keep((r) => r[c] === v), neq: (c: string, v: unknown) => keep((r) => r[c] !== v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])), is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      gt: (c: string, v: any) => keep((r) => r[c] > v), gte: (c: string, v: any) => keep((r) => r[c] >= v), lt: (c: string, v: any) => keep((r) => r[c] < v), lte: (c: string, v: any) => keep((r) => r[c] <= v),
      limit: (n: number) => { size = n; return q; }, range: (a: number, b: number) => { [first, size] = [a, b - a + 1]; return q; },
      maybeSingle: one, single: one, then: (done: any, failed: any) => Promise.resolve().then(run).then(done, failed),
    };
    const q: any = new Proxy(known, { get: (target, name: string) => target[name] ?? (() => q) });
    return q;
  };
  return {
    from,
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
    rpc: async (name: string, args: Row) => (rpc[name] ? { data: rpc[name](args), error: null } : { data: null, error: { code: "PGRST202", message: "no such function" } }),
  };
}

const open: (() => Promise<void>)[] = [];
_setTestFetch(async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "t" }] }), { headers: { "content-type": "application/json" } }));
after(async () => { for (const close of open) await close(); _clearTestClient(); _setTestServiceClient(null); _setTestOpenAI(null); _setTestFetch(null); });

/** The real routes of an area, behind what the real app has in front of them. Everybody who asks shares process, cache and database. */
async function area(route: string, tables: Record<string, Row[]>, options: { fails?: (op: Op) => boolean; rpc?: Record<string, (args: Row) => unknown> } = {}) {
  const { default: router } = await import(`../routes/${route}.js`) as { default: Router };
  const db = memoryDb(tables, options.fails, options.rpc);
  const app = express().use(translateFailureAnswers).use(express.json()).use(varyJsonByLanguage);
  const log = { error() {}, warn() {}, info() {}, debug() {} };
  app.use((req, _res, next) => { (req as unknown as Row).log = log; next(); }).use(router);
  const server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  open.push(() => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  /** `language` is what the app sends: one bare tag, or the list with weights of an old version. */
  return async (language: string, path: string, body?: Row, who = LINH): Promise<{ status: number; body: any }> => {
    _setTestClient(db as never, true);
    _setTestServiceClient(db as never);
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET", headers: { authorization: `Bearer ${who}`, "accept-language": language, "content-type": "application/json" }, body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

const flags = (...on: string[]) => on.map((flag) => ({ flag, enabled: true }));
const people = [LINH, MAI].map((person) => ({ id: person, account_status: "active", handle: person === LINH ? "linh" : "mai" }));

const ENGLISH = /\b(the|you|your|you're|is|are|was|not|and|with|has|have|this|that|area|event|checked|shared|location|circle|host|could|please|ago|now|of|city|center|place|moment|day|unknown|saved|limited|strong|good)\b/i;
/** A sentence for a reader of another language: none of our English words, and no Latin letters but names where they are not the letters of that language. */
const LIKE_ENGLISH: ReadonlySet<string> = new Set(["es", "pt", "fr"]), ONLY_ENGLISH = /\b(the|you|your|is|are|was|not|and|with|has|have|this|that|checked|shared|could|please|now|of|unknown|saved)\b/i; function isIn(locale: Exclude<ServerLocale, "en">, text: string, names: string[] = []): void {
  const own = names.reduce((left, name) => left.replaceAll(name, ""), text);
  assert.doesNotMatch(own, LIKE_ENGLISH.has(locale) ? ONLY_ENGLISH : locale !== "vi" ? /[A-Za-z]/ : ENGLISH, `${locale}: ${text}`);
  assert.match(own, { vi: /\p{L}/u, ar: /\p{Script=Arabic}/u, ko: /\p{Script=Hangul}/u, zh: /\p{Script=Han}/u, es: /\p{L}/u, pt: /\p{L}/u, fr: /\p{L}/u, ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, th: /\p{Script=Thai}/u }[locale], `${locale}: ${text}`);
}

describe("an event", () => {
  const event = { id: EVENT, host_id: MAI, title: "Rooftop night", visibility: "public", state: "full", waitlist_enabled: true, starts_at: ago(-DAY) };
  const FULL = "Event is full — you have been added to the waitlist";

  it("says that somebody is on the waitlist, and that a report arrived, to each in their language", async () => {
    const ask = await area("events", { feature_flags: flags("events_enabled"), profiles: people, events: [event], event_waitlist: [], event_rsvps: [], event_roles: [], event_reports: [] });
    const said = async (language: string, path: string, body: Row) => (await ask(language, `/events/${EVENT}${path}`, body)).body.message as string;
    assert.equal(await said("vi", "/rsvp", { status: "going" }), "Sự kiện đã đủ người — bạn đã được thêm vào danh sách chờ");
    isIn("ar", await said("ar", "/join", {}));
    for (const old of ["en", "vi-VN,vi;q=0.9", ""]) assert.equal(await said(old, "/rsvp", { status: "going" }), FULL, `an app that sends "${old}"`);
    // An event that was still open when the page was, and has no seat left now.
    const { state } = event;
    Object.assign(event, { state: "open", max_attendees: 0 });
    for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, await said(locale, "/join", {}));
    assert.equal(await said("en", "/join", {}), FULL);
    Object.assign(event, { state, max_attendees: null });
    assert.equal(await said("en", "/waitlist", {}), "Already on waitlist");
    for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, await said(locale, "/waitlist", {}));
    for (const report of ["/report", `/report-user/${MAI}`]) {
      for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, await said(locale, report, { reason: "spam and more" }));
      assert.equal(await said("en", report, { reason: "spam and more" }), "Report submitted");
    }
  });

  it("without a name for this person is called something in their language, and a name that somebody gave stays", async () => {
    const ask = await area("events", {
      feature_flags: flags("events_enabled"), profiles: people, blocks: [{ blocker_id: MAI, blocked_id: LINH }],
      events: [{ ...event, state: "open" }, { ...event, id: TRIP, host_id: LINH, title: "Phở" }], event_roles: [], circle_context_settings: [],
      event_rsvps: [EVENT, TRIP].map((event_id) => ({ event_id, user_id: LINH, status: "going" })), event_attendees: [EVENT, TRIP].map((event_id) => ({ event_id, user_id: LINH })),
    });
    const titles = async (language: string) => (await ask(language, "/events/joined")).body.events.map((row: Row) => row.title).sort();
    assert.deepEqual(await titles("vi"), ["Phở", "Sự kiện mà bạn không thể xem"]);
    assert.deepEqual(await titles("en"), ["An event that is not open to you", "Phở"]);
    const arabic = await titles("ar");
    assert.ok(arabic.includes("Phở"));
    isIn("ar", arabic.find((title: string) => title !== "Phở"));
  });
});

describe("the meeting point of a trip", () => {
  const point = { id: "g1", trip_id: TRIP, lat: 16.06, lng: 108.22, check_in_radius_m: 150, host_enabled: true, exact_visibility: "exact_private_host_reveal", host_revealed: false };
  const trip = { id: TRIP, owner_id: MAI, visibility: "public" };
  const member = { trip_id: TRIP, user_id: LINH, role: "member", status: "accepted" };
  const world = (over: Row = {}, members = [member]) => ({ feature_flags: flags("plan_geofence_enabled"), profiles: people, trips: [trip], trip_members: members, plan_geofences: [{ ...point, ...over }], plan_checkins: [] as Row[] });
  const geofence = `/trips/${TRIP}/geofence`;

  it("says in each language when the exact place will be shown, and never touches a place that somebody named", async () => {
    const cases: [Row, Row[], "locationLabel" | "exactRevealLabel", string][] = [
      [{}, [member], "locationLabel", "Exact location will be shared when the host reveals it"],
      [{ host_revealed: true }, [member], "locationLabel", "Exact location shared"],
      [{ exact_visibility: "after_a_vote" }, [], "exactRevealLabel", "Exact meetup revealed after acceptance"],
    ];
    for (const [over, members, field, english] of cases) {
      const ask = await area("geofence", world(over, members as typeof member[]));
      const label = async (language: string) => (await ask(language, geofence)).body.geofence[field];
      isIn("vi", await label("vi"));
      isIn("ar", await label("ar"));
      assert.equal(await label("en"), english);
    }
    const named = await area("geofence", world({ host_revealed: true, location_name: "Exact location shared" }));
    assert.equal((await named("vi", geofence)).body.geofence.locationLabel, "Exact location shared", "the host typed that");
  });

  it("answers a check-in, on time, late or refused, in the language of the one who checks in", async () => {
    const here = { lat: 16.06, lng: 108.22 };
    const late = { check_in_window_end: ago(HOUR) }, early = { check_in_window_start: ago(-HOUR) };
    for (const [over, at, english] of [
      [{}, here, "You're checked in! 🎉"], [late, here, "You're checked in (late arrival recorded)."],
      [early, here, "Check-in window has not opened yet. Come back closer to the meetup time."],
      [{}, { lat: 16.16, lng: 108.22 }, "You're not close enough to check in yet. Make sure you're at the meetup location."],
    ] as const) {
      const ask = await area("geofence", world(over));
      const said = async (language: string) => (await ask(language, `${geofence}/check-in`, at)).body.message;
      for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, await said(locale), ["check-in"]);
      assert.equal(await said("en"), english);
    }
  });

  it("names the state of every guest for the host", async () => {
    const states = { not_checked_in: "Not checked in", on_the_way: "On the way", nearby: "Nearby", arrived: "Arrived", late: "Arrived (late)", no_show: "No-show", left: "Left", excused: "Unknown" };
    const guests = Object.keys(states).map((status, n) => ({ status, user_id: id(20 + n) }));
    const tables = { ...world(), trip_members: guests.map(({ user_id }) => ({ ...member, user_id })), plan_checkins: guests.map((guest) => ({ ...guest, geofence_id: "g1" })) };
    const ask = await area("geofence", tables);
    const labels = async (language: string): Promise<string[]> => (await ask(language, `${geofence}/attendance`, undefined, MAI)).body.attendees.map((guest: Row) => guest.statusLabel);
    for (const locale of ["vi", "ar"] as const) for (const label of await labels(locale)) isIn(locale, label, ["check-in"]);
    assert.deepEqual(await labels("en"), Object.values(states));
    const none = await area("geofence", { ...world(), plan_geofences: [] });
    assert.equal((await none("en", `${geofence}/attendance`, undefined, MAI)).body.message, "No geofence configured");
    for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, (await none(locale, `${geofence}/attendance`, undefined, MAI)).body.message, ["check-in"]);
  });
});

describe("a circle", () => {
  const HELP = `/circle/contexts/trip/${TRIP}/need-help`;
  const world = (over: Record<string, Row[]> = {}) => ({
    feature_flags: flags("find_your_circle_enabled", "push_notifications_enabled"), profiles: people, blocks: [], notifications: [], circle_checkins: [],
    trips: [{ id: TRIP, owner_id: MAI, title: "Huế" }], trip_members: [LINH, MAI].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    circle_presence: [], notification_devices: [{ user_id: MAI, push_token: "ExponentPushToken[x]" }],
    circle_visibility_settings: [{ user_id: MAI, global_enabled: true, trip_sharing_default: "status_only", is_paused: false, consent_version: CURRENT_CONSENT_VERSION, consented_at: ago(DAY) }], ...over,
  });

  it("answers a request for help with exactly what happened, in the reader's language", async () => {
    const { NEED_HELP_CONFIRM, NEED_HELP_REASON } = await import("../routes/circle.js");
    NEED_HELP_CONFIRM.waitMs = 1;
    const blocked = { blocks: [{ blocker_id: MAI, blocked_id: LINH }] };
    const hostUnread = (op: Op) => op.table === "trips";
    const notStored = (op: Op) => op.table === "notifications" && op.kind !== "select";
    const notConfirmed = (op: Op) => op.table === "notifications";
    const cases: [string, Record<string, Row[]>, ((op: Op) => boolean) | undefined, string][] = [
      ["stored", {}, undefined, "We're alerting your host. Only the host is notified, not the rest of your circle. Stay safe."],
      ["self", { trips: [{ id: TRIP, owner_id: LINH }] }, undefined, "You are the host here, so no host alert was sent. Open Safe Return or contact someone you trust directly."],
      ["no_host", { trips: [{ id: TRIP, owner_id: null }] }, undefined, "No host is linked here, so no host alert was sent. Open Safe Return or contact someone you trust directly."],
      ["nobody", {}, notStored, `Your request for help is saved, but we could not alert your host. Please contact them directly.`],
      ["nobody", {}, hostUnread, "Your request for help is saved, but we could not alert your host. Please contact them directly."],
      ["uncertain", {}, notConfirmed, `Your request for help is saved, but we could not confirm whether your host was alerted. Please contact them directly.`],
      ["uncertain", blocked, notConfirmed, "Your request for help is saved, but we could not confirm whether your host was alerted. Please contact them directly."],
      ["unreachable", { notification_devices: [] }, undefined, `Your request for help is saved, but your host can't receive alerts right now. Please contact them directly.`],
      ["unreachable", { notification_devices: [], ...blocked }, undefined, "Your request for help is saved, but your host can't receive alerts right now. Please contact them directly."],
    ];
    const said = new Map<string, Set<string>>([["vi", new Set()], ["ar", new Set()], ["en", new Set()]]);
    for (const [outcome, tables, fails, english] of cases) {
      const ask = await area("circle", world(tables), { fails });
      _resetRateLimit();
      for (const language of ["vi", "ar", "en"] as const) {
        const { body } = await ask(language, HELP, {});
        assert.equal(body.reason, NEED_HELP_REASON[outcome as keyof typeof NEED_HELP_REASON]);
        if (language === "en") assert.equal(body.message, english); else isIn(language, body.message);
        said.get(language)!.add(body.message);
      }
    }
    for (const [language, sentences] of said) assert.equal(sentences.size, new Set(cases.map(([outcome]) => outcome)).size, `${language}: each outcome has a sentence of its own`);
  });

  it("says how fresh a sign of life is, one's own and that of others", async () => {
    const MINUTE = 60_000;
    const ages: [age: number | null, is_stale: boolean, ...expected: string[]][] = [
      [null, false, "Not yet shared", "Chưa chia sẻ", "لم تتم المشاركة بعد"], [DAY, true, "Last seen a while ago", "Lần cuối hoạt động đã khá lâu", "آخر ظهور منذ فترة"],
      [0, false, "Just now", "Vừa xong", "الآن"], [2 * MINUTE, false, "2m ago", "2 phút trước", "قبل دقيقتين"], [59 * MINUTE, false, "59m ago", "59 phút trước", "قبل 59 دقيقة"],
      [3 * HOUR, false, "3h ago", "3 giờ trước", "قبل 3 ساعات"], [30 * HOUR, false, "More than a day ago", "Hơn một ngày trước", "قبل أكثر من يوم"],
    ];
    for (const [age, is_stale, ...expected] of ages) {
      const signs = age === null ? [] : [LINH, MAI].map((user_id) => (
        { user_id, context_type: "trip", context_id: TRIP, status: "active", is_stale, updated_at: ago(age), last_seen_at: ago(age), stale_after_secs: is_stale ? 1 : 7 * DAY }));
      const ask = await area("circle", world({ circle_presence: signs }));
      const labels = async (path: string, label: (body: any) => string) =>
        Promise.all(["en", "vi", "ar"].map(async (language) => label((await ask(language, `/circle/contexts/trip/${TRIP}/${path}`)).body)));
      assert.deepEqual(await labels("my-presence", (own) => own.freshnessLabel), expected);
      assert.deepEqual(await labels("members", ({ members: [mai] }) => mai.freshnessLabel), expected);
    }
  });
});

describe("Safe Return", () => {
  const on = flags("safe_return_enabled", "safe_return_live_share_enabled");

  it("says why it is suggested, one reason or several, and what was not read", async () => {
    const plan = { id: PLACE, trip_id: TRIP, creator_id: LINH, category: "nightlife", starts_at: null, lat: 16, lng: 108 };
    const suggested = async (item: Row, crew: string[], fails?: (op: Op) => boolean) => {
      const ask = await area("safeReturn", {
        feature_flags: on, profiles: people, trips: [{ id: TRIP, owner_id: LINH }], trip_plan_items: [{ ...plan, ...item }], geo_zones: [], trip_members: crew.map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
      }, { fails });
      return Promise.all(["en", "vi", "ar"].map(async (language) => (await ask(language, `/me/safe-return/suggest/${PLACE}`)).body.reasonText));
    };
    const [english, vietnamese, arabic] = await suggested({}, [LINH, MAI]);
    assert.deepEqual([english, vietnamese], ["This is a nightlife plan", "Đây là kế hoạch vui chơi về đêm"]);
    isIn("ar", arabic);
    const unread = await suggested({}, [LINH], (op) => op.table === "geo_zones");
    assert.deepEqual(unread.slice(0, 2), [
      "This is a nightlife plan, You're going solo and We couldn't check this area's travel advisories",
      "Đây là kế hoạch vui chơi về đêm, bạn đi một mình và chúng tôi không kiểm tra được cảnh báo du lịch của khu vực này",
    ]);
    isIn("ar", unread[2]);
  });

  it("says that the contacts were not saved and that not everybody was alerted, without a word less", async () => {
    const contacts = [{ contactUserId: MAI, contactMethod: "in_app" }];
    const NOT_SAVED = "Your timer is saved. Monitoring has not started. We could not save your trusted contacts. They will not be alerted — please add them again.";
    const UNCERTAIN = "We could not confirm that everyone was alerted. Please contact someone directly if you can.";
    const vietnamese = {
      saved: "Hẹn giờ của bạn đã được lưu. Việc giám sát chưa bắt đầu. Chúng tôi không thể lưu những người liên hệ tin cậy của bạn. Họ sẽ không nhận được cảnh báo — vui lòng thêm lại họ.",
      alerted: "Chúng tôi không xác nhận được rằng mọi người đều đã được báo. Vui lòng liên hệ trực tiếp với ai đó nếu bạn có thể.",
    };
    for (const [language, notSaved, uncertain] of [["en", NOT_SAVED, UNCERTAIN], ["vi", vietnamese.saved, vietnamese.alerted], ["ar", null, null]] as const) {
      const create = await area("safeReturn", { feature_flags: on, profiles: people, safe_return_sessions: [], safe_return_contacts: [], safe_return_events: [] }, { fails: (op) => op.table === "safe_return_contacts" });
      const { body: created } = await create(language, "/me/safe-return/sessions", { contacts, timerMinutes: 30 });
      assert.deepEqual([created.degraded, created.warnings], [true, ["trusted_contacts_not_saved"]]);
      const missed = await area("safeReturn", {
        feature_flags: flags("safe_return_enabled", "safe_return_trusted_circle_alerts_enabled"), profiles: people, notifications: [], safe_return_events: [], safe_return_contacts: [{ id: "c", session_id: PLACE, contact_user_id: MAI, contact_method: "in_app" }],
        safe_return_sessions: [{ id: PLACE, user_id: LINH, status: "active", escalation_level: 1, trusted_circle_enabled: true, timer_end_at: ago(HOUR) }],
      }, { fails: (op) => op.table === "safe_return_contacts" });
      const { body: alerted } = await missed(language, `/me/safe-return/sessions/${PLACE}/trigger-missed`, {});
      assert.equal(alerted.alertsIncomplete, true, JSON.stringify(alerted));
      if (language === "ar") for (const said of [created.message, alerted.message]) isIn("ar", said);
      else assert.deepEqual([created.message, alerted.message], [notSaved, uncertain]);
    }
  });

  it("shows a contact who shares and where, and says in their language when it does not know", async () => {
    const share = {
      id: PLACE, session_id: TRIP, user_id: MAI, recipient_user_id: LINH, recipient_contact_id: "c", status: "active", started_at: ago(HOUR), expires_at: ago(-HOUR),
      session: { user_id: MAI, status: "active", live_share_enabled: true }, contact: { session_id: TRIP, contact_user_id: LINH, can_receive_live_location: true },
    };
    const seen = async (language: string, where: Row[], nameless: boolean, fails?: (op: Op) => boolean) => {
      const mai = nameless ? { id: MAI, account_status: "active" } : { ...people[1], display_name: "A traveler" };
      const ask = await area("safeReturn", { feature_flags: on, profiles: [people[0]!, mai], profile_privacy_settings: [{ user_id: MAI, show_real_name: true }], blocks: [], safe_return_live_shares: [share], user_location_state: where }, { fails });
      const { body } = await ask(language, `/safe-return/live-share/${PLACE}`);
      return [body.share.sharingUserName, body.share.approximateArea, body.share.areaStatus];
    };
    const unread = (op: Op) => op.table === "user_location_state";
    assert.deepEqual(await seen("en", [], true), ["A traveler", "location unknown", "none_recorded"]);
    assert.deepEqual(await seen("en", [], true, unread), ["A traveler", "location temporarily unavailable", "unavailable"]);
    for (const locale of ["vi", "ar"] as const) for (const fails of [undefined, unread]) {
      const [name, where] = await seen(locale, [], true, fails);
      isIn(locale, name);
      isIn(locale, where);
    }
    const known = [{ user_id: MAI, city: "Hội An", country: "Vietnam" }];
    assert.deepEqual(await seen("vi", known, false), ["A traveler", "Hội An, Vietnam", "known"], "her name and her city are hers");
  });
});

describe("where to stay in a city", () => {
  const row = (name: string, source: "grid" | "osm", scores: Row, over: Row = {}) => ({
    city_name: "Đà Nẵng", name, source, center_lat: 16.06, center_lng: 108.22, radius_m: 1200, category_scores: scores, poi_counts: {}, day_night: { day: "moderate", night: "lively" }, sample_size: 40, confidence: "medium", computed_at: ago(HOUR), ...over,
  });
  // The parts of the city that OpenStreetMap has no names for, and one that it has.
  const areas = [
    row("City center", "grid", { nightlife: 92, food: 70, culture: 45, shopping: 12, quiet: 0 }),
    row("Southwest area", "grid", { nightlife: 0, food: 0, culture: 0, shopping: 0, quiet: 60 }, { center_lat: 16.04, day_night: { day: "lively", night: "quieter" }, sample_size: 3, confidence: "low" }),
    row("West area", "osm", { nightlife: 0, food: 0, culture: 0, shopping: 0, quiet: 0 }, { center_lat: 16.09 }),
  ];
  const world = (over: Record<string, Row[]> = {}) => ({
    feature_flags: flags("neighborhood_match_enabled"), profiles: people, neighborhood_areas: structuredClone(areas), trip_area_preferences: [], trip_plan_items: [], trip_saved_places: [],
    trips: [{ id: TRIP, owner_id: LINH, destination_city: "Đà Nẵng", destination_lat: 16.06, destination_lng: 108.22 }], ...over,
  });
  const LIST = "/cities/neighborhoods?city=%C4%90%C3%A0%20N%E1%BA%B5ng&lat=16.06&lng=108.22", MATCH = `/trips/${TRIP}/neighborhood-match`;
  const byName = (body: Row, name: string) => body.areas.find((one: Row) => one.name === name);

  it("names our own parts of a city beside their stored names, which the app compares and sends back", async () => {
    const tables = world();
    const ask = await area("neighborhoods", tables);
    const [vietnamese, arabic, english] = [await ask("vi", LIST), await ask("ar", LIST), await ask("en", LIST)].map((answer) => answer.body);
    for (const list of [vietnamese, arabic, english]) assert.deepEqual(list.areas.map((one: Row) => one.name), areas.map((one) => one.name));
    assert.deepEqual(vietnamese.areas.map((one: Row) => one.nameText), ["Trung tâm thành phố", "Khu vực tây nam", undefined], "a name on the map stays");
    assert.equal(byName(arabic, "Southwest area").nameText, "المنطقة الجنوبية الغربية");
    assert.ok(english.areas.every((one: Row) => !("nameText" in one)));
    assert.deepEqual(byName(vietnamese, "Southwest area").dayNight, { day: "sôi động", night: "yên tĩnh hơn" });
    assert.deepEqual(byName(english, "Southwest area").dayNight, { day: "lively", night: "quieter" });
    for (const locale of ["vi", "ar"] as const) isIn(locale, (locale === "vi" ? vietnamese : arabic).disclaimer, ["OpenStreetMap"]);
    assert.equal(english.disclaimer, "Scores derived from OpenStreetMap data density — verify neighborhoods before booking.");
    assert.deepEqual(tables.neighborhood_areas, areas, "the stored areas are as they were");
  });

  it("explains the best match, its strengths and a weak one", async () => {
    const ask = await area("neighborhoods", world());
    const match = async (language: string) => (await ask(language, MATCH, {})).body;
    const [vietnamese, arabic, english] = [await match("vi"), await match("ar"), await match("en")];
    assert.deepEqual(english.compassPick, {
      name: "City center", matchScore: 44, why: "City center ranks highest for you (44/100) based on strong nightlife (92/100), good food scene (70/100), moderate culture (45/100).", confidence: "medium",
    });
    assert.deepEqual(byName(english, "City center").factors[0], { key: "nightlife", label: "Strong nightlife (92/100)", contribution: 18.4 });
    assert.equal(byName(english, "Southwest area").caveat, "Limited data for this area");
    assert.equal(vietnamese.compassPick.name, "City center");
    assert.equal(vietnamese.compassPick.why, "Trung tâm thành phố phù hợp với bạn nhất (44/100), dựa trên vui chơi về đêm ở mức rất cao (92/100), ẩm thực ở mức cao (70/100) và văn hóa ở mức trung bình (45/100).");
    assert.deepEqual(byName(vietnamese, "City center").factors[0], { key: "nightlife", label: "Vui chơi về đêm ở mức rất cao (92/100)", contribution: 18.4 });
    const texts = (body: Row) => [body.compassPick.why, body.compassPick.nameText, byName(body, "Southwest area").caveat, ...body.areas.flatMap((one: Row) => [...one.factors.map((factor: Row) => factor.label), ...Object.values(one.dayNight)])] as string[];
    for (const text of texts(vietnamese)) isIn("vi", text);
    for (const text of texts(arabic)) isIn("ar", text);

    const weak = await area("neighborhoods", world({ neighborhood_areas: [{ ...areas[2], sample_size: 3, confidence: "low" }] }));
    const { why, caveat } = (await weak("en", MATCH, {})).body.compassPick;
    assert.deepEqual([why, caveat], ["West area ranks highest for you (0/100), but no category stood out — treat this as a weak signal.", "Limited data for this area"]);
    for (const locale of ["vi", "ar"] as const) {
      const pick = (await weak(locale, MATCH, {})).body.compassPick;
      isIn(locale, pick.why, ["West area"]);
      isIn(locale, pick.caveat);
    }
  });

  it("checks a place to stay, and says how it judged and what it could not read", async () => {
    const saved = [[null, 16.06], ["Phở Thìn", 16.0605], ["Chợ Hàn", 16.0402]].map(([place_name, lat], n) => ({ place_id: `p${n}`, user_id: LINH, trip_id: TRIP, place_name, lat, lng: 108.22 }));
    const check = async (language: string, tables: Row, fails?: (op: Op) => boolean) => (await (await area("neighborhoods", world(tables), { fails }))(language, `/trips/${TRIP}/location-check`, { lat: 16.06, lng: 108.22 })).body;
    const [english, vietnamese, arabic] = [await check("en", { trip_saved_places: saved }), await check("vi", { trip_saved_places: saved }), await check("ar", { trip_saved_places: saved })];
    assert.equal(english.thresholdNote, "good_fit ≤ 2.5 km from the center of gravity of your 3 located trip points; consider_alternatives > 6 km; insufficient_data below 3 located points.");
    assert.deepEqual([english.areaFit.areaName, english.nearestSavedPlaces[0].name, english.centerOfGravity.shares.map((share: Row) => share.areaName)], ["City center", "Saved place", ["City center", "Southwest area"]]);
    assert.deepEqual([vietnamese.verdict, vietnamese.areaFit.areaName, vietnamese.nearestSavedPlaces.map((place: Row) => place.name)], ["good_fit", "Trung tâm thành phố", ["Địa điểm đã lưu", "Phở Thìn", "Chợ Hàn"]]);
    assert.deepEqual(vietnamese.centerOfGravity.shares.map((share: Row) => share.areaName), ["Trung tâm thành phố", "Khu vực tây nam"]);
    assert.match(vietnamese.thresholdNote, /\(số địa điểm: 3\).*2,5 km.*6 km.*3 địa điểm/);
    isIn("vi", vietnamese.thresholdNote, ["km"]);
    for (const text of [arabic.thresholdNote, arabic.areaFit.areaName, arabic.nearestSavedPlaces[0].name]) isIn("ar", text);
    const unread = (op: Op) => op.table === "trip_saved_places";
    assert.equal((await check("en", {}, unread)).info, "Some places of your trip could not be read, so this answer is not complete.");
    for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, (await check(locale, {}, unread)).info);
  });

  it("says when nothing is known about a city", async () => {
    const { _setTestFetch: answerOverpass } = await import("../lib/neighborhoodMatch.js");
    answerOverpass(async () => ({ ok: true, json: async () => ({ elements: [] }) }));
    const ask = await area("neighborhoods", world({ neighborhood_areas: [] }));
    for (const said of [async (language: string) => (await ask(language, LIST)).body, async (language: string) => (await ask(language, MATCH, {})).body]) {
      assert.deepEqual(await said("en"), { areas: [], reason: "no_data", message: "No neighborhood data could be derived from OpenStreetMap for this city yet — try again later." });
      for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, (await said(locale)).message, ["OpenStreetMap"]);
    }
    answerOverpass(null);
  });
});

describe("a recap of a day at a place", () => {
  const [DAY_ID, RECAP, FIRST, SECOND] = [31, 32, 33, 34].map(id) as [string, string, string, string];
  const post = (post_id: string, content: string | null, created_at: string) => ({ id: post_id, author_id: LINH, content, created_at, canonical_place_id: PLACE, visibility: "public", status: "active", post_status: "published", media_urls: [], profiles: { id: LINH, is_private: false } });
  const on = flags("external_places_enabled", "live_places_enabled", "place_days_enabled", "place_recaps_enabled");

  it("is suggested in the reader's language and stored in English, with the words of the posts as they are", async () => {
    const written: Row[] = [];
    const store = (args: Row) => { written.push(args); return { recap: { id: RECAP }, version: { id: "v1" } }; };
    const tables = {
      feature_flags: on, profiles: people, blocks: [], user_follows: [], places: [{ id: PLACE, name: "Bà Nà", city: "Đà Nẵng", moderation_status: "visible", merged_into_place_id: null }],
      place_days: [{ id: DAY_ID, place_id: PLACE, status: "archived", local_date: "2026-03-02", timezone: "UTC" }],
      posts: [post(FIRST, "The day begins", "2026-03-02T08:00:00Z"), post(SECOND, null, "2026-03-02T09:00:00Z")],
      live_place_recaps: [{ id: RECAP, owner_id: LINH, place_day_id: DAY_ID, status: "draft", current_version_id: "v1" }], live_place_recap_versions: [{ id: "v1", title: "Bà Nà", place_snapshot: { id: PLACE } }],
      live_place_recap_chapters: [] as Row[], live_place_recap_snapshots: [] as Row[],
    };
    const ask = await area("placeRecaps", tables, { rpc: { create_live_place_recap: store, regenerate_live_place_recap: store } });
    const create = async (language: string) => (await ask(language, "/place-recaps", { placeDayId: DAY_ID })).body;
    const [vietnamese, arabic, english] = [await create("vi"), await create("ar"), await create("en")];
    const suggested = (body: Row) => body.version.chapterSuggestions.map((chapter: Row) => [chapter.title, chapter.body]);
    assert.deepEqual(suggested(vietnamese), [["Ngày mới bắt đầu", "The day begins"], ["Khoảnh khắc nổi bật chung 2", "Một khoảnh khắc chung trong bản tổng kết này."]], "a caption is quoted, also when it reads like one of our titles");
    assert.deepEqual(suggested(english), [["The day begins", "The day begins"], ["Shared highlight 2", "A shared moment from this recap."]]);
    assert.equal(english.label, "Compass suggestions require review before publication.");
    for (const text of [arabic.label, ...suggested(arabic).flat().filter((said: string) => said !== "The day begins")]) isIn("ar", text);
    isIn("vi", vietnamese.label);
    assert.equal(written.length, 3);
    for (const { p_chapters } of written) assert.deepEqual(p_chapters.map((chapter: Row) => [chapter.title, chapter.body]), suggested(english), "stored as always, whoever created it");

    tables.live_place_recap_chapters.push(...written[0]!.p_chapters.map((chapter: Row, n: number) => ({ id: `c${n}`, version_id: "v1", ordinal: chapter.ordinal, title: chapter.title, body: chapter.body, origin: chapter.origin, source_ids: chapter.sourceIds })));
    tables.live_place_recap_chapters.push({ id: "own", version_id: "v1", ordinal: 2, title: "The day begins", body: "x", origin: "manual", source_ids: [] });
    tables.live_place_recap_snapshots.push(...written[0]!.p_sources.map((payload: Row) => ({ version_id: "v1", source_id: payload.id, snapshot_kind: "post", payload })));
    const read = async (language: string) => (await ask(language, `/place-recaps/${RECAP}`)).body.chapters.map((chapter: Row) => [chapter.title, chapter.body]);
    assert.deepEqual(await read("vi"), [...suggested(vietnamese), ["The day begins", "x"]], "a chapter that somebody wrote stays");
    assert.deepEqual(await read("en"), [...suggested(english), ["The day begins", "x"]]);
    const again = async (language: string) => (await ask(language, `/place-recaps/${RECAP}/regenerate`, {})).body.label;
    assert.equal(await again("en"), "New draft created; published history was not changed.");
    for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) isIn(locale, await again(locale));
  });
});

describe("a shared moment", () => {
  it("says that a suggestion is no more than that, and that there is no chat yet", async () => {
    const MOMENT = id(35);
    const ask = await area("sharedMoments", {
      feature_flags: flags("external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled", "shared_moments_compass_suggestions_enabled"), profiles: people,
      shared_moments: [{ id: MOMENT, owner_id: LINH, title: "Hội An", status: "active" }], shared_moment_memberships: [{ moment_id: MOMENT, user_id: LINH, role: "owner", status: "accepted" }],
      shared_moment_suggestions: [{ moment_id: MOMENT, recipient_id: LINH, kind: "compass", status: "offered" }],
    });
    const said = async (language: string): Promise<string[]> =>
      [(await ask(language, "/shared-moments/suggestions/mine")).body.suggestions[0].label, (await ask(language, `/shared-moments/${MOMENT}`)).body.chat.reason];
    for (const locale of ["vi", "ar"] as const) for (const text of await said(locale)) isIn(locale, text);
    assert.deepEqual(await said("en"), ["Suggestion — no one is joined or added automatically.", "Chat is not available for Shared Moments yet."]);
  });
});

describe("a contribution to the map", () => {
  it("says what it does and what it does not do, in the contributor's language", async () => {
    const { invalidateFreshnessPolicyCache } = await import("../lib/freshnessPolicy.js");
    const { _setPhotoEvidenceConsentVersionsForTests } = await import("../lib/intelEvidenceCapture.js");
    process.env.INTEL_EVIDENCE_REFERENCE_KEY ??= "places-texts-suite-key-0123456789abcdef";
    invalidateFreshnessPolicyCache();
    _setPhotoEvidenceConsentVersionsForTests(["photos too"]);
    const tables = {
      feature_flags: flags("map_contributions_enabled", "intel_capture_quick_signal"), profiles: people, places: [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }],
      intel_contribution_consent: [{ user_id: LINH, enabled: true, withdrawn_at: null, consent_version: "photos too" }], freshness_policies: [{ claim_type: "crowd.level", ttl_seconds: 3600 }], intel_observations: [] as Row[],
    };
    const ask = await area("mapObservations", tables);
    const send = async (language: string, value: string) => (await ask(language, "/map/observations", { objectId: PLACE, objectKind: "place", kind: "crowd_level", value, observedAt: ago(60_000) })).body.observation;
    const [vietnamese, arabic, english] = [await send("vi", "busy"), await send("ar", "quiet"), await send("en", "moderate")];
    assert.equal(vietnamese.note, "Đã được ghi lại là một quan sát. Chỉ riêng quan sát này không làm thay đổi bản đồ trực tiếp.");
    isIn("ar", arabic.note);
    assert.equal(english.note, "Recorded as an observation. It does not change the live map on its own.");
    assert.equal(tables.intel_observations.length, 3);
    assert.doesNotMatch(JSON.stringify(tables.intel_observations), /quan sát/);
    const attach = async (language: string, observationId: string) =>
      (await ask(language, "/map/observations", { objectId: PLACE, objectKind: "place", kind: "media", value: "photo", mediaUri: `post-media/${LINH}/1756600000000.jpg`, observationId, observedAt: ago(60_000) })).body.evidence.note;
    assert.equal(await attach("en", english.id), "Attached as evidence to your observation. It supports that observation; it makes no claim of its own and does not change the live map.");
    for (const locale of ["vi", "ar"] as const) isIn(locale, await attach(locale, (locale === "vi" ? vietnamese : arabic).id));
    _setPhotoEvidenceConsentVersionsForTests(null);
  });
});

describe("a memory that Portava suggests", () => {
  it("has its title and its reason in the reader's language, but the name of a place as somebody gave it", async () => {
    const suggestion = (n: number, source_type: string, title: string, suggestion_reason: string) => ({ id: id(40 + n), user_id: LINH, status: "suggested", source_type, title, suggestion_reason });
    const tables = {
      feature_flags: flags("passport_memories_enabled"), profiles: people,
      passport_memories: [
        suggestion(1, "geofence_checkin", "Meetup check-in", "You checked in to a trip meetup"), suggestion(2, "geofence_checkin", "Hidden Gem: Café", "You checked in to a trip meetup"),
        suggestion(3, "safe_return_confirm", "Safe return confirmed", "You confirmed a Safe Return"), suggestion(4, "hidden_gem_visit", "Hidden Gem: Café", "You visited a hidden gem"),
        suggestion(5, "hidden_gem_visit", "Visited a hidden gem", "You visited a hidden gem"), suggestion(6, "gps_pipeline", "Huế, Vietnam", "You visited a new city"),
      ],
    };
    const before = structuredClone(tables.passport_memories);
    const ask = await area("passportStamps", tables);
    const offered = async (language: string) => (await ask(language, "/me/passport/suggestions")).body.suggestions.map((memory: Row) => [memory.title, memory.suggestionReason]);
    const [vietnamese, arabic, english] = [await offered("vi"), await offered("ar"), await offered("en")];
    assert.deepEqual(vietnamese.map(([title]: string[]) => title), ["Check-in tại buổi gặp mặt", "Hidden Gem: Café", "Đã xác nhận về an toàn", "Viên ngọc ẩn: Café", "Đã ghé thăm một viên ngọc ẩn", "Huế, Vietnam"]);
    assert.deepEqual(arabic.map(([title]: string[]) => title), ["تسجيل الوصول إلى لقاء", "Hidden Gem: Café", "تم تأكيد العودة الآمنة", "جوهرة خفية: Café", "زيارة جوهرة خفية", "Huế, Vietnam"], "without invisible marks: the app saves this title");
    for (const [, reason] of vietnamese) isIn("vi", reason, ["check-in"]);
    for (const [, reason] of arabic) isIn("ar", reason);
    assert.deepEqual(english, before.map((memory) => [memory.title, memory.suggestion_reason]));
    assert.deepEqual(tables.passport_memories, before);

    const kept = await area("passportStamps", { ...tables, passport_memories: [{ ...before[2], status: "active" }] });
    const saved = async (language: string) => { const [memory] = (await kept(language, "/me/passport/memories")).body.memories; return [memory.title, memory.suggestionReason]; };
    assert.deepEqual(await saved("vi"), ["Safe return confirmed", "Bạn đã xác nhận Về an toàn"], "somebody accepted this title: it is theirs now");
    assert.deepEqual(await saved("en"), ["Safe return confirmed", "You confirmed a Safe Return"]);
  });
});

describe("the page of a place", () => {
  const SUMMARY = "Travelers praise the coffee. Some say it can be busy at noon.";
  const IN: Record<string, string> = { vi: "Du khách khen cà phê ở đây. Một số người nói buổi trưa có thể đông.", ar: "يشيد المسافرون بالقهوة. ويقول بعضهم إن المكان قد يكون مزدحمًا ظهرًا.",
    ko: "여행자들이 커피를 칭찬해요. 점심에는 붐빌 수 있다고 해요.", zh: "旅行者称赞这里的咖啡。有人说中午可能会很忙。",
    es: "Los viajeros elogian el café. Algunos dicen que puede llenarse al mediodía.", pt: "Os viajantes elogiam o café. Alguns dizem que pode ficar cheio ao meio-dia.", fr: "Les voyageurs apprécient le café. Certains disent qu’il peut y avoir du monde à midi.",
    ja: "旅行者はここのコーヒーをほめています。お昼は混むことがあるそうです。", th: "นักเดินทางชมกาแฟที่นี่ บางคนบอกว่าตอนเที่ยงคนอาจเยอะ" };
  const NOTE = "AI-generated summary based on community posts and official information. May not reflect current conditions.";
  const RAIN = "Rainy weather expected throughout — pack rain gear and plan indoor activities.", SUN = "Sunny skies throughout with highs around 33°C — great conditions for outdoor activities.";
  const TODAY = new Date().toISOString().slice(0, 10);
  const posts = [51, 52, 53].map((n) => ({ id: id(n), author_id: MAI, content: `caption ${n}`, canonical_place_id: PLACE, visibility: "public", status: "active", post_status: "published", created_at: ago(5 * DAY), updated_at: ago(5 * DAY), media_urls: [], post_buckets: [], like_count: 0 }));

  let written = 0;
  /** A place whose page was built an hour ago, or is built now. Each world has a summary of its own time. */
  function world(over: Record<string, Row[]> = {}) {
    const generatedAt = ago(HOUR + (written += 1000));
    const payload = {
      placeId: PLACE, governanceVersion: 0, _placeModeAware: true, sparseMode: false, weather: { forecasts: [{ date: "2026-03-02", summary: "Showers" }], briefSummary: RAIN },
      timeline: { slice: "today", posts: [], crowdLevel: null, weatherBrief: "Partly cloudy expected, with temperatures 22–31°C." }, buckets: [], bestOf: null, dedupGroups: [], topContributor: null, rating: null,
      aiSummary: { text: SUMMARY, groundedOn: "community+official", generatedAt, disclaimer: NOTE },
    };
    const tables: Record<string, Row[]> = {
      feature_flags: flags("external_places_enabled", "live_places_enabled"), profiles: people.map((person) => ({ ...person, user_account_states: [] })), places: [{ id: PLACE, name: "Cafe Cong", city: "Hue", status: "active", moderation_status: "visible", merged_into_place_id: null, governance_version: 0 }],
      posts: structuredClone(posts), place_ai_summaries: [{ place_id: PLACE, text: SUMMARY, generated_at: generatedAt, post_ids_used: posts.map((post) => post.id) }],
      place_living_cache: [{ place_id: PLACE, payload, cached_at: ago(60_000), sparse: false }], content_translations: [], blocks: [],
      weather_cache: [{ destination: "hue", date_key: `${TODAY}:${TODAY}`, brief_summary: SUN, forecasts_json: [], fetched_at: ago(0) }], ...over,
    };
    return { tables, payload, generatedAt, summary: { ...payload.aiSummary, groundedOn: "community+official" as const } };
  }
  /** The language model: answers in the language it is asked for. Returns what it was asked. */
  function model(answer: (language: string) => string | Promise<string> = (language) => IN[language]!) {
    const asked: Row[] = [];
    _setTestOpenAI({ chat: { completions: { create: async (request: Row) => {
      asked.push(request);
      const system = JSON.stringify(request.messages);
      return { choices: [{ message: { content: await answer(system.includes("Vietnamese") ? "vi" : system.includes("Arabic") ? "ar" : system.includes("Korean") ? "ko" : system.includes("Simplified Chinese") ? "zh" : (["es", "pt", "fr", "ja", "th"] as const).find((one) => system.includes({ es: "neutral Spanish", pt: "Brazilian Portuguese", fr: "French", ja: "Japanese", th: "Thai" }[one])) ?? "en") } }] };
    } } } } as never);
    return asked;
  }
  const page = `/places/${PLACE}/living`;

  it("has its summary, note and weather in each reader's language, from one page that is kept in English", async () => {
    const asked = model();
    const { tables, payload, generatedAt } = world();
    const kept = structuredClone(tables.place_living_cache);
    const ask = await area("placeLiving", tables);
    const [vietnamese, arabic, english, again] = [await ask("vi", page), await ask("ar", page), await ask("en", page), await ask("vi", page)].map((answer) => answer.body);
    assert.deepEqual(vietnamese.aiSummary, { text: IN.vi, groundedOn: "community+official", generatedAt, disclaimer: tr("vi", "area.aiSummary") });
    isIn("vi", vietnamese.aiSummary.disclaimer, ["AI"]);
    assert.equal(arabic.aiSummary.text, IN.ar);
    isIn("ar", arabic.aiSummary.disclaimer);
    assert.deepEqual(again, vietnamese);
    assert.deepEqual([english.aiSummary, english.weather, english.timeline.weatherBrief], [payload.aiSummary, payload.weather, payload.timeline.weatherBrief]);
    assert.deepEqual([vietnamese.weather.briefSummary, vietnamese.weather.forecasts[0].summary, vietnamese.timeline.weatherBrief], ["Dự báo có mưa — hãy mang đồ đi mưa và chọn hoạt động trong nhà.", "Mưa rào", "Dự báo có mây rải rác, nhiệt độ 22–31°C."]);
    for (const text of [arabic.weather.briefSummary, arabic.weather.forecasts[0].summary, arabic.timeline.weatherBrief]) isIn("ar", text);
    assert.deepEqual(tables.place_living_cache, kept, "the page is kept in English");
    assert.equal(tables.place_ai_summaries![0]!.text, SUMMARY);
    assert.deepEqual(tables.content_translations!.map((row) => [row.entity_type, row.entity_id, row.target_language, row.status, row.translated_fields]), ["vi", "ar"].map((language) => ["place_summary", PLACE, language, "translated", { text: IN[language], generatedAt }]));
    assert.equal(asked.length, 2, "one call per language, none for English");
    for (const { messages } of asked) assert.deepEqual(messages.at(-1), { role: "user", content: SUMMARY }, "the model sees the finished summary only");
    // A page past its time is still served, while it is built anew, in English again.
    const stored = tables.place_living_cache![0]!, past = (stored.cached_at = ago(30 * DAY));
    assert.deepEqual((await ask("vi", page)).body, vietnamese);
    for (let i = 0; i < 1_000 && stored.cached_at === past; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(stored.payload.timeline.weatherBrief, SUN);
  });

  /** The code as another process has it: it remembers nothing and knows only what is stored. */
  const anotherProcess = async (name: string) => await import(`../lib/places/placeAiSummary.js?process=${encodeURIComponent(name)}`) as typeof import("../lib/places/placeAiSummary.js");

  it("pays for one translation however many people open it at once, in this process and in the next", async () => {
    const asked = model();
    const { tables, summary } = world();
    const [here, there] = [await anotherProcess("here"), await anotherProcess("there")];
    const read = async (from: typeof here, english = summary) => (await from.summaryInLanguage("vi", PLACE, english, memoryDb(tables) as never)).text;
    assert.deepEqual(await Promise.all(Array.from({ length: 5 }, () => read(here))), Array(5).fill(IN.vi));
    assert.equal(await read(there), IN.vi);
    assert.equal(asked.length, 1);
    // A new summary makes the translation of the old one worthless.
    model(() => "Du khách khen sân thượng ở đây.");
    assert.equal(await read(there, { ...summary, text: "Travelers praise the terrace.", generatedAt: ago(0) }), "Du khách khen sân thượng ở đây.");
    assert.equal(tables.content_translations!.length, 1, "in the row of the old one");
  });

  it("stays in English, and pays nothing more for an hour, when there is no translation to be had", async () => {
    const useless: [string, (language: string) => string][] = [
      ["an answer in English", () => "Travelers praise the coffee at Cafe Cộng. Some say it may be busy at noon."], ["no answer", () => ""],
      ["an answer that breaks off", () => "Du khách khen cà phê ở đây. Một số người nói buổi trưa có thể"], ["a failure", () => { throw new Error("the model is down"); }],
    ];
    for (const [name, answer] of useless) {
      const asked = model(answer);
      const { tables, summary, generatedAt } = world();
      const ask = await area("placeLiving", tables);
      for (let i = 0; i < 3; i += 1) assert.equal((await ask("vi", page)).body.aiSummary.text, SUMMARY, name);
      assert.equal(asked.length, 1, name);
      assert.deepEqual(tables.content_translations!.map((row) => [row.status, row.translated_fields]), [["failed", { generatedAt }]], name);
      const { summaryInLanguage } = await anotherProcess(name);
      await summaryInLanguage("vi", PLACE, summary, memoryDb(tables) as never);
      assert.equal(asked.length, 1, `${name}: another process sees that it failed just now`);
      tables.content_translations![0]!.updated_at = ago(2 * HOUR);
      const now = model();
      assert.equal((await summaryInLanguage("vi", PLACE, summary, memoryDb(tables) as never)).text, IN.vi, `${name}: later it is tried again`);
      assert.equal(now.length, 1);
    }
  });

  it("tells a translation into Spanish, Portuguese, French, Japanese or Thai from English", async () => {
    const { summaryInLanguage } = await import("../lib/places/placeAiSummary.js");
    const said = async (locale: ServerLocale, answer: string) => { model(() => answer); const { tables, summary } = world(); return (await summaryInLanguage(locale, PLACE, summary, memoryDb(tables) as never)).text; };
    for (const locale of ["es", "pt", "fr", "ja", "th"] as const) assert.deepEqual([await said(locale, IN[locale]!), await said(locale, "Travelers love the café at La Marina de Hội An. It can be busy at noon.")], [IN[locale], SUMMARY], locale);
    assert.equal(await said("ja", IN.zh!), SUMMARY, "Chinese instead of Japanese");
  });

  it("tells a translation into Korean or Chinese from English with a word or a name in it", async () => {
    const { summaryInLanguage } = await import("../lib/places/placeAiSummary.js");
    const said = async (locale: ServerLocale, answer: string) => { model(() => answer); const { tables, summary } = world(); return (await summaryInLanguage(locale, PLACE, summary, memoryDb(tables) as never)).text; };
    for (const locale of ["ko", "zh"] as const) assert.equal(await said(locale, IN[locale]!), IN[locale]);
    const named = "旅行者称赞 Cafe Cong 的 cà phê sữa đá。中午可能很忙。";
    assert.equal(await said("zh", named), named, "names in Latin letters do not make it English");
    assert.deepEqual([await said("ko", "Travelers praise the 커피 at Cafe Cong. Some say it can be busy at noon."), await said("zh", "Travelers praise the 咖啡 at Cafe Cong. Some say it can be busy at noon.")], [SUMMARY, SUMMARY]);
    assert.equal(await said("zh", "旅行者称赞这里的咖啡。有人说中午可能"), SUMMARY, "broken off");
  });

  it("asks nobody while the stored translations cannot be read, and only once when nothing can be stored", async () => {
    const asked = model();
    const unread = await area("placeLiving", world().tables, { fails: (op) => op.table === "content_translations" && op.kind === "select" });
    for (let i = 0; i < 3; i += 1) {
      const { aiSummary } = (await unread("ar", page)).body;
      assert.equal(aiSummary.text, SUMMARY);
      isIn("ar", aiSummary.disclaimer);
    }
    assert.equal(asked.length, 0);
    const unwritable = await area("placeLiving", world().tables, { fails: (op) => op.table === "content_translations" && op.kind === "upsert" });
    for (let i = 0; i < 3; i += 1) assert.equal((await unwritable("ar", page)).body.aiSummary.text, IN.ar);
    assert.equal(asked.length, 1);
  });

  it("does not wait long for a translation: this reader gets the English text, the next one the translation", { timeout: 30_000 }, async () => {
    const { summaryInLanguage } = await import("../lib/places/placeAiSummary.js");
    let answer!: (text: string) => void;
    model(() => new Promise<string>((resolve) => { answer = resolve; }));
    const { tables, summary } = world();
    const db = memoryDb(tables) as never;
    assert.equal((await summaryInLanguage("vi", PLACE, summary, db, 20)).text, SUMMARY);
    answer(IN.vi!);
    assert.equal((await summaryInLanguage("vi", PLACE, summary, db)).text, IN.vi);
  });

  it("drops the translation with the summary when one of its posts was edited or is gone, and translates nothing then", async () => {
    const asked = model();
    const { tables } = world();
    const ask = await area("placeLiving", tables);
    assert.equal((await ask("vi", page)).body.aiSummary.text, IN.vi);
    tables.posts![0]!.updated_at = ago(0);
    assert.equal((await ask("vi", page)).body.aiSummary, null);
    tables.posts!.shift();
    assert.equal((await ask("ar", page)).body.aiSummary, null);
    assert.equal(asked.length, 1);
  });

  it("is written from the posts in English whoever opens it first, with the request the prompt was tested with", async () => {
    const asked = model((language) => (language === "en" ? SUMMARY : IN[language]!));
    const { tables } = world({ place_ai_summaries: [], place_living_cache: [] });
    const ask = await area("placeLiving", tables);
    assert.equal((await ask("vi", page)).body.aiSummary.text, IN.vi);
    assert.equal(asked.length, 2, "one to write it, one to translate it");
    const [writing, translating] = asked;
    assert.deepEqual([writing!.messages.length, writing!.max_completion_tokens], [1, 400]);
    assert.doesNotMatch(writing!.messages[0].content, /Vietnamese|Arabic/);
    assert.match(writing!.messages[0].content, /^You are summarizing what travelers say about "Cafe Cong"\.\nOnly use the community observations/);
    assert.deepEqual([translating!.messages.at(-1).content, translating!.model], [SUMMARY, writing!.model]);
    assert.deepEqual([tables.place_ai_summaries![0]!.text, tables.place_living_cache![0]!.payload.aiSummary.text, tables.place_living_cache![0]!.payload.aiSummary.disclaimer], [SUMMARY, SUMMARY, NOTE]);
  });

  it("has the weather beside a list of posts in the reader's language too", async () => {
    const ask = await area("placeLiving", world().tables);
    const brief = async (language: string) => (await ask(language, `${page}/timeline?slice=today`)).body.weatherBrief;
    assert.equal(await brief("vi"), "Dự báo trời nắng, cao nhất khoảng 33°C — rất hợp cho hoạt động ngoài trời.");
    isIn("ar", await brief("ar"));
    assert.equal(await brief("en"), SUN);
  });
});

describe("sentences of this area that are stored in English and found again by their wording", () => {
  it("are all in the language files", () => {
    // A value stands as "7". What is only a value (the name of a place, a caption) is not a sentence of ours.
    const kept: [namespace: string, file: string, fields: string[]][] = [
      ["area", "src/lib/places/recaps.ts", ["title", "body"]], ["area", "src/lib/neighborhoodMatch.ts", ["GRID_NAMES", "CATEGORY_LABELS", "strengthWord", "label"]],
      ["area", "src/lib/weatherCache.ts", ["buildBriefSummary"]], ["weather", "src/lib/weatherCache.ts", ["wmoSummary"]],
      ...["geofence", "safeReturn", "hiddenGems", "location"].map((route): [string, string, string[]] => ["memorySuggestion", `src/routes/${route}.ts`, ["suggestionReason"]]),
      ["memorySuggestion", "src/routes/safeReturn.ts", ["title"]],
    ];
    const lost: string[] = [];
    for (const [namespace, file, fields] of kept) {
      // The page of a place asks for the weather of one day, so no sentence there names some of the days.
      const sentences = keptSentences(file, fields).filter((text) => !text.startsWith("Rain forecast on 7"));
      assert.ok(sentences.length > 0, `nothing found in ${file}`);
      for (const text of sentences) for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) if (storedText(locale, namespace, text) === text && !(LIKE_ENGLISH.has(locale) && /^\p{L}+$/u.test(text))) lost.push(`${locale} ${file}: ${text}`);
    }
    for (const life of keptSentences("src/lib/neighborhoodMatch.ts", ["day", "night"])) for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) {
      const key = `area.life_${life}` as Parameters<typeof tr>[1];
      if (tr(locale as ServerLocale, key) === key) lost.push(`${locale}: ${life}`);
    }
    assert.deepEqual(lost, []);
  });
});
