/**
 * Texts the server composes into its answers, in the language of the person who asked.
 *
 * Each area is asked twice in one process, by readers of different languages, against the same data and the
 * same caches. What must hold: everybody gets their own language, and a kept answer never carries the
 * language of whoever caused it to be built.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import express, { type Router } from "express";
import pino from "pino";
import { en } from "../i18n/catalogs/en/index.js";
import { vi } from "../i18n/catalogs/vi/index.js";
import { ar } from "../i18n/catalogs/ar/index.js";
import { varyJsonByLanguage } from "../i18n/vary.js";
import { SERVER_LOCALES, tr, type Catalog, type PluralEntry, type ServerLocale } from "../i18n/index.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestOpenAI } from "../lib/openai.js";
import { storedText } from "../i18n/stored.js";
import { keptSentences } from "./helpers/keptSentences.js";

const READER = "a1a1a1a1-aaaa-4aaa-8aaa-000000000001";
const OTHER = "b2b2b2b2-bbbb-4bbb-8bbb-000000000002";
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

const quiet = pino({ level: process.env.SHOW_LOGS ? "debug" : "silent" });

type Row = Record<string, any>;

/**
 * Tables in memory with the filters the routes use; a filter this does not know keeps every row. Writes land in
 * `tables`, so a later read sees them.
 */
function memoryDb(tables: Record<string, Row[]>, userId = READER) {
  const rowsOf = (table: string) => (tables[table] ??= []);
  const query = (table: string) => {
    let rows = rowsOf(table).slice();
    let written: Row[] | null = null;
    const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return q; };
    const write = (payload: Row | Row[]) => {
      written = ([] as Row[]).concat(payload).map((row) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...row }));
      rowsOf(table).push(...written);
      return q;
    };
    const one = async () => ({ data: (written ?? rows)[0] ?? null, error: null });
    const known: Record<string, unknown> = {
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return q; },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v), neq: (c: string, v: unknown) => keep((r) => r[c] !== v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])), is: (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v),
      gt: (c: string, v: any) => keep((r) => r[c] > v), gte: (c: string, v: any) => keep((r) => r[c] >= v),
      lt: (c: string, v: any) => keep((r) => r[c] < v), lte: (c: string, v: any) => keep((r) => r[c] <= v),
      ilike: (c: string, v: string) => keep((r) => String(r[c] ?? "").toLowerCase().includes(v.replace(/%/g, "").toLowerCase())),
      insert: write, upsert: write,
      update: (payload: Row) => { rows.forEach((r) => Object.assign(r, payload)); return q; },
      maybeSingle: one, single: one,
      then: (done: any, failed: any) => Promise.resolve({ data: written ?? rows, error: null, count: (written ?? rows).length }).then(done, failed),
    };
    const q: any = new Proxy(known, { get: (target, name: string) => target[name] ?? (() => q) });
    return q;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
    from: query,
    rpc: async () => ({ data: null, error: null }),
  };
}

/** Outside services answer from here for the length of one test; anything else outside this machine is refused. */
function outside(answers: Record<string, unknown>): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    const target = String(url?.url ?? url);
    if (target.startsWith("http://127.0.0.1")) return real(url, init);
    const known = Object.keys(answers).find((part) => target.includes(part));
    if (!known) throw new Error(`no network in tests: ${target}`);
    return new Response(JSON.stringify(answers[known]), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}

