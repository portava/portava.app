/**
 * Which posts may put a point on the shared `places` list — executed on a real
 * PostgreSQL built from the migration chain, through the routes the app calls.
 *
 * `places` is shown to everybody: Discovery serves it by city without a sign-in,
 * and the canonical place routes serve single rows. `external_place_references`
 * belongs to it and says which post was at which place. A post that not everybody
 * may see must therefore leave no row in either.
 *
 * EVERY ASSERTION READS THE TABLES, never a return value (CONTRIBUTING.md,
 * "verify the resulting STATE"). Post creation resolves its place AFTER the
 * response is sent, so an unchanged table proves nothing until that work has
 * finished: `settled()` waits for the database client to go quiet, and the public
 * post below — which must ADD a row under the same wait — is the control that the
 * wait is long enough to see one.
 *
 * All names are invented and every point is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { logger } from "../../lib/logger.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import { withV2SchemaCapability } from "../../lib/capability/v2SchemaCapability.js";
import { DELETE_ALL_PLACES, KEEPING_KEYS, KEEPS_A_PLACE, KEYS_THAT_GO_WITH_IT, KEYS_THE_SERVER_CANNOT_SEE } from "./placeDependents.js";
import postsRouter from "../../routes/posts.js";
import mediaFeedRouter from "../../routes/mediaFeed.js";
import placesCanonicalRouter from "../../routes/placesCanonical.js";
import adminRouter from "../../routes/admin.js";
import adminMediaRouter from "../../routes/adminMedia.js";
import adminPortavaPostsRouter from "../../routes/adminPortavaPosts.js";
import reportedContentRemovalRouter from "../../routes/reportedContentRemoval.js";
import { postcardDraftRouter } from "../../routes/postcardDrafts.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { runBackfillTick } from "../../lib/places/postPlaceBackfillWorker.js";
import { syncPostPlace } from "../../lib/places/postPlace.js";
import { roundToTownPrecision } from "../../lib/phonePosition.js";
import { haversineKm } from "../../lib/places/placeResolve.js";

const VENUE = { name: "Lantern Kiosk", lat: -31.246813, lng: -98.135792 };
const TOWN = "Testhaven";

interface PlaceRow { id: string; name: string; latitude: number | null; longitude: number | null; status: string }

describe("only a post everybody may see puts a point on the shared places list", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let server: Server;
  let base: string;
  let author: PressedUser;
  let stranger: PressedUser;
  /** Handles reports: nobody may handle one about their own post. */
  let admin: PressedUser;
  let tripId: string;
  let townId: string;

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("place-author");
    stranger = await db.seedUser("place-stranger");
    admin = await db.seedUser("place-admin");
    tripId = randomUUID();
    await db.exec(
      `INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(tripId)}, ${lit(author.id)}, 'Synthetic trip', ${lit(TOWN)}, 'Nowhere')`,
    );
    townId = randomUUID();
    await db.exec(
      `INSERT INTO public.canonical_locations(id, kind, name, normalized_name, display_name) VALUES (${lit(townId)}, 'city', ${lit(TOWN)}, 'testhaven', ${lit(TOWN)});` +
      `UPDATE public.profiles SET role = 'admin' WHERE id IN (${lit(author.id)}, ${lit(admin.id)})`,
    );
    // The three switches as the 2026-11-14 production record has them.
    for (const flag of ["external_places_enabled", "live_places_enabled", "place_days_enabled"]) await db.setFlag(flag, true);
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    app.use(postsRouter);
    app.use(mediaFeedRouter);
    app.use(placesCanonicalRouter);
    app.use(adminRouter);
    app.use(adminMediaRouter);
    app.use(adminPortavaPostsRouter);
    app.use(reportedContentRemovalRouter);
    app.use(postcardDraftRouter(async () => {}));
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });

  beforeEach(async () => {
    await settled();
    _resetRateLimit();
    await clear();
  });

  // (a published postcard's picture has a guard of its own against being deleted)
  const clear = () => db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER;
    DELETE FROM public.posts; ${DELETE_ALL_PLACES}`);

  /** Wait until the database client has been idle for a while: the work a route leaves running has finished. */
  let quietAt = -1;
  async function settled(): Promise<void> {
    if (db.bridge.log.length === quietAt) return; // nothing was asked since the last wait
    let seen = -1;
    for (let quiet = 0; quiet < 5; ) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      quiet = db.bridge.log.length === seen ? quiet + 1 : 0;
      seen = db.bridge.log.length;
    }
    quietAt = seen;
  }

  async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${author.token}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    await settled();
    return { status: res.status, text };
  }

  async function call(method: string, path: string, body: unknown, expected: number, headers?: Record<string, string>): Promise<any> {
    const { status, text } = await send(method, path, body, headers);
    assert.equal(status, expected, text);
    return text ? JSON.parse(text) : null;
  }

  /**
   * Run `body` while every database request passes `hook` first: it may wait (somebody
   * else acts in between), or answer "fail" (that request gets a 500) or "absent" (what
   * PostgREST says about a table it does not know).
   */
  async function intercepting(hook: (method: string, table: string) => Promise<"fail" | "absent" | void> | "fail" | "absent" | void, body: () => Promise<unknown>): Promise<void> {
    const rest = (db.client as any).rest;
    const real = rest.fetch;
    rest.fetch = async (input: any, init: any = {}) => {
      const table = /\/rest\/v1\/(?:rpc\/)?([a-z_]+)/.exec(String(input?.url ?? input))?.[1] ?? "";
      const answer = await hook(String(init.method ?? "GET").toUpperCase(), table);
      if (answer === "absent") {
        return new Response(JSON.stringify({ message: `Could not find the table 'public.${table}' in the schema cache`, code: "PGRST205", details: null, hint: null }), { status: 404, headers: { "content-type": "application/json" } });
      }
      if (answer === "fail") {
        return new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } });
      }
      return real(input, init);
    };
    try { await body(); await settled(); } finally { rest.fetch = real; }
  }

  const createPost = (over: Record<string, unknown> = {}, as: PressedUser = author) => call("POST", "/posts", {
    content: "synthetic post",
    visibility: "public",
    locationName: VENUE.name,
    locationCity: TOWN,
    locationCountry: "Nowhere",
    locationLat: VENUE.lat,
    locationLng: VENUE.lng,
    locationSource: "manual",
    locationPrivacyMode: "none",
    ...over,
  }, 201, { authorization: `Bearer ${as.token}` });

  const places = () => db.query<PlaceRow>("SELECT id, name, latitude, longitude, status FROM public.places ORDER BY id");
  const references = () => db.query<{ provider_place_id: string; place_id: string }>("SELECT provider_place_id, place_id FROM public.external_place_references ORDER BY provider_place_id");
  const placeOf = async (postId: string) => (await db.query<{ canonical_place_id: string | null }>(`SELECT canonical_place_id FROM public.posts WHERE id = ${lit(postId)}`))[0]?.canonical_place_id ?? null;

  /** What any other signed-in person is told about a place. */
  async function askedByAStranger(placeId: string): Promise<{ coordinates?: unknown } | undefined> {
    const res = await fetch(`${base}/places/canonical/${placeId}`, { headers: { authorization: `Bearer ${stranger.token}` } });
    const body = (await res.json()) as { place?: { coordinates?: unknown } };
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.place;
  }

  async function assertNothingAdded(postId: string): Promise<void> {
    assert.deepEqual(await places(), [], "the shared places list must be unchanged");
    assert.deepEqual(await references(), [], "no shared reference may tie the post to a place");
    assert.equal(await placeOf(postId), null);
  }

  it("CONTROL: a public post with its place shown adds exactly that place", async () => {
    const post = await createPost();
    const rows = await places();
    assert.equal(rows.length, 1);
    assert.deepEqual({ name: rows[0]!.name, lat: rows[0]!.latitude, lng: rows[0]!.longitude, status: rows[0]!.status },
      { name: VENUE.name, lat: VENUE.lat, lng: VENUE.lng, status: "active" });
    assert.equal(await placeOf(post.id), rows[0]!.id);
    assert.deepEqual((await askedByAStranger(rows[0]!.id))?.coordinates, { lat: VENUE.lat, lng: VENUE.lng }, "what lands in places is told to anybody who asks, to the last decimal");
  });

  it("a private post adds nothing", async () => {
    const post = await createPost({ visibility: "private" });
    await assertNothingAdded(post.id);
  });

  it("a trip-only post adds nothing", async () => {
    const post = await createPost({ visibility: "trip_only", tripId });
    await assertNothingAdded(post.id);
  });

  it("a post held back until the author has left adds nothing", async () => {
    const post = await createPost({ locationPrivacyMode: "delayed_until_exit" });
    await assertNothingAdded(post.id);
  });

  it("a post held back until a chosen time adds nothing", async () => {
    const post = await createPost({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
    await assertNothingAdded(post.id);
  });

  for (const mode of ["hidden", "city_only", "trusted_circle_only"]) {
    it(`a public post whose place is not shown (${mode}) adds nothing`, async () => {
      const post = await createPost({ locationPrivacyMode: mode });
      await assertNothingAdded(post.id);
    });
  }

  it("a public post by a private account, or by one that is not in good standing, adds nothing", async () => {
    await db.exec(`UPDATE public.profiles SET is_private = true WHERE id = ${lit(author.id)}`);
    try { await assertNothingAdded((await createPost()).id); }
    finally { await db.exec(`UPDATE public.profiles SET is_private = false WHERE id = ${lit(author.id)}`); }
    assert.deepEqual(await places(), []);
  });

  it("the phone's own position, or the town itself, is not a venue: neither adds a place", async () => {
    await assertNothingAdded((await createPost({ locationSource: "gps", userGpsLat: VENUE.lat, userGpsLng: VENUE.lng })).id);
    await assertNothingAdded((await createPost({ locationSource: "gps" })).id);
    await assertNothingAdded((await createPost({ locationName: "Current Location" })).id);
    // "Use my current location" tags the town's name and the phone's point: the post shows a town, so the list may not show the point
    await assertNothingAdded((await createPost({ locationName: `${TOWN}, Nowhere` })).id);
  });

  it("a venue tagged by somebody whose phone vouched for being there is still a venue", async () => {
    // "Add your view" sends the venue's own point as the tag and the phone's fix beside it, with the source 'gps'
    const post = await createPost({ locationSource: "gps", userGpsLat: VENUE.lat + 0.0003, userGpsLng: VENUE.lng });
    assert.deepEqual((await places()).map((r) => [r.name, r.latitude, r.longitude]), [[VENUE.name, VENUE.lat, VENUE.lng]]);
    assert.deepEqual((await references()).map((r) => r.provider_place_id), [`post:${post.id}`]);
  });

  it("a post that may not add a place is still matched to one that exists, and leaves no shared trace of it", async () => {
    const shown = await createPost();
    const [place] = await places();
    const before = JSON.stringify([await places(), await references()]);
    const kept = await createPost({ visibility: "private" });
    assert.equal(await placeOf(kept.id), place!.id);
    assert.equal(JSON.stringify([await places(), await references()]), before);
    assert.deepEqual((await references()).map((r) => r.provider_place_id), [`post:${shown.id}`]);
  });

  it("a matched private post, once made public, stands behind the place too", async () => {
    const first = await createPost();
    const second = await createPost({ visibility: "private" });
    const [place] = await places();
    await call("PATCH", `/posts/${second.id}`, { visibility: "public" }, 200);
    assert.deepEqual((await references()).map((r) => r.provider_place_id).sort(), [`post:${first.id}`, `post:${second.id}`].sort());
    await call("DELETE", `/posts/${first.id}`, undefined, 204);
    assert.deepEqual((await places()).map((r) => r.id), [place!.id], "so it stays when the first one goes");
  });

  it("a post that does not show its place opens no public day at the place it is matched to", async () => {
    const shown = await createPost();
    assert.equal((await db.query("SELECT id FROM public.place_days")).length, 1, "CONTROL: a post that shows it does");
    await db.exec("DELETE FROM public.place_days");
    const quiet = await createPost({ locationPrivacyMode: "city_only" });
    assert.equal(await placeOf(quiet.id), await placeOf(shown.id));
    const stored1 = await stored({ location_privacy_mode: "'city_only'" });
    await runBackfillTick(db.client);
    await settled();
    assert.equal(await placeOf(stored1), await placeOf(shown.id));
    assert.deepEqual(await db.query("SELECT id FROM public.place_days"), []);
  });

  // ── "only once it is published" ────────────────────────────────────────────

  it("a timed post adds its place when it is published, not before", async () => {
    const post = await createPost({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
    assert.deepEqual(await places(), []);
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(post.id)}`);
    await runDelayedPostPublisher({ client: db.client });
    await settled();
    const rows = await places();
    assert.deepEqual(rows.map((r) => [r.name, r.latitude, r.longitude]), [[VENUE.name, VENUE.lat, VENUE.lng]]);
    assert.equal(await placeOf(post.id), rows[0]!.id);
  });

  it("a 'publish after I leave' post adds its place when it is released, and the place outlasts the 24 hours", async () => {
    const post = await createPost({ locationPrivacyMode: "delayed_until_exit" });
    assert.deepEqual(await places(), [], "not while its author may still be there");
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(post.id)}`);
    await runDelayedPostPublisher({ client: db.client });
    await settled();
    const [place] = await places();
    assert.deepEqual([place?.name, place?.latitude, place?.longitude], [VENUE.name, VENUE.lat, VENUE.lng]);
    assert.equal(await placeOf(post.id), place!.id);

    await db.exec(`UPDATE public.posts SET published_at = now() - interval '3 days' WHERE id = ${lit(post.id)}`);
    await call("PATCH", `/posts/${post.id}`, { visibility: "public" }, 200); // an edit looks at the place again
    assert.deepEqual((await places()).map((r) => r.id), [place!.id]);
    await call("PATCH", `/posts/${post.id}`, { visibility: "private" }, 200);
    await assertNothingAdded(post.id);
  });

  it("a private post made public adds its place then, not before", async () => {
    const post = await createPost({ visibility: "private" });
    assert.deepEqual(await places(), []);
    await call("PATCH", `/posts/${post.id}`, { visibility: "public" }, 200);
    const rows = await places();
    assert.deepEqual(rows.map((r) => r.name), [VENUE.name]);
    assert.equal(await placeOf(post.id), rows[0]!.id);
  });

  it("a held post whose author chooses to show the place now adds it then, not before", async () => {
    const post = await createPost({ locationPrivacyMode: "delayed_until_exit" });
    assert.deepEqual(await places(), []);
    await call("PATCH", `/posts/${post.id}/location-privacy`, { locationPrivacyMode: "none" }, 200);
    assert.deepEqual((await places()).map((r) => r.name), [VENUE.name]);
  });

  it("a held post tagged with a rounded point keeps its author inside the fence", async () => {
    // "Use my current location" now answers a point up to 787 m from the phone. The app releases an
    // "after I leave" post as soon as the phone is farther from that point than the stored radius.
    const phone = { lat: -31.24501, lng: -98.13499 };
    const tagged = { lat: roundToTownPrecision(phone.lat), lng: roundToTownPrecision(phone.lng) };
    const apart = haversineKm(phone.lat, phone.lng, tagged.lat, tagged.lng) * 1000;
    const fence = async (at: { lat: number; lng: number }) => {
      const post = await createPost({ locationName: `${TOWN}, Nowhere`, locationLat: at.lat, locationLng: at.lng, locationPrivacyMode: "delayed_until_exit" });
      return (await db.query<{ r: number }>(`SELECT geofence_radius_meters AS r FROM public.posts WHERE id = ${lit(post.id)}`))[0]!.r;
    };
    assert.equal(await fence(phone), 400, "CONTROL: a point nobody rounded keeps the plain fence");
    assert.ok(apart > 400, "and that fence, around the rounded point, already leaves the author outside");
    assert.ok(await fence(tagged) >= apart + 400, "so it grows until they really are 400 m away");
  });

  // ── taking it away again ───────────────────────────────────────────────────

  it("publishing without the location takes away the place only this post had added", async () => {
    const post = await createPost();
    assert.equal((await places()).length, 1);
    await call("POST", `/posts/${post.id}/publish-now-without-location`, {}, 200);
    await assertNothingAdded(post.id);
    assert.equal(await placeOf(post.id), null);
    assert.deepEqual(await db.query("SELECT id FROM public.place_days"), [], "and no public trace that something happened there");
  });

  const settings: Array<[string, (id: string) => Promise<unknown>]> = [
    ["published without its location", (id) => call("POST", `/posts/${id}/publish-now-without-location`, {}, 200)],
    ["set to show its city only", (id) => call("PATCH", `/posts/${id}/location-privacy`, { locationPrivacyMode: "city_only" }, 200)],
    ["cancelled", (id) => call("POST", `/posts/${id}/cancel-delayed-publish`, {}, 200)],
  ];
  for (const [what, change] of settings) {
    it(`a held post that had already leaked its place before this repair takes it back when it is ${what}`, async () => {
      const post = await createPost({ locationPrivacyMode: "delayed_until_exit" });
      const leaked = randomUUID();
      await db.exec(`DELETE FROM public.places;
        INSERT INTO public.places(id, name, normalized_name, latitude, longitude, city) VALUES (${lit(leaked)}, ${lit(VENUE.name)}, 'lantern kiosk', ${VENUE.lat}, ${VENUE.lng}, ${lit(TOWN)});
        INSERT INTO public.external_place_references(place_id, provider, provider_place_id) VALUES (${lit(leaked)}, 'user', ${lit(`post:${post.id}`)});
        UPDATE public.posts SET canonical_place_id = ${lit(leaked)} WHERE id = ${lit(post.id)}`);
      await change(post.id);
      await assertNothingAdded(post.id);
    });
  }

  it("a post whose location was taken off is not tied to a place again by a later change", async () => {
    const other = await createPost();
    const post = await createPost();
    await call("POST", `/posts/${post.id}/publish-now-without-location`, {}, 200);
    for (const visibility of ["private", "public"]) await call("PATCH", `/posts/${post.id}`, { visibility }, 200);
    assert.equal(await placeOf(post.id), null);
    assert.deepEqual((await references()).map((r) => r.provider_place_id), [`post:${other.id}`]);
  });

  it("a place another public post also stands behind stays; only this post's trace goes", async () => {
    const first = await createPost();
    const second = await createPost();
    const [place] = await places();
    assert.equal((await references()).length, 2);
    await call("POST", `/posts/${first.id}/publish-now-without-location`, {}, 200);
    assert.deepEqual((await places()).map((r) => r.id), [place!.id]);
    assert.deepEqual((await references()).map((r) => r.provider_place_id), [`post:${second.id}`]);
    assert.equal(await placeOf(first.id), null);
    assert.equal(await placeOf(second.id), place!.id);
    await call("POST", `/posts/${second.id}/publish-now-without-location`, {}, 200);
    assert.deepEqual(await places(), [], "and it goes with the last of them");
  });

  it("a place that something else stands on is never deleted; only this post's trace goes", async () => {
    const wrong: string[] = [];
    for (const [what, sql] of KEEPS_A_PLACE) {
      await clear();
      const post = await createPost();
      const [place] = await places();
      await db.exec(sql({ placeId: place!.id, author: author.id, somebodyElse: stranger.id, tripId }));
      const { status } = await send("POST", `/posts/${post.id}/publish-now-without-location`, {});
      if (status !== 200) wrong.push(`${what}: answered ${status}`);
      if (!(await places()).some((r) => r.id === place!.id)) wrong.push(`${what}: the place is gone`);
      if ((await references()).some((r) => r.provider_place_id === `post:${post.id}`) || (await placeOf(post.id))) wrong.push(`${what}: the post is still tied to it`);
    }
    assert.deepEqual(wrong, []);
  });

  it("on a database that does not have the newest tables yet, a place is still taken away", async () => {
    const rest = (db.client as any).rest;
    const real = rest.fetch;
    // Our own client asks the ledger before it sends such a request; here the ledger knows none of them.
    const url = String(rest.url).replace(/\/rest\/v1\/?$/, "");
    rest.fetch = withV2SchemaCapability(url, async (input, init) => (String(input).includes("/schema_migration_ledger?") ? Response.json([]) : real(input, init)));
    await db.exec("ALTER TABLE public.discovery_menu_visits RENAME TO discovery_menu_visits_later; ALTER TABLE public.event_menu_contexts RENAME TO event_menu_contexts_later");
    let post: { id: string };
    try {
      post = await createPost();
      assert.deepEqual((await places()).map((r) => r.name), [VENUE.name], "and a public post still adds its place");
      assert.equal((await db.client.from("discovery_menu_visits" as any).select("place_id").limit(1)).error?.code, "SCHEMA_MISSING", "the guard is really in the way");
      await call("POST", `/posts/${post.id}/publish-now-without-location`, {}, 200);
    } finally {
      rest.fetch = real;
      await db.exec("ALTER TABLE public.discovery_menu_visits_later RENAME TO discovery_menu_visits; ALTER TABLE public.event_menu_contexts_later RENAME TO event_menu_contexts");
    }
    await assertNothingAdded(post.id);

    const second = await createPost(); // and where PostgREST itself answers, without our client's guard
    await intercepting((_method, table) => (/^(event_menu|discovery_menu)/.test(table) ? "absent" : undefined), () => call("POST", `/posts/${second.id}/publish-now-without-location`, {}, 200));
    await assertNothingAdded(second.id);
  });

  it("whatever points at a place is known to keep it, or to go with it", async () => {
    // A new table with such a key turns this red: decide which it is (./placeDependents), because deleting a place would delete or cut off its rows.
    const keys = await db.query<{ key: string }>(`SELECT c.conrelid::regclass::text || '.' || a.attname AS key FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = 'public.places'::regclass`);
    assert.deepEqual(keys.map((r) => r.key.replace(/^public\./, "")).sort(), [...KEEPING_KEYS, ...KEYS_THAT_GO_WITH_IT, ...KEYS_THE_SERVER_CANNOT_SEE].sort());
  });

  it("the author's own review or plan does not hold the place on the list", async () => {
    const post = await createPost();
    const [place] = await places();
    await db.exec(`INSERT INTO public.reviews(reviewer_id, entity_type, entity_id, rating) VALUES (${lit(author.id)}, 'place', ${lit(place!.id)}, 5)`);
    await call("POST", `/posts/${post.id}/publish-now-without-location`, {}, 200);
    assert.deepEqual(await places(), []);
    await db.exec(`DELETE FROM public.reviews WHERE reviewer_id = ${lit(author.id)}`);
  });

  /** A report about the post, and the admin's removal of it: the same operation however often it is sent. */
  async function reportedRemoval(id: string): Promise<(expected: number) => Promise<unknown>> {
    const [report, operation] = [randomUUID(), randomUUID()];
    await db.exec(`INSERT INTO public.moderation_reports(id, subject_type, subject_id, category) VALUES (${lit(report)}, 'post', ${lit(id)}, 'other')`);
    const path = `/admin/moderation/reports/${report}/content/post/${id}/removal`;
    const asAdmin = { authorization: `Bearer ${admin.token}` };
    const seen = await call("GET", path, undefined, 200, asAdmin);
    const body = { reason: "synthetic", expected_content_token: seen.contentToken, expected_report_token: seen.reportToken };
    return (expected) => call("POST", path, body, expected, { ...asAdmin, "idempotency-key": operation });
  }

  const narrowings: Array<[string, (id: string) => Promise<unknown>]> = [
    ["made private", (id) => call("PATCH", `/posts/${id}`, { visibility: "private" }, 200)],
    ["hidden by its author", (id) => call("PATCH", `/posts/${id}`, { status: "hidden" }, 200)],
    ["archived", (id) => call("POST", `/posts/${id}/archive`, {}, 200)],
    ["cancelled", (id) => call("POST", `/posts/${id}/cancel-delayed-publish`, {}, 200)],
    ["deleted", (id) => call("DELETE", `/posts/${id}`, undefined, 204)],
    ["made private in Media", (id) => call("PATCH", `/media/${id}`, { visibility: "private" }, 200)],
    ["deleted in Media", (id) => call("DELETE", `/media/${id}`, undefined, 200)],
    ["removed by a moderator", (id) => call("POST", `/admin/media/${id}/moderate`, { target: "post", action: "flag", reason: "synthetic" }, 200)],
    ["hidden by an admin", async (id) => {
      const report = randomUUID();
      await db.exec(`INSERT INTO public.reports(id, reporter_id, target_type, target_id, reason_code) VALUES (${lit(report)}, ${lit(stranger.id)}, 'post', ${lit(id)}, 'other')`);
      await call("POST", `/admin/reports/${report}/hide-content`, { reason: "synthetic" }, 200, { authorization: `Bearer ${admin.token}` });
    }],
    ["removed after a report", async (id) => (await reportedRemoval(id))(200)],
    ["made private while the database hiccups", async (id) => {
      let refusals = 1;
      await intercepting((method, table) => (method === "DELETE" && table === "places" && refusals-- > 0 ? "fail" : undefined), () => call("PATCH", `/posts/${id}`, { visibility: "private" }, 200));
      assert.ok(refusals < 1, "the hiccup really happened");
    }],
  ];
  for (const [what, narrow] of narrowings) {
    it(`a public post that is ${what} takes its place with it`, async () => {
      const post = await createPost();
      assert.equal((await places()).length, 1);
      await narrow(post.id);
      await assertNothingAdded(post.id);
    });
  }

  it("the official account's posts follow the same rule, also when an admin ends them from the panel", async () => {
    const official = await db.seedUser("place-official");
    await db.exec(`UPDATE public.profiles SET handle = 'portava', is_official = true WHERE id = ${lit(official.id)}`);
    const later = () => new Date(Date.now() + 3_600_000).toISOString();
    // Written in the panel: such a post shows its city only.
    const { post } = await call("POST", "/admin/portava/posts", {
      content: "synthetic official post", locationName: VENUE.name, locationCity: TOWN, locationLat: VENUE.lat, locationLng: VENUE.lng, scheduledAt: later(),
    }, 201);
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(post.id)}`);
    await runDelayedPostPublisher({ client: db.client });
    await settled();
    await assertNothingAdded(post.id);
    // Written in the app, and ended from the panel.
    const ends: Array<[string, (id: string) => Promise<unknown>]> = [
      ["made private", (id) => call("PATCH", `/admin/portava/posts/${id}`, { visibility: "private" }, 200)],
      ["scheduled again", (id) => call("PATCH", `/admin/portava/posts/${id}`, { scheduledAt: later() }, 200)],
      ["deleted", (id) => call("DELETE", `/admin/portava/posts/${id}`, undefined, 204)],
    ];
    for (const [what, end] of ends) {
      const shown = await createPost({}, official);
      assert.deepEqual((await places()).map((r) => r.name), [VENUE.name]);
      await end(shown.id);
      assert.deepEqual([await places(), await references()], [[], []], what);
    }
  });

  /** The database client, except that one kind of write to one table fails. */
  function failing(table: string, write: "delete" | "upsert"): any {
    const from = db.client.from.bind(db.client);
    const outage = { data: null, error: { message: "synthetic outage" } };
    return new Proxy(db.client, { get(target, key) {
      if (key !== "from") return Reflect.get(target, key);
      return (name: string) => name !== table ? from(name) : new Proxy(from(name), { get(builder, method) {
        if (method === write) return () => Object.assign(Promise.resolve(outage), { eq: async () => outage });
        const v = Reflect.get(builder, method);
        return typeof v === "function" ? v.bind(builder) : v;
      } });
    } });
  }

  it("a place that could not be tied to its post is not left on the list, where nothing could take it away", async () => {
    _setTestClient(failing("external_place_references", "upsert"), true);
    try { await assertNothingAdded((await createPost()).id); } finally { _setTestClient(db.client, true); }
  });

  it("when the place cannot be removed the answer says so, and asking again finishes the job", async () => {
    const finishesOnRepeat = async (what: string, ask: (expected: number) => Promise<unknown>) => {
      _setTestClient(failing("places", "delete"), true);
      try { await ask(503); } finally { _setTestClient(db.client, true); }
      assert.equal((await places()).length, 1, `${what}: the place is still there, so "done" would have been untrue`);
      await ask(200);
      assert.deepEqual([await places(), await references()], [[], []], what);
    };
    const own = await createPost();
    await finishesOnRepeat("publishing without the location", (expected) => call("POST", `/posts/${own.id}/publish-now-without-location`, {}, expected));
    await finishesOnRepeat("removal after a report", await reportedRemoval((await createPost()).id));
  });

  it("a location taken off while the place is still being added does not come back", async () => {
    // The author's change commits after the resolver has read the post and before it writes the place.
    let armed = true;
    const from = db.client.from.bind(db.client);
    const racing = new Proxy(db.client, { get(target, key) {
      if (key !== "from") return Reflect.get(target, key);
      return (table: string) => {
        const query = from(table);
        if (table !== "places" || !armed) return query;
        return new Proxy(query, { get(builder, method) {
          if (method !== "insert") { const v = Reflect.get(builder, method); return typeof v === "function" ? v.bind(builder) : v; }
          return (row: unknown) => {
            armed = false;
            const insert = builder.insert(row).select("id").single();
            return { select: () => ({ single: async () => {
              await db.exec(`UPDATE public.posts SET location_privacy_mode = 'hidden' WHERE author_id = ${lit(author.id)}`);
              return insert;
            } }) };
          };
        } });
      };
    } });
    _setTestClient(racing, true);
    try {
      const post = await createPost();
      assert.equal(armed, false, "the change really landed in the gap");
      await assertNothingAdded(post.id);
    } finally { _setTestClient(db.client, true); }
  });

  it("an author who cannot be read for a moment does not cost a public post its place", async () => {
    const post = await createPost();
    const before = JSON.stringify([await places(), await references()]);
    await intercepting((method, table) => (method === "GET" && table === "profiles" ? "fail" : undefined),
      async () => { assert.equal((await syncPostPlace(db.client, post.id)).ok, false); });
    assert.equal(JSON.stringify([await places(), await references()]), before);
  });

  it("two servers working on the same post add one place, not one that nothing could take away again", async () => {
    const id = await stored();
    const waiting: Array<() => void> = [];
    let named = 0;
    await intercepting(async (method, table) => { // hold both just before they insert, so that neither has seen the other's place
      if (method === "POST" && table === "places") await new Promise<void>((go) => { waiting.push(go); if (waiting.length === 2) waiting.forEach((g) => g()); });
      // and let the second name itself only after the first has finished and looked
      if (method === "POST" && table === "external_place_references" && ++named === 2) await new Promise((resolve) => setTimeout(resolve, 200));
    }, () => Promise.all([syncPostPlace(db.client, id), syncPostPlace(db.client, id)]));
    assert.equal(waiting.length, 2, "both really were about to add it");
    assert.equal((await places()).length, 1);
    assert.deepEqual((await references()).map((r) => [r.provider_place_id, r.place_id]), [[`post:${id}`, (await places())[0]!.id]]);
    assert.equal(await placeOf(id), (await places())[0]!.id);
  });

  for (const [what, ends, act] of [
    ["publishes it without its location", { status: "published", mode: "hidden" }, (id: string) => `UPDATE public.posts SET post_status = 'published', location_privacy_mode = 'hidden', canonical_place_id = NULL, public_lat = NULL, public_lng = NULL WHERE id = ${lit(id)}`],
    ["puts it off to next week", { status: "pending_delay", mode: "delayed_until_time" }, (id: string) => `UPDATE public.posts SET publish_eligible_at = now() + interval '7 days', publish_after_time = now() + interval '7 days' WHERE id = ${lit(id)}`],
    ["cancels it", { status: "canceled", mode: "delayed_until_time" }, (id: string) => `UPDATE public.posts SET post_status = 'canceled' WHERE id = ${lit(id)}`],
  ] as Array<[string, { status: string; mode: string }, (id: string) => string]>) {
    it(`the publisher does not undo what the author decided while it was running (${what})`, async () => {
      const post = await createPost({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 3_600_000).toISOString() });
      await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(post.id)}`);
      let done = false;
      await intercepting(async (method, table) => {
        if (method === "PATCH" && table === "posts" && !done) { done = true; await db.exec(act(post.id)); }
      }, () => runDelayedPostPublisher({ client: db.client }));
      assert.ok(done, "the author's change really landed in the gap");
      const [row] = await db.query<{ status: string; mode: string; lat: number | null }>(`SELECT post_status::text AS status, location_privacy_mode::text AS mode, public_lat AS lat FROM public.posts WHERE id = ${lit(post.id)}`);
      assert.deepEqual(row, { ...ends, lat: null });
      await assertNothingAdded(post.id);
    });
  }

  // ── postcards ──────────────────────────────────────────────────────────────

  /** A postcard draft with one finished picture, bound to a town and tagged with the venue. */
  async function postcardDraft(): Promise<string> {
    const id = await stored({ visibility: "'private'", post_status: "'draft'", postcard_draft_state: "'draft'", postcard_requested_visibility: "'public'" });
    await db.exec(`INSERT INTO public.post_media(post_id, user_id, media_type, mime_type, processing_status) VALUES (${lit(id)}, ${lit(author.id)}, 'image', 'image/jpeg', 'ready')`);
    return id;
  }

  it("a postcard adds its place when it is published, and takes it with it when it is withdrawn afterwards", async () => {
    const id = await postcardDraft();
    await runBackfillTick(db.client);
    await settled();
    assert.deepEqual(await places(), []);
    await call("POST", `/postcards/${id}/publish`, {}, 200);
    assert.deepEqual((await places()).map((r) => r.name), [VENUE.name]);
    await call("DELETE", `/postcards/${id}/draft`, undefined, 200);
    await assertNothingAdded(id);
  });

  it("a postcard matched while it was a draft stands behind the place once it is published", async () => {
    const first = await createPost();
    const id = await postcardDraft();
    await runBackfillTick(db.client);
    await settled();
    const [place] = await places();
    assert.equal(await placeOf(id), place!.id);
    await call("POST", `/postcards/${id}/publish`, {}, 200);
    await call("DELETE", `/posts/${first.id}`, undefined, 204);
    assert.deepEqual((await places()).map((r) => r.id), [place!.id]);
  });

  // "Use delayed posting by default" (lib/delayedPosting): what would go out now waits until its author has left.
  const holdingNewPosts = async (body: () => Promise<void>) => {
    await db.exec(`INSERT INTO public.compass_user_preferences(user_id, delayed_post_default) VALUES (${lit(author.id)}, true) ON CONFLICT (user_id) DO UPDATE SET delayed_post_default = true`);
    try { await body(); } finally { await db.exec(`DELETE FROM public.compass_user_preferences WHERE user_id = ${lit(author.id)}`); }
  };
  const waiting = async (id: string) => (await db.query<{ status: string; visibility: string; r: number }>(`SELECT post_status::text AS status, visibility::text, geofence_radius_meters AS r FROM public.posts WHERE id = ${lit(id)}`))[0]!;
  async function assertPlaceComesOnRelease(id: string): Promise<void> {
    assert.equal((await waiting(id)).status, "pending_location_exit");
    await assertNothingAdded(id);
    await db.exec(`UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE id = ${lit(id)}`);
    await runDelayedPostPublisher({ client: db.client });
    await settled();
    assert.deepEqual((await places()).map((r) => [r.name, r.latitude, r.longitude]), [[VENUE.name, VENUE.lat, VENUE.lng]]);
    assert.equal(await placeOf(id), (await places())[0]!.id);
  }

  it("a post that waits because its author holds every new post adds its place when it is released, not before", () => holdingNewPosts(async () => {
    await assertPlaceComesOnRelease((await createPost()).id);
  }));

  it("a postcard that waits adds its place when it is released, not before", () => holdingNewPosts(async () => {
    const id = await postcardDraft();
    await call("POST", `/postcards/${id}/publish`, {}, 200);
    assert.equal((await waiting(id)).visibility, "public", "it has its audience already: only the wait keeps the place off the list");
    await assertPlaceComesOnRelease(id);
  }));

  it("a waiting postcard tagged with a rounded point keeps its author inside the fence, as a post does", () => holdingNewPosts(async () => {
    const fence = async (lat: number, lng: number) => {
      const id = await postcardDraft();
      await db.exec(`UPDATE public.posts SET location_lat = ${lat}, location_lng = ${lng} WHERE id = ${lit(id)}`);
      await call("POST", `/postcards/${id}/publish`, {}, 200);
      return (await waiting(id)).r;
    };
    const plain = await fence(VENUE.lat, VENUE.lng);
    const [lat, lng] = [roundToTownPrecision(VENUE.lat), roundToTownPrecision(VENUE.lng)];
    assert.ok(await fence(lat, lng) >= plain + haversineKm(VENUE.lat, VENUE.lng, lat, lng) * 1000);
  }));

  // ── the backfill ───────────────────────────────────────────────────────────

  /** A post as the postcard flow stores it: bound to a town, not yet to a venue. */
  async function stored(over: Record<string, string> = {}): Promise<string> {
    const id = randomUUID();
    const cols: Record<string, string> = {
      id: lit(id), author_id: lit(author.id), content: "'synthetic postcard'", visibility: "'public'", status: "'active'", post_status: "'published'",
      location_name: lit(VENUE.name), location_city: lit(TOWN), location_lat: String(VENUE.lat), location_lng: String(VENUE.lng),
      canonical_location_id: lit(townId), ...over,
    };
    await db.exec(`INSERT INTO public.posts(${Object.keys(cols).join(", ")}) VALUES (${Object.values(cols).join(", ")})`);
    return id;
  }

  it("the backfill adds a public post's place and nobody else's", async () => {
    const draft = await stored({ visibility: "'private'", post_status: "'draft'", postcard_draft_state: "'draft'" });
    const held = await stored({ post_status: "'pending_delay'", location_privacy_mode: "'delayed_until_time'" });
    const priv = await stored({ visibility: "'private'" });
    const hidden = await stored({ location_privacy_mode: "'hidden'" });
    await runBackfillTick(db.client);
    await settled();
    assert.deepEqual(await places(), [], "a private postcard draft must not reach the list before, or without, being published");
    assert.deepEqual(await references(), []);

    const shown = await stored();
    await runBackfillTick(db.client);
    await settled();
    const rows = await places();
    assert.deepEqual(rows.map((r) => [r.name, r.latitude, r.longitude]), [[VENUE.name, VENUE.lat, VENUE.lng]]);
    assert.equal(await placeOf(shown), rows[0]!.id);
    assert.deepEqual((await references()).map((r) => r.provider_place_id), [`post:${shown}`]);

    await runBackfillTick(db.client);
    await settled();
    for (const id of [draft, held, priv]) assert.equal(await placeOf(id), rows[0]!.id, "the others may be matched to it once it exists");
    assert.equal(await placeOf(hidden), null, "but a post whose location was taken off is left alone");
    assert.equal((await places()).length, 1);
    assert.equal((await references()).length, 1);
  });

  it("posts that can never be matched do not keep the ones behind them from their turn", async () => {
    await db.exec(`INSERT INTO public.posts(author_id, content, visibility, status, post_status, location_name, location_city, location_lat, location_lng, canonical_location_id)
      SELECT ${lit(author.id)}, 'synthetic', 'private', 'active', 'published', 'Private spot ' || n, ${lit(TOWN)}, -30 - n * 0.01, -90, ${lit(townId)} FROM generate_series(1, 230) n`);
    const shown = await stored({ id: "'ffffffff-ffff-4fff-bfff-ffffffffffff'" });
    for (let tick = 0; tick < 3 && !(await placeOf(shown)); tick++) { await runBackfillTick(db.client); await settled(); }
    assert.deepEqual((await places()).map((r) => r.name), [VENUE.name]);
  });
});
