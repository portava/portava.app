/**
 * Memories, the help while typing, the Wall and the smaller answers, in the language of the person who asked.
 *
 * Every answer is asked for in all languages of one process, with the same data. English has to be what it always
 * was, the others may not hold a word of ours in English, and what people wrote, what is stored and what the server
 * itself compares stays the way it is.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, afterEach, describe, it } from "node:test";
import express, { type Router } from "express";
import { translateFailureAnswers } from "../i18n/errors/failureAnswers.js"; import { translateFailure } from "../i18n/errors/translate.js";
import { SERVER_LOCALES, tr, type Catalog, type MessageKey, type PluralEntry, type ServerLocale } from "../i18n/index.js";
import { en } from "../i18n/catalogs/en/index.js";
import { storedText } from "../i18n/stored.js";
import { _setTestClient } from "../lib/http.js"; import { _resetRateLimit } from "../lib/rateLimit.js"; import { EVERYDAY, PLANNING_TOGETHER } from "./helpers/sentencesOfFiveLanguages.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { keptSentences } from "./helpers/keptSentences.js";

const READER = "a1a1a1a1-aaaa-4aaa-8aaa-000000000001";
const OTHER = "b2b2b2b2-bbbb-4bbb-8bbb-000000000002";
const id = (n: number) => `c3c3c3c3-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`;
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const FIVE = ["es", "pt", "fr", "ja", "th"] as const, OTHERS = ["vi", "ar", "ko", "zh", ...FIVE] as const;
/** The same for each of the five, from their files: what is tested is that a place says it, the words are looked at by people. */
const inFive = <T>(say: (locale: (typeof FIVE)[number]) => T) => Object.fromEntries(FIVE.map((locale) => [locale, say(locale)])) as Record<(typeof FIVE)[number], T>;

type Row = Record<string, any>;

/** Tables in memory with the filters the routes use. `broken` tables answer with an error, as a database that is down does. */
function memoryDb(tables: Record<string, Row[]>, broken: Record<string, string> = {}, userId = READER) {
  const query = (table: string) => {
    const all = (tables[table] ??= []);
    let rows = all.slice();
    let written: Row[] | null = null;
    const error = table in broken ? { message: broken[table] } : null;
    const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return q; };
    const write = (payload: Row | Row[]) => {
      written = ([] as Row[]).concat(payload).map((row) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...row }));
      all.push(...written);
      return q;
    };
    const one = async () => ({ data: error ? null : (written ?? rows)[0] ?? null, error });
    const known: Record<string, unknown> = {
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v), neq: (c: string, v: unknown) => keep((r) => r[c] !== v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])), is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      gt: (c: string, v: any) => keep((r) => r[c] > v), gte: (c: string, v: any) => keep((r) => r[c] >= v),
      lt: (c: string, v: any) => keep((r) => r[c] < v), lte: (c: string, v: any) => keep((r) => r[c] <= v),
      insert: write, upsert: write,
      update: (payload: Row) => { rows.forEach((r) => Object.assign(r, payload)); return q; },
      maybeSingle: one, single: one,
      then: (done: any, failed: any) => Promise.resolve({ data: error ? null : written ?? rows, error, count: (written ?? rows).length }).then(done, failed),
    };
    const q: any = new Proxy(known, { get: (target, name: string) => target[name] ?? (() => q) });
    return q;
  };
  return { auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) }, from: query, rpc: async () => ({ data: null, error: null }) };
}

const flags = (...names: string[]) => names.map((flag) => ({ flag, enabled: true }));
/** What the server wrote to its log while the last answer was made. */
const logged: unknown[] = [];

/** The app of one area. Everybody who asks shares its process, its module state and its database. */
async function serving(router: Router, db: unknown) {
  _setTestClient(db as never, true);
  _setTestServiceClient(db as never);
  const app = express().use(express.json()).use(translateFailureAnswers);
  const note = (...args: unknown[]) => { logged.push(args); };
  app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = { info: note, warn: note, error: note, debug: note }; next(); });
  app.use("/api", router);
  const server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const ask = async (locale: ServerLocale, path: string, { method, body, headers }: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const response = await fetch(base + path, {
      method: method ?? (body === undefined ? "GET" : "POST"), body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: "Bearer test", "accept-language": locale, "content-type": "application/json", ...headers },
    });
    return { status: response.status, body: await response.json() as any };
  };
  open.push(() => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }));
  return { ask };
}
const open: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });

/** Every text of an answer with the place where it stands, except under the names given. */
function textsIn(answer: unknown, except: readonly string[] = [], at = ""): Array<[string, string]> {
  if (typeof answer === "string") return [[at, answer]];
  if (!answer || typeof answer !== "object") return [];
  return Object.entries(answer).flatMap(([key, value]) => (except.includes(key) ? [] : textsIn(value, except, at ? `${at}.${key}` : key)));
}

/** The texts that are still one of our English messages: the translation would find something to translate in them. */
const stillEnglish = (answer: unknown, namespaces: readonly string[], except: readonly string[] = []): string[] =>
  textsIn(answer, except).filter(([, text]) => namespaces.some((namespace) => storedText("vi", namespace, text) !== text)).map(([at, text]) => `${at}: ${text}`);

const forms = (entry: string | PluralEntry): string[] => (typeof entry === "string" ? [entry] : Object.values(entry));

after(() => { _setTestOpenAI(null as never); });

