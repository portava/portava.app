/**
 * The map, the answers about photos and videos, and a person's data file, in the language of whoever asks.
 *
 * Every question is asked in English, in Vietnamese, in Arabic and in English again, of one process with the same rows.
 * English must be the same before and after the others. The others may differ from it only in the texts that are shown,
 * and no English word of ours may be left in those. Codes, ids, numbers and what people wrote are the same for all.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, it, mock } from "node:test";
import express, { type Router } from "express";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { CLAIM_TYPES, LEGACY_CLAIM_TYPES } from "../lib/intelContracts.js";
import { _setTestClient } from "../lib/http.js"; import { _resetRateLimit } from "../lib/rateLimit.js"; import { finder } from "../lib/searchWords.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import { claimWords } from "../lib/claimTexts.js";
import { deriveCrowdFlow, summarizeCell } from "../lib/mapAggregation.js";
import { buildCommandsFromIntent } from "../lib/mapCommands.js";
import { ACTIVITY_LEVELS, type MapObject } from "../lib/mapObjects.js";
import { projectBuddy, projectCircleMember, projectGem, projectTraveler } from "../lib/mapProjection.js";
import { deriveCityModels } from "../lib/mapProducers/cityModelProducer.js";
import { deriveEventCauseHypotheses } from "../lib/mapProducers/eventContextProducer.js";
import { derivePersonalCities } from "../lib/mapProducers/personalCityProducer.js";
import { deriveTravelerFlowEdges } from "../lib/mapProducers/travelerFlowProducer.js";
import { attachWorldMoments, WORLD_CHANGE_TITLES } from "../lib/mapProducers/worldMomentProducer.js";
import { deriveWorldPulse } from "../lib/mapProducers/worldPulseProducer.js";
import { mapObjectsForReader } from "../lib/mapTexts.js";
import { placeWord } from "../lib/placeWords.js";
import { MEDIA_SEARCH_UNSUPPORTED } from "../services/media/MediaSearchService.js";
import { PERSPECTIVE_VANTAGE_LABELS } from "../lib/media/perspectiveVantage.js";
import { explainWorldZone } from "../services/media/MediaExplanationService.js";
import { lensForReader } from "../services/media/mediaTexts.js";
import { aggregatePlanArrivals } from "../lib/temporalProjection.js";
import { EXPORT_SECTIONS, NOT_INCLUDED } from "../lib/personalDataExport.js";
import { keptSentences } from "./helpers/keptSentences.js";
import mapPrivacy from "../routes/mapPrivacy.js";
import mapProjection from "../routes/mapProjection.js";
import mapProjectionTemporal from "../routes/mapProjectionTemporal.js";
import mapSearch from "../routes/mapSearch.js";
import mediaActions from "../routes/mediaActions.js";
import mediaViewRequest from "../routes/mediaViewRequest.js";
import mediaWorld from "../routes/mediaWorld.js";
import personalDataExport from "../routes/personalDataExport.js";
import { createMediaDubbingRouter } from "../routes/mediaDubbing.js";
import { createMediaGenerationRouter } from "../routes/mediaGeneration.js";
import { createMediaImageUnderstandingRouter } from "../routes/mediaImageUnderstanding.js";

type Row = Record<string, any>;
type Answer = Record<string, any>;

const ME = "11111111-aaaa-4aaa-8aaa-111111111111";
const LINH = "22222222-bbbb-4bbb-8bbb-222222222222";
const AN = "33333333-cccc-4ccc-8ccc-333333333333";
const id = (n: number) => `99999999-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = Date.now();
const inMinutes = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const flags = (...on: string[]) => on.map((flag) => ({ flag, enabled: true }));
// Everybody asks at the same moment, so that nothing but the language can make two answers differ.
before(() => mock.timers.enable({ apis: ["Date"], now: NOW }));
after(() => mock.timers.reset());

/** Tables in memory. A filter this does not know keeps every row. */
function memoryDb(tables: Record<string, Row[]>, rpc: Record<string, () => unknown> = {}) {
  const query = (table: string) => {
    let rows = (tables[table] ??= []).slice(), most = Infinity;
    const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return q; };
    const one = async () => ({ data: rows[0] ?? null, error: null });
    const known: Record<string, unknown> = {
      limit: (n: number) => { most = n; return q; },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v), in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      gt: (c: string, v: any) => keep((r) => r[c] > v), gte: (c: string, v: any) => keep((r) => r[c] >= v),
      lt: (c: string, v: any) => keep((r) => r[c] < v), lte: (c: string, v: any) => keep((r) => r[c] <= v),
      ilike: (c: string, v: string) => keep((r) => String(r[c] ?? "").toLowerCase().includes(v.replace(/%/g, "").toLowerCase())),
      maybeSingle: one, single: one,
      then: (done: any, failed: any) => Promise.resolve({ data: rows.slice(0, most), error: null, count: rows.length }).then(done, failed),
    };
    const q: any = new Proxy(known, { get: (target, name: string) => target[name] ?? (() => q) });
    return q;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: ME } }, error: null }) }, from: query,
    rpc: async (name: string) => ({ data: rpc[name]?.() ?? null, error: null }),
  };
}

