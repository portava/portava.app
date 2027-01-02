/**
 * The clean-up of a story deleted for good leaves its file while anything else
 * still uses it.
 *
 * The clean-up knew three places a second use could be in: a highlight and the
 * two kinds of memory. The file of a post, a message, a cover or a second story
 * that came from the same upload was deleted under it.
 *
 * Every test looks at what is left: the file, the rows and the ledger. The list
 * of uses is written out here and not taken from the code, so a use that is
 * missing there fails here.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/fileUses.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { authorizeMediaAccess, publicUrlFor } from "../lib/mediaAccess.js";
import { FILE_PLACES } from "../lib/media/fileUses.js";
import { enqueueDueStories, processPurgeQueue } from "../services/stories/storyRetention.js";
import { resolveStoryRetentionConfig } from "../services/stories/storyRetentionPolicy.js";
import { ACCOUNT_FILE_COLUMNS } from "../services/accountDeletion/accountFiles.js";
import { STAYING_ROWS } from "../services/accountDeletion/ownFolders.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;
const [OWNER, OTHER] = [1, 2].map((n) => `ad000000-0000-4000-a000-00000000000${n}`) as [string, string];
const PATH = `${OWNER}/1766700000000.jpg`;
const FILE = `post-media/${PATH}`;
const inDays = (n: number) => new Date(Date.now() + n * 24 * 3_600_000).toISOString();
const DOWN = { code: "57014", message: "statement timeout" };

let w: OwnedFilesWorld;
/** A story deleted so long ago that the clean-up is due. */
const due = (over: Row = {}): Row => ({ id: randomUUID(), owner_id: OWNER, media_url: FILE, state: "deleted", deleted_at: inDays(-40), expires_at: inDays(-41), saved_to_highlight_id: null, ...over });
const put = (table: string, ...rows: Row[]) => { (w.tables[table] ??= []).push(...rows); };

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  w.tokens.owner = OWNER;
  w.tables.profiles = [OWNER, OTHER].map((id) => ({ id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", handle: id.slice(-4), name: "N", avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z" }));
  w.files.add(FILE);
  put("stories", due());
});

/** One hourly pass, as the job makes it. */
async function cleanUp(limit = 200) {
  await enqueueDueStories(w.client, resolveStoryRetentionConfig({}), Date.now(), limit);
  return processPurgeQueue(w.client, Date.now() + 1000, limit);
}
const isKept = (what: string) => {
  assert.equal(w.files.has(FILE), true, `${what}: the file stays`);
  assert.equal(w.tables.stories!.some((s) => s.state === "deleted"), false, `${what}: the story still goes`);
  assert.equal(w.tables.story_purge_queue!.length, 0, `${what}: and nothing is left to do`);
};
const isGone = (what: string) => {
  assert.equal(w.files.has(FILE), false, `${what}: the file goes`);
  assert.equal(w.tables.stories!.some((s) => s.state === "deleted"), false, `${what}: the story goes`);
  assert.equal(w.tables.story_purge_queue!.length, 0, `${what}: and nothing is left to do`);
};
/** Nothing is destroyed and the pass will come back. */
const isPutOff = (what: string) => {
  assert.equal(w.files.has(FILE), true, `${what}: the file stays`);
  assert.equal(w.tables.stories!.some((s) => s.state === "deleted"), true, `${what}: so does the story, the only row that leads to it`);
  const left = w.tables.story_purge_queue!;
  assert.equal(left.length, 1, `${what}: the ledger keeps it for the next pass`);
  assert.equal(left[0]!.object_retained_reason, null, `${what}: not read is not "still used"`);
};

const attach = (over: Row = {}, post: Row = {}) => {
  const id = randomUUID();
  put("posts", { id, author_id: OWNER, media_urls: [], media_thumbnail_url: null, status: "active", deleted_at: null, ...post });
  put("post_media", { id: randomUUID(), post_id: id, user_id: OWNER, storage_bucket: "post-media", storage_path: `${OWNER}/other.jpg`, thumbnail_storage_path: null, feed_storage_path: null, ...over });
};
const post = (over: Row = {}): Row => ({ id: randomUUID(), author_id: OWNER, media_urls: [], media_thumbnail_url: null, status: "active", deleted_at: null, ...over });
const message = (over: Row = {}): Row => ({ id: randomUUID(), sender_id: OWNER, msg_type: "media", body: "", media_url: null, media_thumbnail_url: null, deleted_at: null, ...over });
const album = (url: string) => JSON.stringify({ kind: "MEDIA_ALBUM", envelopeVersion: "1", payload: { assets: [{ url: `post-media/${OWNER}/other.jpg`, mediaType: "image" }, { url, mediaType: "image" }] } });

