/**
 * What an administrator sees of a reported story, highlight, memory or shared moment (lib/reportedContentMedia.ts), and
 * the door to it, GET /admin/moderation/reports/:id/content-photos.
 *
 * supabase-js is real, over a database in memory (helpers/ownedFilesWorld.ts). The storage signs whatever it is asked
 * for, so a file that must stay closed stays closed because nobody asked.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/reportedContentMedia.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { MOST_REPORTED_MEDIA, openReportedContentMedia } from "../lib/reportedContentMedia.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a5000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const OWNER = person(1), MEMBER = person(2), STRANGER = person(3), ADMIN = person(9), ID = person(20);
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString();
type Row = Record<string, any>;

const file = (who: string, n: number | string, end = "jpg") => `post-media/${who}/179000000000${n}.${end}`;
const opened = (ref: string, words: string | null = null) => ({ state: "ok", url: `http://owned-files.invalid/storage/v1/object/sign/${ref}?token=t`, words });
const closed = (words: string | null = null) => ({ state: "not_opened", words });
const HIDDEN = { state: "hidden", words: null }, down = { code: "57014", message: "canceling statement due to statement timeout" };

let w: OwnedFilesWorld;
/** Every address that was made: the file and for how many seconds. */
let signed: Array<[file: string, seconds: number]> = [];
beforeEach(() => {
  w = ownedFilesWorld(); signed = [];
  (w.client.storage as any).fetch = async (input: any, init: any) => {
    const ref = decodeURIComponent(new URL(String(input)).pathname.split("/object/sign/")[1]!);
    signed.push([ref, JSON.parse(init.body).expiresIn]);
    return Response.json({ signedURL: `/object/sign/${ref}?token=t` });
  };
});
const open = (kind: string, appellant?: string) => openReportedContentMedia(w.client, kind, ID, appellant);
const page = (photos: unknown[], videos: unknown[] = [], more = false) => ({ ok: true, photos, videos, more });
const GONE = { ok: false, reason: "gone" };

const story = (over: Row = {}) => { w.tables.stories = [{ id: ID, owner_id: OWNER, media_url: file(OWNER, 1), media_type: "photo", state: "active", ...over }]; };
const highlight = (over: Row = {}) => { w.tables.highlights = [{ id: ID, owner_id: OWNER, media_url: file(OWNER, 1), media_type: "image/jpeg", deleted_at: null, ...over }]; };
const memory = (items: Row[] = [{}], over: Row = {}) => {
  w.tables.memories = [{ id: ID, owner_id: OWNER, state: "published", ...over }];
  w.tables.memory_items = items.map((item, n) => ({ id: randomUUID(), memory_id: ID, media_url: file(OWNER, n + 1), media_type: "image/jpeg", caption: null, position: 100 + n, visibility: null, ...item })); // the stand-in sorts numbers as words
};
const post = (over: Row = {}): Row => ({ id: randomUUID(), author_id: MEMBER, content: "At the river", media_urls: [file(MEMBER, 1)], media_type: "image/jpeg", visibility: "public", status: "active", post_status: "published", publish_at: null, deleted_at: null, ...over });
const moment = (added: Array<{ post?: Row; asset?: Row; [column: string]: any }>, over: Row = {}) => {
  w.tables.shared_moments = [{ id: ID, owner_id: OWNER, status: "active", ...over }];
  w.tables.posts = added.flatMap((one) => (one.post ? [one.post] : []));
  w.tables.media_assets = added.flatMap((one) => (one.asset ? [one.asset] : []));
  w.tables.shared_moment_contributions = added.map(({ post: p, asset, ...rest }, n) => ({ id: randomUUID(), moment_id: ID, contributor_id: MEMBER, post_id: p?.id ?? null, media_asset_id: asset?.id ?? null, caption: null, status: "approved", created_at: at(n), ...rest }));
};
/** One of each kind, as its page shows it. */
const SHOWN: Record<string, (over?: Row) => void> = { story, highlight, memory: (over) => memory([{}], over), shared_moment: (over) => moment([{ post: post() }], over) };

