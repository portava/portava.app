/**
 * What the clean-up of stories says about itself when a file will not go.
 *
 * The page GET /healthz/schedulers asks nobody to sign in, and the workflow that starts the
 * job prints the answer into a log that anybody can read. After a failed try both named the
 * account and the file. And between two tries, up to twelve hours apart, a file that the
 * store never let go of was called healthy.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyCleanUpSays.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { _resetStoryRetentionStatus, withoutNames } from "../lib/storyRetentionScheduler.js";
import { runStoryRetention } from "../services/stories/storyRetention.js";
import healthRouter from "../routes/health.js";
import { ownedFilesWorld } from "./helpers/ownedFilesWorld.js";

const OWNER = "11111111-1111-4111-8111-111111111111", HOUR = 3_600_000;
const ids = [1, 2, 3].map((n) => `ac000000-0000-4000-a000-00000000000${n}`);
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * HOUR).toISOString();
let w: ReturnType<typeof ownedFilesWorld>, server: Server, base: string;

/** The file store answers like this instead of doing it. */
function store(over: Record<string, () => Promise<{ data: unknown; error: unknown }>>) {
  const from = w.client.storage.from.bind(w.client.storage);
  (w.client.storage as any).from = (bucket: string) => Object.assign(from(bucket), over);
}
const fails = async () => ({ data: null, error: { message: "Gateway Timeout" } });

before(async () => {
  process.env.CLEANUP_ADMIN_SECRET = "only-in-this-test";
  const app = express();
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {} }; next(); });
  app.use("/api", healthRouter);
  await new Promise<void>((ready) => { server = app.listen(0, "127.0.0.1", () => ready()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(async () => {
  delete process.env.CLEANUP_ADMIN_SECRET;
  _setTestClient(null, false);
  await new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); });
});
beforeEach(() => {
  _resetStoryRetentionStatus();
  w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  _setTestClient(w.client, true);
  w.tables.stories = ids.map((id) => ({ id, owner_id: OWNER, media_url: `post-media/${OWNER}/my photo ${id}.jpg`, state: "deleted", deleted_at: daysAgo(40), expires_at: daysAgo(41), saved_to_highlight_id: null }));
  for (const { media_url } of w.tables.stories) w.files.add(media_url);
});

const job = async () => { const answer = await fetch(`${base}/admin/jobs/story-retention`, { method: "POST", headers: { "x-cleanup-secret": "only-in-this-test" } }); return { status: answer.status, text: await answer.text() }; };
const page = async () => { const { jobs } = await (await fetch(`${base}/healthz/schedulers`)).json() as any; return jobs.find((entry: any) => entry.job === "storyRetention"); };

describe("what a failed clean-up says outside", () => {
  const ways: Record<string, [() => void, RegExp]> = {
    "the store refuses": [() => store({ remove: fails }), /3 times: remove\(files\) failed: Gateway Timeout/],
    "the store says yes and does nothing": [() => store({ remove: async () => ({ data: [], error: null }) }), /3 times: a file is still listed after remove\(\)/],
    "the store cannot be read": [() => store({ list: fails }), /3 times: listing a folder failed: Gateway Timeout/],
    "a place that may use the file cannot be read": [() => { w.readErrors.trips = { code: "57014", message: "statement timeout" }; }, /3 times: cannot establish whether the bytes are still referenced — trips\.cover_url unreadable \(57014\)/],
  };
  for (const [what, [happens, said]] of Object.entries(ways)) {
    it(`${what}: the step and the reason, no account and no file`, async () => {
      happens();
      const ran = await job();
      const seen = await page();
      assert.equal(ran.status, 500);
      assert.equal(seen.status, "failing");
      for (const text of [ran.text, JSON.stringify(seen)]) {
        assert.match(text, said);
        for (const name of [OWNER, ...ids, "my photo", ".jpg", "post-media"]) assert.ok(!text.includes(name), `${name} in ${text}`);
      }
      assert.ok(w.tables.story_purge_queue!.every((entry) => entry.last_error), "the entry itself keeps what happened");
    });
  }
  it("a text the database wrote", () => {
    assert.deepEqual(withoutNames([`retention pass threw: duplicate key (story_id)=(${ids[0]})`, `could not clear ledger entry ${ids[1]}: no`, `could not clear ledger entry ${ids[2]}: no`, `see ${OWNER}/1766.jpg`]),
      ["retention pass threw: duplicate key (story_id)=((id))", "2 times: could not clear ledger entry (id): no", "see (file)"]);
  });
  it("control: nothing fails", async () => {
    const ran = await job();
    assert.equal(ran.status, 200);
    assert.deepEqual([JSON.parse(ran.text).failures, (await page()).status, w.files.size], [[], "healthy", 0]);
  });
});

describe("a file that the store never lets go of", () => {
  it("is no success in any hour, also when it is not its turn", async () => {
    store({ remove: fails });
    const start = Date.now(), good: number[] = [];
    let tried = 0;
    for (let hour = 0; hour < 72; hour++) {
      const before = w.tables.story_purge_queue?.[0]?.attempts ?? 0;
      const { failures } = await runStoryRetention(w.client, { now: start + hour * HOUR, env: {} });
      if (failures.length === 0) good.push(hour);
      if (w.tables.story_purge_queue![0]!.attempts > before) tried++;
    }
    assert.ok(tried < 15, "it is not tried every hour");
    assert.deepEqual(good, []);
  });
  it("is a success again once it is gone", async () => {
    const remove = w.client.storage.from;
    store({ remove: fails });
    await runStoryRetention(w.client, { now: Date.now(), env: {} });
    (w.client.storage as any).from = remove;
    const { failures, completed } = await runStoryRetention(w.client, { now: Date.now() + HOUR, env: {} });
    assert.deepEqual([failures, completed, w.files.size], [[], 3, 0]);
  });
});