/** The app of one area. Everybody who asks shares its process, its module state and its database. */
async function serving(router: Router, tables: Record<string, Row[]>, under = "/api") {
  const db = memoryDb(tables);
  _setTestClient(db as never, true);
  _setTestServiceClient(db as never);
  const app = express().use(express.json()).use(varyJsonByLanguage);
  app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = quiet; next(); });
  app.use(under || "/", router);
  const server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}${under}`;
  return {
    async ask(locale: ServerLocale, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
      const response = await fetch(base + path, {
        method: init.method ?? "GET",
        headers: { authorization: "Bearer test", "accept-language": locale, "content-type": "application/json", ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const text = await response.text();
      const events = () => text.split("\n\n").filter(Boolean).map((event) => JSON.parse(event.replace(/^data: /, "")));
      return { status: response.status, headers: response.headers, body: !text ? null : text.startsWith("data: ") ? events() : JSON.parse(text) };
    },
    close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

const forms = (entry: string | PluralEntry): string[] => (typeof entry === "string" ? [entry] : Object.values(entry));
const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].filter((name) => name !== "count").sort();

describe("language files", () => {
  const source = en as unknown as Catalog;

  it("say in every language what they say in English, with the same values in it", () => {
    const gaps: string[] = [];
    for (const [language, catalog] of Object.entries({ vi, ar } as unknown as Record<string, Catalog>)) {
      const needed = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
      for (const [namespace, texts] of Object.entries(source)) for (const [key, english] of Object.entries(texts!)) {
        const name = `${language} ${namespace}.${key}`;
        const translated = catalog[namespace]?.[key];
        if (!translated) { gaps.push(`${name}: missing`); continue; }
        if (typeof english !== "string") for (const form of needed) {
          if (!(translated as PluralEntry)[form]) gaps.push(`${name}: no form '${form}'`);
        }
        const wanted = [...new Set(forms(english).flatMap(placeholders))].sort();
        for (const text of forms(translated)) {
          // With nothing to count a sentence can leave out the rest: "You have no news".
          if (typeof translated !== "string" && text === translated.zero && placeholders(text).every((value) => wanted.includes(value!))) continue;
          if (placeholders(text).join() !== wanted.join()) gaps.push(`${name}: values ${placeholders(text)} instead of ${wanted}`);
          if (text !== text.normalize("NFC")) gaps.push(`${name}: not composed characters`);
        }
      }
      for (const [namespace, texts] of Object.entries(catalog)) for (const key of Object.keys(texts!)) {
        if (!source[namespace]?.[key]) gaps.push(`${language} ${namespace}.${key}: not in English`);
      }
    }
    assert.deepEqual(gaps, []);
  });
});

describe("English texts that are kept and translated when they are read", () => {
  // Per namespace, where such texts are written. The exceptions carry a phrase in place of a value; "examples" has them whole.
  const kept: Record<string, { from: [file: string, fields: string[]][]; except?: RegExp; examples?: string[]; also?: string }> = {
    compassFactor: { from: [
      ["src/compass/CompassRecommendationEngine.ts", ["label", "detail", "OPEN_NOW_FACTOR_LABEL"]],
      ["src/compass/CompassScoringEngine.ts", ["label"]], ["src/compass/CompassGraphEngine.ts", ["label"]],
    ] },
    liveReading: { from: [["src/compass/CompassLiveConstraints.ts", ["reason", "text", "waitPhrase", "describeLiveClaimValue", "describeLiveIntelSource"]]],
      except: /^7: /, examples: ["Portava prediction: likely still 10–20 min line at arrival (~25 min away)", "Portava prediction: may have changed by arrival (~25 min away)", "Traveler report — unverified · several recent traveler reports"] },
    sense: { from: [["src/compass/CompassSenseEngine.ts", ["title", "body", "makeConfidence:1"]], ["src/compass/CompassLiveEngine.ts", ["title", "body", "makeConfidence:1"]]],
      except: /^7 starts at 7\.$|^7 is now 7\.$|for 7 —/, examples: ["Jazz night starts at 18:00 UTC.", "Coffee is now cancelled.", "Coffee is now confirmed.", "Nothing on your plan for the rest of today — want ideas nearby?", "Nothing on your plan for about 3 hours — want ideas nearby?"] },
    heartbeat: { from: [["src/compass/CompassAutopilotEngine.ts", ["reason", "label", "detail"]]],
      except: /could not be|issue key|no live source|gone already|no longer holds| 7\.$|starts 7 /, examples: ['"Museum" (10:00–11:30) overlaps "Lunch" at 11:00.', '"Museum" ends 11:30, "Lunch" starts 11:35 — only 5 min gap but getting there takes about 25 min.', "Museum: item no longer exists", "Museum: item is Fixed — never auto-moved", "Museum: not permitted by your autopilot settings"] },
    remembers: { from: [
      ["src/compass/PassportRemembersService.ts", ["label", "title", "detail", "note", "correctNote", "inferredNote", "labelForMemoryType", "push:1", "GROUP_LABELS", "GROUP_DESCRIPTIONS", "notes"]],
      ["src/compass/MemoryRecapsService.ts", ["notes", "INERT_NOTES", "RECAP_NOTES", "SECTION_LABELS", "UNAVAILABLE_NOTE", "windowLabel"]],
    ], except: /^Stamp 7$/, examples: ["Visited Hue", "Visited Hue (has returned)", "Interested in food", "Travel style: solo", "Saved Bia Hoi in Hanoi", "Follows Linh", "Often chooses food", "Went out on a live suggestion; it was worse than expected"] },
    compass: { from: [["src/routes/compassHome.ts", ["headline"]]] },
    weather: { from: [["src/lib/weatherCache.ts", ["wmoSummary"]]] },
    confidence: { from: [["src/lib/liveIntelligence.ts", ["CANT_VERIFY_NOTE"]], ["src/compass/CompassLiveSearch.ts", ["UNMATCHED_NOTE", "CONFIRMED_NOTE", "EVENT_NOTE"]]] },
    memoryClaim: { from: [["src/compass/MemoryCompassTools.ts", ["claimOf", "subjectOf"]]],
      except: /\. 7$/, examples: ['Recorded: "Sunset" — on 2026-03-02. No place is recorded.', 'Recorded: "Sunset". No date is recorded. Its place is not shared with this user.'] },
    brief: { from: [
      ["src/lib/dailyBriefEngine.ts", ["label", "prompt", "buildSummaryText"]], ["src/routes/dailyBrief.ts", ["reason", "estimatedTime"]], ["src/lib/weatherCache.ts", ["buildBriefSummary"]],
    ], except: /\D7[.?]?$|day7|today7|event7|destinations7|time7/, examples: [
      "Your day in Hue is open — Telegraph has suggestions ready. You also have 2 unplanned days ahead. You have Dinner at Mai's at 18:00 at Hang Be — plan around it.", "Your day is open — add something to your plan.",
      "1 plan item today in Hue with 2 free windows.", "3 plan items today — looking full.", "2 plan items today in Hue.", "Something in your plan may be today, but its time zone is not known.", "Today is unplanned — let Telegraph help.",
      "Perfect weather for it (Sunny skies throughout with highs around 31°C)", "Live Music event at Opera House on 2026-03-02", "Live Music event on 2026-03-02", "Get inspired by destinations (like Hue or Hanoi) you've loved", "Get inspired by destinations you've loved",
      "What should I do during my free time in Hue?", "Help me plan today", "Find dinner options near Hang Be before my Coffee meetup", "Find lunch options before my Coffee meetup in Hue",
    ] },
    command: { from: [
      ["src/routes/telegraphCommands.ts", ["summary", "title", "reason", "estimatedTime", "label", "message", "findFoodSummary", "mealVenueLabel", "mealEstimate", "mealCap"]], ["src/lib/venuesService.ts", ["formatDistance"]],
    ], except: /spot7|options7|meetup7|ready7/, examples: [
      "Dinner options near Hang Be at 7:30 PM, before your meetup. Tap to add one to your plan.", "Lunch options in Hue, before your meetup. Tap to add one to your plan.", "Dinner spot near Hang Be", "Local café or bistro in Hue",
      "Good option before your meetup at 7:30 PM", "Something light and fast so you're ready", "— easy to reach before your meetup",
    ] },
    chat: { from: [
      ["src/lib/calls/callStateMachine.ts", ["callHistoryLine", "groupCallEndLine"]], ["src/lib/calls/callSignaling.ts", ["body"]],
      ["src/services/telegraph/sharedCardTruth.ts", ["withheldLabel", "textForm", "calledOffText"]], ["src/services/telegraph/structuredSchemas.ts", ["UNKNOWN_SCHEMA_FALLBACK", "SAFETY_FALLBACK_BY_CLASS"]],
      ["src/routes/rentABuddy.ts", ["emitBookingMilestone:4"]], ["src/lib/rentBuddyEndingNotices.ts", ["text"]],
      ["src/services/contentTranslation.ts", ["translationLabel"]], ["src/services/messageTranslation.ts", ["translationLabel"]],
    ], except: /^7( ended)? ?|^Missed 7$/, examples: ["Missed crew call", "Video call · 12 min", "Voice call ended", "Crew Call ended · 38 min · 1 participant", "2 extra hours added — new total: 6h", "1.5 extra hours added — new total: 5.5h"] },
    chatSuggestion: { from: [["src/services/telegraphChatSuggestions.ts", ["buildPrimaryCard", "buildSecondaryCard", "title", "reason", "time_context", "dest"]]] },
    nextStep: { from: [["src/services/telegraph/coordinationStages.ts", ["projectNextStep"]]], examples: ["Overdue: tickets", "Decide: where to eat", "Meet at Gate 3", "Leave for Citadel", "Lunch is under way", "Head back and let people know you're home"] },
    readiness: { from: [["src/domain/trips/services/tripReadiness.ts", ["title", "detail", "because", "unreadableSourceSentence"]]], except: /^This trip's 7 could/, examples: [
      "This trip's plan items could not be read — so we cannot tell whether a stay is booked.", "This trip's reservations could not be read — so we cannot tell whether travel is booked.", "Spent 120.5 of 100 USD.",
    ] },
    budget: { from: [["src/domain/trips/services/tripBudgetIntel.ts", ["note", "push:0", "ESTIMATE_DISCLAIMER"]], ["src/lib/fx.ts", ["FX_DISCLAIMER"]]] },
    route: { from: [["src/services/routeOptimizer.ts", ["push:0", "styleLabels", "parts", "intentLabels"]]], except: /^Note: 7$|^Leg is over/, examples: ["This food-first route visits 1 stop over ~2.4 km.", "Stop \"Citadel\" has invalid or missing coordinates and was skipped"] },
    trust: { from: [
      ["src/services/trust/TrustPrivacyGuard.ts", ["LEVEL_LABELS", "CATEGORY_LABELS"]], ["src/lib/trustScore.ts", ["CATEGORY_META"]], ["src/services/trust/TrustRecoveryService.ts", ["STEP_TEMPLATES"]],
      ["src/services/passport/PassportProjectionService.ts", ["presentationWord", "wordForBasis", "row:1", "domain", "buildCredentials", "push:0"]], ["src/services/passport/PassportReputationService.ts", ["label", "levelLabel"]],
    ], examples: ["Knows Da Nang well", "1 trip", "2 accepted reports"] },
    passport: { from: [["src/services/passport/PassportProjectionService.ts", ["labels"]], ["src/services/passport/SharedContextService.ts", ["label", "summaryLabel"]], ["src/services/passport/PassportJourneyService.ts", ["durationLabel"]]], examples: ["Traveling · Hue", "At Event · Hue", "1 mutual follow", "2 mutual follows", "1 shared city", "2 shared cities", "1 trip together", "1 Shared Moment"] },
    dna: { from: [["src/services/passport/PassportTravelIdentityService.ts", ["label", "low", "high", "value", "evidence", "description", "push:0"]]],
      except: /^Group style: 7$|^Profile [a-z ]+: 7$/, examples: ["Group style: solo, small_group", "Profile spend style: mid-range", "Travel pace: Relaxed (first reading)", "2025: not enough activity for this trait", "2025: no supporting activity for this reading"] },
    yearbook: { from: [["src/services/passport/PassportYearbookService.ts", ["headline", "evidence", "push:0", "emptyMessage", "EMPTY_MESSAGE", "note:2", "listEvidence"]]],
      also: "dna", except: /^(Trip|Memory|Stamp) "7"$|:7$|^7: |^7 (stamped|recorded)$|for 7\.$/, examples: [
        "Nothing recorded for 2024.", "1 country", "3 countries", "5 cities", "2 memories", "1 stamp", "4 days", "1 memory recorded", "2 new countries stamped", 'Hue — Trip "Summer"', 'Hue — Memory "untitled"', 'Hue — Stamp "First Trip"',
        'Japan — first stamp "First Trip" (2025-03-02)', 'Japan — first stamp "First Trip"', 'Stamp #5: "First Trip" (2025-03-02)', "Travelled with Linh, a fellow traveller", "+3 more not listed",
      ] },
  };

  it("are all found again: no sentence is written that the language files do not have", () => {
    const lost: string[] = [];
    for (const [namespace, { from, except, examples = [], also = namespace }] of Object.entries(kept)) {
      const written = from.flatMap(([file, fields]) => {
        const sentences = keptSentences(file, fields);
        assert.ok(sentences.length > 0, `nothing found in ${file}`);
        return sentences;
      });
      const isCode = (written: string) => /^[a-z\d_]+$|^[A-Z\d_]+$/.test(written);
      for (const text of [...written.filter((sentence) => !except?.test(sentence) && !isCode(sentence)), ...examples]) {
        for (const locale of ["vi", "ar"] as const) if (storedText(locale, namespace, text) === text && storedText(locale, also, text) === text) lost.push(`${locale} ${namespace}: ${text}`);
      }
    }
    assert.deepEqual(lost, []);
  });

  it("come back as the same message with the same values, whichever message it is", () => {
    const sample = (name: string, n: number) => (name === "time" ? `10:3${n}` : name === "hours" ? `${n}.5` : name === "year" ? `202${n}` : `${n}`);
    const wrong: string[] = [];
    for (const namespace of Object.keys(kept)) for (const [key, entry] of Object.entries((en as unknown as Catalog)[namespace]!)) {
      for (const count of typeof entry === "string" ? [undefined] : [1, 4]) {
        const params = { ...Object.fromEntries(forms(entry).flatMap(placeholders).map((name, i) => [name, sample(name, i + 2)])), ...(count === undefined ? {} : { count }) };
        const name = `${namespace}.${key}` as Parameters<typeof tr>[1];
        const english = tr("en", name, params);
        // A message that is one of the values of another one, or says the same, may be read as that one.
        const [read, wanted] = [storedText("vi", namespace, english), tr("vi", name, params)];
        if (read !== wanted && !Object.keys((en as unknown as Catalog)[namespace]!).some((other) => other !== key && tr("vi", `${namespace}.${other}` as typeof name, params) === read)) {
          wrong.push(`${name}: "${english}" was read as "${read}"`);
        }
      }
    }
    assert.deepEqual(wrong, []);
  });

  it("stay as they are when somebody else wrote them, and in English", () => {
    assert.equal(storedText("vi", "sense", "Dinner with Linh"), "Dinner with Linh");
    assert.equal(storedText("en", "sense", "Next up on your plan"), "Next up on your plan");
  });
});

describe("answers a cache may keep", () => {
  it("are marked as one per language, also when a route sets the header itself; files are not", async () => {
    const router = express.Router()
      .get("/plain", (_req, res) => { res.json({}); })
      .get("/own", (_req, res) => { res.setHeader("Vary", "Authorization"); res.json({}); })
      .get("/file", (_req, res) => { res.type("png").send(Buffer.from("x")); });
    const server = createServer(express().use(varyJsonByLanguage).use(router));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const varies = await Promise.all(["/plain", "/own", "/file"].map(async (path) => (await fetch(base + path)).headers.get("vary")));
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    assert.deepEqual(varies, ["Accept-Language", "Authorization, Accept-Language", null]);
  });

  it("includes every JSON answer of the real app", async () => {
    const { default: app } = await import("../app.js");
    const server = createServer(app);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const answer = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/healthz`);
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    assert.match(answer.headers.get("vary") ?? "", /Accept-Language/);
  });
});

