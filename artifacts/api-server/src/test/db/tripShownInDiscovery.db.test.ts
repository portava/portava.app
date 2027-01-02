/**
 * A public trip can be found until its owner switches that off (the owner's decision of 2026-12-24). The change is
 * 4424_trip_shown_in_discovery.sql; this suite takes it back on the migrated schema and applies it again.
 * Trips are made and changed through the real routes, with the trip kernel on, as in production, and off.
 *
 *   A  found from the start, not while it is private, never again once switched off
 *   B  the change touches nothing but the value that a new trip starts with
 *   C  what a stranger reads of such a trip, and which of its plans
 *   D  whose trips are found by nobody
 *   E  the Passport and the list of a person's trips withhold the dates of a trip ahead, as the trip page does
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/tripShownInDiscovery.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { invalidateDiscoveryTripProjectionFlagCache, readDiscoveryTripSourceDecisions } from "../../lib/discoveryTripProjectionConsumer.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";
import { everyStep } from "../helpers/endOfSuite.js";

const sql = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const [APPLY, UNDO] = [sql("../../migrations/4424_trip_shown_in_discovery.sql"), sql("../../../../../db/rollback/2026-12-26-4424-trip-shown-in-discovery-rollback.sql")];
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe("a public trip is found until its owner switches that off", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, app: PressedApp, owner: PressedUser, stranger: PressedUser, found: string | undefined;
  const one = async (q: string) => (await db.query<any>(q))[0];
  const startsAs = async (): Promise<string> => (await one("SELECT column_default AS d FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'trips' AND column_name = 'show_in_discovery'")).d;
  const shown = async (id: string) => (await one(`SELECT show_in_discovery AS s FROM public.trips WHERE id = '${id}'`)).s;

  before(async () => {
    db = await openPressedLayoverDb();
    found = await startsAs();
    await db.exec(UNDO);
    await productionBaseFlags(db);
    const routers = await Promise.all([import("../../routes/trips.js"), import("../../routes/discoverySearch.js"), import("../../routes/trips-expansion.js"), import("../../routes/passport.js"), import("../../routes/profileTabs.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
    owner = await db.seedUser("owner"); stranger = await db.seedUser("stranger");
  });
  // The database is put back also when a step before it fails.
  after(() => everyStep(() => app?.close(), () => found && db.exec(found === "true" ? APPLY : UNDO), () => db?.close()));

  const create = async (title: string, visibility?: string, startDate = day(30)): Promise<string> => {
    const r = await app.call("POST", "/api/trips", owner, { title, destinationCity: "Tokyo", startDate, endDate: day(34), tripNotes: "Notes are the crew's", ...(visibility ? { visibility } : {}) }, { "Idempotency-Key": randomUUID() });
    assert.equal(r.status, 201, r.raw);
    return r.body.id;
  };
  const save = async (id: string, body: object) => { const r = await app.call("PATCH", `/api/trips/${id}`, owner, body, { "Idempotency-Key": randomUUID() }); assert.equal(r.status, 200, r.raw); };
  const finds = async (word: string): Promise<string[]> => {
    _resetRateLimit();
    const r = await app.call("GET", `/api/discovery/search?type=trips&q=${word}`, stranger);
    assert.equal(r.status, 200, r.raw);
    return r.body.results.map((x: any) => x.id);
  };

  for (const kernelOn of [true, false]) it(`A kernel flag ${kernelOn ? "on" : "off"}: found from the start, not while it is private, never again once switched off`, async () => {
    await db.setFlag("trip_kernel_enabled", kernelOn);
    const word = kernelOn ? "Bukharatrip" : "Khivatrip";
    const before = await create(`${word} before`, "public");
    assert.deepEqual([await shown(before), await finds(word)], [false, []], "as it is without the proposal");

    await db.exec(APPLY);
    try {
      assert.deepEqual([await shown(before), await finds(word)], [false, []], "a trip that exists is not switched on");
      const open = await create(`${word} open`, "public"), quiet = await create(`${word} quiet`, "private"), unsaid = await create(`${word} unsaid`);
      assert.deepEqual([await shown(open), await finds(word)], [true, [open]], "neither the private one nor the one that said nothing");
      await save(quiet, { visibility: "public" });
      assert.deepEqual((await finds(word)).sort(), [open, quiet].sort(), "a private trip that is made public");
      await save(open, { showInDiscovery: false });
      await save(open, { title: `${word} renamed` });
      await save(open, { visibility: "private" });
      await save(open, { visibility: "public" });
      assert.deepEqual([await shown(open), await finds(word)], [false, [quiet]], "off stays off, whatever else is saved");
      assert.equal(await shown(unsaid), true);

      await db.exec(UNDO);
      const later = await create(`${word} later`, "public");
      assert.deepEqual([await shown(later), await shown(quiet)], [false, true], "the way back changes no trip");
    } finally { await db.exec(UNDO); }
  });

  it("B only the default changes, twice is once, the way back is exact, and a copied itinerary is private", async () => {
    const column = async () => (await db.query<any>("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'trips' ORDER BY ordinal_position"));
    const before = await column(), rows = await db.query("SELECT id, show_in_discovery, xmin::text FROM public.trips ORDER BY id");
    await db.exec(APPLY); await db.exec(APPLY);
    try {
      assert.deepEqual(await column(), before.map((c) => c.column_name === "show_in_discovery" ? { ...c, column_default: "true" } : c));
      assert.deepEqual(await db.query("SELECT id, show_in_discovery, xmin::text FROM public.trips ORDER BY id"), rows, "no stored trip is written");
      // A copied itinerary makes its trip inside the database (4292, 4294), the only other door that makes one.
      const copies = await db.query<any>("SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%''CREATE_TRIP''%' AND proname <> 'trip_kernel_execute'");
      assert.deepEqual(copies.map((c) => [c.proname, /'visibility','private'/.test(c.prosrc)]), [["trip_place_snapshot", true]]);
    } finally { await db.exec(UNDO); }
    assert.deepEqual(await column(), before);
  });

  /** With the setting on for new trips, and the flags that production has on. */
  const live = async (projection: boolean, run: () => Promise<void>) => {
    await db.exec(APPLY);
    await db.setFlags({ trip_kernel_enabled: true, trip_absence_guard_enabled: true, discovery_trip_projection_enabled: projection });
    invalidateDiscoveryTripProjectionFlagCache();
    try { await run(); } finally { await db.exec(UNDO); }
  };
  const search = async (type: string, q: string, who: PressedUser | null = stranger) => { _resetRateLimit(); return app.call("GET", `/api/discovery/search?type=${type}&q=${encodeURIComponent(q)}`, who); };

  for (const projection of [true, false]) it(`C a stranger reads the name, the place and the state of the trip, and no date before it begins (read through ${projection ? "the projection, as in production" : "the older way"})`, () => live(projection, async () => {
    const word = projection ? "Merwtrip" : "Nukustrip";
    for (const v of ["private", "buddies", "invite"]) assert.equal(await shown(await create(`${word} ${v}`, v)), true);
    const ahead = await create(`${word} ahead`, "public", day(1)), begun = await create(`${word} begun`, "public", day(-1));
    const cards = (await search("trips", word)).body.results;
    assert.equal(readDiscoveryTripSourceDecisions().at(-1)?.source, projection ? "projection" : "legacy");
    assert.deepEqual(Object.fromEntries(cards.map((c: any) => [c.id, c.startsAt])), { [ahead]: null, [begun]: day(-1) }, "public ones only, and no date of the one ahead");
    const card = cards.find((c: any) => c.id === ahead), { createdAt, recommendationId, ...rest } = card;
    assert.deepEqual(rest, { id: ahead, type: "trips", title: `${word} ahead`, subtitle: "Tokyo", avatarUrl: null, imageUrl: null, fallbackInitials: rest.fallbackInitials, locationPreview: "Tokyo", matchedReason: null, actionState: null,
      privacyState: { isPublic: true }, accessState: { canAccess: true }, destinationRoute: `/trip/${ahead}`, metadata: { ownerId: owner.id, status: "upcoming" }, startsAt: null });
    const suggested = await app.call("GET", `/api/discovery/suggest?q=${word}`, stranger);
    assert.deepEqual([suggested.raw.includes(ahead), suggested.raw.includes(day(1)), suggested.raw.includes("buddies"), suggested.raw.includes("invite")], [true, false, false, false], suggested.raw);
    // Found or not found for a day would tell the day.
    assert.deepEqual((await search("trips", `${word} tomorrow`)).body.results, []);
    const own = (await search("trips", `${word} tomorrow`, owner)).body.results;
    assert.deepEqual(own.map((c: any) => [c.id, c.startsAt]), [[ahead, day(1)]], "the owner finds their own by it, with the date");
    // A date that the owner hides altogether is not told by a word for a time either, also when the trip has begun.
    const hidden = await create(`${word} hidden`, "public", day(0));
    const tonight = async () => (await search("trips", `${word} tonight`)).body.results.map((c: any) => c.id);
    assert.deepEqual(await tonight(), [hidden], "a trip that begins today is found by it");
    await save(hidden, { showExactDates: false });
    assert.deepEqual(await tonight(), []);
    assert.equal((await search("trips", word, null)).status, 401, "not signed in: no search");
    const page = await app.call("GET", `/api/trips/${ahead}`, null);
    assert.deepEqual([page.body.title, page.body.startDate, page.body.endDate, page.body.datesWithheld, page.body.ownerId, page.raw.includes("Notes are")], [`${word} ahead`, null, null, "future_absence", null, false]);
    // The order must not tell it either: of two trips ahead, the newer one is first, whichever begins first.
    const later = await create(`${word} later`, "public", day(20)), sooner = await create(`${word} sooner`, "public", day(2)), last = await create(`${word} last`, "public", day(25));
    assert.deepEqual((await finds(word)).filter((id) => [later, sooner, last].includes(id)), [last, sooner, later]);
  }));

  for (const projection of [true, false]) it(`C of its plans a stranger reads the name, never a private one, a place kept private, one for chosen people or a layover (${projection ? "projection" : "older way"})`, () => live(projection, async () => {
    const word = projection ? "Urgenchplan" : "Termezplan", trip = await create(`${word} trip`, "public", day(1)), friend = await db.seedUser("friend");
    await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${trip}', '${friend.id}', 'member', 'accepted')`);
    const add = async (title: string, more: object) => {
      const r = await app.call("POST", `/api/trips/${trip}/plan/items`, owner, { title: `${word} ${title}`, category: "activity", startsAt: `${day(2)}T10:00:00Z`, locationName: "Teahouse at 5 Silk Road", lat: 39.65, lng: 66.97, notes: "Ask for Aziz", ...more }, { "Idempotency-Key": randomUUID() });
      assert.equal(r.status, 201, r.raw);
    };
    await add("crew", {}); await add("private", { privacyScope: "private" }); await add("private place", { locationIsPrivate: true });
    await db.exec(`INSERT INTO public.trip_plan_items (trip_id, creator_id, title, category, source_type, source_id) VALUES ('${trip}', '${owner.id}', '${word} layover', 'transport', 'layover_session', '${randomUUID()}');
      WITH plan AS (INSERT INTO public.trip_plan_items (trip_id, creator_id, title, privacy_scope, location_is_private) VALUES ('${trip}', '${owner.id}', '${word} chosen', 'selected_participants', false) RETURNING id)
      INSERT INTO public.trip_plan_item_audience (plan_item_id, trip_id, member_id, added_by) SELECT id, '${trip}', '${friend.id}', '${owner.id}' FROM plan`);
    assert.equal((await one(`SELECT count(*)::int AS n FROM public.trip_plan_items WHERE trip_id = '${trip}' AND removed_at IS NULL`)).n, 5);
    const r = await search("plans", word);
    assert.deepEqual(r.body.results.map((x: any) => x.title), [`${word} crew`]);
    for (const secret of ["Teahouse", "39.65", "66.97", "Aziz", day(1), day(2)]) assert.ok(!r.raw.includes(secret), `${secret} in ${r.raw}`);
    for (const when of ["tomorrow", "this weekend", "next week"]) assert.deepEqual((await search("plans", `${word} ${when}`)).body.results, [], `a word for a time does not tell the trip's date: ${when}`);
    assert.equal((await search("plans", `${word} tomorrow`, owner)).body.results.length, 5, "the owner finds their own by it");
    const adder = (state: string) => `INSERT INTO public.user_account_states (user_id, state, set_by) VALUES ('${friend.id}', '${state}', '${owner.id}')`;
    await db.exec(`UPDATE public.trip_plan_items SET creator_id = '${friend.id}' WHERE trip_id = '${trip}' AND title = '${word} crew'`);
    assert.equal((await search("plans", word)).body.results.length, 1);
    await db.exec(adder("banned"));
    assert.deepEqual((await search("plans", word)).body.results, [], "a plan that a banned person added");
    await db.exec(`DELETE FROM public.user_account_states WHERE user_id = '${friend.id}'`);
    assert.equal((await app.call("GET", `/api/trips/${trip}/plan`, stranger)).status, 403);
    await save(trip, { showInDiscovery: false });
    assert.deepEqual((await search("plans", word)).body.results, []);
  }));

  it("D nobody finds the trip or its plans when the owner is blocked, blocks, is banned, suspended, deactivated, on the way out or restricted by age", () => live(true, async () => {
    const word = "Andijantrip", trip = await create(word, "public");
    const plan = await app.call("POST", `/api/trips/${trip}/plan/items`, owner, { title: `${word} walk`, category: "activity" }, { "Idempotency-Key": randomUUID() });
    assert.equal(plan.status, 201, plan.raw);
    const both = async () => [await finds(word), (await search("plans", word)).body.results.map((x: any) => x.id)];
    const open = [[trip], [plan.body.id]];
    const account = (status: string) => `UPDATE public.profiles SET account_status = '${status}' WHERE id = '${owner.id}'`;
    const state = (kind: string, until = "NULL") => `INSERT INTO public.user_account_states (user_id, state, expires_at, set_by) VALUES ('${owner.id}', '${kind}', ${until}, '${stranger.id}')`;
    const noState = `DELETE FROM public.user_account_states WHERE user_id = '${owner.id}'`, noBlock = `DELETE FROM public.blocks WHERE '${owner.id}' IN (blocker_id, blocked_id)`;
    const age = (on: boolean) => `INSERT INTO public.user_privacy_settings (user_id, age_restriction_enabled) VALUES ('${owner.id}', ${on}) ON CONFLICT (user_id) DO UPDATE SET age_restriction_enabled = ${on}`;
    for (const [why, close, reopen] of [
      ["the owner blocked them", `INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${owner.id}', '${stranger.id}')`, noBlock],
      ["they blocked the owner", `INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${stranger.id}', '${owner.id}')`, noBlock],
      ["banned", state("banned"), noState], ["suspended", state("suspended", "now() + interval '1 day'"), noState],
      ["deactivated", account("deactivated"), account("active")], ["waiting for deletion", account("pending_deletion"), account("active")],
      ["restricted by age", age(true), age(false)],
    ] as const) {
      assert.deepEqual(await both(), open, `before: ${why}`);
      await db.exec(close);
      try { assert.deepEqual(await both(), [[], []], why); } finally { await db.exec(reopen); }
    }
    await db.exec(state("suspended", "now() - interval '1 minute'"));
    assert.deepEqual(await both(), open, "a suspension that is over");
  }));

  it("E a person's Passport and trip list do not tell a stranger when a trip ahead begins; the person, the crew and a trip that has begun keep the dates", () => live(true, async () => {
    const host = await db.seedUser("host"), friend = await db.seedUser("crew"), word = "Kokandtrip";
    const make = async (title: string, start: string, visibility = "public") => {
      const r = await app.call("POST", "/api/trips", host, { title: `${word} ${title}`, destinationCity: "Tokyo", destinationCountry: "Japan", startDate: start, endDate: day(34), visibility }, { "Idempotency-Key": randomUUID() });
      assert.equal(r.status, 201, r.raw); return r.body.id as string;
    };
    const ahead = await make("ahead", day(1)), later = await make("later", day(20)), sooner = await make("sooner", day(3)), buddies = await make("buddies", day(1), "buddies"), begun = await make("begun", day(-1));
    await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${ahead}', '${friend.id}', 'member', 'accepted');
      INSERT INTO public.events (host_id, title, city, starts_at, state, visibility, trip_id) VALUES ('${host.id}', 'Lantern evening', 'Tokyo', '${day(2)}T18:00:00Z', 'open', 'public', '${ahead}');`);
    const plans = async (who: PressedUser | null) => {
      const r = await app.call("GET", `/api/passport/${host.id}/projection`, who); assert.equal(r.status, 200, r.raw);
      return { raw: r.raw, dates: Object.fromEntries(r.body.projection.upcomingPlans.map((p: any) => [p.tripId, p.startDate])) };
    };
    const journeys = async (who: PressedUser | null) => {
      const r = await app.call("GET", `/api/passport/${host.id}/journeys`, who); assert.equal(r.status, 200, r.raw);
      const all = r.body.journeys.years.flatMap((y: any) => y.countries.flatMap((c: any) => c.cities.flatMap((x: any) => x.journeys)));
      return { raw: r.raw, all: Object.fromEntries(all.map((j: any) => [j.tripId, [j.startDate, j.endDate, j.year, j.durationLabel, j.events.length]])) as Record<string, any[]> };
    };
    const list = async (who: PressedUser | null, more = "") => { const r = await app.call("GET", `/api/users/${host.id}/trips${more}`, who); assert.equal(r.status, 200, r.raw); return r; };
    const dates = (r: any) => Object.fromEntries(r.body.items.map((t: any) => [t.id, t.startDate]));
    const tells = (raw: string) => [day(1), day(2), day(3), day(20)].filter((d) => raw.includes(d));

    for (const who of [stranger, null]) {
      const p = await plans(who);
      assert.deepEqual([p.dates[ahead], p.dates[later], p.dates[begun], tells(p.raw)], [null, null, day(-1), []], who ? "stranger" : "not signed in");
      const l = await list(who);
      assert.deepEqual([dates(l), tells(l.raw)], [{ [ahead]: null, [later]: null, [sooner]: null, [begun]: day(-1) }, []]);
    }
    assert.equal((await plans(stranger)).dates[buddies] ?? null, null);
    const strange = await journeys(stranger);
    assert.deepEqual([strange.all[ahead], tells(strange.raw)], [[null, null, null, null, 0], []], "nor the year, the length or an evening on it");
    assert.equal(strange.all[begun]![0], day(-1));
    // The order and the place in the list where the next page begins do not tell it either.
    const page = await list(stranger, "?limit=2");
    assert.deepEqual([page.body.items.map((t: any) => t.id), tells(JSON.stringify(page.body))], [[begun, sooner], []]);

    assert.deepEqual([(await plans(host)).dates[ahead], (await journeys(host)).all[ahead], dates(await list(host))[ahead]], [day(1), [day(1), day(34), Number(day(1).slice(0, 4)), "34 days", 1], day(1)], "the person");
    const crew = [(await plans(friend)).dates, (await journeys(friend)).all, dates(await list(friend))] as const;
    assert.deepEqual([crew[0][ahead], crew[1][ahead]![0], crew[2][ahead]], [day(1), day(1), day(1)], "somebody on that trip");
    assert.deepEqual([crew[0][later], crew[1][later]![0], crew[2][later]], [null, null, null], "but not of the person's other trips");
    // Which journey stands out does not tell the length: the long trip ahead counts no more than a short one.
    const featured = async () => (await app.call("GET", `/api/passport/${host.id}/projection`, stranger)).body.projection.featuredJourney?.tripId ?? null;
    const before = await featured();
    await db.exec(`UPDATE public.trips SET end_date = end_date + 900 WHERE id = '${later}'`);
    assert.equal(await featured(), before);
    // An older trip can lack the row that says its organizer is on it.
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${ahead}' AND user_id = '${host.id}'`);
    assert.equal(Object.fromEntries((await app.call("GET", `/api/passport/${friend.id}/projection`, host)).body.projection.upcomingPlans.map((p: any) => [p.tripId, p.startDate]))[ahead], day(1), "the organizer, on the Passport of somebody on the trip");
    await db.setFlag("trip_absence_guard_enabled", false);
    assert.deepEqual([(await plans(stranger)).dates[ahead], dates(await list(stranger))[ahead]], [day(1), day(1)], "with the guard off, as before");
  }));
});
