/** Exercise the actual recovery scripts in transactions that are always undone.
 * The negative controls deliberately omit only the guard under test.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { randomUUID } from "node:crypto";
import { before4434, roamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { pairWorld, pause } from "./trailPairWorld.ts";
import { releaseWorld } from "./bookingOwnerReleaseWorld.ts";
import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { ABOVE, bare, bodyOf, fixture, held, heldRollback, migration, restore4476Host, rollback, script } from "./proposalFixtures.ts";
import { buildApplyStatement, checksumOf, classifyMigration, planApply, type LedgerRow } from "../../../../../scripts/src/apply-migrations.ts";

const resumeScript = readFileSync(new URL("../../../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-resume.sql", import.meta.url), "utf8");
/** The statements of a script between its own BEGIN and COMMIT. Two scripts have a header before BEGIN. */
function inside(sql: string) {
  const from = /^BEGIN;$/m.exec(sql)!, to = sql.lastIndexOf("COMMIT;");
  assert.ok(from && to > from.index);
  return [sql.slice(0, from.index), sql.slice(from.index + 6, to), sql.slice(to + 7)] as const;
}
const fileOf = (n: number) => {
  const found = readdirSync(new URL("../../migrations/", import.meta.url)).filter(f => f.startsWith(`${n}_`));
  assert.equal(found.length, 1, `one migration ${n}`);
  return found[0]!;
};
const statements = (n: number) => inside(rollback(n))[1];
function part(n: number) {
  const sql = n === 4341 ? inside(resumeScript)[1] : statements(n);
  const guard = n === 4341 ? /DO \$verify\$[^]*?END \$verify\$;/ : /DO \$order\$[^]*?END \$order\$;/;
  const match = sql.match(guard);
  assert.ok(match, `missing dependency check in ${n}`);
  return match[0];
}
const unguarded = (n: number) => statements(n).replace(part(n), "");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Script, the refusals it owes, and what stands for "the later files were undone" where their own scripts are not run. */
const ORDER: [number, string[], string[]][] = [
  [4325, ["4327"], ["trip_invitation_response_once(jsonb,boolean)"]],
  [4326, ["4328", "4327"], ["trip_open_return_invite(uuid,uuid,uuid,text,jsonb)", "trip_invitation_response_once(jsonb,boolean)"]],
  [4327, ["4328"], ["trip_open_return_invite(uuid,uuid,uuid,text,jsonb)"]],
  [4328, ["4427", "4440", "4329"], ["trip_return_unanswered_records()", "trip_apply_departure(uuid,uuid,timestamptz)", "guard_trip_chat_access()"]],
  [4329, ["4440", "4442", "4443"], ["trip_apply_departure(uuid,uuid,timestamptz)", "resume_trip_chats_after_protection()", "resume_trip_chat_after_removal()"]],
  [4331, ["4348"], ["trail_host_admission_current(public.roam_parties)"]],
  [4333, ["4369", "4348"], ["trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)", "trail_host_admission_current(public.roam_parties)"]],
  [4340, ["4342"], ["reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)"]],
  [4343, ["4440"], ["trip_apply_departure(uuid,uuid,timestamptz)"]],
  [4348, ["4391"], ["roam_apply_block_endings(public.roam_trip_links)"]],
  [4359, ["4364"], ["event_claim_offer_withdrawal_pushes(uuid)"]],
  [4363, ["4434", "4391", "4369"], ["roam_end_unsubmitted(uuid,text)", "roam_apply_block_endings(public.roam_trip_links)", "trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)"]],
  [4370, ["4378", "4376"], ["erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)", "remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)"]],
  [4389, ["4391"], ["roam_apply_block_endings(public.roam_trip_links)"]],
  [4391, ["4434"], ["roam_end_unsubmitted(uuid,text)"]],
  [4402, ["4403", "4419"], ["account_deletion_checks_ready()", "account_booking_records_ready()"]],
  [4405, ["4421"], ["account_table_doors_ready()"]],
  [4406, ["4419"], ["account_booking_records_ready()"]],
  [4429, ["4434"], ["roam_end_unsubmitted(uuid,text)"]],
  [4440, ["4441"], ["queue_trip_departure_notice()"]],
  [4469, ["4479", "4475"], ["follow_pair_not_blocked()", "insert_trip_memory_once(jsonb)"]],
  [4451, ["4452"], ["safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)"]],
];

/** Script, and the later file whose receipt it refuses to leave behind. */
const ONCE: [number, number][] = [[4330, 4428], [4363, 4432]];

/** The files of December 28 and 29 that put functions back or drop them, and how many. 4471 and 4488 name theirs in a patch. */
const CHANGED_LATER: [number, number][] = [[4467, 5], [4469, 5], [4470, 8], [4471, 1], [4472, 8],
  [4473, 2], [4474, 1], [4475, 1], [4476, 6], [4477, 5], [4478, 2], [4479, 3], [4480, 2], [4481, 1], [4483, 1], [4484, 6], [4485, 1], [4486, 1], [4487, 1], [4488, 1], [4490, 1], [4501, 1]];