describe("the live rail of the home screen", () => {
  let area: Awaited<ReturnType<typeof serving>>;
  before(async () => {
    const { default: router } = await import("../routes/pulse.js");
    area = await serving(router, {
      events: [{ id: "e1", title: "Rooftop night", host_id: READER, state: "open", city: "Hanoi", starts_at: inHours(0.5), ends_at: inHours(3), going_count: 2, max_attendees: 2, visibility: "public" }],
      trips: [{ id: "t1", title: "Vietnam", owner_id: READER, status: "upcoming", destination_city: "Hue", start_date: inHours(48).slice(0, 10), end_date: inHours(96).slice(0, 10) }],
      trip_join_requests: [1, 2, 3].map((n) => ({ id: `r${n}`, trip_id: "t1", user_id: OTHER, status: "pending", created_at: inHours(-n) })),
    });
  });
  after(() => area.close());

  const card = async (locale: ServerLocale, type: string) =>
    (await area.ask(locale, "/pulse/live?context=myPlans")).body.items.find((item: Row) => item.item_type === type);

  it("is in each reader's language, with the event's own title untouched", async () => {
    for (const locale of ["vi", "ar", "en", "vi"] as const) {
      const event = await card(locale, "event");
      assert.equal(event.title, "Rooftop night");
      assert.equal(event.subtitle, tr(locale, "pulse.hostedIn", { city: "Hanoi" }));
      assert.deepEqual(event.reason_labels, [tr(locale, "pulse.yourEvent"), tr(locale, "pulse.full")]);
      assert.equal(event.primary_action.label, tr(locale, "pulse.manage"));
      assert.equal(event.status_text, tr(locale, "pulse.startingSoon"));
      assert.equal(event.status_label, "Starting Soon", "the app compares this one");
    }
    assert.equal((await card("vi", "event")).status_text, "Sắp bắt đầu");
  });

  it("counts the way each language does", async () => {
    const subtitles = await Promise.all((["en", "vi", "ar"] as const).map(async (locale) => (await card(locale, "trip_request")).subtitle));
    assert.deepEqual(subtitles, ["3 requests pending", "3 yêu cầu đang chờ", "3 طلبات معلّقة"]);
  });
});

describe("people you may know", () => {
  it("get their reasons in the reader's language, with codes for the icons", async () => {
    const { default: router } = await import("../routes/follows.js");
    const area = await serving(router, {
      profiles: [{ id: READER, handle: "me" }, { id: OTHER, handle: "linh", name: "Linh", is_private: false, account_status: "active" }],
      user_follows: [{ follower_id: OTHER, following_id: READER }],
      trips: [
        { id: "mine", owner_id: READER, destination_city: "Hue", destination_country: "Vietnam", end_date: inHours(240).slice(0, 10) },
        { id: "theirs", owner_id: OTHER, destination_city: "Hue", destination_country: "Vietnam", end_date: inHours(240).slice(0, 10) },
      ],
    });
    const person = async (locale: ServerLocale) => (await area.ask(locale, "/users/suggestions")).body.users[0];
    const [vietnamese, english] = [await person("vi"), await person("en")];
    await area.close();
    assert.equal(vietnamese.reason, "Theo dõi bạn · Cùng đến Hue");
    assert.equal(english.reason, "Follows you · Both going to Hue");
    assert.deepEqual(vietnamese.reasonSignals, ["follows_you", "shared_destination"]);
  });
});

describe("discovery", () => {
  it("keeps one list per city for everybody and puts each reader's words beside it", async () => {
    const restore = outside({ "overpass-api.de": { elements: [{ type: "node", id: 1, lat: 21.03, lon: 105.85, tags: { name: "Bún Chả Hương Liên", amenity: "fast_food", outdoor_seating: "yes" } }] } });
    const { default: router } = await import("../routes/discovery.js");
    const area = await serving(router, {});
    const place = async (locale: ServerLocale) => {
      const { body } = await area.ask(locale, "/discovery?destination=Hanoi&lat=21.03&lng=105.85&category=food");
      return { cached: body.cached, ...body.places[0] };
    };
    const [first, arabic, english] = [await place("vi"), await place("ar"), await place("en")];
    await area.close();
    restore();
    assert.deepEqual([first.cached, arabic.cached, english.cached], [false, true, true], "the later two read what the first one stored");
    assert.deepEqual(first.words, { "fast food": "Đồ ăn nhanh", food: "Ẩm thực", "outdoor seating": "Chỗ ngồi ngoài trời" });
    assert.equal(arabic.words["fast food"], "وجبات سريعة");
    assert.equal(english.words, undefined);
    for (const served of [first, arabic, english]) assert.deepEqual([served.name, served.type, served.tags], ["Bún Chả Hương Liên", "fast food", ["fast food", "outdoor seating"]]);
  });

  it("leaves the kept place and search result as they are for the next reader", async () => {
    const { placeForReader, searchResultForReader } = await import("../lib/placeWords.js");
    // Frozen: writing a translation into them would throw.
    const place = Object.freeze({ name: "Bia Hơi", type: "bar", category: "nightlife", tags: Object.freeze(["pub"]) as string[], accuracyStatus: "rejected", disclaimerText: "This image may not show the actual location." });
    assert.equal(placeForReader("vi", place).disclaimerText, "Ảnh này có thể không phải là địa điểm thật.");
    assert.equal(placeForReader("en", place), place);
    const saved = Object.freeze({ type: "saved", title: "Bia Hơi", subtitle: "bar", matchedReason: "Saved", metadata: Object.freeze({ savedKind: "place" }) });
    const { subtitle, matchedReason } = searchResultForReader("vi", saved);
    assert.deepEqual([subtitle, matchedReason], ["Quán bar", "Đã lưu"]);
  });

  it("finds a stamp, an interest and a language by their own names in the reader's language", async () => {
    const { searchResultForReader } = await import("../lib/placeWords.js");
    const { timeLabelForReader } = await import("../lib/inputAssistance/readerTexts.js");
    const found = (type: string, title: string, subtitle: string | null = null, metadata: unknown = null) => { const { title: own, subtitle: about } = searchResultForReader("vi", { type, title, subtitle, matchedReason: null, metadata }); return [own, about]; };
    assert.deepEqual([
      found("stamps", "Night Owl", "Post from a nightlife venue after midnight", { slug: "night_owl" }), found("interests", "Food"), found("vibes", "Foodie"), found("languages", "Vietnamese"), found("travelers", "Food", "Vietnamese"),
    ], [["Cú đêm", "Đăng bài từ một điểm vui chơi về đêm sau nửa đêm"], ["Ẩm thực", null], ["Mê ẩm thực", null], ["Tiếng Việt", null], ["Food", "Vietnamese"]]);
    assert.deepEqual([timeLabelForReader("vi", "Tonight"), timeLabelForReader("vi", "Nearby (enable location)")], ["Tối nay", "Nearby (enable location)"], "the app compares the second");
  });

  it("names a reason, a trend and a search count in the language it is asked for", async () => {
    const { explainReasons } = await import("../lib/discoveryReasonCodes.js");
    const { explainTrendReading } = await import("../lib/discoveryTrendState.js");
    const { searchResultForReader } = await import("../lib/placeWords.js");
    assert.deepEqual(explainReasons(["history", "open_now"], "vi").map((reason) => reason.text), ["Vì bạn đã lưu những nơi tương tự.", "Đang mở cửa theo giờ niêm yết (ước tính)."]);
    assert.equal(explainTrendReading("trending", "saves", "Tây Hồ", "ar"), "حُفظ أكثر من المعتاد في \u2068Tây Hồ\u2069 في اليومين الأخيرين.");
    const hashtag = { type: "hashtags", title: "#hanoi", subtitle: "12 posts", matchedReason: null, metadata: { usageCount: 12 } };
    assert.equal(searchResultForReader("ar", hashtag).subtitle, "12 منشورًا");
    assert.equal(searchResultForReader("en", hashtag), hashtag);
  });
});