describe("a story and a highlight", () => {
  it("the photo opens for a minute and a video for ten, each in its own list", async () => {
    for (const [seed, types] of [[story, ["photo", "video"]], [highlight, ["image/jpeg", "video/mp4"]]] as const) {
      const kind = seed === story ? "story" : "highlight";
      seed({ media_type: types[0] });
      assert.deepEqual(await open(kind), page([opened(file(OWNER, 1))]));
      seed({ media_type: types[1], media_url: file(OWNER, 2, "mp4") });
      assert.deepEqual(await open(kind), page([], [opened(file(OWNER, 2, "mp4"))]));
      assert.deepEqual(signed.splice(0), [[file(OWNER, 1), 60], [file(OWNER, 2, "mp4"), 600]]);
    }
  });

  it("a highlight that only leads to a post has no file of its own", async () => {
    highlight({ media_type: "application/vnd.portava.post-reference+json", media_url: `rumazi://post/${ID}` });
    assert.deepEqual([await open("highlight"), signed], [page([]), []]);
  });

  it("a story whose time is over can still be judged", async () => {
    for (const state of ["expired", "saved"]) { story({ state }); assert.deepEqual(await open("story"), page([opened(file(OWNER, 1))]), state); }
  });
});

describe("a memory", () => {
  it("shows its photos and videos in their order, with the words beside them", async () => {
    memory([{ caption: "  First light " }, { media_type: "video/mp4", media_url: file(OWNER, 2, "mp4"), caption: "Waves" }, { caption: " " }]);
    assert.deepEqual(await open("memory"), page([opened(file(OWNER, 1), "First light"), opened(file(OWNER, 3))], [opened(file(OWNER, 2, "mp4"), "Waves")]));
    w.tables.memory_items!.reverse();
    assert.deepEqual((await open("memory") as any).photos.map((p: Row) => p.words), ["First light", null], "by their place, however the rows come");
  });

  it("a photo that its owner keeps from the others is only counted: neither the file nor its words", async () => {
    memory([{}, { visibility: "only_me", caption: "For me alone" }, { visibility: "only_me", media_type: "video/mp4" }]);
    const found = await open("memory");
    assert.deepEqual([found, signed.map(([ref]) => ref)], [page([opened(file(OWNER, 1)), HIDDEN], [HIDDEN]), [file(OWNER, 1)]]);
    assert.ok(!JSON.stringify(found).includes("For me alone"));
    assert.deepEqual(await open("memory", OWNER), found, "an appeal of its owner does not open it either");
  });

  it("when nobody can say which are kept back, none opens; a database without that column has none", async () => {
    memory();
    const rest = (w.client as unknown as { rest: { fetch: typeof fetch } }).rest, database = rest.fetch;
    let answer = down;
    rest.fetch = async (input, init) => (new URL(String(input)).searchParams.has("visibility") ? Response.json(answer, { status: 400 }) : database(input, init));
    assert.deepEqual([await open("memory"), signed], [{ ok: false, reason: "unreadable", table: "memory_items", error: down.message }, []]);
    answer = { code: "42703", message: "column memory_items.visibility does not exist" };
    assert.deepEqual(await open("memory"), page([opened(file(OWNER, 1))]));
  });

  it("no more than thirty at a time, and it says that there are others", async () => {
    assert.equal(MOST_REPORTED_MEDIA, 30);
    memory(Array(30).fill({}));
    const all = await open("memory") as any;
    assert.deepEqual([all.photos.length, all.more, signed.splice(0).length], [30, false, 30]);
    memory([...Array(20).fill({}), ...Array(15).fill({ media_type: "video/mp4" })]);
    const some = await open("memory") as any;
    assert.deepEqual([some.photos.length, some.videos.length, some.more, signed.length], [20, 10, true, 30]);
  });
});

