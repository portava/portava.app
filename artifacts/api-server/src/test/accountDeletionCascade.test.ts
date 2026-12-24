import { mediaObjectPurgeFixture, purgePathsFixture } from './helpers/mediaObjectPurgeFixture.js'; import { withFolders } from "./helpers/storageFolders.js";
/**
 * Account deletion cascade + scheduled worker (audit P1 item 7)
 *
 * Under test:
 *   services/accountDeletion/AccountDeletionService.ts  — the cascade
 *   lib/accountDeletionScheduler.ts                     — the due-request worker
 *   routes/profile.ts POST /internal/deletion-requests/execute-due — worker endpoint
 *
 * Run: node --import tsx/esm --test src/test/accountDeletionCascade.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http"; import { migrationContracts } from "../lib/capability/v2MigrationContracts.js"; import { withV2SchemaCapability } from "../lib/capability/v2SchemaCapability.js"; import { erasureHoldRefusal } from "../services/accountDeletion/erasureHolds.js";
import express from "express";
import {
  executeAccountDeletion,
  storagePathFromPublicUrl,
  PROFILE_MEDIA_BUCKET,
} from "../services/accountDeletion/AccountDeletionService.js";
import { processDueDeletions } from "../lib/accountDeletionScheduler.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import profileRouter from "../routes/profile.js";
import { removeClaimedAssetFixture, accountMediaFixture, accountId, otherId, source, translation } from "./helpers/accountMediaDeletionFixture.js";

import { accountPostFixture, accountDeletionAuthorizationFixture, PERMANENT_DELETION_TEST_OPTIONS } from "./helpers/accountDeletionAuthorizationFixture.js"; import { OBJECT_MISSING, storedKey } from "./helpers/storageAddress.js";

const USER_ID = "11111111-1111-1111-1111-111111111111";

// ── Fake supabase client ──────────────────────────────────────────────────────

interface Op { table: string; op: string; filters: any[]; values?: any }

function makeClient(opts: {
  rows?: Record<string, any[]>;
  /** table -> error message, injected on the given op */
  fail?: Record<string, string>;
  authDeleteError?: string;
  storageError?: string;
  /** RPC function name to fail, e.g. "erase_memory_for_user" (fatal step). */
  rpcError?: string; rpcRefusal?: { fn: string; code: string; message: string };
} = {}) {
  // A post by default. Since owner ruling 4 (2026-08-23) the worker SELECTS the
  // user's posts and decides per post — tombstone if others have contributed,
  // delete otherwise — so a fixture with no posts exercises neither branch.
  const rows: Record<string, any[]> = { posts: [{ id: "post-1" }], ...structuredClone(opts.rows ?? {}) };
  const purge = mediaObjectPurgeFixture(id => rows.media_assets?.find(row => row.id === id), rows.media_asset_lifecycle_events ??= [], () => 3);
  const objects = new Set((rows.media_assets ?? []).flatMap(row => [row.storage_path,row.thumbnail_path].filter(Boolean).map(path => `${row.storage_bucket}/${path}`)));
  const authorization = accountDeletionAuthorizationFixture(rows, USER_ID);
  const fail = opts.fail ?? {};
  const ops: Op[] = [];
  const storageRemoved: Array<{ bucket: string; paths: string[] }> = [];
  const authDeleted: string[] = [];

  function builder(table: string) {
    const q: any = {
      _op: "select",
      _filters: [] as any[],
      _values: undefined as any,
      _single: false,
      select() { return q; },
      delete() { q._op = "delete"; return q; },
      update(v: any) { q._op = "update"; q._values = v; return q; },
      upsert(v: any) { q._op = "upsert"; q._values = v; return q; },
      insert(v: any) { q._op = "insert"; q._values = v; return q; },
      eq(c: string, v: any) { q._filters.push(["eq", c, v]); return q; },
      is(column: string, value: unknown) { q._filters.push(["is", column, value]); return q; },
      gt(column: string, value: unknown) { q._filters.push(["gt", column, value]); return q; },
      // neq/not exist because the ruling-4 third-party check chains them
      // (`.not("user_id","is",null).neq("user_id", userId)`). Without them the
      // builder throws and the whole posts step fails — which is how these four
      // tests started failing, not because the behaviour was wrong.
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
      then(resolve: any, reject: any) { return q._run().then(resolve, reject); },
      _run() {
        ops.push({ table, op: q._op, filters: q._filters, values: q._values });
        const key = `${table}.${q._op}`;
        if (fail[key] || fail[table]) {
          return Promise.resolve({ data: null, error: { message: fail[key] ?? fail[table] } });
        }
        let data: any = rows[table] ?? [];
        if (["media_assets", "feature_flags", "user_deletion_requests", "map_personal_protected_places", "map_navigation_contributions"].includes(table)) {
          data = data.filter((row: Record<string, any>) => q._filters.every(([operator, column, value]: [string, string, any]) => {
            if (operator === "eq" || operator === "is") return row[column] === value;
            if (operator === "gt") return row[column] > value;
            if (operator === "lte") return row[column] <= value;
            if (operator === "in") return value.includes(row[column]);
            if (operator === "or") return column.split(",").some(part => {
              const [field, comparison, expected] = part.split(".");
              return comparison === "eq" && row[field!] === expected;
            });
            throw new Error(`Unsupported scoped fixture filter: ${operator}`);
          }));
          if (table === "media_assets") data = [...data].sort((left, right) => left.id.localeCompare(right.id));
          if (q._limit) data = data.slice(0, q._limit);
          if (q._op === "update") for (const row of data) {
            Object.assign(row, q._values);
            if (table === "media_assets") row.version += 3;
          }
          if (q._op === "delete") rows[table] = (rows[table] ?? []).filter(row => !data.includes(row));
          if (q._single && data.length > 1) return Promise.resolve({ data: null, error: { message: "Multiple rows" } });
          data = structuredClone(data);
        }
        if (q._limit) data = data.slice(0, q._limit);
        if (q._single) data = data.length > 0 ? data[0] : null;
        return Promise.resolve({ data, error: null });
      },
    };
    return q;
  }

  return {
    _ops: ops,
    _rows: rows,
    _storageRemoved: storageRemoved,
    _authDeleted: authDeleted,
    from: (t: string) => builder(t),
    /**
     * RPC steps of the cascade (SECURITY DEFINER erasures that cannot be
     * expressed as a PostgREST .delete()):
     *   erase_intel_for_actor   — IG-02 append-only contributions
     *   erase_memory_for_user   — derived memory (2190)
     *
     * This mock previously had no `rpc`, so BOTH steps failed with
     * "sc.rpc is not a function". That went unnoticed because
     * erase_intel_contributions is non-fatal — it recorded a warning and the run
     * continued, so the suite stayed green while the step never actually ran.
     * erase_derived_memory is FATAL by design (leaving derived personal memory
     * behind after a deletion request is a privacy failure), which surfaced the
     * gap. Recorded in `ops` so tests can assert these steps were reached.
     */
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === 'erase_account_post') return accountPostFixture(this, rows, args);
      ops.push({ table: `rpc:${fn}`, op: "rpc", args } as never); if (opts.rpcRefusal?.fn === fn) return { data: null, error: opts.rpcRefusal };
      const failing = opts.rpcError && opts.rpcError === fn;
      if (!failing && fn === 'postcard_canonical_lifecycle_ready') return {data:true,error:null};
      if (!failing && fn === 'remove_account_media_asset') return removeClaimedAssetFixture(builder, args);
      if (!failing && fn === 'advance_media_object_purge') return purge(args); if (!failing && fn === 'media_permanent_purge_paths') return purgePathsFixture(rows.media_assets, args);
      if (!failing && fn === 'settle_account_auth_deletion' && !authDeleted.includes(USER_ID)) return {data:{ok:false,error:'auth_deletion_unsettled'},error:null};
      if (!failing) { const receipt = authorization(fn, args); if (receipt) return receipt; }
      return failing ? { data: null, error: { message: opts.rpcError } } : { data: fn === 'erase_media_events_for_actor' ? { deleted: 0, more: false } : null, error: null };
    },
    storage: withFolders({
      getBucket: async (id: string) => ({ data: { id, public: false }, error: null }),
      from: (bucket: string) => ({
        info: async (given: string) => { const path = storedKey(given); return objects.has(`${bucket}/${path}`) ? {data:{id:USER_ID,version:'synthetic',bucketId:bucket,name:path,size:128},error:null} : {data:null,error:OBJECT_MISSING}; },
        remove: async (paths: string[]) => {
          if (opts.storageError) return { data: null, error: { message: opts.storageError } };
          storageRemoved.push({ bucket, paths });
          for(const path of paths)objects.delete(`${bucket}/${path}`);
          return { data: paths.map((p) => ({ name: p })), error: null };
        },
      }),
    }, () => objects),
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          if (opts.authDeleteError) return { data: null, error: { message: opts.authDeleteError } };
          authDeleted.push(id);
          return { data: {}, error: null };
        },
      },
    },
  };
}