/** Every place that shows an upload to somebody: `table.column`, and how the file gets there. */
const USES: Record<string, (file: string) => void> = {
  "highlights.media_url": (file) => put("highlights", { id: "h", owner_id: OWNER, media_url: file, media_thumbnail_url: null }),
  "highlights.media_thumbnail_url": (file) => put("highlights", { id: "h", owner_id: OWNER, media_url: "x", media_thumbnail_url: file }),
  "memory_items.media_url": (file) => put("memory_items", { id: "i", memory_id: "m", media_url: file }),
  "passport_memories.photo_url": (file) => put("passport_memories", { id: "p", user_id: OWNER, photo_url: file }),
  "passport_postcards.media_url": (file) => put("passport_postcards", { id: "c", user_id: OWNER, media_url: file, status: "active", deleted_at: null }),
  "posts.media_urls": (file) => put("posts", post({ media_urls: ["https://images.example.test/a.jpg", file] })),
  "posts.media_thumbnail_url": (file) => put("posts", post({ media_thumbnail_url: file })),
  "post_media.storage_path": () => attach({ storage_path: PATH }),
  "post_media.thumbnail_storage_path": () => attach({ thumbnail_storage_path: PATH }),
  "post_media.feed_storage_path": () => attach({ feed_storage_path: PATH }),
  "messages.media_url": (file) => put("messages", message({ media_url: file })),
  "messages.media_thumbnail_url": (file) => put("messages", message({ media_url: "x", media_thumbnail_url: file })),
  "messages.body": (file) => put("messages", message({ msg_type: "media_album", body: album(file) })),
  "shared_moment_contributions.media_assets.storage_path": () => { put("media_assets", { id: "a", owner_user_id: OWNER, storage_bucket: "post-media", storage_path: PATH }); put("shared_moment_contributions", { id: "s", media_asset_id: "a", status: "pending" }); },
  "trips.cover_url": (file) => put("trips", { id: "t", owner_id: OTHER, cover_url: file }), // handed over to somebody else
  "events.cover_url": (file) => put("events", { id: "e", host_id: OWNER, cover_url: file }),
  "event_drafts.data->>coverUrl": (file) => put("event_drafts", { id: "d", host_id: OWNER, data: { title: "Picnic", coverUrl: file } }),
  "event_media.media_url": (file) => put("event_media", { id: "e", uploader_id: OWNER, media_url: file }),
  "event_posts.media_urls": (file) => put("event_posts", { id: "e", author_id: OWNER, media_urls: [file] }),
  "collections.cover_url": (file) => put("collections", { id: "c", owner_id: OWNER, cover_url: file }),
  "hidden_gems.image_url": (file) => put("hidden_gems", { id: "g", submitted_by: OWNER, image_url: file, moderation_status: null }),
  "discovery_places.photos": (file) => put("discovery_places", { id: "p", submitted_by: OWNER, photos: [file] }),
  "reviews.photos": (file) => put("reviews", { id: "r", reviewer_id: OWNER, photos: [file] }),
  "rent_buddy_reviews.photos": (file) => put("rent_buddy_reviews", { id: "r", reviewer_id: OWNER, photos: [file] }),
  "rent_buddy_profiles.cover_photo_url": (file) => put("rent_buddy_profiles", { id: "b", user_id: OWNER, cover_photo_url: file, gallery_urls: [], intro_video_url: null }),
  "rent_buddy_profiles.gallery_urls": (file) => put("rent_buddy_profiles", { id: "b", user_id: OWNER, cover_photo_url: null, gallery_urls: [file], intro_video_url: null }),
  "rent_buddy_profiles.intro_video_url": (file) => put("rent_buddy_profiles", { id: "b", user_id: OWNER, cover_photo_url: null, gallery_urls: [], intro_video_url: file }),
  "profiles.avatar_url": (file) => { w.tables.profiles![0]!.avatar_url = file; },
  "profiles.cover_photo_url": (file) => { w.tables.profiles![0]!.cover_photo_url = file; },
  "appeals.evidence_url": (file) => put("appeals", { id: "a", appellant_id: OWNER, evidence_url: file }),
};
/** What somebody reported. */
const EVIDENCE: Record<string, (file: string) => void> = {
  "moderation_reports.image_url": (file) => put("moderation_reports", { id: "r", image_url: file, details: null }),
  "moderation_reports.details": (file) => put("moderation_reports", { id: "r", image_url: null, details: `Look at ${file} please` }),
  "telegraph_report_evidence.media_url_snapshot": (file) => put("telegraph_report_evidence", { report_id: "r", media_url_snapshot: file, body_snapshot: null, context: null }),
  "telegraph_report_evidence.body_snapshot": (file) => put("telegraph_report_evidence", { report_id: "r", media_url_snapshot: null, body_snapshot: album(file), context: null }),
  "telegraph_report_evidence.context->>messages": (file) => put("telegraph_report_evidence", { report_id: "r", media_url_snapshot: null, body_snapshot: null, context: { messages: album(file) } }),
};
const PLACES = { ...USES, ...EVIDENCE };

