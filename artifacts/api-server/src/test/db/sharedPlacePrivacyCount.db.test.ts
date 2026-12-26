/**
 * The count of rows that should not be on the shared lists, and the proposed
 * clean-up (sql/audits/shared-place-privacy-*.sql), run on a database filled the
 * way the server filled it BEFORE the repair: every post left a place and a
 * public reference, whoever may see it.
 *
 * Three claims, each checked against the tables:
 *   - the SQL and the server judge every post alike (mayListPlace is asked about
 *     the same rows), so the count is a count of what the server would refuse;
 *   - the count prints numbers and fixed labels only;
 *   - the clean-up changes nothing as written, and once committed takes exactly
 *     what was counted.
 *
 * All names are invented and every point is in open ocean.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import { KEEPS_A_PLACE as BOTH_SEE, ONLY_THE_CLEANUP_SEES } from "./placeDependents.js";
import { mayListPlace, type PostPlaceRow } from "../../lib/places/postPlace.js";

const KEEPS_A_PLACE = [...BOTH_SEE, ...ONLY_THE_CLEANUP_SEES];
const sqlFile = (name: string) => readFileSync(new URL(`../../../sql/audits/${name}`, import.meta.url), "utf8");
const COUNT = sqlFile("shared-place-privacy-count.sql");
const CLEANUP = sqlFile("shared-place-privacy-cleanup.proposal.sql");
const TOWN = "Testhaven";

describe("the count of existing rows, and the clean-up it proposes", { skip: PRESSED_SKIP_REASON || (process.env.LOCAL_DB_URL ? false : "psql runs the files as an operator would; it needs LOCAL_DB_URL") }, () => {
  let db: PressedDb;
  const people: Record<string, string> = {};
  /** label -> the overrides that make this post one the server lists, or not. */
  const cases: Record<string, { why: string | null; cols: Record<string, string>; author?: string }> = {
    "shown at once": { why: null, cols: {} },
    "published at its time": { why: null, cols: { location_privacy_mode: "'delayed_until_time'", published_at: "now()" } },
    "private": { why: "the post is private", cols: { visibility: "'private'" } },
    "trip": { why: "the post is for a trip only", cols: { visibility: "'trip_only'", trip_id: "TRIP" } },
    "followers": { why: "the post is for followers only", cols: { visibility: "'followers_only'" } },
    "waiting for the exit": { why: "the post is held back or under review", cols: { location_privacy_mode: "'delayed_until_exit'", post_status: "'pending_location_exit'" } },
    "under review": { why: "the post is held back or under review", cols: { post_status: "'pending_safety_review'" } },
    "hidden by a moderator": { why: "the post is deleted, hidden or reported", cols: { status: "'hidden'" } },
    "deleted": { why: "the post is deleted, hidden or reported", cols: { status: "'deleted'", deleted_at: "now()" } },
    "released after the exit": { why: null, cols: { location_privacy_mode: "'delayed_until_exit'", published_at: "now()" } },
    "released after the exit, days ago": { why: null, cols: { location_privacy_mode: "'delayed_until_exit'", published_at: "now() - interval '3 days'" } },
    "city only": { why: "the post does not show its place", cols: { location_privacy_mode: "'city_only'" } },
    "location taken off": { why: "the post does not show its place", cols: { location_privacy_mode: "'hidden'" } },
    "one country": { why: "the post is limited by country or age", cols: { geo_restriction: "'XN'" } },
    "adults": { why: "the post is limited by country or age", cols: { age_restriction_enabled: "true" } },
    "gps": { why: "the phone's own position, not a venue", cols: { location_source: "'gps'", user_gps_lat: "-31.2", user_gps_lng: "-98.1" } },
    "gps, no fix kept": { why: "the phone's own position, not a venue", cols: { location_source: "'gps'" } },
    "a venue, vouched for by the phone": { why: null, cols: { location_source: "'gps'", user_gps_lat: "-31.2003", user_gps_lng: "-98.1" } },
    "current location": { why: "the phone's own position, not a venue", cols: { location_name: "' Current  Location '" } },
    "coordinates": { why: "the phone's own position, not a venue", cols: { location_name: "'-31.2468, -98.1358'" } },
    "town and country": { why: "the town itself, not a venue", cols: { location_name: `'City of ${TOWN}, Nowhere'` } },
    "town in another script": { why: "the town itself, not a venue", cols: { location_name: "'試験港'", location_city: "'試験港'" } },
    "a venue in another script": { why: null, cols: { location_name: "'灯籠売店'", location_city: "'試験港'" } },
    "private account": { why: "the author's account is private or restricted", cols: {}, author: "shy" },
    "suspended account": { why: "the author's account is private or restricted", cols: {}, author: "suspended" },
    "deactivated account": { why: "the author's account is private or restricted", cols: {}, author: "gone" },
  };
  const postIds: Record<string, string> = {};
  const placeIds: Record<string, string> = {};

  async function place(label: string, name: string, at: number): Promise<string> {
    const id = placeIds[label] = randomUUID();
    await db.exec(`INSERT INTO public.places(id, name, normalized_name, latitude, longitude, city) VALUES (${lit(id)}, ${lit(name)}, 'synthetic', ${-31.246813 - at / 100}, -98.135792, ${lit(TOWN)})`);
    return id;
  }
  const reference = (placeId: string, provider: string, key: string) =>
    db.exec(`INSERT INTO public.external_place_references(place_id, provider, provider_place_id) VALUES (${lit(placeId)}, ${lit(provider)}, ${lit(key)})`);

  before(async () => {
    db = await openPressedLayoverDb();
    for (const who of ["open", "shy", "suspended", "gone", "neighbour"]) people[who] = (await db.seedUser(`count-${who}`)).id;
    const trip = randomUUID();
    await db.exec(`UPDATE public.profiles SET is_private = true WHERE id = ${lit(people.shy!)};
      UPDATE public.profiles SET account_status = 'deactivated' WHERE id = ${lit(people.gone!)};
      INSERT INTO public.user_account_states(user_id, state) VALUES (${lit(people.suspended!)}, 'suspended');
      INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(trip)}, ${lit(people.open!)}, 'Synthetic trip', ${lit(TOWN)}, 'Nowhere')`);
    let n = 0;
    for (const [label, c] of Object.entries(cases)) {
      const id = postIds[label] = randomUUID();
      const placeId = await place(label, `Kiosk ${n}`, n++);
      const cols: Record<string, string> = {
        id: lit(id), author_id: lit(people[c.author ?? "open"]!), content: "'synthetic'", visibility: "'public'", status: "'active'", post_status: "'published'",
        location_source: "'manual'", location_name: lit(`Kiosk ${n}`), location_city: lit(TOWN), location_country: "'Nowhere'", location_lat: "-31.2", location_lng: "-98.1",
        canonical_place_id: lit(placeId), ...c.cols,
      };
      await db.exec(`INSERT INTO public.posts(${Object.keys(cols).join(", ")}) VALUES (${Object.values(cols).join(", ").replace("TRIP", lit(trip))})`);
      await reference(placeId, "user", `post:${id}`);
    }
    await reference(await place("post gone", "Kiosk of nobody", 40), "user", `post:${randomUUID()}`);
    // two private posts by two people stand behind one place, and one of the two reviewed it
    await db.exec(`UPDATE public.external_place_references SET place_id = ${lit(placeIds["city only"]!)} WHERE provider_place_id = ${lit(`post:${postIds["private account"]}`)};
      INSERT INTO public.reviews(reviewer_id, entity_type, entity_id, rating) VALUES (${lit(people.shy!)}, 'place', ${lit(placeIds["city only"]!)}, 5)`);
    // a post that is gone, beside the trip's: its unknown author must not hide the neighbour's review
    await reference(placeIds["trip"]!, "user", `post:${randomUUID()}`);
    // the same, but there is more to each of these places: every one of them must stay
    for (const [i, [what, sql]] of KEEPS_A_PLACE.entries()) {
      const placeId = await place(what, `Kiosk K${i}`, 50 + i);
      await reference(placeId, "user", `post:${randomUUID()}`);
      await db.exec(sql({ placeId, author: people.open!, somebodyElse: people.neighbour!, tripId: trip }));
    }
    // the same leak, but the place is not only this post's
    await reference(await place("also a provider's", "Listed Kiosk", 41), "fsq", "fsq-424242");
    await reference(placeIds["also a provider's"]!, "user", `post:${postIds["private"]}-copy`);
    await db.exec(`UPDATE public.external_place_references SET place_id = ${lit(placeIds["also a provider's"]!)} WHERE provider_place_id = ${lit(`post:${postIds["followers"]}`)}`);
    await db.exec(`INSERT INTO public.reviews(reviewer_id, entity_type, entity_id, rating) VALUES (${lit(people.neighbour!)}, 'place', ${lit(placeIds["trip"]!)}, 5), (${lit(people.open!)}, 'place', ${lit(placeIds["private"]!)}, 5)`);
    // towns
    const town = (name: string, lat: string, lng: string, ids = "{}", kind = "city") =>
      db.exec(`INSERT INTO public.canonical_locations(kind, name, normalized_name, display_name, lat, lng, provider_ids) VALUES (${lit(kind)}, ${lit(name)}, ${lit(name.toLowerCase())}, ${lit(name)}, ${lat}, ${lng}, ${lit(ids)}::jsonb)`);
    await town("Phoneton", "-41.234567", "-120.765432");
    await town("Roundton", "-41.23", "-120.77");
    await town("Providerton", "-12.345678", "-101.234567", '{"nominatim":"1"}');
    await town("Coarseton", "-12.35", "-101.23", '{"nominatim":"2"}');
    await town("Lisbon", "38.716", "-9.139");
    await town("Centreless", "NULL", "NULL");
    await town("Current Location", "-41.234567", "-120.765432", "{}", "place");
    await town("Unknown", "NULL", "NULL");
    await town("Some Pier", "-41.2345", "-120.7654", "{}", "place");
  });
  after(async () => { await db?.close(); });

  function run(sql: string): { out: string; rows: Record<string, number> } {
    const r = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--csv", "-t", db.databaseUrl!], { input: sql, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    const rows: Record<string, number> = {};
    for (const line of r.stdout.split("\n").filter(Boolean)) {
      const m = /^(?:[a-z ]+,)?(.*),(\d+)$/.exec(line);
      assert.ok(m, `not a label and a number: ${line}`);
      rows[m[1]!.replace(/^"|"$/g, "").replace(/""/g, '"')] = Number(m[2]);
    }
    return { out: r.stdout, rows };
  }
  const snapshot = async () => JSON.stringify([
    await db.query("SELECT id, name, latitude, longitude FROM public.places ORDER BY id"),
    await db.query("SELECT id, place_id FROM public.external_place_references ORDER BY id"),
    await db.query("SELECT id, name, lat, lng FROM public.canonical_locations ORDER BY id"),
  ]);

  it("both files judge by the same block of rules", () => {
    const block = (sql: string) => /-- >>> rules[\s\S]*-- <<< rules/.exec(sql)?.[0];
    assert.ok(block(COUNT));
    assert.equal(block(CLEANUP), block(COUNT));
  });

  it("the server gives the same verdict on every one of these posts", async () => {
    for (const [label, c] of Object.entries(cases)) {
      const { data } = await db.client.from("posts").select("*").eq("id", postIds[label]).single();
      assert.equal(await mayListPlace(db.client, data as PostPlaceRow), c.why === null, label);
    }
  });

  it("counts them, by reason, and prints nothing but labels and numbers", async () => {
    const before = await snapshot();
    const { out, rows } = run(COUNT);
    assert.equal(await snapshot(), before, "counting changes nothing");
    assert.doesNotMatch(out, /-?\d+\.\d|[0-9a-f]{8}-[0-9a-f]{4}/i, "no position and no id");
    assert.doesNotMatch(out, /Kiosk|Testhaven|Phoneton/, "no name");

    const refused = Object.values(cases).filter((c) => c.why !== null);
    for (const why of new Set(refused.map((c) => c.why!))) assert.equal(rows[`  because ${why}`], refused.filter((c) => c.why === why).length, why);
    const orphans = 3 + KEEPS_A_PLACE.length;
    assert.equal(rows["  because the post no longer exists"], orphans);
    assert.equal(rows["TO TAKE AWAY: publicly tie a post that may not list a place to one"], refused.length + orphans);
    // 'followers' now points at the provider's place, 'private account' at 'city only', and somebody else reviewed the trip's and that one: all four stay
    assert.equal(rows["TO TAKE AWAY: only posts that may not list a place stand behind it"], refused.length + 1 - 4);
    // a place a provider lists, and one a moderator withholds, are not up for a decision at all
    assert.equal(rows["the same, but something is built on it: decide by hand"], 2 + KEEPS_A_PLACE.length - 2);
    assert.equal(rows["nothing stands behind it at all: decide by hand"], 3, "the places 'followers' and 'private account' used to name, and the one that was merged away");
    assert.equal(rows["TO CLEAR: a centre from no known source (no provider id, not curated)"], 2);
    assert.equal(rows["  of these, finer than about 1 km"], 1);
    assert.equal(rows["TO ROUND: a provider id, but a phone may have set the centre first"], 1);
    assert.equal(rows['TO DELETE: "Current Location" and the like, listed as a place'], 2);
    assert.equal(rows["  of these, with a position"], 1);
  });

  it("counts the same on a database that does not have the newest tables yet", async () => {
    const all = run(COUNT).rows;
    await db.exec("ALTER TABLE public.roam_bulletin_owners RENAME TO roam_bulletin_owners_later; ALTER TABLE public.trip_reservation_calendar_reviews RENAME TO trip_reservation_calendar_reviews_later");
    try {
      // two of the places are now kept by nothing: the one with a bulletin's owner, and the one with a reservation
      assert.equal(run(COUNT).rows["the same, but something is built on it: decide by hand"], all["the same, but something is built on it: decide by hand"]! - 2);
    } finally {
      await db.exec("ALTER TABLE public.roam_bulletin_owners_later RENAME TO roam_bulletin_owners; ALTER TABLE public.trip_reservation_calendar_reviews_later RENAME TO trip_reservation_calendar_reviews");
    }
  });

  it("the proposal changes nothing as written", async () => {
    const before = await snapshot();
    assert.match(CLEANUP, /\nROLLBACK;\n$/);
    run(CLEANUP);
    assert.equal(await snapshot(), before);
  });

  it("committed, it takes exactly what was counted and leaves the rest", async () => {
    run(CLEANUP.replace(/\nROLLBACK;\n$/, "\nCOMMIT;\n"));
    const { rows } = run(COUNT);
    for (const [what, n] of Object.entries(rows)) if (what.startsWith("TO ") || what.startsWith("  ")) assert.equal(n, 0, what);

    const left = new Set((await db.query<{ id: string }>("SELECT id FROM public.places WHERE merged_into_place_id IS NULL")).map((r) => r.id));
    const kept = [...Object.keys(cases).filter((label) => cases[label]!.why === null), "trip", "also a provider's", "followers", "private account", "city only", ...KEEPS_A_PLACE.map(([what]) => what)];
    assert.deepEqual(Object.keys(placeIds).filter((label) => left.has(placeIds[label]!)).sort(), kept.sort());
    assert.equal(left.size, kept.length);
    assert.deepEqual((await db.query<{ provider: string }>("SELECT provider FROM public.external_place_references ORDER BY provider")).map((r) => r.provider), ["fsq", "fsq", ...kept.filter((label) => cases[label]?.why === null).map(() => "user")]);
    assert.equal((await db.query("SELECT id FROM public.posts")).length, Object.keys(cases).length, "no post is touched");

    const towns = await db.query<{ name: string; lat: number | null; lng: number | null }>("SELECT name, lat, lng FROM public.canonical_locations ORDER BY name");
    assert.deepEqual(towns.map((t) => [t.name, t.lat, t.lng]), [
      ["Centreless", null, null], ["Coarseton", -12.35, -101.23], ["Lisbon", 38.716, -9.139], ["Phoneton", null, null],
      ["Providerton", -12.35, -101.23], ["Roundton", null, null], ["Some Pier", -41.2345, -120.7654],
    ]);
  });
});
