/**
 * Account deletion — uploads named only by posts.media_urls / media_thumbnail_url
 *
 * Under test: services/accountDeletion/AccountDeletionService.ts
 *   collect_post_media_url_paths (collectPostUploadReferences), uploadSiblings,
 *   and the post_media collector's sibling derivation.
 *
 * THE DEFECT (red before this change). 2083 made post_media canonical for
 * uploads, but POST /posts kept writing the upload's bare key
 * (`post-media/<uid>/<ms>.<ext>`) into posts.media_urls and created NO
 * post_media row (production, read 2026-10-24 per #795: 4 of 4 such posts).
 * Account deletion collected bytes from post_media only, so
 * tombstone_or_delete_posts erased the row (or blanked media_urls through
 * tombstone_post) and the upload — with its .thumb.jpg / .feed.jpg siblings and
 * a video's .poster.jpg — stayed in the private bucket.
 *
 * AFTER #795 the create path writes post_media rows naming storage_path and at
 * most the poster, so the same siblings are derived from the row's
 * storage_path too; the two collectors feed one de-duplicated removal set.
 *
 * MUTATION PROOF (2026-10-24):
 *   the `await collectPostUploadReferences(…)` call removed        → the media_urls tests fail
 *   the post_media `uploadSiblings` clause removed                  → the #795-shape test fails
 *   section 2's de-duplication removed                              → the "removed once" test fails
 *   the owner check dropped from uploadSiblings                     → the other-owner sibling tests fail
 *
 * Run: node --import tsx/esm --test src/test/accountDeletionPostMediaUrls.test.ts
 */
import { describe, it } from "node:test"; import './helpers/withoutRulings.js';
import assert from "node:assert/strict";
import { accountPostFixture, accountDeletionAuthorizationFixture, PERMANENT_DELETION_TEST_OPTIONS } from "./helpers/accountDeletionAuthorizationFixture.js"; import { withFolders } from "./helpers/storageFolders.js";
import {
  executeAccountDeletion,
  uploadSiblings,
  POST_MEDIA_BUCKET,
} from "../services/accountDeletion/AccountDeletionService.js";

const USER_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_ID = "22222222-2222-2222-2222-222222222222";

interface Op { table: string; op: string; filters?: any[]; values?: any; paths?: string[] }

/**
 * Record-only fake supabase client — the same shape
 * accountDeletionEvidenceMedia.test.ts uses.
 *
 * The single `ops` list is the point: DB reads, DB writes, RPCs and storage
 * removes all land in it in the order they happened, so "collected before the
 * rows were deleted" is a checkable property rather than an inference from the
 * final set.
 */