describe("a story deleted for good, and its file", () => {
  it("nothing else uses it: the file goes with the story", async () => {
    await cleanUp();
    isGone("control");
  });

  for (const [name, use] of Object.entries(PLACES)) {
    it(`${name} holds it: the file stays`, async () => {
      use(FILE);
      const pass = await cleanUp();
      isKept(name);
      assert.deepEqual([pass.objectsDeleted, pass.retained, pass.failures], [0, 1, []]);
    });

    it(`${name} holds another file: this one goes`, async () => {
      use(`post-media/${OWNER}/1766700000001.jpg`);
      for (const table of ["post_media", "media_assets"]) for (const row of w.tables[table] ?? []) for (const column of ["storage_path", "thumbnail_storage_path", "feed_storage_path"]) if (row[column] === PATH) row[column] = `${OWNER}/1766700000001.jpg`;
      await cleanUp();
      isGone(name);
    });

    it(`${name} cannot be read: nothing is destroyed, and the next pass asks again`, async () => {
      const [table, ...column] = name.split(".");
      w.readErrors[table!] = DOWN;
      const pass = await cleanUp();
      isPutOff(name);
      assert.ok(pass.failures.some((f) => f.includes(`${table}.`) && f.includes("unreadable (57014)")), `${column.join(".")}: ${pass.failures.join("; ")}`);
      delete w.readErrors[table!];
      for (const entry of w.tables.story_purge_queue!) entry.next_attempt_at = inDays(-1);
      await cleanUp();
      isGone(`${name}, read again`);
    });
  }

  it("the full address is the same file, in every place that holds addresses", async () => {
    for (const [name, use] of Object.entries(PLACES)) {
      if (/storage_path$/.test(name)) continue; // a path has no address
      w.tables = Object.assign(w.tables, Object.fromEntries(Object.keys(w.tables).filter((t) => t !== "profiles").map((t) => [t, []])));
      Object.assign(w.tables.profiles![0]!, { avatar_url: null, cover_photo_url: null });
      put("stories", due());
      use(publicUrlFor("post-media", PATH)!);
      await cleanUp();
      isKept(name);
    }
  });

  it("a cover is found under any address it was saved with", async () => {
    for (const address of [`https://app.example.test/api/media/file/${FILE}`, `/api/media/file/${FILE}?viewer=x`, `https://files.example.test/storage/v1/object/sign/${FILE}?token=t`]) {
      w.tables.stories = [due()]; w.tables.trips = [{ id: "t", owner_id: OWNER, cover_url: address }];
      await cleanUp();
      isKept(address);
    }
  });
});

describe("what does not keep a file", () => {
  const deleted: Record<string, () => void> = {
    "a post its author deleted": () => put("posts", post({ media_urls: [FILE], media_thumbnail_url: FILE, status: "deleted", deleted_at: inDays(-1) })),
    "a post deleted from the media screen, which sets only its status": () => put("posts", post({ media_urls: [FILE], media_thumbnail_url: FILE, status: "deleted" })),
    "a post that has only the date": () => put("posts", post({ media_urls: [FILE], media_thumbnail_url: FILE, deleted_at: inDays(-1) })),
    "an attachment of a deleted post": () => attach({ storage_path: PATH, thumbnail_storage_path: PATH, feed_storage_path: PATH }, { status: "deleted", deleted_at: inDays(-1) }),
    "an attachment of a post deleted from the media screen": () => attach({ storage_path: PATH, thumbnail_storage_path: PATH, feed_storage_path: PATH }, { status: "deleted" }),
    "an attachment of a post that has only the date": () => attach({ storage_path: PATH, thumbnail_storage_path: PATH, feed_storage_path: PATH }, { deleted_at: inDays(-1) }),
    "a message that was taken back": () => put("messages", message({ media_url: FILE, media_thumbnail_url: FILE, deleted_at: inDays(-1) }), message({ msg_type: "media_album", body: album(FILE), deleted_at: inDays(-1) })),
    "a removed postcard": () => put("passport_postcards", { id: "c", media_url: FILE, status: "deleted", deleted_at: null }, { id: "d", media_url: FILE, status: "active", deleted_at: inDays(-1) }),
    "a contribution taken out of a shared moment": () => { put("media_assets", { id: "a", storage_path: PATH }); put("shared_moment_contributions", { id: "s", media_asset_id: "a", status: "removed" }); },
    "the media record of the file": () => put("media_assets", { id: "a", owner_user_id: OWNER, storage_bucket: "post-media", storage_path: PATH }),
    "a text that only speaks of it": () => put("messages", message({ msg_type: "text", body: `my file was ${FILE}` })),
  };
  for (const [what, use] of Object.entries(deleted)) {
    it(what, async () => { use(); await cleanUp(); isGone(what); });
  }

  it("a post that is hidden, archived, private or not released yet still keeps it", async () => {
    for (const over of [{ status: "hidden" }, { status: "archived" }, { visibility: "private" }, { post_status: "pending_delay" }, { status: "removed" }]) {
      w.tables.stories = [due()]; w.tables.posts = []; w.tables.post_media = [];
      attach({ storage_path: PATH }, over);
      await cleanUp();
      isKept(JSON.stringify(over));
    }
  });
});

