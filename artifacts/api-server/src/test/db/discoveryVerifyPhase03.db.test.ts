/**
 * discoveryVerifyPhase03.db.test.ts — census-discovery §59 (P12) and §62 (P15),
 * DV-76: `12` Phase 0.3 "Complete privacy/tagging Phase 0 … other catalogued
 * Phase 0 findings" (docs/specs/discovery-v1/12_Claude_Code_Implementation.md:20).
 * The named items were fixed at the ROUTE and SERVICE (tagging.test.ts). This
 * suite asks what the DATABASE holds for a client that never calls the route.
 *
 *   P1  FLIPPED at §62 (migration 3422). §59 pinned: a signed-in client INSERTed
 *       a tag naming a 'nobody' user on a post it does not own, landing
 *       'approved'. Now a client INSERT, UPDATE and DELETE of `tags` are each
 *       refused 42501 and nothing lands; the tagger still READS its own tag, and
 *       the service role (the API's only writer) still inserts.
 *   P2  what holds: a third party cannot read a pending tag; the tagger cannot
 *       promote it; anon cannot insert. Since 3422 the last two are refused by
 *       PRIVILEGE (42501) where RLS refused them before; the reads are unchanged.
 *   P3  (§62) the REAL routes/tags.ts over discoveryVerifyBridge (service_role):
 *       the author tags a user who allows it on the author's own post (201,
 *       approved; a retry is alreadyTagged, no second row); a stranger's post
 *       is refused (403) and writes nothing.
 *   P4  FLIPPED at §63 (hunk H2): the ROUTE refuses a user whose tag_permission
 *       is 'nobody' (403, no row, retry the same). P4b–P4e: interacted, friends_only,
 *       revocation through PATCH /me/tag-permission, and another viewer — all on the real route.
 *
 * P1/P2 run in a transaction that is ROLLED BACK; P3/P4's rows are committed by
 * the bridge (one statement per request) and deleted in after().
 */
import { describe, test, before, after } from "node:test"; import assert from "node:assert/strict"; import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto"; import express from "express"; import pino from "pino";
import { HAVE_DB, psql, exec, scalar, seedUser } from "./localDb.js"; import { bridge, lit, type Bridge } from "./discoveryVerifyBridge.js";
import { _setTestClient } from "../../lib/http.js"; import { _setTestServiceClient } from "../../lib/supabase.js"; import tagsRouter from "../../routes/tags.js";

/** One rolled-back script: three users, then `body` (which may SET LOCAL ROLE). */
function inRolledBackTx(ids: { x: string; y: string; z: string }, body: string): { status: number; stdout: string; stderr: string } {
  const seed = [
    `INSERT INTO auth.users (id, email) VALUES ('${ids.x}', 'p12x-${ids.x.slice(0, 8)}@local.test'), ('${ids.y}', 'p12y-${ids.y.slice(0, 8)}@local.test'), ('${ids.z}', 'p12z-${ids.z.slice(0, 8)}@local.test');`,
    `INSERT INTO public.profiles (id, handle, name) VALUES ('${ids.x}', 'p12x_${ids.x.slice(0, 8)}', 'x'), ('${ids.y}', 'p12y_${ids.y.slice(0, 8)}', 'y'), ('${ids.z}', 'p12z_${ids.z.slice(0, 8)}', 'z');`,
    `UPDATE public.profiles SET tag_permission = 'nobody' WHERE id = '${ids.z}';`,
  ].join("\n");
  return psql(`\\set VERBOSITY verbose\nBEGIN;\n${seed}\n${body}\nROLLBACK;\n`);
}
const asRole = (role: "authenticated" | "anon", sub: string | null) =>
  `SELECT set_config('request.jwt.claim.sub', '${sub ?? ""}', true);\nSELECT set_config('request.jwt.claim.role', '${role}', true);\nSET LOCAL ROLE ${role};`;