const opFor = (c: any, table: string, op: string) =>
  c._ops.find((o: Op) => o.table === table && o.op === op);

describe("media event erasure boundary", () => {
  it("confirms event erasure before canonical content reads and records its deletion receipt", async () => {
    const client = makeClient();
    const outcome = await executeAccountDeletion(client, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(outcome.ok, true, JSON.stringify(outcome.steps));
    assert.equal(client._ops[0]?.table, "rpc:account_deletion_terminal_ready");
    const { before, after } = aroundClaim(client); assert.ok(before.length > 0 && before.every(asksOnly), "only reads precede the claim");
    const erased = after.findIndex(op => op.table === "rpc:erase_media_events_for_actor"); assert.ok(after[0]?.table === "user_deletion_requests" && erased > 0 && after.slice(0, erased).every(asksOnly), "only the receipt and the holds are read before events are erased");
    assert.deepEqual(outcome.steps.slice(0, 3).map(step => step.step), ["check_erasure_holds", "close_account", "erase_account_media_events"]);
    assert.equal(outcome.deletedCounts.media_events, 0);
    assert.ok(opFor(client, "media_assets", "select"));
    assert.equal(client._rows.user_deletion_requests[0].deleted_counts.media_events, 0);
  });
  it("content-only deletion does not permanently fence an active account's telemetry", async () => {
    const client = makeClient();
    await executeAccountDeletion(client, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS, contentOnly: true });
    assert.equal(client._ops.some(op => op.table === "rpc:erase_media_events_for_actor"), false);
  });
});

