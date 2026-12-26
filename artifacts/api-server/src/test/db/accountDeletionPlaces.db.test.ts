/**
 * The places that only a person's posts had put on the shared list go with the account,
 * executed by the real deletion on a real PostgreSQL built from the migration chain.
 *
 * `places` is shown to everybody, with exact points, and `external_place_references` says
 * which post was where. The deletion reports success or not; EVERY ASSERTION HERE READS THE
 * TABLES (CONTRIBUTING.md, "verify the resulting STATE"). Each case first checks that the
 * places are there, so that a list which was empty all along proves nothing.
 *
 * What keeps a place is held to ./placeDependents, the list both other rules are held to:
 * done by somebody else, each of these keeps the place; done by the person who leaves, none.
 *
 * All names are invented and every point is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { LIST_FILE } from "../../scripts/renderTableRulings.js";
import { executeAccountDeletion, type DeletionOutcome } from "../../services/accountDeletion/AccountDeletionService.js";
import { approvedWork } from "../../services/accountDeletion/approvedRulings.js";
import { sweepGonePosts, syncPostPlace } from "../../lib/places/postPlace.js";
import { runGonePostSweep } from "../../lib/places/postPlaceBackfillWorker.js";
import { interruptionHarness, type Row } from "../helpers/accountDeletionInterruption.js";
import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb } from "./pressedLayoverDb.js";
import { DELETE_ALL_PLACES, KEEPS_A_PLACE, type Around } from "./placeDependents.js";
import { lit } from "./postgrestSqlBridge.js";

const TOWN = "Testhaven";

describe("a deleted account takes the places with it that only its posts had added", { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: PressedDb, h: ReturnType<typeof interruptionHarness>, admin: string, stranger: string, strangersTrip: string;

  before(async () => {
    db = await openPressedLayoverDb();
    await db.exec(readFileSync(LIST_FILE, "utf8")); // the deletion runs with everything the owner approved for single tables, and starts only when the database has exactly that. A second time changes nothing
    admin = (await db.seedUser("places-operator")).id;
    stranger = (await db.seedUser("places-stranger")).id;
    strangersTrip = await trip(stranger);
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(admin)}`);
    for (const flag of ["external_places_enabled", "live_places_enabled", "place_days_enabled"]) await db.setFlag(flag, true);
    h = interruptionHarness(db, admin);
  });
  after(async () => { await db?.close(); });
  beforeEach(() => db.exec(`ALTER TABLE public.post_media DISABLE TRIGGER USER; DELETE FROM public.post_media; ALTER TABLE public.post_media ENABLE TRIGGER USER; DELETE FROM public.posts; ${DELETE_ALL_PLACES}`));

  // ── the world ──────────────────────────────────────────────────────────────

  async function trip(owner: string): Promise<string> {
    const id = randomUUID();
    await db.exec(`INSERT INTO public.trips(id, owner_id, title, destination_city, destination_country) VALUES (${lit(id)}, ${lit(owner)}, 'Synthetic trip', ${lit(TOWN)}, 'Nowhere');
      INSERT INTO public.trip_members(trip_id, user_id, role, status) VALUES (${lit(id)}, ${lit(owner)}, 'owner', 'accepted') ON CONFLICT DO NOTHING`);
    return id;
  }

  interface Shown { post: string; place: string }
  /** A public post at venue `n`, and the place it stands behind: added by the server's own rule. */
  async function shows(author: string, n: number): Promise<Shown> {
    const post = randomUUID();
    await db.exec(`INSERT INTO public.posts(id, author_id, content, visibility, status, post_status, location_name, location_city, location_country, location_source, location_lat, location_lng)
      VALUES (${lit(post)}, ${lit(author)}, 'synthetic', 'public', 'active', 'published', ${lit(`Lantern Kiosk ${n}`)}, ${lit(TOWN)}, 'Nowhere', 'manual', ${-31.246813 - n * 0.05}, -98.135792)`);
    const { ok, listed, placeId } = await syncPostPlace(db.client, post);
    assert.deepEqual([ok, listed], [true, true]);
    assert.ok(placeId && (await isListed(placeId)) && (await namedBy(post)), "CONTROL: the post has put its place on the list");
    return { post, place: placeId };
  }

  const isListed = async (place: string) => (await db.query(`SELECT 1 FROM public.places WHERE id = ${lit(place)}`)).length === 1;
  const namedBy = async (post: string) => (await db.query(`SELECT 1 FROM public.external_place_references WHERE provider = 'user' AND provider_place_id = ${lit(`post:${post}`)}`)).length === 1;
  const places = async () => (await db.query<Row>("SELECT id FROM public.places ORDER BY id")).map((r) => r.id);
  const references = async () => (await db.query<Row>("SELECT provider_place_id FROM public.external_place_references WHERE provider = 'user' ORDER BY 1")).map((r) => r.provider_place_id);
  const authorOf = async (post: string) => (await db.query<Row>(`SELECT author_id FROM public.posts WHERE id = ${lit(post)}`))[0]?.author_id;

  // ── the deletion ───────────────────────────────────────────────────────────

  interface Leaving { user: string; opts: { actorId: string; generation: string; reason: string } }
  async function asksToLeave(user: string): Promise<Leaving> {
    const { data, error } = await db.client.rpc("request_recoverable_account_deletion", { p_user: user });
    assert.equal(data?.ok, true, JSON.stringify(error ?? data));
    await db.exec(`UPDATE public.user_deletion_requests SET requested_at = requested_at - interval '1 hour' WHERE user_id = ${lit(user)}`); // nobody is deleted the moment they ask
    return { user, opts: { actorId: admin, generation: String(data.generation), reason: "Synthetic deletion" } };
  }
  /** Every request that `answer` answers never reaches the database, however often it is repeated. */
  async function answering<T>(answer: (call: string, url: URL) => Response | undefined | Promise<Response | undefined>, body: () => Promise<T>): Promise<{ result: T; answered: number }> {
    let answered = 0;
    const rest = (db.client as any).rest, real = rest.fetch;
    rest.fetch = async (input: any, init: any = {}) => {
      const url = new URL(String(input?.url ?? input));
      const own = await answer(`${String(init.method ?? "GET").toUpperCase()} ${url.pathname.replace("/rest/v1/", "")}`.replace("POST rpc/", "rpc/"), url);
      if (!own) return real(input, init);
      answered += 1;
      return own;
    };
    try { return { result: await body(), answered }; } finally { rest.fetch = real; }
  }
  const outage = () => new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } });
  /** One attempt. `broken`: every request of that kind gets a 500, or only while `when` says so. */
  async function attempt({ user, opts }: Leaving, broken?: string, when: () => boolean | Promise<boolean> = () => true): Promise<{ out: DeletionOutcome; calls: string[]; refused: number }> {
    const { result, answered } = await answering(async (call) => (call === broken && (await when()) ? outage() : undefined), async () => {
      const worker = h.worker(user); // it sends through the function above
      return { out: await executeAccountDeletion(worker.client, user, opts), calls: worker.calls };
    });
    return { ...result, refused: answered };
  }
  /** An attempt whose process dies once a call has committed, the nth of its name: nothing it does afterwards happens. */
  async function diesAfter({ user, opts }: Leaving, name: string, nth: number): Promise<void> {
    return new Promise((died, fail) => {
      let seen = 0, last = Infinity;
      const worker = h.worker(user, undefined, (call, at) => {
        if (at > last) { died(); return new Promise<void>(() => {}); }
        if (call === name && ++seen === nth) last = at;
        return undefined;
      });
      executeAccountDeletion(worker.client, user, opts).then(() => fail(new Error("the attempt came to its end")), fail);
    });
  }
  const failed = (out: DeletionOutcome) => out.steps.filter(({ ok }) => !ok);
  async function assertGone(leaving: Leaving, out: DeletionOutcome): Promise<void> {
    assert.deepEqual([out.ok, failed(out), out.warnings], [true, [], []]);
    assert.equal(await h.authPresent(leaving.user), false, "the account itself is gone");
    assert.equal((await h.receiptOf(leaving.opts.generation)).status, "completed");
  }

  it("CONTROL: the approved ruling that deletes these references is in force", () => {
    // It is marked for the first moment, before any post goes, and would leave every place behind there.
    assert.deepEqual(approvedWork().work.filter(({ table }) => table === "external_place_references").map(({ first, fate }) => [first, fate]), [[true, "remove"]]);
  });

  it("leaves no place and no reference behind, whether a post goes or stays for the replies of others", async () => {
    const { user } = await h.account();
    const alone = await shows(user, 1), answered = await shows(user, 2), twice = [await shows(user, 3), await shows(user, 3)];
    assert.equal(twice[0]!.place, twice[1]!.place, "CONTROL: two posts of theirs stand behind one place");
    await db.exec(`INSERT INTO public.posts_comments(post_id, user_id, body) VALUES (${lit(answered.post)}, ${lit(stranger)}, 'Retained reply')`);
    const leaving = await asksToLeave(user);

    await assertGone(leaving, (await attempt(leaving)).out);

    assert.deepEqual([await places(), await references()], [[], []]);
    assert.equal(await authorOf(alone.post), undefined);
    assert.deepEqual(await db.query(`SELECT p.author_id, p.content, p.canonical_place_id, c.body FROM public.posts p JOIN public.posts_comments c ON c.post_id = p.id WHERE p.id = ${lit(answered.post)}`),
      [{ author_id: null, content: "Post removed.", canonical_place_id: null, body: "Retained reply" }]);
    assert.deepEqual((await h.receiptOf(leaving.opts.generation)).deleted_counts.posts, 4, "alone, the two at one venue, and the one without a place");
  });

  it("leaves a place that another person's public post stands behind", async () => {
    const { user } = await h.account();
    const theirs = await shows(user, 1), other = await shows(stranger, 1), leaving = await asksToLeave(user);
    assert.equal(theirs.place, other.place);
    await assertGone(leaving, (await attempt(leaving)).out);
    assert.deepEqual([await places(), await references()], [[other.place], [`post:${other.post}`]]);
  });

  /** The same thing, done by `who` at its own venue each, all in one deletion. */
  async function around(user: string, list: ReadonlyArray<readonly [string, (a: Around) => string]>, who: string, tripId: string): Promise<Array<Shown & { what: string }>> {
    const venues: Array<Shown & { what: string }> = [];
    for (const [n, [what, sql]] of list.entries()) {
      const shown = await shows(user, n);
      await db.exec(sql({ placeId: shown.place, author: user, somebodyElse: who, tripId }));
      venues.push({ what, ...shown });
    }
    return venues;
  }
  const THEIR_OWN = KEEPS_A_PLACE.filter(([what]) => what.startsWith("the author"));
  const BY_SOMEBODY_ELSE = KEEPS_A_PLACE.filter(([what]) => what.startsWith("somebody else") || what === "a reservation starts or ends there");
  const album = (a: Around, more: (moment: string) => string) => {
    const id = randomUUID();
    return `INSERT INTO public.shared_moments(id, owner_id, title, place_id) VALUES (${lit(id)}, ${lit(a.author)}, 'synthetic', ${lit(a.placeId)}); ${more(lit(id))}`;
  };

  it("nothing of their own keeps a place that goes with the account", async () => {
    const { user } = await h.account();
    assert.ok(THEIR_OWN.length >= 4 && BY_SOMEBODY_ELSE.length >= 8, "the lists still have their entries");
    // What keeps a place when it is somebody else's, done by the person who leaves.
    const venues = await around(user, [...THEIR_OWN, ...BY_SOMEBODY_ELSE,
      ["an album with their own text", (a) => album(a, (id) => `INSERT INTO public.shared_moment_memberships(moment_id, user_id, role, status) VALUES (${id}, ${lit(a.author)}, 'owner', 'accepted');
        INSERT INTO public.shared_moment_contributions(moment_id, contributor_id, caption) VALUES (${id}, ${lit(a.author)}, 'synthetic')`)],
    ], user, await trip(user));
    const leaving = await asksToLeave(user);
    await assertGone(leaving, (await attempt(leaving)).out);
    const left: string[] = [];
    for (const { what, place, post } of venues) if ((await isListed(place)) || (await namedBy(post))) left.push(what);
    assert.deepEqual(left, []);
  });

  it("what stays, or is somebody else's, keeps its place; only the trace of the post goes", async () => {
    const { user } = await h.account();
    const venues = await around(user, [...KEEPS_A_PLACE.filter((entry) => !THEIR_OWN.includes(entry)),
      ["somebody else is in their album", (a) => album(a, (id) => `INSERT INTO public.shared_moment_memberships(moment_id, user_id, status) VALUES (${id}, ${lit(a.somebodyElse)}, 'accepted')`)],
      ["somebody else wrote in their album", (a) => album(a, (id) => `INSERT INTO public.shared_moment_contributions(moment_id, contributor_id, caption) VALUES (${id}, ${lit(a.somebodyElse)}, 'synthetic')`)],
    ], stranger, strangersTrip);
    const leaving = await asksToLeave(user);
    await assertGone(leaving, (await attempt(leaving)).out);
    const wrong: string[] = [];
    for (const { what, place, post } of venues) {
      if (!(await isListed(place))) wrong.push(`${what}: the place is gone`);
      if (await namedBy(post)) wrong.push(`${what}: the post is still named`);
    }
    assert.deepEqual(wrong, []);
  });

  // ── a place that cannot be taken away ──────────────────────────────────────

  const outages: Array<[string, string, ((a: Around) => string)?]> = [
    ["the place cannot be deleted", "DELETE places"],
    ["who else uses it cannot be read", "GET place_votes"],
    ["the reference of a place that stays cannot be deleted", "DELETE external_place_references", KEEPS_A_PLACE.find(([what]) => what === "somebody else reviewed it")![1]],
    ["their report about it cannot be erased", "rpc/erase_intel_for_actor", KEEPS_A_PLACE.find(([what]) => what === "the author observed something there")![1]],
    ["their hidden gem there cannot be deleted", "DELETE hidden_gems", KEEPS_A_PLACE.find(([what]) => what.startsWith("the author's own hidden gem"))![1]],
    ["their album there cannot be deleted", "DELETE shared_moments", KEEPS_A_PLACE.find(([what]) => what === "the author's own moment is there")![1]],
    ["who else is in their album cannot be read", "GET shared_moment_memberships", KEEPS_A_PLACE.find(([what]) => what === "the author's own moment is there")![1]],
  ];
  for (const [what, call, sql] of outages) {
    it(`${what}: the attempt is not reported as done, and the next one finishes`, async () => {
      const { user } = await h.account(), shown = await shows(user, 1), leaving = await asksToLeave(user);
      if (sql) await db.exec(sql({ placeId: shown.place, author: user, somebodyElse: stranger, tripId: strangersTrip }));

      const first = await attempt(leaving, call);
      assert.ok(first.refused > 0, "the outage was met");
      assert.equal(first.out.ok, false);
      assert.match(failed(first.out).find(({ step }) => step === "tombstone_or_delete_posts")?.error ?? "", new RegExp(`^1 of 3 post\\(s\\) failed to erase: place of post ${shown.post}`));
      assert.deepEqual([await isListed(shown.place), await namedBy(shown.post), await authorOf(shown.post)], [true, true, user], "the post stays, because only it leads to the place");
      assert.deepEqual(await db.query(`SELECT count(*)::int AS n FROM public.posts WHERE author_id = ${lit(user)}`), [{ n: 1 }], "and the posts without one do not wait for it");
      assert.deepEqual([await h.authPresent(user), (await h.receiptOf(leaving.opts.generation)).status], [true, "failed"]);

      await assertGone(leaving, (await attempt(leaving)).out);
      assert.deepEqual(await references(), []);
      assert.deepEqual(await places(), what.includes("that stays") ? [shown.place] : []);
      assert.deepEqual((await h.receiptOf(leaving.opts.generation)).deleted_counts.posts, 2, "each post is counted once");
    });
  }

  it("the places are read before any post is touched: if they cannot be, no post goes", async () => {
    const { user } = await h.account(), shown = await shows(user, 1), leaving = await asksToLeave(user);
    const { out, refused } = await attempt(leaving, "GET external_place_references");
    assert.ok(refused > 0 && !out.ok);
    assert.deepEqual([await isListed(shown.place), await namedBy(shown.post), await authorOf(shown.post)], [true, true, user]);
    await assertGone(leaving, (await attempt(leaving)).out);
    assert.deepEqual([await places(), await references()], [[], []]);
  });

  it("wherever an attempt dies on the way, the next one leaves no place", async () => {
    /** Somebody with two places, one of which their own gem, album and report keep. */
    const person = async () => {
      const { user } = await h.account(), first = await shows(user, 1);
      await shows(user, 2);
      for (const [, sql] of THEIR_OWN) await db.exec(sql({ placeId: first.place, author: user, somebodyElse: stranger, tripId: strangersTrip }));
      return asksToLeave(user);
    };
    const whole = await person(), { out, calls } = await attempt(whole);
    await assertGone(whole, out);
    // By name and turn, not by number: the posts go in the order of their random ids.
    const STEPS: Record<string, number> = { "rpc/erase_intel_for_actor": 1, "DELETE hidden_gems": 1, "DELETE shared_moments": 2, "DELETE places": 2, "rpc/erase_account_post": 4 };
    const way = calls.slice(0, calls.lastIndexOf("rpc/erase_account_post") + 1).filter((call) => call in STEPS);
    assert.deepEqual(Object.fromEntries(Object.keys(STEPS).map((step) => [step, way.filter((call) => call === step).length])), STEPS, "the way leads through every step that a place depends on");
    for (const [at, call] of way.entries()) {
      const nth = way.slice(0, at + 1).filter((one) => one === call).length, leaving = await person();
      await diesAfter(leaving, call, nth);
      // Nothing in the product lets go of a claim whose worker is gone; this stands in for the operator.
      await db.exec(`UPDATE public.user_deletion_requests SET status = 'failed', execution_token = NULL, execution_lease_expires_at = NULL, failure_code = 'execution_incomplete', retry_count = retry_count + 1
        WHERE recovery_generation = ${lit(leaving.opts.generation)} AND status = 'executing'`);
      assert.equal((await attempt(leaving)).out.ok, true);
      assert.deepEqual([await places(), await references()], [[], []], `died after ${call}, number ${nth}`);
    }
  });

  // ── the route of a booking ─────────────────────────────────────────────────

  /** A booking of `who` on trip `tripId` whose route in the calendar starts and ends at the place. */
  const booking = (who: string, tripId: string, place: string, status: string) => {
    const id = randomUUID();
    return { id, sql: `INSERT INTO public.trip_reservations(id, trip_id, user_id, type, title, status, cancelled_at) VALUES (${lit(id)}, ${lit(tripId)}, ${lit(who)}, 'transport', 'synthetic', ${lit(status)}, ${status === "cancelled" ? "now()" : "NULL"});
      INSERT INTO public.trip_reservation_calendar_reviews(reservation, owner_id, revision, mode, origin, destination) VALUES (${lit(id)}, ${lit(who)}, 1, 'timed', ${lit(place)}, ${lit(place)})` };
  };
  const routes = async (place: string) => (await db.query<Row>(`SELECT count(*)::int AS n FROM public.trip_reservation_calendar_reviews WHERE ${lit(place)} IN (origin, destination)`))[0]!.n;

  it("no booking of their own keeps a place, whatever became of it and whatever else of theirs is there", async () => {
    const { user } = await h.account(), own = await trip(user), other = await trip(user);
    const venues: Array<Shown & { what: string }> = [];
    const at = async (what: string, sql: (place: string) => string) => {
      const shown = await shows(user, venues.length);
      await db.exec(sql(shown.place));
      assert.ok((await routes(shown.place)) > 0, "CONTROL: a route is there");
      venues.push({ what, ...shown });
    };
    for (const status of ["confirmed", "cancelled", "dismissed", "pending_confirm"]) await at(status, (place) => booking(user, own, place, status).sql);
    // They are not on the stranger's trip any more, and the function of 4295 refuses them.
    for (const status of ["confirmed", "cancelled"]) await at(`${status}, on a trip they have left`, (place) => booking(user, strangersTrip, place, status).sql);
    for (const status of ["confirmed", "cancelled"]) {
      await at(`${status}, shown on a second trip as well`, (place) => { const { id, sql } = booking(user, own, place, status); return `${sql}; INSERT INTO public.trip_reservation_links(trip, reservation) VALUES (${lit(other)}, ${lit(id)})`; });
    }
    for (const [what, sql] of [...THEIR_OWN, ...BY_SOMEBODY_ELSE]) await at(`cancelled, and ${what} (all theirs)`, (place) => `${booking(user, own, place, "cancelled").sql}; ${sql({ placeId: place, author: user, somebodyElse: user, tripId: own })}`);
    const leaving = await asksToLeave(user);
    await assertGone(leaving, (await attempt(leaving)).out);
    const left: string[] = [];
    for (const { what, place, post } of venues) if ((await isListed(place)) || (await namedBy(post))) left.push(what);
    assert.deepEqual(left, []);
  });

  it("where somebody else booked as well, the place stays with their route, and nothing names the post", async () => {
    const { user } = await h.account(), shown = await shows(user, 1), leaving = await asksToLeave(user);
    await db.exec(`${booking(user, await trip(user), shown.place, "cancelled").sql}; ${booking(stranger, strangersTrip, shown.place, "confirmed").sql}`);
    await assertGone(leaving, (await attempt(leaving)).out);
    assert.deepEqual([await isListed(shown.place), await routes(shown.place), await namedBy(shown.post)], [true, 1, false]);
  });

  it("a place that waited for the account to go and cannot be taken away then is told, and the server's sweep finishes", async () => {
    const { user } = await h.account(), shown = await shows(user, 1), leaving = await asksToLeave(user);
    await db.exec(booking(user, await trip(user), shown.place, "cancelled").sql);
    const { out, refused } = await attempt(leaving, "DELETE places", async () => !(await h.authPresent(user)));
    assert.ok(refused > 0, "the outage was met, after the account was gone");
    assert.deepEqual([out.ok, failed(out).map(({ step }) => step), out.warnings.length], [true, ["take_places_of_bookings"], 1]);
    assert.match(out.warnings[0]!, /still on the shared list/);
    assert.deepEqual([await isListed(shown.place), await namedBy(shown.post)], [true, true], "the reference stays, because only it leads to the place");
    await runGonePostSweep(db.client);
    assert.deepEqual([await places(), await references()], [[], []]);
  });

  it("an attempt that breaks off with a place still waiting loses nothing, also when the sweep comes in between", async () => {
    const { user } = await h.account(), shown = await shows(user, 1), leaving = await asksToLeave(user);
    await db.exec(booking(user, await trip(user), shown.place, "cancelled").sql);
    const first = await attempt(leaving, "PATCH collections");
    assert.ok(first.refused > 0 && !first.out.ok);
    assert.deepEqual([await authorOf(shown.post), await isListed(shown.place), await namedBy(shown.post)], [undefined, true, true], "CONTROL: the post is gone, its place waits");
    assert.deepEqual(await runGonePostSweep(db.client), { withdrawn: 0, waiting: 1, failed: 0 });
    assert.deepEqual([await isListed(shown.place), await namedBy(shown.post)], [true, true]);
    await assertGone(leaving, (await attempt(leaving)).out);
    assert.deepEqual(await runGonePostSweep(db.client), { withdrawn: 1, waiting: 0, failed: 0 });
    assert.deepEqual([await places(), await references()], [[], []]);
  });

  // ── accounts that an earlier server deleted ────────────────────────────────

  /** What the deletion did before it knew about places: the post goes, or stays for the replies without its author. */
  const asBefore = (post: string, kept = false) => db.exec(kept ? `SELECT public.tombstone_post(${lit(post)})` : `DELETE FROM public.posts WHERE id = ${lit(post)}`);
  /** The sweep, from its beginning to its end. */
  async function wholeSweep(): Promise<number> {
    let after: string | null = null, pages = 0, withdrawn = 0;
    do { const page = await sweepGonePosts(db.client, after); after = page.next; withdrawn += page.withdrawn; pages += 1; } while (after && pages < 50);
    assert.equal(after, null, "it came to its end");
    return withdrawn;
  }

  it("the sweep takes away what an earlier deletion left, and nothing of a post that is still there", async () => {
    const author = (await db.seedUser("places-earlier")).id;
    const gone = await shows(author, 101), kept = await shows(author, 102), alive = await shows(stranger, 103); // away from the venues of `around`
    const used = await around(author, KEEPS_A_PLACE.filter((entry) => !THEIR_OWN.includes(entry) && !entry[0].includes("reservation")), stranger, strangersTrip);
    // Many posts behind one place, and a key that names no post: neither stops the sweep, nor ends it early.
    await db.exec(`WITH p AS (INSERT INTO public.posts(author_id, content, visibility, status) SELECT ${lit(stranger)}, 'synthetic', 'public', 'active' FROM generate_series(1, 230) RETURNING id)
      INSERT INTO public.external_place_references(place_id, provider, provider_place_id) SELECT ${lit(alive.place)}, 'user', 'post:' || id FROM p;
      INSERT INTO public.external_place_references(place_id, provider, provider_place_id) VALUES (${lit(alive.place)}, 'user', 'post:synthetic')`);
    await asBefore(gone.post); await asBefore(kept.post, true);
    for (const { post } of used) await asBefore(post);
    assert.deepEqual([await isListed(gone.place), await isListed(kept.place)], [true, true], "CONTROL: that is what was left behind");

    assert.equal(await wholeSweep(), 2 + used.length);

    assert.deepEqual([await isListed(gone.place), await isListed(kept.place), await isListed(alive.place)], [false, false, true]);
    const wrong: string[] = [];
    for (const { what, place, post } of used) if (!(await isListed(place)) || (await namedBy(post))) wrong.push(what);
    assert.deepEqual(wrong, [], "a place that is used stays, without the trace of the post");
    assert.deepEqual([(await references()).length, await namedBy(alive.post)], [232, true], "every reference of a post that is there is untouched");
    assert.equal(await wholeSweep(), 0, "and there is nothing left to do");
  });

  it("the server's own rounds get there page by page", async () => {
    const author = (await db.seedUser("places-rounds")).id, gone = await shows(author, 1), alive = await shows(stranger, 2);
    await db.exec(`WITH p AS (INSERT INTO public.posts(author_id, content, visibility, status) SELECT ${lit(stranger)}, 'synthetic', 'public', 'active' FROM generate_series(1, 230) RETURNING id)
      INSERT INTO public.external_place_references(place_id, provider, provider_place_id) SELECT ${lit(alive.place)}, 'user', 'post:' || id FROM p;
      UPDATE public.external_place_references SET id = 'ffffffff-ffff-4fff-bfff-ffffffffffff' WHERE provider_place_id = ${lit(`post:${gone.post}`)}`);
    await asBefore(gone.post);
    for (let round = 0; round < 4 && (await isListed(gone.place)); round++) await runGonePostSweep(db.client);
    assert.deepEqual([await isListed(gone.place), await namedBy(gone.post), await isListed(alive.place)], [false, false, true]);
  });

  it("the sweep takes no place because of an answer that failed, or was wrong", async () => {
    const alive = await shows(stranger, 1), author = (await db.seedUser("places-doubt")).id, gone = await shows(author, 2);
    await asBefore(gone.post);
    const untouched = async (what: string) => assert.deepEqual([await isListed(alive.place), await namedBy(alive.post), await isListed(gone.place), await namedBy(gone.post)], [true, true, true, true], what);
    const unread = await answering((call) => (call === "GET posts" ? outage() : undefined), () => assert.rejects(sweepGonePosts(db.client), /posts read/));
    assert.ok(unread.answered > 0); await untouched("the posts could not be read");
    const broken = await answering((call) => (call === "DELETE places" ? outage() : undefined), () => sweepGonePosts(db.client));
    assert.deepEqual([broken.result.failed, broken.result.withdrawn], [1, 0]); await untouched("the place could not be deleted");
    // The page of posts comes back empty although they are there.
    const empty = await answering((call, url) => (call === "GET posts" && String(url.searchParams.get("id")).startsWith("in.") ? Response.json([]) : undefined), () => sweepGonePosts(db.client));
    assert.equal(empty.answered, 1);
    assert.deepEqual([await isListed(alive.place), await namedBy(alive.post), await isListed(gone.place)], [true, true, false], "a second read of the post itself decides");
  });

  it("removing the content alone takes the places of the posts, and leaves an album that stays its place", async () => {
    const user = (await db.seedUser("places-content-only")).id, alone = await shows(user, 1), withAlbum = await shows(user, 2);
    await db.exec(album({ placeId: withAlbum.place, author: user, somebodyElse: stranger, tripId: strangersTrip }, () => ""));
    const out = await executeAccountDeletion(h.worker(user).client, user, { actorId: null, contentOnly: true });
    assert.deepEqual([out.ok, failed(out)], [true, []]);
    assert.deepEqual([await isListed(alone.place), await places(), await references()], [false, [withAlbum.place], []]);
    assert.deepEqual(await db.query(`SELECT place_id FROM public.shared_moments WHERE owner_id = ${lit(user)}`), [{ place_id: withAlbum.place }]);
  });
});
