/**
 * What an administrator needs to decide an appeal: what it is about, its pictures also when it is hidden, and that two
 * administrators cannot both decide it (routes/appeals.ts, lib/appealSubject.ts, lib/appealEvidence.ts).
 *
 * The double refuses a column that the live schema does not have, because this reads eight tables. Every answer is
 * compared with what stands in the tables afterwards, not only with its status.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/appealsForAdministrators.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { makeSchemaStrictClient, type Row, type Seed } from "./helpers/schemaStrictSupabase.js";
import { noopLog } from "./helpers/failClosedSupabase.js";
import appealsRouter from "../routes/appeals.js";

const uuid = (kind: string, n: number) => `${kind.padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = uuid("a", 1), COLLEAGUE = uuid("a", 2), ALICE = uuid("b", 1), BOB = uuid("b", 2), TARGET = uuid("c", 1), OTHER = uuid("c", 2), BOOKING = uuid("d", 1);
const appealId = (n: number) => uuid("e", n);
const photo = (who: string, n: number) => `post-media/${who}/${1790000000000 + n}.jpg`;

let tables: Seed, unreadable: Set<string>, signed: string[], strict: ReturnType<typeof makeSchemaStrictClient>;
/** Runs once, right after the appeal was read for a decision. */
let meanwhile: (() => void) | null;

function appeal(n: number, over: Row = {}): Row {
  return { id: appealId(n), appellant_id: ALICE, target_type: "review", target_id: TARGET, reason: "It was not me.", evidence_url: null, state: "under_review", moderator_id: null, resolution_note: null, created_at: `2026-12-2${n}T00:00:00Z`, updated_at: `2026-12-2${n}T00:00:00Z`, ...over };
}
const review = (over: Row = {}): Row => ({ id: TARGET, reviewer_id: ALICE, entity_type: "trip", entity_id: uuid("d", 9), rating: 2, body: "The boat was late.", state: "hidden", photos: [photo(ALICE, 1), photo(ALICE, 2)], ...over });

function install() {
  strict = makeSchemaStrictClient(tables);
  const from = (table: string) => {
    const b = strict.from(table);
    let window: [number, number] | null = null;
    const answer = async (r: any) => {
      if (unreadable.has(table)) return { data: null, error: { code: "57014", message: "timeout" } };
      return Array.isArray(r?.data) && window ? { ...r, data: r.data.slice(window[0], window[1] + 1) } : r;
    };
    b.range = (from: number, to: number) => { window = [from, to]; return b; };
    const then = b.then, one = b.maybeSingle;
    b.then = (ok: any, no: any) => then((r: any) => answer(r).then(ok), no);
    b.maybeSingle = (...args: any[]) => ({ then: (ok: any, no: any) => one.apply(b, args).then((r: any) => answer(r).then((a) => { if (table === "appeals" && meanwhile) { const now = meanwhile; meanwhile = null; now(); } return ok(a); }), no) });
    return b;
  };
  const storage = {
    getBucket: async (id: string) => ({ data: { id }, error: null }),
    from: (bucket: string) => ({ createSignedUrl: async (path: string, seconds: number) => { signed.push(`${bucket}/${path} ${seconds}`); return { data: { signedUrl: `https://storage.test/${path}` }, error: null }; } }),
  };
  const auth = { getUser: async (token: string) => (tables.profiles!.some((p) => p.id === token) ? { data: { user: { id: token } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) };
  _setTestClient({ from, storage, auth } as any, true);
}
beforeEach(() => {
  unreadable = new Set(); signed = []; meanwhile = null;
  const person = (id: string, handle: string, role = "user") => ({ id, handle, display_name: handle.toUpperCase(), avatar_url: null, role, account_status: "active" });
  tables = {
    profiles: [person(ADMIN, "admin", "admin"), person(COLLEAGUE, "colleague", "admin"), person(ALICE, "alice"), person(BOB, "bob")],
    appeals: [appeal(1)], reviews: [review()], admin_access_log: [], notifications: [], rent_buddy_bookings: [], rent_buddy_profiles: [],
  };
  install();
});

let server: http.Server, base: string;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = noopLog; next(); });
  app.use("/api", appealsRouter);
  server = http.createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(async () => { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); _setTestClient(null, false); });