describe("private map controls account erasure", () => {
  it("erases only the deleting owner's protections and navigation despite the profile tombstone", async () => {
    const other = "22222222-2222-2222-2222-222222222222";
    const client = makeClient({ rows: {
      map_personal_protected_places: [{ owner_user_id: USER_ID }, { owner_user_id: other }],
      map_navigation_contributions: [{ user_id: USER_ID }, { user_id: other }],
    } });
    const outcome = await executeAccountDeletion(client, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(outcome.ok, true, JSON.stringify(outcome.steps));
    assert.deepEqual(client._rows.map_personal_protected_places, [{ owner_user_id: other }]);
    assert.deepEqual(client._rows.map_navigation_contributions, [{ user_id: other }]);
    assert.ok(opFor(client, "profiles", "update"), "normal account tombstoning still runs");
  });

  for (const table of ["map_personal_protected_places", "map_navigation_contributions"]) {
    it(`keeps deletion pending when ${table} cannot be erased`, async () => {
      const client = makeClient({ fail: { [`${table}.delete`]: "unavailable" } });
      const outcome = await executeAccountDeletion(client, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
      assert.equal(outcome.ok, false);
      assert.equal(outcome.steps.find(step => step.step === "erase_private_map_controls")?.ok, false);
      assert.equal(opFor(client, "profiles", "update"), undefined);
      assert.deepEqual(client._authDeleted, []);
    });
  }
});

describe("account Media fixture integration — truthful retained-source contract", () => {
  it("preserves exact original and thumbnail cleanup with full source rows and returned versions", async () => {
    const original = source(USER_ID, USER_ID);
    const client = makeClient({ rows: { media_assets: [original], user_deletion_requests: [{ user_id: USER_ID, status: "pending" }] } });
    const outcome = await executeAccountDeletion(client, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(outcome.ok, true, JSON.stringify(outcome.steps));
    assert.deepEqual(client._storageRemoved.flatMap(entry => entry.paths).sort(), [original.storage_path, original.thumbnail_path].sort());
    assert.deepEqual(client._rows.media_assets, []);
    assert.equal(client._rows.user_deletion_requests![0].status, "completed");
    assert.equal(client._rows.user_deletion_requests![0].user_id, null);
    assert.deepEqual(client._authDeleted, [USER_ID]);
    const deletion: Op = opFor(client, "media_assets", "delete")!;
    assert.ok(deletion.filters.some(filter => filter[0] === "eq" && filter[1] === "version" && filter[2] === 10));
    assert.ok(deletion.filters.some(filter => filter[0] === "eq" && filter[1] === "purge_status" && filter[2] === "completed"));
  });

  it("withdraws an uploader-associated source but preserves its canonical owner and retry identity while a dispatched receipt survives", async () => {
    const fixture = accountMediaFixture({ media_assets: [source(otherId, accountId)], media_caption_translation_artifacts: [translation("dispatched", otherId)] });
    const outcome = await executeAccountDeletion(fixture.client, accountId, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(outcome.ok, false);
    assert.equal(fixture.rows.media_assets!.length, 1);
    assert.equal(fixture.rows.media_assets![0].owner_user_id, otherId);
    assert.equal(fixture.rows.media_assets![0].uploader_user_id, accountId);
    assert.equal(fixture.rows.media_assets![0].version, 7);
    assert.equal(fixture.rows.media_assets![0].moderation_status, "owner_deleted");
    assert.ok(fixture.rows.media_assets![0].deleted_at);
    assert.equal(fixture.rows.media_caption_translation_artifacts![0].write_state, "dispatched");
    assert.equal(fixture.rows.user_deletion_requests![0].status, "failed");
    assert.equal(fixture.rows.user_deletion_requests![0].user_id, accountId);
    assert.equal(fixture.rows.profiles![0].account_status, "deactivated");
    assert.deepEqual(fixture.authDeleted, []);
    assert.equal(fixture.operations.filter(operation => operation.action === "remove").length, 0);
    assert.equal(fixture.operations.filter(operation => operation.table === "media_assets" && operation.action === "delete").length, 0);
    assert.ok(fixture.operations.some(operation => operation.table === "media_caption_translation_revoke" && operation.values?.p_owner_id === otherId));
    assert.ok(fixture.rows.feature_flags!.every(row => row.enabled === false));
  });

  it("models zero-row conditional RETURNING and flag equality rather than manufacturing successful effects", async () => {
    const original = source(USER_ID, null);
    const client = makeClient({ rows: { media_assets: [original], feature_flags: [{ flag: "account_deletion_worker_enabled", enabled: true }] } });
    const absent = await client.from("feature_flags").select("flag").eq("flag", "media_caption_translation_enabled").maybeSingle();
    assert.equal(absent.data, null);
    const missed = await client.from("media_assets").update({ purge_status: "pending" }).eq("id", original.id).eq("version", 3).select("*");
    assert.deepEqual(missed.data, []);
    assert.equal(client._rows.media_assets![0].version, 4);
    const changed = await client.from("media_assets").update({ purge_status: "pending" }).eq("id", original.id).eq("version", 4).is("uploader_user_id", null).select("*");
    assert.equal(changed.data.length, 1);
    assert.equal(changed.data[0].version, 7);
    const missedDelete = await client.from("media_assets").delete().eq("id", original.id).eq("version", 4).select("*");
    assert.deepEqual(missedDelete.data, []);
    assert.equal(client._rows.media_assets!.length, 1);
    const deleted = await client.from("media_assets").delete().eq("id", original.id).eq("version", 7).select("*");
    assert.deepEqual(deleted.data, changed.data);
    assert.deepEqual(client._rows.media_assets, []);
    assert.equal(changed.data[0].purge_status, "pending");
  });
});

// ── storagePathFromPublicUrl ─────────────────────────────────────────────────

describe("storagePathFromPublicUrl", () => {
  it("extracts the object path for the bucket", () => {
    const url = `https://x.supabase.co/storage/v1/object/public/${PROFILE_MEDIA_BUCKET}/u/1/avatar.jpg`;
    assert.equal(storagePathFromPublicUrl(url, PROFILE_MEDIA_BUCKET), "u/1/avatar.jpg");
  });

  it("returns null for a URL from a different bucket, and for null", () => {
    const url = "https://x.supabase.co/storage/v1/object/public/other-bucket/a.jpg";
    assert.equal(storagePathFromPublicUrl(url, PROFILE_MEDIA_BUCKET), null);
    assert.equal(storagePathFromPublicUrl(null, PROFILE_MEDIA_BUCKET), null);
  });
});

// ── The cascade ──────────────────────────────────────────────────────────────

describe("executeAccountDeletion — full cascade", () => {
  it("deletes content, storage, verification rows, and the auth user", async () => {
    const c = makeClient({
      rows: {
        post_media: [
          { storage_bucket: "post-media", storage_path: `${USER_ID}/p/1.jpg`, thumbnail_storage_path: `${USER_ID}/p/1_t.jpg` },
        ],
        media_assets: [{ id: "33333333-3333-4333-8333-333333333333", owner_user_id: USER_ID, uploader_user_id: null,
          version: 4, media_type: "image", size_bytes: 128, deleted_at: null, updated_at: "2026-10-16T00:00:00.000Z",
          moderation_status: "approved", processing_status: "ready", purge_status: "not_requested",
          storage_bucket: "post-media", storage_path: `${USER_ID}/m/2.jpg`, thumbnail_path: null }],
        profiles: [{
          avatar_url: `https://x/storage/v1/object/public/${PROFILE_MEDIA_BUCKET}/avatars/${USER_ID}/av.jpg`,
          cover_photo_url: null,
        }],
      },
    });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.equal(out.ok, true, JSON.stringify(out.steps));

    // Content rows deleted, each scoped to this user.
    // Ruling 4: no third-party comments on post-1, so it is hard-deleted — but
    // per post id, not by a blanket sweep on author_id. The sweep is what used to
    // take other people's comments with it.
    assert.ok(opFor(c, "posts", "delete"), "posts deleted");
    assert.deepEqual(opFor(c, "posts", "delete")!.filters, [["eq", "id", "post-1"]]);
    assert.equal(out.deletedCounts.posts, 1);
    assert.equal(out.tombstonedCounts.posts, 0);
    assert.ok(opFor(c, "messages", "delete"), "message ciphertext deleted");
    assert.deepEqual(opFor(c, "messages", "delete")!.filters, [["eq", "sender_id", USER_ID]]);
    assert.ok(opFor(c, "identity_verifications", "delete"), "verification rows deleted");
    assert.ok(opFor(c, "media_assets", "delete"), "media_assets deleted");

    // Storage objects removed, including thumbnails and the profile avatar.
    const removed = c._storageRemoved.flatMap((r) => r.paths);
    assert.ok(removed.includes(`${USER_ID}/p/1.jpg`));
    assert.ok(removed.includes(`${USER_ID}/p/1_t.jpg`));
    assert.ok(removed.includes(`${USER_ID}/m/2.jpg`));
    assert.ok(removed.includes(`avatars/${USER_ID}/av.jpg`));

    // Auth user removed — this is what drops the email address.
    assert.deepEqual(c._authDeleted, [USER_ID]);

    // Profile anonymised into a tombstone rather than deleted.
    const upd = opFor(c, "profiles", "update")!;
    assert.equal(upd.values.display_name, "Deleted User");
    assert.equal(upd.values.account_status, "deleted");
    assert.equal(upd.values.username, null);
    assert.equal(upd.values.full_name, null);

    // Request closed out.
    assert.equal(c._rows.user_deletion_requests[0].status, "completed");
    assert.ok(opFor(c, "rpc:settle_account_auth_deletion", "rpc"));
  });

  it("collects storage paths BEFORE deleting the rows that hold them", async () => {
    const c = makeClient({
      rows: { post_media: [{ storage_bucket: "post-media", storage_path: `${USER_ID}/p/1.jpg` }] },
    });
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    const idxCollect = c._ops.findIndex((o: Op) => o.table === "post_media" && o.op === "select");
    const idxDelete = c._ops.findIndex((o: Op) => o.table === "posts" && o.op === "delete");
    assert.ok(idxCollect >= 0 && idxDelete >= 0);
    assert.ok(idxCollect < idxDelete, "must read post_media paths before posts cascade removes them");
    // The step was renamed when the tombstone branch was added; the ordering
    // guarantee it protects is unchanged.
    assert.ok(out.steps.some((st) => st.step === "tombstone_or_delete_posts"),
      "the posts step should be the tombstone-or-delete one");
  });

  it("aborts before touching the auth user when profile anonymisation fails", async () => {
    const c = makeClient({ fail: { "profiles.update": "permission denied" } });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.equal(out.ok, false);
    assert.deepEqual(c._authDeleted, [], "must not delete the auth user if the tombstone failed");
    assert.equal(opFor(c, "user_deletion_requests", "update"), undefined, "request stays pending for retry");
    assert.ok(out.steps.some((s) => s.step === "anonymise_profile" && !s.ok));
  });

  it("returns not-ok and holds the executing request when the Auth result is unconfirmed", async () => {
    const c = makeClient({ authDeleteError: "user not found" });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    // Presence does not prove the dispatched operation has terminated. Hold
    // the existing claim; only authoritative absence can settle completion.
    assert.equal(out.ok, false, "auth-user failure must fail the outcome");
    assert.ok(
      out.warnings.some((w) => w.includes("outcome is unconfirmed")),
      "uncertain outcome must be surfaced: " + JSON.stringify(out.warnings),
    );
    assert.equal(
      opFor(c, "user_deletion_requests", "update"),
      undefined,
      "request must NOT be marked completed while the auth user survives",
    );
    assert.ok(out.steps.some((s) => s.step === "auth_delete_user" && !s.ok));
  });

  it("does not abort the run when Storage is unavailable", async () => {
    const c = makeClient({
      rows: { post_media: [{ storage_bucket: "post-media", storage_path: `${USER_ID}/p/1.jpg` }] },
      storageError: "bucket unavailable",
    });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.equal(out.ok, true);
    assert.ok(out.warnings.some((w) => w.includes("storage objects")));
    assert.ok(opFor(c, "posts", "delete"), "content deletion proceeds regardless");
    assert.deepEqual(c._authDeleted, [USER_ID]);
  });

  it("purges derived memory explicitly — not via a foreign-key cascade", async () => {
    // Production's public.profiles has NO foreign key to auth.users, and this
    // service keeps an ANONYMISED TOMBSTONE profile rather than deleting the row,
    // so a profiles-keyed cascade can never fire there. Migration 2187 assumed it
    // would; 2190 replaced that with this explicit step. Assert the step runs.
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.equal(out.ok, true);
    const step = out.steps.find((s) => s.step === "erase_derived_memory");
    assert.ok(step, "the cascade must include an explicit derived-memory purge");
    assert.equal(step!.ok, true);
    assert.ok(
      (c._ops as any[]).some((o) => o.table === "rpc:erase_memory_for_user"),
      "erase_memory_for_user must actually be invoked",
    );
  });

  it("erases the IG-02 contribution consent row — its profiles cascade never fires under the tombstone", async () => {
    // intel_contribution_consent (migration 2172) FKs profiles(id) ON DELETE
    // CASCADE, but the tombstone profile means that cascade never fires, so the
    // consent row (user_id + version + timestamps) would survive deletion as
    // orphaned personal data. It is not append-only, so it is cleared with a
    // direct scoped delete (not the erasure RPC), keyed by user_id.
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    const del = opFor(c, "intel_contribution_consent", "delete");
    assert.ok(del, "the cascade must delete the intel contribution consent row");
    assert.deepEqual(del!.filters, [["eq", "user_id", USER_ID]],
      "consent must be deleted scoped to this user by its user_id primary key");
    assert.ok(out.steps.some((s) => s.step === "delete_intel_consent" && s.ok),
      "the delete_intel_consent step must run and succeed");
  });

  it("erases the IG-10 reward-ledger rows — its profiles cascade never fires under the tombstone", async () => {
    // intel_reward_ledger (migration 2170) FKs profiles(id) ON DELETE CASCADE via
    // actor_id, but the tombstone profile means that cascade never fires, so the
    // contributor's earning rows (actor_id + qiu + earned_units + source +
    // timestamps) would survive deletion as orphaned personal data — while every
    // observation that earned them was erased by erase_intel_for_actor. The ledger
    // is append-only by GRANT (no DELETE-blocking trigger), so it is cleared with a
    // direct scoped delete keyed by actor_id (migration 2204 grants the DELETE).
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    const del = opFor(c, "intel_reward_ledger", "delete");
    assert.ok(del, "the cascade must delete the intel reward-ledger rows");
    assert.deepEqual(del!.filters, [["eq", "actor_id", USER_ID]],
      "reward-ledger rows must be deleted scoped to this user by actor_id");
    assert.ok(out.steps.some((s) => s.step === "delete_intel_reward_ledger" && s.ok),
      "the delete_intel_reward_ledger step must run and succeed");
  });

  it("erases the Passport/Wall owner-scoped rows — their profiles cascade never fires under the tombstone", async () => {
    // availability_windows (2260), passport_travel_dna_prefs (2261) and
    // wall_session_intents (2271) are each user_id-keyed with ON DELETE CASCADE to
    // profiles, but the tombstone profile means that cascade never fires — so the
    // rows (open-to-plans windows, Travel-DNA Show/Hide/Not-Me prefs, and the typed
    // Wall session intent whose raw_text echoes typed input) would survive deletion
    // as orphaned personal data. None is append-only, so each is cleared with a
    // direct scoped delete keyed by user_id.
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    for (const [table, step] of [
      ["availability_windows", "delete_availability_windows"],
      ["passport_travel_dna_prefs", "delete_travel_dna_prefs"],
      ["wall_session_intents", "delete_wall_session_intent"],
      ["event_passport_shares", "delete_event_passport_shares"],
    ] as const) {
      const del = opFor(c, table, "delete");
      assert.ok(del, `the cascade must delete ${table}`);
      assert.deepEqual(del!.filters, [["eq", "user_id", USER_ID]],
        `${table} must be deleted scoped to this user by user_id`);
      assert.ok(out.steps.some((s) => s.step === step && s.ok),
        `the ${step} step must run and succeed`);
    }
  });

  it("ABORTS the deletion when the memory purge fails — never silently leaves memory behind", async () => {
    // The privacy guarantee: a deletion request that cannot purge derived memory
    // must fail loudly and stay retryable, rather than reporting success with the
    // user's remembered places, people and inferred preferences still stored.
    const c = makeClient({ rpcError: "erase_memory_for_user" });
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.equal(out.ok, false, "a failed memory purge must fail the run");
    const step = out.steps.find((s) => s.step === "erase_derived_memory");
    assert.ok(step && step.ok === false, "the failing step must be recorded");
    assert.deepEqual(c._authDeleted, [], "the auth user must NOT be deleted after a failed purge");
    assert.ok(
      out.warnings.some((w) => w.toLowerCase().includes("memory")),
      "the caller must be told memory may remain",
    );
  });

  it("contentOnly leaves the tombstone and the auth user alone", async () => {
    const c = makeClient();
    await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS, contentOnly: true });

    assert.ok(opFor(c, "posts", "delete"));
    assert.equal(opFor(c, "profiles", "update"), undefined);
    assert.deepEqual(c._authDeleted, []);
  });

  it("contentOnly keeps no record of the identity vendor, so it asks for a redaction by hand", async () => {
    const c = makeClient({ rows: { identity_verifications: [{ id: "v", user_id: USER_ID, provider: "stripe", provider_session_id: "vs_synthetic", provider_verification_ref: null }] } });
    const { warnings } = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS, contentOnly: true });
    assert.ok(warnings.some((text) => text.includes("redact by hand: vs_synthetic")), JSON.stringify(warnings));
    assert.deepEqual(opFor(c, "identity_verifications", "delete")!.filters, [["eq", "user_id", USER_ID]]);
  });
});