describe("Compass", () => {
  const COMPASS_ON = [{ flag: "COMPASS_ENABLED", enabled: true }];

  it("explains one stored pick to each reader in their own language", async () => {
    const { encodeRecommendationToken } = await import("../compass/CompassExplanationEngine.js");
    const { default: router } = await import("../routes/compass.js");
    const row = (section: string) => ({
      recommendation_id: encodeRecommendationToken({ userId: READER, itemId: "p1", itemType: "suggestion", sectionName: section, explanationKey: `${section}:suggestion` }),
      user_id: READER, explanation_key: `${section}:suggestion`, item_id: "p1", item_type: "suggestion",
    });
    const [reasoned, plain] = [row("for_you"), row("hidden_gems")];
    const factors = [
      { key: "interest_match", label: "Matches your interests", weight: 0.9, detail: "food, culture" },
      { key: "distance", label: "Close to you", weight: 0.8, detail: "under 1 km away" },
      { key: "live_intel:queue.wait", label: "Live: 10–20 min line", weight: 0.7, detail: "Traveler report — unverified · a few recent traveler reports" },
    ];
    const area = await serving(router, { profiles: [{ id: READER, account_status: "active" }], compass_served_recommendations: [{ ...reasoned, ranking_factors: { factors } }, plain] });
    const why = async (locale: ServerLocale, { recommendation_id }: { recommendation_id: string }) => (await area.ask(locale, `/compass/why/${recommendation_id}`)).body;
    const [vietnamese, english, arabic, sectionOnly, unknown] = [
      await why("vi", reasoned), await why("en", reasoned), await why("ar", reasoned), await why("vi", plain), await why("ar", { recommendation_id: "forged" }),
    ];
    await area.close();
    assert.equal(vietnamese.explanation, "Lý do gợi ý: hợp với sở thích của bạn (ẩm thực và văn hóa), gần bạn (cách chưa đến 1 km) và trực tiếp: xếp hàng 10-20 phút (Du khách báo — chưa xác minh · vài du khách vừa báo).");
    assert.deepEqual(vietnamese.factors[2], { key: "live_intel:queue.wait", weight: 0.7, label: "Trực tiếp: xếp hàng 10-20 phút", detail: "Du khách báo — chưa xác minh · vài du khách vừa báo" });
    assert.equal(english.explanation, "Recommended for you: matches your interests (food, culture), close to you (under 1 km away), and live: 10–20 min line (Traveler report — unverified · a few recent traveler reports).");
    assert.deepEqual(english.factors, factors, "the stored reasons were not touched by the reader before");
    assert.match(arabic.explanation, /^سبب الاقتراح: /);
    assert.equal(sectionOnly.explanation, tr("vi", "compassWhy.hidden_gems"));
    assert.equal(unknown.explanation, tr("ar", "compassWhy.notFound"));
  });

  it("leaves no code, no English half and no nameless clock in a reason", async () => {
    const { factorForReader, whyThisForReader } = await import("../compass/readerTexts.js");
    const factor = (label: string, detail?: string, key = "x") => ({ key, label, weight: 1, ...(detail ? { detail } : {}) });
    const plain = (text: string) => text.replace(/[\u2068\u2069]/g, "");
    // A forecast is a moment in UTC, and the reader is told so: 14:30 there is 21:30 in Da Nang.
    const forecast = factor("Expected to fit your quiet intent by 2026-03-03T14:30:00.000Z");
    for (const locale of ["vi", "ar"] as const) assert.match(factorForReader(locale, forecast).label, /14:30 UTC/);
    assert.equal(factorForReader("en", forecast), forecast);
    const live = "Traveler report — unverified; Portava prediction: likely still 10–20 min line at arrival (~12 min away)";
    assert.doesNotMatch(plain(factorForReader("ar", factor("Live: 10–20 min line", live)).detail!).replace("Portava", ""), /[A-Za-z]/);
    assert.equal(factorForReader("ar", factor("Close to you", "a note of the ranker (x)")).detail, undefined);
    assert.deepEqual(["vi", "small_group", "chill"].map((detail, i) => factorForReader("vi", factor("Fits", detail, i ? "social_style" : "language_match")).detail), ["tiếng Việt", "nhóm nhỏ", undefined]);
    assert.equal(whyThisForReader("vi", [factor("Da Nang leans into beaches at this time of year"), factor("Close to you")]), "Lý do gợi ý: Da Nang vào mùa này nổi bật với bãi biển và gần bạn.");
  });

  it("finds the subject of an event in its title", async () => {
    const { eventTitleScore } = await import("../compass/eventTitleWords.js");
    const { default: router } = await import("../routes/compass.js");
    const area = await serving(router, { feature_flags: COMPASS_ON, profiles: [{ id: READER, account_status: "active" }] });
    const suggested = async (locale: ServerLocale, titleDraft: string) =>
      ((await area.ask(locale, "/compass/create-suggestions", { method: "POST", body: { type: "event", titleDraft } })).body.suggestions as Row[]).map((one) => one.category);
    const seen = {
      festival: await suggested("vi", "Trung thu ở Hội An"), dinner: await suggested("vi", "Đi ăn tối ở phố cổ"), wine: await suggested("vi", "Rượu vang và nhạc sống"),
      beach: await suggested("ar", "عشاء على الشاطئ"), hike: await suggested("vi", "Sunrise hike"), nothing: await suggested("ar", "فندق جميل"), english: await suggested("en", "Trung thu ở Hội An"),
    };
    await area.close();
    assert.deepEqual(seen, { festival: ["Culture"], dinner: ["Food & Drinks", "Culture"], wine: ["Food & Drinks", "Music"], beach: ["Beach & Water", "Food & Drinks"], hike: ["Hiking", "Photography"], nothing: [], english: ["Sports"] });
    assert.equal(eventTitleScore("Trung thu", "Sports", ["run"]), 0);
  });

  it("reads nudges and suggested fixes out of their tables for each reader", async () => {
    const { default: sense } = await import("../routes/compassSense.js");
    const { default: autopilot } = await import("../routes/compassAutopilot.js");
    const trip = "c3c3c3c3-cccc-4ccc-8ccc-000000000003";
    const area = await serving(express.Router().use(sense).use(autopilot), {
      feature_flags: COMPASS_ON, profiles: [{ id: READER, account_status: "active" }],
      trips: [{ id: trip, owner_id: READER }], trip_members: [{ trip_id: trip, user_id: READER, role: "owner", status: "accepted" }],
      compass_sense_nudges: [{ id: "n1", user_id: READER, nudge_type: "weather_change", category: "weather", title: "Rain expected in Hue today", body: "Showers with 12 mm forecast — your plans today may need an indoor backup.", confidence: { sourceClass: "verified_live", label: "Verified live", dataNote: "Open-Meteo forecast for today" }, created_at: inHours(-1) }],
      trip_autopilot_proposals: [{ id: "p1", trip_id: trip, user_id: READER, issue_type: "timing_conflict", severity: "attention", status: "pending", created_at: inHours(-1),
        reason: '"Citadel" ends 10:00, "Lunch" starts 10:05 — only 5 min gap but getting there takes about 25 min. Suggest starting "Lunch" 20 min later.' }],
    });
    const nudge = async (locale: ServerLocale) => (await area.ask(locale, "/compass/sense/nudges")).body.nudges[0];
    const fix = async (locale: ServerLocale) => (await area.ask(locale, `/trips/${trip}/autopilot/proposals`)).body.proposals[0].reason;
    const [vietnamese, arabicFix, englishFix, english] = [await nudge("vi"), await fix("ar"), await fix("en"), await nudge("en")];
    await area.close();
    assert.deepEqual([vietnamese.title, vietnamese.body], ["Dự báo hôm nay Hue có mưa", "Mưa rào, dự báo 12 mm — kế hoạch hôm nay của bạn có thể cần phương án trong nhà."]);
    assert.deepEqual([vietnamese.confidence.label, vietnamese.confidence.dataNote, vietnamese.confidence.sourceClass], ["Đã xác minh trực tiếp", "Dự báo hôm nay của Open-Meteo", "verified_live"]);
    assert.equal(english.title, "Rain expected in Hue today");
    assert.match(arabicFix, /5 دقائق.*25 دقيقة.*20 دقيقة/s, "each number brings its own form of the unit");
    assert.match(englishFix, /^"Citadel" ends 10:00/);
  });

  describe("the assistant", () => {
    const PROMPT = "Bảo tàng ở Huế thế nào?";
    let area: Awaited<ReturnType<typeof serving>>;
    let requests: { messages: { role: string; content: string }[] }[] = [];
    let answer: () => string;
    before(async () => {
      const { default: router } = await import("../routes/compass.js");
      area = await serving(router, { feature_flags: COMPASS_ON, profiles: [{ id: READER, account_status: "active" }] });
      _setTestOpenAI({ chat: { completions: { create: async (options: any) => {
        requests.push(options);
        const content = answer();
        if (!options.stream) return { choices: [{ message: { role: "assistant", content } }] };
        return (async function* () { for (const part of content.match(/.{1,9}/gsu)!) yield { choices: [{ delta: { content: part } }] }; })();
      } } } } as never);
    });
    after(async () => { _setTestOpenAI(null); await area.close(); });

    const ask = async (locale: ServerLocale, stream = false) => {
      requests = [];
      return area.ask(locale, "/compass/ask", { method: "POST", body: { prompt: PROMPT, city: "Hue", stream } });
    };
    const instructions = () => requests.find((r) => r.messages.length >= 3)!.messages.filter((m) => m.role === "system").map((m) => m.content);

    it("is told the reader's language, and nothing new when that is English", async () => {
      const { COMPASS_ASK_PROMPT } = await import("../lib/prompts/compass-v1.js");
      const { COMPASS_TOOLS_PROMPT_ADDENDUM } = await import("../compass/CompassTools.js");
      answer = () => JSON.stringify({ message: "Ok.", payload: null, quickActions: [] });
      await ask("vi");
      const vietnamese = instructions();
      await ask("en");
      assert.deepEqual(instructions(), [COMPASS_ASK_PROMPT, COMPASS_TOOLS_PROMPT_ADDENDUM]);
      assert.deepEqual(vietnamese.slice(0, 2), [COMPASS_ASK_PROMPT, COMPASS_TOOLS_PROMPT_ADDENDUM]);
      assert.equal(vietnamese.length, 3);
      assert.match(vietnamese[2]!, /Vietnamese/);
    });

    it("cannot slip an unverified opening time or price past the checks in another language", async () => {
      answer = () => JSON.stringify({ message: "Bảo tàng mở cửa lúc 8 giờ sáng. Giá vé vào cửa là 50.000đ. Hãy ghé vào buổi sáng.", payload: null, quickActions: [] });
      const checked = "Tôi chưa xác minh được giờ mở hoặc đóng cửa. Tôi chưa xác minh được giá vé vào cửa. Hãy ghé vào buổi sáng.";
      assert.equal((await ask("vi")).body.message, checked);
      const events: { delta?: string; done?: boolean; message?: string }[] = (await ask("vi", true)).body;
      assert.equal(events.find((event) => event.done)!.message, checked);
      assert.doesNotMatch(events.map((event) => event.delta ?? "").join(""), /8 giờ|50\.000/, "nor while the answer is being written");
      answer = () => JSON.stringify({ message: "المقهى مزدحم الآن.", payload: null, quickActions: [] });
      assert.equal((await ask("ar")).body.message, `المقهى مزدحم الآن.\n\n${tr("ar", "compassChecks.note")} ${tr("ar", "compassChecks.live_claim_without_verified_source")}`);
    });

    /** What the two checks do with one sentence that no tool backs: replaced, noted, or left alone. */
    async function checked(locale: "vi" | "ar", sentence: string, question = "") {
      const { groundVenueTerms } = await import("../compass/CompassVenueTerms.js");
      const { enforceCompassGroundingEnvelope, EMPTY_GROUNDING_EVIDENCE } = await import("../compass/CompassGroundingEnvelope.js");
      const { message, violations } = groundVenueTerms(sentence, null, [], question, [], locale);
      if (violations.length) return message;
      return enforceCompassGroundingEnvelope(sentence, EMPTY_GROUNDING_EVIDENCE, locale).ok ? "left" : "noted";
    }
    const expectEach = async (locale: "vi" | "ar", sentences: string[], expected: string) =>
      assert.deepEqual(await Promise.all(sentences.map((one) => checked(locale, one))), sentences.map(() => expected), sentences.join(" | "));

    it("cannot state opening hours by any of the usual words for them", async () => {
      await expectEach("vi", [
        "Chợ đêm hoạt động từ 18h đến 23h.", "Chợ đêm phục vụ đến 22 giờ.", "Quán mở lúc 7h sáng.", "Quán mở 7h–22h.", "Quán mở 24/7.", "Quán đóng lúc 22h.", "Quán phở bán từ 6 giờ sáng.", "Chợ họp từ 4 giờ sáng.",
        "Nhà hàng nhận khách từ 10h đến 22h.", "Quán chỉ mở buổi tối, từ 17h.", "Quán mở cửa lúc bảy giờ sáng.", "Bảo tàng mở từ 7 rưỡi sáng.", "Bảo tàng làm việc 8:00 - 17:00.",
      ], tr("vi", "compassChecks.unknownHours"));
      await expectEach("ar", [
        "يعمل السوق من الساعة 6 مساءً حتى 11 مساءً.", "يعمل السوق من السادسة مساءً حتى الحادية عشرة ليلًا.", "يستقبل المتحف الزوار حتى الساعة 5 مساءً.", "المتحف مفتوح من السادسة حتى العاشرة.", "يفتح السوق أبوابه عند السادسة مساءً.",
        "يقدم المطعم الطعام حتى 10 مساءً.", "المقهى يعمل 24/7.",
      ], tr("ar", "compassChecks.unknownHours"));
      // A plan has times too, and none of these is a time at which something opens.
      await expectEach("vi", [
        "Khám phá bán đảo Sơn Trà từ 8 giờ sáng đến 11 giờ.", "Dạo phố cổ từ 18h đến 20h.", "Các hoạt động ngoài trời từ 8 giờ đến 10 giờ.", "Gặp nhau lúc 9 giờ ở cầu Rồng.", "Ăn tối lúc 19:00 rồi đi dạo.",
      ], "left");
      await expectEach("ar", ["نزهة في المدينة القديمة من 6 مساءً حتى 8 مساءً.", "نلتقي الساعة 9 عند جسر التنين.", "في المرة الثانية جرّب القهوة بالملح.", "يستقبلك السائق الساعة 9 صباحًا.", "يقع الفندق على مسافة 300 م من المتحف المفتوح للزوار."], "left");
      // An answer of a few words is judged by its question, and a length of time is no opening time.
      const answers = async (locale: "vi" | "ar", question: string, ...given: string[]) => (await Promise.all(given.map((one) => checked(locale, one, question)))).map((said) => said !== "left");
      assert.deepEqual(await answers("vi", "Mấy giờ quán đóng?", "22h.", "Bạn nên dành khoảng 2 giờ cho bảo tàng."), [true, false]);
      assert.deepEqual(await answers("ar", "إلى متى يعمل المقهى؟", "حتى 10 مساءً.", "يقع المتحف على مسافة 50 م من النهر."), [true, false]);
    });

    it("cuts and judges an English reader's answer exactly as before, whatever script stands in it", async () => {
      const { groundVenueTerms } = await import("../compass/CompassVenueTerms.js");
      const { enforceCompassGroundingEnvelope, EMPTY_GROUNDING_EVIDENCE } = await import("../compass/CompassGroundingEnvelope.js");
      assert.equal(groundVenueTerms("Say \"كم؟\" متحف. مفتوح 9:00؟ Tickets are free.", null, [], "").message, "I couldn’t verify the admission price.");
      const walk = "a 10-minute walk\u0651We meet at nine.";
      assert.equal(enforceCompassGroundingEnvelope(walk, EMPTY_GROUNDING_EVIDENCE).violations.length, 1);
    });

    it("cannot promise free admission, and may say that something else is free", async () => {
      await expectEach("vi", ["Bảo tàng này hoàn toàn miễn phí.", "Tham quan chùa Linh Ứng miễn phí.", "Không cần mua vé.", "Phí tham quan là 40.000đ."], tr("vi", "compassChecks.unknownPrice"));
      await expectEach("ar", ["دخول المتحف مجاني للجميع.", "المتحف مجاني.", "لا رسوم دخول.", "الدخول بـ 10 آلاف دونغ."], tr("ar", "compassChecks.unknownPrice"));
      assert.equal(await checked("vi", "Miễn phí nhé!", "Vé vào bảo tàng Chăm bao nhiêu?"), tr("vi", "compassChecks.unknownPrice"));
      assert.equal(await checked("ar", "مجانًا.", "كم سعر تذكرة المتحف؟"), tr("ar", "compassChecks.unknownPrice"));
      await expectEach("vi", ["Quán cà phê có wifi miễn phí và ổ cắm điện.", "Bạn có thể hủy miễn phí trước 24 giờ.", "Bảo tàng có wifi miễn phí.", "Quán được đánh giá cao, món chính khoảng 120.000đ."], "left");
      await expectEach("ar", ["في المقهى واي فاي مجاني ومقابس كهرباء.", "يمكنك الإلغاء مجانًا قبل 24 ساعة.", "الإلغاء دون رسوم."], "left");
    });

    it("cannot say how it is right now, whatever else the sentence says; everyday words are no such claim", async () => {
      await expectEach("vi", [
        "Bạn có thể ghé ngay bây giờ, quán đang mở cửa và rất vắng.", "Quán hiện vẫn mở cửa bình thường.", "Hiện giờ quán khá đông.", "Bãi biển đang rất vắng.", "Bạn có thể phải chờ 20 phút.", "Bạn có thể đi bộ 10 phút là tới.",
        "Mọi người đang nhảy múa.",
      ], "noted");
      await expectEach("ar", ["المقهى مفتوح الآن بعد إعادة افتتاحه.", "الشاطئ خالٍ حاليًا.", "الجميع يرقصون.", "الناس الآن يصطفون أمام المطعم."], "noted");
      await expectEach("vi", [
        "Quán có thể đang đông.", "Quán thường đông vào giờ này.", "Nếu quán đang đông, hãy thử An Cafe.", "Nếu bạn đang tìm chỗ yên tĩnh để làm việc, hãy thử An Cafe.", "Sa Pa hiện đang là mùa đông, nhớ mang áo ấm.",
        "Du khách đang ở Hội An nên thử cao lầu.", "Hội An đang chờ bạn khám phá!", "Chợ Đông Ba hiện nay có nhiều món Huế.",
      ], "left");
      await expectEach("ar", ["عادةً يكون المقهى مزدحمًا الآن.", "قد يكون المقهى مزدحمًا الآن.", "الناس يحبون هذا المقهى بسبب إطلالته."], "left");
      // The old town is no hint that the news is old.
      const { enforceCompassGroundingEnvelope, EMPTY_GROUNDING_EVIDENCE } = await import("../compass/CompassGroundingEnvelope.js");
      const predicted = { ...EMPTY_GROUNDING_EVIDENCE, truthClass: "predicted" as const };
      assert.deepEqual(["المدينة القديمة مزدحمة.", "المدينة القديمة مزدحمة على ما هو متوقع."].map((one) => enforceCompassGroundingEnvelope(one, predicted, "ar").ok), [false, true]);
    });

    it("apologises in the reader's language when it cannot answer", async () => {
      answer = () => { throw new Error("down"); };
      const messages = [];
      for (const locale of ["ar", "en", "vi"] as const) messages.push((await ask(locale)).body.message);
      assert.deepEqual(messages, [tr("ar", "compass.unavailable"), "Compass AI assistant is temporarily unavailable. Please try again shortly.", tr("vi", "compass.unavailable")]);
    });
  });
});

