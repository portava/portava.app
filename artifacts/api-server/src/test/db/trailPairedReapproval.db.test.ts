/**
 * 4429 (D8-2): a paired stop whose guest withdrew before the Roam request was sent can be dispatched again under the
 * same Trail version, on top of 4283 and 4363, in a throwaway clone. The clone is taken back to the time before 4429, so
 * that the controls show the fault.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause, type Pair, type PairWorld } from "./trailPairWorld.ts";
import { bodyOf, guardOf, headerOf, md5, migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;
const FN = "trail_mixed_register";
const LAYER = migration(4429), UNDO = rollback(4429);
const CATALOG = `SELECT jsonb_build_array(md5(prosrc),prosecdef,provolatile,proconfig,proacl::text,proowner) v FROM pg_proc
  WHERE oid='public.trail_mixed_register(uuid,uuid,uuid,jsonb)'::regprocedure`;
const AGAIN = { error: "review_selection_again" }, CONFLICT = { error: "conflict" };

it("4429 only adds to 4283's body, and its rollback is 4283's exact text", () => {
  const prior = bodyOf(migration(4283), FN), next = bodyOf(LAYER, FN);
  // The two texts of trail_retire_unsubmitted: each file puts in exactly what the other takes out, and names the same two digests.
  const edits = (sql: string) => [...sql.matchAll(/\(\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$\)/g)].map((m) => [m[1]!, m[2]!]);
  const digests = (sql: string) => [...sql.matchAll(/IS DISTINCT FROM '([0-9a-f]{64})'/g)].map((m) => m[1]!);
  const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
  const turned = (body: string, changes: string[][]) => changes.reduce((text, [from, to]) => { assert.equal(text.split(from!).length, 2, from); return text.replace(from!, () => to!); }, body);
  const by4391 = [...migration(4391).matchAll(/\('public\.trail_retire_unsubmitted\([^']*',\s*\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$\)/g)].map((m) => [m[1]!, m[2]!]);
  assert.equal(by4391.length, 2);
  const installed = turned(bodyOf(migration(4369), "trail_retire_unsubmitted"), by4391), changed = turned(installed, edits(LAYER));
  assert.equal(edits(LAYER).length, 2);
  const known = /position\('([^']+)' IN prosrc\)/.exec(migration(4432))![1]!;
  assert.deepEqual([next.includes(known), prior.includes(known)], [true, false], "4432 recognises this text and no earlier one");
  assert.deepEqual(digests(LAYER), [sha256(installed), sha256(changed)]);
  assert.deepEqual(digests(UNDO), [sha256(changed), sha256(installed)]);
  assert.equal(turned(changed, edits(UNDO)), installed);
  assert.equal(guardOf(LAYER), md5(prior));
  assert.equal(guardOf(UNDO), md5(next));
  assert.equal(bodyOf(UNDO, FN), prior);
  const lines = next.split("\n");
  let at = 0;
  for (const line of prior.split("\n")) { at = lines.indexOf(line, at) + 1; assert.ok(at > 0, `kept: ${line}`); }
  for (const file of [LAYER, UNDO]) assert.equal(headerOf(file, FN), headerOf(migration(4283), FN));
});

describe("4429: a paired stop is dispatched again after a withdrawal and a new approval", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: PairWorld;
  before(async () => { w = await bookingOwnerWorld("paired_reapproval"); r = await roamWorld(w); x = await pairWorld(w, r); await paused(rollback(4434)); await w.root.all(UNDO); });
  /** 4434 is on top of 4429: it comes off first and goes back after it. */
  const paused = async (sql: string) => { await pause(w); try { await w.root.all(sql); } finally { await pause(w, false); } };
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  /** Everything the Buddy side and the money hold for this stop. */
  const paid = (p: Pair) => w.root.one<Json>(`SELECT jsonb_build_array((SELECT to_jsonb(b) FROM public.rent_buddy_bookings b WHERE id=$1),
    (SELECT to_jsonb(a) FROM public.rab_owner_operations a WHERE id=$2),(SELECT jsonb_agg(to_jsonb(f)) FROM public.trail_party_funding f WHERE version=$3))`, [p.booking, p.rab, p.version]);
  const job = (operation: string) => w.root.one<string>("SELECT state FROM public.roam_core_jobs WHERE operation=$1", [operation]);
  const consent = async (p: Pair) => assert.equal((await p.s.action(p.s.guest, "consent", { checkpoint: 1 }, p.link)).myConsent, true);
  const revoke = async (p: Pair) => assert.equal((await p.s.action(p.s.guest, "revoke", { checkpoint: 1 }, p.link)).error, undefined);
  /** A dispatched stop with a confirmed Buddy. `reach` is how far its worker came before the guest withdrew. */
  async function dispatched(reach: "queued" | "claimed" | "reserved" = "reserved") {
    const { pairs: [p] } = await x.trail();
    assert.equal((await x.enqueue(p!)).registered, true);
    const old = await x.operation(p!);
    const held = reach === "queued" ? null : reach === "claimed" ? await x.claim(p!) : await x.reserve(p!);
    return { p: p!, old, held };
  }

  it("CONTROL: on 4283 the stop cannot be dispatched again", async () => {
    const { p, old } = await dispatched();
    await revoke(p);
    await consent(p);
    const before = await x.row(p);
    assert.deepEqual(await x.enqueue(p, randomUUID()), AGAIN);
    assert.deepEqual(await x.enqueue(p), AGAIN, "nor under the first registration's id");
    assert.deepEqual(await x.row(p), before);
    assert.equal(before[0]!.roam, old.operation);
    assert.equal(await p.s.request(p.link), null);
  });

  const HANDOVER = migration(4432);
  it("4432 refuses to end a paired stop while this is missing", async () => {
    const { p } = await dispatched("queued"), before = await p.s.durable();
    await pause(w);
    try { await refused(HANDOVER, /Install 4429 before/); } finally { await pause(w, false); }
    assert.deepEqual(await p.s.durable(), before);
    await x.submit(p);
  });

  it("installs once, changes only the body, and refuses an unknown body", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.equal(next[0], guardOf(UNDO));
    assert.deepEqual(next.slice(1), prior.slice(1));
    await refused(LAYER, /not the 4283 body/);
    assert.deepEqual(await w.root.one(CATALOG), next);
    await paused(migration(4434));
  });

  for (const reach of ["queued", "claimed", "reserved"] as const)
    it(`moves the pair to the new review and sends one request (first operation ${reach})`, async () => {
      const { p, old, held } = await dispatched(reach), [before] = await x.row(p), money = await paid(p);
      await revoke(p);
      assert.ok((await x.enqueue(p, randomUUID())).error, "one member has not approved again");
      assert.deepEqual(await x.row(p), [before]);
      await consent(p);
      const id = randomUUID(), answer = await x.enqueue(p, id);
      assert.deepEqual([answer.registered, answer.id], [true, id], JSON.stringify(answer));
      assert.notEqual(answer.operation, old.operation);
      const rows = await x.row(p);
      assert.deepEqual(rows, [{ ...before, id, roam: answer.operation, lease: null, status: "pending", roam_dispatch_digest: null, roam_dispatch_claim: null }]);
      assert.equal(await job(old.operation), "fenced");
      const now = await x.operation(p);
      assert.deepEqual(await x.register(p, id, now.operation, now.review), { id, registered: true }, "a repeated registration gives the same answer");
      assert.deepEqual(await x.row(p), rows);
      // Nobody can go on with the operation from before the withdrawal, and no standalone worker takes either one.
      if (held) assert.equal(await x.permit(p, held), false);
      assert.ok((await x.act(p, "execute", { operation: old.operation, review: old.review, ...(held ? { claim: held.key } : {}) })).error);
      assert.equal(await (await r.worker(p.s)).run(), "idle");
      assert.equal(await p.s.request(p.link), null);
      await x.submit(p);
      assert.ok(await p.s.request(p.link), "one request");
      assert.deepEqual(await paid(p), money, "the Buddy booking, its receipt and the money are as they were");
      assert.equal((await x.approve(p)).outcome, "approved");
    });

  it("a paired stop whose handover 4432 ended is dispatched again, once", async () => {
    const { p, old } = await dispatched("queued");
    await pause(w);
    try { await w.root.all(HANDOVER); } finally { await pause(w, false); }
    const answer = await x.enqueue(p, randomUUID());
    assert.equal(answer.registered, true, JSON.stringify(answer));
    assert.equal(await job(old.operation), "fenced");
    await x.submit(p);
    assert.equal((await x.approve(p)).outcome, "approved");
  });

  it("moves again after a second withdrawal, and keeps the payer's reserved share decisive", async () => {
    const { p } = await dispatched();
    const seen = new Set<string>([(await x.operation(p)).operation]);
    for (let n = 0; n < 2; n++) {
      await revoke(p); await consent(p);
      const answer = await x.enqueue(p, randomUUID());
      assert.equal(answer.registered, true, JSON.stringify(answer));
      seen.add(answer.operation);
    }
    assert.equal(seen.size, 3);
    assert.equal((await x.row(p)).length, 1);
    const c = await x.claim(p);
    await w.root.all("UPDATE public.trail_party_funding SET closed_at=clock_timestamp() WHERE version=$1", [p.version]);
    assert.equal(await x.permit(p, c), false, "a moved pair is not sent without the payer's share");
  });

  it("refuses the move whenever anything but the review differs or anything was sent", async () => {
    const { p, old } = await dispatched();
    await revoke(p); await consent(p);
    assert.equal((await p.s.enqueue(p.link)).state, "queued");
    const [next] = await w.root.all<{ operation: string; review: string }>("SELECT operation,review FROM public.roam_core_jobs WHERE link=$1 AND operation<>$2", [p.link, old.operation]);
    const [pair] = await x.row(p), id = randomUUID(), any = "gen_random_uuid()";
    const mixed = (set: string) => `UPDATE public.trail_mixed_recoveries SET ${set} WHERE id='${pair!.id}'`;
    const sent = `(principal,operation,link,review,state,receipt) VALUES ('${p.principal}'`;
    const party = (state: string) => `INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES ('${p.outing}','${p.s.booker}','${p.link}',2,'${state}',1,clock_timestamp()+interval '1 hour')`;
    /** One registration after `change`, with everything undone again. */
    async function attempt(change: string, over: Json = {}) {
      await w.root.all("BEGIN");
      try {
        if (change) { await w.script(`SET LOCAL session_replication_role=replica; ${change}; SET LOCAL session_replication_role=origin`); }
        return await x.register(p, id, next!.operation, next!.review, over, w.root);
      } finally { await w.root.all("ROLLBACK"); }
    }
    assert.deepEqual(await attempt(""), { id, registered: true }, "the unchanged case is accepted");
    for (const [what, change, over] of [
      ["the link has a receipt", `UPDATE public.roam_trip_links SET receipt='{}' WHERE id='${p.link}'`],
      ["the review was ended", `UPDATE public.roam_trip_links SET retired_by_request=${any} WHERE id='${p.link}'`],
      ["a request waits", party("pending")], ["a request was withdrawn", party("withdrawn")],
      ["the earlier operation is still reserved", "UPDATE public.roam_coord_operations SET state='reserved' WHERE operation='" + old.operation + "'"],
      ["the earlier operation was sent", "UPDATE public.roam_coord_operations SET state='submitted',receipt='{}' WHERE operation='" + old.operation + "'"],
      ["another operation of the link is reserved", `INSERT INTO public.roam_coord_operations${sent},${any},'${p.link}','c','reserved',NULL)`],
      ["the new operation has started", `INSERT INTO public.roam_coord_operations${sent},'${next!.operation}','${p.link}','${next!.review}','fenced',NULL)`],
      ["the earlier job has a receipt", `UPDATE public.roam_core_jobs SET receipt='{}' WHERE operation='${old.operation}'`],
      ["the earlier job belongs to another link", `UPDATE public.roam_core_jobs SET link=${any} WHERE operation='${old.operation}'`],
      ["the new job is taken", `UPDATE public.roam_core_jobs SET lease=${any} WHERE operation='${next!.operation}'`],
      ["the new review is not delegated", `DELETE FROM public.roam_delegations WHERE link='${p.link}'`],
      ["the pair is complete", mixed("status='completed'")], ["the pair has another Buddy operation", mixed(`rab=${any}`)],
      ["the pair has another coordinator", mixed(`principal=${any}`)], ["the pair has another organizer", mixed(`organizer=${any}`)],
      ["the pair has another request", mixed(`request=${any}`)], ["the pair replaces another one", mixed(`previous=${any}`)],
      ["a replacement follows the pair", `INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam,previous)
        VALUES (${any},'${p.s.trip}',${any},${any},1,'${p.item}','${p.s.booker}','${p.principal}',${any},${any},'${pair!.id}')`],
      ["the id is another pair's", `INSERT INTO public.trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
        VALUES ('${id}','${p.s.trip}',${any},${any},1,${any},'${p.s.booker}','${p.principal}',${any},${any})`],
      ["the Buddy operation was retired", `INSERT INTO public.trail_retired_replacements(id,rab,roam,previous,request,trip,organizer,stop,registration)
        VALUES (${any},'${p.rab}',${any},${any},'${p.request}','${p.s.trip}','${p.s.booker}','${p.item}','{}')`],
      ["another Buddy operation is named", "", { rab: randomUUID() }],
      ["another Buddy review is named", "", { rabReview: "b".repeat(64) }],
      ["the earlier Roam review is named", "", { roamReview: old.review }],
    ] as Array<[string, string, Json?]>) assert.deepEqual(await attempt(change, over), CONFLICT, what);
    assert.deepEqual(await attempt("", { generation: 2 }), { error: "forbidden" });
    assert.deepEqual(await x.row(p), [pair]);
    assert.equal(await job(old.operation), "queued");

    // A worker that is busy with the pair is not waited for.
    const busy = await w.hold("SELECT 1 FROM public.trail_mixed_recoveries WHERE id=$1 FOR UPDATE", [pair!.id]);
    try { assert.deepEqual(await x.register(p, id, next!.operation, next!.review), CONFLICT); } finally { await busy.release(); }
    assert.deepEqual(await x.register(p, id, next!.operation, next!.review), { id, registered: true });
  });

  it("does not move a pair whose request was sent, also not after it was withdrawn", async () => {
    const { p } = await dispatched("queued");
    await x.submit(p);
    const before = await x.row(p);
    assert.ok((await x.enqueue(p, randomUUID())).error);
    assert.deepEqual(await x.row(p), before);
    assert.equal((await x.withdraw(p)).outcome, "withdrawn");
    assert.ok((await x.enqueue(p, randomUUID())).error);
    assert.deepEqual(await x.row(p), before);
    assert.ok(await p.s.request(p.link), "still the one request");
  });

  it("rolls back to the exact 4283 body, keeps moved pairs working, refuses a second rollback, and installs again", async () => {
    const { p } = await dispatched(), next = await w.root.one<any>(CATALOG);
    await revoke(p); await consent(p);
    assert.equal((await x.enqueue(p, randomUUID())).registered, true);
    await refused(UNDO, /Roll back 4434 before 4429/);
    await paused(rollback(4434));
    await w.root.all(UNDO);
    assert.equal((await w.root.one<any>(CATALOG))[0], guardOf(LAYER));
    await refused(UNDO, /not the paired reapproval body/);
    await x.submit(p);
    assert.equal((await x.approve(p)).outcome, "approved");
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(CATALOG), next);
    await paused(migration(4434));
  });
});