// ── Memory UGC + media (audit MEM·H2) ────────────────────────────────────────
// Trip "Memories" and their photos survived deletion: DELETE /memories/:id is a
// soft-delete, no cascade step touched them, and the media stayed publicly
// served under the "Deleted User" tombstone. These assert the media is
// collected then removed and every memory row scope is cleared.

describe("executeAccountDeletion — memory UGC (MEM·H2)", () => {
  const OWN = `https://x/storage/v1/object/public/post-media/memories/${USER_ID}/a.jpg`;
  const FOREIGN =
    "https://x/storage/v1/object/public/post-media/memories/22222222-2222-2222-2222-222222222222/evil.jpg";

  it("collects item media, then deletes items/tags/likes/saves and the memories", async () => {
    const c = makeClient({
      rows: {
        memories: [{ id: "mem-1" }, { id: "mem-2" }],
        memory_items: [{ media_url: OWN }],
      },
    });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    // The item's media object was removed from the post-media bucket.
    const removed = c._storageRemoved.flatMap((r) => r.paths);
    assert.ok(removed.includes(`memories/${USER_ID}/a.jpg`), "memory media object removed");

    // Owned children deleted by the collected memory ids (first memory_tags op
    // is the owned one, keyed by memory_id).
    assert.deepEqual(opFor(c, "memory_items", "delete")!.filters, [["in", "memory_id", ["mem-1", "mem-2"]]]);
    assert.deepEqual(opFor(c, "memory_tags", "delete")!.filters, [["in", "memory_id", ["mem-1", "mem-2"]]]);

    // The memories themselves, by owner_id and with NO state filter so
    // soft-deleted (state='deleted') rows are swept too.
    assert.deepEqual(opFor(c, "memories", "delete")!.filters, [["eq", "owner_id", USER_ID]]);

    // Collection ran before the rows were deleted.
    const idxCollect = c._ops.findIndex((o: Op) => o.table === "memory_items" && o.op === "select");
    const idxDelete = c._ops.findIndex((o: Op) => o.table === "memory_items" && o.op === "delete");
    assert.ok(idxCollect >= 0 && idxDelete >= 0 && idxCollect < idxDelete,
      "must read item media before deleting the items");
  });

  it("also clears the footprint the user left on OTHER people's memories", async () => {
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    const likeOps = c._ops.filter((o: Op) => o.table === "memory_likes" && o.op === "delete");
    assert.ok(likeOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "user_id" && f[2] === USER_ID)),
      "memory_likes the user made elsewhere are deleted by user_id");
    const saveOps = c._ops.filter((o: Op) => o.table === "memory_saves" && o.op === "delete");
    assert.ok(saveOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "user_id" && f[2] === USER_ID)),
      "memory_saves the user made elsewhere are deleted by user_id");
    const tagOps = c._ops.filter((o: Op) => o.table === "memory_tags" && o.op === "delete");
    assert.ok(tagOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "tagged_user_id" && f[2] === USER_ID)),
      "tags OF the user on other people's memories are deleted by tagged_user_id");
  });

  it("never removes storage objects outside the user's own memories/{userId}/ prefix", async () => {
    // media_url is client-supplied, so an item could point at another user's
    // object. Account deletion must not become a lever to delete it.
    const c = makeClient({
      rows: {
        memories: [{ id: "mem-1" }],
        memory_items: [{ media_url: OWN }, { media_url: FOREIGN }],
      },
    });
    await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    const removed = c._storageRemoved.flatMap((r) => r.paths);
    assert.ok(removed.includes(`memories/${USER_ID}/a.jpg`), "the user's own object is removed");
    assert.ok(!removed.some((p) => p.includes("evil")),
      "an item pointed at another user's object is NOT removed");
  });

  it("skips the owned-children sweep when the user has no memories", async () => {
    const c = makeClient(); // no memory fixtures → memories select returns []
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));
    assert.equal(opFor(c, "memory_items", "delete"), undefined,
      "no owned-child sweep without any memory ids");
    assert.ok(opFor(c, "memories", "delete"), "still sweeps memories by owner_id");
  });
});