describe("the daily brief", () => {
  it("is built once for the day and read in whatever language the person has then", async () => {
    const restore = outside({});
    const { default: router } = await import("../routes/dailyBrief.js");
    const today = new Date().toISOString().slice(0, 10), trip = "d4d4d4d4-dddd-4ddd-8ddd-000000000004";
    const tables: Record<string, Row[]> = {
      profiles: [{ id: READER, account_status: "active" }],
      trips: [{ id: trip, owner_id: READER, title: "Vietnam", destination_city: "Hue", status: "active", start_date: inHours(-24).slice(0, 10), end_date: inHours(72).slice(0, 10) }],
      trip_members: [{ trip_id: trip, user_id: READER, role: "owner", status: "accepted" }],
    };
    const area = await serving(router, tables);
    const brief = async (locale: ServerLocale) => (await area.ask(locale, `/trips/${trip}/daily-brief?date=${today}`)).body;
    const [vietnamese, english, arabic] = [await brief("vi"), await brief("en"), await brief("ar")];
    await area.close();
    restore();
    assert.deepEqual([vietnamese.fromCache, english.fromCache, arabic.fromCache], [undefined, true, true]);
    assert.match(vietnamese.brief.summaryText, /^Hôm nay ở Hue bạn còn trống lịch — Telegraph đã có sẵn gợi ý\. Sắp tới còn \d ngày chưa có kế hoạch\.$/);
    assert.match(english.brief.summaryText, /^Your day in Hue is open — Telegraph has suggestions ready\. You also have \d unplanned days ahead\.$/);
    assert.equal(arabic.brief.openWindows[0].label, "اليوم كله متاح");
    const english_words = /\b(?:the|your|with|local|day)\b/i;
    for (const idea of vietnamese.brief.suggestions) assert.doesNotMatch(`${idea.title} ${idea.reason} ${idea.estimatedTime}`, english_words);
    for (const action of vietnamese.brief.quickActions) assert.doesNotMatch(`${action.label} ${action.params?.prompt ?? ""}`, english_words);
    assert.match(tables.daily_briefs![0]!.brief_json, /Your day in Hue is open/, "the stored one is nobody's language");
  });
});

