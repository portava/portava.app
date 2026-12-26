/** Exercise the actual recovery scripts in transactions that are always undone.
 * The negative controls deliberately omit only the guard under test.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bodyOf, fixture, migration, rollback } from "./proposalFixtures.ts";
import { buildApplyStatement, checksumOf, classifyMigration, planApply, type LedgerRow } from "../../../../../scripts/src/apply-migrations.ts";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";

const resumeScript = readFileSync(new URL("../../../../../db/rollback/2026-12-16-4341-event-menu-qualified-signals-resume.sql", import.meta.url), "utf8");
/** The statements of a script between its own BEGIN and COMMIT. Two scripts have a header before BEGIN. */
function inside(sql: string) {
  const from = /^BEGIN;$/m.exec(sql)!, to = sql.lastIndexOf("COMMIT;");
  assert.ok(from && to > from.index);
  return [sql.slice(0, from.index), sql.slice(from.index + 6, to), sql.slice(to + 7)] as const;
}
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
  [4331, ["4348"], ["trail_host_admission_current(public.roam_parties)"]],
  [4333, ["4369", "4348"], ["trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)", "trail_host_admission_current(public.roam_parties)"]],
  [4340, ["4342"], ["reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint)"]],
  [4363, ["4391", "4369"], ["roam_apply_block_endings(public.roam_trip_links)", "trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)"]],
  [4370, ["4378", "4376"], ["erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)", "remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)"]],
  [4402, ["4403"], ["account_deletion_checks_ready()"]],
];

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

it("the digests are those of the files, and 4400 is recognised by the status its own rollback removes", () => {
  const answer = sha256(bodyOf(migration(4372), "rab_answer_open_request"));
  assert.ok(part(4372).includes(answer));
  assert.notEqual(sha256(bodyOf(migration(4374), "rab_answer_open_request")), answer);
  assert.equal(sha256(bodyOf(rollback(4374), "rab_answer_open_request")), answer, "the 4374 rollback brings 4372's body back");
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
  before(async () => { w = await bookingOwnerWorld("rollback_order"); });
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

  it("4342 then 4340 goes through", () => undone(async () => {
    await w.script(statements(4342));
    await w.script(statements(4340));
    assert.equal(await exists("reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)"), false);
  }));

  it("4372 refuses the body of 4374, and drops its own", async () => {
    await refuses(statements(4372), /Roll back 4374 before 4372/);
    await undone(async () => {
      const body = await w.root.one<string>("SELECT pg_get_functiondef('public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)'::regprocedure)");
      const now = bodyOf(migration(4374), "rab_answer_open_request");
      assert.equal(body.split(now).length, 2, "fixture check: 4374's body is installed");
      await w.script(body.replace(now, () => bodyOf(migration(4372), "rab_answer_open_request")));
      await w.script(statements(4372));
      assert.equal(await exists("rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)"), false);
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
});

const DISPATCH = [4333, 4334, 4343, 4348, 4363, 4369, 4391];
const DEADLINES = [4372, 4373, 4374];

for (const chain of [DISPATCH, DEADLINES]) {
  it(`the planner restores every reversed protection starting at ${chain[0]} before work resumes`, { skip: !HAVE_DB }, async () => {
    const w = await bookingOwnerWorld("restore");
    try {
      const disk = chain.map(n => {
        const filename = migrationContracts.find(([name]) => name.startsWith(`${n}_`))![0];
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
      const refused = chain === DISPATCH ? 4333 : 4373;
      await assert.rejects(w.script(rollback(refused)), /Roll back (4369 before 4333|4374 before 4373)/);
      await w.script("ROLLBACK");
      assert.deepEqual(await plan(), before, "a refusal preserves every receipt");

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
    const steps = [
      "roamRetirementReconciliation", "trailPairedReapproval", "roamApprovalRestart", "roamFreshHandover",
      "tripReturnChatRecovery", "tripRemovedChatReturn", "tripChatReturnFloor", "telegraphCardOncePlan",
      "safeReturnShareReplacement", "safeReturnShareReceipt", "postcardShellDraft", "eventAudience",
    ];
    // A rollback must never resurrect approvals, grants or expired access.
    const oneWay = new Set(["roamRetirementReconciliation", "roamFreshHandover", "tripChatReturnFloor"]);
    async function install() {
      for (const name of steps) await w.script(fixture(name + "Proposal"));
      assert.equal(await w.root.one("SELECT to_regclass('public.trip_plan_items_telegraph_card_once') IS NOT NULL"), true);
      assert.equal(await w.root.one("SELECT count(*)::int FROM pg_enum WHERE enumtypid='public.event_visibility'::regtype AND enumlabel IN ('circle','trip')"), 2);
      assert.equal(await w.root.one("SELECT enabled FROM public.feature_flags WHERE flag='shared_moments_enabled'"), false);
    }
    await install();
    for (const name of [...steps].reverse()) if (!oneWay.has(name)) await w.script(fixture(name + "RollbackProposal"));
    assert.equal(await w.root.one("SELECT to_regclass('public.trip_plan_items_telegraph_card_once') IS NULL"), true);
    await install();
  } finally { await w.close(); }
});