async function call(method: string, path: string, as = ADMIN, body?: unknown): Promise<{ status: number; body: any; raw: string }> {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const raw = await res.text();
  return { status: res.status, raw, body: JSON.parse(raw) };
}
const queue = async (as = ADMIN) => {
  const answer = await call("GET", "/appeals", as);
  assert.deepEqual([answer.status, strict.deadColumnErrors], [200, []], answer.raw);
  return answer;
};
const photos = (as = ADMIN, id = appealId(1)) => call("GET", `/appeals/${id}/photos`, as);
const decide = (state: string, as = ADMIN, note?: string) => call("PATCH", `/appeals/${appealId(1)}`, as, { state, ...(note ? { resolutionNote: note } : {}) });

describe("the queue says what an appeal is about", () => {
  const ok = (parts: object) => ({ state: "ok", title: null, text: null, rating: null, status: null, photos: 0, ...parts });
  const cases: Array<[kind: string, table: string, row: Row, about: object]> = [
    ["review", "reviews", review(), ok({ text: "The boat was late.", rating: 2, status: "hidden", photos: 2 })],
    ["post", "posts", { author_id: ALICE, content: "Sunrise", deleted_at: "2026-12-20T00:00:00Z", media_count: 3 }, ok({ text: "Sunrise", status: "removed", photos: 3 })],
    ["post", "posts", { author_id: ALICE, content: "Sunrise", status: "hidden", deleted_at: null, media_count: 3 }, ok({ text: "Sunrise", status: "hidden", photos: 3 })],
    ["memory", "memories", { owner_id: ALICE, title: "Hoi An", caption: "Lanterns", state: "removed" }, ok({ title: "Hoi An", text: "Lanterns", status: "removed", photos: null })],
    ["highlight", "highlights", { owner_id: ALICE, caption: "Surf", deleted_at: null, media_type: "image" }, ok({ text: "Surf", status: "visible", photos: null })],
    ["story", "stories", { owner_id: ALICE, caption: "By the river", state: "removed", media_type: "video/mp4" }, ok({ text: "By the river", status: "removed", photos: null })],
    ["shared_moment", "shared_moments", { owner_id: ALICE, title: "Lantern festival", description: "Bring a light", status: "removed" }, ok({ title: "Lantern festival", text: "Bring a light", status: "removed", photos: null })],
    ["event", "events", { host_id: ALICE, title: "Beach walk", state: "cancelled" }, ok({ title: "Beach walk", status: "cancelled" })],
    ["event_membership", "events", { host_id: BOB, title: "Beach walk", state: "open" }, ok({ title: "Beach walk", status: "open" })],
    ["no_show", "events", { host_id: BOB, title: "Beach walk", state: "completed" }, ok({ title: "Beach walk", status: "completed" })],
    ["trip", "trips", { owner_id: ALICE, title: "Vietnam", status: "cancelled" }, ok({ title: "Vietnam", status: "cancelled" })],
    ["trip_membership", "trips", { owner_id: BOB, title: "Vietnam", status: "planning" }, ok({ title: "Vietnam", status: "planning" })],
    ["trust_score_event", "trust_events", { user_id: ALICE, event_type: "no_show", status: "active" }, ok({ title: "no_show", status: "active" })],
  ];
  for (const [kind, table, row, about] of cases) it(`${kind}, and says so when it is gone or cannot be read`, async () => {
    tables.appeals = [appeal(1, { target_type: kind })];
    tables[table] = [{ id: TARGET, ...row }];
    install();
    const [first] = (await queue()).body.appeals;
    assert.deepEqual([first.about, first.closed], [about, null]);
    tables[table] = [];
    install();
    assert.deepEqual((await queue()).body.appeals[0].about, { state: "not_found" });
    unreadable.add(table);
    assert.deepEqual((await queue()).body.appeals[0].about, { state: "unavailable" }, "the queue itself is still there");
  });

  it("a restriction, in the words its person reads, without the reason, which can name a reporter", async () => {
    tables.appeals = [appeal(1, { target_type: "trust_restriction" })];
    tables.trust_restrictions = [{ id: TARGET, user_id: ALICE, restriction_type: "messaging", lifted_at: null, reason: "reported by bob" }];
    install();
    const { body, raw } = await queue();
    assert.match(body.appeals[0].about.text, /cannot start new conversations/);
    assert.ok(!raw.includes("reported by"));
  });

  it("a warning has nothing to show", async () => {
    tables.appeals = [appeal(1, { target_type: "account_warning" })];
    install();
    assert.deepEqual((await queue()).body.appeals[0].about, { state: "unsupported" });
  });

  it("what belongs to somebody else is not shown: an appeal is no way to have a stranger's memory read", async () => {
    tables.appeals = [appeal(1, { target_type: "memory" })];
    tables.memories = [{ id: TARGET, owner_id: BOB, title: "Private", caption: "Only for me", state: "published" }];
    tables.memory_items = [{ id: OTHER, memory_id: TARGET, media_type: "image", media_url: photo(BOB, 1), position: 0 }];
    install();
    const { body, raw } = await queue();
    assert.deepEqual(body.appeals[0].about, { state: "not_theirs" });
    assert.ok(!raw.includes("Private") && !raw.includes("Only for me"));
    assert.deepEqual([(await photos()).body, signed], [NOTHING, []]);
  });

  it("the restorations that are still owed name the person and the trip", async () => {
    tables.appeals = [appeal(1, { target_type: "trip_membership", state: "approved" })];
    tables.trips = [{ id: TARGET, owner_id: BOB, title: "Vietnam", status: "planning" }];
    tables.trip_members = [];
    install();
    const { status, body } = await call("GET", "/appeals/restorations/pending");
    assert.deepEqual([status, strict.deadColumnErrors], [200, []]);
    assert.deepEqual(body.pending.map((p: any) => [p.appealId, p.appellant, p.about.title]), [[appealId(1), { handle: "alice", displayName: "ALICE" }, "Vietnam"]]);
  });
});