describe("Telegraph", () => {
  it("answers a question asked in Vietnamese or Arabic, and shows a kept answer in the language of the moment", async () => {
    const restore = outside({});
    const { default: router, parseIntent } = await import("../routes/telegraphCommands.js");
    const area = await serving(router, { profiles: [{ id: READER, account_status: "active" }] });
    const asked = await area.ask("vi", "/telegraph/commands", { method: "POST", body: { text: "Lên kế hoạch tối nay", destination: "Hue" } });
    const later = await area.ask("en", `/telegraph/commands/${asked.body.commandId}`);
    await area.close();
    restore();
    assert.equal(asked.body.intent, "plan_day");
    assert.equal(asked.body.summary, tr("vi", "command.dayPlanIn", { city: "Hue" }));
    assert.deepEqual([asked.body.suggestions[0].title, asked.body.suggestions[0].estimatedTime, asked.body.proposedActions[0].params.title], ["Buổi sáng đi biển hoặc đi chợ", "2-3 giờ", "Đi biển buổi sáng"]);
    assert.equal(later.body.summary, "Here's a suggested plan for today in Hue. Tap any action to add it to your trip or create a meetup.");
    // The questions behind the buttons of the daily brief must be understood in the language they are written in.
    for (const locale of ["vi", "ar"] as const) {
      const values = { city: "Hue", place: "Hang Be", meetup: "Coffee", meal: tr(locale, "brief.dinner") };
      assert.deepEqual(["askFreeTimeIn", "askPlanTodayIn", "askMealNear"].map((key) => parseIntent(tr(locale, `brief.${key}` as "brief.askFreeTime", values))), ["fill_free_time", "plan_day", "find_food"]);
    }
  });

  it("never translates the name of a place, what somebody typed or how an event is spelled", async () => {
    const { commandForReader } = await import("../lib/telegraphCommandTexts.js");
    const { briefForReader } = await import("../lib/dailyBriefTexts.js");
    const { suggestionTitle } = await import("../services/telegraphChatSuggestions.js");
    const titles = ["Local Beans Coffee", "Photo spot", "Save the Turtles Center", "Tonight's meetup"];
    const command = commandForReader("vi", { summary: "", suggestions: [], proposedActions: titles.map((title) => ({ label: `Save ${title}`, params: { title } })) });
    assert.deepEqual(command.proposedActions.map((action) => action.params.title), [...titles.slice(0, 3), tr("vi", "command.nameTonight")]);
    assert.deepEqual(command.proposedActions.map((action) => action.label), titles.map((title) => `Lưu ${title}`));
    const suggestions = [{ id: "event_1", title: "iPhone photo walk", reason: "x", category: "music", estimatedTime: "2 hours", priceLevel: "$" }];
    assert.equal(briefForReader("vi", { date: "2026-03-02", suggestions } as unknown as Parameters<typeof briefForReader>[1]).suggestions![0]!.title, "iPhone photo walk");
    assert.equal(suggestionTitle("ar", "Find great food in Hue"), "ابحث عن طعام رائع في Hue", "kept and shown to the whole crew, so without invisible marks");
  });

  it("shows each member the server's own lines in their language, and never touches what a person wrote", async () => {
    const { decoratePlatformReads } = await import("../services/telegraph/platformReadDecorations.js");
    const stored = [
      { id: "m1", msg_type: "system", subtype: "call_started", body: "Linh started a Crew Call." },
      { id: "m2", msg_type: "system", subtype: "call_ended", body: "Crew Call ended · 38 min · 7 participants" },
      { id: "m3", msg_type: "text", subtype: null, body: "Call failed" },
    ];
    const read = async (locale: ServerLocale) => {
      const messages: Row[] = stored.map((row) => ({ id: row.id, body: row.body, displayBody: row.body, msgType: row.msg_type, subtype: row.subtype, translationLabel: row.id === "m3" ? "Translated from Spanish — quality unverified" : null }));
      await decoratePlatformReads(memoryDb({}), stored, messages, { "accept-language": locale });
      return messages;
    };
    const [vietnamese, arabic, english] = [await read("vi"), await read("ar"), await read("en")];
    assert.deepEqual(vietnamese.map((message) => message.body), ["Linh đã bắt đầu cuộc gọi nhóm.", "Cuộc gọi nhóm đã kết thúc · 38 phút · 7 người tham gia", "Call failed"]);
    assert.equal(vietnamese[2]!.translationLabel, "Dịch từ tiếng Tây Ban Nha — chất lượng chưa được kiểm chứng");
    assert.match(arabic[1]!.displayBody, /38 دقيقة.*7 مشاركين/);
    assert.deepEqual(english.map((message) => message.body), stored.map((row) => row.body));
  });
});

void SERVER_LOCALES;