/** What has to come off before these can run. 4492 updates 4467, 4473 and 4474 update 4471, and 4475 and 4479 rely on the lock of 4469. */
const CHANGED_ABOVE: Readonly<Record<number, readonly number[]>> = { 4476: [4499], 4467: [4492], 4469: [4479, 4475], 4471: [4474, 4473] };
const replacedBy = (n: number) => [...new Set([...rollback(n).matchAll(/(?:DROP|CREATE OR REPLACE) FUNCTION public\.(\w+)\(/g)].map((m) => m[1]!))];
const earlierReviews = readFileSync(new URL("../fixtures/earlierBuddyReviewDesign.sql", import.meta.url), "utf8");

it("each guard checks an object the later file creates and its rollback removes", () => {
  for (const [n, laters, objects] of ORDER) {
    laters.forEach((later, i) => {
      const name = objects[i]!.slice(0, objects[i]!.indexOf("(")), text = part(n);
      assert.ok(text.includes(`to_regprocedure('public.${objects[i]}')`), `${n}: ${name}`);
      assert.ok(text.includes(`Roll back ${later} before ${n}`));
      assert.match(migration(Number(later)), new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(`));
      assert.match(rollback(Number(later)), new RegExp(`DROP FUNCTION (IF EXISTS )?[^;]*public\\.${name}\\(`), `${later} removes ${name}`);
    });
  }
});

/** Scripts that no other script waits for. Each is undone and restored on its own below. */
const ALONE = [4324, 4345, 4346, 4349, 4352, 4371, 4375, 4379, 4380, 4381, 4382, 4384, 4433];

// These scripts undo the whole file. A receipt left behind tells the planner that the protection is still there.
// 4336 and 4341 only pause: their objects stay, and applying the file again is not the way back. They keep their receipt.
it("a script that undoes a whole file also takes its receipt back", () => {
  const newer = readdirSync(new URL("../../../../../db/rollback/", import.meta.url)).map(f => Number(/^\d{4}-\d\d-\d\d-(\d{4})-.*-rollback\.sql$/.exec(f)?.[1])).filter(n => n >= 4394);
  assert.ok(newer.length >= 50 && [4407, 4408, 4410, 4411, 4412, 4413, 4414, 4415, 4426].every(n => newer.includes(n)));
  for (const n of [...ALONE, 4319, 4323, 4325, 4326, 4327, 4328, 4329, 4330, 4335, 4340, 4342, 4370, 4376, 4378, 4355, 4356, 4357, 4358, 4359, 4364, ...newer]) {
    // How a script spaces its SQL says nothing. Require each checksum-bound rollback to refuse a missing or different receipt.
    const sql = statements(n).replace(/--[^\n]*/g, "").replace(/\s+/g, " ").replace(/ ?= ?/g, "=");
    const own = `DELETE FROM public.schema_migration_ledger WHERE filename='${fileOf(n)}'`;
    const checked = ` AND checksum='${checksumOf(migration(n))}'; IF NOT FOUND THEN RAISE EXCEPTION`;
    if (n === 4414) {
      assert.ok(sql.includes(`${own} AND applied_by IN ('manual','ci')${checked}`), String(n));
    } else if ([4463, 4464, 4465, 4493, 4494, 4495, 4496, 4497, 4498, 4499, 4500].includes(n)) {
      assert.ok(sql.includes(own + checked), String(n));
    } else {
      assert.ok(sql.includes(`${own};`), String(n));
    }
  }
});

// 4505 has no approval and is in no chain. Its way back is held to the same rule.
it("the held script of 4505 asks for its receipt and for the strongest lock first, and then takes only that receipt", () => {
  const sql = bare(heldRollback(4505)).replace(/--[^\n]*/g, "").replace(/\s+/g, " ").replace(/ ?= ?/g, "=");
  const receipt = `filename='4505_safe_return_cancel_deadline.sql' AND checksum='${checksumOf(held(4505))}'`;
  assert.match(sql, new RegExp(`IF NOT EXISTS \\( SELECT FROM public\\.schema_migration_ledger WHERE ${receipt} \\) OR .* THEN RAISE EXCEPTION .* DROP TRIGGER`));
  assert.ok(sql.includes(`DELETE FROM public.schema_migration_ledger WHERE ${receipt};`));
  // With a weaker lock a running start is ended with a deadlock (safeReturnCancelDeadline.db.test.ts).
  assert.match(sql, /^ SET LOCAL lock_timeout='3s'; LOCK TABLE public\.safe_return_sessions IN ACCESS EXCLUSIVE MODE; /);
});

it("the digests are those of the files, and 4400 is recognised by the status its own rollback removes", () => {
  const answer = sha256(bodyOf(migration(4372), "rab_answer_open_request"));
  assert.ok(part(4372).includes(answer));
  assert.notEqual(sha256(bodyOf(migration(4374), "rab_answer_open_request")), answer);
  assert.equal(sha256(bodyOf(rollback(4374), "rab_answer_open_request")), answer, "the 4374 rollback brings 4372's body back");
  const manager = createHash("md5").update(bodyOf(migration(4358), "event_guard_manager_decision")).digest("hex");
  assert.ok(part(4358).includes(manager));
  assert.equal(createHash("md5").update(bodyOf(rollback(4418), "event_guard_manager_decision")).digest("hex"), manager, "the 4418 rollback brings 4358's body back");
  for (const fn of ["event_menu_qualified_signals", "event_menu_stamp_evidence"]) assert.ok(part(4341).includes(sha256(bodyOf(migration(4341), fn))), fn);
  const committed = readFileSync(new URL("../../scripts/lib/migrationSqlBlocks.ts", import.meta.url), "utf8");
  const reviewed = [...part(4341).slice(0, part(4341).indexOf("AS patched")).matchAll(/\('(public\.[^']+)','([0-9a-f]{64})'\)/g)];
  assert.equal(reviewed.length, 3);
  for (const [, signature, digest] of reviewed) assert.ok(committed.includes(`["${signature}", "${digest}"]`), signature);
  // 4400's rollback keeps the word in resolve_notification_dispatch on purpose. Only the check of the retry queue loses it.
  const checks = (sql: string) => [...sql.matchAll(/ADD CONSTRAINT push_retry_queue_status_check\s+CHECK \(([^;]*);/g)].map((m) => m[1]!);
  assert.deepEqual([checks(migration(4400)), checks(rollback(4400))].map((c) => c.map((x) => x.includes("accepted_unconfirmed"))), [[true], [false]]);
  assert.doesNotMatch(rollback(4400), /FUNCTION public\.resolve_notification_dispatch/);
  assert.match(part(4362), /conname='push_retry_queue_status_check'/);
});

describe("rollback scripts keep their order", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => {
    w = await bookingOwnerWorld("rollback_order");
    // Whether 4428 and 4432 have run is a receipt and nothing else, so the two databases may differ in it. This copy starts
    // without them. The cases that are about them write their own.
    await w.root.all("DELETE FROM public.schema_migration_ledger WHERE filename=ANY($1)", [ONCE.map(([, later]) => fileOf(later))]);
  });
  after(async () => { await w?.close(); });
  const exists = (signature: string) => w.root.one<boolean>("SELECT to_regprocedure($1) IS NOT NULL", [`public.${signature}`]);
  async function undone<T>(run: () => Promise<T>) {
    await w.root.all("BEGIN");
    try { return await run(); } finally { await w.root.all("ROLLBACK"); }
  }
  const refuses = (sql: string, why: RegExp) => undone(() => assert.rejects(w.script(sql), why));

  for (const [n, laters, objects] of ORDER) it(`${n} refuses while ${laters.join(" or ")} is installed, and its guard passes once they are gone`, async () => {
    for (const o of objects) assert.equal(await exists(o), true, o);
    await refuses(statements(n), new RegExp(`Roll back ${laters[0]} before ${n}`));
    await undone(async () => {
      for (const [i, o] of objects.entries()) {
        await w.script(`DROP FUNCTION public.${o} CASCADE`);
        if (i + 1 < objects.length) {
          await w.root.all("SAVEPOINT s");
          await assert.rejects(w.script(part(n)), new RegExp(`Roll back ${laters[i + 1]} before ${n}`));
          await w.root.all("ROLLBACK TO SAVEPOINT s");
        }
      }
      await w.script(part(n));
    });
  });

  // Not every script notices a newer one. The two pages for the operator say which do, and this keeps their lists true.
  it("the Roam pages say which scripts refuse out of turn and which run without a warning", async () => {
    const text = (name: string) => readFileSync(new URL(`../../../../../docs/qualification/roam/${name}.md`, import.meta.url), "utf8");
    const apply = text("apply-4428-4432"), recovery = text("coordinator-recovery");
    const list = (from: string, line: RegExp) => { const found = [...from.matchAll(line)]; assert.equal(found.length, 1, String(line)); return found[0]![1]!.match(/\d{4}/g)!.map(Number); };
    // Everything newer is installed here, so it is the turn of 4474 alone.
    const back = list(apply, /^(4474(?:, \d{4})+)\.$/gm).slice(1);
    const table = [...recovery.matchAll(/^\| \d+ \| \[(\d{4})\]/gm)].map((m) => Number(m[1])).slice(1), older = list(recovery, /^(4332(?:, \d{4})+ and \d{4}) come after 4333, in that order\./gm);
    const runs = new Map<number, boolean>();
    await undone(async () => {
      await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
        ON CONFLICT(flag) DO UPDATE SET enabled=false`);
      for (const n of new Set([...back, ...table, ...older])) {
        await w.root.all("SAVEPOINT s");
        try { await w.script(statements(n)); runs.set(n, true); }
        catch (e) { assert.equal((e as { code?: string }).code, "P0001", `${n}: ${String(e)}`); runs.set(n, false); }
        await w.root.all("ROLLBACK TO SAVEPOINT s");
      }
    });
    const that = (files: number[], run: boolean) => files.filter((n) => runs.get(n) === run);
    assert.deepEqual([list(apply, /^\| Refuses \| (.*) \|$/gm), list(apply, /^\| Runs, without a warning \| (.*) \|$/gm)], [that(back, false), that(back, true)], "apply-4428-4432.md");
    assert.deepEqual([list(recovery, /^Started while everything newer is still installed, these refuse: (.*)\.$/gm), list(recovery, /^These run without a warning: (.*)\.$/gm)],
      [that([...table, ...older], false), that([...table, ...older], true)], "coordinator-recovery.md");
  });

  // These two change rows once and leave nothing in the catalog. Their receipt says that they ran.
  for (const [n, later] of ONCE) it(`${n} refuses while the receipt of ${later} is there`, async () => {
    await undone(async () => {
      if (n === 4363) {
        await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
          ON CONFLICT(flag) DO UPDATE SET enabled=false`);
        for (const above of [4434, 4429, 4391, 4369]) await w.script(statements(above));
      }
      await w.script(part(n));
      await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,md5('synthetic'),'ci')", [fileOf(later)]);
      await assert.rejects(w.script(statements(n)), new RegExp(`Roll back ${later} before ${n}`));
    });
  });

  // The later file only changed the body of what the earlier one installs, so the check reads that body.
  for (const [n, laters] of Object.entries(ABOVE).map(([n, laters]) => [Number(n), laters] as const))
    it(`${n} refuses while ${laters.join(" or ")} is installed, and runs once that is undone`, () => undone(async () => {
      await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
        ON CONFLICT(flag) DO UPDATE SET enabled=false`);
      // 4333 checks its other successors first, and 4434 is on top of all of these.
      for (const above of n === 4333 ? [4474, 4473, 4471, 4441, 4440, 4434, 4429, 4391, 4369, 4368, 4363, 4353, 4348, 4343, 4334] : n === 4440 ? [4474, 4473, 4441] : [4434]) await w.script(statements(above));
      for (const later of [...laters].reverse()) {
        await w.root.all("SAVEPOINT s");
        await assert.rejects(w.script(statements(n)), new RegExp(`Roll back ${later} before ${n}`));
        await w.root.all("ROLLBACK TO SAVEPOINT s");
        await w.script(statements(later));
      }
      await w.script(statements(n));
    }));

  // 4473 and 4474 come off first: the rollback of 4471 knows only its own text.
  // Each of 4417, 4421 and 4471 changes other passages of the kernel, and nothing asks for an order between them.
  it("4417, 4421 and 4471 come off in any order, end at one text, and leave the way back of 4440 open", async () => {
    const kernel = () => w.root.one<string>("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_kernel_execute(jsonb)'::regprocedure");
    const ends = new Set<string>();
    for (const order of [[4471, 4417, 4421], [4417, 4471, 4421], [4421, 4471, 4417], [4417, 4421, 4471]]) await undone(async () => {
      await w.root.all("DELETE FROM public.trip_departure_notices"); // departures of other suites
      for (const n of [4474, 4473]) await w.script(statements(n));
      const installed = await kernel();
      for (const n of order) await w.script(statements(n));
      ends.add(await kernel());
      await w.root.all("SAVEPOINT s");
      await assert.rejects(w.script(statements(4471)), /4471 is not installed/);
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      for (const n of [4417, 4421, 4471]) await w.script(inside(migration(n))[1]);
      assert.equal(await kernel(), installed, `${order.join(", ")} and applied again`);
      for (const n of [...order, 4441, 4440]) await w.script(statements(n));
      assert.equal(await exists("trip_apply_departure(uuid,uuid,timestamptz)"), false);
    });
    assert.equal(ends.size, 1);
  });

  it("restoring the 4476 host consumes the 4499 receipt and refuses a conflicting one", () => undone(async () => {
    const filename = fileOf(4499);
    const restore = inside(restore4476Host())[1];
    await w.script(restore);
    assert.deepEqual(await w.root.all("SELECT 1 FROM public.schema_migration_ledger WHERE filename=$1", [filename]), []);
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by) VALUES ($1,$2,'ci')", [filename, checksumOf("changed")]);
    await assert.rejects(w.script(restore), /Missing or changed 4499 receipt/);
  }));

  // A script that puts an earlier body back must not lose what a later file made of the present one.
  for (const [n, count] of CHANGED_LATER) it(`${n} refuses when one of its functions was changed since, and goes through as it is`, () => undone(async () => {
    if (n === 4472 && !await exists("rb_cache_visible_review_rating(uuid)")) { // the part of 4472 that only the earlier design has
      await w.script(statements(4472));
      await w.script(earlierReviews);
      await w.script(inside(migration(4472))[1]);
    }
    for (const above of CHANGED_ABOVE[n] ?? []) {
      // The local bootstrap runs the SQL without the runner's receipts. Inside this
      // rolled-back transaction only, install the exact follow-up before recording it.
      // If a receipt exists, leave it untouched for the real rollback to validate.
      if (above === 4499) {
        const filename = fileOf(above);
        const found = await w.root.all("SELECT checksum FROM public.schema_migration_ledger WHERE filename=$1", [filename]);
        if (found.length === 0) {
          const sql = migration(above);
          await w.script(inside(sql)[1]);
          await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,$2,'ci')", [filename, checksumOf(sql)]);
        }
      }
      await w.script(statements(above));
    }
    const names: string[] = [];
    for (const name of n === 4471 ? ["trip_kernel_execute"] : n === 4488 ? ["trip_place_snapshot"] : replacedBy(n)) if (await w.root.one("SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1", [name])) names.push(name);
    assert.equal(names.length, count, names.join(", "));
    const refusesAfter = async (change: string, what: string) => {
      await w.root.all("SAVEPOINT s");
      await w.script(change);
      await assert.rejects(w.script(statements(n)), new RegExp(`is not the text of ${n}`), what);
      await w.root.all("ROLLBACK TO SAVEPOINT s");
    };
    for (const name of names) {
      const now = await w.root.one<string>("SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1", [name]);
      const later = now.replace(/\$function\$\s*$/, () => "\n-- a later rule\n$function$");
      assert.notEqual(later, now);
      await refusesAfter(later, name);
    }
    if (n === 4472) {
      const view = (await w.root.one<string>("SELECT pg_get_viewdef('public.rb_visible_review_ratings'::regclass)")).replace("WHERE (", "WHERE (true AND ");
      await refusesAfter(`CREATE OR REPLACE VIEW public.rb_visible_review_ratings WITH (security_invoker=true) AS ${view}`, "the view of the stars");
    }
    await w.script(statements(n));
  }));

  it("CONTROL: without the checks 4340, 4326 and 4372 run in the wrong order and leave a broken caller", async () => {
    await undone(async () => {
      await w.script(unguarded(4340));
      assert.equal(await exists("reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)"), true);
      assert.equal(await exists("reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)"), false);
    });
    await undone(async () => {
      await w.script(unguarded(4326));
      assert.equal(await exists("trip_invitation_response_once(jsonb,boolean)"), true);
    });
    await undone(async () => {
      await w.script(unguarded(4372));
      assert.equal(await exists("rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)"), false);
    });
  });

  for (const n of ALONE) it(`the planner restores ${n} after its own rollback`, () => undone(async () => {
    const filename = fileOf(n), sql = migration(n);
    const plan = async () => planApply([{ filename, sql }], await w.root.all<LedgerRow>(
      "SELECT filename, checksum, applied_by FROM public.schema_migration_ledger WHERE filename=$1", [filename]));
    await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
      ON CONFLICT(flag) DO UPDATE SET enabled=false`);
    await w.root.all(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by)
      VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by='ci'`, [filename, checksumOf(sql)]);
    assert.deepEqual((await plan()).pending, []);
    await w.script(statements(n));
    assert.deepEqual((await plan()).pending, [filename]);
    await w.script(inside(sql)[1]);
  }));

  it("CONTROL: without the checks a file that comes back takes away what a later one had changed in it", async () => {
    const shape = `SELECT md5(concat_ws('|',
      pg_get_functiondef('public.refuse_buddy_booking_during_deletion()'::regprocedure),
      pg_get_functiondef('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)'::regprocedure),
      pg_get_functiondef('public.roam_calendar(uuid,text,uuid)'::regprocedure),
      (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='public.message_threads'::regclass AND conname='chk_thread_context'),
      (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid='public.rab_finance_followups'::regclass AND tgname='rab_show_followup')))`;
    const installed = await w.root.one<string>(shape);
    for (const [first, n] of [[[4411, 4403], 4402], [[], 4369], [[], 4389], [[], 4405], [[], 4406]] as const) await undone(async () => {
      for (const earlier of first) await w.script(statements(earlier));
      await w.script(unguarded(n));
      await w.script(inside(migration(n))[1]);
      assert.notEqual(await w.root.one<string>(shape), installed, String(n));
    });
  });

  // 4380 records each review that is already released as delivered when it is applied. A credit still owed would be lost.
  it("4380 waits while a released review is owed its credit, and goes through once it was given or given up", async () => {
    const buddy = seedUser("review_buddy"), traveler = seedUser("review_traveler"), profile = randomUUID();
    const unchecked = (sql: string) => w.script(`SET LOCAL session_replication_role = replica; ${sql} SET LOCAL session_replication_role = origin;`);
    const review = async (blind: string) => {
      const id = randomUUID(), booking = randomUUID();
      await unchecked(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status,completed_at)
          VALUES('${booking}','${profile}','${traveler}',current_date-1,1,'Testville','food','completed',now()-interval '1 day');
        INSERT INTO public.rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,body,is_public,moderation_status,blind_until)
          VALUES('${id}','${booking}','${traveler}','${buddy}','traveler',5,'synthetic',true,'approved',now()+interval '${blind}');`);
      return id;
    };
    const receipts = () => w.root.all("SELECT review_id, last_outcome, completed_at IS NOT NULL AS done FROM public.rab_review_effects WHERE review_id IN (SELECT id FROM public.rent_buddy_reviews WHERE reviewee_id=$1)", [buddy]);
    const refused = async (owed: number) => {
      const kept = await receipts();
      await w.root.all("SAVEPOINT s");
      await assert.rejects(w.script(statements(4380)), new RegExp(`ROLLBACK REFUSED \\(4380\\): ${owed} released review`));
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      assert.deepEqual(await receipts(), kept, "a refusal keeps what is owed");
    };
    /** The worker's own two calls. */
    const claim = async () => (await w.root.one<{ reviewId: string } | null>("SELECT public.rab_claim_review_effects(NULL)"))?.reviewId;
    const deliver = async (id: string, stages = ["trust", "passport"]) => { for (const stage of stages) assert.equal(await w.root.one("SELECT public.rab_settle_review_effect($1,$2,'synthetic')", [id, stage]), true); };
    await undone(async () => {
      await unchecked(`INSERT INTO public.rent_buddy_profiles(id,user_id,city) VALUES('${profile}','${buddy}','Testville');`);
      await review("1 hour");
      await w.root.all("SAVEPOINT blind");
      await w.script(statements(4380)); // its time has not come: nothing is owed for it
      await w.root.all("ROLLBACK TO SAVEPOINT blind");

      const first = await review("-2 hours"), second = await review("-1 hour");
      await refused(2);
      assert.equal(await claim(), first);
      await deliver(first, ["trust"]);
      await refused(2);
      await deliver(first, ["passport"]);
      await refused(1);

      // What cannot be delivered, because an owner is switched off or a hold stands, does not keep the script away for good.
      await w.root.all("SAVEPOINT given_up");
      await w.script("SET LOCAL rumazi.review_effects_given_up = 'on'");
      await w.script(statements(4380));
      await w.root.all("ROLLBACK TO SAVEPOINT given_up");

      assert.equal(await claim(), second);
      await deliver(second);
      await w.script(statements(4380));
      await w.script(inside(migration(4380))[1]);
      assert.deepEqual((await receipts()).map((r: any) => [r.last_outcome, r.done]), [["preexisting", true], ["preexisting", true]], "both had been given");
    });
  });

  it("4342 then 4340 goes through", () => undone(async () => {
    await w.script(statements(4342));
    await w.script(statements(4340));
    assert.equal(await exists("reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)"), false);
  }));

  it("4372 refuses while 4467 is installed, then the body of 4374, and drops its own", async () => {
    await refuses(statements(4372), /Roll back 4467 before 4372/);
    await refuses(statements(4467), /is not the text of 4467/);
    await undone(async () => {
      await w.script(statements(4492));
      await w.script(statements(4467));
      await assert.rejects(w.script(statements(4372)), /Roll back 4374 before 4372/);
    });
    await undone(async () => {
      await w.script(statements(4492));
      await w.script(statements(4467));
      const body = await w.root.one<string>("SELECT pg_get_functiondef('public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)'::regprocedure)");
      const now = bodyOf(migration(4374), "rab_answer_open_request");
      assert.equal(body.split(now).length, 2, "fixture check: 4374's body is installed");
      await w.script(body.replace(now, () => bodyOf(migration(4372), "rab_answer_open_request")));
      await w.script(statements(4372));
      assert.equal(await exists("rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)"), false);
    });
  });

  it("4358 refuses the body of 4418, and goes through after its rollback", async () => {
    await refuses(statements(4358), /Roll back 4418 before 4358/);
    await undone(async () => {
      await w.script(statements(4418));
      await w.script(statements(4358));
      assert.equal(await exists("event_guard_manager_decision()"), false);
    });
  });

  it("4362 refuses while 4400 is installed or a push waits for its retry", async () => {
    await refuses(statements(4362), /Roll back 4400 before 4362/);
    const user = seedUser("rollback_retry");
    await undone(async () => {
      await w.script(statements(4400));
      assert.match(await w.root.one<string>("SELECT prosrc FROM pg_proc WHERE oid='public.resolve_notification_dispatch(uuid,uuid,text,text)'::regprocedure"), /accepted_unconfirmed/, "4400's rollback leaves its rule");
      for (const status of ["queued", "processing"]) {
        await w.root.all("SAVEPOINT s");
        await w.root.all("INSERT INTO public.push_retry_queue(user_id,status) VALUES ($1,$2)", [user, status]);
        await assert.rejects(w.script(part(4362)), /1 push retry\(ies\) still queued or processing/);
        await w.root.all("ROLLBACK TO SAVEPOINT s");
      }
      await w.root.all("INSERT INTO public.push_retry_queue(user_id,status) VALUES ($1,'sent')", [user]);
      assert.equal(await exists("notification_insert_unless_duplicate(jsonb,jsonb,jsonb)"), true);
      await w.script(statements(4362));
      assert.equal(await exists("notification_insert_unless_duplicate(jsonb,jsonb,jsonb)"), false, "the whole guarded rollback goes through after the real 4400 rollback");
    });
  });

  it("4341 preserves reviewed non-event exposure at the emerging cutoff", async () => {
    // Run the actual retrieval clauses against the same six canonical inputs.
    // The old 4265 reader was renamed in 4288. Compare it with the installed owner.
    const earlier = bodyOf(migration(4265), "read_discovery_menu_shadow");
    const installed = await w.root.one<string>(`SELECT prosrc FROM pg_proc WHERE oid=
      'public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer)'::regprocedure`);
    const candidates = ["place", "trail", "roam"].flatMap(kind => [19, 20].map(n => ({ kind, id: randomUUID(), n })));
    async function emerging(body: string) {
      const from = body.indexOf("), ", body.indexOf("FROM jsonb_each_text(c.interests)) weights"));
      const to = body.indexOf("), ordered AS (", from);
      assert.ok(from > 0 && to > from);
      return w.root.all(`WITH canonical AS (
          SELECT id, kind, n AS exposures, ARRAY['emerging']::text[] channels,
            0 AS total, 0 AS affinity, 1 AS quality_bp, id::text AS tie
          FROM jsonb_to_recordset($1) AS candidate(id uuid,kind text,n int)
        ${body.slice(from, to).replaceAll("p_now", "1800000000::bigint")})
        SELECT kind,exposures FROM hits JOIN canonical USING(id) ORDER BY kind`, [JSON.stringify(candidates)]);
    }
    assert.match(installed, /event_menu_qualified_signals/);
    const expected = ["place", "roam", "trail"].map(kind => ({ kind, exposures: 19 }));
    assert.deepEqual(await emerging(earlier), expected);
    assert.deepEqual(await emerging(installed), expected);
  });

  it("the 4349 rollback brings back both original comparisons, and applied again it closes the helper and the command history", () => undone(async () => {
    const helper = "public.trail_review_binding_matches(uuid,jsonb,jsonb)";
    /** Both files name the digest each owner must have before they change it: the originals in the migration, the installed ones here. */
    const digests = (sql: string) => {
      const found = [...sql.matchAll(/\('(public\.[^']+)'::regprocedure,\s*'([0-9a-f]{64})'/g)].map((m) => [m[1]!, m[2]!] as const);
      assert.deepEqual(found.map(([fn]) => fn), ["public.trail_request_current(public.trail_itinerary_requests,bigint)", "public.open_trail_itinerary(uuid,uuid,uuid,jsonb)"]);
      return found.map(([, digest]) => digest);
    };
    const original = digests(migration(4349)), changed = digests(rollback(4349));
    const owners = () => w.root.all<{ body: string; rest: string }>(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') body,
        concat_ws('|',pg_get_userbyid(proowner),prosecdef,provolatile,proconfig,proacl) rest
      FROM unnest(ARRAY['public.trail_request_current(public.trail_itinerary_requests,bigint)','public.open_trail_itinerary(uuid,uuid,uuid,jsonb)'])
        WITH ORDINALITY f(fn,n) JOIN pg_proc ON oid=fn::regprocedure ORDER BY n`);
    const usable = () => w.root.all(`SELECT r AS role, has_function_privilege(r,$1::regprocedure,'EXECUTE') AS helper,
        has_any_column_privilege(r,'public.trip_command_receipts','SELECT') AS receipts, has_any_column_privilege(r,'public.trip_events','SELECT') AS events
      FROM unnest(ARRAY['anon','authenticated']) r`, [helper]);
    const closed = ["anon", "authenticated"].map((role) => ({ role, helper: false, receipts: false, events: false }));
    const definition = () => w.root.one<string>(`SELECT concat_ws('|',pg_get_functiondef(oid),pg_get_userbyid(proowner),proacl) FROM pg_proc WHERE oid=$1::regprocedure`, [helper]);

    const installed = await owners(), complete = await definition();
    assert.deepEqual(installed.map((o) => o.body), changed);
    assert.match(complete, /SECURITY DEFINER\s+SET search_path TO 'pg_catalog'/);
    assert.deepEqual(await usable(), closed);

    await w.script(statements(4349));
    const back = await owners();
    assert.deepEqual(back.map((o) => o.body), original, "both owners compare for equality again");
    assert.deepEqual(back.map((o) => o.rest), installed.map((o) => o.rest), "owner, rights, search path and grants stay");
    assert.equal(await exists("trail_review_binding_matches(uuid,jsonb,jsonb)"), false);
    // A second run finds the originals, not what it undoes, and changes nothing.
    await w.root.all("SAVEPOINT s");
    await assert.rejects(w.script(statements(4349)), /4349 unexpected owner/);
    await w.root.all("ROLLBACK TO SAVEPOINT s");

    await w.script(inside(migration(4349))[1]);
    assert.deepEqual(await owners(), installed);
    assert.equal(await definition(), complete);
    assert.deepEqual(await usable(), closed);
  }));

  it("the 4341 resume opens the reviewed function, and refuses a changed or exposed one", async () => {
    const SIGNALS = "public.event_menu_qualified_signals(uuid[],bigint,bigint)";
    const [, resume] = inside(resumeScript);
    const unchecked = resume.replace(part(4341), "");
    const callable = () => w.root.one<boolean>("SELECT has_function_privilege('service_role',$1::regprocedure,'EXECUTE')", [SIGNALS]);
    await undone(async () => {
      await w.script(statements(4341));
      assert.equal(await callable(), false);
      await w.script(resume);
      assert.equal(await callable(), true);
    });
    for (const drift of [
      `ALTER FUNCTION ${SIGNALS} SET search_path=public`,
      "ALTER FUNCTION public.publish_event_menu(text,uuid,uuid,uuid,jsonb) SET work_mem='8MB'",
      "GRANT EXECUTE ON FUNCTION public.read_discovery_menu_catalog(uuid,uuid,text,uuid,text,bigint,integer,integer) TO authenticated",
    ]) await undone(async () => {
      await w.script(statements(4341));
      await w.script(drift);
      await w.root.all("SAVEPOINT s");
      await w.script(unchecked);
      assert.equal(await callable(), true, "CONTROL: without the checks it opens without a look");
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      await assert.rejects(w.script(resume), /Unexpected event menu owner/);
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      assert.equal(await callable(), false);
    });
  });

  it("the 4336 pause closes all seven event list calls, and its resume opens the reviewed ones and refuses a changed or exposed one", async () => {
    const resume = inside(script("2026-12-16-4336-event-menu-audience-resume"))[1], check = /DO \$verify\$[^]*?END \$verify\$;/;
    const calls = [...resume.matchAll(/\('(public\.[^']+)'::regprocedure/g)].map((m) => m[1]!);
    assert.equal(calls.length, 7);
    const open = () => w.root.one<number>("SELECT count(*)::int FROM unnest($1::text[]) f WHERE has_function_privilege('service_role',f::regprocedure,'EXECUTE')", [calls]);
    await undone(async () => {
      assert.equal(await open(), 7);
      await w.script(statements(4336));
      assert.equal(await open(), 0);
      await w.script(resume);
      assert.equal(await open(), 7);
    });
    const LIST = calls.find((f) => f.includes("event_menu_legacy_list"))!, SAVE = calls.find((f) => f.includes("event_menu_owned_save"))!;
    const list = await w.root.one<string>("SELECT pg_get_functiondef($1::regprocedure)", [LIST]);
    const minutes = list.replace("interval '5 minutes'", "interval '5 hours'");
    assert.notEqual(minutes, list);
    for (const drift of [
      minutes,
      `ALTER FUNCTION ${SAVE} SET search_path=public`,
      `ALTER FUNCTION ${SAVE} SECURITY DEFINER`,
      `GRANT EXECUTE ON FUNCTION ${LIST} TO authenticated`,
    ]) await undone(async () => {
      await w.script(statements(4336));
      await w.script(drift);
      await w.root.all("SAVEPOINT s");
      await w.script(resume.replace(check, ""));
      assert.equal(await open(), 7, "CONTROL: without the check it opens without a look");
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      await assert.rejects(w.script(resume), /Unexpected event menu owner/, drift.slice(0, 120));
      await w.root.all("ROLLBACK TO SAVEPOINT s");
      assert.equal(await open(), 0);
    });
  });
});