const fresh = () => ({ x: randomUUID(), y: randomUUID(), z: randomUUID() });

describe("DV-76 — Phase 0.3 at the database, for a client that skips the route (census-discovery §59, §62)", { skip: !HAVE_DB }, () => {
  // §59 pinned DV-76 here as test("P1. DEFECT, pinned: a direct client insert tags a 'nobody' user on a stranger's post, and lands APPROVED"). §62 flipped it:
  test("P1. a direct client insert, update or delete of a tag is REFUSED (3422) — nothing lands; the service role still writes", () => {
    const ids = fresh();
    const own = randomUUID();
    const r = inRolledBackTx(ids, [
      // A tag of x's that already exists (written as the API writes, as service_role).
      `INSERT INTO public.tags (id, source_type, source_id, tagger_id, tagged_user_id, status) VALUES ('${own}', 'post', '${randomUUID()}', '${ids.x}', '${ids.y}', 'pending');`,
      asRole("authenticated", ids.x),
      attempt("p1-insert", `INSERT INTO public.tags (source_type, source_id, tagger_id, tagged_user_id) VALUES ('post', '${randomUUID()}', '${ids.x}', '${ids.z}')`),
      attempt("p1-update", `UPDATE public.tags SET status = 'approved' WHERE id = '${own}'`),
      attempt("p1-delete", `DELETE FROM public.tags WHERE id = '${own}'`),
      `SELECT 'p1-own-visible:' || count(1) FROM public.tags WHERE id = '${own}';`,
      `RESET ROLE;`,
      `SELECT 'p1-count:' || count(1) FROM public.tags WHERE tagger_id = '${ids.x}';`,
      `SELECT 'p1-status:' || status FROM public.tags WHERE id = '${own}';`,
      `SET LOCAL ROLE service_role;`,
      attempt("p1-service-insert", `INSERT INTO public.tags (source_type, source_id, tagger_id, tagged_user_id, status) VALUES ('post', '${randomUUID()}', '${ids.x}', '${ids.y}', 'approved')`),
      `RESET ROLE;`,
    ].join("\n"));
    assert.equal(r.status, 0, r.stderr);
    for (const line of [
      "p1-insert:42501",            // was `p1:approved` — the 'nobody' user on a stranger's post, landed approved
      "p1-update:42501",
      "p1-delete:42501",
      "p1-own-visible:1",           // the tagger still READS its own tag: the parties-only SELECT is untouched
      "p1-count:1",                 // only the service-written tag exists; the direct insert wrote nothing
      "p1-status:pending",          // the refused UPDATE did not promote it
      "p1-service-insert:ok",       // the API's writer keeps its privilege
    ]) {
      assert.ok(r.stdout.includes(line), `${line}\n${r.stdout}`);
    }
  });

  test("P2. what holds: parties-only reads of a pending tag, no client promotion of it, and no anonymous insert", () => {
    const ids = fresh();
    const pendingId = randomUUID();
    const r = inRolledBackTx(ids, [
      `UPDATE public.profiles SET tag_permission = 'anyone' WHERE id = '${ids.z}';`,
      `INSERT INTO public.tags (id, source_type, source_id, tagger_id, tagged_user_id, status) VALUES ('${pendingId}', 'post', '${randomUUID()}', '${ids.x}', '${ids.z}', 'pending');`,
      `UPDATE public.profiles SET tag_permission = 'nobody' WHERE id = '${ids.z}';`,
      `SET LOCAL ROLE service_role;`,
      attempt("p2-service-after-optout", `INSERT INTO public.tags (source_type, source_id, tagger_id, tagged_user_id) VALUES ('post','${randomUUID()}','${ids.x}','${ids.z}')`),
      `RESET ROLE;`, asRole("authenticated", ids.x),
      `SELECT 'p2-tagger-sees:' || count(1) FROM public.tags WHERE id = '${pendingId}';`,
      `RESET ROLE;`,
      asRole("authenticated", ids.y),
      `SELECT 'p2-third-party-sees:' || count(1) FROM public.tags WHERE id = '${pendingId}';`,
      `RESET ROLE;`,
      asRole("authenticated", ids.z),
      `SELECT 'p2-tagged-sees:' || count(1) FROM public.tags WHERE id = '${pendingId}';`,
      `RESET ROLE;`,
      asRole("authenticated", ids.x),
      // Before 3422 this UPDATE matched 0 rows (no client UPDATE policy); since
      // 3422 it is refused outright. Either way nothing is promoted.
      attempt("p2-tagger-promote", `UPDATE public.tags SET status = 'approved' WHERE id = '${pendingId}'`),
      `SELECT 'p2-tagger-promoted:' || count(1) FROM public.tags WHERE id = '${pendingId}' AND status = 'approved';`,
      `RESET ROLE;`,
      `SELECT 'p2-status:' || status FROM public.tags WHERE id = '${pendingId}';`,
      `SAVEPOINT anon_try;`,
      asRole("anon", null),
      `INSERT INTO public.tags (source_type, source_id, tagger_id, tagged_user_id) VALUES ('post', '${randomUUID()}', '${ids.x}', '${ids.z}');`,
    ].join("\n"));
    // The last statement must be refused, so the script exits non-zero there;
    // everything before it printed.
    assert.notEqual(r.status, 0, "an anonymous insert is refused");
    assert.match(r.stderr, /permission denied for table tags/i, `refused by privilege since 3422 (was: row-level security)\n${r.stderr}`);
    for (const line of ["p2-service-after-optout:42501", "p2-tagger-sees:0", "p2-third-party-sees:0", "p2-tagged-sees:1", "p2-tagger-promote:42501", "p2-tagger-promoted:0", "p2-status:pending"]) {
      assert.ok(r.stdout.includes(line), `${line}\n${r.stdout}`);
    }
  });

  test("the DM rule needs a surviving human message from each participant in the same two-person direct thread", () => {
    const ids = fresh();
    const [first, second, group, circle] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const threads = [first, second, group, circle];
    const membership = threads.flatMap(id => [ids.x, ids.y].map(user => `('${id}','${user}')`));
    membership.push(`('${group}','${ids.z}')`);
    const read = (label: string) => `SELECT '${label}:' || cardinality(public.reciprocal_tag_dm_peers('${ids.x}',ARRAY['${ids.y}'::uuid]));`;
    const sent = (thread: string, user: string) => `INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${user}','synthetic test');`;
    const r = inRolledBackTx(ids, [
      `INSERT INTO public.message_threads(id,thread_type,status,created_by,circle_owner_id) VALUES ${threads.map(id => `('${id}','${id === circle ? 'circle' : 'direct'}','active','${ids.x}',${id === circle ? `'${ids.x}'` : 'NULL'})`).join(',')};`,
      `INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ${membership.join(',')};`,
      `SET LOCAL ROLE service_role;`, read('empty'), sent(first, ids.x), read('one-way'),
      sent(second, ids.y), read('different-threads'), sent(circle,ids.x), sent(circle,ids.y), read('shared-circle'), sent(group,ids.x), sent(group,ids.y), read('multi-member'),
      sent(first, ids.y), read('reciprocal'),
      `UPDATE public.messages SET deleted_at=now() WHERE thread_id='${first}' AND sender_id='${ids.y}';`, read('deleted'),
      `RESET ROLE;`, asRole("authenticated", ids.x), attempt('client-read', `PERFORM * FROM public.reciprocal_tag_dm_peers('${ids.x}',ARRAY['${ids.y}'::uuid])`),
    ].join('\n'));
    assert.equal(r.status, 0, r.stderr);
    for (const expected of ['empty:0','one-way:0','different-threads:0','shared-circle:0','multi-member:0','reciprocal:1','deleted:0','client-read:42501']) {
      assert.ok(r.stdout.split('\n').includes(expected), `${expected}: ${r.stdout}`);
    }
  });

  describe("P3. the route still tags through the service role (census-discovery §62)", () => {
    let author = "", allows = "", nobody = "", stranger = "";
    let ownPost = "", strangersPost = ""; let interacted = "", friendsOnly = "", viewerC = "";  // §63
    let server: Server | null = null;
    let base = "";
    let b: Bridge;

    before(async () => {
      author = seedUser("p15tagA"); allows = seedUser("p15tagB"); nobody = seedUser("p15tagN"); stranger = seedUser("p15tagS"); interacted = seedUser("p16tagi"); friendsOnly = seedUser("p16tagF"); viewerC = seedUser("p16tagC");  // §63: three more
      exec(`UPDATE public.profiles SET tag_permission = 'nobody' WHERE id = '${nobody}';\n` + `UPDATE public.profiles SET tag_permission = 'interacted' WHERE id = '${interacted}';\n` + `UPDATE public.profiles SET tag_permission = 'friends_only' WHERE id = '${friendsOnly}';\n` +
           `UPDATE public.profiles SET tag_permission = 'anyone' WHERE id = '${allows}';`);
      ownPost = scalar(`INSERT INTO public.posts (author_id) VALUES ('${author}') RETURNING id`)!;
      strangersPost = scalar(`INSERT INTO public.posts (author_id) VALUES ('${stranger}') RETURNING id`)!;
      b = bridge({ flags: { disable_tagging: { enabled: false } }, tokens: { "author-token": author, "allows-token": allows, "c-token": viewerC } });
      _setTestClient(b.client, true);
      _setTestServiceClient(b.client);
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { (req as any).log = pino({ level: "silent" }); next(); });
      app.use("/api", tagsRouter);
      server = createServer(app);
      await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
      base = `http://127.0.0.1:${(server!.address() as any).port}`;
    });

    after(async () => {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      _setTestClient(null as any, false);
      _setTestServiceClient(null as any);
      const u = [author, allows, nobody, stranger, interacted, friendsOnly, viewerC].filter(Boolean).map(lit).join(",");
      exec(
        `DELETE FROM public.tags WHERE tagger_id IN (${u}) OR tagged_user_id IN (${u});\n` + `DELETE FROM public.user_follows WHERE follower_id IN (${u}) OR following_id IN (${u});\n` + `DELETE FROM public.user_friendships WHERE user_a IN (${u}) OR user_b IN (${u});\n` +  // §63: P4b–P4e's edges
        `DELETE FROM public.posts WHERE author_id IN (${u});\n` +
        `DELETE FROM public.profiles WHERE id IN (${u});\n` +
        `DELETE FROM auth.users WHERE id IN (${u});`,
      );
    });

    const post = async (body: Record<string, unknown>, token = "author-token") => {
      const res = await fetch(`${base}/api/tags`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => null) as any };
    };
    const tagRows = (source: string) => Number(scalar(`SELECT count(1) FROM public.tags WHERE source_id = '${source}'`));

    test("P3a. the author tags a user who allows it, on the author's own post: 201 approved, one row", async () => {
      const r = await post({ source_type: "post", source_id: ownPost, tagged_user_id: allows });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body?.status, "approved");
      assert.equal(scalar(`SELECT tagger_id || '|' || tagged_user_id || '|' || status FROM public.tags WHERE id = ${lit(String(r.body?.tagId))}`),
        `${author}|${allows}|approved`);
      const again = await post({ source_type: "post", source_id: ownPost, tagged_user_id: allows });
      assert.equal(again.status, 200, "a retry is answered as the tag that exists");
      assert.equal(again.body?.alreadyTagged, true);
      assert.equal(tagRows(ownPost), 1, "and writes no second row");
    });

    test("P3b. the route refuses what the direct insert used to get through on a stranger's post: 403, no row", async () => {
      const onStrangers = await post({ source_type: "post", source_id: strangersPost, tagged_user_id: allows });
      assert.equal(onStrangers.status, 403, JSON.stringify(onStrangers.body));
      assert.equal(tagRows(strangersPost), 0);
    });

    // §62 pinned DV-76 here as test("P4. DEFECT, pinned (§62): the ROUTE tags a user whose tag_permission is 'nobody' — the permission engine does not know profiles' vocabulary"). §63 flipped it (hunk H2):
    test("P4. FLIPPED (§63): the ROUTE refuses a user whose tag_permission is 'nobody' — 403, no row, and a retry is refused the same way", async () => {
      // Before §63, services/interactionPermissions.ts switched over
      // {everyone, friends, friends_only, followers, no_one, approval_required}
      // with `default: canTag = true`, so profiles' 'nobody' and 'interacted'
      // ALLOWED and this request answered 201 approved.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const toNobody = await post({ source_type: "post", source_id: ownPost, tagged_user_id: nobody });
        assert.equal(toNobody.status, 403, `attempt ${attempt}: ${JSON.stringify(toNobody.body)}`);
        assert.equal(toNobody.body?.message, "This user does not allow tags from you");
        assert.equal(Number(scalar(`SELECT count(1) FROM public.tags WHERE tagged_user_id = '${nobody}'`)), 0,
          `attempt ${attempt}: a user who chose 'nobody' is NOT tagged, by any status`);
      }
      assert.deepEqual(b.unmodelled, [], `every request the route issued was modelled:\n${b.unmodelled.join("\n")}`);
      assert.deepEqual(b.failed.map((f) => /:: (\S+)/.exec(f)?.[1]), ["23505"], `the only refusal is P3a's provoked duplicate:\n${b.failed.join("\n")}`);
    });

    /** §63 — the tagged user changes their OWN setting through the real route. */
    const patchPerm = async (token: string, tagPermission: string) => {
      const res = await fetch(`${base}/api/me/tag-permission`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ tagPermission }),
      });
      return { status: res.status, body: await res.json().catch(() => null) as any };
    };
    const newPost = (by: string) => scalar(`INSERT INTO public.posts (author_id) VALUES ('${by}') RETURNING id`)!;

    test("P4b. (§63) 'interacted': refused with no follow either way; admitted once the tagged user follows the author", async () => {
      const p = newPost(author);
      const before = await post({ source_type: "post", source_id: p, tagged_user_id: interacted });
      assert.equal(before.status, 403, JSON.stringify(before.body));
      assert.equal(tagRows(p), 0);
      exec(`INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${interacted}', '${author}');`);
      const after = await post({ source_type: "post", source_id: p, tagged_user_id: interacted });
      assert.equal(after.status, 201, JSON.stringify(after.body));
      assert.equal(after.body?.status, "approved");
      assert.equal(tagRows(p), 1);
      exec(`DELETE FROM public.user_follows WHERE follower_id='${interacted}' AND following_id='${author}';`);
      const thread = randomUUID();
      const p2 = newPost(author);
      try {
        exec(`INSERT INTO public.message_threads(id,thread_type,status,created_by) VALUES ('${thread}','direct','active','${author}');
          INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${thread}','${author}'),('${thread}','${interacted}');
          INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${author}','synthetic test');`);
        const handle = scalar(`SELECT handle FROM public.profiles WHERE id='${interacted}'`)!;
        const suggestions = async () => {
          const response = await fetch(`${base}/api/tags/suggestions?surface=message&q=${encodeURIComponent(handle)}`, {headers:{authorization:'Bearer author-token'}});
          assert.equal(response.status, 200);
          const result = await response.json() as {suggestions:{id:string}[]};
          assert.ok(result.suggestions.every(suggestion => !('tagPermission' in suggestion))); return result.suggestions.some(suggestion => suggestion.id === interacted);
        };
        const { processTagging } = await import("../../services/tagging/TaggingService.js");
        const inlinePost = newPost(author);
        const inline = () => processTagging({ db:b.client, authorId:author, sourceType:"post", sourceId:inlinePost, content:`@${handle}` });
        assert.equal(await suggestions(), false);
        assert.deepEqual(await inline(), []);
        const oneWay = await post({ source_type: "post", source_id: p2, tagged_user_id: interacted });
        assert.equal(oneWay.status, 403);
        exec(`INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${interacted}','synthetic reply');`);
        assert.equal(await suggestions(), true);
        await inline();
        assert.equal(tagRows(inlinePost), 1);
        const reciprocal = await post({ source_type: "post", source_id: p2, tagged_user_id: interacted });
        assert.equal(reciprocal.status, 201, JSON.stringify(reciprocal.body));
      } finally {
        exec(`DELETE FROM public.message_threads WHERE id='${thread}';`);
      }

    });

    test("P4c. Friends requires two follow edges even with a friendship record", async () => {
      const p = newPost(author);
      const [ua, ub] = author < friendsOnly ? [author, friendsOnly] : [friendsOnly, author];
      exec(`INSERT INTO public.user_friendships (user_a, user_b) VALUES ('${ua}', '${ub}');`);
      exec(`INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${author}', '${friendsOnly}');`);
      const friend = await post({ source_type: "post", source_id: p, tagged_user_id: friendsOnly });
      assert.equal(friend.status, 403, JSON.stringify(friend.body));
      assert.equal(tagRows(p), 0);
      exec(`INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${friendsOnly}', '${author}');`);
      const mutual = await post({ source_type: "post", source_id: p, tagged_user_id: friendsOnly });
      assert.equal(mutual.status, 201, JSON.stringify(mutual.body));
      assert.equal(tagRows(p), 1);
    });

    test("P4d. (§63) revocation: the tagged user's own PATCH /me/tag-permission to 'nobody' refuses the author's NEXT attempt; 'anyone' re-admits", async () => {
      const p = newPost(author);
      const off = await patchPerm("allows-token", "nobody");
      assert.equal(off.status, 200, JSON.stringify(off.body));
      assert.equal(scalar(`SELECT tag_permission FROM public.profiles WHERE id = '${allows}'`), "nobody");
      const refused = await post({ source_type: "post", source_id: p, tagged_user_id: allows });
      assert.equal(refused.status, 403, JSON.stringify(refused.body));
      assert.equal(tagRows(p), 0);
      // A retry of the tag P3a landed is refused too: the setting binds every NEW
      // attempt. The existing row is not removed — that is DELETE /api/tags/:id's job.
      const retryOld = await post({ source_type: "post", source_id: ownPost, tagged_user_id: allows });
      assert.equal(retryOld.status, 403, JSON.stringify(retryOld.body));
      assert.equal(tagRows(ownPost), 1, "the refused retry wrote nothing and removed nothing");
      const ownerList = await fetch(`${base}/api/me/tags/hidden`, { headers: { authorization: 'Bearer allows-token' } });
      assert.equal(ownerList.status, 200);
      const page = await ownerList.json() as { tags: { id: string; sourceType: string; taggedAt: string; taggerHandle: string | null }[]; nextCursor: string | null };
      assert.equal(page.tags.length, 1);
      assert.equal(page.tags[0]!.sourceType, 'post');
      assert.equal(page.nextCursor, null);
      assert.deepEqual(Object.keys(page.tags[0]!).sort(), ['id', 'sourceType', 'taggedAt', 'taggerHandle']);
      assert.equal(page.tags[0]!.taggerHandle, scalar(`SELECT handle FROM public.profiles WHERE id='${author}'`));
      const hiddenId = page.tags[0]!.id;
      const another = await fetch(`${base}/api/me/tags/hidden`, { headers: { authorization: 'Bearer author-token' } });
      assert.equal(another.status, 403);
      const removed = await fetch(`${base}/api/tags/${hiddenId}`, { method: 'DELETE', headers: { authorization: 'Bearer allows-token' } });
      assert.equal(removed.status, 200);
      const refreshed = await fetch(`${base}/api/me/tags/hidden`, { headers: { authorization: 'Bearer allows-token' } });
      assert.deepEqual(await refreshed.json(), { tags: [], nextCursor: null });
      const on = await patchPerm("allows-token", "anyone");
      assert.equal(on.status, 200, JSON.stringify(on.body));
      const again = await post({ source_type: "post", source_id: p, tagged_user_id: allows });
      assert.equal(again.status, 201, JSON.stringify(again.body));
      assert.equal(tagRows(p), 1);
    });

    test("P4e. (§63) cross-viewer: 'nobody' binds a viewer the tagged user mutually follows, on that viewer's own post", async () => {
      const p = newPost(viewerC);
      exec(`INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${nobody}', '${viewerC}'), ('${viewerC}', '${nobody}');`);
      const r = await post({ source_type: "post", source_id: p, tagged_user_id: nobody }, "c-token");
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(Number(scalar(`SELECT count(1) FROM public.tags WHERE tagged_user_id = '${nobody}'`)), 0);
      assert.deepEqual(b.unmodelled, [], `every request P4b–P4e issued was modelled:\n${b.unmodelled.join("\n")}`);
      assert.deepEqual(b.failed.map((f) => /:: (\S+)/.exec(f)?.[1]), ["23505"], `still only P3a's provoked duplicate:\n${b.failed.join("\n")}`);
    });

    test("private review paginates every hidden tag exactly once and excludes other recipients", async () => {
      const tagIds = Array.from({length: 36}, () => randomUUID()).sort();
      const other = randomUUID();
      const ownRows = tagIds.map(id => `('${id}', 'post', '${randomUUID()}', '${author}', '${allows}')`);
      const otherRow = `('${other}', 'post', '${randomUUID()}', '${author}', '${stranger}')`;
      exec(`INSERT INTO public.tags (id,source_type,source_id,tagger_id,tagged_user_id) VALUES ${[...ownRows,otherRow].join(',')};`);
      assert.equal((await patchPerm("allows-token", "nobody")).status, 200);
      const get = async (cursor?: string) => {
        const response = await fetch(`${base}/api/me/tags/hidden` + (cursor ? `?cursor=${cursor}` : ''), {headers:{authorization:'Bearer allows-token'}});
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        return await response.json() as {tags: {id:string}[]; nextCursor:string|null};
      };
      const first = await get();
      assert.equal(first.tags.length, 30);
      assert.equal(first.nextCursor, first.tags.at(-1)?.id);
      const last = await get(first.nextCursor!);
      assert.equal(last.nextCursor, null);
      const actual = [...first.tags,...last.tags].map(row => row.id);
      assert.equal(new Set(actual).size, actual.length);
      const expectedIds = new Set<string>(tagIds);
      assert.deepEqual(actual.filter(id => expectedIds.has(id)), tagIds);
      assert.equal(actual.includes(other), false);
    });
  });
});

// Declared below the suite so the lines §59 cites (P1 at :46) keep their place.
/**
 * Run `stmt` and print `<label>:ok` if it ran, or `<label>:<SQLSTATE>` if it was
 * refused — so one script can observe several refusals under ON_ERROR_STOP.
 */
const attempt = (label: string, stmt: string) => {
  const guc = `p15.${label.replace(/[^a-z0-9]/g, "_")}`;
  return `DO $a$ BEGIN ${stmt}; PERFORM set_config('${guc}', 'ok', true); ` +
    `EXCEPTION WHEN OTHERS THEN PERFORM set_config('${guc}', SQLSTATE, true); END $a$;\n` +
    `SELECT '${label}:' || current_setting('${guc}', true);`;
};