describe("a shared moment", () => {
  it("shows what its members added, the newest first, each only out of the folder of the one who uploaded it", async () => {
    const asset = { id: randomUUID(), owner_user_id: STRANGER, storage_bucket: "post-media", storage_path: `${STRANGER}/1790000000003.mp4`, media_type: "video/mp4" };
    moment([{ post: post() }, { post: post({ media_urls: [file(MEMBER, 2)] }), caption: "Beside it" }, { asset, contributor_id: STRANGER, caption: "Moving" }]);
    assert.deepEqual(await open("shared_moment"), page([opened(file(MEMBER, 2), "Beside it"), opened(file(MEMBER, 1), "At the river")], [opened(file(STRANGER, 3, "mp4"), "Moving")]));
  });

  it("what waits for the owner, was refused or taken back is not on the page, so it is not here", async () => {
    moment(["pending", "rejected", "withdrawn"].map((status) => ({ post: post(), status })));
    assert.deepEqual([await open("shared_moment"), signed], [page([]), []]);
  });

  it("a post that the moment does not show stays closed, and none of its words come along", async () => {
    const secret = { content: "Not for you" };
    const kept = [{ visibility: "private" }, { visibility: "followers" }, { status: "hidden" }, { post_status: "draft" }, { publish_at: new Date(Date.now() + 3_600_000).toISOString() }, { deleted_at: at(0) }];
    moment([...kept.map((over) => ({ post: post({ ...secret, ...over }), caption: "Not for you" })), { post_id: randomUUID(), caption: "Not for you" }]);
    const found = await open("shared_moment");
    assert.deepEqual([found, signed], [page(Array(7).fill(HIDDEN)), []]);
  });

  it("without a file there is nothing to open, and the words are there all the same", async () => {
    moment([{ post: post({ media_urls: [], media_type: null }) }, { media_asset_id: randomUUID(), caption: "The file is gone" }, { caption: "Only words" }]);
    assert.deepEqual([await open("shared_moment"), signed], [page([closed("Only words"), closed("The file is gone"), closed("At the river")]), []]);
  });
});

describe("only what the person who shows it uploaded", () => {
  it("a file of somebody else, an address elsewhere and a way around stay closed", async () => {
    const others = [file(STRANGER, 1), `/api/media/file/${file(STRANGER, 1)}`, `post-media/${OWNER}/../${STRANGER}/1790000000001.jpg`, "https://tracker.example.com/1.jpg", "post-media/generated-visuals/trip/1.jpg", "", null];
    for (const media_url of others) {
      story({ media_url }); highlight({ media_url }); memory([{ media_url }]); moment([{ post: post({ media_urls: [media_url], content: null }) }]);
      for (const kind of Object.keys(SHOWN)) assert.deepEqual(await open(kind), page([closed()]), `${kind}: ${media_url}`);
    }
    story({ owner_id: null }); assert.deepEqual(await open("story"), page([closed()]), "nobody can say whose file it is");
    assert.deepEqual(signed, []);
  });
});

describe("what is gone, what cannot be read, and an appeal", () => {
  const TAKEN_DOWN: Record<string, Row> = { story: { state: "removed" }, highlight: { deleted_at: at(0) }, memory: { state: "removed" }, shared_moment: { status: "removed" } };
  const TABLES: Record<string, string[]> = { story: ["stories"], highlight: ["highlights"], memory: ["memories", "memory_items"], shared_moment: ["shared_moments", "shared_moment_contributions", "posts"] };

  for (const kind of Object.keys(SHOWN)) {
    it(`a ${kind} that was taken down, deleted or never there opens nothing for a report`, async () => {
      SHOWN[kind]!(TAKEN_DOWN[kind]);
      assert.deepEqual(await open(kind), GONE);
      if (kind === "story" || kind === "memory") { SHOWN[kind]!({ state: "deleted" }); assert.deepEqual(await open(kind), GONE); }
      w.tables[TABLES[kind]![0]!] = [];
      assert.deepEqual([await open(kind), signed], [GONE, []]);
    });

    it(`an appeal of its owner opens the ${kind} that was taken down, and nobody else's`, async () => {
      SHOWN[kind]!(TAKEN_DOWN[kind]);
      const found = await open(kind, OWNER) as any;
      assert.deepEqual([found.ok, found.photos.map((p: Row) => p.state)], [true, ["ok"]]);
      SHOWN[kind]!();
      signed = [];
      assert.deepEqual([await open(kind, STRANGER), await open(kind, MEMBER), signed], [GONE, GONE, []]);
    });

    it(`a ${kind} that cannot be read is never called gone, whichever part it is`, async () => {
      for (const table of TABLES[kind]!) {
        SHOWN[kind]!();
        w.readErrors = Object.assign(w.readErrors, { [table]: down });
        const found = await open(kind) as any;
        assert.deepEqual([found.ok, found.reason, found.table, signed], [false, "unreadable", table, []], table);
        delete w.readErrors[table];
      }
    });
  }

  it("the assets of a moment that cannot be read", async () => {
    moment([{ asset: { id: randomUUID(), owner_user_id: MEMBER, storage_bucket: "post-media", storage_path: `${MEMBER}/1.jpg`, media_type: "photo" } }]);
    w.readErrors.media_assets = down;
    assert.deepEqual((await open("shared_moment") as any).table, "media_assets");
  });

  it("every other kind has its photos elsewhere", async () => {
    for (const kind of ["post", "review", "user", "media", "trip"]) assert.deepEqual(await open(kind), { ok: false, reason: "other_kind" });
  });
});

