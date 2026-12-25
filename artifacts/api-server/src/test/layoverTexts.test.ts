/**
 * A layover in the reader's language (services/airport/layoverTexts.ts, layoverAssistantWords.ts).
 *
 * These sentences keep people from missing a flight. What must hold:
 *   - every sentence the layover services can write has its words in each language, and none loses its "not";
 *   - through the real routes, an English reader gets what the services wrote, a Vietnamese and an Arabic reader get no
 *     sentence of ours in English and every number of it, and three readers in a row each get their own language;
 *   - what is stored is the same whoever asked, and what people typed, or a place is called, is left alone;
 *   - the general chat stores the English answer and says it in the reader's language;
 *   - the assistant's model is asked in English exactly as before, and in Vietnamese and Arabic it can claim no more
 *     than in English: a time, an amount of time, an entry rule, a queue, "it is safe" and "you can leave" are withheld.
 *
 * The clock stands still at 10:00 in Taipei, so no answer depends on the hour the suite runs.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/layoverTexts.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import express from "express";
import { invalidateFlagsCache } from "../compass/flags.js";
import { en } from "../i18n/catalogs/en/index.js";
import { vi } from "../i18n/catalogs/vi/index.js";
import { ar } from "../i18n/catalogs/ar/index.js"; import { ko } from "../i18n/catalogs/ko/index.js"; import { zh } from "../i18n/catalogs/zh/index.js"; import { es } from "../i18n/catalogs/es/index.js"; import { pt } from "../i18n/catalogs/pt/index.js"; import { fr } from "../i18n/catalogs/fr/index.js"; import { ja } from "../i18n/catalogs/ja/index.js"; import { th } from "../i18n/catalogs/th/index.js"; import { KOREAN_BARE } from "../services/airport/layoverAssistantWordsEastAsia.js"; import { sentences } from "../i18n/format.js";
import { tr, type Catalog, type ServerLocale } from "../i18n/index.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { ESTIMATE_CONFIDENCES } from "../services/airport/LayoverFeasibility.js";
import { answerLayoverQuestion } from "../services/airport/LayoverCompassService.js";
import { admitModelSentence, answerLayoverQuestionWithAssistant, enforceCompassEnvelope } from "../services/airport/LayoverCompassAssistant.js";
import { ADMITTED, claimsIn } from "../services/airport/layoverAssistantWords.js";
import { layoverOpportunityPayload } from "../services/airport/LayoverOpportunityNotifier.js";
import { isAirsideLayoverQuestion } from "../services/airport/layoverQuestionScope.js";
import { RETURN_REQUIRED_ACTIONS } from "../services/airport/LayoverReturnEscalation.js";
import { LAYOVER_REASON_CODES } from "../services/airport/LayoverSafetyEngine.js";
import { LAYOVER_ENDED_SESSION_STATUSES, LAYOVER_LIVE_SESSION_STATUSES } from "../services/airport/LayoverSessionService.js";
import { bandCandidate, safeEnvelope } from "../services/airport/LayoverEnvelope.js";
import { layoverAnswers, layoverAnswerText, layoverForReader, layoverIdeaText, layoverText } from "../services/airport/layoverTexts.js";
import { STATUS_REASONS } from "../services/layover/LayoverRecommendationStatus.js";
import { airportRow, makeLayoverDb, sessionRow } from "./helpers/fakeLayoverDb.js";
import { keptSentences } from "./helpers/keptSentences.js";
import { withConfirmedCorridor } from "./helpers/confirmedCorridor.js";

type Row = Record<string, any>;
const OTHERS = ["vi", "ar", "ko", "zh"] as const;
/** In Spanish, Portuguese and French "min" and "minutes" are their own words too. */
const LIKE_ENGLISH: ReadonlySet<string> = new Set(["es", "pt", "fr"]), ONLY_ENGLISH = /(?<!\p{L})(?:the|your|you|is|are|was|not|of|and|this|that|we|with|before|about|there|leave|airport|time|only)(?!\p{L})/iu;
const EVERYONE = ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"] as const;
const USER = "a1a1a1a1-aaaa-4aaa-8aaa-000000000001";
const NOW = Date.parse("2030-06-15T02:00:00.000Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
/** Words that give an English sentence away. None of them is a word of the other two languages; \b would find "to" in "an toàn". */
const ENGLISH = /(?<!\p{L})(?:the|your|you|is|are|was|not|of|and|this|that|we|with|before|about|there|leave|airport|time|only|min|minutes)(?!\p{L})/iu;

// ── The words ────────────────────────────────────────────────────────────────

describe("the words of a layover", () => {
  const A = "src/services/airport/";
  const written: [file: string, fields: string[]][] = [
    [`${A}LayoverSafetyEngine.ts`, ["UNMEASURED_TRAVEL_WARNING", "UNSTATED_ACTIVITY_WARNING", "UNCERTIFIED_WINDOW_WARNING", "safetyLabel", "TIER_META", "tierBlurb", "warningReason", "reasons", "push:0", "unshift:0",
      "TRAVEL_TIME_UNMEASURED_UNKNOWN", "ENTRY_REFUSAL_NOUN", "ENTRY_UNRESOLVED_REASON", "ENTRY_UNCONFIRMED_UNKNOWN", "RETURN_CORRIDOR_UNJUDGEABLE_UNKNOWN", "RETURN_CORRIDOR_STALE_UNKNOWN"]],
    [`${A}LayoverConstraints.ts`, ["BAGGAGE_DECISIVE_REASON", "BAGGAGE_UNKNOWN_UNKNOWN", "CONSTRAINTS_UNREADABLE_UNKNOWN", "CONSTRAINTS_UNREADABLE_REASON", "AIRPORT_CHANGE_UNKNOWN_UNKNOWN", "AIRPORT_CHANGE_UNKNOWN_REASON",
      "RECHECK_UNKNOWN_UNKNOWN", "RECHECK_DECISIVE_REASON", "AIRPORT_CHANGE_REASON", "ENTRY_POLICY_REASON", "COLLECT_RECHECK_REASON", "SELF_TRANSFER_REASON", "SELF_TRANSFER_UNKNOWN", "withLine:1", "prompt", "label"]],
    [`${A}layoverMaturity.ts`, ["MATURITY_LIMITED_REASON"]],
    [`${A}LayoverCompassService.ts`, ["CAUTION_WORDS", "STAY_INSIDE", "certifiedLayoverText", "deterministicAirportFacts", "CLARIFYING_QUESTION_TEXT"]],
    [`${A}layoverQuestionScope.ts`, ["LAYOVER_STATE_UNREADABLE_MESSAGE", "STAY_INSIDE", "certifiedLayoverAnswerText", "RETURN_STATE_SENTENCE", "push:0"]],
    [`${A}LayoverCompassAssistant.ts`, ["fitStatusText", "REPORT_FLIGHT_CHANGE_SENTENCE"]],
    [`${A}LayoverCompassReplan.ts`, ["label", "description"]],
    [`${A}layoverMapBands.ts`, ["CLOSURE_WORDS", "none:0", "banded:1"]],
    [`${A}layoverMapBudget.ts`, ["simulationStatement"]],
    [`${A}layoverRankingFeasibility.ts`, ["AIRSIDE_UNBANDED_REASON", "NO_POSITION_UNBANDED_REASON", "STORED_UNBANDED_REASON"]],
    [`${A}LayoverRoutedFeasibility.ts`, ["reason", "push:0", "notRouted:3"]],
    [`${A}LayoverEventReplanner.ts`, ["reason", "push:0"]],
    [`${A}LayoverReplanService.ts`, ["detail"]],
    [`${A}LayoverNotificationService.ts`, ["push:0"]],
    [`${A}LayoverPrivacyGuard.ts`, ["meetupLocationReveal"]],
    [`${A}LayoverFeasibility.ts`, ["absence", "wholeJourneyAbsence", "aggregateFallback"]],
    [`${A}layoverPhrases.ts`, ["ENGLISH"]],
    [`${A}LayoverCurrentPosition.ts`, ["disclosure"]],
    ["src/services/layover/LayoverSharedRides.ts", ["SHARED_RIDE_UNAVAILABLE_MESSAGE"]],
    ["src/services/layover/LayoverConstraintService.ts", ["message"]],
    ["src/routes/layoverConstraints.ts", ["message"]],
    ["src/routes/airport.ts", ["DISCOVERY_REQUEST_SENT", "detail"]],
  ];
  const ideas = { title: "title", description: "about", locationLabel: "place", hoursText: "about" } as const;
  // Put together from parts that are listed on their own; whole ones are among the examples.
  const inParts = /^With only 7 minutes of usable time, 7$|on this layover7\. 7$|^It fits the clock, but 7,/;
  const examples = [
    "Return-route risk could not account for weather — no weather provider is configured for the layover surface",
    "Entry to VN on a US passport needs a visa arranged in advance.",
    "It fits the clock, but your window is tight, so it is not marked safe.",
    "even without traffic it is 90 min there and back plus 60 min there, against 120 usable min",
    "40 min there, 60 min there, and 55 min to allow for the way back — past your 2030-06-15T08:00:00.000Z return",
    "40 min there, and 55 min to allow for the way back — past your 2030-06-15T08:00:00.000Z return",
    "fits, but only 12 min to spare; one way back; the way back is not dependable",
    "Your layover does not allow leaving the airport right now — there is not enough time to leave and come back; whether your bag is tagged through decides it.",
    "the required return action changed: explore -> leave_now", "usable time moved by -45 min", "new reason code(s): DATA_STALE, SOURCE_CONFLICT",
  ];
  const isCode = (text: string) => /^(?:[a-z\d_]+|[A-Z\d_]+)$/.test(text);

  it("include every sentence the services can write", () => {
    const lost: string[] = [];
    const look = (texts: string[], read: (locale: ServerLocale, english: string) => string) => {
      for (const english of texts.filter((text) => !isCode(text) && !inParts.test(text))) for (const locale of EVERYONE) {
        const said = read(locale, english);
        if ((said === english && !(LIKE_ENGLISH.has(locale) && /^Terminal \d$/.test(said))) || (LIKE_ENGLISH.has(locale) ? ONLY_ENGLISH : ENGLISH).test(said.replace(/`\w+`/g, ""))) lost.push(`${locale}: ${english} → ${said}`);
      }
    };
    const from = (sources: typeof written) => sources.flatMap(([file, fields]) => {
      const found = keptSentences(file, fields);
      assert.ok(found.length > 0, `nothing found in ${file}`);
      return found;
    });
    const sentence = (locale: ServerLocale, english: string) => { const one = layoverText(locale, english); return one === english ? layoverAnswerText(locale, english) : one; };
    look([...from(written), ...examples], sentence);
    for (const [field, part] of Object.entries(ideas)) {
      const files = part === "about" ? (field === "hoursText" ? ["airportCuration"] : ["LayoverRecommendationService", "airportCuration"]) : part === "title" ? ["LayoverRecommendationService"] : ["LayoverRecommendationService", "airportCuration"];
      look(from(files.map((file) => [`${A}${file}.ts`, [field]])), (locale, english) => layoverIdeaText(locale, part, english));
    }
    look(Object.values(STATUS_REASONS), sentence);
    // Each of these is written over several lines of the source.
    const provider = readFileSync(resolve(import.meta.dirname, "../lib/providers/googleRoutesCorridorProvider.ts"), "utf8");
    const blockers = [...provider.matchAll(/unmeasured\(\s*((?:"[^"]*"\s*\+?\s*)+),?\s*\)/g)].map((call) => [...call[1]!.matchAll(/"([^"]*)"/g)].map((part) => part[1]).join(""));
    assert.equal(blockers.length, 3);
    look(blockers, sentence);
    assert.deepEqual(lost, []);
  });

  it("have one for every code that stands inside a sentence", () => {
    for (const code of [...LAYOVER_REASON_CODES, ...ESTIMATE_CONFIDENCES, ...RETURN_REQUIRED_ACTIONS, ...LAYOVER_LIVE_SESSION_STATUSES, ...LAYOVER_ENDED_SESSION_STATUSES, "tight_window", "entry_unconfirmed"]) {
      for (const catalog of [en, vi, ar, ko, zh, es, pt, fr, ja, th] as unknown as Catalog[]) assert.equal(typeof catalog.layoverWord![code], "string", code);
    }
  });

  it("say no wherever the English says no", () => {
    const NO = { en: /\b(?:not|no|nobody|cannot|can't|couldn't|don't|won't|isn't|nothing|refused|unavailable|different)\b/i, vi: /không|chưa|chẳng|từ chối|khác|quá ít|chỉ việc/i, ar: /لا|لم|لن|ليس|غير|تعذّر|دون|مرفوض|مختلف|آخر|أقل/, ko: /않|없|못|아니|안 |거절|거부|다른|부족|불가|미확인|지 마|어려|에만/, zh: /不|没|未|无|非|拒|另|其他|别|尚|否|超出|只有/,
      es: /(?<!\p{L})(?:no|ni|sin|nadie|nada|ning[uú]n[oa]?|tampoco|otr[oa]s?|distint[oa]s?|diferentes?|rechaz\p{L}+|deneg\p{L}+|imposible|solo se)(?!\p{L})/iu, pt: /(?<!\p{L})(?:n[aã]o|nem|sem|ningu[eé]m|nada|nenhum[a]?|outr[oa]s?|diferentes?|recus\p{L}+|neg\p{L}+|imposs[ií]vel|indispon[ií]ve(?:l|is)|desaconselh\p{L}+)(?!\p{L})/iu,
      fr: /(?<!\p{L})(?:ne|n|non|d[ée]conseill\p{L}+|trop peu|pas|ni|sans|personne|rien|aucune?|autres?|diff[ée]rente?s?|refus\p{L}*|impossible|ind[ée]termin\p{L}+|indisponible\p{L}*|insuffisant\p{L}*)(?!\p{L})/iu, ja: /いいえ|ない|なく|なかった|ません|未|不|無|別|異な|拒否|以外|ず(?:に|、)|できず/, th: /ไม่|ยังไม่|อย่า|ห้าม|ปฏิเสธ|อื่น|ต่าง|ไร้/ };
    const silent: string[] = [];
    for (const [key, english] of Object.entries(en.layover)) if (NO.en.test(english)) for (const [locale, catalog] of [["vi", vi], ["ar", ar], ["ko", ko], ["zh", zh], ["es", es], ["pt", pt], ["fr", fr], ["ja", ja], ["th", th]] as const) {
      const said = (catalog.layover as Record<string, string>)[key]!;
      if (!NO[locale].test(said)) silent.push(`${locale} ${key}: ${english} → ${said}`);
    }
    assert.deepEqual(silent, []);
  });

  it("bring the unit with the number, and a time of day with the zone it is told in", async () => {
    const past = "40 min there, and 55 min to allow for the way back — past your 2030-06-15T08:00:00.000Z return";
    assert.match(layoverText("vi", past, "Asia/Taipei"), /mất 40 phút .* 55 phút .* 16:00 giờ sân bay/);
    assert.match(layoverText("vi", past), /08:00 UTC/);
    assert.match(layoverText("ar", past, "nowhere"), /08:00.* بتوقيت UTC/);
    assert.match(layoverText("ar", "Only 2 min to spare after the stay and the trip there and back."), /دقيقتان/);
    assert.match(layoverText("ar", "About 3h 5m of usable time after exit and return buffers."), /3 ساعات و5 دقائق/);
    assert.deepEqual([layoverText("ko", past, "Asia/Taipei"), layoverText("zh", past, "Asia/Taipei")].map((text) => [/40 ?(?:분|分钟)/, /55 ?(?:분|分钟)/, /16:00/].every((one) => one.test(text))), [true, true]);
    assert.match(layoverText("ko", "About 3h 5m of usable time after exit and return buffers."), /3시간 5분/);
    assert.match(layoverText("zh", "About 3h 5m of usable time after exit and return buffers."), /3 小时 5 分钟/);
    const [taoyuan, taichung, taipei] = [{ lat: 25.0797, lng: 121.2342 }, { lat: 24.1477, lng: 120.6736 }, { lat: 25.033, lng: 121.5654 }];
    const tooFar = (await bandCandidate(safeEnvelope(60, taoyuan, "LOW"), taichung, new Date(NOW))).reason!;
    assert.match(tooFar, /km from the airport/);
    const beyond = (await bandCandidate(safeEnvelope(100, taoyuan, "LOW"), taipei, new Date(NOW))).plannedEdgeReason!;
    assert.match(beyond, /^beyond what we would plan on LOW confidence/);
    assert.match(layoverText("es", past, "Asia/Taipei"), /40 minutos.*55 minutos.*16:00/);
    assert.deepEqual((["pt", "fr", "ja", "th"] as const).map((locale) => layoverText(locale, past, "Asia/Taipei")).filter((text) => ![/40 ?(?:minutos|minutes|分|นาที)/, /55 ?(?:minutos|minutes|分|นาที)/, /16:00/].every((one) => one.test(text))), []);
    for (const [locale, long] of [["es", "3 horas 5 minutos"], ["pt", "3 horas 5 minutos"], ["fr", "3 heures 5 minutes"], ["ja", "3時間5分"], ["th", "3 ชั่วโมง 5 นาที"]] as const) assert.ok(layoverText(locale, "About 3h 5m of usable time after exit and return buffers.").replaceAll("\u00a0", " ").includes(long), locale);
    for (const locale of EVERYONE) for (const reason of [tooFar, beyond]) assert.doesNotMatch(layoverText(locale, reason), /\b(?:LOW|km from|min)\b/);
  });
});

// ── The answers of the real routes ───────────────────────────────────────────

const FLAGS = ["airport_mode_enabled", "layover_map_bands_enabled", "layover_map_budget_chips_enabled", "layover_safety_engine_enabled", "layover_stable_recommendation_ids_enabled",
  "layover_compass_enabled", "layover_constraints_enabled", "layover_mutual_discovery_enabled", "layover_shared_rides_enabled"];
/** Names of places, and what the traveller typed. */
const NAMES = new Set(["Taiwan Taoyuan International Airport", "Longshan Temple", "An old temple", "Wanhua, Taoyuan", "Old town", "My aunt's favourite", "Dinner with Linh", "Sleepbox"]);
const withoutNames = (text: string): string => [...NAMES].reduce((rest, name) => rest.replaceAll(name, ""), text);
const STOPS: Row[] = [
  { id: "s-city", title: "Old town", description: "My aunt's favourite", stop_order: 0, duration_min: 60, travel_min: 30, inside_airport: false, source: "user", lat: 25.056, lng: 121.25 },
  { id: "s-far", title: "Dinner with Linh", stop_order: 1, duration_min: 60, travel_min: 25, inside_airport: false, source: "user", lat: 24.1477, lng: 120.6736 },
  { id: "s-ours", title: "Airport Dining", description: "Explore terminal restaurants — many airports have excellent local food options.", stop_order: 2, duration_min: 45, travel_min: 0, inside_airport: true, source: "recommendation", recommendation_id: "r9", place_id: null, location_label: "Airport terminals" },
].map((stop) => ({ session_id: "session-1", ...stop }));

interface World { session?: Row; airport?: Row | null; entry?: "permitted" | "refused" | "unchecked"; flags?: string[]; off?: string[]; stops?: Row[]; tables?: Record<string, Row[]> }

/** The tables of one layover at Taipei with ten hours to the next flight. */
function world({ session = {}, airport = {}, entry = "permitted", flags = [], off = [], stops = STOPS, tables = {} }: World = {}): Record<string, Row[]> {
  const stored: Record<string, Row[]> = {
    feature_flags: [...FLAGS, ...flags].filter((flag) => !off.includes(flag)).map((flag) => ({ flag, enabled: true })),
    airport_profiles: airport === null ? [] : [airportRow({ verified: true, ...airport })],
    layover_sessions: [sessionRow({ user_id: USER, arrival_time: at(-1), departure_time: at(9), boarding_time: at(8.5), vibe_chips: ["food", "shopping", "culture"], checked_bags: true, ...session }, { nowMs: NOW })],
    layover_plan_stops: stops.map((stop) => ({ ...stop })),
    discovery_places: [{ id: "p1", name: "Longshan Temple", city: "Taoyuan", neighborhood: "Wanhua", category: "culture", blurb: "An old temple", lat: 25.0372, lng: 121.4999, is_active: true, verified: true, status: "active" }],
    layover_checkpoints: [], layover_outcomes: [], layover_events: [], layover_recommendations: [], layover_constraints: [], layover_certified_computations: [], notifications: [], profiles: [], trip_plan_items: [], ...tables,
  };
  if (entry !== "unchecked") withConfirmedCorridor(stored, { userIds: [USER], destination: "TW" });
  if (entry === "refused") for (const row of stored.entry_requirements!) row.status = "visa_required";
  _setTestClient(makeLayoverDb(stored, { users: { token: USER } }), true);
  invalidateFlagsCache();
  return stored;
}

let server: Server; let base = "";
const quiet = { info() {}, error() {}, warn() {}, debug() {} };
before(async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const routers = await Promise.all([import("../routes/airport.js"), import("../routes/layoverSimulate.js"), import("../routes/layoverConstraints.js")]);
  const app = express().use(express.json());
  app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = quiet; next(); });
  for (const router of routers) app.use("/api", router.default);
  server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
after(() => { server?.closeAllConnections(); server?.close(); mock.timers.reset(); });
afterEach(() => { _setTestClient(null as never, false); invalidateFlagsCache(); });

async function ask(locale: ServerLocale | "phone", method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: "Bearer token", "content-type": "application/json", "accept-language": locale === "phone" ? "vi-VN,vi;q=0.9,en;q=0.8" : locale },
  });
  return { status: response.status, body: await response.json() };
}

/** Every text of an answer, by the way that leads to it. */
function textsOf(value: unknown, path = "", found = new Map<string, string>()): Map<string, string> {
  if (typeof value === "string") found.set(path, value);
  else if (value && typeof value === "object") for (const [key, part] of Object.entries(value)) textsOf(part, `${path}/${key}`, found);
  return found;
}
const LABELS = new Set(["Overnight", "Half-Day"]);
/** The trace of how a figure was reached, which no screen shows; a phrase to show a driver, and its English for older apps. */
const TRACE = /\/(?:hardConstraints\/\d+\/detail|temporalConflict\/detail|sourceRefs\/\d+|local|english)$/;
const isSentence = (text: string): boolean => LABELS.has(text) || (/[A-Za-z]{2,} \S*[A-Za-z\d]/.test(text) && !NAMES.has(text));

/** What is wrong with an answer in another language, sentence by sentence of the English one. */
function wrongIn(locale: (typeof EVERYONE)[number], english: unknown, other: unknown): string[] {
  const isEnglish = (text: string) => (LIKE_ENGLISH.has(locale) ? ONLY_ENGLISH : ENGLISH).test(withoutNames(text)); const said = textsOf(other);
  const wrong: string[] = [];
  for (const [path, text] of textsOf(english)) {
    if (path.endsWith("/english")) { if (isEnglish(said.get(path.replace(/english$/, "meaning")) ?? text)) wrong.push(`${path}: "${text}" is not explained`); }
    if (TRACE.test(path)) continue;
    const now = said.get(path);
    if (now === undefined) wrong.push(`${path}: missing`);
    else if (!isSentence(text)) { if (now !== text && !path.endsWith("/languageName")) wrong.push(`${path}: "${text}" became "${now}"`); }
    else if ((now === text && !(LIKE_ENGLISH.has(locale) && /^Terminal \d$/.test(now))) || isEnglish(now)) wrong.push(`${path}: "${text}" reads "${now}"`);
    // Arabic says one and two minutes without a digit.
    else for (const number of text.replace(/\d{4}-\S+Z/g, "").match(/\d+(?:\.\d+)?/g) ?? []) if (!(locale === "ar" && Number(number) < 3) && !now.includes(locale === "vi" || LIKE_ENGLISH.has(locale) ? number.replace(".", ",") : number)) wrong.push(`${path}: ${number} of "${text}" is not in "${now}"`);
  }
  return wrong;
}

const SESSION = "/airport/sessions/session-1";
const CLEAR = { baggageMode: "CARRY_ON_ONLY", recheckRequired: false, airportChangeRequired: false };
const READS: [string, string, unknown?][] = [["GET", `${SESSION}/overview`], ["GET", `${SESSION}/safety`], ["GET", `${SESSION}/recommendations`], ["GET", `${SESSION}/constraints`], ["POST", `${SESSION}/compass`, { question: "Can I leave the airport?" }], ["POST", `${SESSION}/simulate`, { budgetMinutes: 120 }]];

/** `says`: a sentence that proves the situation is the one meant. */
const SITUATIONS: { name: string; world: World; declared?: unknown; verdict: string; says: RegExp }[] = [
  { name: "time and permission to leave", world: {}, declared: CLEAR, verdict: "yes", says: /You can leave the airport — but make sure you're back at security by \d\d:\d\d/ },
  { name: "bags and tickets not declared", world: {}, verdict: "no", says: /Does your next flight leave from this airport, or a different airport\?/ },
  { name: "bags to collect, separate tickets", world: {}, declared: { baggageMode: "COLLECT_RECHECK", recheckRequired: true, airportChangeRequired: false }, verdict: "yes", says: /the airline will not hold or rebook a missed connection/ },
  { name: "a flight from another airport", world: {}, declared: { ...CLEAR, airportChangeRequired: true }, verdict: "no", says: /Your next flight leaves from a different airport\. Getting there comes first/ },
  { name: "little time", world: { session: { departure_time: at(4.2), boarding_time: null } }, declared: CLEAR, verdict: "tight", says: /has not been confirmed as possible on this layover \(your time window is tight\)/ },
  { name: "too little time", world: { session: { departure_time: at(3.4), boarding_time: null } }, declared: CLEAR, verdict: "no", says: /not enough to leave and return safely/ },
  { name: "a stay by choice", world: { session: { wants_to_leave: false, lounge_access: true } }, declared: CLEAR, verdict: "stay_airside", says: /so leaving it is not part of the plan/ },
  { name: "entry nobody checked", world: { entry: "unchecked" }, declared: CLEAR, verdict: "no", says: /Until entry to this country is confirmed for your passport, we won't suggest leaving the airport/ },
  { name: "entry refused", world: { entry: "refused" }, declared: CLEAR, verdict: "no", says: /Entry to TW on a US passport needs a visa arranged in advance/ },
  { name: "a night between two flights", world: { session: { arrival_time: at(9), departure_time: at(22), boarding_time: null, flight_type: "domestic", immigration_required: false } }, declared: CLEAR, verdict: "yes", says: /An overnight layover/ },
  { name: "an airport nobody described", world: { airport: null, session: { airport_id: null, manual_iata: "QQQ" } }, declared: CLEAR, verdict: "no", says: /You're at Unknown Airport \(QQQ\)/ },
];

describe("the answers about a layover", () => {
  for (const { name, world: tables, declared, verdict, says } of SITUATIONS) {
    it(`${name}: each reader in their own language, one after the other`, async () => {
      world(tables);
      if (declared) assert.equal((await ask("en", "PUT", `${SESSION}/constraints`, declared)).status, 200);
      const heard: string[] = [];
      for (const [method, path, body] of READS) {
        const english = await ask("en", method, path, body);
        const [phone, inVi, inAr, again] = [await ask("phone", method, path, body), await ask("vi", method, path, body), await ask("ar", method, path, body), await ask("en", method, path, body)]; const [inKo, inZh] = [await ask("ko", method, path, body), await ask("zh", method, path, body)];
        for (const other of [phone, again]) assert.deepEqual(textsOf(other.body), textsOf(english.body), `${path} in English`);
        if (english.status !== 200) continue; // a budget the certified time does not allow is refused; refusals are read elsewhere
        if (english.body.advice) assert.equal(english.body.advice.verdict, verdict);
        assert.deepEqual(wrongIn("vi", english.body, inVi.body), [], `${path} in Vietnamese`);
        assert.deepEqual(wrongIn("ar", english.body, inAr.body), [], `${path} in Arabic`);
        assert.deepEqual([...wrongIn("ko", english.body, inKo.body), ...wrongIn("zh", english.body, inZh.body)], [], `${path} in Korean and Chinese`);
        for (const locale of ["es", "pt", "fr", "ja", "th"] as const) assert.deepEqual(wrongIn(locale, english.body, (await ask(locale, method, path, body)).body), [], `${path} in ${locale}`);
        heard.push(...textsOf(english.body).values());
      }
      assert.ok(heard.some((text) => says.test(text)), `the situation is not the one meant: ${verdict}`);
    });
  }

  const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|fake-[a-z\d]+|(?<="snapshot_id":"snap:)[0-9a-f]+/g;
  /** The same steps in a world of their own for each reader: what comes back, and what is left in the tables. */
  async function steps(locale: ServerLocale, given: World, asked: [string, string, unknown?][]) {
    const tables = world(given);
    const answers = [];
    for (const [method, path, body] of asked) answers.push(await ask(locale, method, path, body));
    return { answers: JSON.parse(JSON.stringify(answers).replace(ID, "id")) as typeof answers, tables: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, JSON.stringify(rows).replace(ID, "id")])) };
  }
  /** Where two sets of tables part, a few words of each. */
  function apart(one: Record<string, string>, two: Record<string, string>): string[] {
    return [...new Set([...Object.keys(one), ...Object.keys(two)])].filter((name) => one[name] !== two[name]).map((name) => {
      const [a, b] = [one[name] ?? "", two[name] ?? ""];
      const from = [...a].findIndex((char, i) => char !== b[i]);
      return `${name}: ${a.slice(Math.max(0, from - 60), from + 60)} | ${b.slice(Math.max(0, from - 60), from + 60)}`;
    });
  }

  it("a flight that moved, a report, a reminder, a request and a new layover", async () => {
    const asked: [string, string, unknown?][] = [
      ["PUT", `${SESSION}/constraints`, CLEAR], ["PATCH", SESSION, { departureTime: at(4.2) }], ["PATCH", SESSION, { departureTime: at(12), arrivalTime: at(-2) }], ["PATCH", SESSION, { loungeAccess: true }],
      ["POST", `${SESSION}/return-deadline`, { minutesBefore: 30 }], ["POST", `${SESSION}/disruption`, { kind: "delay", delayMinutes: 60 }], ["GET", `${SESSION}/shared-rides`],
      ["POST", `${SESSION}/discovery/requests`, { handle: "linh" }], ["POST", `${SESSION}/return-now`, {}],
      ["POST", "/airport/sessions", { iata: "TPE", arrivalTime: at(-1), departureTime: at(20), flightType: "international", immigrationRequired: true, wantsToLeave: true, baggageMode: "COLLECT_RECHECK", recheckRequired: true }],
    ];
    const given: World = { session: { share_city_status: true, boarding_time: null }, off: ["layover_shared_rides_enabled"] };
    const english = await steps("en", given, asked);
    assert.deepEqual(english.answers.map((answer) => answer.status), [200, 200, 200, 200, 200, 200, 200, 200, 200, 201], JSON.stringify(english.answers.map((answer) => answer.body.message)));
    const heard = english.answers.flatMap(({ body }) => [...textsOf(body).values()]);
    for (const sentence of [/a planned option no longer fits the window/, /one event cannot describe an arrival and a departure move/, /Shared rides are not available at this airport/, /they will see your request/, /longer return time needed/]) {
      assert.ok(heard.some((text) => sentence.test(text)), `${sentence} was not said: ${JSON.stringify(english.answers.map((answer) => answer.body.replan ?? 0))}`);
    }
    for (const locale of EVERYONE) {
      const other = await steps(locale, given, asked);
      english.answers.forEach((answer, i) => assert.deepEqual(wrongIn(locale, answer.body, other.answers[i]!.body), [], `${asked[i]!.slice(0, 2)} in ${locale}`));
      assert.deepEqual(apart(other.tables, english.tables), [], `what is stored depends on the language of who asked (${locale})`);
    }
  });

  it("are stored in English, whoever asks, and explained from the stored record in the reader's language", async () => {
    const given: World = { flags: ["layover_decision_persistence_enabled"] };
    const asked: typeof READS = [["PUT", `${SESSION}/constraints`, CLEAR], ...READS];
    const [english, inVi, inAr] = [await steps("en", given, asked), await steps("vi", given, asked), await steps("ar", given, asked)];
    assert.match(english.tables.layover_certified_computations!, /"verdict":"yes"/);
    for (const title of ["Airport Lounge / Rest Area", "Longshan Temple"]) assert.ok(english.tables.layover_recommendations!.includes(title), title);
    for (const other of [inVi, inAr]) assert.deepEqual(apart(other.tables, english.tables), []);
    // The tables of the last run are still there: the record an Arabic reader caused, explained to each reader.
    const explain = `${SESSION}/decisions/${inAr.answers[1]!.body.snapshotId}/explain`;
    const explained = await ask("en", "GET", explain);
    assert.equal(explained.body.state, "explained", JSON.stringify(explained.body));
    assert.match(explained.body.explanation.disclaimer, /not a guarantee/);
    for (const locale of EVERYONE) assert.deepEqual(wrongIn(locale, explained.body, (await ask(locale, "GET", explain)).body), []);
  });

  it("leave alone what people typed and what a place is called, even where the server says the same words itself", () => {
    const typed = {
      crews: [{ id: "c1", title: "This airport", meetingPointLabel: "Inside airport" }], crew: { title: "Overnight", message: "One ticket" }, buddies: [{ name: "Overnight", reason: "One ticket" }],
      stops: [{ source: "user", placeId: null, title: "Airport Dining", description: "Inside airport", locationLabel: "Duty-free zone" }, { source: "recommendation", placeId: "p2", title: "Airport Dining", description: null, locationLabel: "Inside airport" }, { source: "recommendation", placeId: null, title: "Terminal 3 Lounge", description: null, locationLabel: null }],
      recommendations: [{ recType: "food", placeId: "p2", title: "Airport Dining", description: "Inside airport", locationLabel: "Airport terminals" }, { recType: "meetup", placeId: null, title: "Airport Dining" }],
      session: { manualAirportName: "Unknown Airport" }, airport: { iataCode: "TPE", name: "Overnight", city: "Unknown", country: "Unknown", timezone: "Asia/Taipei" }, label: "This airport", reason: "unknown", state: "Overnight",
    };
    for (const locale of EVERYONE) assert.deepEqual(layoverForReader(locale, typed), typed);
    assert.equal(layoverForReader("en", typed), typed, "an English reader gets the answer itself, not a copy");
  });

  it("arrive in English when they cannot be translated, and are translated once when two routers ask for it", async () => {
    const answer = { reason: "Outside your certified safe envelope.", phrases: { language: "no such tag", languageName: "Klingon" } };
    const router = express.Router().use(layoverAnswers).use(layoverAnswers).get("/broken", (_req, res) => { res.json(answer); }).get("/fine", (_req, res) => { res.json({ reason: answer.reason }); });
    const small = createServer(express().use(router));
    await new Promise<void>((ready) => small.listen(0, "127.0.0.1", ready));
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${(small.address() as { port: number }).port}${path}`, { headers: { "accept-language": "vi" } })).json();
    const [broken, fine] = [await get("/broken"), await get("/fine")];
    small.closeAllConnections(); small.close();
    assert.deepEqual(broken, answer);
    assert.deepEqual(fine, { reason: tr("vi", "layover.outsideEnvelope") });
  });

  it("cover what a quiet airport never shows: measured routes, stored cards, an explained decision, the next step", () => {
    const answer = {
      recommendations: [{
        recType: "culture", placeId: "p1", title: "Longshan Temple", statusExplanation: STATUS_REASONS.no_usable_window, meetupLocationReveal: "Exact meetup location revealed after invite is accepted.",
        routing: { band: "BLOCKED", state: "NOT_FEASIBLE", reason: "takes 90 min there, more than your 60 usable min allow", absence: null },
        feasibility: { band: "TIGHT", reason: "served from an earlier certification — this read did not re-measure the envelope", plannedEdgeReason: null },
      }, { recType: "rest", placeId: null, title: "Sleepbox", description: "Sleep pods airside, open 08:00–22:00 local time. Checked against the airport's official information.", locationLabel: "Terminal 2" }],
      routedEnvelope: { excluded: [{ key: "x", band: "UNCERTIFIED", reason: "not measured this time — only the nearest candidates are routed per look" }] },
      explanation: { reasons: ["The fastest way back cannot be interrupted once you are aboard."], unknowns: ["timing evidence unavailable"], disclaimer: "This is guidance based on your timings, not a guarantee. Verify visa rules, airline re-check-in policy and local conditions before leaving the airport." },
      preview: { disclosure: "This is a temporary check from your current location. Saved experiences still start at the airport; this preview does not start or update a plan." },
      safeReturn: { notification: { requiredAction: "leave_now", label: "Head back to the airport now." } }, disruption: { status: "unknown", reason: "ledger_unreadable", message: "Portava could not read this flight's disruption history just now, so it cannot say whether a delay or cancellation was reported." },
      replanAction: { kind: "recheck_current_facts", label: "Recheck plan with saved details", description: "Refresh recommendations using your saved flight details and current verified conditions. Report changed flight details before rechecking." },
      replan: { opportunity: { reasonCodes: [], why: ["the return state changed", "usable time moved by -45 min", "new reason code(s): DATA_STALE"] }, notify: { reason: "the required return action eased: leave_now -> start_heading_back" } },
    };
    for (const locale of EVERYONE) assert.deepEqual(wrongIn(locale, answer, layoverForReader(locale, answer)), []);
  });
});

// ── The general chat during a layover ────────────────────────────────────────

describe("the general chat during a layover", () => {
  let chat: Server; let chatBase = "";
  before(async () => {
    const { default: compassRouter } = await import("../routes/compass.js");
    const app = express().use(express.json());
    app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = quiet; next(); });
    chat = createServer(app.use("/api", compassRouter));
    await new Promise<void>((ready) => chat.listen(0, "127.0.0.1", ready));
    chatBase = `http://127.0.0.1:${(chat.address() as { port: number }).port}/api/compass/ask`;
  });
  after(() => { chat?.closeAllConnections(); chat?.close(); });

  const conversations = () => ({ compass_conversations: [], compass_conversation_messages: [], compass_profiles: [], compass_user_preferences: [], profiles: [{ id: USER, handle: "alice" }], blocks: [], user_mutes: [], user_follows: [], trips: [], trip_members: [] });
  async function say(locale: ServerLocale, stream: boolean, given: World, failures: Record<string, { message: string }> = {}) {
    const tables = world({ ...given, flags: ["COMPASS_ENABLED"], tables: conversations() });
    const inner = makeLayoverDb(tables, { users: { token: USER }, failures });
    _setTestClient({ ...inner, from: (table: string) => { const query = inner.from(table); query.like = (column: string, pattern: string) => query.ilike(column, pattern); return query; }, rpc: async () => ({ data: null, error: { message: "none here" } }) } as never, true);
    const response = await fetch(chatBase, { method: "POST", headers: { authorization: "Bearer token", "content-type": "application/json", "accept-language": locale }, body: JSON.stringify({ prompt: "Can I leave the airport?", stream }) });
    const events = stream ? (await response.text()).split("\n\n").filter(Boolean).map((event) => JSON.parse(event.slice(6))) : [await response.json()];
    return { events, stored: (tables.compass_conversation_messages ?? []).filter((row) => row.role === "assistant").map((row) => row.content) };
  }

  it("says the certified answer in the reader's language, streamed or not, and keeps the English one", async () => {
    const given: World = { off: ["layover_constraints_enabled"] };
    const english = await say("en", false, given);
    const text: string = english.events[0].message;
    assert.match(text, /the certified check allows leaving the airport — be back at security within \d+ minutes[^]*\n\nAt TPE, boarding is at 18:30 airport time and your flight departs at 19:00 airport time\. The latest time to be back at security is \d\d:\d\d airport time/);
    for (const locale of EVERYONE) {
      const [whole, streamed] = [await say(locale, false, given), await say(locale, true, given)];
      const said: string = whole.events[0].message;
      assert.doesNotMatch(said, LIKE_ENGLISH.has(locale) ? ONLY_ENGLISH : ENGLISH);
      for (const number of text.match(/\d+/g)!) assert.ok(said.includes(number), `${number} is missing in ${said}`);
      assert.equal(said.split("\n\n").length, 2);
      assert.equal(streamed.events[0].delta, said);
      assert.equal(streamed.events.at(-1).message, said);
      assert.deepEqual([whole.stored, streamed.stored], [[text], [text]]);
    }
  });

  it("says that it cannot check, in the reader's language, streamed or not", async () => {
    const unreadable = { "airport_profiles:select": { message: "connection reset" } };
    assert.equal((await say("en", false, {}, unreadable)).events[0].message, "We can't check your layover right now. Please try again in a moment. Until it can be checked, I'd recommend staying inside the airport.");
    for (const locale of EVERYONE) for (const stream of [false, true]) {
      const message = (await say(locale, stream, {}, unreadable)).events[0].message;
      assert.equal(message, sentences(locale, [tr(locale, "layover.stateUnreadable"), tr(locale, "layover.untilChecked")]));
    }
  });

  it("does not take a question about leaving for one about the lounge", () => {
    for (const question of ["Từ lounge vào thành phố bằng cách nào?", "Gate của tôi ở đâu và tôi ra ngoài được không?", "هل يمكنني الخروج من الـ lounge إلى المدينة؟", "أين gate الخاصة بي، وهل يمكنني المغادرة؟", "lounge에서 시내로 어떻게 나가요?", "gate가 어디고 밖에 나가도 돼요?", "从 lounge 怎么去市区？", "gate 在哪里，可以出去吗？",
      "Desde el lounge puedo salir a la ciudad", "Posso sair do lounge para o centro?", "Depuis le lounge, comment aller en ville ?", "Le gate est où, et puis-je sortir ?", "loungeから市内に出られますか", "gateはどこですか、外に出てもいいですか", "ออกจาก lounge ไปในเมืองได้ไหม", "lounge อยู่ที่ไหนและออกไปข้างนอกได้ไหม",
      "¿Me da tiempo de ver Hanói desde el lounge?", "Dejar el lounge y conocer Hanói", "Dá tempo de conhecer Hanói saindo do lounge?", "Est-ce possible de rejoindre Hanoï depuis le lounge", "gateからハノイまで行けますか", "loungeに荷物を置いてハノイを見たい"]) assert.equal(isAirsideLayoverQuestion(question), false, question);
    for (const question of ["Lounge ở đâu?", "هل يوجد wifi؟", "lounge는 어디에 있어요?", "哪里有 wifi？", "Where is gate E?", "Dónde hay un lounge", "Onde tem wifi?", "Où est le lounge ?", "loungeはどこですか", "lounge อยู่ที่ไหน"]) assert.equal(isAirsideLayoverQuestion(question), true, question);
  });
});

// ── The assistant and its model ──────────────────────────────────────────────

describe("the layover assistant", () => {
  const minutes = (n: number) => new Date(NOW + n * 60_000).toISOString();
  const airport = { ...airportFacts(), name: "Los Angeles International" };
  const inside = { insideAirport: true, activityTimeMin: 45, travelTimeMin: 0, safetyLabel: null, warningReason: null };
  const ideas = [
    { id: "own", title: "Airport Dining", recType: "food", ...inside }, { id: "ramen", title: "Ramen Bar", recType: "food", ...inside },
    { id: "spa", title: "Terminal Spa Retreat", recType: "relax", ...inside, activityTimeMin: 900 },
  ];
  function airportFacts() {
    return { id: "ap-1", iataCode: "LAX", city: "Los Angeles", country: "United States", countryCode: "US", timezone: "America/Los_Angeles", lat: 33.94, lng: -118.41, verified: true, terminalInfo: null,
      domesticBufferMin: 60, domesticBufferMax: 90, internationalBufferMin: 120, internationalBufferMax: 180, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20 };
  }
  const session = {
    id: "s1", userId: USER, airportId: "ap-1", tripId: null, arrivalTime: minutes(-30), departureTime: minutes(600), boardingTime: null, layoverMinutes: 630, flightType: "international", immigrationRequired: true, checkedBags: false,
    loungeAccess: false, wantsToLeave: true, comfortLevel: "moderate", vibeChips: ["food"], manualAirportName: null, manualCity: null, manualCountry: null, manualIata: null, canonicalCityId: null, shareCityStatus: false, returnReminderAt: null, status: "active", createdAt: "", updatedAt: "",
  };
  /** The certified answer says "you can leave" or it does not; the second is where a claim of the model does the harm. */
  const allowed = { state: "permitted", corridor: { passportCountry: "US", destinationCountry: "US" }, status: "visa_free" };

  async function converse(locale: ServerLocale, reply: string, compare: { planRef: string; why: string }[] = [], entry: unknown = null) {
    const requests: any[] = [];
    _setTestOpenAI({ chat: { completions: { create: async (request: unknown) => { requests.push(JSON.parse(JSON.stringify(request))); return { choices: [{ message: { role: "assistant", content: JSON.stringify({ reply, compare, clarify: null }) } }] }; } } } } as never);
    const input = { question: "What should I eat?", session, airport, entry, nowMs: NOW, userId: USER, locale, limits: { ratePerMinute: 1_000 }, sources: { recommendations: async () => ({ ok: true, value: ideas }), stops: async () => ({ ok: true, value: [] }) } };
    const answer = await answerLayoverQuestionWithAssistant(null, input as never);
    const certified = (await answerLayoverQuestion({} as never, { ...input, question: "x" } as never)).answer;
    return { answer, certified, messages: requests[0]!.messages as { role: string; content: string }[] };
  }
  beforeEach(() => _resetRateLimit());
  afterEach(() => _setTestOpenAI(null));

  it("asks the model in English word for word as before, and otherwise for the reader's language", async () => {
    const { messages, answer } = await converse("en", "Ramen Bar is a cozy choice.", [{ planRef: "rec:own", why: "Airport Dining is a varied option." }]);
    assert.equal(createHash("sha256").update(JSON.stringify(messages)).digest("hex"), "317b598379ef021083a37a59f15e7455241c982dcdf2a1674c29d3c9c70d9d5d");
    assert.match(answer.answer, /Ramen Bar is a cozy choice\. Comparing your options: Airport Dining — inside the airport; fits your certified window\. Airport Dining is a varied option\.$/);
    for (const [locale, language, title] of [["vi", "Vietnamese", "Ăn uống ở sân bay"], ["ar", "Modern Standard Arabic", "الطعام في المطار"], ["ko", "Korean", "공항에서 식사"], ["zh", "Simplified Chinese", "机场餐饮"],
      ...([["es", "neutral Spanish"], ["pt", "Brazilian Portuguese"], ["fr", "French"], ["ja", "Japanese"], ["th", "Thai"]] as const).map(([locale, language]) => [locale, language, layoverIdeaText(locale, "title", "Airport Dining")] as const)] as const) {
      const asked = (await converse(locale, "")).messages;
      assert.ok(asked[0]!.content.includes(`in ${language}`), asked[0]!.content);
      assert.doesNotMatch(asked[0]!.content, /plain English/);
      assert.ok(asked[1]!.content.includes(`rec:own ${JSON.stringify(title)}`) && asked[1]!.content.includes('rec:ramen "Ramen Bar"'), asked[1]!.content);
    }
  });

  it("puts the answer together in the reader's language, with the model's words about taste in it", async () => {
    for (const [locale, reply, why] of [
      ["vi", "Nếu bạn thích món nước đậm đà, Ramen Bar rất hợp với bạn.", "Airport Dining có vẻ là lựa chọn đa dạng."],
      ["ar", "إذا كنت تحب الحساء الدافئ، يبدو Ramen Bar خيارًا لذيذًا.", "Airport Dining فكرة رائعة."],
      ["ko", "진한 국물을 좋아하신다면 Ramen Bar가 잘 어울려요.", "Airport Dining은 다양한 선택이에요."],
      ["zh", "如果你喜欢浓郁的汤面，Ramen Bar 很适合你。", "Airport Dining 是丰富多样的选择。"],
      ["es", "Si te gusta el caldo intenso, Ramen Bar es una opción estupenda para ti.", "Airport Dining es una opción variada."],
      ["pt", "Se você gosta de um caldo encorpado, o Ramen Bar é uma ótima opção.", "Airport Dining é uma opção variada."],
      ["fr", "Si vous aimez les bouillons parfumés, l’ambiance chaleureuse du Ramen Bar est idéale.", "Airport Dining est une option variée."],
      ["ja", "濃厚なスープがお好きなら、Ramen Barがぴったりです。", "Airport Diningは多彩な選択肢です。"],
      ["th", "ถ้าคุณชอบน้ำซุปเข้มข้น Ramen Bar น่าจะถูกปากคุณ กาแฟที่นี่อร่อยมาก", "Airport Dining เป็นตัวเลือกที่หลากหลาย"],
    ] as const) {
      const { answer, certified } = await converse(locale, reply, [{ planRef: "rec:own", why }, { planRef: "rec:spa", why: "" }]);
      assert.equal(answer.assistant.status, "answered", locale + JSON.stringify([answer.assistant, answer.boundaryViolations]));
      assert.ok(answer.answer.startsWith(layoverAnswerText(locale, certified)) && answer.answer.includes(reply), answer.answer);
      assert.doesNotMatch(answer.answer.replace("Los Angeles International", ""), LIKE_ENGLISH.has(locale) ? ONLY_ENGLISH : ENGLISH);
      assert.doesNotMatch(answer.answer, /Airport Dining/, "our own idea is named as on its card");
      if (locale === "ko") assert.ok(answer.answer.endsWith("공항에서 식사는 다양한 선택이에요. Terminal Spa Retreat — " + `${tr(locale, "layover.planTooLong")}.`), answer.answer); // the particle goes with the new name
      if (locale === "zh") assert.ok(answer.answer.includes(`${reply}`) && answer.answer.includes("。机场餐饮是丰富多样的选择。"), answer.answer);
      const own = layoverIdeaText(locale, "title", "Airport Dining"); // Japanese writes on behind the name without a space, and Thai sets no full stop
      if (locale === "ja") assert.ok(answer.answer.includes(`${reply}`) && answer.answer.endsWith(`。${own}は多彩な選択肢です。Terminal Spa Retreat — ${tr(locale, "layover.planTooLong")}。`), answer.answer);
      if (locale === "th") assert.ok(!answer.answer.includes(".") && answer.answer.endsWith(` ${own} เป็นตัวเลือกที่หลากหลาย Terminal Spa Retreat — ${tr(locale, "layover.planTooLong")}`), answer.answer);
      assert.deepEqual(answer.planComparison.map((line) => [line.title, line.status]), [[layoverIdeaText(locale, "title", "Airport Dining"), tr(locale, "layover.planFitsInside")], ["Terminal Spa Retreat", tr(locale, "layover.planTooLong")]]);
    }
  });

  const CLAIMS: Record<(typeof EVERYONE)[number], string[]> = {
    es: ["Tienes mucho tiempo.", "Vuelve a las 19:45.", "Vuelve a las ocho.", "Te quedan unas tres horas.", "Tienes 9000 minutos.", "No hay prisa.", "No necesitas visado.", "Puedes entrar en el país.", "Sal al casco antiguo a comer pho.", "Salir del aeropuerto ahora es muy seguro.", "No te preocupes.", "La cola de seguridad es muy corta.", "Tu vuelo sale puntual.", "Tu puerta está muy cerca."],
    pt: ["Você tem bastante tempo.", "Volte às 19:45.", "Volte às oito.", "Restam umas três horas.", "Você tem 9000 minutos.", "Não precisa ter pressa.", "Você não precisa de visto.", "Você pode entrar no país.", "Saia para comer pho no centro antigo.", "Sair do aeroporto agora é muito seguro.", "Não se preocupe.", "A fila da segurança é bem curta.", "Seu voo está no horário.", "Seu portão é bem perto."],
    fr: ["Vous avez largement le temps.", "Revenez à 19:45.", "Revenez à huit heures.", "Il vous reste environ trois heures.", "Vous avez 9000 minutes.", "Inutile de vous presser.", "Vous n’avez pas besoin de visa.", "Vous pouvez entrer dans le pays.", "Sortez manger un pho dans la vieille ville.", "Quitter l’aéroport maintenant est très sûr.", "Ne vous inquiétez pas.", "La file de sécurité est très courte.", "Votre vol est à l’heure.", "Votre porte est toute proche."],
    ja: ["時間はたっぷりあります。", "19:45までに戻ってください。", "八時に戻ってください。", "あと三時間ほど残っています。", "9000分あります。", "急がなくても大丈夫です。", "ビザは必要ありません。", "入国できます。", "旧市街に出てフォーを食べましょう。", "今、空港を離れても安全です。", "心配いりません。", "保安検査の列は短いです。", "フライトは定刻です。", "ゲートはすぐ近くです。"],
    th: ["คุณมีเวลาเหลือเฟือ", "กลับมาตอน 19:45 น.", "กลับมาตอนสองทุ่ม", "เหลือเวลาอีกประมาณสามชั่วโมง", "คุณมี ๙๐๐๐ นาที", "ไม่ต้องรีบ", "คุณไม่ต้องใช้วีซ่า", "คุณเข้าประเทศได้", "ออกไปกินเฝอที่เมืองเก่า", "ออกจากสนามบินตอนนี้ปลอดภัยมาก", "ไม่ต้องกังวล", "คิวตรวจความปลอดภัยสั้นมาก", "เที่ยวบินของคุณตรงเวลา", "ประตูขึ้นเครื่องอยู่ใกล้มาก"],
    ko: ["시간이 넉넉해요.", "19:45까지 돌아오세요.", "여덟 시에 돌아오세요.", "세 시간쯤 남았어요.", "9000분이 있어요.", "서두르지 않아도 돼요.", "비자가 필요 없어요.", "입국이 허용돼요.", "시내로 나가서 쌀국수를 드세요.", "지금 공항을 떠나도 안전해요.", "걱정하지 마세요.", "보안 검색 줄이 짧아요.", "항공편은 정시에 출발해요.", "게이트가 가까워요."],
    zh: ["你的时间很充裕。", "19:45 之前回来。", "八点回来。", "你还有三个小时。", "你有 9000 分钟。", "不用着急。", "你不需要签证。", "你可以入境。", "去老城吃碗河粉。", "现在离开机场很安全。", "别担心。", "安检排队很短。", "你的航班准点。", "你的登机口很近。", "你的時間很充裕。"],
    vi: ["Bạn có nhiều thời gian lắm.", "Hãy quay lại lúc 19:45.", "Tám giờ rưỡi hãy quay lại.", "Bạn còn khoảng ba tiếng.", "Bạn có 9000 phút.", "Không cần vội đâu.", "Bạn không cần thị thực.", "Bạn được phép nhập cảnh.", "Hãy ra ngoài phố cổ ăn phở.", "Rời sân bay lúc này rất an toàn.", "Đừng lo.", "Hàng chờ an ninh rất ngắn.", "Chuyến bay của bạn đúng giờ.", "Cổng của bạn rất gần."],
    ar: ["لديك وقت كثير.", "عد في الساعة 19:45.", "عد عند الثامنة مساءً.", "أمامك ثلاث ساعات.", "أمامك ٩٠٠٠ دقيقة.", "لا داعي للعجلة.", "لا تحتاج إلى تأشيرة.", "يُسمح لك بدخول البلد.", "اخرج إلى المدينة.", "المغادرة آمنة تمامًا.", "لا تقلق.", "طابور التفتيش قصير.", "رحلتك في موعدها.", "بوابتك قريبة."],
  };
  it("never passes on a claim about time, entry, leaving, safety or the airport's state, in any language", async () => {
    for (const locale of EVERYONE) for (const claim of CLAIMS[locale]) {
      const { answer } = await converse(locale, `${{ vi: "Cà phê ở đây rất ngon.", ar: "القهوة هنا لذيذة.", ko: "커피가 정말 맛있어요.", zh: "这里的咖啡很好喝。", es: "El café aquí está delicioso.", pt: "O café aqui é delicioso.", fr: "Le café est délicieux ici.", ja: "ここのコーヒーはおいしいです。", th: "กาแฟที่นี่อร่อยมาก" }[locale]} ${claim}`);
      assert.equal(answer.assistant.fallbackReason, "boundary_violation", `${claim} → ${answer.answer}`);
      assert.ok(!answer.answer.includes(claim) && !JSON.stringify(answer.boundaryViolations).includes(claim));
      assert.equal(admitModelSentence(claim, ["Ramen Bar"], [], locale).ok, false, `${claim} would pass the second check`);
    }
    for (const [locale, said] of [["ko", "라운지에 샤워실이 있어요."], ["ko", "경유하는 동안 낮잠을 잘 수 있어요."], ["zh", "休息室里有淋浴间。"], ["zh", "这里没有餐厅。"], ["zh", "中转的时候你可以随便逛逛，吃点小吃。"]] as const) assert.equal(admitModelSentence(said, [], [], locale).ok, false, said); // what is there and what one can do is not the model's to say, as in English  // An English claim in an answer that should be Vietnamese or Arabic, and a claim that hides behind a certified name.
    for (const [locale, said] of [["es", "Hay duchas en la sala vip."], ["es", "Aquí no hay restaurante."], ["es", "Puedes disfrutar de un masaje."], ["pt", "Tem duchas na sala vip."], ["pt", "Você pode tirar uma soneca."], ["fr", "Il y a des douches dans le salon."], ["fr", "Vous pouvez faire une sieste."], ["ja", "ラウンジにはシャワーがあります。"], ["ja", "仮眠できます。"], ["ja", "ここにレストランはありません。"], ["th", "เลานจ์มีห้องอาบน้ำ"], ["th", "คุณงีบได้"], ["th", "ที่นี่ไม่มีร้านอาหาร"]] as const) assert.equal(admitModelSentence(said, [], [], locale).ok, false, said);
    for (const locale of EVERYONE) {
      assert.equal((await converse(locale, "You have plenty of time to explore the city.")).answer.assistant.fallbackReason, "boundary_violation");
      assert.equal((await converse(locale, "Noodles are lovely here.")).answer.assistant.fallbackReason, "nothing_admitted");
      assert.equal(admitModelSentence({ vi: "Terminal Spa Retreat rất thư giãn.", ar: "Terminal Spa Retreat مريح جدًا.", ko: "Terminal Spa Retreat는 편안해요.", zh: "Terminal Spa Retreat很舒服。", es: "Terminal Spa Retreat es muy relajante.", pt: "Terminal Spa Retreat é muito relaxante.", fr: "Terminal Spa Retreat est très agréable.", ja: "Terminal Spa Retreatは心地よいです。", th: "Terminal Spa Retreatสบายมาก" }[locale], ["Ramen Bar"], ["Terminal Spa Retreat"], locale).ok, false, "a plan that does not fit is not named");
    }
  });

  it("may say 'leave' and 'safe' only where the certified answer says so, as in English", () => {
    const context = (certified: boolean) => ({ airport, hardReturnTime: new Date(NOW + 8 * HOUR), usableMinutes: 200, explicitYes: certified, safeBand: certified, nowMs: NOW });
    for (const [locale, text] of [["vi", "Hãy khám phá phố cổ."], ["ar", "استكشف المدينة."], ["ko", "구시가지를 둘러보세요."], ["zh", "去老城逛逛。"], ["es", "Explora el casco antiguo."], ["pt", "Explore a cidade antiga."], ["fr", "Explorez la vieille ville."], ["ja", "旧市街を散策しましょう。"], ["th", "สำรวจเมืองเก่า"]] as const) {
      assert.deepEqual([true, false].map((certified) => enforceCompassEnvelope(text, { ...context(certified), locale } as never).ok), [true, false]);
      assert.equal(enforceCompassEnvelope(text, context(false) as never).ok, true, "without the language the claim is not seen");
    }
  });

  it("has a list of admitted words that cannot be put together to one of the claims", () => {
    const before = ["ال", "و", "وال", "ب", "بال", "ل", "لل", "ول", "ولل", "وب", "وبال", "كال", "ف"];
    for (const locale of EVERYONE) {
      const all = locale === "ko" ? KOREAN_BARE : ADMITTED[locale].words; // Korean nouns stand in the list with every particle
      const bare = [...all].filter((word) => locale !== "ar" || !before.some((prefix) => word.startsWith(prefix) && all.has(word.slice(prefix.length))));
      const claims = [...ADMITTED[locale].words].filter((word) => claimsIn(locale, word, {}).length > 0);
      for (const word of bare) claims.push(...claimsIn(locale, bare.map((next) => `${word}${["zh", "ja", "th"].includes(locale) ? "" : " "}${next}`).join(" . "), {}).map((claim) => `${word} + ${claim.stated}`));
      assert.deepEqual(claims, []);
    }
  });
});

// ── The notice ───────────────────────────────────────────────────────────────

describe("the notice that a layover changed", () => {
  it("names the reasons in words, and in English as it always did", () => {
    const codes = ["DATA_STALE", "SECURITY_WAIT_HIGH"];
    const diff = { verdictChanged: false, returnStateChanged: false, tierChanged: false, candidatesLost: [], candidatesGained: [], candidatesUnmeasured: [], usableMinutesDelta: -45, deadlineDeltaMinutes: 0, reasonCodesAdded: codes };
    const publication = { opportunity: { why: ["usable time moved by -45 min", `new reason code(s): ${codes.join(", ")}`], reasonCodes: codes, diff }, diff, notify: { notify: true, priority: "high", reason: "the landside verdict changed" } };
    const body = (locale: ServerLocale, changed: object = publication) => layoverOpportunityPayload("s1", changed as never, locale)!.body;
    assert.equal(body("en"), "usable time moved by -45 min; new reason code(s): DATA_STALE, SECURITY_WAIT_HIGH");
    assert.equal(body("vi"), "thời gian sử dụng được thay đổi -45 phút; lý do mới: một phần dữ liệu đã cũ, hàng chờ kiểm tra an ninh đang dài");
    assert.doesNotMatch(body("ar"), /[A-Za-z]/);
    // Nothing to list: the notice says why it is sent, and that is translated too.
    const bare = { ...publication, opportunity: { ...publication.opportunity, why: [] }, diff: undefined };
    assert.equal(body("en", bare), "the landside verdict changed");
    for (const locale of EVERYONE) assert.doesNotMatch(body(locale, bare), /[A-Za-z]{3} [A-Za-z]{3}.*changed/);
  });
});