function makeClient(opts: {
  rows?: Record<string, any[]>;
  /** `table` or `table.op` -> error message. */
  fail?: Record<string, string>;
} = {}) {
  const rows: Record<string, any[]> = { posts: [], ...(opts.rows ?? {}) };
  const fail = opts.fail ?? {};
  const ops: Op[] = [];
  const storageRemoved: Array<{ bucket: string; paths: string[] }> = [];
  const authDeleted: string[] = [];

  const authorize = accountDeletionAuthorizationFixture(rows, USER_ID);

  function builder(table: string) {
    const q: any = {
      _op: "select",
      _filters: [] as any[],
      _values: undefined as any,
      _single: false,
      _limit: 0,
      select() { return q; },
      delete() { q._op = "delete"; return q; },
      update(v: any) { q._op = "update"; q._values = v; return q; },
      upsert(v: any) { q._op = "upsert"; q._values = v; return q; },
      insert(v: any) { q._op = "insert"; q._values = v; return q; },
      eq(c: string, v: any) { q._filters.push(["eq", c, v]); return q; },
      is(c: string, v: any) { q._filters.push(["is", c, v]); return q; },
      neq(c: string, v: any) { q._filters.push(["neq", c, v]); return q; },
      not(c: string, op: string, v: any) { q._filters.push(["not", c, op, v]); return q; },
      lte(c: string, v: any) { q._filters.push(["lte", c, v]); return q; },
      in(c: string, v: any[]) { q._filters.push(["in", c, v]); return q; },
      or(expr: string) { q._filters.push(["or", expr]); return q; },
      ilike(c: string, v: string) { q._filters.push(["ilike", c, v]); return q; },
      range(from: number, to: number) { q._range = [from, to]; return q; },
      order() { return q; },
      limit(n: number) { q._limit = n; return q; },
      maybeSingle() { q._single = true; return q._run(); },
      single() { q._single = true; return q._run(); },
      then(resolve: any, reject: any) { return q._run().then(resolve, reject); },
      _run() {
        if (table === "user_deletion_requests" && q._op === "update") {
          const matched = rows[table]!.filter(row => q._filters.every(([op, col, value]: any[]) => op === "eq" && row[col] === value));
          for (const row of matched) Object.assign(row, q._values);
          return Promise.resolve({ data: matched, error: null });
        }
        ops.push({ table, op: q._op, filters: q._filters, values: q._values });
        const key = `${table}.${q._op}`;
        if (fail[key] || fail[table]) {
          return Promise.resolve({ data: null, error: { message: fail[key] ?? fail[table] } });
        }
        let data: any = rows[table] ?? [];
        if (q._limit) data = data.slice(0, q._limit);
        if (q._single) data = data.length > 0 ? data[0] : null;
        return Promise.resolve({ data, error: null });
      },
    };
    return q;
  }

  return {
    _ops: ops,
    _storageRemoved: storageRemoved,
    _authDeleted: authDeleted,
    from: (t: string) => builder(t),
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === 'erase_account_post') return accountPostFixture(this, rows, args);
      const receipt = authorize(fn, args);
      if (receipt) return receipt;
      ops.push({ table: `rpc:${fn}`, op: "rpc", values: args });
      return { data: fn === 'erase_media_events_for_actor' ? { deleted: 0, more: false } : null, error: null };
    },
    storage: withFolders({
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          ops.push({ table: `storage:${bucket}`, op: "remove", paths });
          storageRemoved.push({ bucket, paths });
          return { data: paths.map((p) => ({ name: p })), error: null };
        },
      }),
    }),
    auth: {
      admin: {
        deleteUser: async (id: string) => { authDeleted.push(id); return { data: {}, error: null }; },
      },
    },
  };
}

const indexOfOp = (c: any, table: string, op: string) =>
  c._ops.findIndex((o: Op) => o.table === table && o.op === op);

const removedPaths = (c: any) => c._storageRemoved.flatMap((r: any) => r.paths);
const removedIn = (c: any, bucket: string) =>
  c._storageRemoved.filter((r: any) => r.bucket === bucket).flatMap((r: any) => r.paths);

const stepOf = (out: any, name: string) => out.steps.find((s: any) => s.step === name);


const publicUrl = (bucket: string, path: string) =>
  `https://abcdefghijklmno.supabase.co/storage/v1/object/public/${bucket}/${path}`;

const IMG = `${USER_ID}/1729700000000.jpg`;
const VID = `${USER_ID}/1729700000001.mov`;

describe("uploadSiblings — the objects one general upload writes", () => {
  it("an image: its .thumb.jpg and .feed.jpg", () => {
    assert.deepEqual(uploadSiblings(IMG, USER_ID), [
      `${USER_ID}/1729700000000.thumb.jpg`,
      `${USER_ID}/1729700000000.feed.jpg`,
    ]);
  });
  it("a video: also its <key>.poster.jpg", () => {
    assert.deepEqual(uploadSiblings(VID, USER_ID), [
      `${USER_ID}/1729700000001.thumb.jpg`,
      `${USER_ID}/1729700000001.feed.jpg`,
      `${VID}.poster.jpg`,
    ]);
  });
  it("nothing for another owner, a client-writable prefix, a derivative, or any other layout", () => {
    for (const p of [
      `${OTHER_ID}/1729700000000.jpg`,
      `memories/${USER_ID}/1729700000000.jpg`,
      `stories/${USER_ID}/1729700000000.jpg`,
      `${USER_ID}/1729700000000.thumb.jpg`,
      `${USER_ID}/1729700000001.mov.poster.jpg`,
      `${USER_ID}/post-id/media-id.jpg`,
      `${USER_ID}/../${OTHER_ID}/1729700000000.jpg`,
      "",
    ]) {
      assert.deepEqual(uploadSiblings(p, USER_ID), [], p);
    }
  });
});

