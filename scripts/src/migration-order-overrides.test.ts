/**
 * migration-order-overrides.test.ts
 *
 * The declared apply-order overrides (artifacts/api-server/src/migrations/
 * ORDER_OVERRIDES.json): the algorithm in scripts/src/apply-migrations.ts (moves
 * AND skips), the entries' effect on the REAL file list, the refusals, the
 * skip's ledger semantics, the shape of 2134 (the file 2137's skip relies on),
 * and parity with the plain-Node copy up.sh runs (artifacts/api-server/scripts/
 * local-db/resolve-order.mjs).
 *
 * NO DATABASE, NO CREDENTIALS. Every test is over pure functions, plus reads of
 * the canonical migrations directory and one `node resolve-order.mjs` spawn.
 *
 * Run:
 *   pnpm --filter @workspace/scripts run test:migration-order-overrides
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MIGRATIONS_DIR,
  ORDER_OVERRIDES_FILE,
  LEDGER_TABLE,
  applyOrderOverrides,
  buildSkipRecordStatement,
  checksumOf,
  classifyMigration,
  compareMigrationFilenames,
  describeOrderOverrides,
  formatDryRun,
  isProofOfApply,
  isSkipOverride,
  listMigrationFiles,
  orderMigrations,
  parseOrderOverrides,
  planApply,
  PR827_MARKS,
  PR827_OBJECTS_SQL,
  SHARED_PREFIXES_FILE,
  TRIAL_FEE_RULE,
  assertUnambiguousOrder,
  parseSharedPrefixes,
  readSharedPrefixes,
  releaseHold,
  serviceGrantConflicts,
  readOrderOverrides,
  usesConcurrently,
  type LedgerRow,
  type MoveOverride,
  type OrderOverride,
  type SkipOverride,
} from './apply-migrations.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RESOLVER = resolve(HERE, '..', '..', 'artifacts', 'api-server', 'scripts', 'local-db', 'resolve-order.mjs');
const resolver = (await import(pathToFileURL(RESOLVER).href)) as {
  resolveOrder: (filenames: readonly string[], overrides: readonly OrderOverride[]) => string[];
};

const INTEL_2130 = '2130_intel_storage.sql';
const REISSUE_2134 = '2134_intel_stmt_triggers_dropped_before_campaign.sql';
const CONV_2136 = '2136_profiles_auth_users_convergence.sql';
const STMT_2137 = '2137_intel_stmt_trigger_removal.sql';
const PREP_2138 = '2138_profiles_fk_convergence_prep.sql';
const TOMB_2139 = '2139_shared_content_tombstones.sql';
const RCPT_2140 = '2140_deletion_receipt.sql';
const CHECK_2178 = '2178_deletion_status_check_converge.sql';
const PRES_2276 = '2276_intel_presence_verification.sql';
const HIST_2279 = '2279_intel_historical_patterns.sql';
const CAMP_2292 = '2292_intel_stmt_trigger_removal_ig_campaign.sql';
const KERNEL_3974 = '3974_trip_kernel_admin_restore_participant.sql';
const REISSUE_3979 = '3979_trip_kernel_admin_restore_participant_reissue.sql';
const GRANTS_4383 = '4383_restore_service_grants.sql';
/** The files that already make 4383's four grants. */
const GRANTED_BY = [
  '2093_discovery_shadow_serves_grants.sql',
  '2920_creator_attributions.sql',
  '3376_discovery_recommendations_per_request.sql',
  '3486_trail_moderation_audit.sql',
];

const ov = (move: string, where: { before: string } | { after: string }): MoveOverride => ({
  move,
  ...where,
  why: 'measured',
  evidence: 'ledger',
});

const sk = (skip: string, superseded_by: string[]): SkipOverride => ({
  skip,
  superseded_by,
  why: 'no position replays',
  evidence: 'ledger',
});

/** `order` with `moved` taken out — what must be unchanged by any override. */
const without = (order: readonly string[], moved: readonly string[]) => order.filter((f) => !moved.includes(f));

// ─────────────────────────────────────────────────────────────────────────────
// 1. THE ALGORITHM
// ─────────────────────────────────────────────────────────────────────────────

describe('applyOrderOverrides — before / after semantics', () => {
  const base = ['a.sql', 'b.sql', 'c.sql', 'd.sql', 'e.sql'];

  it('"before" places the file immediately before its anchor (moving backwards)', () => {
    assert.deepEqual(applyOrderOverrides(base, [ov('d.sql', { before: 'b.sql' })]), [
      'a.sql', 'd.sql', 'b.sql', 'c.sql', 'e.sql',
    ]);
  });

  it('"after" places the file immediately after its anchor (moving forwards)', () => {
    assert.deepEqual(applyOrderOverrides(base, [ov('b.sql', { after: 'd.sql' })]), [
      'a.sql', 'c.sql', 'd.sql', 'b.sql', 'e.sql',
    ]);
  });

  it('works at both ends of the chain', () => {
    assert.deepEqual(applyOrderOverrides(base, [ov('e.sql', { before: 'a.sql' })]), [
      'e.sql', 'a.sql', 'b.sql', 'c.sql', 'd.sql',
    ]);
    assert.deepEqual(applyOrderOverrides(base, [ov('a.sql', { after: 'e.sql' })]), [
      'b.sql', 'c.sql', 'd.sql', 'e.sql', 'a.sql',
    ]);
  });

  it('applies entries in LIST order — a later entry may anchor on a file an earlier one moved', () => {
    const order = applyOrderOverrides(base, [ov('e.sql', { before: 'b.sql' }), ov('a.sql', { after: 'e.sql' })]);
    assert.deepEqual(order, ['e.sql', 'a.sql', 'b.sql', 'c.sql', 'd.sql']);
  });

  it('moves nothing but the named file, and does not mutate its input', () => {
    const input = [...base];
    const order = applyOrderOverrides(input, [ov('c.sql', { after: 'e.sql' })]);
    assert.deepEqual(without(order, ['c.sql']), without(base, ['c.sql']));
    assert.deepEqual(input, base, 'input not mutated');
  });

  it('with no overrides it is the identity', () => {
    assert.deepEqual(applyOrderOverrides(base, []), base);
  });
});

describe('applyOrderOverrides — refusals', () => {
  const base = ['a.sql', 'b.sql', 'c.sql'];

  it('refuses an override whose MOVED file is not in the list (a stale entry is never skipped)', () => {
    assert.throws(() => applyOrderOverrides(base, [ov('gone.sql', { before: 'b.sql' })]), /gone\.sql.*not in the migration list.*refused, never skipped/s);
  });

  it('refuses an override whose ANCHOR is not in the list', () => {
    assert.throws(() => applyOrderOverrides(base, [ov('a.sql', { after: 'gone.sql' })]), /gone\.sql.*not in the migration list/s);
  });

  it('refuses an entry with both or neither of before/after', () => {
    const both = { move: 'a.sql', before: 'b.sql', after: 'c.sql', why: 'w', evidence: 'e' };
    const neither = { move: 'a.sql', why: 'w', evidence: 'e' };
    assert.throws(() => applyOrderOverrides(base, [both]), /exactly one of "before" \/ "after"/);
    assert.throws(() => applyOrderOverrides(base, [neither]), /exactly one of "before" \/ "after"/);
  });

  it('refuses a file placed next to itself', () => {
    assert.throws(() => applyOrderOverrides(base, [ov('b.sql', { before: 'b.sql' })]), /next to itself/);
  });
});

