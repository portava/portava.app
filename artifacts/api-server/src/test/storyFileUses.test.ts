/**
 * The file of a story stays for as long as its owner uses it somewhere else,
 * and goes when the last of those uses is over.
 *
 * The app saves one upload in many places: a post, a message, a trip's cover.
 * The clean-up of old stories asked three of them before it removed a file, so
 * a post, a message or a second story lost its picture for good. The file check
 * had the same gap for the owner of a deleted story.
 *
 * Every use goes through the same five questions here, over the real clean-up
 * and the real file check:
 *   - does the file stay, in both spellings of its address?
 *   - does it stay when the use cannot be read, and the story with it?
 *   - does it go once the use is over?
 *   - does another person's row change nothing?
 *   - does its owner open it for exactly as long?
 * What is looked at is the stored files and rows afterwards, not an answer.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyFileUses.test.ts
 */
import { describe, it, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { authorizeMediaAccess } from "../lib/mediaAccess.js";
import { runStoryRetention } from "../services/stories/storyRetention.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

type Row = Record<string, any>;

const OWNER = "a9000000-0000-4000-a000-000000000001";
const OTHER = "a9000000-0000-4000-a000-000000000002";
const ORIGIN = "https://files.example.test";
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

const PATH = `${OWNER}/1718000000000.jpg`;
const FILE = `post-media/${PATH}`;
const COPIES = [`post-media/${OWNER}/1718000000000.thumb.jpg`, `post-media/${OWNER}/1718000000000.feed.jpg`];
const AVATAR = `profile-media/avatars/${OWNER}/face.jpg`;
const address = (file: string) => `${ORIGIN}/storage/v1/object/public/${file}`;
/** Both spellings a stored address can have. */
const SPELLINGS = { "short address": (file: string) => file, "full public address": address };

let w: OwnedFilesWorld;
const savedUrl = process.env.SUPABASE_URL;

const story = (over: Row = {}): Row => ({
  id: randomUUID(), owner_id: OWNER, media_url: FILE, media_type: "image/jpeg", state: "deleted", visibility: "public", close_friends_only: false,
  allowed_user_ids: [], hidden_user_ids: [], trip_id: null, saved_to_highlight_id: null, created_at: daysAgo(42), expires_at: daysAgo(41), deleted_at: daysAgo(40), ...over,
});
/** A story that is due: its owner deleted it 40 days ago. */
const dueStory = (over: Row = {}): Row => {
  const s = story(over);
  w.tables.stories = [s];
  for (const file of [FILE, ...COPIES]) w.files.add(file);
  return s;
};

beforeEach(() => {
  process.env.SUPABASE_URL = ORIGIN;
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  w.tables.profiles = [OWNER, OTHER].map((id) => ({
    id, account_status: "active", role: "user", is_private: false, passport_visibility: "public", avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: daysAgo(400),
  }));
  _setTestClient(w.client, true);
});
after(() => {
  if (savedUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedUrl;
  _clearTestClient();
});

/** One pass of the clean-up, `days` from now. */
const cleanUp = (days = 0) => runStoryRetention(w.client, { now: Date.now() + days * DAY, env: {} });
const ownerOpens = (file = FILE) => { const [bucket, ...path] = file.split("/"); return authorizeMediaAccess(w.client, OWNER, bucket!, path.join("/")); };
const stored = (...files: string[]) => files.filter((f) => w.files.has(f));
const waiting = () => w.tables.story_purge_queue ?? [];

interface Use {
  /** The rows this use is made of. The first one is the use; the others are what it hangs on. */
  rows(ref: string, who: string): Array<[table: string, row: Row]>;
  /** What the app does when the use ends. */
  end(row: Row, parent?: Row): void;
  /** Whose row it is does not matter for these: the comment beside each says why. */
  whoeverHasIt?: true;
  /** The file, where it is not an upload of the story composer. */
  file?: string;
  /** The owner cannot open the file by this use, although it is kept. */
  notForTheOwner?: true;
}
const removed = (table: string) => (row: Row) => { w.tables[table] = w.tables[table]!.filter((r) => r !== row); };
const post = (author_id: string, over: Row = {}): Row => ({
  id: randomUUID(), author_id, visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null, postcard_draft_state: null, media_urls: [], media_thumbnail_url: null, created_at: daysAgo(41), ...over,
});
const message = (sender_id: string, over: Row): Row => ({ id: randomUUID(), thread_id: randomUUID(), sender_id, body: "", msg_type: "media", media_url: null, media_thumbnail_url: null, deleted_at: null, created_at: daysAgo(41), ...over });
const deletedPost = (p: Row) => Object.assign(p, { status: "deleted", deleted_at: daysAgo(0) }); // DELETE /posts/:postId

const USES: Record<string, Use> = {
  "a post with the file attached": {
    rows: (ref, who) => { const p = post(who); return [["post_media", { id: randomUUID(), post_id: p.id, user_id: who, storage_bucket: "post-media", storage_path: ref.replace(/^.*post-media\//, ""), public_url: ref, moderation_status: "approved", processing_status: "ready", deleted_at: null }], ["posts", p]]; },
    end: (_row, p) => { deletedPost(p!); },
  },
  "an old post that lists the file": {
    rows: (ref, who) => [["posts", post(who, { media_urls: ["https://elsewhere.example.test/a.jpg", ref] })]],
    end: (row) => { row.status = "deleted"; }, // DELETE /media/:id writes the status alone
  },
  "a post with it as the picture of a video": { rows: (ref, who) => [["posts", post(who, { media_thumbnail_url: ref })]], end: deletedPost },
  "a message": { rows: (ref, who) => [["messages", message(who, { media_url: ref })]], end: (row) => { row.deleted_at = daysAgo(0); } },
  "a message with it as the picture of a video": { rows: (ref, who) => [["messages", message(who, { media_url: `post-media/${who}/film.mp4`, media_thumbnail_url: ref })]], end: (row) => { row.deleted_at = daysAgo(0); } },
  "an album in a chat": {
    rows: (ref, who) => [["messages", message(who, { msg_type: "media_album", body: JSON.stringify({ kind: "MEDIA_ALBUM", payload: { assets: [{ url: "post-media/x/1.jpg", mediaType: "image" }, { url: ref, mediaType: "image" }] } }) })]],
    end: (row) => { row.deleted_at = daysAgo(0); row.body = ""; },
  },
  "a second story that still runs": {
    rows: (ref, who) => [["stories", story({ owner_id: who, media_url: ref, state: "active", deleted_at: null, expires_at: daysAgo(-0.5) })]],
    end: (row) => { Object.assign(row, { state: "deleted", expires_at: daysAgo(33), deleted_at: daysAgo(32) }); },
  },
  // A trip can be handed to another organiser, a co-host sets the cover of somebody else's event, and a place stays for everybody. They keep the file of whoever uploaded it.
  "the cover of a trip": { rows: (ref, who) => [["trips", { id: randomUUID(), owner_id: who, cover_url: ref, created_at: daysAgo(41) }]], end: (row) => { row.cover_url = null; }, whoeverHasIt: true },
  "the cover of an event": { rows: (ref, who) => [["events", { id: randomUUID(), host_id: who, cover_url: ref, state: "open", visibility: "public" }]], end: (row) => { row.cover_url = null; }, whoeverHasIt: true },
  "a photo of a place": { rows: (ref, who) => [["discovery_places", { id: randomUUID(), submitted_by: who, photos: [ref] }]], end: (row) => { row.photos = null; }, whoeverHasIt: true },
  "a photo in an event": { rows: (ref, who) => [["event_media", { id: randomUUID(), event_id: randomUUID(), uploader_id: who, media_url: ref }]], end: removed("event_media") },
  "a post in an event": { rows: (ref, who) => [["event_posts", { id: randomUUID(), event_id: randomUUID(), author_id: who, media_urls: [ref] }]], end: removed("event_posts") },
  "the draft of an event": { rows: (ref, who) => [["event_drafts", { id: randomUUID(), host_id: who, data: { title: "Picnic", coverUrl: ref } }]], end: removed("event_drafts") },
  "the cover of the profile": { rows: (ref, who) => [["profiles", { id: who, account_status: "active", role: "user", user_account_states: [], cover_photo_url: ref, avatar_url: null }]], end: (row) => { row.cover_photo_url = null; } },
  "the profile picture": { rows: (ref, who) => [["profiles", { id: who, account_status: "active", role: "user", user_account_states: [], cover_photo_url: null, avatar_url: ref }]], end: (row) => { row.avatar_url = null; }, file: AVATAR },
  "a postcard in the passport": { rows: (ref, who) => [["passport_postcards", { id: randomUUID(), post_id: randomUUID(), user_id: who, media_url: ref, status: "active", deleted_at: null }]], end: (row) => { row.status = "deleted"; } },
  "the cover of a collection": { rows: (ref, who) => [["collections", { id: randomUUID(), owner_id: who, cover_url: ref }]], end: (row) => { row.cover_url = null; } },
  "the cover of a buddy's page": { rows: (ref, who) => [["rent_buddy_profiles", { id: randomUUID(), user_id: who, cover_photo_url: ref, gallery_urls: [], intro_video_url: null }]], end: (row) => { row.cover_photo_url = null; } },
  "the gallery of a buddy's page": { rows: (ref, who) => [["rent_buddy_profiles", { id: randomUUID(), user_id: who, cover_photo_url: null, gallery_urls: ["post-media/x/1.jpg", ref], intro_video_url: null }]], end: (row) => { row.gallery_urls = []; } },
  "the film of a buddy's page": { rows: (ref, who) => [["rent_buddy_profiles", { id: randomUUID(), user_id: who, cover_photo_url: null, gallery_urls: [], intro_video_url: ref }]], end: (row) => { row.intro_video_url = null; } },
  "a review": { rows: (ref, who) => [["reviews", { id: randomUUID(), reviewer_id: who, photos: [ref] }]], end: (row) => { row.photos = []; } },
  "a review of a buddy": { rows: (ref, who) => [["rent_buddy_reviews", { id: randomUUID(), reviewer_id: who, photos: [ref] }]], end: (row) => { row.photos = []; } },
  "a hidden place": { rows: (ref, who) => [["hidden_gems", { id: randomUUID(), submitted_by: who, image_url: ref }]], end: (row) => { row.image_url = null; } },
  "an appeal": { rows: (ref, who) => [["appeals", { id: randomUUID(), appellant_id: who, evidence_url: ref }]], end: removed("appeals") },
  "a highlight without an end": { rows: (ref, who) => [["highlights", { id: randomUUID(), owner_id: who, media_url: ref, visibility: "private", expires_at: null, deleted_at: null, archived_at: null }]], end: (row) => { row.deleted_at = daysAgo(0); } },
  "a highlight in the archive": { rows: (ref, who) => [["highlights", { id: randomUUID(), owner_id: who, media_url: ref, visibility: "public", expires_at: daysAgo(30), deleted_at: null, archived_at: daysAgo(31) }]], end: (row) => { row.archived_at = null; } },
  "a memory": {
    rows: (ref, who) => { const m = { id: randomUUID(), owner_id: who, state: "published", visibility: "only_me", trip_id: null, allowed_user_ids: [], hidden_user_ids: [] }; return [["memory_items", { id: randomUUID(), memory_id: m.id, media_url: ref, position: 0, created_at: daysAgo(41) }], ["memories", m]]; },
    end: removed("memory_items"), // DELETE /memories/:id/items/:itemId
  },
  "a memory in the passport": { rows: (ref, who) => [["passport_memories", { id: randomUUID(), user_id: who, status: "active", visibility: "private", photo_url: ref }]], end: removed("passport_memories") },
  // Evidence belongs to the report, whoever sent it in, and stays when the account goes (services/accountDeletion/ownFolders.ts).
  "the photo of a report": { rows: (ref, who) => [["moderation_reports", { id: randomUUID(), reporter_id: who, image_url: ref, details: null }]], end: removed("moderation_reports"), whoeverHasIt: true, notForTheOwner: true },
  "a second photo in the words of a report": { rows: (ref, who) => [["moderation_reports", { id: randomUUID(), reporter_id: who, image_url: null, details: `He sent this too: ${ref}, and more.` }]], end: removed("moderation_reports"), whoeverHasIt: true, notForTheOwner: true },
  "the copy of a reported album": { rows: (ref) => [["moderation_report_captures", { report_id: randomUUID(), snapshot: { excerpt: JSON.stringify({ assets: [{ url: ref }] }) } }]], end: removed("moderation_report_captures"), whoeverHasIt: true, notForTheOwner: true },
  "the cover of a circle": { rows: (ref, who) => [["circles", { id: randomUUID(), owner_id: who, cover_image_url: ref }]], end: (row) => { row.cover_image_url = null; }, whoeverHasIt: true, notForTheOwner: true },
  "the copy of a reported message": { rows: (ref) => [["telegraph_report_evidence", { id: randomUUID(), report_id: randomUUID(), author_id: OWNER, media_url_snapshot: ref, body_snapshot: null, context: null }]], end: removed("telegraph_report_evidence"), whoeverHasIt: true, notForTheOwner: true },
};

/** Puts the use into the world and returns its rows. */
function make(use: Use, spell: (file: string) => string, who = OWNER): Row[] {
  const rows = use.rows(spell(use.file ?? FILE), who);
  for (const [table, row] of rows) {
    const there = (w.tables[table] ??= []), same = there.findIndex((r) => r.id === row.id);
    if (same < 0) there.push(row); else there[same] = row;
  }
  return rows.map(([, row]) => row);
}
/** The due story of a use, and every file that hangs on it. */
function dueStoryOf(use: Use): string[] {
  dueStory(use.file ? { media_url: use.file } : {});
  if (!use.file) return [FILE, ...COPIES];
  w.files.add(use.file);
  return [use.file];
}

describe("the clean-up of old stories", () => {
  it("control: with no other use the story goes, with its file and the copies of it", async () => {
    dueStory();
    const report = await cleanUp();
    assert.deepEqual(stored(FILE, ...COPIES), []);
    assert.deepEqual(w.tables.stories, []);
    assert.deepEqual(waiting(), []);
    assert.deepEqual([report.objectsDeleted, report.retained, report.failures], [3, 0, []]);
  });

  for (const [name, use] of Object.entries(USES)) {
    describe(name, () => {
      for (const [spelling, spell] of Object.entries(SPELLINGS)) {
        it(`keeps the file, given as its ${spelling}`, async () => {
          const files = dueStoryOf(use), kept = make(use, spell), before = structuredClone(kept);
          const due = w.tables.stories![0]!.id;
          const report = await cleanUp();
          assert.deepEqual(stored(...files), files);
          assert.ok(!w.tables.stories!.some((s) => s.id === due), "the story itself is over");
          assert.deepEqual(kept, before, "nothing about the other use changed");
          assert.deepEqual(report.failures, []);
        });
      }

      it("lets the file go when the use is over, and not before", async () => {
        const files = dueStoryOf(use), [row, parent] = make(use, SPELLINGS["short address"]);
        await cleanUp();
        await cleanUp(2);
        assert.deepEqual(stored(...files), files, "a later look finds the use still there");
        use.end(row!, parent);
        const report = await cleanUp(4);
        assert.deepEqual(stored(...files), [], "nothing is left behind");
        assert.deepEqual(waiting(), [], "and nobody waits for it any more");
        assert.deepEqual([report.objectsDeleted, report.failures], [files.length, []]);
      });

      it("removes nothing while the use cannot be read, and tries again", async () => {
        const files = dueStoryOf(use), [table] = use.rows(FILE, OWNER)[0]!;
        make(use, SPELLINGS["short address"]);
        const due = w.tables.stories![0]!;
        w.readErrors[table] = { code: "57014", message: "statement timeout" };
        if (table === "stories") { // that table names the due stories as well: without it there is no pass at all
          await assert.rejects(() => cleanUp(), { code: "57014" });
          assert.deepEqual([stored(...files), w.tables.stories!.length], [files, 2]);
          return;
        }
        const report = await cleanUp();
        assert.deepEqual(stored(...files), files);
        assert.ok(w.tables.stories!.includes(due), "the story is still there");
        assert.equal(waiting().length, 1, "and so is the entry that leads to its file");
        assert.ok(report.failures.length > 0, "a pass that could not look is no clean one");
        delete w.readErrors[table];
        await cleanUp(2);
        assert.deepEqual(stored(...files), files, "now the use is found");
      });

      if (use.whoeverHasIt) {
        it("keeps the file on another person's row too", async () => {
          const files = dueStoryOf(use);
          make(use, SPELLINGS["short address"], OTHER);
          await cleanUp();
          assert.deepEqual(stored(...files), files);
        });
      } else {
        it("is no use of the file on another person's row", async () => {
          const files = dueStoryOf(use);
          make(use, SPELLINGS["short address"], OTHER);
          await cleanUp();
          assert.deepEqual(stored(...files), []);
        });
      }

      if (!use.file) it(use.notForTheOwner ? "does not open the file to its owner again" : "opens the file to its owner for as long as it lasts", async () => {
        dueStoryOf(use);
        assert.equal(await ownerOpens(), false, "control: the story alone is gone for its owner too");
        for (const spell of Object.values(SPELLINGS)) {
          const [row, parent] = make(use, spell);
          assert.equal(await ownerOpens(), !use.notForTheOwner);
          use.end(row!, parent);
          assert.equal(await ownerOpens(), false, "the use is over");
        }
        if (use.notForTheOwner) return;
        const [table] = use.rows(FILE, OWNER)[0]!;
        make(use, SPELLINGS["short address"]);
        w.readErrors[table] = { code: "57014", message: "statement timeout" };
        assert.equal(await ownerOpens(), false, "not known is not kept");
      });
    });
  }

  it("knows every way in which a use ends, and the ones that are no end", async () => {
    const attached = "a post with the file attached", listed = "an old post that lists the file", postcard = "a postcard in the passport", remembered = "a memory in the passport";
    const cases: Array<[use: string, change: (row: Row, parent?: Row) => void, stays: boolean]> = [
      [attached, (_photo, p) => { p!.status = "deleted"; }, false],
      [attached, (_photo, p) => { p!.deleted_at = daysAgo(1); }, false],
      [attached, (photo) => { photo.deleted_at = daysAgo(1); }, false], // the photo was taken out, the post stands
      [attached, (_photo, p) => { p!.status = "hidden"; }, true], // POST /posts/:postId/archive
      [attached, (_photo, p) => { p!.post_status = "pending_location_exit"; }, true],
      [attached, (photo) => { photo.moderation_status = "rejected"; }, true], // an appeal can bring it back
      [listed, (p) => { p.deleted_at = daysAgo(1); }, false],
      [listed, (p) => { p.status = "reported"; }, true],
      [postcard, (card) => { card.deleted_at = daysAgo(1); }, false],
      ["an album in a chat", (m) => { m.deleted_at = daysAgo(1); }, false], // its text may still be there
      [remembered, (m) => { m.status = "dismissed"; }, false],
      ["a hidden place", (gem) => { gem.moderation_status = "withdrawn"; }, false], // "Remove gem"
      ["a review", (review) => { review.state = "hidden"; }, true], // DELETE /reviews/:id of its author
      [remembered, (m) => { m.status = "suggested"; }, true],
    ];
    for (const [use, change, stays] of cases) {
      dueStory();
      const [row, parent] = make(USES[use]!, SPELLINGS["short address"]);
      change(row!, parent);
      await cleanUp();
      assert.deepEqual(stored(FILE, ...COPIES), stays ? [FILE, ...COPIES] : [], `${use}: ${change}`);
      for (const table of ["posts", "post_media", "passport_postcards", "passport_memories", "hidden_gems", "reviews", "messages"]) w.tables[table] = [];
    }
  });

  it("keeps the photos of a deleted memory, which support can bring back", async () => {
    dueStory();
    const [, memory] = make(USES["a memory"]!, SPELLINGS["short address"]);
    memory!.state = "deleted";
    await cleanUp();
    assert.deepEqual(stored(FILE, ...COPIES), [FILE, ...COPIES]);
  });

  it("does not take a longer name for the file", async () => {
    dueStory();
    w.tables.messages = [message(OWNER, { msg_type: "media_album", body: JSON.stringify({ payload: { assets: [{ url: `${FILE}.poster.jpg` }, { url: `post-media/${OWNER}/17180000000001.jpg` }] } }) })];
    w.tables.moderation_reports = [{ id: randomUUID(), reporter_id: OWNER, image_url: null, details: `See ${FILE}.poster.jpg and ${FILE}s` }];
    await cleanUp();
    assert.deepEqual(stored(FILE, ...COPIES), []);
  });

  it("removes the file with the last of two stories that are both over", async () => {
    dueStory();
    w.tables.stories!.push(story({ deleted_at: daysAgo(39) }));
    await cleanUp();
    assert.deepEqual(w.tables.stories, []);
    assert.deepEqual(stored(FILE, ...COPIES), []);
    assert.deepEqual(waiting(), []);
  });

  it("keeps the file for a second story in the archive, one that can be restored, one that is saved and one a moderator removed", async () => {
    for (const over of [{ state: "expired", deleted_at: null, expires_at: daysAgo(200) }, { deleted_at: daysAgo(3) }, { state: "saved", deleted_at: null }, { state: "removed", deleted_at: null, expires_at: daysAgo(900) }]) {
      dueStory();
      const other = story(over);
      w.tables.stories!.push(other);
      await cleanUp();
      assert.deepEqual(w.tables.stories, [other], JSON.stringify(over));
      assert.deepEqual(stored(FILE, ...COPIES), [FILE, ...COPIES], JSON.stringify(over));
    }
  });

  it("leaves a story alone that was posted again while its entry waited", async () => {
    const s = dueStory({ state: "expired", deleted_at: null, expires_at: daysAgo(366) });
    w.readErrors.messages = { code: "57014", message: "statement timeout" };
    await cleanUp();
    assert.equal(waiting().length, 1, "control: the entry waits");
    delete w.readErrors.messages;
    Object.assign(s, { state: "active", expires_at: daysAgo(-3) }); // POST /stories/:id/repost
    const report = await cleanUp(2);
    assert.deepEqual(w.tables.stories, [s]);
    assert.deepEqual(stored(FILE, ...COPIES), [FILE, ...COPIES]);
    assert.deepEqual([waiting(), report.failures], [[], []], "and there is nothing to come back for");
  });

  it("ends every kind of story that it finds to be over, and no other", async () => {
    const at = { long: daysAgo(400), lately: daysAgo(100), now: daysAgo(-0.5) };
    const kinds = ["active", "expired", "saved", "deleted", "removed"].flatMap((state) => [null, "a-highlight"].flatMap((saved_to_highlight_id) => Object.values(at).flatMap((expires_at) =>
      (state === "deleted" ? [daysAgo(31), daysAgo(29), null] : [null]).map((deleted_at) => ({ state, saved_to_highlight_id, expires_at, deleted_at })))));
    w.tables.stories = kinds.map((kind, n) => story({ ...kind, media_url: `post-media/${OWNER}/${n}.jpg` }));
    for (const s of w.tables.stories) w.files.add(s.media_url);
    const report = await cleanUp();
    const over = (s: Row) => s.state === "deleted" ? s.deleted_at !== null && (s.deleted_at < daysAgo(30) || s.expires_at < daysAgo(365))
      : ["active", "expired"].includes(s.state) && !s.saved_to_highlight_id && s.expires_at < daysAgo(365);
    const left = kinds.map((kind, n) => ({ ...kind, file: `post-media/${OWNER}/${n}.jpg` })).filter((kind) => !over(kind)).map(({ file }) => file);
    assert.ok(left.length > 0 && left.length < kinds.length, "control: there are some of both");
    assert.deepEqual(w.tables.stories!.map((s) => s.media_url), left);
    assert.deepEqual([...w.files].sort(), [...left].sort());
    assert.deepEqual([waiting(), report.enqueuedArchive + report.enqueuedDeleted, report.failures], [[], report.completed, []], "nothing is found again in every pass");
  });

  it("keeps one copy that a message shows, and removes it when that message is deleted", async () => {
    const [thumb, feed] = COPIES as [string, string];
    dueStory();
    const m = message(OWNER, { media_url: `post-media/${OWNER}/film.mp4`, media_thumbnail_url: thumb });
    w.tables.messages = [m];
    await cleanUp();
    assert.deepEqual(stored(FILE, thumb, feed), [thumb]);
    m.deleted_at = daysAgo(0);
    const report = await cleanUp(2);
    assert.deepEqual(stored(FILE, thumb, feed), []);
    assert.deepEqual([waiting(), report.objectsDeleted], [[], 1], "one file was left to remove");
  });

  it("does not call a file it keeps unfinished work, and counts it once", async () => {
    dueStory();
    w.tables.messages = [message(OWNER, { media_url: FILE })];
    const first = await cleanUp();
    assert.deepEqual([first.completed, first.retained, first.backlog, first.deferred], [1, 1, 0, 0]);
    const second = await cleanUp(2);
    assert.deepEqual([second.completed, second.retained, second.backlog, second.deferred, second.failures], [0, 0, 0, 0, []]);
  });

  it("asks about a kept file once a day, not in every pass", async () => {
    dueStory();
    const m = message(OWNER, { media_url: FILE });
    w.tables.messages = [m];
    await cleanUp();
    m.deleted_at = daysAgo(0);
    await cleanUp(0.5);
    assert.deepEqual(stored(FILE), [FILE]);
    await cleanUp(1.1);
    assert.deepEqual(stored(FILE), []);
  });

  it("reaches a new entry, however many kept files are asked about again", async () => {
    dueStory();
    w.tables.stories!.push(story({ media_url: `post-media/${OWNER}/2.jpg` }));
    w.tables.messages = [message(OWNER, { media_url: FILE }), message(OWNER, { media_url: `post-media/${OWNER}/2.jpg` })];
    await cleanUp();
    w.tables.stories!.push(story({ media_url: `post-media/${OWNER}/3.jpg` }));
    w.files.add(`post-media/${OWNER}/3.jpg`);
    for (const days of [2, 4, 6]) await runStoryRetention(w.client, { now: Date.now() + days * DAY, env: {}, limit: 1 });
    assert.deepEqual(stored(FILE, `post-media/${OWNER}/3.jpg`), [FILE]);
  });

  it("never comes back for a file whose path names somebody else", async () => {
    const theirs = `post-media/${OTHER}/1718000000000.jpg`;
    dueStory({ media_url: theirs });
    w.files.add(theirs);
    await cleanUp();
    assert.deepEqual([w.tables.stories, waiting(), stored(theirs)], [[], [], [theirs]]);
  });

  it("ends a kept entry when the account went in between, with its files", async () => {
    dueStory();
    w.tables.messages = [message(OWNER, { media_url: FILE })];
    await cleanUp();
    w.tables.messages = [];
    w.files.clear();
    const report = await cleanUp(2);
    assert.deepEqual([waiting(), report.objectsDeleted, report.failures], [[], 0, []]);
  });
});

describe("a video and the still picture that was made from it", () => {
  const VIDEO = `post-media/${OWNER}/1718000000000.mp4`, STILL = `${VIDEO}.poster.jpg`;
  /** Files with a name close to these two, which are nobody's still picture of this video. */
  const BESIDE = [`post-media/${OWNER}/17180000000001.mp4.poster.jpg`, `post-media/${OWNER}/1718000000000.mov.poster.jpg`, `post-media/${OTHER}/1718000000000.mp4.poster.jpg`];
  const dueVideo = () => {
    w.tables.stories = [story({ media_url: VIDEO, media_type: "video/mp4" })];
    for (const file of [VIDEO, STILL, ...BESIDE]) w.files.add(file);
  };

  it("go together, and take nothing beside them", async () => {
    dueVideo();
    const report = await cleanUp();
    assert.deepEqual(stored(VIDEO, STILL, ...BESIDE), BESIDE);
    assert.deepEqual([w.tables.stories, waiting(), report.objectsDeleted, report.failures], [[], [], 2, []]);
  });

  it("stay together while something else shows the video, and go together after that", async () => {
    dueVideo();
    const m = message(OWNER, { media_url: VIDEO, media_thumbnail_url: STILL });
    w.tables.messages = [m];
    await cleanUp();
    assert.deepEqual(stored(VIDEO, STILL), [VIDEO, STILL]);
    m.deleted_at = daysAgo(0);
    await cleanUp(2);
    assert.deepEqual([stored(VIDEO, STILL), waiting()], [[], []]);
  });

  it("the still picture stays alone for as long as only it is used", async () => {
    dueVideo();
    const p = post(OWNER, { media_thumbnail_url: STILL });
    w.tables.posts = [p];
    await cleanUp();
    assert.deepEqual(stored(VIDEO, STILL), [STILL]);
    deletedPost(p);
    const report = await cleanUp(2);
    assert.deepEqual([stored(VIDEO, STILL), waiting(), report.objectsDeleted], [[], [], 1]);
  });

  it("a video without one is no unfinished work", async () => {
    dueVideo();
    w.files.delete(STILL);
    const report = await cleanUp();
    assert.deepEqual([stored(VIDEO), waiting(), report.objectsDeleted, report.failures], [[], [], 1, []]);
  });
});

describe("the owner and a file of more than one story", () => {
  it("opens it while one of them is still theirs, in whatever order they are stored", async () => {
    const gone = story(), up = story({ state: "active", deleted_at: null, expires_at: daysAgo(-0.5) });
    for (const other of [up, story({ state: "expired", deleted_at: null }), story({ deleted_at: daysAgo(2) })]) {
      for (const rows of [[gone, other], [other, gone]]) {
        w.tables.stories = rows;
        assert.equal(await ownerOpens(), true, rows.map((r) => r.state).join(", "));
      }
    }
    w.tables.stories = [gone, story({ deleted_at: daysAgo(35) })];
    assert.equal(await ownerOpens(), false, "both are over");
  });
});