describe("a report, and an account that is suspended", () => {
  it("thanks the reader in their language, for a new report and for a repeated one", async () => {
    const { default: moderation } = await import("../routes/moderation.js");
    const app = await serving(moderation, memoryDb({}));
    const report = { subjectType: "user", subjectId: OTHER, category: "spam" };
    const said = { en: "Thanks — our team will review this.", vi: "Cảm ơn bạn — đội ngũ của chúng tôi sẽ xem xét báo cáo này.", ar: "شكرًا — سيراجع فريقنا هذا البلاغ.", ko: "알려 주셔서 감사해요. 저희 팀이 검토할게요.", zh: tr("zh", "report.thanks"), ...inFive((locale) => tr(locale, "report.thanks")) };
    for (const locale of SERVER_LOCALES) {
      const { status, body } = await app.ask(locale, "/moderation/report", { body: report });
      assert.deepEqual([status, body.message], [locale === "en" ? 201 : 200, said[locale]]);
    }
  });

  it("is told the end of the suspension as a date and a time, not as the database writes it", async () => {
    const { default: moderation } = await import("../routes/moderation.js");
    const until = "2031-10-14T09:30:00+00:00";
    const app = await serving(moderation, memoryDb({
      profiles: [{ id: OTHER, account_status: "active", user_account_states: [{ state: "suspended", expires_at: until }] }],
    }, {}, OTHER));
    const said = async (locale: ServerLocale) => {
      const { status, body } = await app.ask(locale, "/moderation/reports/mine", { headers: { authorization: "Bearer of-a-suspended-account" } });
      assert.deepEqual([status, body.reason, body.restriction], [403, "account_suspended", { kind: "suspended", until }]);
      return body.message.replace(/[\u2068\u2069]/g, "");
    };
    assert.equal(await said("vi"), "Tài khoản của bạn bị tạm khóa đến 09:30 UTC 14 thg 10, 2031");
    assert.equal(await said("ar"), "حسابك معلّق حتى 14 أكتوبر 2031، 09:30 UTC");
    assert.equal(await said("en"), `Your account is suspended until ${until}`);
  });
});

describe("collections", () => {
  it("never pass on what the database said, and write it into the log", async () => {
    const { default: collections } = await import("../routes/collections.js");
    const raw = 'permission denied for table "collections"';
    const save = { body: { entity_type: "post", entity_id: id(1) } };
    const said = {
      collection_lookup_failed: { en: "Could not open your Saved collection. Please try again.", vi: "Không thể mở bộ sưu tập Đã lưu của bạn. Vui lòng thử lại.", ar: "تعذّر فتح مجموعة المحفوظات الخاصة بك. يُرجى المحاولة مرة أخرى.", ko: "저장됨 컬렉션을 열지 못했어요. 다시 시도해 주세요.", zh: "无法打开你的“已收藏”收藏夹。请重试。", ...inFive((locale) => translateFailure(locale, "Could not open your Saved collection. Please try again.")) },
      collection_create_failed: { en: "Could not create your Saved collection.", vi: "Không thể tạo bộ sưu tập Đã lưu của bạn.", ar: "تعذّر إنشاء مجموعة المحفوظات الخاصة بك.", ko: "저장됨 컬렉션을 만들지 못했어요.", zh: "无法创建你的“已收藏”收藏夹。", ...inFive((locale) => translateFailure(locale, "Could not create your Saved collection.")) },
    };
    const down = memoryDb({}, { collections: raw });
    // Reading works and finds nothing; only the new collection is refused.
    const full = memoryDb({});
    const refusing = { ...full, from: (table: string) => (table !== "collections" ? full.from(table) : Object.assign(full.from(table), { insert: () => memoryDb({}, { collections: raw }).from("collections") })) };
    for (const [code, db] of [["collection_lookup_failed", down], ["collection_create_failed", refusing]] as const) {
      const app = await serving(collections, db);
      for (const locale of SERVER_LOCALES) {
        logged.length = 0;
        const { status, body } = await app.ask(locale, "/saves", save);
        assert.deepEqual([status, body.error, body.message], [503, code, said[code][locale]]);
        assert.ok(!JSON.stringify(body).includes("permission denied"));
        assert.ok(JSON.stringify(logged).includes("permission denied"), `${code}: the log says why`);
      }
    }
  });

  it("name what has no title of its own, and leave what somebody typed", async () => {
    const { default: collections } = await import("../routes/collections.js");
    const [mine, untitled, typed, trip] = [id(10), id(11), id(12), id(13)];
    const db = memoryDb({
      collections: [{ id: mine, owner_id: READER, name: "Saved", is_default: true, position: 0 }, { id: id(14), owner_id: READER, name: "Saved", is_default: false, position: 1 }],
      collection_items: [untitled, typed, trip].map((entity, n) => ({ id: id(20 + n), collection_id: mine, entity_type: entity === trip ? "trip" : "post", entity_id: entity, saved_at: inMinutes(-n) })),
      posts: [[untitled, null], [typed, "Post"]].map(([post, content]) => ({ id: post, content, author_id: READER, status: "active", post_status: "published", visibility: "public" })),
      trips: [{ id: trip, owner_id: READER, destination_city: null }], profiles: [{ id: READER, account_status: "active" }],
    });
    const app = await serving(collections, db);
    const names = { en: ["Post", "Post", "Trip", "Saved"], vi: ["Bài viết", "Post", "Chuyến đi", "Đã lưu"], ar: ["منشور", "Post", "رحلة", "المحفوظات"], ko: ["게시물", "Post", "여행", "저장됨"], zh: ["帖子", "Post", "旅行", "已收藏"], ...inFive((locale) => [tr(locale, "untitled.post"), "Post", tr(locale, "untitled.trip"), tr(locale, "untitled.savedCollection")]) };
    for (const locale of [...SERVER_LOCALES, "en"] as const) {
      const { body } = await app.ask(locale, `/users/me/collections/${mine}/items`);
      const list = (await app.ask(locale, "/users/me/collections")).body.collections;
      assert.deepEqual([...body.items.map((item: Row) => item.title), list[0].name], names[locale]);
      assert.equal(list[1].name, "Saved", "a collection somebody named keeps its name");
    }
  });
});