describe('applyOrderOverrides — skip semantics', () => {
  const base = ['a.sql', 'b.sql', 'c.sql', 'd.sql'];

  it('leaves the skipped file out of the chain and moves nothing else', () => {
    assert.deepEqual(applyOrderOverrides(base, [sk('b.sql', ['a.sql', 'd.sql'])]), ['a.sql', 'c.sql', 'd.sql']);
  });

  it('composes with moves in list order', () => {
    assert.deepEqual(
      applyOrderOverrides(base, [ov('a.sql', { after: 'c.sql' }), sk('b.sql', ['d.sql']), ov('d.sql', { before: 'c.sql' })]),
      ['d.sql', 'c.sql', 'a.sql'],
    );
  });

  it('refuses a skip whose skipped file is not in the list (stale)', () => {
    assert.throws(() => applyOrderOverrides(base, [sk('gone.sql', ['a.sql'])]), /gone\.sql.*not in the migration list.*refused, never skipped/s);
  });

  it('refuses a skip whose successor is not in the list (stale)', () => {
    assert.throws(() => applyOrderOverrides(base, [sk('b.sql', ['a.sql', 'gone.sql'])]), /gone\.sql.*not in the migration list/s);
  });
});

describe('orderMigrations — byte-wise base, then the overrides', () => {
  it('sorts byte-wise BEFORE applying the overrides', () => {
    assert.deepEqual(
      orderMigrations(['2102_c.sql', '2100_a.sql', '2101_b.sql'], [ov('2102_c.sql', { before: '2100_a.sql' })]),
      ['2102_c.sql', '2100_a.sql', '2101_b.sql'],
    );
  });

  it('defaults to no overrides, which is the plain byte-wise order', () => {
    assert.deepEqual(orderMigrations(['2101_b.sql', '2100_a.sql']), ['2100_a.sql', '2101_b.sql']);
  });
});