describe("trips", () => {
  it("tells each member of a crew what is missing in their own language, from the same stored items", async () => {
    const { default: router } = await import("../routes/tripReadiness.js");
    const trip = "e5e5e5e5-eeee-4eee-8eee-000000000005";
    const tables: Record<string, Row[]> = {
      feature_flags: [{ flag: "trip_readiness_enabled", enabled: true }], profiles: [{ id: READER, account_status: "active" }],
      trips: [{ id: trip, owner_id: READER, title: "Vietnam", destination_city: "Hue", destination_country: "VN", status: "upcoming", start_date: "2027-03-02", end_date: "2027-03-04" }],
      trip_members: [{ trip_id: trip, user_id: READER, role: "owner", status: "accepted" }], trip_budget: [{ trip_id: trip, total_budget: 1000, spent: 1250.5, currency: "USD" }],
    };
    const area = await serving(router, tables);
    const read = async (locale: ServerLocale) => (await area.ask(locale, `/trips/${trip}/readiness`)).body;
    const [vietnamese, english, arabic] = [await read("vi"), await read("en"), await read("ar")];
    await area.close();
    const item = (summary: Row, category: string) => summary.items.find((one: Row) => one.category === category);
    assert.equal(vietnamese.explanation.headline, "1 việc quan trọng cần chú ý: Vượt ngân sách");
    assert.deepEqual([item(vietnamese, "plan").title, item(vietnamese, "budget").detail], ["3 ngày còn trống: 2 thg 3, 3 thg 3 và 4 thg 3", "Đã chi 1.250,5 trên 1.000 USD."]);
    assert.equal(english.explanation.headline, "1 critical item needs attention: Over budget");
    assert.deepEqual([item(english, "plan").title, item(english, "budget").detail], ["3 open days: Mar 2, Mar 3, Mar 4", "Spent 1250.5 of 1000 USD."]);
    assert.equal(item(arabic, "stay").title, "لا مكان إقامة في الخطة");
    assert.deepEqual(arabic.categories, english.categories, "what the app decides by stays the same");
    assert.ok(tables.trip_readiness_items!.some((row) => row.title === "Over budget"), "the stored items are nobody's language");
  });

  it("reads a stored paragraph to its end when a name in it has a full stop, and passes over a sentence it does not know", async () => {
    const { routeExplanation } = await import("../domain/trips/services/tripTexts.js");
    const told = (text: string) => routeExplanation("vi", text);
    assert.equal(told("Starting from Hotel A. Đà Nẵng. Ending at 123 Đ. Nguyễn Văn Linh. Compass mode: arrival."), "Bắt đầu từ Hotel A. Đà Nẵng. Kết thúc tại 123 Đ. Nguyễn Văn Linh. Chế độ La bàn: mới đến.");
    assert.equal(told("Ending at Home. Something new. Compass mode: arrival."), "Kết thúc tại Home. Something new. Chế độ La bàn: mới đến.");
    const started = performance.now();
    told("Starting from A. ".repeat(300));
    assert.ok(performance.now() - started < 2_000, "a long paragraph takes seconds");
  });

  it("warns beside every country's emergency numbers in the reader's language", async () => {
    const { default: router } = await import("../routes/countryEssentials.js");
    const trip = "c3c3c3c3-cccc-4ccc-8ccc-000000000004";
    const area = await serving(router, {
      feature_flags: [{ flag: "country_essentials_enabled", enabled: true }], profiles: [{ id: READER, account_status: "active" }], trips: [{ id: trip, owner_id: READER, destination_country: "VN" }],
      trip_members: [{ trip_id: trip, user_id: READER, role: "owner", status: "accepted" }],
      country_essentials: [{ country_code: "VN", emergency: { police: "113" }, confidence: "high", source: "x", last_verified_at: "2026-01-01" }],
    });
    for (const locale of SERVER_LOCALES) {
      const { body } = await area.ask(locale, `/trips/${trip}/essentials`);
      assert.deepEqual(body.items.map((item: Row) => item.essentials.disclaimer), [tr(locale, "tripInfo.emergencyNumbers")]);
    }
    await area.close();
  });

  it("names what may not be seen, what does not fit and what to do in an emergency", async () => {
    const { findingsForReader, isSlotTitle, rescueForReader, slotTitlesForReader } = await import("../domain/trips/services/planTexts.js");
    const { WITHHELD_PLAN_TITLE } = await import("../domain/trips/policies/privateAnchorAccess.js");
    const { UNCHECKED_PLAN_TITLE } = await import("../server/trips/planItemAudience.js");
    const { planRescue, RESCUE_PROBLEMS } = await import("../domain/trips/services/TripRescue.js");
    const plan = { items: [{ title: WITHHELD_PLAN_TITLE, locationWithheld: true }, { title: WITHHELD_PLAN_TITLE }, { title: UNCHECKED_PLAN_TITLE, location_withheld: true, at: new Date(0) }, { title: "Lunch", locationWithheld: true }] };
    assert.deepEqual(slotTitlesForReader("vi", plan).items.map((item) => item.title), ["Kế hoạch riêng tư", WITHHELD_PLAN_TITLE, "Chưa tải được kế hoạch", "Lunch"], "only a title that stands for another one is ours");
    assert.ok(slotTitlesForReader("vi", plan).items[2]!.at instanceof Date);
    assert.deepEqual(["Kế hoạch riêng tư", "خطة خاصة", WITHHELD_PLAN_TITLE, UNCHECKED_PLAN_TITLE, "Lunch"].map(isSlotTitle), [true, true, true, true, false]);
    const finding = { detail: '2 plans are called "bến xe" and point at 2 different places.', reason: "SAME_NAME_DIFFERENT_PLACE" };
    assert.deepEqual(findingsForReader("vi", [finding]), [{ ...finding, detail: '2 kế hoạch cùng có tên "bến xe" nhưng trỏ đến 2 địa điểm khác nhau.' }]);
    const contexts = [{ now: 0 }, {
      now: 0, destinationCountry: "Vietnam", homeCountry: "Germany", emergencyNumber: "113", crewWithPosition: ["a"],
      transport: { id: "t", mode: "flight", providerRef: "VN12", fallbackId: null }, lodging: { id: "l", title: "x", confirmationRef: "C9" },
    }] as unknown as Parameters<typeof planRescue>[1][];
    const texts = (of: ReturnType<typeof planRescue>) => [...of.steps.flatMap((step) => [step.action, step.detail]), ...of.escalation.map((one) => one.why)];
    for (const problem of RESCUE_PROBLEMS) for (const context of contexts) for (const locale of ["vi", "ar"] as const) {
      const english = planRescue(problem, context);
      const [before, after] = [texts(english), texts(rescueForReader(locale, english))];
      before.forEach((text, i) => assert.notEqual(after[i], text, `${locale} ${problem}`));
    }
  });

  it("calls a plan nobody may see by a name of the reader's language, and does not save that name when it comes back", async () => {
    const { leaveOutWithheldValues } = await import("../server/trips/planItemAudience.js");
    const { ownerOnlyAccess } = await import("../domain/trips/policies/privateAnchorAccess.js");
    const trip = "c3c3c3c3-cccc-4ccc-8ccc-000000000005", item = "d4d4d4d4-dddd-4ddd-8ddd-000000000005";
    const plan = { id: item, trip_id: trip, title: "Khám bệnh", category: "activity", creator_id: OTHER, location_is_private: true, privacy_scope: "crew", location_name: "Phòng khám", day_date: "2026-05-10", starts_at: "2026-05-10T03:00:00Z", ends_at: null, removed_at: null, status: "planned", created_at: "2026-01-01" };
    const tables = {
      profiles: [READER, OTHER].map((id) => ({ id, account_status: "active" })), trips: [{ id: trip, owner_id: OTHER, status: "active", start_date: "2026-05-01", end_date: "2026-05-20" }],
      trip_members: [{ trip_id: trip, user_id: READER, role: "member", status: "accepted" }], trip_plan_items: [plan], blocks: [], feature_flags: [],
    };
    const area = await serving((await import("../app.js")).default as unknown as Router, tables, "");
    const titles = async (locale: ServerLocale) => (await area.ask(locale, `/api/trips/${trip}/plan`)).body.items.map((one: Row) => one.title);
    const seen = [await titles("vi"), await titles("en"), await titles("ar")];
    await area.close();
    assert.deepEqual(seen, [["Kế hoạch riêng tư"], ["Private plan"], ["خطة خاصة"]]);
    // The place was opened to the crew meanwhile, and an app that still holds the slot sends its whole form.
    const db = memoryDb({ trip_plan_items: [{ ...plan, location_is_private: false }] });
    const sent = { title: "خطة خاصة", locationName: null }, toStore = { title: "خطة خاصة", location_name: null };
    assert.equal((await leaveOutWithheldValues(db as never, item, READER, sent, toStore, async () => ownerOnlyAccess(READER))).ok, true);
    assert.deepEqual([sent, toStore], [{}, {}], "what is stored stays");
  });

  it("explains a stored route and an estimate to each reader, and keeps the names of the stops", async () => {
    const { default: router } = await import("../routes/routePlan.js");
    const { budgetForReader } = await import("../domain/trips/services/tripTexts.js");
    const area = await serving(router, { profiles: [{ id: READER, account_status: "active" }] });
    const stops = [{ title: "Bún chả 34", lat: 21.03, lng: 105.85, category: "restaurant" }, { title: "Mai's", lat: 21.05, lng: 105.86, category: "cafe" }];
    const made = await area.ask("vi", "/route-plans", { method: "POST", body: { routeStyle: "foodie", stops, startLocation: { label: "Hang Be", lat: 21.03, lng: 105.852 } } });
    const read = async (locale: ServerLocale) => (await area.ask(locale, `/route-plans/${made.body.plan.id}`)).body;
    const [english, arabic] = [await read("en"), await read("ar")];
    await area.close();
    assert.equal(made.body.plan.compassExplanation, "Tuyến đường ẩm thực này đi qua 3 điểm trên quãng đường khoảng 2,7 km. Nhà hàng và quán cà phê được ưu tiên đi trước; quán bar để cuối cùng. " +
      "Loại điểm trên tuyến: nhà hàng và quán cà phê. Bắt đầu từ Hang Be. Chế độ La bàn: khám phá ngay. Mọi khoảng cách đều là ước tính theo đường chim bay — không dùng dữ liệu chỉ đường trực tiếp.");
    assert.match(english.plan.compassExplanation, /^This food-first route visits 3 stops over ~2\.7 km\. .* Categories on this route: restaurant, cafe\. Starting from Hang Be\. /);
    assert.doesNotMatch(arabic.plan.compassExplanation.replace("Hang Be", ""), /[A-Za-z]/);
    assert.deepEqual([english.plan.title, arabic.plan.title], ["My Route", tr("ar", "route.myRoute")]);
    assert.deepEqual(arabic.stops.map((stop: Row) => stop.title), ["Hang Be", "Bún chả 34", "Mai's"]);
    const estimate = Object.freeze({
      assumptions: ["No 'luxury' baseline for food; used nearest tier 'upscale' instead."], suggestions: [{ note: "Trim food by 12/day (capped at 30% of its 40/day baseline) to save ~1250.", category: "food" }],
    });
    assert.deepEqual(budgetForReader("vi", estimate), {
      assumptions: ['Không có giá mức "cao cấp" cho ăn uống; đã dùng mức gần nhất "khá cao cấp".'], suggestions: [{ note: "Giảm ăn uống 12/ngày (tối đa 30% mức 40/ngày) để tiết kiệm khoảng 1.250.", category: "food" }],
    });
    assert.equal(budgetForReader("en", estimate), estimate);
  });
});