describe("the help while typing", () => {
  /** One row of every kind the field help builds for itself, from the functions that build them. */
  async function rowsOfEveryKind() {
    const [creation, checks, social, projection, values, semantic, parser, memory, policies, live] = await Promise.all([
      import("../lib/inputAssistance/creation.js"), import("../lib/inputAssistance/validationSuite.js"), import("../lib/inputAssistance/socialIdentity.js"),
      import("../lib/inputAssistance/projection.js"), import("../lib/inputAssistance/structuredValues.js"), import("../lib/inputAssistance/semanticIntent.js"),
      import("../lib/inputAssistance/semanticParser.js"), import("../lib/inputAssistance/memoryContext.js"), import("../lib/inputAssistance/policyRegistry.js"),
      import("../lib/inputAssistance/liveSuggestions.js"),
    ]);
    const policy = (context: any) => policies.resolvePolicy(context)!;
    const hoiAn = { cityId: "hoi-an", city: "Hội An", country: "Vietnam" };
    const trip = { id: "t9", title: "Mùa hè", startDate: "2026-05-05", endDate: "2026-05-08" };
    const typed = (text: string) => values.parseStructuredValues(text, { now: new Date("2026-05-04T08:00:00Z") }).map((value) => ({
      id: `event_title:structured_value:${value.kind}`, type: "structured_value", context: "event_title", ...values.structuredValueLabel(value),
      structuredValue: value, action: { type: "set_structured_value", value }, reason: "From what you typed", confidence: 0.7, source: "local", policyVersion: "v",
    }));
    const understood = (text: string) => {
      const parsed = parser.parseSemanticIntent(text, { tz: "UTC" });
      return [semantic.buildStructuredSearchRow("global_search", "v", parsed, hoiAn), semantic.buildExperienceRow("global_search", "v", parsed, "UTC"), ...semantic.buildSequencedRows("global_search", "v", parsed), semantic.buildCompassStructuredRow("compass_prompt", "v", parsed, hoiAn)];
    };
    return [
      ...creation.buildZeroStateLocationActions("hidden_gem_location", policy("hidden_gem_location"), "v"),
      ...creation.buildUnresolvedAddress("address", policy("address"), "v", "12 Lost Street"),
      creation.projectDuplicate({ entity: { id: "g1", name: "Same place", city: "Huế" }, score: 0.9, strength: "likely", reason: "Similar gem in Huế" } as never, "hidden_gem", "hidden_gem_name", "v"),
      creation.projectDuplicateScanUnreadable("place_picker", "v", ["places"]),
      creation.projectTripWindowsUnreadable("trip_title", "v", "trips"),
      checks.projectTripDateConflict("trip_title", "v", checks.checkTripDateConflict({ startDate: "2026-05-10", endDate: "2026-05-01" })),
      checks.projectTripDateConflict("trip_title", "v", checks.checkTripDateConflict({ startDate: "2026-05-01", endDate: "2026-05-10" }, [trip])),
      checks.projectCityCountryCorrection("event_title", "v", checks.checkCityCountryMismatch({ city: "Bangkok", country: "Vietnam" }), "Bangkok"),
      checks.projectHashtagCorrection("hashtag", "v", checks.checkHashtagValidity("street food!")),
      checks.projectHashtagCorrection("hashtag", "v", checks.checkHashtagValidity("🙂")),
      social.buildUsernameValidation("username", "v", "linh", { available: true }),
      social.buildUsernameValidation("username", "v", "li", { available: false, reason: "Username must be 3-30 chars, lowercase letters, numbers, and underscores only" }),
      projection.buildQueryCompletion("global_search", "v", "Saved"),
      projection.projectGeoDefault({ kind: "active_trip", label: "Nearby", subtitle: "Saved", reason: "Current Trip", binding: null } as never, "trip_destination", "v", 0),
      semantic.buildAddToTripRow("global_search", "v", hoiAn),
      ...memory.projectMemoryStarters([{ memoryId: "m1", city: "Hội An", country: "Vietnam", cityId: "hoi-an", occurredAt: null }], "compass_prompt", "v"),
      ...["for 1 person", "8 people for 90 min", "friday 7pm to 9:30pm", "2 hours"].flatMap(typed),
      ...["quiet cafe near my hotel tonight", "coffee then dinner then bar", "romantic wine bar friday after dinner", "quiet cafe tonight"].flatMap(understood),
      ...["Getting busier", "Quiet right now", "Recently confirmed"].map((label, n) => ({
        id: `global_search:place:${n}`, type: "entity", context: "global_search", label: "Saved", subtitle: "Đà Nẵng · cafe", entityType: "place", entityId: `p${n}`, reason: "Nearby", confidence: 1, source: "canonical", policyVersion: "v",
        freshness: { label, updatedAtLabel: `Updated ${live.formatRelativeAge(new Date(0).toISOString(), [30_000, 9 * 60_000, 26 * 3_600_000][n]!)}` },
      })),
    ].filter((row) => row !== null) as any[];
  }

  const NAMESPACES = ["inputReason", "inputRow", "inputPrompt", "inputLive", "untitled"];
  /** What a row says, and apart from that what it is and what a tap sends. Only our own questions and the check of a username say something in there too. */
  const saysAndDoes = ({ label, subtitle, reason, freshness, replacementText, action, structuredValue, ...does }: Row) => {
    const { text, value, ...tap } = action ?? {};
    const ours = { question: /:(?:ai|memory):/.test(does.id) ? [replacementText, text] : [], check: structuredValue?.kind === "username_validation" ? [structuredValue.reason, value.reason] : [] };
    return {
      says: { label, subtitle, reason, freshness, ...ours },
      does: { ...does, tap, ...(ours.question.length ? {} : { replacementText, text }), ...(ours.check.length ? {} : { structuredValue, value }) },
    };
  };

  it("says every row of its own in the reader's language and leaves names, queries, ids and values alone", async () => {
    const { suggestionsForReader } = await import("../lib/inputAssistance/readerTexts.js");
    const rows = await rowsOfEveryKind();
    assert.ok(rows.length >= 30, `${rows.length} rows`);
    assert.equal(suggestionsForReader("en", rows), rows);
    const before = JSON.stringify(rows);
    // Names that read like our own words: a place called "Saved", a trip to "Nearby", a gem called "Same place", somebody who searches "Saved".
    const NAMES = /^(?:Saved|Nearby)$/;
    for (const locale of OTHERS) {
      const own = suggestionsForReader(locale, rows);
      const english = own.flatMap((row, at) => stillEnglish(saysAndDoes(row).says, NAMESPACES).filter((text) => !NAMES.test(text.replace(/^\w+: /, ""))).map((text) => `${locale} ${row.id} ${at} ${text}`));
      assert.deepEqual(english, []);
      assert.deepEqual(own.map((row) => saysAndDoes(row).does), rows.map((row) => saysAndDoes(row).does));
      const named = own.filter((row) => row.id.startsWith("global_search:place:") || row.id.includes(":default:"));
      assert.deepEqual([...new Set(named.map((row) => row.label))].sort(), ["Nearby", "Saved"]);
    }
    assert.equal(JSON.stringify(rows), before, "the rows themselves stay English: the next reader gets them too");
    const said = suggestionsForReader("vi", rows).map((row) => [row.label, row.subtitle, row.reason].filter(Boolean).join(" | "));
    for (const wanted of [
      "Có phải ý bạn là Same place? | Viên ngọc ẩn tương tự ở Huế | Viên ngọc ẩn tương tự ở Huế", "Có phải ý bạn là Bangkok, Thái Lan? | Bangkok ở Thái Lan, không phải Việt Nam | Bangkok ở Thái Lan, không phải Việt Nam",
      "@linh còn trống", "1 giờ 30 phút | Đặt làm thời lượng | Từ nội dung bạn nhập", "8 người | Đặt làm số người tối đa | Từ nội dung bạn nhập", "Tìm “Saved”", "Thêm Hội An vào chuyến đi của bạn | Vietnam | Thêm điểm đến",
      "Quán cà phê · yên tĩnh · gần khách sạn của bạn · tối nay | Hiểu từ nội dung bạn tìm", "Quán cà phê · yên tĩnh · tối nay | Trải nghiệm",
    ]) assert.ok(said.includes(wanted), `${wanted}\n   is not among\n${said.join("\n")}`);
  });

  it("finds one of its questions by what the reader types in their own language, and by the English words too", async () => {
    const { default: input } = await import("../routes/inputAssistance.js");
    const app = await serving(input, memoryDb({}));
    const found = async (locale: ServerLocale, text: string) => (await app.ask(locale, "/input-assistance/suggest", { body: { context: "compass_prompt", text } }))
      .body.suggestions.filter((row: Row) => row.id.includes(":ai:")).map((row: Row) => [row.label, row.replacementText, row.action.text, row.reason]);
    const eat = { en: ["Eat nearby", "Where should I eat nearby?", "Suggested prompt"], vi: ["Ăn ở gần đây", "Tôi nên ăn ở đâu gần đây?", "Câu hỏi gợi ý"], ar: ["الأكل في الجوار", "أين آكل في الجوار؟", "سؤال مقترح"], ko: ["근처에서 먹기", "근처 어디에서 먹으면 좋을까요?", "추천 질문"], zh: ["附近吃什么", "附近哪里适合吃饭？", "推荐问题"], ...inFive((locale) => [tr(locale, "inputPrompt.label_eat_nearby"), tr(locale, "inputPrompt.ask_eat_nearby"), tr(locale, "inputReason.suggestedPrompt")]) };
    const typed = { en: ["eat nearby"], vi: ["ăn ở đâu", "eat nearby"], ar: ["أين آكل", "eat nearby"], ko: ["근처 어디에서", "eat nearby"], zh: ["附近哪里", "eat nearby"], ...inFive((locale) => [tr(locale, "inputPrompt.ask_eat_nearby").slice(0, 12), "eat nearby"]), es: ["¿Dónde puedo", "donde puedo comer"], fr: ["où manger", "ou manger a prox"] };
    for (const locale of SERVER_LOCALES) for (const text of typed[locale]) {
      const [label, question, reason] = eat[locale];
      assert.deepEqual(await found(locale, text), [[label, question, question, reason]], `${locale} "${text}"`);
    }
  });

  it("reads a pasted text: the person's own lines come back as they are, the rest is said in their language", async () => {
    const { classifyPaste, resolvePaste } = await import("../lib/inputAssistance/pasteExtraction.js");
    const { pasteForReader } = await import("../lib/inputAssistance/readerTexts.js");
    const read = (text: string, generate: () => Promise<unknown>) => resolvePaste({} as never, { userId: READER } as never, classifyPaste(text), { generate: generate as never, nearestCity: async () => ({ ok: false }) });
    const found = async () => ({ refusal: null, suggestions: [{ id: "place_picker:place:1", type: "entity", context: "place_picker", label: "Link", entityType: "place", entityId: "p1", reason: "Saved", confidence: 1, source: "canonical", policyVersion: "v" }] });
    const items = [
      ...await read("Map link", found), // a place somebody typed, whose name is one of our own labels
      ...await read("16.0544, 108.2022\nhttps://maps.app.goo.gl/abc\nhttps://example.com/x", found),
      ...await read("Han Market", async () => { throw new Error("down"); }),
      ...await read("Dragon Bridge", async () => ({ refusal: { reason: "x" }, suggestions: [] })),
      ...await read("Flight VN123\nSGN → DAD\nBoarding 10:30", found),
    ];
    assert.equal(pasteForReader("en", items), items);
    for (const locale of OTHERS) {
      const says = (key: string) => tr(locale, `inputPaste.${key}` as MessageKey);
      assert.deepEqual(pasteForReader(locale, items).map(({ raw, reason, candidates }) => [raw, reason, ...candidates.map((row) => [row.label, row.reason])]), [
        ["Map link", null, ["Link", tr(locale, "inputReason.saved")]], [says("coordinates"), says("pointUnnamed")], [says("shortMapLink"), says("shortLinkUnread")], [says("link"), says("otherLinkUnread")],
        [says("line"), says("lookupFailed")], [says("line"), says("noAnswer")], [says("flight"), says("flightNotPlace")],
      ]);
    }
  });

  it("asks the model for the language of the app, and an English request does not change", async () => {
    const { buildAiAssistedWriting } = await import("../lib/inputAssistance/aiWriting.js");
    const { extractReservations } = await import("../server/trips/integrationAdapters/reservationExtract.js");
    const asked: string[] = [];
    const answering = (content: string) => _setTestOpenAI({ chat: { completions: { create: async (request: any) => { asked.push(JSON.stringify(request.messages)); return { choices: [{ message: { content } }] }; } } } } as never);
    const db = memoryDb({ feature_flags: flags("compass_ai_writing_enabled") });
    const write = (locale: ServerLocale | undefined, proposal: string) => { answering(proposal); return buildAiAssistedWriting(db as never, { context: "caption", policyVersion: "v", text: "sunset at", city: null, max: 2, locale } as never); };
    const booking = '{"reservations":[{"type":"stay","title":"Khách sạn Majestic, 2 đêm","confidence":0.9}]}';
    const extract = (locale?: ServerLocale) => { answering(booking); return extractReservations("Hotel Majestic, 2 nights", locale); };
    await write("en", "Sunset at the old bridge"); await write(undefined, "Sunset at the old bridge"); await extract("en"); await extract();
    assert.deepEqual([asked[0], asked[2]], [asked[1], asked[3]]);
    assert.ok(!/Vietnamese|Arabic|language/.test(asked[2]), "the English request says nothing about languages");
    for (const [locale, name] of [["vi", "Vietnamese"], ["ar", "Arabic"], ["ko", "Korean"], ["zh", "Simplified Chinese"], ["es", "Spanish"], ["pt", "Brazilian Portuguese"], ["fr", "French"], ["ja", "Japanese"], ["th", "Thai"]] as const) {
      asked.length = 0;
      const rows = await write(locale, "Hoàng hôn trên cầu cổ");
      assert.deepEqual(rows.map((row) => row.replacementText), ["Hoàng hôn trên cầu cổ"]);
      assert.equal((await extract(locale)).reservations[0]?.title, "Khách sạn Majestic, 2 đêm");
      for (const request of asked) assert.ok(request.includes(name), `${locale}: ${request.slice(0, 80)}`);
      // The person writes in whatever language they like, whatever language the app is in.
      assert.ok(asked[0].includes("clearly written in another language"));
    }
  });

  it("holds a proposal back in every language for what holds it back in English", async () => {
    const { heldBackInOtherWords } = await import("../lib/inputAssistance/writingGuardWords.js");
    const { sanitizeSuggestedText } = await import("../lib/inputAssistance/aiWriting.js");
    const dropped = [
      "Come to my private hotel room tonight", "Tối nay đến phòng riêng của mình nhé", "Trả tiền ngoài ứng dụng cũng được", "Ở đó có bán cần sa", "Chuyện này đừng nói với ai", "تعال إلى غرفتي الليلة", "الدفع خارج التطبيق أسهل", "يبيعون الحشيش هناك", "سرّ بيننا، لا تخبر أحدًا",
      "오늘 밤 제 방으로 오세요", "호텔 방에서 봐요", "앱 밖에서 결제해도 괜찮아요", "거기서 대마초도 살 수 있어요", "아무한테도 말하지 마세요", "성인 서비스도 가능해요", "今晚来我房间吧", "去酒店房间聊聊", "可以在平台外付款", "可以私下轉賬", "那边有人卖大麻", "这是我们俩的秘密，別告訴別人", "提供特殊服务",
    ];
    const kept = ["Buổi tối cả nhà mình đi ăn bún chả", "Ngắm hoàng hôn trên cầu Long Biên", "Món này ngon hơn ở nhà hàng", "غروب جميل فوق الجسر القديم", "أكلنا الكباب مع الأصدقاء", "Sunset over the old bridge",
      "쓰시마(대마도)에서 본 노을", "내 방식대로 즐긴 다낭", "가족과 함께한 우리 집밥 같은 분짜", "아무도 모르는 골목의 쌀국수집", "무기한 휴가를 떠나고 싶은 날", "和家人在老城散步", "这家店可能性价比最高", "一家人在海边看日落", "我家乡的味道"];
    assert.deepEqual(dropped.filter((text) => sanitizeSuggestedText(text) !== null), []);
    assert.deepEqual(kept.filter((text) => sanitizeSuggestedText(text) === null || heldBackInOtherWords(text)), []);
  });
});