const NOTHING = { photos: [], videos: [], more: false };

describe("the pictures of what an appeal is about", () => {
  const url = (who: string, n: number) => ({ state: "ok", url: `https://storage.test/${photo(who, n).slice("post-media/".length)}` });

  it("those of a hidden review open for a minute, and the look is noted with the person they belong to", async () => {
    const { status, body } = await photos();
    assert.deepEqual([status, body, strict.deadColumnErrors], [200, { ...NOTHING, photos: [url(ALICE, 1), url(ALICE, 2)] }, []]);
    assert.deepEqual(signed, [`${photo(ALICE, 1)} 60`, `${photo(ALICE, 2)} 60`]);
    assert.deepEqual(tables.admin_access_log!.map((l) => [l.admin_id, l.record_type, l.record_id, l.action_taken, l.reason]), [[ADMIN, "profile", ALICE, "expand", `photos of what appeal ${appealId(1)} is about`]]);
  });

  for (const [kind, seed, want] of [
    ["post", { posts: [{ id: TARGET, author_id: ALICE }], post_media: [{ id: OTHER, post_id: TARGET, user_id: ALICE, media_type: "image", public_url: photo(ALICE, 1), thumbnail_url: null, sort_order: 0 }, { id: BOOKING, post_id: TARGET, user_id: ALICE, media_type: "video", public_url: `post-media/${ALICE}/2.mp4`, thumbnail_url: photo(ALICE, 2), sort_order: 1 }] }, [1, 2]],
    ["highlight", { highlights: [{ id: TARGET, owner_id: ALICE, media_type: "image", media_url: photo(ALICE, 1) }] }, [1]],
    ["memory", { memories: [{ id: TARGET, owner_id: ALICE }], memory_items: [{ id: OTHER, memory_id: TARGET, media_type: "image", media_url: photo(ALICE, 1), position: 0 }] }, [1]],
    ["trip", { trips: [{ id: TARGET, owner_id: ALICE }] }, []],
  ] as const) it(`of a ${kind}`, async () => {
    tables.appeals = [appeal(1, { target_type: kind })];
    Object.assign(tables, structuredClone(seed));
    install();
    const { status, body } = await photos();
    // What stands beside a photo comes with it where people write there; these have no words.
    assert.deepEqual([status, body, strict.deadColumnErrors], [200, { ...NOTHING, photos: want.map((n) => ({ ...url(ALICE, n), ...(["highlight", "memory"].includes(kind) ? { words: null } : {}) })) }, []]);
  });

  it("of a story that was taken down: the video, by itself, for ten minutes", async () => {
    tables.appeals = [appeal(1, { target_type: "story" })];
    tables.stories = [{ id: TARGET, owner_id: ALICE, media_type: "video", media_url: photo(ALICE, 1), state: "removed" }];
    install();
    const { status, body } = await photos();
    assert.deepEqual([status, body, strict.deadColumnErrors], [200, { ...NOTHING, videos: [{ ...url(ALICE, 1), words: null }] }, []]);
    assert.deepEqual([signed, tables.admin_access_log!.length], [[`${photo(ALICE, 1)} 600`], 1], "a look at a video is noted too");
  });

  it("of a shared moment: what each member uploaded, and nothing that waits for its owner", async () => {
    tables.appeals = [appeal(1, { target_type: "shared_moment" })];
    tables.shared_moments = [{ id: TARGET, owner_id: ALICE, status: "removed" }];
    const post = (id: string, author_id: string) => ({ id, author_id, content: "Lanterns", media_urls: [photo(author_id, 1)], media_type: "image/jpeg", visibility: "public", status: "active", post_status: "published", publish_at: null, deleted_at: null });
    tables.posts = [post(OTHER, BOB), post(BOOKING, ALICE)];
    tables.shared_moment_contributions = [[OTHER, "approved"], [BOOKING, "pending"]].map(([post_id, status]) => ({ id: post_id, moment_id: TARGET, contributor_id: BOB, post_id, media_asset_id: null, caption: null, status, created_at: "2026-12-01T00:00:00Z" }));
    install();
    const { status, body } = await photos();
    assert.deepEqual([status, body, strict.deadColumnErrors], [200, { ...NOTHING, photos: [{ ...url(BOB, 1), words: "Lanterns" }] }, []]);
  });

  it("only files of the person who appeals open, whatever stands in the row", async () => {
    tables.reviews = [review({ photos: [photo(BOB, 1), "https://tracker.example.com/1.jpg"] })];
    install();
    assert.deepEqual([(await photos()).body, signed, tables.admin_access_log], [NOTHING, [], []]);
    tables.appeals = [appeal(1, { target_type: "highlight" })];
    tables.highlights = [{ id: TARGET, owner_id: ALICE, media_type: "image", media_url: photo(BOB, 1) }];
    install();
    assert.deepEqual([(await photos()).body, signed], [{ ...NOTHING, photos: [{ state: "not_opened", words: null }] }, []]);
  });

  it("stay closed for everybody else, and what cannot be read is no empty answer", async () => {
    const closed = async (want: number, answer: ReturnType<typeof photos>) => { const { status, body } = await answer; assert.deepEqual([status, body.photos, signed, tables.admin_access_log], [want, undefined, [], []]); };
    await closed(403, photos(ALICE));
    await closed(403, photos(BOB));
    await closed(401, photos("nobody"));
    await closed(404, photos(ADMIN, appealId(9)));
    await closed(400, photos(ADMIN, "1"));
    unreadable = new Set(["appeals"]);
    await closed(503, photos());
    unreadable = new Set(["reviews"]); // whose booking it is about cannot be read either, and that is asked first
    await closed(500, photos());
    tables.appeals = [appeal(1, { target_type: "highlight" })];
    tables.highlights = [];
    install();
    unreadable = new Set(["highlights"]);
    await closed(503, photos());
  });
});

