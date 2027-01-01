/**
 * Migration 4335 on the full local chain: the reviewed-hours view, read the way
 * the product reads it (readVenueReviews as service_role), through publication,
 * closure, withdrawal, expiry, every way a place leaves view, lost permission,
 * rollback and reapplication. No PostgREST here: psql stands in for it.
 *
 * Run with LOCAL_DB_URL set:
 *   node --import tsx/esm --test src/test/db/venueSchedules.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { HAVE_DB, asUser, deleteUser, exec, jsonLiteral, psql, rows, scalar, seedUser } from "./localDb.ts";
import { compileExperiences } from "../../domain/trips/services/TripExperienceCompiler.js";
import { checkProposedVenue, readVenueReviews } from "../../domain/trips/services/ReviewedVenueHours.js";

const VIEW = "trip_opportunity_place_reviews";
const MIGRATION = readFileSync(new URL("../../migrations/4335_trip_reviewed_hours.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(new URL("../../../../../db/rollback/2026-12-16-4335-trip-reviewed-hours-rollback.sql", import.meta.url), "utf8");

describe("4335 reviewed venue hours", { skip: !HAVE_DB && "no LOCAL_DB_URL" }, () => {
  const place = randomUUID(), neighbour = randomUUID(), survivor = randomUUID();
  let admin = "", viewer = "", revision = 0;
  const iso = (minutes: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + minutes * 60_000).toISOString();
  const hours = (opens: number, closes: number) => ({ zone: "UTC", from: iso(-60), until: iso(600), windows: [{ opensAt: iso(opens), closesAt: iso(closes) }] });
  const CLOSED = () => ({ zone: "UTC", from: iso(-60), until: iso(600), windows: [] });

  /** supabase-js's answer shape over psql, as service_role. */
  function service(fixtures: Record<string, any> = {}): any {
    return { from(table: string) {
      let cols = "*"; let ids: string[] = []; let column = ""; let placeOnly = false;
      const q: any = {
        select: (c: string) => { cols = c; return q; },
        in: (key: string, v: string[]) => {
          assert.equal(key, table === "places" ? "id" : "place_id", table);
          column = key; ids = v; return q;
        },
        eq: (key: string, value: string) => {
          if (table === "discovery_menu_visits") {
            assert.deepEqual([key, value], ["kind", "place"]);
            placeOnly = true;
          }
          return q;
        },
        maybeSingle: async () => ({ data: fixtures[table] ?? null, error: null }),
        limit: async (n: number) => {
          assert.ok(column && ids.length);
          if (table === "discovery_menu_visits") assert.ok(placeOnly);
          const r = psql(`\\set VERBOSITY verbose\nSET ROLE service_role;\nSELECT coalesce(json_agg(t.*),'[]')::text FROM (SELECT ${cols} FROM public.${table} WHERE ${column} IN (${ids.map((x) => `'${x}'`).join(",")})${placeOnly ? " AND kind='place'" : ""} LIMIT ${n}) t;`);
          if (r.status !== 0) return { data: null, error: { code: /ERROR:\s+([0-9A-Z]{5}):/.exec(r.stderr)?.[1] ?? "unknown", message: r.stderr } };
          return { data: JSON.parse(r.stdout), error: null };
        } };
      return q;
    } };
  }
  const read = (ids = [place]) => readVenueReviews(service(), ids, Date.now(), true);
  function publish(opening_hours: unknown, over: Record<string, unknown> = {}, target = place): string | null {
    const version = scalar(`SELECT to_json(updated_at)#>>'{}' FROM public.places WHERE id='${target}'`);
    const s = Math.floor(Date.now() / 1000);
    const terms = { place: target, receipt: "synthetic review", revision: ++revision, object_revision: version, place_revision: version, observed_s: s - 5, until_s: s + 3600,
      available_from_s: s, available_until_s: s + 7200, duration_s: 1800, capacity: 4, party: 2, currency: "USD", cost_minor: 0, availability: "PASS", safety: "PASS",
      categories: ["culture"], channels: ["nearby"], requirements: ["step_free"], quality_bp: 7000, exposures: 0, successes: 0, trend_bp: 0,
      ...(opening_hours === undefined ? {} : { opening_hours }), ...over };
    return exec(`SET LOCAL ROLE service_role;\nSELECT public.publish_discovery_menu_visit('${admin}','place','${target}','${randomUUID()}',${jsonLiteral(terms)});`, { single: true })[0] ?? null;
  }

  before(() => {
    admin = seedUser("venue_admin"); viewer = seedUser("venue_viewer");
    exec(`UPDATE public.profiles SET role='admin' WHERE id='${admin}';
      INSERT INTO public.places(id,name,normalized_name,city,updated_at) VALUES ${[place, neighbour, survivor].map((id) => `('${id}','Synthetic venue','synthetic venue','Testville',now()-interval '1 hour')`).join(",")};`);
  });
  after(() => {
    if (scalar(`SELECT to_regclass('public.${VIEW}') IS NULL`) === "t") exec(MIGRATION);
    exec(`DELETE FROM public.hidden_gems WHERE name='Synthetic gem'; UPDATE public.places SET merged_into_place_id=NULL WHERE id='${place}';
      DELETE FROM public.event_menu_publications WHERE actor='${admin}'; DELETE FROM public.places WHERE id IN ('${place}','${neighbour}','${survivor}');`);
    deleteUser(admin); deleteUser(viewer);
  });

  it("a published schedule belongs to its own place; a new revision replaces it; a closure is a schedule; a review without hours withdraws it", async () => {
    const open = hours(-30, 300);
    assert.equal(publish(open), "published");
    let got = await read([place, neighbour]);
    assert.deepEqual([...got.schedules], [[place, open]]);
    assert.deepEqual([...got.access.keys()], [place]); assert.equal(got.unread.size, 0);
    revision -= 1; // the same revision again must not overwrite
    assert.equal(publish(CLOSED()), "conflict");
    assert.deepEqual((await read()).schedules.get(place), open);
    const closed = CLOSED();
    assert.equal(publish(closed), "published"); assert.deepEqual((await read()).schedules.get(place), closed);
    assert.equal(publish(undefined), "published");
    got = await read();
    assert.deepEqual([got.schedules.size, got.unread.size, got.access.size], [0, 0, 1], "withdrawn hours are absent, and access stands on its own");
  });

  it("the moment a place or its review leaves view, so do its hours", async () => {
    publish(hours(-30, 300));
    const gem = `INSERT INTO public.hidden_gems(name,category,city,canonical_place_id,sensitivity_level) VALUES('Synthetic gem','viewpoint','Testville','${place}','approximate')`;
    for (const change of [
      `UPDATE public.places SET updated_at=updated_at+interval '1 second' WHERE id='${place}'`,
      `UPDATE public.places SET status='temporarily_closed' WHERE id='${place}'`,
      `UPDATE public.places SET moderation_status='withheld' WHERE id='${place}'`,
      `UPDATE public.places SET merged_into_place_id='${survivor}' WHERE id='${place}'`,
      `UPDATE public.discovery_menu_visits SET terms=jsonb_set(terms,'{until_s}',to_jsonb(floor(extract(epoch FROM now()))::bigint)) WHERE object_id='${place}'`,
      `UPDATE public.discovery_menu_visits SET terms=jsonb_set(terms,'{safety}','"FAIL"') WHERE object_id='${place}'`,
      gem,
      `DELETE FROM public.places WHERE id='${place}'`,
    ]) {
      const left = exec(`BEGIN;\nSET LOCAL ROLE service_role;\nSELECT count(*) FROM public.${VIEW} WHERE place_id='${place}';\nRESET ROLE;\n${change};\nSET LOCAL ROLE service_role;\nSELECT count(*) FROM public.${VIEW} WHERE place_id IN ('${place}','${survivor}');\nROLLBACK;`);
      assert.deepEqual(left, ["1", "0"], change);
    }
    assert.equal((await read()).schedules.size, 1, "every change was rolled back");
  });

  it("a replan accepted after the venue closed, was hidden or lost its view is refused by the same read", async () => {
    const idea = randomUUID(), trip = randomUUID();
    const proposal = { status: "pending", payload_json: { source: "replan", op: "add", title: "Museum", experienceId: `fw:A:B:${idea}`, plan: { starts_at: iso(60), ends_at: iso(150) } } };
    const check = () => checkProposedVenue(service({ trip_proposals: proposal, trip_saved_places: { id: idea, place_id: place, place_name: "Museum", place_type: "museum" } }), trip, randomUUID(), Date.now());
    publish(hours(-30, 300)); assert.deepEqual(await check(), { ok: true });
    publish(CLOSED()); assert.equal((await check()).ok, false);
    publish(hours(-30, 300)); assert.deepEqual(await check(), { ok: true });
    exec(`UPDATE public.places SET moderation_status='withheld' WHERE id='${place}'`);
    try { assert.equal((await check()).ok, false); } finally { exec(`UPDATE public.places SET moderation_status='visible' WHERE id='${place}'`); }
    exec(`REVOKE SELECT ON public.${VIEW} FROM service_role`);
    try { const r = await check(); assert.ok(!r.ok && r.unread); } finally { exec(`GRANT SELECT ON public.${VIEW} TO service_role`); }
  });

  it("a park is refused once it is closed, withheld or merged, or its review is no longer current (D5-1)", async () => {
    const idea = randomUUID();
    const proposal = { status: "pending", payload_json: { source: "replan", op: "add", title: "Park", experienceId: `fw:A:B:${idea}`, plan: { starts_at: iso(60), ends_at: iso(150) } } };
    const check = (at: string) => checkProposedVenue(service({ trip_proposals: proposal, trip_saved_places: { id: idea, place_id: at, place_name: "Park", place_type: "park" } }), randomUUID(), randomUUID(), Date.now());
    // The neighbour was never reviewed, so only its registry state can refuse it.
    assert.deepEqual(await check(neighbour), { ok: true });
    for (const [change, undo] of [["status='temporarily_closed'", "status='active'"], ["moderation_status='withheld'", "moderation_status='visible'"], [`merged_into_place_id='${survivor}'`, "merged_into_place_id=NULL"]]) {
      exec(`UPDATE public.places SET ${change} WHERE id='${neighbour}'`);
      try { const r = await check(neighbour); assert.ok(!r.ok && !r.unread, change); } finally { exec(`UPDATE public.places SET ${undo} WHERE id='${neighbour}'`); }
    }
    assert.deepEqual(await check(neighbour), { ok: true });
    publish(hours(-30, 300)); assert.deepEqual(await check(place), { ok: true });
    exec(`UPDATE public.discovery_menu_visits SET terms=jsonb_set(terms,'{until_s}',to_jsonb(floor(extract(epoch FROM now()))::bigint)) WHERE object_id='${place}'`);
    const expired = await check(place); assert.ok(!expired.ok && !expired.unread);
  });

  it("only the service role reads it, nobody writes it, and a lost grant is unread rather than empty", async () => {
    for (const who of ["anon", "authenticated"]) assert.equal(scalar(`SELECT has_table_privilege('${who}','public.${VIEW}','SELECT')`), "f", who);
    assert.throws(() => asUser(viewer, `SELECT * FROM public.${VIEW};`), /permission denied/);
    for (const right of ["INSERT", "UPDATE", "DELETE"]) assert.equal(scalar(`SELECT has_table_privilege('service_role','public.${VIEW}','${right}')`), "f", right);
    publish(hours(-30, 300));
    exec(`REVOKE SELECT ON public.${VIEW} FROM service_role`);
    try {
      const got = await read();
      assert.deepEqual([[...got.unread], got.schedules.size, got.access.size], [[place], 0, 0]);
    } finally { exec(`GRANT SELECT ON public.${VIEW} TO service_role`); }
    assert.equal((await read()).schedules.size, 1);
  });

  it("rolling 4335 back keeps access and the reviewed terms and leaves hours unknown; reapplying restores the same schedule", async () => {
    const open = hours(-30, 300); publish(open);
    const definition = scalar(`SELECT md5(pg_get_viewdef('public.${VIEW}'::regclass))`);
    const grants = () => rows(`SELECT grantee,privilege_type FROM information_schema.role_table_grants WHERE table_name='${VIEW}' AND grantee<>'postgres' ORDER BY 1,2`);
    const before = grants(); assert.deepEqual(before, [{ grantee: "service_role", privilege_type: "SELECT" }]);
    exec(ROLLBACK);
    const gone = await read();
    assert.deepEqual([gone.schedules.size, gone.unread.size, gone.access.get(place)?.verified], [0, 0, ["step_free"]]);
    assert.equal(scalar(`SELECT terms ? 'opening_hours' FROM public.discovery_menu_visits WHERE object_id='${place}'`), "t");
    exec(MIGRATION);
    assert.equal(scalar(`SELECT md5(pg_get_viewdef('public.${VIEW}'::regclass))`), definition);
    assert.deepEqual(grants(), before);
    assert.deepEqual((await read()).schedules.get(place), open);
  });

  it("300 places are read in full: the schedule of the last one is not dropped", async () => {
    publish(CLOSED());
    const ids = [...Array.from({ length: 299 }, () => randomUUID()), place];
    const got = await read(ids);
    assert.deepEqual(got.schedules.get(place)?.windows, []); assert.equal(got.unread.size, 0);
  });

  it("visitor center offers and a pending visit follow the same stored hours through withdrawal and rollback", async () => {
    const idea = randomUUID(), trip = randomUUID(), id = randomUUID(), title = "Synthetic Visitor Center";
    const start = iso(5), end = iso(65);
    const check = (type: string, ends = end) => checkProposedVenue(service({
      trip_proposals: { status: "pending", payload_json: { source: "replan", op: "add", title, experienceId: `fw:A:B:${idea}`,
        plan: { starts_at: start, ends_at: ends } } },
      trip_saved_places: { id: idea, place_id: place, place_name: title, place_type: type },
    }), trip, id, Date.now());
    async function expectHours(visible: boolean) {
      const got = await read();
      assert.equal(got.schedules.has(place), visible);
      assert.equal(got.lapsed.has(place) || got.unread.has(place), false);
      assert.equal(got.access.has(place), true);
      for (const type of ["visitor_center", "Visitor Centre", "visitor-center", "park"]) {
        const allowed = visible || type === "park";
        const result = compileExperiences({
          now: Date.parse(start), origin: { lat: 0, lng: 0 }, participants: [{ userId: admin }],
          liveSignals: [], goals: [], preferences: {}, nextCommitment: null, travel: { minutes: () => ({ minutes: 0, mode: "walk" }) },
          window: { id: "fixture", position: "between", beginsAt: start, endsAt: iso(245), durationMinutes: 240,
            origin: null, requiredDestination: null, participants: [admin], hardConstraints: [], confidence: "HIGH", certified: true, reservedMinutes: 0,
            afterCommitmentId: null, beforeCommitmentId: null },
          candidates: [{ id: idea, placeId: place, placeType: type, name: title, point: { lat: 0, lng: 0 }, source: "test",
            reviewedHours: got.schedules.get(place), hoursUnread: got.unread.has(place), reviewLapsed: got.lapsed.has(place),
            liveConditions: { queueWaitMinutes: 15 }, properties: { minimumMinutes: 30, idealMinutes: 60 } }],
        }).experiences[0]!;
        assert.equal(result.verdict, allowed ? "EXECUTABLE" : "UNCERTAIN", type);
        if (!allowed) assert.ok(result.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
        const decision = await check(type);
        assert.equal(decision.ok, allowed, type);
        if (!decision.ok) assert.equal(decision.unread, false);
      }
      assert.equal((await check("visitor_center", iso(201))).ok, false);
    }
    assert.equal(publish(hours(-30, 200)), "published");
    await expectHours(true);
    exec(ROLLBACK);
    try { await expectHours(false); } finally { exec(MIGRATION); }
    await expectHours(true);
    assert.equal(publish(undefined), "published");
    await expectHours(false);
    exec(ROLLBACK);
    try { await expectHours(false); } finally { exec(MIGRATION); }
    await expectHours(false);
  });
});