describe("account deletion — posts.media_urls uploads (no post_media row: main before #795)", () => {
  it("collects every owned upload with its siblings, plus media_thumbnail_url, and removes them BEFORE the post rows go", async () => {
    const c = makeClient({
      rows: {
        posts: [
          { id: "p1", media_urls: [`${POST_MEDIA_BUCKET}/${IMG}`], media_thumbnail_url: null },
          {
            id: "p2",
            media_urls: [publicUrl(POST_MEDIA_BUCKET, VID)],
            media_thumbnail_url: `${POST_MEDIA_BUCKET}/${USER_ID}/1729700000001.thumb.jpg`,
          },
        ],
      },
    });

    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    assert.deepEqual(removedIn(c, POST_MEDIA_BUCKET).sort(), [
      IMG,
      `${USER_ID}/1729700000000.feed.jpg`,
      `${USER_ID}/1729700000000.thumb.jpg`,
      VID,
      `${VID}.poster.jpg`,
      `${USER_ID}/1729700000001.feed.jpg`,
      `${USER_ID}/1729700000001.thumb.jpg`,
    ].sort());
    // Three references: two uploads and one client-supplied thumbnail.
    assert.equal(stepOf(out, "collect_post_media_url_paths")?.count, 3);
    // Removed once: the thumbnail is both a sibling and media_thumbnail_url.
    const all = removedIn(c, POST_MEDIA_BUCKET);
    assert.equal(all.length, new Set(all).size, `an object was removed twice: ${JSON.stringify(all)}`);

    const removedAt = indexOfOp(c, `storage:${POST_MEDIA_BUCKET}`, "remove");
    const firstPostWrite = c._ops.findIndex((o: Op) => o.table === "posts" && o.op === "delete");
    assert.ok(removedAt >= 0 && firstPostWrite > removedAt,
      `the bytes must go before the rows (remove@${removedAt}, posts.delete@${firstPostWrite})`);
  });

  it("a TOMBSTONED post's uploads go too: read before tombstone_post blanks media_urls", async () => {
    const c = makeClient({
      rows: {
        posts: [{ id: "p1", media_urls: [`${POST_MEDIA_BUCKET}/${IMG}`] }],
        // Somebody else commented, so the post is tombstoned, not hard-deleted.
        posts_comments: [{ id: "c1", post_id: "p1", user_id: OTHER_ID }],
      },
    });
    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(out.tombstonedCounts.posts, 1, JSON.stringify(out.steps));
    assert.ok(removedIn(c, POST_MEDIA_BUCKET).includes(IMG));
    const readAt = c._ops.findIndex((o: Op) => o.table === "posts" && o.op === "select");
    const tombAt = indexOfOp(c, "rpc:tombstone_post", "rpc");
    assert.ok(readAt >= 0 && tombAt > readAt, `read@${readAt} must precede tombstone_post@${tombAt}`);
  });

  it("never removes another user's object, an external URL or junk — and derives no siblings for them", async () => {
    const c = makeClient({
      rows: {
        posts: [{
          id: "p1",
          media_urls: [
            `${POST_MEDIA_BUCKET}/${OTHER_ID}/1729700000000.jpg`,
            publicUrl(POST_MEDIA_BUCKET, `${OTHER_ID}/1729700000002.mov`),
            "https://images.unsplash.com/photo-1234.jpg",
            `${POST_MEDIA_BUCKET}/../../secrets/x.jpg`,
            "data:image/png;base64,iVBORw0KGgo=",
            42,
            null,
            `${POST_MEDIA_BUCKET}/${IMG}`, // the one legitimate entry: a bad sibling element drops only itself
          ],
          media_thumbnail_url: `${POST_MEDIA_BUCKET}/${OTHER_ID}/1729700000000.thumb.jpg`,
        }],
      },
    });
    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(stepOf(out, "collect_post_media_url_paths")?.ok, true);
    assert.equal(stepOf(out, "collect_post_media_url_paths")?.count, 1);
    for (const p of removedPaths(c)) {
      assert.ok(!p.includes(OTHER_ID), `another user's object reached remove(): ${p}`);
      assert.ok(!p.includes("..") && !p.includes("unsplash") && !p.includes("secrets"), p);
    }
    assert.deepEqual(removedIn(c, POST_MEDIA_BUCKET).sort(), [
      IMG, `${USER_ID}/1729700000000.feed.jpg`, `${USER_ID}/1729700000000.thumb.jpg`,
    ].sort());
  });

  it("an unreadable posts list warns and withholds Auth while posts may remain", async () => {
    const c = makeClient({
      rows: { posts: [{ id: "p1", media_urls: [`${POST_MEDIA_BUCKET}/${IMG}`] }] },
      fail: { "posts.select": "connection reset" },
    });
    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    const s = stepOf(out, "collect_post_media_url_paths");
    assert.ok(s, "the step is recorded even when it fails");
    assert.equal(s.ok, false);
    assert.ok(out.warnings.some((w: string) => w.startsWith("post upload objects may remain in storage")),
      JSON.stringify(out.warnings));
    assert.equal(stepOf(out, 'confirm_file_names').error, 'file_names_unread:post upload');
    assert.equal(stepOf(out, 'tombstone_or_delete_posts'), undefined, 'no post goes while its files are unread');
    assert.equal(out.ok, false);
    assert.deepEqual(c._authDeleted, []);
  });
});