describe("a post that a moderator removed", () => {
  const AT = "2026-11-02T10:20:30.123456+00:00", POST = "ad000000-0000-4000-b000-000000000001";
  /** As migration 4004 leaves it: the post and the record carry the same moment. */
  const removal = (over: Row = {}, metadata: Row = {}) => put("moderation_actions", { id: randomUUID(), target_user_id: OWNER, performed_by: OTHER, action_type: "content_removed", created_at: AT, metadata: { command: "REMOVE_REPORTED_CONTENT_V1", target_type: "post", target_id: POST, ...metadata }, ...over });
  const gone = { id: POST, status: "deleted", deleted_at: AT };
  const ways: Record<string, () => void> = {
    "in its list of files": () => put("posts", post({ ...gone, media_urls: [FILE] })),
    "as its thumbnail": () => put("posts", post({ ...gone, media_thumbnail_url: publicUrlFor("post-media", PATH) })),
    ...Object.fromEntries(["storage_path", "thumbnail_storage_path", "feed_storage_path"].map((column) => [`as an attachment, ${column}`, () => { attach({ post_id: POST, [column]: PATH }, gone); }])),
  };
  for (const [how, use] of Object.entries(ways)) {
    it(`keeps its file ${how}, for an appeal can bring it back`, async () => {
      use(); removal();
      const pass = await cleanUp();
      isKept(how);
      assert.deepEqual([pass.objectsDeleted, pass.retained, pass.failures], [0, 1, []]);
    });
  }

  it("does not, when its author deleted it: before anybody, or again after it came back", async () => {
    ways["in its list of files"]!();
    await cleanUp();
    isGone("no record");
    w.files.add(FILE); w.tables.stories = [due()];
    removal({ created_at: "2026-10-02T10:20:30.123456+00:00" });
    await cleanUp();
    isGone("a removal at another moment");
  });

  it("does not by a record about something else", async () => {
    for (const [over, metadata] of [[{}, { target_id: randomUUID() }], [{}, { target_type: "comment" }], [{}, { command: "OTHER" }], [{ action_type: "content_restored" }, {}]] as const) {
      w.files.add(FILE); w.tables.stories = [due()]; w.tables.posts = []; w.tables.moderation_actions = [];
      ways["in its list of files"]!(); removal(over, metadata);
      await cleanUp();
      isGone(JSON.stringify([over, metadata]));
    }
  });

  it("is found behind many other removals", async () => {
    for (let i = 0; i < 700; i++) removal({}, { target_id: randomUUID() });
    ways["in its list of files"]!(); removal({ id: "ffffffff-ffff-4fff-bfff-ffffffffffff" });
    await cleanUp();
    isKept("the last record");
  });

  it("the records cannot be read: nothing is destroyed. There is no such table: the file goes", async () => {
    w.readErrors.moderation_actions = DOWN;
    const pass = await cleanUp();
    isPutOff("the records");
    assert.ok(pass.failures.some((f) => f.includes("a moderator removed unreadable (57014)")), pass.failures.join("; "));
    w.readErrors.moderation_actions = { code: "PGRST205", message: "Could not find the table" };
    for (const entry of w.tables.story_purge_queue!) entry.next_attempt_at = inDays(-1);
    await cleanUp();
    isGone("no table");
  });
});

describe("a highlight that is deleted", () => {
  const HIGHLIGHT = "66666666-6666-4666-8666-666666666666", AT = "2026-10-01T10:20:30.123456+00:00";
  const made = (over: Row = {}) => { w.tables.highlights = []; put("highlights", { id: HIGHLIGHT, owner_id: OWNER, media_url: FILE, media_thumbnail_url: null, expires_at: inDays(300), deleted_at: AT, ...over }); };
  const removal = (over: Row = {}, metadata: Row = {}) => put("moderation_actions", { id: randomUUID(), target_user_id: OWNER, performed_by: OTHER, action_type: "content_removed", created_at: AT, metadata: { command: "REMOVE_REPORTED_CONTENT_V1", target_type: "highlight", target_id: HIGHLIGHT, ...metadata }, ...over });
  const ways: Row[] = [{}, { media_url: "x", media_thumbnail_url: publicUrlFor("post-media", PATH) }];

  it("by its owner: no longer holds the file of the story they deleted as well", async () => {
    for (const how of ways) {
      w.files.add(FILE); w.tables.stories = [due()]; made(how);
      const pass = await cleanUp();
      isGone(JSON.stringify(how));
      assert.deepEqual([pass.objectsDeleted, pass.retained, pass.failures], [1, 0, []]);
    }
  });

  it("by a moderator: holds it, for an appeal can bring it back", async () => {
    for (const how of ways) {
      w.tables.stories = [due()]; w.tables.moderation_actions = [];
      made(how); removal();
      const pass = await cleanUp();
      isKept(JSON.stringify(how));
      assert.deepEqual([pass.objectsDeleted, pass.retained, pass.failures], [0, 1, []]);
    }
  });

  it("by its owner after it came back, or by nobody the record names: no longer holds it", async () => {
    for (const [over, metadata] of [[{ created_at: "2026-10-02T10:20:30.123456+00:00" }, {}], [{}, { target_id: randomUUID() }], [{}, { target_type: "comment" }], [{ action_type: "content_restored" }, {}]] as const) {
      w.files.add(FILE); w.tables.stories = [due()]; w.tables.moderation_actions = [];
      made(); removal(over, metadata);
      await cleanUp();
      isGone(JSON.stringify([over, metadata]));
    }
  });

  it("the removed ones cannot be read: nothing is destroyed", async () => {
    made(); removal();
    w.readErrors.moderation_actions = DOWN;
    await cleanUp();
    isPutOff("the records");
  });
});