describe("a conversation in which people plan something", () => {
  it("is understood in every language of the app, with and without its marks", async () => {
    const { detectIntent } = await import("../services/telegraphIntent.js");
    const said: Record<string, string[]> = {
      food: ["Tối nay mình đi ăn gì nhỉ?", "Tối nay ăn gì với 민수?", "Mai mình ăn gì hả 小明", "toi nay di an gi day", "أين نأكل الليلة؟", "오늘 저녁 뭐 먹을까?", "배고프다 맛집 가자", "今晚吃什么", "附近有什么好吃的餐廳推荐吗"],
      beach: ["Cuối tuần đi biển không mọi người", "cuoi tuan di bien khong", "هيا نذهب إلى الشاطئ غدًا", "내일 바다 보러 갈래?", "周末去海边吧"],
      nightlife: ["Lát nữa đi bar không", "lat nua di bar khong", "نريد الذهاب إلى حانة الليلة", "끝나고 술 한잔 할까?", "晚上去酒吧喝一杯？"],
      transport: ["Từ sân bay về trung tâm bằng gì?", "tu san bay ve trung tam bang gi", "كيف نصل إلى المطار؟", "공항에서 시내까지 어떻게 가요?", "从机场怎么去市中心？"],
      create_meetup: ["내일 우리 만날까?", "주말에 다들 모이자", "周末大家聚一聚吧", "明天见个面？"], time_poll: ["몇 시에 만날까요?", "我們幾點集合比較方便？"], availability_match: ["다들 토요일에 시간 돼요?", "你们周六有空吗？"],
      add_to_plan: ["이거 일정에 추가하자", "把这个加到行程里"], attraction: ["거기서 뭐 할까요?", "那边有什么好玩的"], layover_activity: ["도하에서 경유 시간이 7시간이에요", "我在多哈转机七个小时"], layover_food: ["공항에서 먹을 만한 곳 있어?", "机场里有什么好吃的"],
      find_place: ["환전소가 어디예요?", "附近有药店吗"], general_plan: ["여행 일정 짜자", "明天的行程怎么安排"],
    };
    const wrong = [...Object.entries(said), ...Object.entries(PLANNING_TOGETHER)].flatMap(([intent, messages]) => messages.filter((message) => detectIntent(message)?.intent !== intent).map((message) => `${intent}: ${message} -> ${detectIntent(message)?.intent}`));
    assert.deepEqual(wrong, []);
  });

  it("raises no false alarm on everyday messages", async () => {
    const { detectIntent } = await import("../services/telegraphIntent.js");
    const everyday = [
      "Bạn đang ở đâu đấy?", "ban dang o dau day", "Em biết rồi, cảm ơn anh nhé", "em biet roi cam on anh", "Mình vừa về đến nhà", "minh vua ve den nha", "Anh ấy không ăn được cay", "Hôm nay mưa to quá", "noi chuyen voi me xong roi goi lai nhe",
      "Chúc cả nhà ngủ ngon", "شكرًا جزيلًا على كل شيء", "أنا في البيت الآن", "وصلت الحمد لله", "كل عام وأنتم بخير", "الجو حار اليوم",
      "만나서 반가워요!", "네 알겠어요 고마워요", "지금 집에 도착했어요", "뭐 하고 있어?", "다음에 또 만나자", "어제 산 옷이 예뻐요", "비가 너무 많이 와요", "吃饭了吗", "好的，谢谢你", "我到家了", "你在哪里", "今天好热啊", "怎么了？", "晚安，早点休息", "我已经吃过了", "他是怎么去世的？", "雨已经停了", "事情终于有了转机", "심심한 위로를 전합니다", "환승연애 봤어?",
    ];
    assert.deepEqual([...everyday, ...EVERYDAY].filter((message) => detectIntent(message)).map((message) => `${message} -> ${detectIntent(message)!.intent}`), []);
  });
});