describe("account deletion — post_media rows (the shape after #795)", () => {
  it("derives the upload's siblings from storage_path, which #795's create-path rows do not name", async () => {
    const c = makeClient({
      rows: {
        post_media: [
          // #795 insertUploadRows: storage_path, and the poster only if it existed at create.
          { storage_bucket: POST_MEDIA_BUCKET, storage_path: VID, thumbnail_storage_path: null, feed_storage_path: null },
          { storage_bucket: POST_MEDIA_BUCKET, storage_path: IMG, thumbnail_storage_path: null, feed_storage_path: null },
          // A postcard slot's layout (<uid>/<postId>/<mediaId>.<ext>) is not a general upload: unchanged.
          { storage_bucket: POST_MEDIA_BUCKET, storage_path: `${USER_ID}/post-x/media-y.jpg`, thumbnail_storage_path: null, feed_storage_path: null },
        ],
        // After 3924 media_urls carries external references only.
        posts: [{ id: "p1", media_urls: ["https://example.com/x.jpg"] }],
      },
    });
    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(out.ok, true, JSON.stringify(out.steps));
    assert.deepEqual(removedIn(c, POST_MEDIA_BUCKET).sort(), [
      VID, `${VID}.poster.jpg`, `${USER_ID}/1729700000001.feed.jpg`, `${USER_ID}/1729700000001.thumb.jpg`,
      IMG, `${USER_ID}/1729700000000.feed.jpg`, `${USER_ID}/1729700000000.thumb.jpg`,
      `${USER_ID}/post-x/media-y.jpg`,
    ].sort());
    assert.equal(stepOf(out, "collect_post_media_url_paths")?.count, 0, "an external reference is not ours to delete");
  });

  it("a key named by BOTH a post_media row and media_urls (mid-#795) is removed exactly once", async () => {
    const c = makeClient({
      rows: {
        post_media: [{ storage_bucket: POST_MEDIA_BUCKET, storage_path: IMG, thumbnail_storage_path: null, feed_storage_path: `${USER_ID}/1729700000000.feed.jpg` }],
        posts: [{ id: "p1", media_urls: [`${POST_MEDIA_BUCKET}/${IMG}`] }],
      },
    });
    const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(out.ok, true, JSON.stringify(out.steps));
    const all = removedIn(c, POST_MEDIA_BUCKET);
    assert.deepEqual([...all].sort(), [IMG, `${USER_ID}/1729700000000.feed.jpg`, `${USER_ID}/1729700000000.thumb.jpg`].sort());
    assert.equal(stepOf(out, `delete_storage:${POST_MEDIA_BUCKET}`)?.count, 3);
  });
});