describe("two stories of one upload", () => {
  const story = (over: Row = {}): Row => ({ ...due(), state: "active", deleted_at: null, expires_at: inDays(0.5), ...over });

  it("one that runs, is in the archive, can still be restored, is saved or was removed by a moderator keeps the file", async () => {
    for (const over of [{}, { state: "expired", expires_at: inDays(-30) }, { state: "active", expires_at: inDays(-30) }, { state: "saved", expires_at: inDays(-500) }, { state: "removed", expires_at: inDays(-500) }]) {
      const other = story(over);
      w.tables.stories = [due(), other];
      const pass = await cleanUp();
      assert.equal(w.files.has(FILE), true, JSON.stringify(over));
      assert.deepEqual(w.tables.stories.map((s) => s.id), [other.id], "only the one that is due goes");
      assert.deepEqual([pass.retained, pass.failures], [1, []]);
    }
    const recoverable = story({ state: "deleted", deleted_at: inDays(-5), expires_at: inDays(-6) });
    w.tables.stories = [due(), recoverable];
    await cleanUp();
    assert.equal(w.files.has(FILE), true, "one that can be restored");
    assert.deepEqual(w.tables.stories.map((s) => s.id), [recoverable.id]);
  });

  it("one that runs settles it, whatever else could not be read", async () => {
    put("stories", story());
    w.readErrors.trips = DOWN;
    const pass = await cleanUp();
    assert.deepEqual([w.files.has(FILE), w.tables.stories!.length, w.tables.story_purge_queue!.length, pass.failures], [true, 1, 0, []]);
  });

  it("both are due: neither keeps the file for the other, in either order", async () => {
    for (const second of [{}, { state: "expired", deleted_at: null, expires_at: inDays(-400) }]) {
      for (const turned of [false, true]) {
        const rows = [due(), due(second)];
        w.tables.stories = turned ? rows.reverse() : rows;
        w.tables.story_purge_queue = [];
        w.files.add(FILE);
        const pass = await cleanUp();
        assert.equal(w.files.has(FILE), false, "the file goes");
        assert.deepEqual([w.tables.stories.length, w.tables.story_purge_queue!.length, pass.failures], [0, 0, []], "with both stories");
      }
    }
  });

  it("both waited for their next try, and one is not due any more: it keeps the file", async () => {
    for (const again of [{ state: "active", expires_at: inDays(1) }, { state: "expired", expires_at: inDays(-3) }, { state: "deleted", deleted_at: inDays(-2), expires_at: inDays(-3) }, { state: "removed" }]) {
      for (const turned of [false, true]) {
        const goes = due(), stays = due(), rows = [goes, stays];
        w.tables.stories = turned ? rows.reverse() : rows;
        w.tables.story_purge_queue = [];
        w.files.add(FILE);
        await enqueueDueStories(w.client, resolveStoryRetentionConfig({}), Date.now(), 200);
        Object.assign(stays, { deleted_at: null, ...again });
        const pass = await processPurgeQueue(w.client, Date.now() + 1000, 200);
        assert.equal(w.files.has(FILE), true, `${JSON.stringify(again)}: the file stays`);
        assert.deepEqual([w.tables.stories.map((s) => s.id), w.tables.story_purge_queue.length, pass.failures], [[stays.id], 0, []]);
      }
    }
  });

  it("both waited, and the one that is not due any more has its next try later: it keeps the file", async () => {
    const goes = due(), stays = due();
    w.tables.stories = [goes, stays];
    await enqueueDueStories(w.client, resolveStoryRetentionConfig({}), Date.now(), 200);
    w.tables.story_purge_queue!.find((entry) => entry.story_id === stays.id)!.next_attempt_at = inDays(0.4);
    Object.assign(stays, { state: "active", deleted_at: null, expires_at: inDays(1) });
    await processPurgeQueue(w.client, Date.now() + 1000, 200);
    assert.deepEqual([w.files.has(FILE), w.tables.stories.map((s) => s.id)], [true, [stays.id]]);
  });

  it("the second becomes due later: the file goes with the last of them", async () => {
    const second = story({ state: "deleted", deleted_at: inDays(-5), expires_at: inDays(-6) });
    w.tables.stories = [due(), second];
    await cleanUp();
    assert.equal(w.files.has(FILE), true);
    second.deleted_at = inDays(-31);
    await cleanUp();
    isGone("the last one");
  });

  it("more are due than one pass takes: the file waits for the last, and then goes", async () => {
    w.tables.stories = Array.from({ length: 5 }, (_, i) => due({ deleted_at: inDays(-50 + i) }));
    await cleanUp(2);
    assert.deepEqual([w.files.has(FILE), w.tables.stories.length], [true, 3]);
    await cleanUp(2); await cleanUp(2);
    isGone("the last one");
  });

  it("the other story, or which ones are due, cannot be read: nothing is destroyed", async () => {
    await enqueueDueStories(w.client, resolveStoryRetentionConfig({}), Date.now(), 200);
    // Only the question which stories have this file: whether this one is still due is asked of its own row.
    const ask = w.client.from.bind(w.client);
    w.readErrors.unread = DOWN;
    (w.client as any).from = (table: string) => {
      const query: any = ask(table), select = query.select.bind(query);
      if (table === "stories") query.select = (columns: string) => (columns.startsWith("id, media_url") ? ask("unread").select(columns) : select(columns));
      return query;
    };
    const pass = await processPurgeQueue(w.client, Date.now() + 1000, 200);
    (w.client as any).from = ask;
    assert.ok(pass.failures.some((f) => f.includes("stories.media_url unreadable (57014)")), pass.failures.join("; "));
    isPutOff("stories");

    w.tables.story_purge_queue = [];
    put("stories", due());
    await enqueueDueStories(w.client, resolveStoryRetentionConfig({}), Date.now(), 200);
    const from = w.client.from.bind(w.client);
    w.readErrors.unread = DOWN;
    (w.client as any).from = (table: string) => {
      const query: any = from(table), select = query.select.bind(query);
      if (table === "story_purge_queue") query.select = (columns: string) => (columns === "story_id" ? from("unread").select(columns) : select(columns));
      return query;
    };
    await processPurgeQueue(w.client, Date.now() + 1000, 200);
    (w.client as any).from = from;
    assert.deepEqual([w.files.has(FILE), w.tables.stories!.length, w.tables.story_purge_queue.length], [true, 2, 2], "the ledger");
  });
});

