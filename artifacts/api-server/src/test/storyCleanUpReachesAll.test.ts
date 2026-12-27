/**
 * The clean-up of stories gets to every story that is due, however many older ones there are.
 *
 * It took the 200 oldest stories of a list and nothing told it which of them it had been
 * through. So the hourly run emptied the same 200 again and again: who had watched, liked and
 * answered a newer story stayed for as long as 200 older ones stood in the archive, and the
 * run called itself a success. In the same way 200 entries that wait for their next try kept
 * every newer story off the list.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyCleanUpReachesAll.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runStoryRetention } from "../services/stories/storyRetention.js";
import { ownedFilesWorld } from "./helpers/ownedFilesWorld.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const DAY = 86_400_000, NOW = Date.parse("2026-12-26T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const idOf = (kind: string, n: number) => `ac000000-0000-4000-${kind}-${String(n).padStart(12, "0")}`;
const story = (id: string, days: number, over: object = {}) => ({ id, owner_id: OWNER, media_url: `post-media/${OWNER}/${id}.jpg`, state: "expired", expires_at: daysAgo(days), deleted_at: null, saved_to_highlight_id: null, ...over });
const ENGAGEMENT = ["story_views", "story_reactions", "story_replies"];

function world(stories: ReturnType<typeof story>[]) {
  const w = ownedFilesWorld();
  w.tables.stories = stories;
  w.tables.story_purge_queue = [];
  for (const table of ENGAGEMENT) w.tables[table] = [];
  return w;
}
const run = (w: ReturnType<typeof world>, now = NOW) => runStoryRetention(w.client, { now, env: {} });

// "Find memories from this trip" offers every record that is ready, with an empty picture when its file is gone.
describe("the record of a story's photo", () => {
  const ID = idOf("d000", 1), OTHER = "22222222-2222-4222-8222-222222222222";
  const record = (over: object = {}) => ({ id: idOf("e000", 1), owner_user_id: OWNER, storage_bucket: "post-media", storage_path: `${OWNER}/${ID}.jpg`, processing_status: "ready", ...over });
  const withRecords = (...records: ReturnType<typeof record>[]) => {
    const w = world([story(ID, 400)]);
    w.tables.media_assets = records;
    w.files.add(w.tables.stories![0]!.media_url);
    return w;
  };
  const states = (w: ReturnType<typeof world>) => w.tables.media_assets!.map((row) => row.processing_status);

  it("is no longer ready once the file is deleted, and no other record changes", async () => {
    const w = withRecords(record(), record({ id: idOf("e000", 2), storage_path: `${OWNER}/other.jpg` }), record({ id: idOf("e000", 3), owner_user_id: OTHER }), record({ id: idOf("e000", 4), processing_status: "removed" }));
    const report = await run(w);
    assert.deepEqual([w.files.size, w.tables.stories!.length, report.failures], [0, 0, []]);
    assert.deepEqual(states(w), ["expired", "ready", "ready", "removed"]);
  });
  it("stays ready while the file stays", async () => {
    const w = withRecords(record());
    w.tables.messages = [{ id: "m", sender_id: OWNER, media_url: w.tables.stories![0]!.media_url }];
    await run(w);
    assert.deepEqual([w.files.size, states(w)], [1, ["ready"]]);
  });
  it("could not be written: the story stays on the list, and the next try writes it", async () => {
    const w = withRecords(record()), from = w.client.from.bind(w.client);
    (w.client as any).from = (table: string) => {
      const query: any = from(table);
      if (table === "media_assets") query.update = () => from("closed").select("id");
      return query;
    };
    w.readErrors.closed = { code: "57014", message: "statement timeout" };
    const first = await run(w);
    assert.deepEqual([w.files.size, w.tables.stories!.length, states(w), first.failures.length], [0, 1, ["ready"], 1]);
    (w.client as any).from = from;
    const next = await run(w, NOW + DAY);
    assert.deepEqual([w.tables.stories!.length, w.tables.story_purge_queue!.length, states(w), next.failures], [0, 0, ["expired"], []]);
  });
});

describe("who watched, liked and answered a story", () => {
  const older = (count: number) => Array.from({ length: count }, (_, n) => story(idOf("a000", n), 60, n % 3 === 0 ? { state: "saved", saved_to_highlight_id: idOf("b000", n) } : n % 3 === 1 ? { state: "removed" } : {}));
  const met = (w: ReturnType<typeof world>, id: string, people = 1) => {
    for (const table of ENGAGEMENT) for (let n = 0; n < people; n++) w.tables[table]!.push({ story_id: id, viewer_id: idOf("c000", n), user_id: idOf("c000", n) });
  };
  const left = (w: ReturnType<typeof world>) => ENGAGEMENT.map((table) => w.tables[table]!.length);
  const NEWER = idOf("d000", 1);

  for (const count of [199, 200, 450]) {
    it(`goes 30 days after it ran out, with ${count} older stories in the archive`, async () => {
      const w = world([...older(count), story(NEWER, 31)]);
      met(w, NEWER);
      const report = await run(w);
      assert.deepEqual(left(w), [0, 0, 0]);
      assert.deepEqual([report.failures, report.engagementStoriesPurged], [[], 1]);
      assert.equal(w.tables.stories!.length, count + 1, "the archive keeps the stories themselves");
    });
  }
  it("goes for hundreds of stories, and for one that a crowd has seen", async () => {
    const w = world([...older(450), story(NEWER, 31)]);
    for (const { id } of w.tables.stories!) met(w, id);
    met(w, NEWER, 1_300);
    const report = await run(w);
    assert.deepEqual(left(w), [0, 0, 0]);
    assert.deepEqual([report.failures, report.engagementStoriesPurged], [[], 451]);
  });
  it("stays for 30 days", async () => {
    const w = world([...older(200), story(NEWER, 29)]);
    met(w, NEWER);
    await run(w);
    assert.deepEqual(left(w), [1, 1, 1]);
  });
  it("is no success while one of the tables cannot be read, and the others are emptied", async () => {
    const w = world([story(NEWER, 31)]);
    met(w, NEWER);
    w.readErrors.story_reactions = { code: "57014", message: "canceling statement due to statement timeout" };
    const report = await run(w);
    assert.deepEqual(left(w), [0, 1, 0]);
    assert.equal(report.failures.length, 1);
    assert.match(report.failures[0]!, /story_reactions/);
  });
});

describe("a story that is due", () => {
  /** Entries whose file could not be removed so far, and that wait for their next try. */
  const waiting = (w: ReturnType<typeof world>) => {
    w.tables.story_purge_queue = w.tables.stories!.map((s) => ({ story_id: s.id, owner_id: OWNER, media_url: s.media_url, storage_bucket: "post-media", storage_path: `${OWNER}/${s.id}.jpg`, reason: "archive_expired", attempts: 5, enqueued_at: daysAgo(3), next_attempt_at: daysAgo(-0.2), object_deleted_at: null, object_retained_reason: null, row_deleted_at: null, last_error: "storage says no" }));
  };
  for (const [what, over] of [["ran out a year ago", {}], ["was deleted by its owner", { state: "deleted", deleted_at: daysAgo(31) }]] as const) {
    for (const count of [199, 200, 420]) {
      it(`${what}: goes also when ${count} older ones wait for their next try`, async () => {
        const w = world(Array.from({ length: count }, (_, n) => story(idOf("a000", n), 500, "state" in over ? { ...over, deleted_at: daysAgo(40) } : {})));
        waiting(w);
        const newer = story(idOf("d000", 1), 400, over);
        w.tables.stories!.push(newer);
        w.files.add(newer.media_url);
        await run(w);
        assert.equal(w.files.size, 0, "its file is gone");
        assert.equal(w.tables.stories!.some(({ id }) => id === newer.id), false, "and the story");
        assert.equal(w.tables.story_purge_queue!.length, count, "the others wait on");
        assert.ok(w.tables.story_purge_queue!.every((entry) => entry.attempts === 5), "with the tries they had");
      });
    }
  }
  describe("whose entry waited, and that is not due any more", () => {
    const ID = idOf("d000", 1);
    const again: Record<string, object> = {
      "it was posted again": { state: "active", expires_at: daysAgo(-1) },
      "it was posted again and ran out": { state: "expired", expires_at: daysAgo(3) },
      "its owner brought it back": { state: "expired", expires_at: daysAgo(50), deleted_at: null },
      "it was saved": { state: "saved", saved_to_highlight_id: idOf("b000", 1) },
      "a moderator took it down": { state: "removed" },
      "it was deleted anew": { state: "deleted", expires_at: daysAgo(50), deleted_at: daysAgo(2) },
    };
    for (const [what, over] of Object.entries(again)) {
      it(`${what}: the story and its file stay, and the entry goes`, async () => {
        const w = world([story(ID, 400)]);
        waiting(w);
        w.files.add(w.tables.stories![0]!.media_url);
        w.tables.story_purge_queue![0]!.next_attempt_at = daysAgo(1);
        Object.assign(w.tables.stories![0]!, over);
        const report = await run(w);
        assert.deepEqual([w.files.size, w.tables.stories!.length, w.tables.story_purge_queue!.length], [1, 1, 0]);
        assert.deepEqual([report.completed, report.objectsDeleted, report.failures], [0, 0, []]);
      });
    }
    it("cannot be read: nothing is removed, and the entry waits for the next try", async () => {
      const w = world([story(ID, 400)]);
      waiting(w);
      w.files.add(w.tables.stories![0]!.media_url);
      w.tables.story_purge_queue![0]!.next_attempt_at = daysAgo(1);
      w.readErrors[`stories ${ID}`] = { code: "57014", message: "canceling statement due to statement timeout" };
      const report = await run(w);
      assert.deepEqual([w.files.size, w.tables.stories!.length, w.tables.story_purge_queue![0]!.attempts], [1, 1, 6]);
      assert.equal(report.failures.length, 1);
    });
    it("its file was removed already: the rest of it goes", async () => {
      const w = world([story(ID, 400, again["it was posted again"])]);
      waiting(w);
      Object.assign(w.tables.story_purge_queue![0]!, { next_attempt_at: daysAgo(1), object_deleted_at: daysAgo(1) });
      await run(w);
      assert.deepEqual([w.tables.stories!.length, w.tables.story_purge_queue!.length], [0, 0]);
    });
  });
  it("puts no more than one portion on the list at once", async () => {
    const w = world(Array.from({ length: 450 }, (_, n) => story(idOf("a000", n), 400)));
    assert.equal((await run(w)).enqueuedArchive, 200);
    assert.equal(w.tables.stories!.length, 250);
    await run(w); await run(w);
    assert.equal(w.tables.stories!.length, 0);
  });
});