const DISPATCH = [4323, 4330, 4331, 4332, 4333, 4334, 4343, 4348, 4353, 4363, 4368, 4369, 4391, 4428, 4429, 4430, 4431, 4432, 4434, 4440, 4441, 4471, 4473, 4474];
const DEADLINES = [4372, 4373, 4374, 4467, 4492];
const FILING = [4350, 4351, 4390];
const INVITATIONS = [4325, 4326, 4327, 4328, 4329, 4427, 4440, 4441, 4442, 4443, 4471, 4473, 4474];
const TIMERS = [4360, 4361];
const EVENTS = [4356, 4357, 4358, 4359, 4364, 4418];
const OPTIONS = [4319, 4335, 4340, 4342];
const ACCOUNTS = [4370, 4376, 4378];

for (const chain of [DISPATCH, DEADLINES, FILING, INVITATIONS, TIMERS, EVENTS, OPTIONS, ACCOUNTS]) {
  it(`the planner restores every reversed protection starting at ${chain[0]} before work resumes`, { skip: !HAVE_DB }, async () => {
    const w = await bookingOwnerWorld("restore");
    try {
      const disk = chain.map(n => {
        const filename = fileOf(n);
        return { filename, sql: migration(n) };
      });
      const files = disk.map(m => m.filename);
      const plan = async () => planApply(disk, await w.root.all<LedgerRow>(
        "SELECT filename, checksum, applied_by FROM public.schema_migration_ledger WHERE filename=ANY($1)", [files]));
      for (const { filename, sql } of disk) {
        await w.root.all(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by)
          VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by='ci'`,
          [filename, checksumOf(sql)]);
      }
      await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
        ON CONFLICT(flag) DO UPDATE SET enabled=false`);
      const before = await plan();
      assert.deepEqual(before.pending, []);
      assert.deepEqual(before.drifted, []);
      const [refused, reason] = chain === DISPATCH ? [4333, /Roll back 4369 before 4333/] as const
        : chain === FILING ? [4350, /Roll back 4390 before 4350/] as const
        : chain === INVITATIONS ? [4327, /Roll back 4328 before 4327/] as const
        : chain === OPTIONS ? [4340, /Roll back 4342 before 4340/] as const
        : chain === ACCOUNTS ? [4370, /Roll back 4378 before 4370/] as const
        : chain === EVENTS ? [4359, /Roll back 4364 before 4359/] as const
        : chain === TIMERS ? [4360, /Roll back 4361 before removing/] as const
        : [4373, /Roll back 4374 before 4373/] as const;
      await assert.rejects(w.script(rollback(refused)), reason);
      await w.script("ROLLBACK");
      assert.deepEqual(await plan(), before, "a refusal preserves every receipt");

      if (chain === FILING) await w.script("SET rumazi.roam_delivery_paused = 'on'");
      if (chain === INVITATIONS) await w.root.all("DELETE FROM public.message_threads WHERE thread_type='trip'"); // other suites leave returned travelers without a chat
      if (chain.includes(4441)) await w.root.all("DELETE FROM public.trip_departure_notices"); // departures of other suites
      for (let i = chain.length - 1; i >= 0; i--) {
        await w.script(rollback(chain[i]!));
        assert.deepEqual((await plan()).pending, files.slice(i), `after reversing ${chain[i]}`);
      }
      for (const [i, { filename, sql }] of disk.entries()) {
        const step = classifyMigration(sql, filename);
        if (step.kind === "refuse") assert.fail(`planner refused ${filename}`);
        await w.script(buildApplyStatement({ filename, body: step.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "synthetic" }));
        if (step.postconditions) await w.script(step.postconditions);
        assert.deepEqual((await plan()).pending, files.slice(i + 1));
        assert.equal(await w.root.one("SELECT enabled FROM public.feature_flags WHERE flag='shared_moments_enabled'"), false);
      }
      assert.deepEqual(await plan(), before);
    } finally { await w.close(); }
  });
}