describe("many files in one pass", () => {
  it("a file with very many uses does not hide the one use of each other file", async () => {
    const busy = `post-media/${OWNER}/1766700000009.jpg`, others = [1, 2, 3, 4, 5, 6, 7].map((n) => `post-media/${OWNER}/176670000001${n}.jpg`);
    for (const f of [busy, ...others]) { w.files.add(f); put("stories", due({ media_url: f })); }
    put("messages", ...Array.from({ length: 1200 }, () => message({ media_url: busy })), ...[FILE, ...others].map((media_url) => message({ media_url })));
    await cleanUp();
    isKept("the one use");
    assert.deepEqual([busy, ...others].filter((f) => !w.files.has(f)), []);
  });

  it("one running story is found behind very many of the same upload that are due", async () => {
    w.tables.stories = [...Array.from({ length: 600 }, () => due()), { ...due(), id: "ffffffff-ffff-4fff-bfff-ffffffffffff", state: "active", deleted_at: null, expires_at: inDays(0.5) }];
    await cleanUp(1000);
    assert.deepEqual([w.files.has(FILE), w.tables.stories.length, w.tables.story_purge_queue!.length], [true, 1, 0]);
  });

  it("a hundred stories: each file is judged by its own uses", async () => {
    const files = Array.from({ length: 100 }, (_, i) => `post-media/${OWNER}/17667000001${String(i).padStart(2, "0")}.jpg`);
    w.tables.stories = files.map((media_url) => due({ media_url }));
    for (const f of files) w.files.add(f);
    put("messages", ...files.filter((_, i) => i % 10 === 0).map((media_url) => message({ media_url })));
    put("posts", ...files.filter((_, i) => i % 10 === 5).map((f) => post({ media_urls: [f] })));
    put("trips", { id: "t", cover_url: files[99] });
    const pass = await cleanUp();
    assert.deepEqual(files.filter((f) => w.files.has(f)), files.filter((_, i) => i % 10 === 0 || i % 10 === 5 || i === 99));
    assert.deepEqual([w.tables.stories.length, pass.objectsDeleted, pass.retained, pass.failures], [0, 79, 21, []]);
  });

  it("names with other signs in them are found too", async () => {
    for (const name of ["my photo (1).jpg", "l'été & co, 2026.jpg", 'a "b" c.jpg', "a{b}.jpg", "写真.png", "a+b=c;d.jpg"]) {
      const file = `post-media/${OWNER}/${name}`;
      for (const [kind, use] of Object.entries({ list: USES["posts.media_urls"]!, address: USES["messages.media_url"]!, within: USES["trips.cover_url"]!, album: USES["messages.body"]! })) {
        for (const stored of [file, encodeURI(publicUrlFor("post-media", `${OWNER}/${name}`)!)]) {
          for (const table of ["posts", "messages", "trips"]) w.tables[table] = [];
          w.tables.stories = [due({ media_url: file })];
          w.files.add(file);
          use(stored);
          await cleanUp();
          assert.equal(w.files.has(file), true, `${kind}: ${stored}`);
          assert.equal(w.tables.stories.length, 0, stored);
        }
      }
      for (const table of ["posts", "messages", "trips"]) w.tables[table] = [];
      w.tables.stories = [due({ media_url: file })];
      await cleanUp();
      assert.equal(w.files.has(file), false, `control: ${name}`);
    }
  });
});

describe("the copies beside the file", () => {
  const THUMB = `post-media/${OWNER}/1766700000000.thumb.jpg`, FEED = `post-media/${OWNER}/1766700000000.feed.jpg`;
  beforeEach(() => { w.files.add(THUMB); w.files.add(FEED); });

  it("stay when the file does, and go when it goes", async () => {
    put("messages", message({ media_url: FILE }));
    await cleanUp();
    assert.deepEqual([FILE, THUMB, FEED].map((f) => w.files.has(f)), [true, true, true]);
    w.tables.messages = []; w.tables.stories = [due()];
    await cleanUp();
    assert.deepEqual([FILE, THUMB, FEED].map((f) => w.files.has(f)), [false, false, false]);
  });

  it("one that is used by itself stays alone", async () => {
    put("posts", post({ media_urls: [FEED] }));
    await cleanUp();
    assert.deepEqual([FILE, THUMB, FEED].map((f) => w.files.has(f)), [false, false, true]);
  });

  it("one that could not be asked about puts off the whole story", async () => {
    const from = w.client.from.bind(w.client);
    w.readErrors.unread = DOWN;
    (w.client as any).from = (table: string) => {
      const query: any = from(table), select = query.select.bind(query);
      if (table === "trips") query.select = (columns: string) => {
        const rows = select(columns), ilike = rows.ilike.bind(rows);
        rows.ilike = (column: string, text: string) => (text.includes(".thumb.") ? from("unread").select(columns).ilike(column, text) : ilike(column, text));
        return rows;
      };
      return query;
    };
    const pass = await cleanUp();
    isPutOff("the thumbnail");
    assert.deepEqual([THUMB, FEED].map((f) => w.files.has(f)), [true, true]);
    assert.ok(pass.failures.some((f) => f.includes(".thumb.jpg is still referenced") && f.includes("trips.cover_url")), pass.failures.join("; "));
  });
});