describe("account deletion — whose file a name leads to", () => {
  const THEIRS = `${OTHER_ID}/1729700000000.jpg`;
  const run = async (rows: Record<string, any[]>) => {
    const c = makeClient({ rows });
    return { c, out: await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS) };
  };

  it("keeps a file of somebody else that one of their post_media rows names, and says so", async () => {
    for (const row of [{ storage_path: THEIRS }, { storage_path: IMG, thumbnail_storage_path: `${OTHER_ID}/1729700000000.thumb.jpg` }, { storage_path: IMG, feed_storage_path: `${OTHER_ID}/1729700000000.feed.jpg` }]) {
      const { c, out } = await run({ post_media: [{ storage_bucket: POST_MEDIA_BUCKET, ...row }] });
      assert.equal(out.ok, true, JSON.stringify(out.steps));
      assert.deepEqual(removedPaths(c).filter((p: string) => p.includes(OTHER_ID)), []);
      assert.ok(out.warnings.includes("1 post media name(s) lead to a file of somebody else. Those files were kept"), JSON.stringify(out.warnings));
      assert.equal(stepOf(out, "collect_unclear_paths"), undefined, "nothing of theirs is left behind");
    }
  });

  it("does not remove a file that names nobody, and marks the outcome", async () => {
    for (const path of ["p/1.jpg", `${USER_ID}/../${THEIRS}`]) {
      const { c, out } = await run({ post_media: [{ storage_bucket: POST_MEDIA_BUCKET, storage_path: path }] });
      assert.deepEqual(removedPaths(c), [], path);
      assert.equal(stepOf(out, "collect_unclear_paths").ok, false);
      assert.ok(out.warnings.some((w: string) => /objects may remain in storage/.test(w)));
    }
  });

  const RECORD = "33333333-3333-4333-8333-333333333333", restored = `_recovered/${RECORD}/44444444-4444-4444-8444-444444444444/original.jpg`;
  const naming = (path: string) => ({ post_media: [{ storage_bucket: POST_MEDIA_BUCKET, storage_path: path }] });
  it("says nothing about a restored file that went with its media record", async () => {
    const { c, out } = await run(naming(restored));
    assert.deepEqual([removedPaths(c), out.warnings, stepOf(out, "check_restored_files").ok], [[], [], true]);
  });

  it("marks a path that only looks restored", async () => {
    for (const path of ["_recovered/a/b/original.jpg", `_recovered/${RECORD}/../../${THEIRS}`]) {
      const { c, out } = await run(naming(path));
      assert.deepEqual([removedPaths(c), stepOf(out, "collect_unclear_paths").ok], [[], false], path);
    }
  });

  it("follows every way our own links are written, and never to another person's file", async () => {
    const spellings = (path: string) => [
      `https://x.supabase.co/storage/v1/render/image/public/${POST_MEDIA_BUCKET}/${path}?width=400`,
      `/storage/v1/render/image/authenticated/${POST_MEDIA_BUCKET}/${path}`,
      `https://api.example.test/api/media/file/${POST_MEDIA_BUCKET}/${path}?v=1`,
      `/api/media/file/${POST_MEDIA_BUCKET}/${path}`,
      `/${POST_MEDIA_BUCKET}/${path}`,
    ];
    for (const value of spellings(IMG)) {
      const { c, out } = await run({ posts: [{ id: "p1", media_urls: [value] }] });
      assert.ok(removedIn(c, POST_MEDIA_BUCKET).includes(IMG), value);
      assert.equal(removedIn(c, POST_MEDIA_BUCKET).length, 3, "and its two copies");
      assert.deepEqual(out.warnings, [], value);
    }
    for (const value of spellings(THEIRS)) {
      const { c, out } = await run({ posts: [{ id: "p1", media_urls: [value] }] });
      assert.deepEqual([removedPaths(c), out.warnings], [[], []], value);
    }
  });

  it("removes both readings of an encoded name", async () => {
    const { c } = await run({ posts: [{ id: "p1", media_urls: [publicUrl(POST_MEDIA_BUCKET, `memories/${USER_ID}/my%20photo.jpg`)] }] });
    assert.deepEqual(removedPaths(c).sort(), [`memories/${USER_ID}/my%20photo.jpg`, `memories/${USER_ID}/my photo.jpg`].sort());
    const escape = await run({ posts: [{ id: "p1", media_urls: [publicUrl(POST_MEDIA_BUCKET, `${USER_ID}/%2E%2E/${THEIRS}`)] }] });
    assert.ok(removedPaths(escape.c).every((p: string) => !p.includes("..")), "a name that climbs out once decoded is not followed");
  });

  it("warns about a name that looks like theirs and leads nowhere, and only then", async () => {
    for (const value of [IMG, `/${IMG}`, `https://x.supabase.co/storage/v1/s3/${POST_MEDIA_BUCKET}/${IMG}`, `${POST_MEDIA_BUCKET}/${USER_ID}%2F1.jpg`]) {
      const { c, out } = await run({ posts: [{ id: "p1", media_urls: [value] }] });
      assert.deepEqual(removedPaths(c), [], value);
      assert.equal(stepOf(out, "collect_unclear_paths")?.error, "1 stored file name(s) lead to no object", value);
    }
    for (const value of ["https://images.example/photo.jpg", `https://social.example/u/${USER_ID}`, `${POST_MEDIA_BUCKET}/generated-visuals/event/1/hero.webp`]) {
      const { out } = await run({ posts: [{ id: "p1", media_urls: [value] }] });
      assert.equal(stepOf(out, "collect_unclear_paths"), undefined, value);
    }
  });

  it("finds the original of an upload that is named only by a copy", async () => {
    for (const copy of ["1729700000000.feed.jpg", "1729700000000.thumb.jpg"]) {
      const { c } = await run({ posts: [{ id: "p1", media_urls: [`${POST_MEDIA_BUCKET}/${USER_ID}/${copy}`] }] }), removed = removedIn(c, POST_MEDIA_BUCKET);
      for (const ending of ["jpg", "png", "webp", "heic", "mp4", "mov", "webm", "thumb.jpg", "feed.jpg", "mov.poster.jpg"]) assert.ok(removed.includes(`${USER_ID}/1729700000000.${ending}`), `${copy} leads to .${ending}`);
    }
    const { c } = await run({ posts: [{ id: "p1", media_thumbnail_url: `${POST_MEDIA_BUCKET}/${VID}.poster.jpg` }] });
    assert.deepEqual(removedIn(c, POST_MEDIA_BUCKET).sort(), [VID, `${VID}.poster.jpg`, `${USER_ID}/1729700000001.feed.jpg`, `${USER_ID}/1729700000001.thumb.jpg`].sort());
  });

  it("tries every group of a hundred when one is refused", async () => {
    const paths = Array.from({ length: 250 }, (_, i) => `${USER_ID}/post-x/${i}.jpg`);
    for (const refused of [0, 1, 2]) {
      const c = makeClient({ rows: { post_media: paths.map((storage_path) => ({ storage_bucket: POST_MEDIA_BUCKET, storage_path })) } }), from = c.storage.from;
      let group = 0;
      (c.storage as any).from = (bucket: string) => ({ ...from(bucket), remove: async (names: string[]) => {
        const reply = await from(bucket).remove(names);
        return group++ === refused ? { data: null, error: { message: "refused" } } : reply;
      } });
      const out = await executeAccountDeletion(c, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
      assert.deepEqual(removedPaths(c).sort(), [...paths].sort(), "all three groups were sent");
      assert.deepEqual([stepOf(out, `delete_storage:${POST_MEDIA_BUCKET}`).ok, out.warnings.includes("storage objects in post-media may remain")], [false, true]);
    }
  });
});