// ── Merged legacy cascade steps (old services/accountDeletion.ts union) ──────

describe("executeAccountDeletion — merged legacy cascade steps", () => {
  it("clears stories, reviews, gems, saves, follows, notifications and search history", async () => {
    const c = makeClient();

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    // Stories + engagement rows, scoped to the right column each time.
    assert.deepEqual(opFor(c, "story_reactions", "delete")!.filters, [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "story_replies", "delete")!.filters,   [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "story_views", "delete")!.filters,     [["eq", "viewer_id", USER_ID]]);
    assert.deepEqual(opFor(c, "stories", "delete")!.filters,         [["eq", "owner_id", USER_ID]]);

    // The user's own interactions on other users' posts.
    const comments = (c._ops as any[]).find(op => op.table === "rpc:erase_account_post_comments");
    assert.equal(comments.args.p_actor, USER_ID);
    assert.equal(comments.args.p_content_only, false);
    assert.equal(comments.args.p_token, (aroundClaim(c).claim as any).args.p_token);
    assert.equal(opFor(c, "posts_comments", "delete"), undefined, "no direct cascading parent delete");
    for (const t of ["post_reactions", "post_shares", "post_saves", "posts_likes", "comment_likes"]) {
      assert.deepEqual(opFor(c, t, "delete")!.filters, [["eq", "user_id", USER_ID]], `${t} scoped to user`);
    }

    // Reviews + hidden gems (saves and authored submissions).
    assert.deepEqual(opFor(c, "reviews", "delete")!.filters,          [["eq", "reviewer_id", USER_ID]]);
    assert.deepEqual(opFor(c, "hidden_gem_saves", "delete")!.filters, [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "hidden_gems", "delete")!.filters,      [["eq", "submitted_by", USER_ID]]);

    // Saved items.
    assert.deepEqual(opFor(c, "saved_places", "delete")!.filters,    [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "user_saves", "delete")!.filters,      [["eq", "saver_id", USER_ID]]);
    assert.deepEqual(opFor(c, "wishlist_places", "delete")!.filters, [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "event_saves", "delete")!.filters,     [["eq", "user_id", USER_ID]]);

    // Follow graph, both directions.
    const followOps = c._ops.filter((o: Op) => o.table === "user_follows" && o.op === "delete");
    assert.equal(followOps.length, 2, "user_follows deleted in both directions");
    assert.ok(followOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "follower_id" && f[2] === USER_ID)));
    assert.ok(followOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "following_id" && f[2] === USER_ID)));

    // Notifications: received AND acting, plus push-device rows + history.
    const notifOps = c._ops.filter((o: Op) => o.table === "notifications" && o.op === "delete");
    assert.equal(notifOps.length, 4, "notifications deleted by user_id and actor_id, and by actor_id twice more at the end");
    assert.ok(notifOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "user_id" && f[2] === USER_ID)));
    assert.ok(notifOps.some((o: Op) => o.filters.some((f: any[]) => f[1] === "actor_id" && f[2] === USER_ID)));
    assert.deepEqual(opFor(c, "notification_devices", "delete")!.filters, [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "search_history", "delete")!.filters,       [["eq", "user_id", USER_ID]]);
  });

  it("clears compass personal content, a projection source, and gem-visit coordinates (audit MEM·H1/C1, TRAIL·F3)", async () => {
    const c = makeClient();
    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));
    // Gem-visit check-ins carry raw lat/lng and survived deletion (TRAIL·F3).
    assert.deepEqual(opFor(c, "hidden_gem_visits", "delete")!.filters, [["eq", "user_id", USER_ID]]);
    // The most literally personal Compass text survived deletion (MEM·H1).
    assert.deepEqual(opFor(c, "compass_memories", "delete")!.filters,       [["eq", "user_id", USER_ID]]);
    assert.deepEqual(opFor(c, "compass_conversations", "delete")!.filters,  [["eq", "user_id", USER_ID]]);
    // A source the memory projector would otherwise re-enumerate from (MEM·C1).
    assert.deepEqual(opFor(c, "compass_user_preferences", "delete")!.filters, [["eq", "user_id", USER_ID]]);
  });

  it("deletes key_packages by device_id BEFORE deleting the devices rows", async () => {
    const c = makeClient({ rows: { devices: [{ id: "dev-1" }, { id: "dev-2" }] } });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });
    assert.equal(out.ok, true, JSON.stringify(out.steps));

    const kp = opFor(c, "key_packages", "delete")!;
    assert.deepEqual(kp.filters, [["in", "device_id", ["dev-1", "dev-2"]]]);

    const idxKp = c._ops.findIndex((o: Op) => o.table === "key_packages" && o.op === "delete");
    const idxDev = c._ops.findIndex((o: Op) => o.table === "devices" && o.op === "delete");
    assert.ok(idxKp >= 0 && idxDev >= 0);
    assert.ok(idxKp < idxDev, "key_packages (FK on devices) must be cleared before devices");
  });

  it("one failing content table records its step but never aborts the rest", async () => {
    const c = makeClient({ fail: { "reviews.delete": "permission denied" } });

    const out = await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS });

    assert.ok(out.steps.some((s) => s.step === "delete_reviews" && !s.ok));
    assert.ok(out.warnings.some((w) => w.includes("reviews")));
    // Everything after reviews still ran, up to and including the auth user.
    assert.ok(opFor(c, "search_history", "delete"), "later steps still execute");
    assert.deepEqual(c._authDeleted, [USER_ID]);
    assert.equal(c._rows.user_deletion_requests[0].status, "completed");
  });

  it("contentOnly also runs the merged content steps", async () => {
    const c = makeClient();
    await executeAccountDeletion(c, USER_ID, { ...PERMANENT_DELETION_TEST_OPTIONS, contentOnly: true });

    assert.ok(opFor(c, "stories", "delete"));
    assert.ok(opFor(c, "user_follows", "delete"));
    assert.ok(opFor(c, "search_history", "delete"));
    assert.equal(opFor(c, "profiles", "update"), undefined);
    assert.deepEqual(c._authDeleted, []);
  });
});