describe('parseOrderOverrides — the file shape', () => {
  const valid = { _what: 'prose', overrides: [ov('a.sql', { before: 'b.sql' })] };

  it('accepts `_`-prefixed prose keys and the overrides list', () => {
    assert.deepEqual(parseOrderOverrides(valid), [ov('a.sql', { before: 'b.sql' })]);
  });

  it('accepts a skip entry and tells it apart from a move', () => {
    const parsed = parseOrderOverrides({ overrides: [sk('a.sql', ['b.sql', 'c.sql']), ov('c.sql', { after: 'b.sql' })] });
    assert.deepEqual(parsed.map(isSkipOverride), [true, false]);
    assert.deepEqual(parsed[0], sk('a.sql', ['b.sql', 'c.sql']));
  });

  it('refuses everything it cannot read unambiguously', () => {
    const cases: Array<[unknown, RegExp]> = [
      [[], /top level must be an object/],
      [{ overrides: {} }, /"overrides" must be an array/],
      [{ overrides: [], extra: 1 }, /unknown top-level key "extra"/],
      [{ overrides: [{ ...ov('a.sql', { before: 'b.sql' }), note: 'x' }] }, /unknown key "note"/],
      [{ overrides: [{ ...ov('a.sql', { before: 'b.sql' }), after: 'c.sql' }] }, /exactly one of/],
      [{ overrides: [ov('a.txt', { before: 'b.sql' })] }, /"move" must be a migration filename/],
      [{ overrides: [ov('a.sql', { before: 'dir/b.sql' })] }, /"before" must be a migration filename/],
      [{ overrides: [{ ...ov('a.sql', { before: 'b.sql' }), why: ' ' }] }, /"why" must state the measured defect/],
      [{ overrides: [{ ...ov('a.sql', { before: 'b.sql' }), evidence: '' }] }, /"evidence" must state/],
      [{ overrides: [ov('a.sql', { before: 'b.sql' }), ov('a.sql', { after: 'c.sql' })] }, /named by an earlier entry/],
      [{ overrides: [sk('a.sql', [])] }, /"superseded_by" must be a non-empty array/],
      [{ overrides: [sk('a.sql', ['b.txt'])] }, /"superseded_by" must be a non-empty array of migration filenames/],
      [{ overrides: [sk('a.sql', ['a.sql'])] }, /cannot supersede itself/],
      [{ overrides: [{ ...sk('a.sql', ['b.sql']), before: 'c.sql' }] }, /unknown key "before"/],
      [{ overrides: [sk('a.sql', ['b.sql']), ov('a.sql', { after: 'c.sql' })] }, /named by an earlier entry/],
      [{ overrides: [sk('a.sql', ['b.sql']), ov('c.sql', { after: 'a.sql' })] }, /a\.sql is skipped, so it cannot anchor or supersede/],
      [{ overrides: [sk('a.sql', ['b.sql']), sk('b.sql', ['c.sql'])] }, /b\.sql is skipped, so it cannot anchor or supersede/],
    ];
    for (const [raw, re] of cases) assert.throws(() => parseOrderOverrides(raw), re, JSON.stringify(raw));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. THE REAL TREE
// ─────────────────────────────────────────────────────────────────────────────

describe('the declared overrides on the real migration list', () => {
  const files = listMigrationFiles();
  const overrides = readOrderOverrides();
  const order = orderMigrations(files, overrides);
  const at = (f: string) => order.indexOf(f);

  it('premise: the canonical tree is populated and listMigrationFiles is the byte-wise base', () => {
    assert.ok(files.length > 600, `expected > 600 canonical files, found ${files.length}`);
    assert.deepEqual(files, [...files].sort(compareMigrationFilenames));
  });

  it('declares exactly the five measured entries, in this order', () => {
    assert.deepEqual(
      overrides.map((o) =>
        isSkipOverride(o)
          ? ['skip', o.skip, o.superseded_by.join(',')]
          : [o.move, o.before !== undefined ? 'before' : 'after', o.before ?? o.after],
      ),
      [
        [CONV_2136, 'after', TOMB_2139],
        ['skip', STMT_2137, `${REISSUE_2134},${CAMP_2292}`],
        [RCPT_2140, 'after', CHECK_2178],
        ['skip', KERNEL_3974, REISSUE_3979],
        ['skip', GRANTS_4383, GRANTED_BY.join(',')],
      ],
    );
  });

  it('places 2136 after BOTH of its prerequisites (2138, 2139)', () => {
    assert.deepEqual(order.slice(at(PREP_2138), at(CONV_2136) + 1), [PREP_2138, TOMB_2139, CONV_2136]);
  });

  it('places 2140 immediately after 2178, the file that adds \'completed\' to the status CHECK', () => {
    assert.equal(order[at(CHECK_2178) + 1], RCPT_2140);
  });

  it('leaves 2137 out of the chain, with 2134 after 2130 and the function-dependants between 2134 and 2292', () => {
    assert.equal(at(STMT_2137), -1);
    assert.ok(at(INTEL_2130) < at(REISSUE_2134), '2130 creates the triggers 2134 drops');
    assert.ok(at(REISSUE_2134) < at(PRES_2276), '2134 runs before the campaign files');
    assert.ok(at(PRES_2276) < at(HIST_2279) && at(HIST_2279) < at(CAMP_2292), '2276-2279 find the function; 2292 drops it');
  });

  it('leaves 3974 out of the chain; 3979, which supersedes it, is in byte position and nothing between them touches the kernel', () => {
    assert.equal(at(KERNEL_3974), -1);
    assert.ok(at(REISSUE_3979) > 0);
    const between = files.filter((f) => compareMigrationFilenames(f, KERNEL_3974) > 0 && compareMigrationFilenames(f, REISSUE_3979) < 0);
    assert.ok(between.length > 0, 'premise: 3975-3978 sit between them');
    for (const f of between) {
      assert.doesNotMatch(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'), /trip_kernel_execute/, `${f} sits between 3974 and its re-issue and must not touch the kernel`);
    }
  });

  it('leaves 4383 out of the chain (owner decision D1): the planner refuses nothing for it, and every grant it makes comes from an earlier file', () => {
    assert.equal(at(GRANTS_4383), -1);
    const withdrawals = ['4053_trail_audit_minimization.sql', '4059_discovery_request_event_retention.sql', '4075_discovery_shadow_event_retention.sql', '4076_creator_booking_rate_publication.sql'];
    const ledger = withdrawals.map((filename) => ({ filename, checksum: 'backfill', applied_by: 'backfill' }));
    const onDisk = files.map((filename) => ({ filename, sql: '' }));
    // Even asked for by name on a database that holds PR 827's withdrawals, it is never pending.
    const plan = planApply(onDisk, ledger, [GRANTS_4383], overrides);
    assert.ok(!plan.pending.includes(GRANTS_4383));
    assert.deepEqual(serviceGrantConflicts(plan.pending, ledger), []);
    assert.deepEqual(plan.supersededUnrecorded.filter((f) => f === GRANTS_4383), [GRANTS_4383]);
    // Without the entry the same database is refused, so the refusal still guards a removed entry.
    const entryRemoved = planApply(onDisk, ledger, [], overrides.filter((o) => !(isSkipOverride(o) && o.skip === GRANTS_4383)));
    assert.deepEqual(serviceGrantConflicts(entryRemoved.pending, ledger), withdrawals);
    const sql = (f: string) => readFileSync(join(MIGRATIONS_DIR, f), 'utf8').replace(/--[^\n]*/g, '');
    const grants = [...sql(GRANTS_4383).matchAll(/GRANT (\w+) ON TABLE (public\.\w+) TO service_role;/g)].map(([, priv, table]) => [priv, table] as const);
    assert.equal(grants.length, 4);
    for (const [priv, table] of grants) {
      const pattern = new RegExp(`GRANT[^;]*\\b${priv}\\b[^;]*\\bON (?:TABLE )?(?:public\\.)?${table.replace('public.', '')}\\b[^;]*\\bTO[^;]*\\bservice_role\\b`, 'i');
      assert.ok(GRANTED_BY.some((f) => at(f) >= 0 && pattern.test(sql(f))), `${priv} on ${table} is made by none of ${GRANTED_BY.join(', ')}`);
    }
  });

  it('is the byte-wise list minus 2137, 3974 and 4383, and moves nothing but 2136 and 2140', () => {
    assert.equal(order.length, files.length - 3);
    assert.deepEqual([...order].sort(compareMigrationFilenames), without(files, [STMT_2137, KERNEL_3974, GRANTS_4383]));
    assert.deepEqual(without(order, [CONV_2136, RCPT_2140]), without(files, [CONV_2136, RCPT_2140, STMT_2137, KERNEL_3974, GRANTS_4383]));
  });

  it('the dry-run description names each move\'s neighbours and each skip\'s successors', () => {
    const lines = describeOrderOverrides(order, overrides, new Set([CONV_2136]), new Set([STMT_2137]));
    assert.equal(lines.length, 5);
    assert.equal(
      lines[0],
      `${CONV_2136} AFTER ${TOMB_2139} — now ${TOMB_2139} < ${CONV_2136} < ${order[at(CONV_2136) + 1]}` +
        ` [${CONV_2136}: pending; ${TOMB_2139}: not pending]`,
    );
    assert.equal(
      lines[1],
      `${STMT_2137} SKIPPED — never applied; superseded by ${REISSUE_2134}, ${CAMP_2292}` +
        ` [no ledger row: one is recorded with applied_by='backfill']`,
    );
    assert.match(lines[2], new RegExp(`^${RCPT_2140} AFTER ${CHECK_2178} — now ${CHECK_2178} < ${RCPT_2140} < \\S+ \\[`));
    assert.match(
      describeOrderOverrides(order, overrides, new Set(), new Set(), new Set([KERNEL_3974]))[3],
      new RegExp(`^${KERNEL_3974} SKIPPED by this run, but it WAS APPLIED here earlier.*superseded by ${REISSUE_3979} \\[ledger row proves the apply: left untouched\\]$`),
      'what the planner prints on portava-ci, which holds 3974 as applied',
    );
    assert.equal(
      lines[3],
      `${KERNEL_3974} SKIPPED — never applied; superseded by ${REISSUE_3979} [ledger row present: left untouched]`,
      'a row that proves nothing is left exactly as it is too',
    );
    assert.ok(lines[4].startsWith(`${GRANTS_4383} SKIPPED — never applied; superseded by ${GRANTED_BY.join(', ')}`));
    assert.match(describeOrderOverrides(order, overrides)[1], /\[ledger row present: left untouched\]$/);
  });

  it('planApply on an empty ledger (a fresh database): pending is the chain; 2137, 3974 and 4383 are superseded and unrecorded', () => {
    const onDisk = files.map((filename) => ({ filename, sql: '' }));
    const plan = planApply(onDisk, [], [], overrides);
    assert.deepEqual(plan.pending, order);
    assert.deepEqual(plan.superseded, [STMT_2137, KERNEL_3974, GRANTS_4383]);
    assert.deepEqual(plan.supersededUnrecorded, [STMT_2137, KERNEL_3974, GRANTS_4383]);
    assert.ok(plan.pending.includes(REISSUE_3979) && !plan.pending.includes(KERNEL_3974));
  });

  it('planApply on portava-ci\'s shape: every file proven except 2137 (backfill), the new 2134 and 3979, and 4383 (no row)', () => {
    const onDisk = files.map((filename) => ({
      filename,
      sql: readFileSync(join(MIGRATIONS_DIR, filename), 'utf8'),
    }));
    const ledger: LedgerRow[] = onDisk
      .filter((m) => m.filename !== REISSUE_2134 && m.filename !== REISSUE_3979 && m.filename !== GRANTS_4383)
      .map((m) =>
        m.filename === STMT_2137
          ? { filename: m.filename, checksum: 'backfill', applied_by: 'backfill' }
          : { filename: m.filename, checksum: checksumOf(m.sql), applied_by: 'ci' },
      );
    const plan = planApply(onDisk, ledger, [], overrides);
    assert.deepEqual(plan.pending, [REISSUE_2134, REISSUE_3979], 'only the new files are pending');
    assert.deepEqual(plan.unproven, [], '2137 is not reported as an unproven candidate for --apply-unproven');
    assert.deepEqual(plan.superseded, [STMT_2137, KERNEL_3974, GRANTS_4383]);
    assert.deepEqual(plan.supersededUnrecorded, [GRANTS_4383], 'existing rows (2137 backfill, 3974 applied) are left untouched; 4383 gets a backfill row');
    assert.deepEqual(plan.drifted, [], '3974 is out of the chain, but its file is unchanged, so its recorded checksum still matches');
    assert.equal(plan.skipped.length, files.length - 5);
  });

  it('3974 as committed at 2de186f820 is byte-identical on disk (portava-ci recorded its checksum; it must never be edited)', () => {
    assert.equal(
      checksumOf(readFileSync(join(MIGRATIONS_DIR, KERNEL_3974), 'utf8')),
      'e40ae0463085a5a4683332c888113dcf5ae70369b23e36f7a20e9f497d72a47c',
    );
  });

  it('a skipped file stays out of pending even when its ledger row is missing or forced', () => {
    const onDisk = files.map((filename) => ({ filename, sql: '' }));
    assert.ok(!planApply(onDisk, [], [STMT_2137], overrides).pending.includes(STMT_2137));
    assert.ok(!planApply(onDisk, [], [KERNEL_3974], overrides).pending.includes(KERNEL_3974));
  });

  it('planApply refuses, by throwing, a skip whose successor is not on disk', () => {
    const onDisk = files.filter((f) => f !== REISSUE_2134).map((filename) => ({ filename, sql: '' }));
    assert.throws(() => planApply(onDisk, [], [], overrides), new RegExp(`${REISSUE_2134}.*not in the migration list`, 's'));
  });

  it('planApply refuses, by throwing, a skip whose skipped file is not on disk', () => {
    const onDisk = files.filter((f) => f !== STMT_2137).map((filename) => ({ filename, sql: '' }));
    assert.throws(() => planApply(onDisk, [], [], overrides), new RegExp(`${STMT_2137}.*not in the migration list`, 's'));
  });

  it('the overrides file is not a migration: listMigrationFiles never returns it', () => {
    assert.ok(!files.includes(ORDER_OVERRIDES_FILE));
  });
});

describe('a skipped file\'s ledger row and dry-run line', () => {
  const skip = sk(STMT_2137, [REISSUE_2134, CAMP_2292]);
  const statement = buildSkipRecordStatement(skip);

  it('records 2254\'s backfill semantics — existence, never an apply — and never overwrites', () => {
    assert.match(statement, new RegExp(`^INSERT INTO ${LEDGER_TABLE.replace('.', '\\.')} \\(filename, checksum, applied_by, notes\\)`));
    assert.match(statement, new RegExp(`VALUES \\('${STMT_2137}', 'backfill', 'backfill', '`));
    assert.match(statement, new RegExp(`superseded by ${REISSUE_2134}, ${CAMP_2292}`));
    assert.match(statement, /ON CONFLICT \(filename\) DO NOTHING;$/);
    assert.doesNotMatch(statement, /DO UPDATE/);
    assert.equal(isProofOfApply({ filename: STMT_2137, checksum: 'backfill', applied_by: 'backfill' }), false);
  });

  it('the note gives the reason of the entry, so the row for 4383 names the owner decision', () => {
    const entry = readOrderOverrides().filter(isSkipOverride).find((o) => o.skip === GRANTS_4383)!;
    assert.match(
      buildSkipRecordStatement(entry),
      /not that it ran\. Reason: Owner decision of 2026-12-18 \(D1\): PR 827''s limits on the service role stand\.'\)/,
    );
    assert.match(buildSkipRecordStatement({ ...skip, why: 'No full stop' }), /Reason: No full stop'\)/);
  });

  it('a skipped file that already ran is never called "never applied"', () => {
    const files = ['2100_a.sql', '2101_b.sql', '2102_c.sql'];
    const onDisk = files.map((filename) => ({ filename, sql: '' }));
    const overrides: OrderOverride[] = [sk('2101_b.sql', ['2102_c.sql'])];
    const report = (row: LedgerRow) => {
      const plan = planApply(onDisk, [row], [], overrides);
      const line = describeOrderOverrides(orderMigrations(files, overrides), overrides, new Set(plan.pending), new Set(plan.supersededUnrecorded), new Set(plan.supersededApplied))[0];
      return { plan, text: `${line}\n${formatDryRun(plan, () => ({ kind: 'bare', body: '', postconditions: '' }))}` };
    };
    const ran = report({ filename: '2101_b.sql', checksum: checksumOf('anything that ran'), applied_by: 'ci' });
    assert.deepEqual(ran.plan.supersededApplied, ['2101_b.sql']);
    assert.ok(!ran.plan.pending.includes('2101_b.sql'), 'and it is not run again');
    assert.match(ran.text, /2101_b\.sql SKIPPED by this run, but it WAS APPLIED here earlier/);
    assert.match(ran.text, /but APPLIED here earlier: 1 \(2101_b\.sql\)\. Skipping a file does not undo it\./);
    assert.doesNotMatch(ran.text, /never applied/);
    const recorded = report({ filename: '2101_b.sql', checksum: 'backfill', applied_by: 'backfill' });
    assert.deepEqual(recorded.plan.supersededApplied, []);
    assert.match(recorded.text, /SKIPPED — never applied/);
  });

  it('quotes the note safely', () => {
    const quoted = buildSkipRecordStatement({ ...skip, superseded_by: ["2134_o'clock.sql"] });
    assert.match(quoted, /2134_o''clock\.sql/);
  });

  it('the dry run lists skipped files and which of them a real run records', () => {
    const files = ['2100_a.sql', '2101_b.sql', '2102_c.sql'];
    const onDisk = files.map((filename) => ({ filename, sql: '' }));
    const overrides: OrderOverride[] = [sk('2101_b.sql', ['2102_c.sql'])];
    const unrecorded = formatDryRun(planApply(onDisk, [], [], overrides), () => ({ kind: 'bare', body: '', postconditions: '' }));
    assert.match(unrecorded, /SKIPPED by ORDER_OVERRIDES\.json \(never applied\): 1 \(2101_b\.sql\)\. Without a ledger row, so a real run records one with applied_by='backfill': 2101_b\.sql\./);
    assert.doesNotMatch(unrecorded, /^\s+\d+\. 2101_b\.sql/m, 'never in the would-apply list');
    const ledger: LedgerRow[] = [{ filename: '2101_b.sql', checksum: 'backfill', applied_by: 'backfill' }];
    const recorded = formatDryRun(planApply(onDisk, ledger, [], overrides), () => ({ kind: 'bare', body: '', postconditions: '' }));
    assert.match(recorded, /applied_by='backfill': none\./);
  });
});

describe('2134 — the trigger half of 2137, without the function drop', () => {
  const sql = readFileSync(join(MIGRATIONS_DIR, REISSUE_2134), 'utf8');
  const code = sql.replace(/--[^\n]*/g, '');

  it('is one BEGIN/COMMIT transaction the applier can wrap, with no CONCURRENTLY', () => {
    const cls = classifyMigration(sql, REISSUE_2134);
    assert.equal(cls.kind, 'unwrapped', cls.kind === 'refuse' ? cls.reason : '');
    assert.equal(usesConcurrently(sql), false);
  });

  it('drops only the three 2130 statement triggers, IF EXISTS', () => {
    assert.match(code, /ARRAY\['intel_observations','intel_evidence','intel_confirmations'\]/);
    assert.match(code, /DROP TRIGGER IF EXISTS %I ON public\.%I', t \|\| '_no_update_delete_stmt'/);
    assert.equal((code.match(/DROP TRIGGER/g) ?? []).length, 1);
  });

  it('never touches the function 2276-2279 need and 2292 owns', () => {
    assert.doesNotMatch(code, /DROP\s+FUNCTION/i);
    assert.doesNotMatch(code, /intel_append_only_stmt/);
    assert.doesNotMatch(code, /CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|TRIGGER)/i);
  });

  it('asserts the six guards that matter survive, like 2137 does', () => {
    assert.match(code, /expected 3 row-level append-only triggers/);
    assert.match(code, /expected 3 TRUNCATE guards/);
    assert.match(code, /statement-level trigger\(s\) remain/);
  });
});

describe('3979 — 3974 re-issued so the live applier can apply it', () => {
  const sql = readFileSync(join(MIGRATIONS_DIR, REISSUE_3979), 'utf8');
  const orig = readFileSync(join(MIGRATIONS_DIR, KERNEL_3974), 'utf8');
  const cls = classifyMigration(sql, REISSUE_3979);

  it('is one BEGIN/COMMIT transaction with a post-COMMIT postcondition, no CONCURRENTLY', () => {
    assert.equal(cls.kind, 'unwrapped', cls.kind === 'refuse' ? cls.reason : '');
    assert.equal(usesConcurrently(sql), false);
    assert.ok(cls.kind === 'unwrapped' && /DO \$post\$/.test(cls.postconditions));
  });

  it('carries 3974\'s transform literals byte for byte: the branch, the dispatch entry, the declarations', () => {
    const branch = (s: string) => /\$branches\$([\s\S]*?)\$branches\$/.exec(s)?.[1];
    assert.ok(branch(orig) && branch(orig)!.length > 3000);
    assert.equal(branch(sql), branch(orig));
    assert.ok(sql.includes("$a$    WHEN 'ADMIN_HIDE_TRIP' THEN 'admin' WHEN 'ADMIN_RESTORE_PARTICIPANT' THEN 'admin'$a$"));
    assert.ok(orig.includes("$a$    WHEN 'ADMIN_HIDE_TRIP' THEN 'admin' WHEN 'ADMIN_RESTORE_PARTICIPANT' THEN 'admin'$a$"));
    for (const decl of ["'  v_rst_event  uuid;'", "'  v_rst_seq    bigint;'", "'  v_rst_access text;'"]) {
      assert.ok(sql.includes(decl) && orig.includes(decl), decl);
    }
  });

  it('its postcondition reads no session state: no temp table, no pg_temp, no GUC — and the body creates none', () => {
    assert.ok(cls.kind === 'unwrapped');
    const post = cls.kind === 'unwrapped' ? cls.postconditions.replace(/--[^\n]*/g, '') : '';
    assert.doesNotMatch(post, /pg_temp|_k3974|_k3979|current_setting/i);
    assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /CREATE\s+(TEMP|TEMPORARY)\s+TABLE/i);
    assert.match(orig, /pg_temp\._k3974_after/, 'premise: 3974 is the file that read one');
  });

  it('its precondition is tagged $pre$ (certify stage 4 holds it back); the "already present" refusal is gone', () => {
    const code = sql.replace(/--[^\n]*/g, '');
    assert.match(code, /^DO \$pre\$$/m);
    assert.doesNotMatch(code, /\$base\$/);
    assert.doesNotMatch(code, /not idempotent by design/);
    assert.match(orig, /DO \$base\$/, 'premise: 3974 carried the untagged precondition');
  });

  it('where 3974 already ran it adopts ONLY 3974\'s exact text, and otherwise refuses', () => {
    assert.match(sql, /IF position\('ADMIN_RESTORE_PARTICIPANT' in d\) > 0 THEN\n {4}n := \(length\(d\) - length\(replace\(d, v_branch, ''\)\)\) \/ length\(v_branch\);/);
    assert.match(sql, /refusing to adopt it/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. PARITY WITH resolve-order.mjs (what up.sh runs)
// ─────────────────────────────────────────────────────────────────────────────

describe('resolve-order.mjs is the same algorithm', () => {
  it('prints exactly orderMigrations(listMigrationFiles(), readOrderOverrides()) for the real tree', () => {
    const run = spawnSync(process.execPath, [RESOLVER, MIGRATIONS_DIR], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const printed = run.stdout.split('\n').filter((l) => l !== '');
    assert.deepEqual(printed, orderMigrations(listMigrationFiles(), readOrderOverrides()));
    assert.match(run.stderr, new RegExp(`order override: ${CONV_2136} AFTER ${TOMB_2139} — now ${TOMB_2139} < ${CONV_2136} < `));
    assert.match(run.stderr, new RegExp(`order override: ${STMT_2137} SKIPPED — never applied; superseded by ${REISSUE_2134}, ${CAMP_2292}`));
    assert.match(run.stderr, new RegExp(`order override: ${RCPT_2140} AFTER ${CHECK_2178} — now ${CHECK_2178} < ${RCPT_2140} < `));
    assert.match(run.stderr, new RegExp(`order override: ${KERNEL_3974} SKIPPED — never applied; superseded by ${REISSUE_3979}`));
    assert.ok(!printed.includes(STMT_2137), 'the harness never runs a skipped file');
    assert.ok(!printed.includes(KERNEL_3974) && printed.includes(REISSUE_3979), 'the harness runs the re-issue, never 3974');
  });

  it('agrees with the TS function on synthetic inputs, including list-order chaining', () => {
    const input = ['e.sql', 'c.sql', 'a.sql', 'd.sql', 'b.sql'];
    const overrides: OrderOverride[] = [
      ov('e.sql', { before: 'b.sql' }),
      sk('d.sql', ['c.sql']),
      ov('a.sql', { after: 'e.sql' }),
      ov('c.sql', { after: 'b.sql' }),
    ];
    assert.deepEqual(resolver.resolveOrder(input, overrides), orderMigrations(input, overrides));
  });

  it('refuses the same stale overrides the TS function refuses', () => {
    for (const stale of [[ov('gone.sql', { before: 'a.sql' })], [sk('gone.sql', ['a.sql'])], [sk('a.sql', ['gone.sql'])]]) {
      assert.throws(() => resolver.resolveOrder(['a.sql'], stale), /gone\.sql.*refused, never skipped/s);
      assert.throws(() => orderMigrations(['a.sql'], stale), /gone\.sql.*refused, never skipped/s);
    }
  });

  it('exits 2 on a stale override, so up.sh cannot fall back to byte order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'order-overrides-'));
    try {
      writeFileSync(join(dir, '2100_a.sql'), '');
      writeFileSync(join(dir, ORDER_OVERRIDES_FILE), JSON.stringify({ overrides: [ov('2101_gone.sql', { before: '2100_a.sql' })] }));
      const run = spawnSync(process.execPath, [RESOLVER, dir], { encoding: 'utf8' });
      assert.equal(run.status, 2);
      assert.equal(run.stdout, '');
      assert.match(run.stderr, /2101_gone\.sql/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when the overrides file is missing — absence is not "no overrides"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'order-overrides-'));
    try {
      writeFileSync(join(dir, '2100_a.sql'), '');
      const run = spawnSync(process.execPath, [RESOLVER, dir], { encoding: 'utf8' });
      assert.equal(run.status, 2);
      assert.equal(run.stdout, '');
      assert.throws(() => readOrderOverrides(dir), /ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("4383 and the PR 827 service privilege withdrawals", () => {
  const repair = "4383_restore_service_grants.sql";
  const withdrawals = [
    "4053_trail_audit_minimization.sql",
    "4059_discovery_request_event_retention.sql",
    "4075_discovery_shadow_event_retention.sql",
    "4076_creator_booking_rate_publication.sql",
  ];
  it("checks every subset of the four recorded withdrawals, including unproven history", () => {
    for (let mask = 0; mask < 16; mask++) {
      const names = withdrawals.filter((_, i) => mask & (1 << i));
      const ledger = names.map(filename => ({ filename, checksum: "backfill", applied_by: "backfill" }));
      assert.deepEqual(serviceGrantConflicts([repair], ledger), names);
      assert.deepEqual(serviceGrantConflicts([...names, repair], []), names);
      assert.deepEqual(serviceGrantConflicts([], ledger), []);
    }
  });
  it("does not mistake the release branch's 4075 and 4076 for the other history", () => {
    const release = listMigrationFiles();
    assert.ok(release.includes(repair));
    assert.ok(release.includes("4075_distribution_stats_classify_enum.sql"));
    assert.ok(release.includes("4076_place_contributor_stamp_tiers.sql"));
    assert.deepEqual(serviceGrantConflicts(release, []), []);
  });
});

// clean-build-proof.sh drops the schema without asking the planner. A replaced psql records what it is
// sent. The refs and the password do not exist.
const ROOT = resolve(HERE, '..', '..');
const PR827_FILES = [
  ['4044_rent_buddy_package_itineraries.sql', 'rent_buddy_package_itineraries'],
  ['4053_trail_audit_minimization.sql', 'discovery_admin_replay_receipts'],
  ['4059_discovery_request_event_retention.sql', 'recommendations_visible'],
  ['4075_discovery_shadow_event_retention.sql', 'discovery_shadow_serves_visible'],
  ['4076_creator_booking_rate_publication.sql', 'creator_rate_authorities'],
];
const rebuild = (root: string, answers: { tables?: string; ledger?: string; receipts?: string; fail?: string }) => {
  const bin = mkdtempSync(join(tmpdir(), 'clean-build-'));
  try {
    writeFileSync(join(bin, 'psql'), [
      '#!/bin/bash', 'for a in "$@"; do last="$a"; done', 'echo "$last" >> "$SENT"',
      'if [ -n "$FAIL" ]; then case "$last" in *"$FAIL"*) exit 3 ;; esac; fi',
      'case "$last" in', '  *"DROP SCHEMA"*) exit 9 ;;', '  *unnest*) echo "$TABLES" ;;', "  *\"to_regclass('public.schema_migration_ledger')\"*) echo \"$LEDGER\" ;;",
      '  *"from public.schema_migration_ledger"*) echo "$RECEIPTS" ;;', 'esac', '',
    ].join('\n'));
    chmodSync(join(bin, 'psql'), 0o755);
    writeFileSync(join(bin, 'sent'), '');
    const r = spawnSync('bash', [join(root, '.github/scripts/clean-build-proof.sh')], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`, SENT: join(bin, 'sent'), FAIL: answers.fail ?? '', TABLES: answers.tables ?? '', LEDGER: answers.ledger ?? 'f', RECEIPTS: answers.receipts ?? '',
        SUPABASE_URL: `https://${'a'.repeat(20)}.supabase.co`, CI_SUPABASE_PROJECT_REF: 'a'.repeat(20), KNOWN_PROD_PROJECT_REF: 'b'.repeat(20),
        CLEAN_BUILD_DATABASE_URL: `postgresql://postgres:none@db.${'a'.repeat(20)}.supabase.co:5432/postgres`,
      },
    });
    return { status: r.status, text: r.stdout + r.stderr, dropped: /DROP SCHEMA/.test(readFileSync(join(bin, 'sent'), 'utf8')) };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
};

describe("clean-build-proof.sh refuses before its DROP where PR 827's history is", () => {
  // The same script beside a planner without the hold, as it will be once the hold is lifted.
  const lifted = (run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'clean-build-tree-'));
    try {
      for (const dir of ['.github/scripts', 'artifacts/api-server/baseline', 'scripts/src']) mkdirSync(join(root, dir), { recursive: true });
      for (const f of ['clean-build-proof.sh', 'assert-nonprod-supabase.sh']) copyFileSync(join(ROOT, '.github/scripts', f), join(root, '.github/scripts', f));
      writeFileSync(join(root, 'artifacts/api-server/baseline/20260819_baseline_structure.sql'), '');
      writeFileSync(join(root, 'scripts/src/apply-migrations.ts'), '// no hold\n');
      run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it('refuses on one of its tables, on one of its receipts, and on an answer it cannot read', () => {
    lifted((root) => {
      const cases: Array<[Parameters<typeof rebuild>[1], RegExp]> = [
        [{ tables: 'rent_buddy_package_itineraries' }, /holds PR 827's history \(rent_buddy_package_itineraries\)/],
        [{ ledger: 't', receipts: PR827_FILES[3][0] }, /holds PR 827's history \(receipt 4075_discovery_shadow_event_retention\.sql\)/],
        [{ fail: 'unnest' }, /could not read whether this database holds/],
        [{ fail: "to_regclass('public.schema_migration_ledger')" }, /could not read whether this database has a migration ledger/],
        [{ ledger: 't', fail: 'from public.schema_migration_ledger' }, /could not read the migration ledger/],
        [{ ledger: 'maybe' }, /unexpected answer/],
      ];
      for (const [answers, reason] of cases) {
        const r = rebuild(root, answers);
        assert.equal(r.status, 1, r.text);
        assert.match(r.text, reason);
        assert.equal(r.dropped, false, r.text);
      }
      // The control reaches the DROP, so the cases above were stopped by this gate and by nothing earlier.
      for (const answers of [{ ledger: 'f' }, { ledger: 't' }]) assert.equal(rebuild(root, answers).dropped, true);
    });
  });

  it("knows all of PR 827's marks", () => {
    const script = readFileSync(join(ROOT, '.github/scripts/clean-build-proof.sh'), 'utf8');
    for (const name of PR827_FILES.flat()) assert.ok(script.includes(`'${name}'`), name);
  });
});

describe("the release hold on databases with PR 827's history", () => {
  const marks = [
    "4044_rent_buddy_package_itineraries.sql",
    "4053_trail_audit_minimization.sql",
    "4059_discovery_request_event_retention.sql",
    "4075_discovery_shadow_event_retention.sql",
    "4076_creator_booking_rate_publication.sql",
  ];
  const files = listMigrationFiles().filter((f) => !marks.includes(f));
  it("also stops the rebuild of shared CI", () => {
    const r = rebuild(ROOT, {});
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, /the release hold in scripts\/src\/apply-migrations\.ts is in place/);
    assert.equal(r.dropped, false);
  });

  const row = (filename: string, checksum = "backfill", applied_by = "backfill") => ({ filename, checksum, applied_by });

  it("holds any pending file where one of them is recorded or pending, and nothing else", () => {
    for (const mark of marks) {
      assert.match(releaseHold(["4390_roam_last_call.sql"], [row(mark)])!, new RegExp(`RELEASE HOLD\\. No pending file was applied\\..*${mark}.*1 file.*If the release is already applied here`));
      assert.ok(releaseHold([mark, "4390_roam_last_call.sql"], []), "a merged tree on a fresh database is held too");
      assert.ok(releaseHold(["4390_roam_last_call.sql"], [], [mark]), "its table is there, whatever the ledger says");
      assert.equal(releaseHold([], [row(mark)], [mark]), null, "nothing pending, nothing to hold");
    }
    assert.deepEqual(Object.entries(PR827_MARKS), PR827_FILES);
    assert.deepEqual(Object.keys(PR827_MARKS), marks);
    for (const rel of Object.values(PR827_MARKS)) assert.ok(PR827_OBJECTS_SQL.includes(`'${rel}'`), rel);
    assert.equal(releaseHold(files, []), null, "a fresh database built from the release alone");
    assert.equal(releaseHold(["4390_roam_last_call.sql"], files.map((f) => row(f))), null, "release's own 4075 and 4076 are not PR 827's");
  });

  // The whole program, with its connection replaced. The replacement answers the two reads and
  // reports every statement, and the project and token do not exist. No ledger means no such table.
  // `feeRule` is what the database says about the trial fee rule: no flag table, off, on, on only after
  // the last pending file, or no readable answer.
  type FeeRule = "no table" | "off" | "on" | "on afterwards" | "no answer";
  const runWith = (feeRule: FeeRule, ledger: LedgerRow[] | null, present: string[], ...args: string[]) => {
    const stub = `let reads = 0;
    globalThis.fetch = async (url, init) => {
      const sql = JSON.parse(init.body).query;
      console.log('SENT ' + sql.slice(0, 60).replace(/\\s+/g, ' '));
      if (sql.startsWith('select filename, checksum, applied_by from')) return ${ledger === null}
        ? new Response('ERROR: 42P01: relation "public.schema_migration_ledger" does not exist', { status: 400 })
        : new Response(${JSON.stringify(JSON.stringify(ledger))}, { status: 200 });
      if (sql.startsWith("select to_regclass('public.feature_flags')")) return new Response(${JSON.stringify(
        feeRule === "no answer" ? "[]" : JSON.stringify([{ present: feeRule !== "no table" }]))}, { status: 200 });
      if (sql.startsWith('select flag from public.feature_flags')) return new Response(
        ${feeRule === "on"} || (${feeRule === "on afterwards"} && ++reads > 1) ? '[{"flag":"${TRIAL_FEE_RULE}"}]' : '[]', { status: 200 });
      return new Response(sql.startsWith('select m.filename from') ? ${JSON.stringify(JSON.stringify(present.map((filename) => ({ filename }))))} : '[]', { status: 200 });
    };`;
    // A file, not a data: URL. Linux refuses to start a program with one argument over 128 KiB, and a full ledger is longer.
    const dir = mkdtempSync(join(tmpdir(), "release-hold-"));
    const connection = join(dir, "connection.mjs");
    writeFileSync(connection, stub);
    const r = spawnSync(process.execPath, ["--import", "tsx/esm", "--import", pathToFileURL(connection).href, join(HERE, "apply-migrations.ts"), ...args], {
      cwd: resolve(HERE, ".."), encoding: "utf8", maxBuffer: 1 << 26,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co", SUPABASE_PROJECT_TOKEN: "not-a-token",
        CI_SUPABASE_PROJECT_REF: "aaaaaaaaaaaaaaaaaaaa", KNOWN_PROD_PROJECT_REF: "bbbbbbbbbbbbbbbbbbbb",
      },
    });
    rmSync(dir, { recursive: true, force: true });
    assert.ifError(r.error);
    return { status: r.status, text: r.stdout + r.stderr, sent: r.stdout.split("\n").filter((l) => l.startsWith("SENT ")) };
  };
  const run = (ledger: LedgerRow[] | null, present: string[], ...args: string[]) => runWith("off", ledger, present, ...args);
  // Shared CI's shape: everything through 4043 applied, PR 827's files recorded, the release files pending.
  const applied = files.filter((f) => f < "4044").map((f) => row(f, checksumOf(readFileSync(join(MIGRATIONS_DIR, f), "utf8")), "ci"));
  const shared = [...applied, ...marks.map((f) => row(f, "0".repeat(64), "manual"))];

  // The ledger, and the catalog only where the ledger has not answered yet.
  const onlyReads = (sent: string[], catalogToo: boolean) => {
    assert.equal(sent.length, catalogToo ? 2 : 1, sent.join("\n"));
    assert.match(sent[0], /^SENT select filename, checksum, applied_by from /);
    if (catalogToo) assert.match(sent[1], /^SENT select m\.filename from /);
  };

  const onlyFeeReads = (sent: string[]) => {
    assert.equal(sent.length, 2, sent.join("\n"));
    assert.match(sent[0], /^SENT select to_regclass\('public\.feature_flags'\)/);
    assert.match(sent[1], /^SENT select flag from public\.feature_flags/);
  };

  it("stops the real run before its first write, and the dry run after the full list", () => {
    for (const args of [[], ["--dry-run"]]) {
      const held = run(shared, [], ...args);
      assert.equal(held.status, 1, held.text.slice(-2000));
      assert.match(held.text, /RELEASE HOLD/);
      onlyReads(held.sent, false);
      if (args.length) assert.match(held.text, /Would apply \d+ migration\(s\), IN THIS ORDER:/);
    }
  });

  it("stops before it writes a missing ledger, and where the ledger was rebuilt without PR 827's receipts", () => {
    for (const held of [run(null, [marks[0]]), run(applied, [marks[0]]), run(applied, [marks[0]], "--dry-run")]) {
      assert.equal(held.status, 1, held.text.slice(-2000));
      assert.match(held.text, /RELEASE HOLD/);
      onlyReads(held.sent, true);
    }
    // Without a ledger the dry run keeps its answer, which beta-db.yml reads, and says what comes first.
    const dry = run(null, [marks[0]], "--dry-run");
    assert.equal(dry.status, 0, dry.text.slice(-2000));
    assert.match(dry.text, /BOOTSTRAP REQUIRED[\s\S]*holds PR 827's history, and stops if so/);
    onlyReads(dry.sent, false);
  });

  it("lets a database without PR 827's files through, dry and real", () => {
    const dry = run(applied, [], "--dry-run");
    assert.equal(dry.status, 0, dry.text.slice(-2000));
    onlyReads(dry.sent.slice(0, 2), true);
    onlyFeeReads(dry.sent.slice(2));
    const real = run(applied, []);
    assert.equal(real.status, 0, real.text.slice(-2000));
    assert.ok(real.sent.some((l) => l.startsWith("SENT INSERT INTO public.schema_migration_ledger")), "the receipt for 4383");
    assert.ok(real.sent.length > 100, "the connection is the one the planner writes through, so only reads above means no write");
  });

  // Owner decision D3 of 2026-12-19: PR 827's trial fee rule stays off. Not part of the hold, so this
  // has to survive the commit that lifts it.
  it("stops before any write where the trial fee rule is on, or where it cannot be read", () => {
    for (const ledger of [applied, null]) {
      for (const [feeRule, status, reason] of [["on", 1, /the switch rab_verified_booking_commission is on here\. Nothing was applied\./], ["no answer", 2, /could not read whether rab_verified_booking_commission is on/]] as const) {
        const r = runWith(feeRule, ledger, []);
        assert.equal(r.status, status, r.text.slice(-2000));
        assert.match(r.text, reason);
        assert.ok(r.sent.every((l) => l.startsWith("SENT select ")), r.sent.join("\n"));
      }
    }
    const dry = runWith("on", applied, [], "--dry-run");
    assert.equal(dry.status, 1, dry.text.slice(-2000));
    assert.match(dry.text, /Would apply \d+ migration\(s\), IN THIS ORDER:[\s\S]*the switch rab_verified_booking_commission is on here/);
  });

  it("fails a run whose own files turned the trial fee rule on", () => {
    const r = runWith("on afterwards", applied, []);
    assert.equal(r.status, 1, r.text.slice(-2000));
    assert.match(r.text, /is on here\. All \d+ pending file\(s\) had been applied and recorded\./);
    assert.doesNotMatch(r.text, /apply-migrations PASSED/);
    // The same run with the rule off passes, and a database without the flag table has no rule to be on.
    for (const feeRule of ["off", "no table"] as const) assert.equal(runWith(feeRule, applied, []).status, 0, feeRule);
  });
});

// Owner decision D2 of 2026-12-19: every file keeps its name, and the planner may apply exactly two
// pairs that share a number.
describe("the two pairs of files that share a number", () => {
  const PAIRS = [
    ["4075_discovery_shadow_event_retention.sql", "4075_distribution_stats_classify_enum.sql"],
    ["4076_creator_booking_rate_publication.sql", "4076_place_contributor_stamp_tiers.sql"],
  ];
  const shared = readSharedPrefixes();
  const check = (pending: string[], known = pending) => assertUnambiguousOrder(pending, known, shared);

  it("are the only files the list lets one batch apply together", () => {
    assert.deepEqual(shared.filter((s) => s.apply_together).map((s) => s.files), PAIRS);
    assert.deepEqual(shared.filter((s) => !s.apply_together).map((s) => s.files[0].slice(0, 4)), ["2059", "2089"]);
  });

  it("are accepted together or one at a time, in filename order", () => {
    const merged = [...new Set([...listMigrationFiles(), ...PAIRS.flat()])].sort(compareMigrationFilenames);
    const plan = planApply(merged.filter((f) => f >= "4044").map((filename) => ({ filename, sql: "select 1;" })), [], [], []);
    assert.deepEqual(plan.pending.filter((f) => /^407[56]_/.test(f)), PAIRS.flat());
    assert.deepEqual(check(plan.pending, merged), []);
    for (const f of PAIRS.flat()) assert.deepEqual(check([f], merged), [], f);
  });

  it("are refused beside a third file, wherever that file is", () => {
    for (const pair of PAIRS) {
      const third = `${pair[0].slice(0, 4)}_third.sql`;
      const cases = [[[...pair, third]], [pair, [...pair, third]], [[pair[1]], [...pair, third]], [[third], [...pair, third]], [[third]]];
      for (const [pending, known] of cases) {
        const problems = check(pending, known);
        assert.equal(problems.length, 1, `${pending} / ${known}`);
        assert.match(problems[0], new RegExp(`belongs to ${pair.join(" and ")} only .*${third} has it too`));
      }
    }
  });

  it("are refused when one of the four has another name", () => {
    for (const f of PAIRS.flat()) {
      for (const other of [f.replace(".sql", "_v2.sql"), f.replace("_", "__"), `${f.slice(0, 5)}${f[5].toUpperCase()}${f.slice(6)}`]) {
        const pair = PAIRS.find((p) => p.includes(f))!.map((x) => (x === f ? other : x));
        assert.equal(check(pair).length, 1, pair.join(", "));
        assert.equal(check([other]).length, 1, other);
      }
    }
  });

  it("are refused in any other order", () => {
    for (const [a, b] of PAIRS) assert.match(check([b, a])[0], /only in filename order/);
    assert.equal(check([PAIRS[0][1], "4080_x.sql", PAIRS[0][0]]).length, 1, "with files between them");
  });

  it("are the only ones: every other shared number is refused, documented or not", () => {
    for (const s of shared.filter((x) => !x.apply_together)) assert.equal(check(s.files).length, 1, s.files[0]);
    const numbers = new Set(listMigrationFiles().filter((f) => f >= "2100").map((f) => f.slice(0, 4)));
    for (const n of [...numbers, "4999"]) {
      if (["4075", "4076"].includes(n)) continue;
      assert.equal(check([`${n}_a.sql`, `${n}_b.sql`]).length, 1, n);
    }
    assert.equal(assertUnambiguousOrder(PAIRS.flat()).length, 2, "without the list there is no exception");
  });

  it("come from a list that refuses to be read loosely", () => {
    const entry = { files: PAIRS[0], apply_together: true, why: "because" };
    assert.equal(parseSharedPrefixes({ _note: "x", shared: [entry] }).length, 1);
    for (const bad of [
      null, [], {}, { shared: {} }, { shared: [], extra: 1 }, { shared: [null] },
      { shared: [{ ...entry, files: [PAIRS[0][0]] }] },
      { shared: [{ ...entry, files: [...PAIRS[0]].reverse() }] },
      { shared: [{ ...entry, files: [PAIRS[0][0], PAIRS[0][0]] }] },
      { shared: [{ ...entry, files: [PAIRS[0][0], PAIRS[1][0]] }] },
      { shared: [{ ...entry, files: [PAIRS[0][0], "4075_notes.txt"] }] },
      { shared: [{ ...entry, apply_together: "yes" }] },
      { shared: [{ ...entry, why: " " }] },
      { shared: [{ ...entry, also: 1 }] },
      { shared: [entry, entry] },
    ]) assert.throws(() => parseSharedPrefixes(bad), new RegExp(SHARED_PREFIXES_FILE), JSON.stringify(bad));
    const dir = mkdtempSync(join(tmpdir(), "shared-prefixes-"));
    try {
      assert.throws(() => readSharedPrefixes(dir), /ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Both programs, from a copy of the tree. Neither may hold names of its own.
  const CHECK = "artifacts/api-server/src/scripts/checkMigrationPrefixes.ts";
  const PLANNER = "scripts/src/apply-migrations.ts";
  const tree = (files: string[], list: unknown, use: (root: string) => void) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "shared-prefixes-tree-"))); // the planner compares its own path
    try {
      const migrations = join(root, "artifacts/api-server/src/migrations");
      for (const d of ["artifacts/api-server/src/scripts", "artifacts/api-server/src/lib", "artifacts/api-server/src/migrations", "scripts/src", ".github/scripts"]) mkdirSync(join(root, d), { recursive: true });
      for (const f of [CHECK, "artifacts/api-server/src/scripts/migrationPrefixRules.ts", "artifacts/api-server/src/lib/ciSupabaseGuard.mjs", "artifacts/api-server/src/lib/supabaseTargetPolicy.mjs", ".github/scripts/assert-nonprod-supabase.sh", PLANNER]) copyFileSync(join(ROOT, f), join(root, f));
      writeFileSync(join(root, "package.json"), '{"type":"module"}');
      for (const f of files) writeFileSync(join(migrations, f), "select 1;\n");
      writeFileSync(join(migrations, ORDER_OVERRIDES_FILE), '{"overrides":[]}');
      writeFileSync(join(migrations, SHARED_PREFIXES_FILE), JSON.stringify(list));
      use(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  // The planner's dry run against an empty ledger. A refusal comes before anything else it could stop on.
  const programs = (root: string) => {
    const connection = join(root, "connection.mjs");
    writeFileSync(connection, "globalThis.fetch = async (url, init) => new Response(JSON.parse(init.body).query.includes('to_regclass(') ? '[{\"present\":false}]' : '[]', { status: 200 });");
    const start = (file: string, args: string[], before: string[]) => {
      const r = spawnSync(process.execPath, ["--import", "tsx/esm", ...before.flatMap((b) => ["--import", b]), join(root, file), ...args], {
        cwd: resolve(HERE, ".."), encoding: "utf8",
        env: {
          PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co", SUPABASE_PROJECT_TOKEN: "not-a-token",
          CI_SUPABASE_PROJECT_REF: "aaaaaaaaaaaaaaaaaaaa", KNOWN_PROD_PROJECT_REF: "bbbbbbbbbbbbbbbbbbbb",
        },
      });
      assert.ifError(r.error);
      return r.stdout + r.stderr;
    };
    return { check: start(CHECK, [], []), planner: start(PLANNER, ["--dry-run"], [pathToFileURL(connection).href]) };
  };

  it("are read by the prefix check and the planner from one file", () => {
    const list = JSON.parse(readFileSync(join(MIGRATIONS_DIR, SHARED_PREFIXES_FILE), "utf8"));
    const noOrder = /the pending set has no defined order/;
    const passed = /check:migration-prefixes PASSED/;
    tree(PAIRS.flat(), list, (root) => {
      const both = programs(root);
      assert.match(both.check, passed, both.check);
      assert.doesNotMatch(both.planner, noOrder);
      assert.match(both.planner, /Would apply 4 migration\(s\), IN THIS ORDER:/, both.planner);
    });
    // The same files, and only the list is different: both programs change their answer.
    tree(PAIRS.flat(), { ...list, shared: list.shared.filter((s: { files: string[] }) => !s.files[0].startsWith("4076")) }, (root) => {
      const both = programs(root);
      assert.doesNotMatch(both.check, passed);
      assert.match(both.check, /4076/);
      assert.match(both.planner, noOrder);
      assert.match(both.planner, /prefix 4076/);
      assert.doesNotMatch(both.planner, /prefix 4075/);
    });
    tree([...PAIRS.flat(), "4075_third.sql"], list, (root) => {
      const both = programs(root);
      assert.doesNotMatch(both.check, passed);
      assert.match(both.check, /4075_third\.sql/);
      assert.match(both.planner, /4075_third\.sql has it too/);
    });
    for (const file of [CHECK, PLANNER]) {
      const lists = readFileSync(join(ROOT, file), "utf8").match(/4075_distribution_stats_classify_enum|4076_place_contributor_stamp_tiers/g);
      assert.equal(lists, null, `${file} names a release file of a pair itself`);
    }
  });
});