describe("GET /admin/moderation/reports/:id/content-photos", () => {
  let server: http.Server, base = "", logged: string[] = [];
  const REPORT = person(30), door = (id = REPORT) => `/admin/moderation/reports/${id}/content-photos`;
  before(async () => {
    const app = express();
    app.use((req: any, _res, next) => { req.log = { info() {}, warn() {}, debug() {}, error: (...parts: unknown[]) => { logged.push(JSON.stringify(parts)); } }; next(); });
    app.use((await import("../routes/admin.js")).default);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((done) => server.once("listening", () => done()));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });
  beforeEach(() => {
    logged = [];
    for (const id of [ADMIN, STRANGER]) w.tokens[id] = id;
    w.tables.profiles = [{ id: ADMIN, role: "admin", name: "Admin", handle: "admin", account_status: "active" }, { id: STRANGER, role: "user", name: "S", handle: "s", account_status: "active" }];
    about("story"); story();
    _setTestClient(w.client, true);
  });
  const about = (subject_type: string, over: Row = {}) => { w.tables.moderation_reports = [{ id: REPORT, reporter_id: MEMBER, subject_type, subject_id: ID, subject_user_id: OWNER, category: "other", details: null, image_url: null, status: "open", created_at: at(0), thread_id: null, ...over }]; };
  async function look(as = ADMIN, path = door()): Promise<{ status: number; body: any; cache: string | null }> {
    const res = await fetch(base + path, { headers: { authorization: `Bearer ${as}` } });
    return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
  }
  const looks = () => (w.tables.admin_access_log ?? []).map((l) => [l.admin_id, l.record_type, l.record_id, l.action_taken, l.reason]);

  it("opens each kind for the moderator, and notes the look with the report and not with a person", async () => {
    for (const [kind, seed] of Object.entries(SHOWN)) {
      w.tables.admin_access_log = [];
      about(kind); seed();
      const { status, body, cache } = await look();
      assert.deepEqual([status, body.photos.map((p: Row) => p.state), body.videos, body.more, cache], [200, ["ok"], [], false, "private, no-store"], `${kind}: ${JSON.stringify(body)}`);
      assert.deepEqual(looks(), [[ADMIN, "profile", REPORT, "expand", `photos of the ${kind} in moderation report ${REPORT}`]]);
    }
  });

  it("nothing on the page, no note", async () => {
    about("memory"); memory([]);
    assert.deepEqual([(await look()).body, looks()], [{ photos: [], videos: [], more: false }, []]);
  });

  it("what is gone, another kind of report and what cannot be read now are told apart", async () => {
    story({ state: "removed" });
    assert.deepEqual(await look().then(({ status, body }) => [status, body.message]), [404, "What was reported is no longer there"]);
    about("post"); w.tables.posts = [post({ id: ID })];
    assert.deepEqual(await look().then(({ status, body }) => [status, body.message]), [404, "The photos of this kind of report are not opened here"]);
    about("memory"); memory(); w.readErrors.memory_items = down;
    assert.deepEqual(await look().then(({ status, body }) => [status, body.error, body.message]), [503, "degraded_unavailable", "What was reported could not be read right now. Please try again."]);
    assert.ok(logged.some((line) => line.includes("memory_items") && line.includes(REPORT)));
    assert.deepEqual([signed, looks()], [[], []]);
  });

  it("stays closed for everybody else, for a report about the administrator, and where that cannot be read", async () => {
    const shut = async (want: number, answer: ReturnType<typeof look>) => { const { status, body } = await answer; assert.deepEqual([status, body.photos, body.videos, signed, looks()], [want, undefined, undefined, [], []], JSON.stringify(body)); };
    await shut(403, look(STRANGER));
    await shut(401, look("nobody"));
    await shut(400, look(ADMIN, door("1")));
    await shut(404, look(ADMIN, door(person(31))));
    for (const [kind, seed] of Object.entries(SHOWN)) {
      about(kind, { subject_user_id: null }); seed({ owner_id: ADMIN });
      await shut(404, look()); // their own, also when the report does not say so
    }
    about("story"); story(); w.readErrors.moderation_reports = down;
    await shut(503, look());
  });
});