// ── The scheduler ────────────────────────────────────────────────────────────

describe('retired accountDeletionScheduler', () => {
  beforeEach(() => _setTestServiceClient(null as any));
  for (const condition of ['flag off', 'flag on', 'flag missing', 'database unavailable', 'service unconfigured']) it(`does not read or erase any account: ${condition}`, async () => {
    let calls = 0;
    if (condition !== 'service unconfigured') _setTestServiceClient(new Proxy({}, { get() { calls++; throw new Error('Retired worker accessed a data store'); } }) as any);
    const result = await processDueDeletions();
    assert.deepEqual(result, { considered: 0, executed: 0, failed: 0, skipped: true, reason: 'admin_permanent_deletion_required' });
    assert.equal(calls, 0);
  });
});

// ── The internal worker endpoint (routes/profile.ts) ─────────────────────────

describe("POST /internal/deletion-requests/execute-due", () => {
  let server: http.Server;
  let base: string;
  const SECRET = "test-internal-secret";
  let savedSecret: string | undefined;

  before(async () => {
    savedSecret = process.env.INTERNAL_API_SECRET;
    process.env.INTERNAL_API_SECRET = SECRET;
    await new Promise<void>((resolve) => {
      const app = express();
      app.use(express.json());
      app.use((req: any, _res: any, next: any) => {
        req.log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
        next();
      });
      app.use("/api", profileRouter);
      server = app.listen(0, "127.0.0.1", () => {
        base = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedSecret;
    await new Promise<void>((res) => server.close(() => res()));
  });

  beforeEach(() => _setTestServiceClient(null as any));

  function post(headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const url = new URL("/api/internal/deletion-requests/execute-due", base);
      const req = http.request(
        { hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "POST", headers },
        (res) => {
          let raw = "";
          res.on("data", (ch) => { raw += ch; });
          res.on("end", () => {
            let parsed: any;
            try { parsed = JSON.parse(raw); } catch { parsed = raw; }
            resolve({ status: res.statusCode ?? 0, body: parsed });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  it("rejects a missing/invalid internal secret", async () => {
    _setTestServiceClient(makeClient() as any);
    const noSecret = await post();
    assert.equal(noSecret.status, 401);
    const badSecret = await post({ "x-internal-secret": "wrong" });
    assert.equal(badSecret.status, 401);
  });

  for (const enabled of [false, true]) it(`returns410 without accessing due requests when old flag=${enabled}`, async () => {
    const c = makeClient({ rows: { feature_flags: [{ flag: 'account_deletion_worker_enabled', enabled }],
      user_deletion_requests: [{ user_id: USER_ID, status: 'pending', scheduled_at: '2020-01-01T00:00:00Z' }] } });
    _setTestServiceClient(c as any);
    const { status, body } = await post({ 'x-internal-secret': SECRET });
    assert.equal(status, 410); assert.equal(body.skipped, true); assert.equal(body.error, 'admin_permanent_deletion_required');
    assert.deepEqual(c._ops, []); assert.deepEqual(c._authDeleted, []);
  });
  it('does not access a failing service after an authenticated cron call', async () => {
    let access = 0; _setTestServiceClient(new Proxy({}, { get() { access++; throw new Error('Retired worker accessed a data store'); } }) as any);
    const { status } = await post({ 'x-internal-secret': SECRET }); assert.equal(status, 410); assert.equal(access, 0);
  });
});

describe("claim evidence and incomplete schema", () => {
  it("refuses before a claim or evidence lookup when protocol 4 is unavailable", async () => {
    for (const [missing, asked] of [["account_deletion_terminal_ready", 1], ["account_deletion_rules_ready", 2], ["account_deletion_checks_ready", 3]] as const) { const client = makeClient({ rpcError: missing });
    const result = await executeAccountDeletion(client, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(result.ok, false);
    assert.deepEqual(client._ops.map((op: Op) => op.table), ["rpc:account_deletion_terminal_ready", "rpc:account_deletion_rules_ready", "rpc:account_deletion_checks_ready"].slice(0, asked));
    assert.deepEqual(client._authDeleted, []); }
  });

  for (const [file, rules, first] of [["4402_account_deletion_owner_rules.sql", "rpc/account_deletion_rules_ready", []], ["4403_account_deletion_open_ends.sql", "rpc/account_deletion_checks_ready", ["rpc/account_deletion_rules_ready"]]] as const) it(`starts nothing on a database without ${file.slice(0, 4)}, and says so, through the server's own receipt check`, async () => {
    const base = "https://target.invalid", ready = "rpc/account_deletion_terminal_ready";
    const receipts = migrationContracts.map(([filename, checksum]) => ({ filename, checksum }));
    const start = async (ledger: object[] | null, answer: boolean | null) => {
      const sent: string[] = [];
      const guarded = withV2SchemaCapability(base, async input => {
        const path = new URL(String(input)).pathname.replace("/rest/v1/", "");
        if (path === "schema_migration_ledger") { if (!ledger) throw new Error("synthetic outage"); return Response.json(ledger); }
        sent.push(path);
        if (path !== rules) return Response.json(true);
        if (path === rules && answer !== null) return Response.json(answer);
        return Response.json({ code: "PGRST202", message: "synthetic: not there" }, { status: 404 });
      });
      const client = makeClient(), rest = client.rpc.bind(client);
      client.rpc = (async (name: string, args: any) => {
        if (!name.startsWith("account_deletion_")) return rest(name, args);
        const reply = await guarded(`${base}/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(args ?? {}) }), body = await reply.json();
        return reply.ok ? { data: body, error: null } : { data: null, error: body };
      }) as typeof client.rpc;
      return { client, outcome: await executeAccountDeletion(client, USER_ID, PERMANENT_DELETION_TEST_OPTIONS), sent };
    };
    for (const [world, ledger, answer, asked] of [
      ["never applied", receipts.filter(row => row.filename !== file), true, [ready, ...first]],
      ["applied from another version of the file", receipts.map(row => row.filename === file ? { ...row, checksum: "other" } : row), true, [ready, ...first]],
      ["its receipts cannot be read", null, true, []],
      ["a receipt without the function", receipts, null, [ready, ...first, rules]],
      ["the function finds a rule missing", receipts, false, [ready, ...first, rules]],
    ] as const) {
      const { client, outcome, sent } = await start(ledger && [...ledger], answer);
      assert.deepEqual([outcome.ok, outcome.steps.map(({ step }) => step), sent, client._ops, client._authDeleted], [false, ["authorize_permanent_deletion"], asked, [], []], world);
      assert.match(erasureHoldRefusal(outcome) ?? "", /not available on this database\. The current deletion rules are not installed there, or could not be checked\..*This attempt erased nothing\./, world);
    }
    const { outcome, client } = await start(receipts, true);
    assert.deepEqual([outcome.ok, client._authDeleted], [true, [USER_ID]], `with ${file.slice(0, 4)} in place the same call deletes`);
  });

  it("does not release or erase after a lost claim reply and unreadable recovery evidence", async () => {
    const fail: Record<string, string> = {}, client = makeClient({ rpcError: "claim_account_permanent_deletion", fail }), rpc = client.rpc.bind(client);
    client.rpc = (async (name: string, args: any) => { if (name === "claim_account_permanent_deletion") fail["user_deletion_requests.select"] = "column unavailable"; return rpc(name, args); }) as typeof client.rpc;
    const result = await executeAccountDeletion(client, USER_ID, PERMANENT_DELETION_TEST_OPTIONS);
    assert.equal(result.ok, false);
    assert.match(result.steps[0]!.error ?? "", /reconcile/);
    const { before, after } = aroundClaim(client); assert.ok(before.every(asksOnly));
    assert.deepEqual(after.map((op: Op) => op.table), ["user_deletion_requests"]);
    assert.deepEqual(client._authDeleted, []);
  });
});

/** Erasure holds are read between the schema check and the claim. */
function aroundClaim(c: { _ops: Op[] }): { claim: Op; before: Op[]; after: Op[] } {
  const at = c._ops.findIndex(op => op.table === "rpc:claim_account_permanent_deletion");
  assert.ok(at > 0, "the deletion was claimed");
  return { claim: c._ops[at]!, before: c._ops.slice(1, at), after: c._ops.slice(at + 1) };
}
/** What may happen before the claim: reads, and the questions that only answer. */
function asksOnly(op: Op): boolean { return op.op === "select" || ["rpc:account_deletion_rules_ready", "rpc:account_deletion_checks_ready", "rpc:account_trail_payment_open", "rpc:account_trail_payment_needs_operator"].includes(op.table); }

describe("a hold that the database finds last", () => {
  for (const [message, hold] of [["buddy_booking_underway", "buddy_booking"], ["buddy_dispute_open", "open_dispute"], ["trail_payment_open", "trail_payment"], ["trail_payment_needs_operator", "trail_payment_operator"], ["trail_payment_operator_unknown", null]] as const) it(`${hold ? `names ${hold}` : "says that a hold could not be read"} at the claim and at the last step`, async () => {
    for (const [fn, step] of [["claim_account_permanent_deletion", "authorize_permanent_deletion"], ["prepare_account_auth_deletion", "prepare_auth_deletion"]] as const) {
      const run = async (code: string) => { const client = makeClient({ rpcRefusal: { fn, code, message } }); return { client, outcome: await executeAccountDeletion(client, USER_ID, PERMANENT_DELETION_TEST_OPTIONS) }; };
      const { client, outcome } = await run("P0001");
      assert.deepEqual([outcome.ok, client._authDeleted, outcome.steps.find(entry => entry.step === step)?.error], [false, [], hold ? `erasure_held:${hold}` : "erasure_hold_unreadable"], fn);
      assert.match(erasureHoldRefusal(outcome) ?? "", hold ? /./ : fn === "claim_account_permanent_deletion" ? /could not be read\. This attempt erased nothing/ : /could not be read\. This attempt already erased content/, "an administrator reads why");
      const other = await run("XX000"); assert.equal(other.outcome.ok, false); assert.doesNotMatch(other.outcome.steps.find(entry => entry.step === step)?.error ?? "", /erasure_h/, "the same words from another failure are not a hold");
    }
  });
});
