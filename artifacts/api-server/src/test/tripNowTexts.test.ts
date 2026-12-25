/**
 * What is going on in a trip, in the reader's language (domain/trips/services/tripNowTexts.ts): today, free time, "I am
 * bored", a replan and what it would touch, the meeting point, the votes, what a finished trip leaves behind.
 *
 * The builders write English and must keep doing so: the ledger, the crew's proposals and the assistant get the same
 * texts. So every sentence they can write is read out of their source and must have words in every language, and the
 * routes are asked by two readers in a row.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import app from "../app.js";
import { SERVER_LOCALES, type ServerLocale } from "../i18n/index.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { boredForReader, impactText, memoryCandidatesForReader, opportunitiesForReader, tripNowText } from "../domain/trips/services/tripNowTexts.js";
import { freedomReadingFor } from "../domain/trips/projections/TripFreedomProjection.js";
import { OPPORTUNITY_READING } from "../domain/trips/projections/TripOpportunityProjection.js";
import { PULSE_READING } from "../domain/trips/projections/TripPulseProjection.js"; import { CHANGE_KINDS, previewImpact, type ImpactState } from "../domain/trips/services/TripImpactPreview.js";
import { keptSentences } from "./helpers/keptSentences.js"; import { storedSentences } from "../i18n/stored.js";
import { base, makeClient } from "./tripHealthProjection.test.js";

type Row = Record<string, any>;
const OTHERS = SERVER_LOCALES.filter((locale) => locale !== "en");
const UUID = "3f2b8c1e-0a4d-4c5e-9f6a-7b8c9d0e1f2a";
const TRIP_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OWNER_ID = "11111111-1111-1111-1111-111111111111";
const FIRST = "c0000000-0000-4000-8000-000000000001";
const SECOND = "c0000000-0000-4000-8000-000000000002";
const WALK = "d0000000-0000-4000-8000-000000000001";
const TOUR = "d0000000-0000-4000-8000-000000000002";

describe("the texts of a running trip", () => {
  const dir = "src/domain/trips";
  const written: [file: string, fields: string[], except: RegExp][] = [
    [`${dir}/services/TripOperationalPhase.ts`, ["answer:1"], /^trip is 7$/],
    [`${dir}/services/TripHealth.ts`, ["detail"], /^7: 7$|^7 checkpoint|^the trip is 7|^open risk 7: 7/],
    [`${dir}/projections/TripTodayProjection.ts`, ["push:0"], /^7: 7$|read|check_on_member|^[a-z_]+$/],
    // What bounds a window is not shown to anybody.
    ["src/domain/temporal/TemporalFreedomEngine.ts", ["detail"], /^7 is fixed$|^7 has no |^no requiredArrivalAt|^no origin, |^travel term /],
    [`${dir}/services/TripReplan.ts`, ["detail", "summary", "replanRationale"], /^status 7$/],
    [`${dir}/services/TripMeetingPoint.ts`, ["explanation"], /^7$/],
    ["src/server/trips/readRoutes/tripProjections.ts", ["readings", "candidatesReading", "tripNowText:1"], /^nothing: no commitment|^discovery is suppressed under 7/],
    [`${dir}/projections/TripPostTripProjections.ts`, ["planTitle"], /^7$/],
  ];
  /** Sentences the source puts together from pieces, whole: one for each way they can come out. */
  const whole = [
    PULSE_READING, OPPORTUNITY_READING, freedomReadingFor([]), freedomReadingFor([{ routed: true, travelMinutes: 5 }]), freedomReadingFor([{ routed: true, travelMinutes: 5 }, { routed: false, travelMinutes: 5 }]),
    "trip is cancelled", "trip is archived", "local date 2026-03-14 is outside 2026-03-10..2026-03-12", "local date 2026-03-14 is outside 2026-03-20..open",
    `past the leave-by time of window fw:${UUID}:${UUID}; due at commitment ${UUID}`, `inside freedom window fw:start:rec:${UUID}:2026-03-14`,
    "a safety event: commercial recommendations and entertainment discovery are suppressed (§17.2)", "the trip is AT_RISK: commercial recommendations and entertainment discovery are suppressed (§17.2)",
    "the trip is DISRUPTED: commercial recommendations and entertainment discovery are suppressed (§17.2)",
    `open risk ${UUID}: high likelihood, medium impact`, `open risk ${UUID}: low likelihood, high impact`, `active major venue disruption ${UUID}`,
    'regroup checkpoint "Gate 3" is open: 1 of 4 not yet arrived (§11.3)', 'safety checkpoint "Gate 3" is open: 2 of 4 not yet arrived (§11.3)',
    `commitment ${UUID} has no start or arrival time and is not on the timeline`,
    "OVERLAP: transport must be reached by 2026-03-14T08:00:00.000Z but lodging does not release the traveller until 2026-03-14T09:00:00.000Z",
    "NO_TIME_TO_TRAVEL: 20 min of preparation for meeting does not fit before its deadline",
    "NO_TIME_TO_TRAVEL: 45 min of travel (a lower bound) plus 20 min of preparation does not fit between event and booking", "PLAN_OVERLAP: plan items overlap by 30 min on 2026-03-14",
    "free until 2026-03-14T09:00:00.000Z", `free until 2026-03-14T09:00:00.000Z, then ${UUID} by 2026-03-14T10:00:00.000Z`, "not free now; the next window opens 2026-03-14T09:00:00.000Z",
    "no free window now or later on this timeline", "no free window contains now; nothing was compiled", "candidates unavailable: The trip could not be read", "the compiler produced no portfolio for this window",
    "discovery is suppressed under AT_RISK (§17.2); the window is real, the candidates are withheld", "discovery is suppressed under SAFETY_EVENT (§17.2); the window is real, the candidates are withheld",
    "2 executable, 1 uncertain, 0 not executable — compiled for the window containing now (§13)",
    `travel to Citadel is a booked train segment (${UUID}, 30 min), not an estimate`, `travel back from Citadel is a booked taxi segment (${UUID}, 30 min), not an estimate`,
    "45 min of an ideal 90", "a live signal says it may be better now", "serves 2 open goal(s)",
    "locked by the caller", "status done", "status cancelled", "status skipped", "Available time on 2026-03-14", "No alternative slot was found on 2026-03-14", "Keep the existing time",
    "dropped at the caller's ask", "a live signal invalidated it (§16.1)", "eat that fits the same window (score 0.7)",
    "PLAN_OVERLAP: plan items overlap by 30 min on 2026-03-14; moved to the first free slot that clears it",
    "PLAN_OVERLAP: plan items overlap by 30 min on 2026-03-14; no certified slot on the day covers the travelers and return reserve",
    "arrival runs 25 min late; moved with the delay, or to the first certified slot after it", "No certified slot covers the travelers and return reserve after the delay.", "nothing invalidates, conflicts with or delays it",
    "2026-03-14: 2 kept, 1 moved, 0 cancelled, 0 added; 1 shared mutation(s) become proposals", "2026-03-14: 2 kept, 1 moved, 0 cancelled, 0 added; 1 shared mutation(s) become proposals; a booking is at risk — confirmation required",
    "30 min of group travel, longest 12 min", "3 of 4 participant(s) placed", "nobody has a shared position; nothing can be recommended",
    "Gate 3: least group burden (30 min, longest 12 min), no constraint refused it", "no candidate satisfies every constraint", "2 candidate(s) refused by name", "Met the crew at Gate 3",
  ];
  const names = /Gate 3|Citadel|UTC/g;
  const LATIN = ["vi", "es", "pt", "fr"], ENGLISH = /\b(the|this|that|is|are|was|been|has|not|nothing|nobody|with|of|by|before|after|trip|window|hours?)\b/; const leftEnglish = (locale: string, text: string) => (LATIN.includes(locale) ? ENGLISH : /[a-z]{2,} [a-z]{2,}/).test(text.replace(names, "")) || /[A-Z]{3,}|§|[0-9a-f]{8}-/.test(text.replace(names, ""));

  it("have words in every language, whichever sentence a builder writes, and no id in them", () => {
    const lost: string[] = [];
    const say = (text: string) => { for (const locale of OTHERS) { const own = tripNowText(locale, text); if (own === text || leftEnglish(locale, own)) lost.push(`${locale}: ${text} -> ${own}`); } };
    for (const [file, fields, except] of written) {
      const found = keptSentences(file, fields);
      for (const text of found.filter((sentence) => !except.test(sentence) && /[a-z] [a-z]/.test(sentence))) {
        say(text.replace(/\b(plan item|window|commitment|risk|disruption|then) 7/g, `$1 ${UUID}`));
      }
    }
    whole.forEach(say);
    assert.deepEqual(lost, []);
  });

  it("of what a change touches are said clause by clause, also when a title looks like one", () => {
    const english = 'move plan "Tea; no commitment conflict; more"; changes a confirmed plan; 1 reservation(s), 0 transport segment(s), 2 participant(s); no commitment conflict; 1 booking(s) at risk — confirmation required; not every booking was looked at; 2 safety implication(s)';
    assert.equal(impactText("ko", english), "‘Tea; no commitment conflict; more’ 계획 옮기기; 확정된 계획이 바뀌어요; 예약 1건, 이동 구간 0개, 참가자 2명; 정해진 일정과 겹치지 않아요; 영향을 받는 예약 1건, 확인이 필요해요; 모든 예약을 확인하지는 못했어요; 안전에 미치는 영향 2건");
    assert.equal(impactText("zh", `move commitment transport ${UUID}; 0 reservation(s), 1 transport segment(s), 2 participant(s); 3 commitment conflict(s)`), "移动固定安排（交通）；0 个预订，1 段交通，2 位参加者；与固定安排冲突 3 处");
    assert.equal(impactText("en", english), english);
    assert.equal(impactText("ko", "Let's move the museum to Friday"), "Let's move the museum to Friday");
  });

  it("of what a change touches have words in every language, whichever sentences previewImpact writes", () => {
    const at = (hhmm: string) => `2026-03-14T${hhmm}:00.000Z`, people = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`), TITLE = 'Tea. The plan is already confirmed. "Citadel';
    const booking = (id: string, participantIds: string[]) => ({ id, title: null, type: "event", status: "confirmed", startsAt: null, endsAt: null, cancellationDeadlineAt: null, costMinor: null, currency: null, planId: "a", participantIds });
    const ride = (id: string) => ({ id, mode: "taxi", state: "planned", plannedDepartureAt: null, plannedArrivalAt: null, servesId: "a", partySize: null, costMinor: null, currency: null });
    const state = (n: number, title: string | null): ImpactState => ({
      plans: [{ id: "a", title, status: "confirmed", startsAt: at("10:00"), endsAt: at("11:00"), dayDate: "2026-03-14", participantIds: people(n), planScope: "ALL_CREW", confirmed: n > 1 }],
      reservations: people(n).map((id) => booking(`b${id}`, people(n))), reservationsIncomplete: n === 2, transport: people(n).map((id) => ride(`r${id}`)), crewIds: people(n), timezone: "UTC",
      commitments: people(n).map((id) => ({ id: `c${id}`, type: "transport", startsAt: null, requiredArrivalAt: at("23:30"), flexibility: null, participantIds: [] })), safeReturnActiveFor: people(n),
    });
    const lost: string[] = [], seen = new Set<string>();
    for (const n of [0, 1, 2, 5]) for (const title of [TITLE, null]) for (const kind of CHANGE_KINDS) for (const startsAt of [at("12:00"), at("23:15")]) {
      const { summary, crewSummary } = previewImpact({ kind, targetId: kind === "add_plan" ? null : kind === "move_commitment" ? "cp0" : "a", title: kind === "add_plan" ? title : null, startsAt, endsAt: null }, state(n, title), 0);
      assert.equal(impactText("en", summary), summary);
      for (const english of [summary, crewSummary]) for (const locale of OTHERS) {
        seen.add(english);
        const own = impactText(locale, english);
        if ((title !== null && english.includes(TITLE) && !own.includes(TITLE)) || leftEnglish(locale, own.replace(TITLE, ""))) lost.push(`${locale}: ${english} -> ${own}`);
      }
    }
    assert.ok([/ moves "Tea/, / cancels a plan/, / removes "Tea/, / adds a plan/, / a fixed time\. /, / 1 booking, 1 ride and 1 person\./, / 5 people\./, / with 1 fixed time\./, /nothing that is fixed/, /check it first/, /check them first/, /Careful: /, /1 person on it/, /5 people on it/, /late at night/]
      .every((sentence) => [...seen].some((english) => sentence.test(english))), [...seen].join("\n"));
    assert.deepEqual(lost, []);
    assert.equal(impactText("ko", "This moves the museum. It clashes with nothing that is fixed."), "This moves the museum. It clashes with nothing that is fixed.", "somebody's own words");
  });

  it("of a finished trip keep names, and the English draft that a memory is recognized by", () => {
    const draft = { title: "Met the crew at Gate 3" };
    const answer = { candidates: [
      { kind: "regroup_met", title: "Met the crew at Gate 3", memoryDraft: draft }, { kind: "people", title: "1 person you travelled with", memoryDraft: null },
      { kind: "people", title: "3 people you travelled with", memoryDraft: null }, { kind: "stamp", title: "a stamp", memoryDraft: null }, { kind: "place_visited", title: "Citadel", memoryDraft: null },
    ] };
    const titles = (locale: ServerLocale) => memoryCandidatesForReader(locale, answer).candidates.map((one) => one.title);
    assert.deepEqual(titles("ko"), ["Gate 3에서 크루와 만남", "함께 여행한 사람 1명", "함께 여행한 사람 3명", "스탬프", "Citadel"]);
    assert.deepEqual(titles("ar").slice(1, 3), ["شخص واحد سافر معك", "3 أشخاص سافروا معك"]);
    assert.deepEqual(titles("en"), answer.candidates.map((one) => one.title));
    assert.equal(memoryCandidatesForReader("ko", answer).candidates[0]!.memoryDraft, draft);
  });
});

describe("the routes of a running trip", () => {
  let server: Server; let origin = "";
  before(async () => {
    server = createServer(app);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/trips/${TRIP_ID}/`;
  });
  after(() => { server.closeAllConnections(); server.close(); });

  const day = (hhmm: string, on: string) => `${on}T${hhmm}:00.000Z`;
  /** A trip that is under way whenever the test runs: the routes judge on the real clock. */
  const today = new Date().toISOString().slice(0, 10);
  const shifted = (days: number) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  const plan = (id: string, title: string, from: string, to: string): Row => ({
    id, trip_id: TRIP_ID, title, category: "activity", source_type: "manual", status: "confirmed", day_date: shifted(1), starts_at: day(from, shifted(1)), ends_at: day(to, shifted(1)),
    location_name: null, creator_id: OWNER_ID, location_is_private: false, privacy_scope: "crew", plan_scope: "ALL_CREW", removed_at: null,
  });
  function trip(): Record<string, Row[]> {
    const tables = base();
    const [first, second] = tables.trip_commitments as [Row, Row];
    return {
      ...tables,
      trips: [{ ...tables.trips![0], start_date: shifted(-2), end_date: shifted(3) }],
      trip_commitments: [
        { ...first, id: FIRST, type: "lodging", starts_at: day("10:00", shifted(1)) },
        { ...second, id: SECOND, type: "transport", starts_at: null, required_arrival_at: day("10:02", shifted(1)) },
      ],
      trip_risks: [{ id: UUID, trip_id: TRIP_ID, likelihood: "high", impact: "high", status: "open", trigger_json: null, mitigation_json: null }],
      trip_stages: [{ id: "st1", trip_id: TRIP_ID, sequence: 1, starts_at: day("00:00", shifted(-2)), ends_at: day("23:59", shifted(3)), timezone: "Europe/Paris" }],
      trip_plan_items: [plan(WALK, "Old Town", "15:00", "17:00"), plan(TOUR, "Museum", "16:00", "18:00")],
    };
  }
  async function ask(locale: string, path: string, body?: unknown): Promise<any> {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: "Bearer owner-token", "content-type": "application/json", "accept-language": locale },
    });
    const answer = await response.json();
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(answer)}`);
    return answer;
  }
  const install = () => { const client = makeClient(trip()) as any; client.rpc = async () => ({ data: null, error: null }); _setTestClient(client, true); _setTestServiceClient(client); };
  const hangul = /[가-힣]/;
  /** Every text of the pairs is the same sentence: English to one reader, Korean to the next. */
  function saidTwice(english: readonly (string | null | undefined)[], korean: readonly (string | null | undefined)[]): void {
    assert.ok(english.length > 0 && english.length === korean.length, `${english.length} and ${korean.length} texts`);
    english.forEach((text, i) => {
      assert.ok(text && !hangul.test(text), `not English: ${text}`);
      if (process.env.SHOW_TEXTS) console.error(`${text}\n  ${korean[i]}`);
      assert.match(korean[i] ?? "", hangul);
      assert.doesNotMatch((korean[i] ?? "").replace(/Old Town|Museum|UTC/g, ""), /[a-z]{2,} [a-z]{2,}|§/);
    });
  }

  it("today: why the day is what it is, what is wrong and what to decide", async () => {
    install();
    const texts = (answer: any) => [answer.nowState.reason, answer.attention.suppression.detail, ...answer.healthReasons.map((one: any) => one.detail), ...answer.unresolvedActions.map((one: any) => one.detail)];
    const english = await ask("en", "today"), korean = await ask("ko", "today");
    assert.ok(english.healthReasons.length > 1 && english.unresolvedActions.length > 1);
    assert.match(texts(english).join("\n"), /^NO_TIME_TO_TRAVEL: \d+ min of travel /m);
    saidTwice(texts(english), texts(korean));
    // The app decides by these.
    for (const field of ["attention", "nowState"]) assert.deepEqual([korean[field].mode, korean[field].phase], [english[field].mode, english[field].phase]);
    // And it reads the kind, the names and the numbers of a note out of the English beside it. An English answer has none.
    const beside = (answer: any) => [answer.nowState.reasonEn, answer.attention.suppression.detailEn, ...answer.healthReasons.map((one: any) => one.detailEn), ...answer.unresolvedActions.map((one: any) => one.detailEn)];
    assert.deepEqual(beside(korean), texts(english));
    assert.ok(beside(english).every((text) => text === undefined));
  });

  it("free time, the pulse and the timeline", async () => {
    install();
    for (const [path, texts] of [
      ["freedom-windows", (answer: any) => [answer.reading]], ["pulse", (answer: any) => [answer.reading]], ["timeline", (answer: any) => [answer.atRiskReading]],
      ["opportunities", (answer: any) => [answer.reading]], ["bored", (answer: any) => [answer.readings.window, answer.readings.candidates]],
    ] as const) saidTwice(texts(await ask("en", path)), texts(await ask("ko", path)));
  });

  it("a replan, a change tried out and what it touches; what the crew would vote on is still English", async () => {
    install();
    const english = await ask("en", "replan", { day: shifted(1) }), korean = await ask("ko", "replan", { day: shifted(1) });
    const texts = (answer: any) => [answer.diff.summary, ...answer.diff.entries.map((one: any) => one.detail)];
    saidTwice(texts(english), texts(korean));
    assert.deepEqual(korean.diff.entries.map((one: any) => one.detailEn), english.diff.entries.map((one: any) => one.detail));
    assert.deepEqual(korean.diff.proposals, english.diff.proposals);
    assert.equal(korean.reviewToken, english.reviewToken);
    const change = { kind: "cancel_plan", targetId: WALK };
    saidTwice([(await ask("en", "simulate", { change })).simulation.explanation[0]], [(await ask("ko", "simulate", { change })).simulation.explanation[0]]);
    const [preview, own] = [(await ask("en", "proposals/preview", { change })).preview, (await ask("ko", "proposals/preview", { change })).preview];
    saidTwice([preview.summary], [own.summary]);
    assert.deepEqual(own.safetyImplications, preview.safetyImplications);
  });

  it("an idea for free time keeps the English of its lines, line by line", () => {
    const one = { id: "x", explanation: ["45 min of an ideal 90", "serves 2 open goal(s)"] };
    const [opportunity] = opportunitiesForReader("ko", null, { reading: "", windows: [{ executable: [one] }] }).windows[0]!.executable as any[];
    const bored = { timezone: null, candidates: { executable: [one] }, readings: { window: "", candidates: "" } };
    const [now] = boredForReader("ko", bored).candidates!.executable as any[];
    for (const idea of [opportunity, now]) { assert.deepEqual(idea.explanationEn, one.explanation); saidTwice(idea.explanationEn, idea.explanation); }
    assert.equal((boredForReader("en", bored).candidates!.executable as any[])[0].explanationEn, undefined);
  });

  it("the meeting point", async () => {
    install();
    const texts = (answer: any) => answer.meetingPoint.explanation;
    saidTwice(texts(await ask("en", "meeting-point", {})), texts(await ask("ko", "meeting-point", {})));
  });
});

describe("a long text that somebody wrote in place of ours", () => {
  // Whoever makes a proposal sends its summary along, and every reader's language is looked for in it.
  const long = (start: string, more: string) => start + more.repeat(3_000);
  const texts = [
    long("This moves a plan. It clashes with ", "a. "), long('This moves "', '" '), long('This moves "a". ', "It clashes with 2 fixed times. "),
    `${long('This moves "', '" ')}. It clashes with 1 fixed time.`,
  ];
  it("comes back as it is, and at once: the server does nothing else in the meantime", () => {
    for (const text of texts) {
      const start = performance.now();
      assert.equal(impactText("vi", text), text);
      for (const namespace of ["tripNow", "route", "layover", "buddyMoney"]) assert.equal(storedSentences("vi", namespace, text), text, namespace);
      assert.ok(performance.now() - start < 1_500, `${text.slice(0, 40)}: ${performance.now() - start} ms`);
    }
  });
  it("the longest summary of our own is still translated", () => {
    const english = `This moves "${"Museum. ".repeat(24)}". It clashes with 1 fixed time.`;
    assert.ok(english.length > 200);
    assert.notEqual(impactText("vi", english), english);
  });
});