it("related proposals install, reverse and reapply together in a paused database", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("combined");
  try {
    await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false)
      ON CONFLICT(flag) DO UPDATE SET enabled=false`);
    // Numbers are migrations, which the clone has already. Names are proposals.
    const steps: (number | string)[] = [
      4428, 4429, 4430, 4431, 4432, 4433, 4434,
      4442, 4443, 4453,
      4451, 4452, "postcardShellDraft", "eventAudience",
    ];
    const forward = (step: number | string) => typeof step === "number" ? migration(step) : fixture(step + "Proposal");
    const back = (step: number | string) => typeof step === "number" ? rollback(step) : fixture(step + "RollbackProposal");
    async function install() {
      for (const step of steps) await w.script(forward(step));
      assert.equal(await w.root.one("SELECT to_regclass('public.trip_plan_items_telegraph_card_once') IS NOT NULL"), true);
      assert.equal(await w.root.one("SELECT count(*)::int FROM pg_enum WHERE enumtypid='public.event_visibility'::regtype AND enumlabel IN ('circle','trip')"), 2);
      assert.equal(await w.root.one("SELECT enabled FROM public.feature_flags WHERE flag='shared_moments_enabled'"), false);
    }
    for (const step of [...steps].reverse()) if (typeof step === "number") await w.script(back(step));
    await install();
    for (const step of [...steps].reverse()) await w.script(back(step));
    assert.equal(await w.root.one("SELECT to_regclass('public.trip_plan_items_telegraph_card_once') IS NULL"), true);
    await install();
  } finally { await w.close(); }
});

/** The drain checks of 4332 and 4331 come right after the order check, which asks for this function of 4348. With it gone each
 *  script answers for itself. In the real order 4434 comes off first and ends what is queued: the case after `drains`. */
const ONLY_DRAIN = "DROP FUNCTION public.trail_host_admission_current(public.roam_parties) CASCADE";
it("queued and leased requests survive a refused dispatch rollback", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("request_drain");
  try {
    const r = await roamWorld(w);
    const s = await r.stop();
    const pause = () => w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='shared_moments_enabled'");
    for (const leased of [false, true]) {
      if (leased) {
        await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='shared_moments_enabled'");
        const claimed = await r.service.one<{ operation: string }>("SELECT public.roam_core_claim($1,$2)", [s.principal, randomUUID()]);
        assert.equal(claimed.operation, s.operation);
      }
      const before = await s.durable();
      await pause();
      for (const n of [4332, 4331]) {
        await w.root.all("BEGIN");
        try {
          await w.script(ONLY_DRAIN);
          await assert.rejects(w.script(statements(n)), new RegExp("Drain dispatch .* " + n));
        } finally { await w.root.all("ROLLBACK"); }
        assert.deepEqual(await s.durable(), before);
      }
    }
  } finally { await w.close(); }
});

it("the 4466 rollback gives way to map tiles that are being stored", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("tile_race");
  try {
    await w.script(held(4466)); // not approved, so the chain of the harness does not have it
    const tile = JSON.stringify([{ tile_key: "14/1/1", build: "20261220", data_date: "2026-12-19", payload: "x" }]);
    const newer = tile.replace("20261220", "20261221");
    const stored = () => w.root.one<number>("SELECT public.store_discovery_osm_tiles($1::jsonb)", [tile]);
    assert.equal(await stored(), 1);
    /** A store that has locked its table and waits for its row, and the rollback behind it. */
    async function beside() {
      const row = await w.hold("SELECT FROM public.discovery_osm_catalog FOR UPDATE"), [storing, undoing] = [await w.session("owner"), await w.session("owner")];
      const store = storing.one("SELECT public.store_discovery_osm_tiles($1::jsonb)", [newer]).catch((e) => String(e.message));
      await w.waitingOnLock(storing.pid);
      const undo = undoing.client.query(heldRollback(4466)).then(() => "ran", async (e) => { await undoing.all("ROLLBACK"); return String(e.message); });
      await w.waitingOnLock(undoing.pid);
      return { row, store, undo };
    }
    const late = await beside();
    assert.match(await late.undo, /canceling statement due to lock timeout/);
    await late.row.release();
    assert.equal(await late.store, 1, "the rollback gave up, and the tile is stored");
    await w.root.all("UPDATE public.discovery_osm_catalog SET build='20261220'");

    const soon = await beside();
    await w.root.all("SELECT pg_sleep(1.3)"); // a deadlock would be found after a second
    await soon.row.release();
    assert.equal(await soon.store, 1, "the store ends first");
    assert.equal(await soon.undo, "ran");
    assert.equal(await w.root.one("SELECT to_regclass('public.discovery_osm_catalog')"), null);
  } finally { await w.close(); }
});

it("the 4472 rollback never finishes beside a review policy that is being stored", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("policy_race");
  try {
    if (await w.root.one("SELECT to_regprocedure('public.rb_cache_visible_review_rating(uuid)') IS NULL")) {
      for (const sql of [rollback(4472), earlierReviews, migration(4472)]) await w.script(sql);
    }
    const [undoing, operator, holder] = [await w.session("owner"), await w.session("owner"), await w.session("owner")];
    const pid = (s: typeof undoing) => s.one<number>("SELECT pg_backend_pid()");
    const [undoingPid, operatorPid] = [await pid(undoing), await pid(operator)];
    const store = () => operator.all(`INSERT INTO public.rab_review_policies(market,service,version,approval_reference,effective_from,release_on_pair,delay_seconds)
      VALUES ('synthetic','svc','rab-review-v1.0','local exercise only',now(),true,604800)`);
    /** The table for which this session waits. */
    async function waitsFor(waiting: number) {
      for (let n = 0; n < 100; n++) {
        const table = await w.root.one<string | null>("SELECT (SELECT relation::regclass::text FROM pg_locks WHERE pid=$1 AND NOT granted AND relation IS NOT NULL)", [waiting]);
        if (table) return table.replace(/^public\./, "");
        await new Promise((ok) => setTimeout(ok, 20));
      }
      return null;
    }
    const state = () => w.root.all(`SELECT (SELECT count(*)::int FROM public.rab_review_policies WHERE market='synthetic') policies,
      to_regprocedure('public.rab_set_public_rating(uuid)') IS NOT NULL installed`);

    // The policy came first and is not committed yet: the rollback waits for it, sees it and refuses.
    await operator.all("BEGIN"); await store();
    let end = undoing.all(rollback(4472)).then(() => "ran", (e) => String(e.message));
    assert.equal(await waitsFor(undoingPid), "rab_review_policies");
    await operator.all("COMMIT");
    assert.match(await end, /a review policy is on record/);
    await undoing.all("ROLLBACK");
    assert.deepEqual(await state(), [{ policies: 1, installed: true }]);
    await w.root.all("DELETE FROM public.rab_review_policies WHERE market='synthetic'");

    // The rollback came first and waits for a review that is being written: the policy waits until it is over.
    await holder.all("BEGIN; LOCK TABLE public.rent_buddy_reviews IN ROW EXCLUSIVE MODE");
    end = undoing.all(rollback(4472)).then(() => "ran", (e) => String(e.message));
    assert.equal(await waitsFor(undoingPid), "rent_buddy_reviews");
    const stored = store();
    stored.catch(() => {});
    assert.equal(await waitsFor(operatorPid), "rab_review_policies");
    await holder.all("COMMIT");
    assert.equal(await end, "ran");
    // It has waited, and the trigger that the rollback brings back would publish too early: no policy until 4472 is there again.
    await assert.rejects(stored, /4472 has to be applied again before a review policy is approved/);
    assert.deepEqual(await state(), [{ policies: 0, installed: false }]);
  } finally { await w.close(); }
});

/** The dispatch files newest first, down to and including 4331, in one transaction that is undone. */
async function dispatchUndone(w: World, check: () => Promise<void> = async () => {}) {
  await pause(w);
  await w.root.all("BEGIN");
  try {
    for (const file of [...DISPATCH].reverse()) if (file >= 4331) await w.script(statements(file));
    await check();
  } finally { await w.root.all("ROLLBACK"); await pause(w, false); }
}
async function drains(w: World, why: string) {
  for (const n of [4332, 4331]) {
    await pause(w);
    await w.root.all("BEGIN");
    try {
      await w.script(ONLY_DRAIN);
      await assert.rejects(w.script(statements(n)), new RegExp(`Drain dispatch .* ${n}`), `${n}: ${why}`);
    } finally { await w.root.all("ROLLBACK"); await pause(w, false); }
  }
}

it("a job that ended without a certain outcome stops the dispatch rollback only while something of it is open", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("uncertain_job");
  try {
    const r = await roamWorld(w), s = await r.stop(), claim = randomUUID();
    assert.equal((await r.service.one<{ operation: string }>("SELECT public.roam_core_claim($1,$2)", [s.principal, claim])).operation, s.operation);
    assert.equal(await r.service.one("SELECT public.roam_core_finish_outcome($1,$2,'needs_review',NULL)", [s.operation, claim]), "needs_review");
    const rows = () => w.root.all("SELECT to_jsonb(j) job,to_jsonb(n) native FROM public.roam_core_jobs j LEFT JOIN public.roam_coord_operations n USING (operation) WHERE j.operation=$1", [s.operation]);
    const final = await rows();
    assert.deepEqual([final[0]!.job.state, final[0]!.job.lease, final[0]!.job.receipt, final[0]!.native.state, final[0]!.native.receipt], ["needs_review", null, null, "fenced", null]);
    const goes = () => dispatchUndone(w, async () => {
      assert.equal(await w.root.one("SELECT to_regprocedure('public.roam_request_recorded(uuid,jsonb)') IS NULL"), true);
      // 4434 takes its two columns with it.
      assert.deepEqual(await rows(), final.map(({ job: { enqueued_at: _queued, unsent_reason: _reason, ...job }, native }) => ({ job, native })));
    });
    await goes();

    const native = "UPDATE public.roam_coord_operations SET %s WHERE operation=$1", job = "UPDATE public.roam_core_jobs SET %s WHERE operation=$1";
    for (const [why, sql, change, back] of [
      ["reserved", native, "state='reserved'", "state='fenced'"],
      ["submitted", native, `state='submitted',receipt='{"actionKey":"x"}'`, "state='fenced',receipt=NULL"],
      ["a fenced operation with a receipt", native, `receipt='{"actionKey":"x"}'`, "receipt=NULL"],
      ["fenced for another review", native, "review=review||'x'", "review=left(review,-1)"],
      ["a receipt on the job", job, `receipt='{"actionKey":"x"}'`, "receipt=NULL"],
      ["leased", job, `lease='${claim}'`, "lease=NULL"],
    ] as const) {
      // 4434 lets nobody make these states any more. Rows from before it can be in them, so they are written past its trigger.
      const older = (set: string) => w.script(`SET session_replication_role=replica; ${sql.replace("%s", set).replace("$1", `'${s.operation}'`)}; RESET session_replication_role`);
      await older(change);
      await drains(w, why);
      await older(back);
      assert.deepEqual(await rows(), final, why);
    }
    await w.script(`CREATE TABLE public.test_kept AS SELECT * FROM public.roam_coord_operations WHERE operation='${s.operation}';
      DELETE FROM public.roam_coord_operations WHERE operation='${s.operation}'`);
    await drains(w, "no native operation");
    await w.script("INSERT INTO public.roam_coord_operations SELECT * FROM public.test_kept");

    // The booker asks the host directly. Those seats are open until the host answers and the outing is over, or they are given back.
    assert.ok((await s.action(s.booker, "submit", { checkpoint: 1 })).receipt);
    await drains(w, "a request at the host");
    assert.equal((await s.approve()).outcome, "approved");
    await drains(w, "approved seats");
    assert.equal((await s.command(s.booker, { action: "withdraw", requestId: s.link })).outcome, "withdrawn");
    await goes();
  } finally { await w.close(); }
});

it("the dispatch files come off in their real order when no worker ever took a handover", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("never_taken");
  try {
    const r = await roamWorld(w), stops: Record<string, Stop> = {};
    await before4434(w, async () => { stops.installed = await r.stop(); }); // the installation of 4434 closes it
    stops.expired = await r.stop();
    await w.root.all("UPDATE public.roam_core_jobs SET enqueued_at=enqueued_at-interval '16 minutes' WHERE operation=$1", [stops.expired.operation]);
    assert.deepEqual(await r.service.one("SELECT public.roam_core_claim($1,$2)", [stops.expired.principal, randomUUID()]), {});
    stops.coordinator = await r.stop();
    await w.root.all("UPDATE public.roam_trip_coordinators SET principal=$2 WHERE trip=$1", [stops.coordinator.trip, stops.coordinator.outsider]);
    stops.hosts = await r.stop();
    await w.root.all("UPDATE public.roam_occurrences SET cohosts=ARRAY[$2::uuid] WHERE id=$1", [stops.hosts.outing, stops.hosts.outsider]);
    const rows = (s: Stop) => w.root.all("SELECT j.state,j.lease,n.state native,n.link,n.review=j.review same,n.receipt FROM public.roam_core_jobs j LEFT JOIN public.roam_coord_operations n USING (principal,operation) WHERE j.operation=$1", [s.operation]);
    const closed = (s: Stop) => [{ state: "needs_review", lease: null, native: "fenced", link: s.link, same: true, receipt: null }];
    for (const [why, s] of Object.entries(stops)) assert.equal((await rows(s))[0]!.state, "needs_review", why);
    stops.queued = await r.stop(); // the rollback of 4434 closes this one
    assert.equal((await rows(stops.queued))[0]!.state, "queued");
    await dispatchUndone(w, async () => {
      assert.equal(await w.root.one("SELECT to_regprocedure('public.roam_request_recorded(uuid,jsonb)') IS NULL"), true, "4331 is off");
      for (const [why, s] of Object.entries(stops)) assert.deepEqual(await rows(s), closed(s), why);
    });
  } finally { await w.close(); }
});

it("a completed pair does not stop the dispatch rollback, although its last lease stays on the row", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("completed_pair");
  try {
    const x = await pairWorld(w, await roamWorld(w)), { pairs: [p] } = await x.trail();
    assert.equal((await x.enqueue(p!)).registered, true);
    await x.submit(p!);
    await drains(w, "waits for the host");
    assert.equal((await x.approve(p!)).outcome, "approved");
    await drains(w, "approved and not yet read by the worker");
    await w.root.all("UPDATE public.trail_mixed_recoveries SET due=clock_timestamp() WHERE id=$1", [p!.id]);
    assert.deepEqual(await w.root.rpc("trail_mixed_claim", { worker: p!.principal, claim: randomUUID() }), { completed: true });
    const [done] = await x.row(p!);
    assert.equal(done!.status, "completed");
    assert.ok(done!.lease);
    await dispatchUndone(w);
    // The same row, not completed: the worker takes it again.
    for (const status of ["pending", "partial", "awaiting_original_release", "awaiting_reapproval", "review_required"]) {
      await w.root.all("UPDATE public.trail_mixed_recoveries SET status=$2 WHERE id=$1", [p!.id, status]);
      await drains(w, status);
    }
  } finally { await w.close(); }
});

it("4331 comes off an installation that has Roam without paired recoveries, and still refuses beside its own open jobs", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("roam_only");
  try {
    const r = await roamWorld(w), s = await r.stop();
    const alone = () => w.root.all("SELECT to_jsonb(j) v FROM public.roam_core_jobs j WHERE operation=$1", [s.operation]);
    const without = async () => {
      // 4332 and everything after it belongs to installations with pairs.
      await w.script("DROP TABLE public.trail_mixed_recoveries CASCADE; DROP FUNCTION IF EXISTS public.trail_host_admission_current(public.roam_parties)");
      assert.equal(await w.root.one("SELECT to_regprocedure('public.trail_mixed_native(public.trail_mixed_recoveries)') IS NULL"), true);
      await w.script(statements(4331));
    };
    const undone = async (run: () => Promise<void>) => { await pause(w); await w.root.all("BEGIN"); try { await run(); } finally { await w.root.all("ROLLBACK"); } };
    const before = await alone();
    await assert.rejects(undone(without), /Drain dispatch .* 4331/);
    await w.root.all("UPDATE public.roam_core_jobs SET state='fenced' WHERE operation=$1", [s.operation]);
    await undone(without);
    await w.root.all("UPDATE public.roam_core_jobs SET state='queued' WHERE operation=$1", [s.operation]);
    assert.deepEqual(await alone(), before);
  } finally { await w.close(); }
});

it("inbox receipts and filing status survive a paused rollback with a claimed job", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("filing");
  try {
    const r = await releaseWorld(w);
    const b = await r.backup({ parties: [1, 1], unfiled: 1 });
    const viewer = b.travelers[0]!, token = b.tokens[0]!, worker = randomUUID();
    const step = (op: string, proof: string | null = null) => r.service.one<Record<string, unknown>>(
      "SELECT public.roam_delivery_step($1,$2,$3,$4)", [op, token, worker, proof]);
    const inbox = (op: string, who: string) => r.service.one<{ error?: string; receipt?: string | null }>(
      "SELECT public.roam_inbox_delivery($1,$2,$3)", [op, token, who]);
    assert.deepEqual(await b.status(0), { token, party: 1, outcome: "filed", current: "filed" });
    assert.deepEqual(await b.status(1), { error: "offer_unavailable" });
    assert.ok((await b.recovery(b.outsider, "status", { token })).error);
    await w.root.all(`INSERT INTO public.roam_delivery_jobs(token,viewer,source,denial,city)
      VALUES ($1,$2,$3,$4,$5)`, [token, viewer, b.source, b.denials[0], b.city]);
    assert.deepEqual(await step("claim_app_inbox"), { token, recipient: viewer });
    assert.deepEqual(await inbox("settle", b.outsider), { error: "claim_lost" });
    const settled = await inbox("settle", viewer);
    assert.ok(Object.hasOwn(settled, "receipt"));
    assert.deepEqual(await step("accepted", randomUUID()), { error: "invalid_resolution" });
    const job = () => w.root.all("SELECT state,channel,claim,lease_until FROM public.roam_delivery_jobs WHERE token=$1", [token]);
    const saved = await job();
    await w.script(rollback(4390));
    for (const n of [4351, 4350]) {
      await assert.rejects(w.script(rollback(n)), new RegExp(`Pause the Roam delivery workers before rolling back ${n}`));
      await w.script("ROLLBACK");
    }
    assert.deepEqual(await inbox("settle", viewer), settled, "a refusal leaves the running delivery alone");
    await w.script("SET rumazi.roam_delivery_paused = 'on'");
    for (const n of [4351, 4350]) await w.script(rollback(n));
    assert.deepEqual(await job(), saved);
    for (const n of [4350, 4351, 4390]) await w.script(migration(n));
    assert.deepEqual(await job(), saved);
    assert.deepEqual(await inbox("lookup", b.outsider), { error: "receipt_conflict" });
    assert.deepEqual(await inbox("settle", viewer), settled);
    const state = settled.receipt ? "accepted" : "suppressed";
    assert.deepEqual(await step(state, settled.receipt), { state });
    assert.deepEqual(await b.status(0), { token, party: 1, outcome: "filed", current: "filed" });
  } finally { await w.close(); }
});

it("timer rollback waits for publication and reapplication keeps the original event", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("start_receipt");
  try {
    const user = seedUser("start_receipt");
    const id = await w.root.one<string>(`INSERT INTO public.safe_return_sessions(user_id,status,timer_end_at)
      VALUES ($1,'pending',now()+interval '1 hour') RETURNING id`, [user]);
    await w.root.all("UPDATE public.safe_return_sessions SET status='active',timer_start_at=now() WHERE id=$1", [id]);
    await w.script(rollback(4361));
    await assert.rejects(w.script(rollback(4360)), /Publish pending Safe Return starts/);
    await w.script("ROLLBACK");
    const publish = () => w.root.one("SELECT public.publish_safe_return_starts()");
    assert.deepEqual(await publish(), { published: 1, failed: 0 });
    const receipt = () => w.root.all(`SELECT r.*,e.id FROM public.safe_return_start_receipts r
      JOIN public.safe_return_events e ON e.id=r.published_event_id AND e.session_id=r.session_id
      WHERE r.session_id=$1 AND e.event_type='session_started'`, [id]);
    const saved = await receipt();
    assert.equal(saved.length, 1);
    await w.script(rollback(4360));
    assert.deepEqual(await receipt(), saved);
    for (const n of TIMERS) await w.script(migration(n));
    assert.deepEqual(await publish(), { published: 0, failed: 0 });
    assert.deepEqual(await receipt(), saved);
  } finally { await w.close(); }
});

it("event attendance, decisions, queue places and live offers survive the event rollbacks and their return", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("event_rollback");
  try {
    const [host, moderator, guest, denied, first, second] = ["host", "moderator", "guest", "denied", "first", "second"].map(seedUser);
    const event = await w.root.one<string>("INSERT INTO public.events(host_id,title,state,max_attendees) VALUES ($1,'Rollback rehearsal','open',4) RETURNING id", [host]);
    await w.root.all("INSERT INTO public.event_roles(event_id,user_id,role) VALUES ($1,$2,'moderator')", [event, moderator]);
    const api = await w.session();
    for (const user of [guest, denied]) await w.root.all("INSERT INTO public.event_join_requests(event_id,user_id,status) VALUES ($1,$2,'pending')", [event, user]);
    await api.rpc("event_manage_rsvp", { p_event_id: event, p_actor_id: moderator, p_user_id: guest, p_action: "status", p_status: "going" });
    for (const [status, user] of [["approved", guest], ["denied", denied]]) {
      await api.all("UPDATE public.event_join_requests SET status=$3,reviewed_by=$2,reviewed_at=now() WHERE event_id=$1 AND user_id=$4", [event, moderator, status, user]);
    }
    for (const [i, user] of [first, second].entries()) {
      await api.all("INSERT INTO public.event_waitlist(event_id,user_id,position,offer_expires_at) VALUES ($1,$2,$3,now()+interval '1 day')", [event, user, i + 1]);
    }
    // One guest and two offers do not fit in two seats: 4359 withdraws the last offer and 4364 writes the notice.
    await api.all("UPDATE public.events SET max_attendees=2 WHERE id=$1", [event]);
    await w.root.all("UPDATE public.events SET state='started' WHERE id=$1", [event]);
    await api.all("INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) VALUES ($1,$2,$3,clock_timestamp())", [event, guest, moderator]);
    const kept = async () => Object.fromEntries(await Promise.all(["event_rsvps", "event_join_requests", "event_attendee_states", "event_waitlist", "event_roles"]
      .map(async (table) => [table, await w.root.all(`SELECT to_jsonb(t) AS kept FROM public.${table} t WHERE event_id=$1 ORDER BY user_id`, [event])])));
    const notices = () => w.root.all("SELECT to_jsonb(n) AS kept FROM public.notifications n WHERE user_id=ANY($1) ORDER BY id", [[first, second]]);
    const before = await kept(), told = await notices();
    assert.deepEqual(before.event_waitlist!.map((r: any) => [r.kept.user_id, r.kept.offer_expires_at !== null]).sort(), [[first, true], [second, false]].sort());
    assert.equal(told.length, 1, "the withdrawn offer has its notice");
    for (const n of [...EVENTS].reverse()) {
      await w.script(rollback(n));
      assert.deepEqual([await kept(), await notices()], [before, told], `after reversing ${n}`);
    }
    for (const n of EVENTS) {
      await w.script(migration(n));
      assert.deepEqual([await kept(), await notices()], [before, told], `after restoring ${n}`);
    }
    // The guards work again, on the same rows.
    await assert.rejects(api.all("UPDATE public.event_attendee_states SET no_show_by=$2,no_show_at=clock_timestamp() WHERE event_id=$1", [event, denied]), /Attendance authority changed/);
  } finally { await w.close(); }
});

it("the account rollbacks refuse unresolved progress and leave finished counts alone", { skip: !HAVE_DB }, async () => {
  const w = await bookingOwnerWorld("account_rollback");
  try {
    const seed = async (label: string, status: string, counts: object) => w.root.one<string>(
      `INSERT INTO public.user_deletion_requests(user_id,status,deleted_counts,execution_token,execution_started_at,execution_lease_expires_at)
       SELECT $1,$2::text,$3,CASE WHEN held THEN gen_random_uuid() END,CASE WHEN held THEN now() END,CASE WHEN held THEN now()+interval '1 hour' END
         FROM (SELECT $2::text='executing' AS held) q RETURNING deletion_request_id`, [seedUser(label), status, JSON.stringify(counts)]);
    const requests = () => w.root.all("SELECT to_jsonb(r) AS kept FROM public.user_deletion_requests r ORDER BY deletion_request_id");
    await seed("finished", "completed", { posts: 3 });
    for (const n of [4378, 4376]) {
      for (const [status, counts] of [["executing", {}], ["failed", { posts: 1 }]] as const) {
        await w.root.all("BEGIN");
        try {
          await seed(`unresolved_${status}`, status, counts);
          await assert.rejects(w.script(statements(n)), /requires reconciliation of incomplete receipts/, `${n} ${status}`);
        } finally { await w.root.all("ROLLBACK"); }
      }
    }
    const before = await requests();
    for (const n of [4378, 4376]) await w.script(rollback(n));
    assert.deepEqual(await requests(), before);
    for (const n of [4376, 4378]) await w.script(migration(n));
    assert.deepEqual(await requests(), before);
  } finally { await w.close(); }
});