describe("what is not for this administrator", () => {
  const onBooking = () => {
    tables.reviews = [review({ entity_type: "rent_buddy_booking", entity_id: BOOKING })];
    tables.rent_buddy_bookings = [{ id: BOOKING, traveler_id: ADMIN, group_lead_id: null, buddy_id: null }];
    install();
  };
  it("a review on a booking of their own: neither its words nor its pictures, and no decision", async () => {
    onBooking();
    const { body, raw } = await queue();
    assert.deepEqual([body.appeals[0].about, body.appeals[0].closed], [{ state: "closed" }, "own_booking"]);
    assert.ok(!raw.includes("The boat was late."));
    assert.deepEqual([(await photos()).status, (await decide("approved")).body.error, signed, tables.appeals![0]!.state], [403, "own_booking", [], "under_review"]);
  });
  it("a colleague sees and decides it", async () => {
    onBooking();
    assert.equal((await queue(COLLEAGUE)).body.appeals[0].closed, null);
    assert.equal((await photos(COLLEAGUE)).body.photos.length, 2);
    assert.equal((await decide("approved", COLLEAGUE)).status, 200);
    assert.deepEqual([tables.appeals![0]!.state, tables.reviews![0]!.state], ["approved", "published"]);
  });
  // Owner, 2026-12-25: "Block own appeals".
  for (const [kind, table, row] of [
    ["post", "posts", { author_id: ADMIN, deleted_at: "2026-12-20T00:00:00Z" }], ["review", "reviews", { reviewer_id: ADMIN, entity_type: "trip", state: "hidden", photos: [photo(ADMIN, 1)] }],
    ["trust_restriction", "trust_restrictions", { user_id: ADMIN, restriction_type: "messaging", lifted_at: null }], ["account_warning", null, null],
  ] as const) it(`an appeal of their own, here about a ${kind}: listed as closed to them, and no step of it is theirs`, async () => {
    tables.appeals = [appeal(1, { appellant_id: ADMIN, target_type: kind, evidence_url: photo(ADMIN, 2) })];
    if (table) tables[table] = [{ id: TARGET, ...row }];
    install();
    const before = structuredClone(tables);
    assert.deepEqual((await queue()).body.appeals.map((a: any) => a.closed), ["own_appeal"]);
    for (const [from, to] of [["submitted", "under_review"], ["under_review", "approved"], ["under_review", "denied"]] as const) {
      tables.appeals![0]!.state = from;
      const { status, body } = await decide(to);
      assert.deepEqual([status, body.error, tables.appeals![0]!.state], [403, "own_appeal", from], to);
      assert.match(body.message, /Another administrator has to decide it/);
    }
    for (const door of ["photos", "evidence"]) assert.equal((await call("GET", `/appeals/${appealId(1)}/${door}`)).body.error, "own_appeal", door);
    assert.deepEqual([tables, signed], [before, []], "nothing was changed, told, opened or noted");
  });
  it("a colleague decides it", async () => {
    tables.appeals = [appeal(1, { appellant_id: ADMIN })];
    tables.reviews = [review({ reviewer_id: ADMIN })];
    install();
    assert.equal((await queue(COLLEAGUE)).body.appeals[0].closed, null);
    assert.equal((await decide("approved", COLLEAGUE)).status, 200);
    assert.deepEqual([tables.appeals![0]!.state, tables.appeals![0]!.moderator_id, tables.reviews![0]!.state], ["approved", COLLEAGUE, "published"]);
  });
  it("what an upheld appeal of their own still owes is restored by a colleague too", async () => {
    tables.appeals = [appeal(1, { appellant_id: ADMIN, target_type: "trip_membership", state: "approved" })];
    tables.trips = [{ id: TARGET, owner_id: BOB, title: "Vietnam", status: "planning" }];
    tables.trip_members = [];
    install();
    const closed = async (as: string) => (await call("GET", "/appeals/restorations/pending", as)).body.pending.map((p: any) => p.closed);
    assert.deepEqual([await closed(ADMIN), await closed(COLLEAGUE)], [["own_appeal"], [null]]);
    const retry = (as: string) => call("POST", `/appeals/${appealId(1)}/restoration/retry`, as);
    assert.equal((await retry(ADMIN)).body.error, "own_appeal");
    assert.notEqual((await retry(COLLEAGUE)).body.error, "own_appeal");
  });
  it("their own hosting restriction keeps the words it had", async () => {
    tables.appeals = [appeal(1, { appellant_id: ADMIN, target_type: "trust_restriction" }), appeal(2, { appellant_id: ADMIN, target_type: "trust_restriction", target_id: OTHER })];
    tables.trust_restrictions = [{ id: TARGET, user_id: ADMIN, restriction_type: "hosting", lifted_at: null }, { id: OTHER, user_id: ADMIN, restriction_type: "messaging", lifted_at: null }];
    install();
    assert.deepEqual((await queue()).body.appeals.map((a: any) => a.closed), ["own_buddy_profile", "own_appeal"]);
  });
});