describe("a video and the still picture that was made from it", () => {
  const VIDEO = `post-media/${OWNER}/1766700000000.mp4`, STILL = `${VIDEO}.poster.jpg`;
  /** Files with a name close to these two, which are nobody's still picture of this video. */
  const BESIDE = [`post-media/${OWNER}/17667000000001.mp4.poster.jpg`, `post-media/${OWNER}/1766700000000.mov.poster.jpg`, `post-media/${OTHER}/1766700000000.mp4.poster.jpg`];
  const stored = () => [VIDEO, STILL, ...BESIDE].filter((file) => w.files.has(file));
  const left = () => [w.tables.stories!.length, w.tables.story_purge_queue!.length];
  beforeEach(() => {
    w.tables.stories = [due({ media_url: VIDEO, media_type: "video/mp4" })];
    for (const file of [VIDEO, STILL, ...BESIDE]) w.files.add(file);
  });

  it("go together, and take nothing beside them", async () => {
    const pass = await cleanUp();
    assert.deepEqual([stored(), left(), pass.objectsDeleted, pass.failures], [BESIDE, [0, 0], 2, []]);
  });

  it("stay together while something else shows the video", async () => {
    put("messages", message({ media_url: VIDEO }));
    const pass = await cleanUp();
    assert.deepEqual([stored(), left(), pass.objectsDeleted, pass.failures], [[VIDEO, STILL, ...BESIDE], [0, 0], 0, []]);
  });

  it("the still picture stays alone where only it is used", async () => {
    put("posts", post({ media_thumbnail_url: STILL }));
    const pass = await cleanUp();
    assert.deepEqual([stored(), left(), pass.objectsDeleted, pass.failures], [[STILL, ...BESIDE], [0, 0], 1, []]);
  });

  it("a video without one is no unfinished work", async () => {
    w.files.delete(STILL);
    const pass = await cleanUp();
    assert.deepEqual([stored(), left(), pass.objectsDeleted, pass.failures], [BESIDE, [0, 0], 1, []]);
  });
});

describe("a table or a column that is not there", () => {
  it("holds nothing, and does not stop the clean-up", async () => {
    w.readErrors.telegraph_report_evidence = { code: "PGRST205", message: "Could not find the table" };
    w.readErrors.shared_moment_contributions = { code: "42P01", message: "relation does not exist" };
    await cleanUp();
    isGone("two tables that are not there");
  });

  it("is an answer about that very column only", async () => {
    w.readErrors.trips = { code: "42703", message: "column trips.cover_url does not exist" };
    await cleanUp();
    isGone("the column itself");
    w.files.add(FILE); w.tables.stories = [due()];
    w.readErrors.collections = { code: "42703", message: "column collections.title does not exist" };
    await cleanUp();
    isPutOff("another column");
  });
});

describe("the owner of a story deleted for good", () => {
  const ownerOpens = () => authorizeMediaAccess(w.client, OWNER, "post-media", PATH);
  const ready = (post_: Row = {}) => { attach({ storage_path: PATH, moderation_status: "approved", processing_status: "ready" }, { visibility: "private", post_status: "published", trip_id: null, ...post_ }); };
  const inChat = (over: Row = {}) => {
    put("message_threads", { id: "chat", thread_type: "group", circle_owner_id: null });
    put("message_thread_members", { thread_id: "chat", user_id: OWNER, left_at: null });
    put("messages", message({ thread_id: "chat", media_url: FILE, created_at: inDays(-50), ...over }));
  };

  it("opens the file in their posts and messages before the clean-up has come", async () => {
    assert.equal(await ownerOpens(), false, "control: the story alone");
    ready();
    assert.equal(await ownerOpens(), true, "a private post");
    w.tables.posts = [post({ media_urls: [FILE], visibility: "private", post_status: "published", trip_id: null })]; w.tables.post_media = [];
    assert.equal(await ownerOpens(), true, "a post from before October");
    w.tables.posts = [];
    inChat();
    assert.equal(await ownerOpens(), true, "a message");
    assert.equal(await authorizeMediaAccess(w.client, OTHER, "post-media", PATH), false, "somebody who is not in the chat");
  });

  it("does not get it back by what they deleted as well", async () => {
    ready({ status: "deleted", deleted_at: inDays(-1) });
    assert.equal(await ownerOpens(), false, "a deleted post");
    w.tables.posts = []; w.tables.post_media = [];
    inChat({ deleted_at: inDays(-1) });
    assert.equal(await ownerOpens(), false, "a message that was taken back");
    put("highlights", { id: "h", owner_id: OWNER, media_url: FILE, visibility: "public", expires_at: null, deleted_at: inDays(-1), archived_at: null });
    put("memories", { id: "m", owner_id: OWNER, state: "deleted" });
    put("memory_items", { id: "i", memory_id: "m", media_url: FILE });
    put("passport_memories", { id: "p", user_id: OWNER, status: "dismissed", photo_url: FILE });
    assert.equal(await ownerOpens(), false, "a highlight and memories");
  });

  it("is refused while the stories cannot be read, unless a message shows it", async () => {
    put("trips", { id: "trip", owner_id: OWNER, status: "active", visibility: "public", cover_url: FILE });
    put("highlights", { id: "h", owner_id: OWNER, media_url: FILE, visibility: "public", expires_at: null, deleted_at: null, archived_at: null });
    w.readErrors.stories = DOWN;
    assert.equal(await ownerOpens(), false);
    inChat();
    assert.equal(await ownerOpens(), true);
  });

  it("opens it in their own message from before the history they were given", async () => {
    inChat({ sender_id: OWNER });
    const otherOpens = () => authorizeMediaAccess(w.client, OTHER, "post-media", PATH);
    const seats = (visible_from_at: string | null) => { w.tables.message_thread_members = [OWNER, OTHER].map((user_id) => ({ thread_id: "chat", user_id, left_at: null, visible_from_at, trip_return_from_at: null })); };
    put("feature_flags", { flag: "telegraph_history_bound_enabled", enabled: true });
    seats(null);
    assert.equal(await otherOpens(), true, "control: somebody else, without a limit");
    seats(inDays(-1));
    assert.equal(await otherOpens(), false, "control: somebody else, with it");
    assert.equal(await ownerOpens(), true);
  });

  it("does not get it while the messages cannot be read", async () => {
    inChat();
    w.readErrors.messages = DOWN;
    assert.equal(await ownerOpens(), false);
  });

  it("opens it wherever it is used once the clean-up has taken the story", async () => {
    USES["trips.cover_url"]!(FILE);
    assert.equal(await ownerOpens(), false, "before: a cover is not asked for");
    await cleanUp();
    isKept("the cover");
    assert.equal(await ownerOpens(), true);
  });
});