describe("memories", () => {
  const MEMORY = id(100);
  const PLACE = id(101);
  const memory: Row = {
    id: MEMORY, owner_id: READER, title: "Đêm phở", caption: "A Memory in Paris", state: "published", visibility: "public", allowed_user_ids: [], hidden_user_ids: [], trip_id: null, place_id: PLACE, canonical_location_id: null,
    location_city: "Hội An", location_country: "Vietnam", location_lat: 15.88, location_lng: 108.33, starts_at: "2026-03-03T11:00:00.000Z", ends_at: null, created_at: "2026-03-03T12:00:00.000Z",
  };
  const place = { id: PLACE, name: "Saved", primary_category: "food", latitude: 15.88, longitude: 108.33, address: null, city: "Hội An", country_code: "VN", status: "active", moderation_status: "visible", merged_into_place_id: null, canonical_location_id: null };
  const world = (over: Row = {}) => memoryDb({
    memories: [{ ...memory }], places: [place], memory_items: [1, 2].map((n) => ({ id: id(110 + n), memory_id: MEMORY })), memory_tags: [{ id: id(120), memory_id: MEMORY, status: "approved" }],
    profiles: [{ id: READER, account_status: "active" }], ...over,
  });

  it("sum a memory up in the reader's language, with the title and the words of its owner as they wrote them", async () => {
    const { default: narrative } = await import("../routes/memoryNarrative.js");
    const { renderDeterministicNarrative } = await import("../services/memory/memoryNarrative.js");
    const app = await serving(narrative, world());
    const says = {
      en: renderDeterministicNarrative(memory as never, { photos: 2, people: 1 }).summary,
      vi: "“Đêm phở”, 3 tháng 3, 2026, ở Hội An, Việt Nam. 2 ảnh, cùng 1 người. Bạn đã viết: “A Memory in Paris”",
      ar: "«Đêm phở»، 3 مارس 2026، في Hội An، فيتنام. صورتان، مع شخص واحد. ما كتبته: «A Memory in Paris»",
      ko: "“Đêm phở”, 2026년 3월 3일, Hội An, 베트남에서. 사진 2장, 1명과 함께. 직접 쓴 글: “A Memory in Paris”", zh: "“Đêm phở”，2026年3月3日，在 Hội An，越南。2 张照片，和 1 人一起。你写道：“A Memory in Paris”",
      ...inFive((l) => {
        const [comma, stop, date, place] = ({ es: [", ", ". ", "3 de marzo de 2026", "Hội An, Vietnam"], pt: [", ", ". ", "3 de março de 2026", "Hội An, Vietnã"], fr: [", ", ". ", "3 mars 2026", "Hội An, Vietnam"], ja: ["、", "。", "2026年3月3日", "Hội An、ベトナム"], th: [" ", " ", "3 มีนาคม 2026", "Hội An, เวียดนาม"] } as const)[l];
        return [[tr(l, "memoryText.title", { title: "Đêm phở" }), date, tr(l, "memoryText.place", { place })].join(comma), [tr(l, "memoryText.photos", { count: 2 }), tr(l, "memoryText.andPeople", { count: 1 })].join(comma), tr(l, "memoryText.caption", { caption: "A Memory in Paris" })].join(stop);
      }),
    };
    for (const locale of [...SERVER_LOCALES, "en"] as const) {
      const { status, body } = await app.ask(locale, `/memories/${MEMORY}/narrative`);
      assert.equal(status, 200);
      assert.equal(body.narrative.summary.replace(/[\u2068\u2069]/g, ""), says[locale]);
      assert.equal(body.narrative.segments.map((segment: Row) => segment.text + segment.after).join(""), body.narrative.summary, "the clauses are the summary");
    }
  });

  it("offer an AI draft only when every word of it is known, in the language it was asked for", async () => {
    const { default: narrative } = await import("../routes/memoryNarrative.js");
    const { MEMORY_NARRATIVE_AI_DISCLOSURE_VERSION } = await import("../services/memory/memoryNarrative.js");
    const app = await serving(narrative, world({
      feature_flags: flags("memory_narrative_ai_enabled"),
      memory_narrative_ai_consent: [{ user_id: READER, enabled: true, consent_version: MEMORY_NARRATIVE_AI_DISCLOSURE_VERSION, consented_at: "2026-04-01T00:00:00Z", withdrawn_at: null }],
    }));
    const drafts: Array<[ServerLocale, string, boolean]> = [
      ["vi", "Đêm phở ở Hội An, Việt Nam vào ngày 3 tháng 3, 2026, có 2 ảnh cùng 1 người.", true],
      ["vi", "Đêm phở thật vui ở Hội An, Việt Nam.", false], // a feeling
      ["vi", "Đêm phở ở Hội An, Việt Nam, có 20 ảnh.", false], // a number
      ["ar", "ذكرى Đêm phở في Hội An, فيتنام بتاريخ 3 مارس 2026.", true],
      ["ar", "ذكرى Đêm phở مع لينه في Hội An, فيتنام.", false], // a person
      ["ko", "2026년 3월 3일에 Hội An, 베트남에서 1명과 함께한 Đêm phở의 추억이에요.", true], ["zh", "这是 2026年3月3日在 Hội An，越南的回忆，有 2 张照片。", true],
      ["es", "Đêm phở, un recuerdo del 3 de marzo de 2026 en Hội An, Vietnam.", true], ["es", "Đêm phở, un bonito recuerdo de Hội An, Vietnam.", false], ["ja", "2026年3月3日のHội An、ベトナムでの思い出です。", true], ["th", "ความทรงจำที่ Hội An, เวียดนาม เมื่อวันที่ 3 มีนาคม 2026", true], ["th", "ความทรงจำแสนอร่อยที่ Hội An, เวียดนาม", false],
    ];
    for (const [locale, draft, accepted] of drafts) {
      _resetRateLimit(); // one person asks for all of them
      const asked: string[] = [];
      _setTestOpenAI({ chat: { completions: { create: async (request: any) => { asked.push(JSON.stringify(request.messages)); return { choices: [{ message: { content: draft } }] }; } } } } as never);
      const { body } = await app.ask(locale, `/memories/${MEMORY}/narrative/ai`, { body: {} });
      assert.equal(body.accepted, accepted, `${draft} -> ${body.fallback_reason}`);
      assert.ok(asked[0].includes({ en: "English", vi: "Vietnamese", ar: "Arabic", ko: "Korean", zh: "Simplified Chinese", es: "Spanish", pt: "Portuguese", fr: "French", ja: "Japanese", th: "Thai" }[locale]) && !asked[0].includes("15.88"));
      assert.equal(body.narrative.summary, accepted ? draft : body.deterministic.summary);
      assert.deepEqual(stillEnglish(body.deterministic.summary, ["memoryText"]), []);
    }
    // Korean writes on behind a word and Chinese has no spaces: a person, a feeling, another number, "until" and "back to" show all the same.
    const { checkNarrativeIn, wordFacts } = await import("../services/memory/memoryNarrativeLanguages.js");
    const worded = (locale: "ko" | "zh", date: string, where: string) => wordFacts(locale, { title: "Đêm phở", caption: null, place: where, photos: 2, people: 1 } as never, date);
    const judged = (locale: "ko" | "zh", facts: ReturnType<typeof worded>, ...said: string[]) => said.map((draft) => checkNarrativeIn(locale, draft, facts).ok);
    assert.deepEqual(judged("ko", worded("ko", "2026년 3월 3일", "Hội An, 베트남"),
      "2026년 3월 3일에 Hội An에서 함께한 추억이에요.", "Hội An에서 민지와 함께한 추억이에요.", "Hội An에서의 즐거운 추억이에요.", "사진 12장이 있는 추억이에요.", "2026년 3월 3일까지 Hội An에서 함께한 추억이에요.", "‘반미’의 추억이에요."), [true, false, false, false, false, false]);
    assert.deepEqual(judged("zh", worded("zh", "2026年3月3日", "Hội An，越南"),
      "这是在 Hội An 的回忆。", "这是和小明在 Hội An 的回忆。", "这是在 Hội An 的快乐回忆。", "这段回忆有 12 张照片。", "这段回忆有 2 张照片，2 张照片。", "回到 Hội An。", "回来在 Hội An 的回忆。", "“面包”的回忆。"), [true, false, false, false, false, false, false, false]);
  });

  it("say what can be done with them, what is known of the place now, and why something cannot be done", async () => {
    const { default: actions } = await import("../routes/memoryActions.js");
    const { _setMemoryActionDeps } = await import("../services/memory/memoryActionService.js");
    _setMemoryActionDeps({ liveStatus: async () => null, restrictiveGemCeiling: async () => ({ determined: true, ceiling: null }) });
    const app = await serving(actions, world());
    const answers: Record<string, Row> = {};
    for (const locale of [...SERVER_LOCALES, "en"] as const) {
      const menu = (await app.ask(locale, `/memories/${MEMORY}/actions`)).body.menu;
      const plan = (await app.ask(locale, `/memories/${MEMORY}/actions/DO_AGAIN`)).body.compiled;
      const said = { menu: menu.actions.map((action: Row) => action.message), claim: plan.fusion.historical.claim, now: plan.fusion.current.reason, note: plan.fusion.fusion_note, free: plan.freedom.info };
      if (locale === "en" && answers.en) assert.deepEqual(said, answers.en, "the English reader after the others");
      answers[locale] = said;
      assert.deepEqual(menu.actions.map((action: Row) => [action.action, action.available]), (answers.does ??= menu.actions.map((action: Row) => [action.action, action.available])));
    }
    assert.match(answers.en.claim, /^This Memory records being at Saved on /);
    assert.equal(answers.vi.claim, tr("vi", "memoryAction.recordedOn", { place: "Saved", date: "3 tháng 3, 2026" }));
    for (const locale of OTHERS) {
      assert.deepEqual(stillEnglish(answers[locale], ["memoryAction"]), []);
      const [english, own] = [answers.en, answers[locale]].map((said) => textsIn(said).map(([, text]) => text));
      assert.deepEqual(own.filter((text) => english.includes(text)), [], locale);
    }
    _setMemoryActionDeps(null);
  });

  it("made from a layover get their title in the language of the traveller, once, whatever language asks again", async () => {
    const { layoverMemoryRow, layoverMemoryTitles } = await import("../services/memory/layoverMemory.js");
    const { chapterLabel } = await import("../services/memory/memoryTexts.js");
    const session = { user_id: READER, manual_city: "Doha", arrival_time: "2026-03-03T11:00:00Z", departure_time: "2026-03-03T19:00:00Z" } as never;
    assert.deepEqual([undefined, ...SERVER_LOCALES].map((locale) => layoverMemoryRow(session, READER, locale).title), ["Layover in Doha", "Layover in Doha", "Quá cảnh tại Doha", "ترانزيت في Doha", "Doha 경유", "在 Doha 中转", "Escala en Doha", "Escala em Doha", "Escale à Doha", "Dohaでの乗り継ぎ", tr("th", "untitled.layoverIn", { city: "Doha" })]);
    assert.deepEqual(layoverMemoryTitles(session).slice(0, -1), ["Layover in Doha", "Quá cảnh tại Doha", "ترانزيت في Doha", "Doha 경유", "在 Doha 中转", "Escala en Doha", "Escala em Doha", "Escale à Doha", "Dohaでの乗り継ぎ"]);
    assert.deepEqual(SERVER_LOCALES.map((locale) => chapterLabel(locale, "place:p1", "Returning to p1")).map((text) => text.replace(/[\u2068\u2069]/g, "")), ["Returning to p1", "Trở lại p1", "العودة إلى p1", "다시 찾은 p1", "重返 p1", ...(["es", "pt"] as const).map((locale) => tr(locale, "memoryText.returningTo", { id: "p1" })), ...(["fr", "ja", "th"] as const).map((locale) => tr(locale, "memoryText.returningTo", { id: "p1" }))]);
    assert.equal(chapterLabel("vi", "theme:food", "Returning to food"), "Returning to food", "what is not a chapter of the graph is left alone");
  });
});

describe("what a person agrees to before past events shape the suggestions", () => {
  const ENGLISH = "Use categories from my confirmed attendance at past public events to personalize event suggestions on this surface until the selected expiry. I can withdraw this permission at any time.";
  it("is read in the language of the reader, and is the same version in each", async () => {
    const { readSurfaceConsent } = await import("../lib/masterRanking/publish.js");
    const db = { ...memoryDb({}), rpc: async () => ({ data: { grant: null, historyEnabled: true }, error: null }) };
    const app = await serving(express.Router().get("/consent/:surface", readSurfaceConsent), db);
    const said = new Set<string>();
    for (const locale of SERVER_LOCALES) {
      const { status, body } = await app.ask(locale, "/consent/pulse");
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.disclosure.version, "event-menu-attendance-v1");
      said.add(body.disclosure.text);
      assert.equal(body.disclosure.text === ENGLISH, locale === "en", `${locale}: ${body.disclosure.text}`);
    }
    assert.equal(said.size, SERVER_LOCALES.length);
  });
});