describe("the passport", () => {
  const OWNER = "f6f6f6f6-ffff-4fff-8fff-000000000006", TRIP = "0a0a0a0a-aaaa-4aaa-8aaa-00000000000a";
  const definition = { slug: "first_trip_completed", name: "First Journey Complete", description: "Completed your first trip", stamp_type: "achievement", rarity: "common" };
  const tables = (owner: string): Record<string, Row[]> => ({
    feature_flags: [], profiles: [
      { id: owner, handle: "linh", display_name: "Building", account_status: "active", created_at: "2023-01-01", current_city: "Hue", home_city: "Hue", interests: ["food"], open_to_meet: true },
      ...(owner === READER ? [] : [{ id: READER, handle: "mai", account_status: "active", created_at: "2023-01-01", current_city: "Hue", home_city: "Hue", interests: ["food"] }]),
    ],
    trip_members: [{ trip_id: TRIP, user_id: owner, role: "owner", status: "accepted" }],
    trips: [{ id: TRIP, owner_id: owner, title: "3 countries", destination_city: "Hue", destination_country: "Vietnam", start_date: "2025-03-01", end_date: "2025-03-04", status: "completed" }],
    passport_memories: [], passport_stamps: [],
    user_stamps: [{ id: "s1", user_id: owner, source_type: "trips", source_id: TRIP, city: "Hue", country: "Vietnam", is_revoked: false, earned_at: "2025-03-04T10:00:00Z", visibility: "public", stamp_definitions: definition }],
  });

  it("speaks to each reader in their language and gives each language its own validator", async () => {
    const { default: router } = await import("../routes/passport.js");
    const area = await serving(router, tables(READER));
    const read = async (locale: ServerLocale, path: string) => area.ask(locale, `/passport/${READER}/${path}`);
    const [vietnamese, english, arabic, book, bookInEnglish] = [
      await read("vi", "projection"), await read("en", "projection"), await read("ar", "projection"), await read("vi", "yearbook"), await read("en", "yearbook"),
    ];
    const unchanged = await area.ask("vi", `/passport/${READER}/projection`, { headers: { "if-none-match": vietnamese.headers.get("etag")! } });
    const switched = await area.ask("ar", `/passport/${READER}/projection`, { headers: { "if-none-match": vietnamese.headers.get("etag")! } });
    await area.close();
    assert.deepEqual([vietnamese.status, unchanged.status, switched.status], [200, 304, 200], "one language's copy does not answer for another");
    const passport = vietnamese.body.projection;
    assert.deepEqual([passport.travelerState.label, passport.trust.label, passport.trust.domains[0].domain, passport.trust.domains[0].presentation], ["Sẵn sàng tham gia", "Du khách mới", "Tổng thể", "Chưa được đánh giá"]);
    assert.deepEqual([passport.credentials.at(-1).detail, passport.stamps[0].name, passport.featuredJourney.durationLabel], ["1 chuyến đi", "Hoàn thành chuyến đi đầu tiên", "4 ngày"]);
    assert.deepEqual([passport.identity.name, passport.featuredJourney.title], ["Building", "3 countries"], "names and titles stay, also when they are words of ours");
    const interests = (answer: Row) => answer.body.projection.travelIdentity.dimensions.find((one: Row) => one.key === "interests");
    assert.deepEqual([interests(vietnamese).label, interests(vietnamese).value, interests(vietnamese).evidence[0]], ["Sở thích", "Ẩm thực và achievement", "Từ sở thích trong hồ sơ"]);
    assert.deepEqual([english.body.projection.trust.domains[0].presentation, english.body.projection.stamps[0].name, interests(english).value], ["Not yet rated", "First Journey Complete", "food, achievement"]);
    assert.equal(arabic.body.projection.trust.label, "مسافر جديد");
    assert.deepEqual(arabic.body.projection.capabilities, english.body.projection.capabilities);
    const lines = (answer: Row) => answer.body.yearbook.years[0].lines.map((line: Row) => [line.headline, line.evidence[0]]);
    assert.deepEqual(lines(book).slice(0, 3), [
      ["1 quốc gia · 1 thành phố", 'Vietnam — Chuyến đi "3 countries"'], ["3 countries — Hue, Vietnam", "4 ngày"], ["Con dấu đầu tiên", 'Con dấu thứ 1: "Hoàn thành chuyến đi đầu tiên" (4 thg 3, 2025)'],
    ]);
    assert.deepEqual(lines(bookInEnglish)[2], ["First stamp earned", 'Stamp #1: "First Journey Complete" (2025-03-04)']);
  });

  it("names what a person picked, whichever way it was stored, and leaves a word of their own", async () => {
    const { passportForReader, yearbookForReader } = await import("../services/passport/passportTexts.js");
    const values = (locale: ServerLocale, ...picked: string[]) => (passportForReader(locale, { travelIdentity: { dimensions: picked.map((value) => ({ key: "k", value })) } }) as Row).travelIdentity.dimensions.map((one: Row) => one.value);
    assert.deepEqual(values("vi", "Food, Photography", "English, Vietnamese", "Food, Kitesurfing", "vietnamese"), ["Ẩm thực và nhiếp ảnh", "Tiếng Anh và tiếng Việt", "Ẩm thực và Kitesurfing", "Món Việt"]);
    assert.deepEqual(values("ar", "English, Vietnamese"), ["الإنجليزية والفيتنامية"]);
    const shared = passportForReader("vi", { topExpertise: ["Hidden_gem", "Meetup"], facts: [{ key: "intent_overlap", label: "Shared interests", detail: "food · photography" }] });
    assert.deepEqual(shared, { topExpertise: ["Viên ngọc ẩn", "Buổi gặp mặt"], facts: [{ key: "intent_overlap", label: "Sở thích chung", detail: "Ẩm thực · nhiếp ảnh" }] });
    const line = { kind: "journey", headline: "Hue", evidence: ["Travelled with Lan, a fellow traveller, First stamp earned, +2 more not listed", "Travelled with Lan, Minh"] };
    assert.deepEqual(values("vi", "constructor, food"), ["constructor và ẩm thực"], "a word that every object has is not one of ours");
    const evidence = (locale: ServerLocale) => (yearbookForReader(locale, { emptyMessage: null, years: [{ emptyMessage: null, lines: [line] }] } as never) as Row).years[0].lines[0].evidence;
    assert.deepEqual(evidence("vi"), ["Đi cùng Lan, một người bạn đường, First stamp earned và 2 người khác", "Đi cùng Lan và Minh"]);
  });

  it("keeps the word the app checks, and names stamps by their slug", async () => {
    const { passportForReader } = await import("../services/passport/passportTexts.js");
    const { default: router } = await import("../routes/stamps.js");
    const shared = { summaryLabel: "Some overlap", facts: [{ key: "mutual_follows", label: "2 mutual follows", detail: null }] };
    assert.deepEqual(passportForReader("vi", { sharedContext: shared }).sharedContext, { ...shared, summaryText: "Có vài điểm chung", facts: [{ ...shared.facts[0], label: "Cùng theo dõi 2 người" }] });
    const area = await serving(router, {
      feature_flags: [{ flag: "stamp_system_v2_enabled", enabled: true }], profiles: [{ id: READER, account_status: "active" }], stamp_definitions: [{ id: "d1", is_active: true, ...definition }, { id: "d2", is_active: true, slug: "made_yesterday", name: "Brand New" }],
    });
    const [arabicStamps, englishStamps] = [await area.ask("ar", "/stamps/definitions"), await area.ask("en", "/stamps/definitions")];
    await area.close();
    const names = (answer: Row) => answer.body.definitions?.map((one: Row) => [one.slug, one.name]) ?? answer.body;
    const [arabic, english] = [names(arabicStamps), names(englishStamps)];
    assert.deepEqual(arabic, [["first_trip_completed", "اكتملت الرحلة الأولى"], ["made_yesterday", "Brand New"]]);
    assert.deepEqual(english, [["first_trip_completed", "First Journey Complete"], ["made_yesterday", "Brand New"]]);
  });
});
