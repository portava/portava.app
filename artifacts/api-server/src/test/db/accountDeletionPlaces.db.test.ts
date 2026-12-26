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
import { syncPostPlace } from "../../lib/places/postPlace.js";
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
  /** One attempt. `broken`: every request of that kind gets a 500, however often it is repeated. */
  async function attempt({ user, opts }: Leaving, broken?: string): Promise<{ out: DeletionOutcome; calls: string[]; refused: number }> {
    let refused = 0;
    const rest = (db.client as any).rest, real = rest.fetch;
    rest.fetch = async (input: any, init: any = {}) => {
      if (`${String(init.method ?? "GET").toUpperCase()} ${new URL(String(input?.url ?? input)).pathname.replace("/rest/v1/", "")}`.replace("POST rpc/", "rpc/") !== broken) return real(input, init);
      refused += 1;
      return new Response(JSON.stringify({ message: "synthetic outage", code: "57P01", details: null, hint: null }), { status: 500, headers: { "content-type": "application/json" } });
    };
    try {
      const worker = h.worker(user); // it sends through the function above
      return { out: await executeAccountDeletion(worker.client, user, opts), calls: worker.calls, refused };
    } finally { rest.fetch = real; }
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
    await db.exec(`UPDATE public.trip_reservations SET status = 'confirmed' WHERE user_id = ${lit(user)}`); // only a confirmed one can get a route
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
    const way = calls.slice(calls.indexOf("rpc/erase_intel_for_actor"), calls.lastIndexOf("rpc/erase_account_post") + 1).filter((call) => !call.startsWith("GET "));
    for (const [call, times] of [["DELETE hidden_gems", 1], ["DELETE shared_moments", 2], ["DELETE places", 2], ["rpc/erase_account_post", 4]] as const) {
      assert.equal(way.filter((one) => one === call).length, times, `the way leads through ${call}: ${way.join(", ")}`);
    }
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

  it("removing the content alone takes the places of the posts, and leaves an album that stays its place", async () => {
    const user = (await db.seedUser("places-content-only")).id, alone = await shows(user, 1), withAlbum = await shows(user, 2);
    await db.exec(album({ placeId: withAlbum.place, author: user, somebodyElse: stranger, tripId: strangersTrip }, () => ""));
    const out = await executeAccountDeletion(h.worker(user).client, user, { actorId: null, contentOnly: true });
    assert.deepEqual([out.ok, failed(out)], [true, []]);
    assert.deepEqual([await isListed(alone.place), await places(), await references()], [false, [withAlbum.place], []]);
    assert.deepEqual(await db.query(`SELECT place_id FROM public.shared_moments WHERE owner_id = ${lit(user)}`), [{ place_id: withAlbum.place }]);
  });
});