describe("the list of the places", () => {
  /** Columns that can name a file and do not keep one, and why. */
  const NOT_A_USE: Record<string, string> = {
    "post_media.public_url": "the address of storage_path on the same row", "post_media.thumbnail_url": "the address of thumbnail_storage_path on the same row", "post_media.feed_url": "the address of feed_storage_path on the same row",
    "post_media.recovery_snapshot": "a copy of the same row",
    "memory_command_receipts.result_json": "a record of what was done; the memory item is the use",
    "recording_capture_stamps.storage_path": "the original of a recording, in a folder of its own",
    "story_publication_receipts.upload_key": "a record that outlives the story on purpose",
    "circles.cover_image_url": "no code writes this table (checkWriterlessReads.ts)",
    "moderation_report_captures.snapshot": "it leaves out media addresses (migration 3705)",
  };

  it("has every column that account deletion knows to hold a file, or a reason why not", () => {
    const known = new Set([
      ...ACCOUNT_FILE_COLUMNS.flatMap(({ table, columns }) => columns.map((column) => `${table}.${column}`)),
      ...STAYING_ROWS.map(({ table, column }) => `${table}.${column}`),
    ]);
    const asked = new Set(FILE_PLACES.map(({ table, column }) => `${table}.${column.split("->>")[0]}`));
    assert.deepEqual([...known].filter((name) => !asked.has(name) && !(name in NOT_A_USE)).sort(), []);
    assert.deepEqual(Object.keys(NOT_A_USE).filter((name) => asked.has(name) || !known.has(name)), [], "a reason that is no longer needed");
  });

  it("is the list these tests go through", () => {
    assert.deepEqual(FILE_PLACES.map(({ table, column }) => `${table}.${column}`).sort(), Object.keys(PLACES).sort());
  });
});

describe("through the app's own routes", () => {
  let server: http.Server, base = "";
  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
    for (const name of ["posts", "messaging", "passport"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((done) => server.once("listening", () => done()));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });
  const send = async (method: string, path: string, body?: unknown) => {
    _setTestClient(w.client, true);
    const r = await fetch(base + path, { method, headers: { authorization: "Bearer owner", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) as any };
  };

  it("a post keeps the file until its author deletes it, and the postcard it left in the passport", async () => {
    const made = await send("POST", "/posts", { content: "Evening", mediaUrls: [FILE], mediaType: "image", visibility: "private" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    await cleanUp();
    isKept("the post");
    const gone = await send("DELETE", `/posts/${made.body.id}`);
    assert.equal(gone.status, 204, JSON.stringify(gone.body));
    w.tables.stories = [due()];
    await cleanUp();
    isKept("the postcard, which the passport goes on showing");
    const taken = await send("PATCH", `/passport/postcards/${w.tables.passport_postcards![0]!.id}/remove`);
    assert.equal(taken.status, 204, JSON.stringify(taken.body));
    w.tables.stories = [due()];
    await cleanUp();
    isGone("neither is left");
  });

  it("a message keeps the file", async () => {
    const chat = randomUUID();
    w.tables.message_threads = [{ id: chat, thread_type: "group", circle_owner_id: null, trip_id: null, is_e2ee: false, status: "active" }];
    w.tables.message_thread_members = [OWNER, OTHER].map((user_id) => ({ thread_id: chat, user_id, role: "member", left_at: null }));
    const sent = await send("POST", `/threads/${chat}/media`, { mediaUrl: FILE, mediaType: "image" });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    await cleanUp();
    isKept("the message");
  });
});