describe("two administrators at the same moment", () => {
  const colleagueDecides = (state: string) => { meanwhile = () => Object.assign(tables.appeals![0]!, { state, moderator_id: COLLEAGUE, resolution_note: "theirs" }); };
  const stored = () => { const { state, moderator_id, resolution_note } = tables.appeals![0]!; return [state, moderator_id, resolution_note]; };

  it("the decision that was there first stays, and nobody is told the second one", async () => {
    colleagueDecides("approved");
    const { status, body } = await decide("denied", ADMIN, "mine");
    assert.deepEqual([status, body.error], [409, "conflict"]);
    assert.deepEqual([stored(), tables.notifications], [["approved", COLLEAGUE, "theirs"], []]);
  });
  it("an approval that comes second says that it may have given something back already", async () => {
    colleagueDecides("denied");
    const { status, body } = await decide("approved");
    assert.deepEqual([status, body.error, stored(), tables.notifications], [409, "conflict", ["denied", COLLEAGUE, "theirs"], []]);
    assert.match(body.message, /may be back already/);
    assert.equal(tables.reviews![0]!.state, "published");
  });
  it("one administrator alone takes it, decides it, and the person is told", async () => {
    tables.appeals![0]!.state = "submitted";
    assert.equal((await decide("under_review")).status, 200);
    const { status, body } = await decide("denied", ADMIN, "The log shows it.");
    assert.deepEqual([status, body.notified, stored()], [200, true, ["denied", ADMIN, "The log shows it."]]);
    assert.deepEqual(tables.notifications!.map((n) => [n.user_id, n.body]), [[ALICE, "Your appeal was denied. The log shows it."]]);
  });
  it("an appeal that cannot be read is not called missing", async () => {
    unreadable.add("appeals");
    assert.deepEqual([(await decide("approved")).status, stored()[0]], [503, "under_review"]);
  });
});