/** One app for everybody who asks: they share its process, its module state and its rows. */
async function serving(routers: Router[], tables: Record<string, Row[]>, rpc?: Record<string, () => unknown>) {
  const db = memoryDb(tables, rpc);
  const app = express().use(express.json());
  const silent = { error() {}, warn() {}, info() {}, debug() {} };
  app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = silent; next(); });
  for (const router of routers) app.use("/api", router);
  const server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  return {
    ask: (path: string, body?: unknown) => async (locale: ServerLocale): Promise<Answer> => {
      _setTestClient(db as never, true);
      _setTestServiceClient(db as never);
      const response = await fetch(base + path, {
        method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
        headers: { authorization: "Bearer test", "accept-language": locale, "content-type": "application/json" },
      });
      const answer = await response.json() as Answer;
      assert.equal(response.status, 200, `${path}: ${JSON.stringify(answer)}`);
      return answer;
    },
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

/** The fields whose texts are shown. In every other field all readers get the same. */
const SHOWN = new Set([
  "title", "subtitle", "text", "label", "cause", "content", "description", "detail", "notes", "whyThis", "uncertaintyLabel", "unsupported",
  "prompt", "badges", "rankingReason", "explanation", "lastUpdateLabel", "disclosure", "omitted", "notIncluded",
]);
/** Words that are the same in every language. */
const SAME = new Set(["rumazi", "telegraph", "video", "higgsfield", "bytedance", "hugging", "face", "sections", "hashtag", "menu", "check"]);

type Leaf = [path: string, field: string, value: unknown];
const leaves = (value: unknown, path = "", field = ""): Leaf[] =>
  Array.isArray(value) ? value.flatMap((one, i) => leaves(one, `${path}[${i}]`, field))
    : value && typeof value === "object" ? Object.entries(value).flatMap(([key, one]) => leaves(one, `${path}.${key}`, key)) : [[path, field, value]];
/** Without the id every answer gets anew. */
const plain = (answer: unknown): Answer => JSON.parse(JSON.stringify(answer, (key, value) => (key === "recommendationId" ? undefined : value)));

const LIKE_ENGLISH: ReadonlySet<string> = new Set(["es", "pt", "fr"]); // many of our words are theirs too: "popular", "local", "restaurant"
/** The answer in each language. `names`: what people and places are called in it. */
async function inEveryLanguage(ask: (locale: ServerLocale) => unknown, names: string[] = []): Promise<Record<ServerLocale, Answer>> {
  const said = async (locale: ServerLocale) => { _resetRateLimit(); return plain(await ask(locale)); }; // one person asks in every language
  const answers = { en: await said("en"), vi: await said("vi"), ar: await said("ar"), ko: await said("ko"), zh: await said("zh"), es: await said("es"), pt: await said("pt"), fr: await said("fr"), ja: await said("ja"), th: await said("th") };
  assert.deepEqual(await said("en"), answers.en, "an English reader got something of the reader before");
  const own = leaves(answers.en);
  const ofOurs = (value: unknown) => [...names].sort((a, b) => b.length - a.length).reduce((text, name) => text.split(name).join(" "), String(value ?? "").replace(/`\w+`|Added by Rumazi|Photo: /g, " ")); // field names, and words that stand in the data in English
  const words = new Set(own.filter(([, field]) => SHOWN.has(field)).flatMap(([, , value]) => ofOurs(value).toLowerCase().match(/[a-z]{4,}/g) ?? []));
  assert.ok(words.size > 0, "the English answer has no text of ours in it, so this proves nothing");
  for (const locale of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const) {
    const theirs = leaves(answers[locale]);
    assert.deepEqual(theirs.map(([path]) => path), own.map(([path]) => path), `${locale}: the answer has another shape`);
    const wrong = theirs.filter(([, field, value], i) => {
      if (!SHOWN.has(field)) return value !== own[i]![2];
      const text = ofOurs(value).toLowerCase();
      const english = locale === "ar" ? text.match(/[a-z]{3,}/g) : LIKE_ENGLISH.has(locale) ? (text === ofOurs(own[i]![2]).toLowerCase() && /[a-z] [a-z]/.test(text) ? [text] : text.match(/(?<!\p{L})(?:the|your|you|and|are|was|with|this|that|have|not|near|from)(?!\p{L})/gu)) : text.match(/[a-z]{4,}/g)?.filter((word) => words.has(word));
      return !!english?.some((word) => !SAME.has(word));
    });
    assert.deepEqual(wrong, [], `${locale}: still English, or a code that changed`);
  }
  return answers;
}

/** Sentences of ours that stay English, because the language files do not have them. */
const unknown = (namespace: string, sentences: Iterable<string>) => [...sentences].filter((text) => storedText("vi", namespace, text) === text);

// ── The map ──────────────────────────────────────────────────────────────────

const spot = (n: number, over: Row): Row => ({
  id: id(n), latitude: 16.06 + n / 1000, longitude: 108.22, status: "active", moderation_status: "visible", merged_into_place_id: null,
  city: "Da Nang", neighborhood: null, country_code: "VN", primary_category: null, updated_at: inMinutes(-60), ...over,
});
const reading = (n: number, claim: string, value: unknown, over: Row = {}): Row => ({
  id: `reading-${n}-${claim}`, subject_id: id(n), zone_id: null, claim_type: claim, value, confidence: 0.95, source_count: 9, source_class: "verified_firsthand",
  observed_at: inMinutes(-3), expires_at: inMinutes(27), privacy_eligible: true, conflict_state: "none", computed_at: inMinutes(-3), ...over,
});
const LIVE = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"];
const gem = { id: id(11), name: "Hẻm Đèn", category: "food", city: "Da Nang", latitude: 16.062, longitude: 108.221, status: "active", moderation_status: "visible", visibility: "public", sensitivity_level: "public", verification_level: "community", submitted_by: LINH };
const event = (n: number, over: Row): Row => ({ id: id(n), host_id: LINH, title: "Đêm hội", location_name: "Cầu Rồng", location_lat: 16.0611, location_lng: 108.2201, show_exact_location: true, starts_at: inMinutes(-20), ends_at: inMinutes(120), visibility: "public", state: "live", ...over });
const NAMES = ["Chợ Hàn", "Hải Châu", "Bà Nà", "Da Nang", "Hoi An", "Hanoi", "Thanh Khê", "Cầu Rồng", "Đêm hội", "Hè này", "Hẻm Đèn", "Quán Gió"];

const mapTables = (): Record<string, Row[]> => ({
  feature_flags: flags("map_projection_enabled", "map_search_enabled", "map_compass_commands_enabled", "memory_projection", ...LIVE),
  places: [
    spot(1, { name: "Chợ Hàn", primary_category: "night_market", neighborhood: "Hải Châu" }), spot(2, { name: "Bà Nà", primary_category: "viewpoint" }),
    spot(3, { name: " ", primary_category: "other", neighborhood: "Thanh Khê" }),
  ],
  intel_live_promoted_scopes: [{ scope_key: "|crowd.level" }, { scope_key: "|queue.wait" }],
  intel_state_snapshots: [
    reading(1, "crowd.level", { level: "busy" }), reading(1, "queue.wait", { min: 10 }, { source_class: "sponsored", observed_at: inMinutes(-4) }),
    reading(3, "crowd.level", { level: "unsafe_density" }),
  ],
  hidden_gems: [gem],
  // Somebody may give their event any name, also one that we use for things without a name.
  events: [event(21, {}), event(22, { title: "Saved place", location_name: "Meeting point", location_lat: 16.09 })],
  trips: [{ id: id(31), owner_id: ME, title: "Hè này", visibility: "public", destination_city: "Hoi An", destination_lat: 15.95, destination_lng: 108.3, start_date: "2031-09-04", end_date: "2031-09-09", status: "active" }],
  trip_members: [{ trip_id: id(31), user_id: ME, role: "owner", status: "accepted" }],
  trip_plan_items: [{ id: id(41), trip_id: id(31), title: " ", category: "meeting_point", status: "tentative", source_type: null, source_id: null, starts_at: "2031-09-04T18:00:00", ends_at: null, location_name: "Cầu Rồng", lat: 16.0611, lng: 108.2272, location_is_private: false, privacy_scope: "crew", removed_at: null }],
  wishlist_places: [{ user_id: ME, place_id: "osm:node:7", place_data: { id: "osm:node:7", category: "cafe", city: "Da Nang", lat: 16.05, lng: 108.21 }, saved_at: inMinutes(-50) }],
  discovery_places: [{ id: id(51), name: " ", city: "Da Nang", lat: 16.066, lng: 108.225, canonical_location_id: null }],
});
const remembers = { memory_remembers_for_user: () => [{ id: "m1", memory_type: "episodic", subject_type: "place", subject_id: id(51), content: "Visited Cầu Rồng (returned)", confidence: 0.9, is_inferred: true, occurred_at: inMinutes(-9000) }] };

describe("the map", () => {
  let app: Awaited<ReturnType<typeof serving>>;
  before(async () => { _clearPromotedScopeCache(); app = await serving([mapProjection, mapProjectionTemporal, mapSearch], mapTables(), remembers); });
  after(() => app.close());

  it("says what is there, how busy it is and who says so in the reader's language", async () => {
    const kinds = "place,event,trip_stop,meeting_point,memory,saved_place,safety_notice,hidden_gem";
    const { en, vi, ar } = await inEveryLanguage(app.ask(`/map/projection?bbox=108.0,15.9,108.4,16.2&zoom=16&kinds=${kinds}`), [...NAMES, "Saved place", "Meeting point"]);
    const find = (answer: Answer, one: string): MapObject => answer.objects.find((obj: MapObject) => obj.id === one);
    const texts = (answer: Answer, one: string) => { const obj = find(answer, one); return [obj.title, obj.subtitle, ...(obj.provenance?.lines ?? []).map((line) => line.text)]; };

    const market = `place:${id(1)}`;
    assert.deepEqual(texts(en, market), ["Chợ Hàn", "night market · Hải Châu", "A few recent traveler reports · crowd.level", "Sponsored · queue.wait", "Active event nearby"]);
    assert.deepEqual(texts(vi, market), ["Chợ Hàn", "Chợ đêm · Hải Châu", "Vài du khách vừa báo · mức độ đông", "Được tài trợ · thời gian xếp hàng", "Đang có sự kiện ở gần"]);
    assert.deepEqual(texts(ar, market), ["Chợ Hàn", "سوق ليلي · Hải Châu", "بضعة بلاغات حديثة من مسافرين · مستوى الازدحام", "مموَّل · مدة الانتظار في الطابور", "فعالية جارية بالقرب"]);

    // Without a name of its own: ours, and in the reader's language. A name somebody gave: theirs, whatever it is.
    const meeting = `meeting_point:${id(41)}`;
    assert.deepEqual([en, vi, ar].map((answer) => texts(answer, meeting)), [
      ["Meeting point", "Cầu Rồng · 2031-09-04 18:00"], ["Điểm hẹn", "Cầu Rồng · 18:00 4 thg 9, 2031"], ["نقطة اللقاء", "Cầu Rồng · 4 سبتمبر 2031، 18:00"],
    ]);
    for (const answer of [en, vi, ar]) assert.match(texts(answer, `event:${id(22)}`).join("|"), /^Saved place\|Meeting point · /);
    assert.equal(find(vi, "saved:raw:osm:node:7").title, "Địa điểm đã lưu");
    assert.equal(find(vi, "memory:m1").title, "Một nơi bạn nhớ");
    assert.equal(find(vi, "memory:m1").subtitle, "Đã đến Cầu Rồng (và quay lại)");
    assert.equal(find(ar, `trip:${id(31)}`).subtitle, "Hoi An · \u20684 سبتمبر 2031\u2069 ← \u20689 سبتمبر 2031\u2069");
    const danger = (answer: Answer) => texts(answer, `safety:${"reading-3-crowd.level"}`);
    assert.deepEqual(danger(vi), ["Có báo cáo đông đến mức không an toàn", "Địa điểm này · Da Nang", "Thông tin an toàn đã được chuyên gia xem xét · mức độ đông"]);
    assert.deepEqual(danger(ar), ["ورد بلاغ عن ازدحام غير آمن", "هذا المكان · Da Nang", "بلاغ سلامة راجعه مختص · مستوى الازدحام"]);
  });

  it("does so in the forecast too", async () => {
    const crowd = Array.from({ length: 16 }, (_, i) => event(60 + i, { starts_at: inMinutes(60), ends_at: inMinutes(300), location_lat: 16.06 + i / 10_000 }));
    const later = await serving([mapProjectionTemporal], { ...mapTables(), feature_flags: flags("map_projection_enabled"), events: crowd });
    try {
      const { en, vi } = await inEveryLanguage(later.ask(`/map/projection/temporal?bbox=108.0,15.9,108.4,16.2&zoom=9&offsetMinutes=180`), NAMES);
      assert.equal(en.objects[0].title, "16 signals in this area");
      assert.deepEqual([vi.objects[0].title, vi.objects[0].subtitle], ["16 tín hiệu trong khu vực này", "Vắng"]);
    } finally { await later.close(); }
  });

  it("finds a gem by the reader's own word for it, with and without marks, and for English readers as before", async () => {
    const found = async (locale: ServerLocale, q: string) =>
      (await app.ask(`/map/search?lat=16.06&lng=108.22&radiusKm=20&types=gem,event&q=${encodeURIComponent(q)}`)(locale)).results.map((one: Row) => one.id);
    for (const [locale, words] of [["en", ["food", "hẻm"]], ["vi", ["food", "ẩm thực", "am thuc", "đồ ăn", "hem den", "đà nẵng"]], ["ar", ["food", "طعام", "الأكل", "دا نانغ"]], ["ko", ["food", "음식", "맛집", "다낭", "hem den"]], ["zh", ["food", "美食", "小吃", "岘港", "峴港"]], ["es", ["food", "comida", "gastronomia"]], ["pt", ["food", "comida de rua"]], ["fr", ["food", "nourriture", "street food"]], ["ja", ["food", "グルメ", "ダナン"]], ["th", ["food", "อาหาร", "ดานัง"]]] as const) {
      for (const word of words) assert.deepEqual(await found(locale, word), [id(11)], `${locale}: ${word}`);
    }
    for (const word of ["ẩm thực", "hem den", "طعام", "đà nẵng"]) assert.deepEqual(await found("en", word), [], `English readers: ${word}`);
    assert.deepEqual(await found("vi", "không có gì"), []);
  });

  it("answers a search and a wish in the reader's language", async () => {
    const { en, vi, ar } = await inEveryLanguage(app.ask("/map/search?lat=16.06&lng=108.22&radiusKm=20&types=gem,event"), [...NAMES, "Saved place", "Meeting point"]);
    const of = (answer: Answer) => { const one = answer.results.find((r: Row) => r.id === id(11)); return [one.preview.subtitle, one.preview.badges, one.rankingReason]; };
    assert.deepEqual(of(en), ["food · Da Nang", ["community"], "0.2 km away"]);
    assert.deepEqual(of(vi), ["Ẩm thực · Da Nang", ["cộng đồng đã xác minh"], "cách 0,2 km"]);
    assert.deepEqual(of(ar), ["طعام · Da Nang", ["موثّقة من المجتمع"], "على بُعد \u20680.2\u2069 كم"]);

    const wish = await inEveryLanguage(app.ask("/map/compass-command", { intent: { kind: "clear" } }));
    assert.deepEqual([wish.en.explanation, wish.vi.explanation, wish.vi.commands], ["Cleared the map filters.", "Đã xóa các bộ lọc của bản đồ.", [{ type: "clear-filters" }]]);
  });

  it("shows the consent text of the operator in the reader's language when they gave it one", async () => {
    const written = { title: "Your routes", what: "a", who: "b", retention: "c", off: "d" };
    const before = process.env.MAP_ROUTE_FLOW_REVIEWED_DISCLOSURE;
    process.env.MAP_ROUTE_FLOW_REVIEWED_DISCLOSURE = JSON.stringify({ version: "v1", ...written, translations: { vi: { ...written, title: "Tuyến đường của bạn" } } });
    const privacy = await serving([mapPrivacy], { feature_flags: flags("map_route_flow_consent_enabled"), route_flow_contribution_consent: [] });
    try {
      const ask = privacy.ask("/map/privacy/route-flow");
      assert.deepEqual((await ask("en")).disclosure, { version: "v1", ...written });
      assert.deepEqual((await ask("vi")).disclosure, { version: "v1", ...written, title: "Tuyến đường của bạn" });
      assert.deepEqual((await ask("ar")).disclosure, { version: "v1", ...written });
    } finally {
      if (before === undefined) delete process.env.MAP_ROUTE_FLOW_REVIEWED_DISCLOSURE; else process.env.MAP_ROUTE_FLOW_REVIEWED_DISCLOSURE = before;
      await privacy.close();
    }
  });

  it("knows everything a wish can be answered with", async () => {
    const hanoi = async () => ({ lat: 21, lng: 105, label: "Hanoi" });
    const nowhere = async () => null;
    const intents: [Parameters<typeof buildCommandsFromIntent>[0], typeof hanoi | typeof nowhere][] = [
      [{ kind: "go_to", query: "x" }, hanoi], [{ kind: "go_to", lat: 1, lng: 1 }, nowhere], [{ kind: "go_to", query: "x" }, nowhere], [{ kind: "search", query: "x" }, hanoi],
      [{ kind: "search", lat: 1, lng: 1 }, nowhere], [{ kind: "search", query: "x" }, nowhere], [{ kind: "select", entityId: "x" }, nowhere], [{ kind: "select" }, nowhere],
      [{ kind: "filter", filters: [{ key: "a", value: "b" }] }, nowhere], [{ kind: "filter" }, nowhere], [{ kind: "clear" }, nowhere], [{ kind: "sing" as never }, nowhere],
    ];
    const answers = await Promise.all(intents.map(async ([intent, resolve]) => (await buildCommandsFromIntent(intent, resolve)).explanation));
    assert.equal(new Set(answers).size, intents.length);
    assert.deepEqual(unknown("map", answers), []);
    assert.equal(storedText("vi", "map", answers[0]!), "Đã đưa bản đồ đến Hanoi.");
  });

  /** Objects of the real builders that a small table of rows cannot produce: they need crowds. */
  function crowds(locale: ServerLocale): MapObject[] {
    const HERE = { lat: 16.05, lng: 108.2 }, THERE = { lat: 15.88, lng: 108.33 };
    const city = { id: "city-1", label: "Da Nang", cityKey: "da nang", centroid: HERE, contains: () => true };
    const bbox = { west: 95, south: 0, east: 115, north: 25 };
    const nobody = { id: "p1", lat: HERE.lat, lng: HERE.lng, city: "Da Nang", country: null, freshness: "live" };
    const zone = summarizeCell(Array.from({ length: 16 }, (_, i) => projectTraveler({ ...nobody, id: `p${i}`, precision: "city" })!), { zoom: 8 })!;
    const zoneOf = (id: string, name: string, centroid: typeof HERE) => ({ id, nameKey: name, centroid, extentMeters: 4000, shape: { kind: "circle", center: centroid, radiusMeters: 2000 } }) as never;
    const causes = (minutes: number, title = "Đêm hội") => deriveEventCauseHypotheses([event(1, { title, starts_at: inMinutes(minutes), ends_at: inMinutes(minutes + 60), location_lat: THERE.lat, location_lng: THERE.lng })] as never, [zoneOf("b", "b", THERE)], { now: NOW, locale }).hypotheses[0]!;
    const walk = { fromZoneId: "a", toZoneId: "b", from: HERE, to: THERE, distinctActors: 40, distinctGroups: 20, maxGroupShare: 0.1, signalFamilies: ["arrival", "navigation_start"], windowMinutes: 30, observedAt: new Date(NOW - 15 * 60_000) };
    const flows = [causes(-10), causes(25), causes(-60), causes(-61), causes(-10, " ")].map(({ cause }) => deriveCrowdFlow([{ ...walk, inferredCause: { text: cause } }] as never, { now: NOW }).flows[0]!);
    const states = [{ distinctActors: 70 }, { distinctActors: 20 }, { dispersing: true }, { unusual: true }].map((over) => deriveCrowdFlow([{ ...walk, ...over }] as never, { now: NOW }).flows[0]!);
    const pulses = deriveWorldPulse([zone], { bbox, zoom: 8 } as never).pulses;
    const warmer = attachWorldMoments(pulses, [{ ...zone, trend: "getting_busier" }, { ...zone, id: "z2", trend: "getting_busier" }], { zoom: 8 }).pulses;
    const plans = { ...walk, signalFamilies: ["accepted_plan"], fromZoneId: "city-1", toZoneId: "city-2", expiresAt: new Date(NOW + 60 * 60_000) };
    const between = (labels: Map<string, string>) => deriveTravelerFlowEdges([plans] as never, { now: NOW, cityLabels: labels }).edges[0]!;
    const cityRow = { city: "da nang", time_slices: { "fri:evening": { count: 40, distinctActors: 20 } }, top_categories: ["food"], built_at: null };
    const target = { mode: "forecast", at: NOW + 3_600_000, windowStart: NOW + 3_000_000, windowEnd: NOW + 4_200_000 };
    const arrivals = Array.from({ length: 16 }, (_, i) => ({ zoneId: "a", zoneCentroid: HERE, actorId: `u${i}`, groupKey: `g${i}`, acceptedAtMs: NOW - 3 * 3_600_000 }));
    return [
      zone, ...flows, ...states, ...pulses, ...warmer, between(new Map()), between(new Map([["city-1", "Da Nang"], ["city-2", "Hoi An"]])),
      ...deriveCityModels([cityRow] as never, [city], [zone], { bbox } as never).models,
      ...derivePersonalCities([{ id: "s1", city: "Da Nang", country: "VN", awarded_at: inMinutes(-9000) }] as never, [city], { bbox } as never).pins,
      ...aggregatePlanArrivals(arrivals as never, target as never, NOW).objects,
      projectTraveler({ ...nobody, precision: "city" })!, projectCircleMember({ userId: LINH, name: null, lat: 16, lng: 108, city: "Da Nang" } as never)!,
      projectBuddy({ id: "b1", displayName: null, city: "Da Nang", tagline: null, meetupBaseLat: 16, meetupBaseLng: 108 })!, projectGem({ ...gem, lat: 16, lng: 108 })!,
    ];
  }

  it("says how a crowd moves, what changes in a city and what is expected", async () => {
    const { en, vi, ar } = await inEveryLanguage((locale) => {
      const objects = crowds(locale), kept = structuredClone(objects);
      const answer = { objects: mapObjectsForReader(locale, objects) };
      assert.deepEqual(objects, kept, "the objects themselves were changed");
      return answer;
    }, NAMES);
    const said = (answer: Answer) => new Set<string>(answer.objects.flatMap((obj: MapObject) => [obj.title, obj.subtitle, (obj.payload as Row | undefined)?.inferred?.cause, (obj.payload as Row | undefined)?.inferred?.label, ...(obj.provenance?.lines ?? []).map((line) => line.text)]));
    const expected: [string, string, string][] = [
      ["16 travelers active around this area", "16 du khách đang hoạt động quanh khu vực này", "16 مسافرًا نشطًا في هذه المنطقة"],
      ["Aggregated from 16 nearby signals", "Tổng hợp từ 16 tín hiệu ở gần", "مجمّع من 16 إشارة قريبة"],
      ["Strong movement", "Di chuyển nhiều", "حركة قوية"], ["Emerging movement", "Bắt đầu có di chuyển", "حركة ناشئة"], ["Dispersing", "Đang tản dần", "يتفرّق الحشد"],
      ["40 travelers moving", "40 du khách đang di chuyển", "40 مسافرًا يتنقلون"],
      ["Possible cause — inferred, not observed", "Nguyên nhân có thể — suy đoán, không phải quan sát được", "سبب محتمل — مستنتج وليس مرصودًا"],
      ["Event nearby: Đêm hội is happening now", "Sự kiện ở gần: Đêm hội đang diễn ra", "فعالية قريبة: \u2068Đêm hội\u2069 جارية الآن"],
      ["Event nearby: Đêm hội starts in 25 min", "Sự kiện ở gần: Đêm hội bắt đầu sau 25 phút", "فعالية قريبة: \u2068Đêm hội\u2069 تبدأ بعد 25 دقيقة"],
      ["Event nearby: Đêm hội ended 1 min ago", "Sự kiện ở gần: Đêm hội đã kết thúc 1 phút trước", "فعالية قريبة: \u2068Đêm hội\u2069 انتهت قبل دقيقة واحدة"],
      ["Event nearby: Đêm hội just ended", "Sự kiện ở gần: Đêm hội vừa kết thúc", "فعالية قريبة: \u2068Đêm hội\u2069 انتهت للتو"],
      ["Event nearby: an event is happening now", "Sự kiện ở gần: một sự kiện đang diễn ra", "فعالية قريبة: \u2068فعالية\u2069 جارية الآن"],
      ["Quiet activity", "Ít hoạt động", "نشاط قليل"], ["Heating up", "Đang sôi động dần lên", "النشاط في ازدياد"],
      ["Da Nang → Hoi An", "Da Nang → Hoi An", "\u2068Da Nang\u2069 ← \u2068Hoi An\u2069"], ["Travellers moving between cities", "Du khách di chuyển giữa các thành phố", "مسافرون يتنقلون بين المدن"],
      ["Moderate movement over the last 30 days", "Mức di chuyển trong 30 ngày qua: vừa phải", "حركة التنقل خلال آخر 30 يومًا: \u2068متوسطة\u2069"],
      ["1 active time band · 1 busy area", "1 khung giờ sôi động · 1 khu vực đông", "فترة نشطة واحدة · منطقة مزدحمة واحدة"],
      ["1 stamp — your history here", "1 con dấu — lịch sử của bạn ở đây", "ختم واحد — سجلك هنا"],
      ["Busier soon", "Sắp đông hơn", "سيزداد الازدحام قريبًا"], ["Traveler nearby", "Du khách ở gần", "مسافر قريب"], ["Circle member", "Thành viên Vòng kết nối", "عضو في الدائرة"], ["Buddy", "Bạn đồng hành", "رفيق"],
      ["food · Da Nang", "Ẩm thực · Da Nang", "طعام · Da Nang"],
    ];
    for (const [i, answer] of [en, vi, ar].entries()) for (const texts of expected) assert.ok(said(answer).has(texts[i]!), `${texts[i]} is not in: ${[...said(answer)].join(" | ")}`);
  });

  it("has words for every level, every change, every kind of place and every kind of reading", () => {
    const levels = ACTIVITY_LEVELS.map((level) => level.replace("_", " ").replace(/^./, (first) => first.toUpperCase()));
    assert.deepEqual(unknown("map", levels.flatMap((level) => [level, `${level} activity`, `${level} movement over the last 30 days`])), []);
    assert.deepEqual(unknown("map", Object.values(WORLD_CHANGE_TITLES)), []);
    assert.deepEqual(keptSentences("src/lib/places/placeResolve.ts", ["CATEGORY_ALIASES"]).filter((kind) => placeWord("ar", kind) === kind), []);
    assert.deepEqual([...CLAIM_TYPES.map((one) => one.claimType), ...LEGACY_CLAIM_TYPES].filter((code) => claimWords("ar", code) === code || claimWords("en", code) !== code), []);
    const producers = ["crowdFlowProducer", "mapAggregation", "mapProjection", "temporalProjection", ...["cityModel", "eventContext", "personalCity", "safetyNotice", "travelerFlow", "worldPulse"].map((name) => `mapProducers/${name}Producer`)];
    const written = producers.flatMap((name) => keptSentences(`src/lib/${name}.ts`, ["title", "subtitle", "text", "cohort", "INFERRED_CAUSE_LABEL", "causeSentence"]));
    // A level or a claim stands where this puts a 7; those are checked above. The four names are never missing (a column that must be filled).
    const elsewhere = ["7 activity", "7 7 in this area", "Specialist-reviewed safety claim · 7", "Hidden gem", "Event", "Trip", "Planned stop", "Place", "Activity zone"];
    assert.deepEqual(unknown("map", written).filter((text) => !elsewhere.includes(text)), []);
  });
});

// ── Photos and videos ────────────────────────────────────────────────────────

let posts = 0;
const post = (over: Row = {}): Row => {
  const key = id(100 + ++posts);
  return {
    id: key, author_id: LINH, trip_id: null, content: "", visibility: "public", status: "active", post_status: "published", created_at: inMinutes(-5), category: "nightlife",
    media_urls: [], has_video: false, location_name: "Quán Gió", location_city: "Da Nang", location_country: "Vietnam", canonical_place_id: id(1), location_privacy_mode: "none",
    post_media: [{ id: `${key}-m`, media_type: "image", public_url: `https://cdn.example/${key}.jpg`, width: 10, height: 10, sort_order: 0, processing_status: "ready" }],
    author: { id: LINH, name: "Linh", handle: "linh" }, ...over,
  };
};

const mediaTables = (): Record<string, Row[]> => ({
  feature_flags: flags("memory_projection", "media_find_busier_enabled", ...LIVE),
  posts: [
    post(), post({ category: "food", created_at: inMinutes(-50), content: "Phở Thìn", author_id: AN }), post({ category: "street_food", created_at: inMinutes(-300), author_id: AN }),
    post({ canonical_place_id: null, location_name: null, location_city: null, category: null }),
    post({ canonical_place_id: id(2), location_name: "Chợ Hàn", category: "food", created_at: inMinutes(-20), trip_id: id(31) }),
    post({ canonical_place_id: id(3), location_name: "Bà Nà", location_city: "Hanoi", category: "beach", created_at: inMinutes(-60 * 30), author_id: ME, trip_id: id(31) }),
  ],
  places: [spot(1, { name: "Quán Gió" }), spot(2, { name: "Chợ Hàn" }), spot(3, { name: "Bà Nà", city: "Hanoi" })],
  profiles: [ME, LINH, AN].map((who, i) => ({ id: who, name: ["Minh", "Linh", "An"][i], handle: ["minh", "linh", "an"][i], account_status: "active" })),
  media_intent_signals: [{ user_id: ME, media_id: id(101), entity_type: "place", entity_id: id(1), intent: "want_to_go", created_at: inMinutes(-60) }],
  saved_places: [{ user_id: ME, place_id: id(1), canonical_place_id: id(1) }],
  intel_live_promoted_scopes: [{ scope_key: "|crowd.level" }],
  intel_state_snapshots: [reading(1, "crowd.level", { level: "busy" }, { conflict_state: "material" })],
  intel_observations: [
    { id: "o1", subject_id: id(1), claim_type: "crowd.level", value: { level: "busy" }, source_class: "historical_pattern", visibility: "public", moderation_state: "allowed", observed_at: inMinutes(-90), captured_at: null, expires_at: null, capture_surface: "moment" },
    { id: "o2", subject_id: id(1), claim_type: "queue.wait", value: { min: 5, confidence: 0.7 }, source_class: "portava_prediction", visibility: "public", moderation_state: "allowed", observed_at: inMinutes(-90), captured_at: null, expires_at: null },
  ],
  trips: [{ id: id(31), owner_id: ME, title: "Hè này", destination_city: "Da Nang", start_date: inMinutes(-1440).slice(0, 10), end_date: inMinutes(2880).slice(0, 10), status: "active", visibility: "public" }],
  trip_members: [{ trip_id: id(31), user_id: ME, role: "owner", status: "accepted" }, { trip_id: id(31), user_id: LINH, role: "member", status: "accepted" }],
  hidden_gems: [{ ...gem, submitted_by: ME, canonical_place_id: null }],
  compass_outcome_events: [{ id: "c1", user_id: ME, recommendation_id: "r1", item_id: id(2), item_type: "hidden_gem", stage: "went", occurred_at: inMinutes(-200) }],
  trails: [{ id: id(71), title: "Đêm hội", lifecycle_status: "active", review_state: "approved", visibility: "public" }],
  content_trails: ["place", "post"].map((kind, i) => ({ trail_id: id(71), source_type: kind, source_id: [id(1), id(101)][i], content_state: "active", created_at: inMinutes(-10) })),
});

describe("photos and videos", () => {
  let app: Awaited<ReturnType<typeof serving>>;
  before(async () => { _clearPromotedScopeCache(); posts = 0; app = await serving([mediaWorld, mediaActions, mediaViewRequest], mediaTables(), remembers); });
  after(() => app.close());

  it("explains the world and a place in the reader's language", async () => {
    const { en, vi, ar } = await inEveryLanguage(app.ask("/media/world"), NAMES);
    assert.equal(en.cityVisualState[0].whyThis, "• You marked a perspective here as one you want\n• In Da Nang, where you're travelling now\n• You saved this place\n• A fresh perspective, posted in the last 10 minutes");
    assert.equal(vi.cityVisualState[0].whyThis, "• Bạn đã chọn “Tôi muốn điều này” cho một góc nhìn ở đây\n• Ở Da Nang, nơi bạn đang du lịch\n• Bạn đã lưu địa điểm này\n• Góc nhìn mới, được đăng trong 10 phút qua");
    assert.match(ar.cityVisualState[0].whyThis, /^• .+\n• في \u2068Da Nang\u2069، وجهة رحلتك الحالية\n• .+\n• لقطة حديثة نُشرت خلال آخر 10 دقائق$/);
    // The level of a crowd is a code the app compares. The name of a zone is ours only when there is no place.
    assert.deepEqual([vi.cityVisualState[0].liveCrowdLabel, vi.cityVisualState[0].consensus.uncertaintyLabel], ["busy", "Báo cáo trái chiều — tình hình có thể đang thay đổi"]);
    assert.deepEqual([en, vi, ar].map((answer) => answer.cityVisualState.map((zone: Row) => zone.label).filter((label: string) => !NAMES.includes(label))), [["Nearby"], ["Quanh đây"], ["في الجوار"]]);
    assert.deepEqual(vi.forYouNow.map((one: Row) => [one.category, one.label]).sort(), [["beach", "Bãi biển"], ["food", "Ẩm thực"], ["general", "Tất cả"], ["nightlife", "Cuộc sống về đêm"], ["street_food", "Ẩm thực đường phố"]]);

    const there = await inEveryLanguage(app.ask(`/media/places/${id(1)}`), NAMES);
    assert.deepEqual(there.ar.perspectives.groups.map((group: Row) => group.label).sort(), ["الحياة الليلية", "الطعام", "طعام الشارع"].sort());
  });

  it("shows My World and a place through time in the reader's language", async () => {
    const { en, vi } = await inEveryLanguage(app.ask("/media/me"), NAMES);
    assert.deepEqual([en, vi].map((answer) => answer.buckets.map((bucket: Row) => bucket.label).slice(0, 3)), [["All", "Posts", "Trips"], ["Tất cả", "Bài viết", "Chuyến đi"]]);
    const entries = (answer: Answer) => answer.memory.groups.flatMap((group: Row) => group.entries.map((entry: Row) => [entry.title, entry.detail]));
    assert.deepEqual(entries(en), [["Discovered Hidden Gem", "Hẻm Đèn"], ["Returned to Place", "Visited Cầu Rồng (returned)"], ["Experience matched expectation", "hidden_gem"]]);
    assert.deepEqual(entries(vi), [["Viên ngọc ẩn đã khám phá", "Hẻm Đèn"], ["Nơi đã quay lại", "Đã đến Cầu Rồng (và quay lại)"], ["Trải nghiệm đúng như mong đợi", "viên ngọc ẩn"]]);
    assert.equal(vi.memory.hiddenGemMemory[0].label, "Bạn đã khám phá viên ngọc ẩn này.");

    const time = await inEveryLanguage(app.ask(`/media/timeline?placeId=${id(1)}`), NAMES);
    const bands = (answer: Answer) => Object.values<Row>(answer.bands).map((band) => [band.label, ...band.items.filter((item: Row) => item.itemKind !== "media").map((item: Row) => item.label)]);
    assert.deepEqual(bands(time.en), [["Earlier"], ["Now", "crowd.level"], ["Typically", "Typical pattern · crowd.level"], ["Likely next", "Rumazi prediction · queue.wait"]]);
    assert.deepEqual(bands(time.vi), [["Trước đó"], ["Hiện tại", "mức độ đông"], ["Thường thấy", "Tình hình thường thấy · mức độ đông"], ["Có thể tiếp theo", "Dự đoán của Rumazi · thời gian xếp hàng"]]);
  });

  it("finds a word in a sentence where particles are written onto it, or where no spaces are", () => {
    const has = (locale: ServerLocale, typed: string, text: string) => finder(locale, typed)(text);
    assert.deepEqual([has("ko", "커피", "다낭에서 커피를 마셨어요"), has("ko", "숨은명소", "현지인이 아는 숨은 명소"), has("ko", "호치민", "호찌민 맛집"), has("ko", "호치민", "sài gòn về đêm"), has("ko", "섬", "섬 투어")], [true, true, true, true, true]);
    assert.deepEqual(["bar", "beach"].map((category) => finder("ko", "바")("", category)), [true, false], "one syllable is a word, not the beginning of another");
    assert.deepEqual([has("zh", "咖啡", "这家咖啡馆很安静"), has("zh", "西贡", "胡志明市的夜晚"), has("zh", "岘港", "峴港海灘"), has("zh", "咖啡", "这家茶馆很安静")], [true, true, true, false]);
  });

  it("finds perspectives by the reader's words, for a category and for a city", async () => {
    await inEveryLanguage(app.ask("/media/search?category=food"), NAMES);
    const found = async (locale: ServerLocale, query: string) =>
      (await app.ask(`/media/search?${query.split("=").map(encodeURIComponent).join("=")}`)(locale)).media.map((one: Row) => Number(one.id.slice(-3))).sort();
    const cases: [ServerLocale, string, number[]][] = [
      ["en", "q=food", [102, 103, 105]], ["en", "q=phở", [102]], ["en", "q=pho", []], ["en", "q=đồ ăn", []], ["en", "city=hanoi", [106]], ["en", "city=Hà Nội", []],
      ["vi", "q=food", [102, 103, 105]], ["vi", "q=phở", [102]], ["vi", "q=pho", [102, 103]], ["vi", "q=duong pho", [103]], ["vi", "q=ẩm thực đường phở", []], ["vi", "q=đồ ăn", [102, 105]], ["vi", "q=do an", [102, 105]], ["vi", "q=bãi biển", [106]], ["vi", "q=hà nội", [106]],
      ["vi", "city=Hà Nội", [106]], ["vi", "city=ha noi", [106]], ["vi", "city=Đà Nẵng", [101, 102, 103, 105]],
      ["ar", "q=شاطئ", [106]], ["ar", "q=الشاطئ", [106]], ["ar", "q=الحياة الليلية", [101]], ["ar", "city=هانوي", [106]], ["ar", "city=باريس", []],
      ["ko", "q=해변", [106]], ["ko", "q=바닷가", [106]], ["ko", "q=나이트라이프", [101]], ["ko", "city=하노이", [106]], ["ko", "city=파리", []], ["zh", "q=海滩", [106]], ["zh", "q=海灘", [106]], ["zh", "q=夜生活", [101]], ["zh", "city=河内", [106]], ["zh", "city=河內", [106]], ["zh", "city=巴黎", []],
      ["es", "q=playa", [106]], ["es", "q=vida nocturna", [101]], ["es", "city=Hanói", [106]], ["pt", "q=praia", [106]], ["fr", "q=plage", [106]], ["fr", "city=Hanoï", [106]], ["ja", "q=ビーチ", [106]], ["ja", "city=ハノイ", [106]], ["ja", "city=パリ", []], ["th", "q=ชายหาด", [106]], ["th", "q=เที่ยวกลางคืน", [101]], ["th", "city=ฮานอย", [106]],
    ];
    for (const [locale, query, wanted] of cases) { _resetRateLimit(); assert.deepEqual(await found(locale, query), wanted, `${locale}: ${query}`); }
  });

  it("offers what can be done in the reader's language, with names that nobody gave in it too", async () => {
    const { en, vi, ar } = await inEveryLanguage(app.ask(`/media/${id(101)}/actions`), NAMES);
    const label = (answer: Answer, action: string) => answer.actions.find((one: Row) => one.id === action)?.label;
    assert.deepEqual([en, vi, ar].map((answer) => [label(answer, "report"), label(answer, "do_this_experience")]), [
      ["Report / Not relevant", "Do this trail"], ["Báo cáo / Không phù hợp", "Đi theo cung đường này"], ["إبلاغ / غير ذي صلة", "خوض هذا الدرب"],
    ]);
    const nowhere = await inEveryLanguage(app.ask(`/media/${id(104)}/actions`), NAMES);
    const title = (answer: Answer) => answer.actions.find((one: Row) => one.id === "add_to_trip").target.params.title;
    assert.deepEqual([title(nowhere.en), title(nowhere.vi), title(nowhere.ar)], ["Saved place", "Địa điểm đã lưu", "مكان محفوظ"]);
    const plan = await inEveryLanguage(app.ask(`/media/experiences/${id(71)}/plan?compile=1&source=trail&day=2031-09-04`), NAMES);
    assert.deepEqual([plan.en, plan.vi, plan.ar].map((answer) => answer.compiled.stops[0].title), ["Stop", "Điểm dừng", "محطة"]);
  });

  it("knows every action, every reason and every note", () => {
    const sentences = [
      ...keptSentences("src/services/media/MediaActionResolver.ts", ["label", "prompt", "REMIX_PROMPT"]),
      ...keptSentences("src/services/media/MyWorldMemoryService.ts", ["GROUP_LABELS", "GROUP_DESCRIPTIONS", "GEM_LINE_LABELS", "NOTES"]),
      ...keptSentences("src/services/media/MediaProjectionService.ts", ["label"]), ...keptSentences("src/services/media/MediaConsensusService.ts", ["MIXED_REPORTS_LABEL"]),
      ...keptSentences("src/services/media/MediaPerspectiveService.ts", ["CATEGORY_LABELS"]), ...Object.values(PERSPECTIVE_VANTAGE_LABELS).filter((label) => label !== "VIP"),
      ...keptSentences("src/lib/media/mediaTimeBands.ts", ["label"]), ...MEDIA_SEARCH_UNSUPPORTED, '"looks social" narrows only the first 60 matches of the other criteria',
      ...keptSentences("src/lib/media/generation/service.ts", ["disclosure"]), ...keptSentences("src/lib/media/generation/higgsfield.ts", ["label"]),
      ...keptSentences("src/routes/mediaImageUnderstanding.ts", ["disclosure"]), ...keptSentences("src/lib/media/dubbing/options.ts", ["text"]),
    ];
    assert.ok(sentences.length > 100);
    assert.deepEqual(unknown("media", sentences).filter((text) => text !== "7 · 7"), []);

    const zone = { placeId: "p", label: "Quán Gió", liveClaims: [1] };
    const why = (intent: number, minutes: number, category = "street_food") => explainWorldZone(zone, [{
      row: { id: "x", canonical_place_id: "p", category, location_city: "Da Nang", created_at: inMinutes(-minutes) },
      score: { intent, location: 1, freshness: 1, live: 1, discovery: 1, lowConfidenceLive: 0 }, projection: { id: "x", placeId: "p", category, city: "Da Nang" },
    }] as never, NOW)!.whyThis;
    const lens = (locale: ServerLocale, whyThis: string) => (lensForReader(locale, "world", { cityVisualState: [{ whyThis, consensus: {} }], changingNow: [], forYouNow: [] }) as Answer).cityVisualState[0].whyThis as string;
    for (const english of [why(1, 5), why(0.8, 40), why(0.5, 300)]) {
      assert.equal(english.split("\n").length, 5);
      assert.doesNotMatch(lens("ar", english).replace(/Da Nang|Quán Gió/g, ""), /[A-Za-z]{2}/);
    }
    assert.match(lens("vi", why(0.5, 300)), /^• Hợp với điều bạn muốn: Ẩm thực đường phố\n/m);
    assert.match(lens("vi", why(0.8, 40)), /• Bạn muốn đến Quán Gió\n[^]*trong một giờ qua/);
  });

  it("tells how old the last picture is and what a person agrees to", async () => {
    const labels = await Promise.all((["en", "vi", "ar"] as const).map(async (locale) => (await app.ask(`/v1/media/places/${id(1)}/visual-coverage`)(locale)).coverage.lastUpdateLabel));
    assert.deepEqual(labels, ["1h ago", "1 giờ trước", "قبل ساعة واحدة"]);

    const text = keptSentences("src/lib/media/dubbing/options.ts", ["text"])[0]!;
    const options = { assetId: id(1), sourceVersion: 1, sourceKey: "a", canEdit: true, enabled: true, languages: [{ code: "vi", label: "vi", ready: true }], disclosure: { version: "synthetic-dubbing-v1", text, approved: true } };
    const dubbing = createMediaDubbingRouter({ authenticate: async () => ME, playbackOptions: async () => options } as never);
    const agreements = await serving([dubbing, createMediaGenerationRouter({}), createMediaImageUnderstandingRouter({})], { feature_flags: [] });
    try {
      const voice = await inEveryLanguage(agreements.ask(`/media/${id(1)}/dubbing/options`), ["vi"]);
      assert.deepEqual([voice.en, voice.vi, voice.ar].map((answer) => answer.languages[0].label), ["vi", "Tiếng Việt", "الفيتنامية"]);
      assert.match(voice.vi.disclosure.text, /không sao chép giọng nói của tôi/);
      const drafts = await inEveryLanguage(agreements.ask("/media/generation"));
      assert.match(drafts.ar.disclosure, /ByteDance للفيديو.*بعد 7 أيام/);
      const scenes = await inEveryLanguage(agreements.ask("/media/image-understanding/processing"));
      assert.match(scenes.vi.disclosure, /không nhận dạng khuôn mặt và không suy ra vị trí chính xác/);
    } finally { await agreements.close(); }
  });
});

// ── A person's own data ──────────────────────────────────────────────────────

describe("a person's data file", () => {
  it("explains itself in the person's language and leaves the data as it is", async () => {
    const app = await serving([personalDataExport], {
      profiles: [{ id: ME, name: "Minh", handle: "minh", bio: "Your posts", expo_push_token: "secret" }], posts: [{ id: id(1), author_id: ME, content: "Your profile", label: "Your posts" }],
    });
    try {
      const rows: unknown[] = [];
      const { en, vi, ar } = await inEveryLanguage(async (locale) => {
        const { data, ...file } = await app.ask("/me/export")(locale);
        rows.push(data);
        return file;
      });
      assert.deepEqual([en, vi, ar].map((file) => file.sections[0].label), ["Your profile", "Hồ sơ của bạn", "ملفك الشخصي"]);
      assert.equal(vi.sections[0].omitted, "mã thông báo đẩy có thể được dùng để gửi thông báo đến điện thoại của bạn, còn số cờ an toàn là một bộ đếm của khâu kiểm duyệt");
      assert.equal((rows[0] as Row).posts[0].content, "Your profile");
      for (const data of rows) assert.deepEqual(data, rows[0]);
      assert.deepEqual([en.notIncluded.length, vi.notIncluded.length], [6, 6]);
    } finally { await app.close(); }
  });

  it("has a name for every section, and every reason and note", () => {
    assert.deepEqual(EXPORT_SECTIONS.filter((section) => tr(SOURCE_LOCALE, `dataExport.${section.key}` as never) !== section.label).map((section) => section.key), []);
    assert.deepEqual(unknown("dataExport", [...EXPORT_SECTIONS.flatMap((section) => section.omitWhy ?? []), ...NOT_INCLUDED]), []);
  });
});
