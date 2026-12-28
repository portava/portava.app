import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlRows, dataRows, evidenceFile, stableFailure, differences, finalCheckRows, proposalRows, verifierRows, startersOf } from './evidence-rows.mjs';

const text = (rows) => rows.map((r) => r.join(' ~ ')).join('\n');
const changed = (before, after) => { const d = differences(text(before), text(after)); return [d.added.length, d.gone.length]; };

test('a proposal that loses an effect, gains one or stops applying no longer matches the record', () => {
  const was = { 'a-x.sql': { applies: 'applies, and applies again', checksChanged: { 'one check': { before: 'f', after: 't' } }, factsChanged: [{ op: 'change', kind: 'grant-relation', key: 'public.x TO service_role' }] } };
  const now = (edit) => { const p = structuredClone(was); edit(p['a-x.sql']); return changed(proposalRows('shared-ci', was), proposalRows('shared-ci', p)); };
  assert.deepEqual(now(() => {}), [0, 0]);
  assert.deepEqual(now((p) => { p.factsChanged = []; }), [0, 1]);
  assert.deepEqual(now((p) => { p.checksChanged = {}; }), [0, 1]);
  assert.deepEqual(now((p) => { p.checksChanged['one check'].after = 'f'; }), [1, 1]);
  assert.deepEqual(now((p) => { p.factsChanged.push({ op: 'remove', kind: 'trigger', key: 'public.y' }); }), [1, 0]);
  assert.deepEqual(now((p) => { p.applies = 'error: 4082 is not applied here'; }), [1, 1]);
});

test('a lost or kept row is a difference, and the order tables are read in is not', () => {
  const d = (table, missing) => ({ arm: 'shared-ci', table, missing, resurrected: [], extraVsRelease: 1, missingVsRelease: 0 });
  assert.deepEqual(changed(dataRows([d('public.a', []), d('public.b', [])]), dataRows([d('public.b', []), d('public.a', [])])), [0, 0]);
  assert.deepEqual(changed(dataRows([d('public.a', [])]), dataRows([d('public.a', ['row'])])), [1, 1]);
});

test('a new or vanished STOP is a difference, and the time of a run is not', () => {
  const report = (time, extra = '') => `OK | transaction is read only | on\nINFO | receipts: PR 827 | 53 of 53, applied ${time}\nSTOP | receipts: PR 827 | 32 of 53 proven, 21 pending, applied ${time}\n${extra}RESULT | STOP | 1 stop, 0 review\n`;
  const rows = (r) => verifierRows('shared-ci', '3-release', r);
  assert.equal(rows(report('2026-12-18 10:00:00+00')).length, 2);
  assert.deepEqual(changed(rows(report('2026-12-18 10:00:00+00 to x')), rows(report('2026-12-19 05:00:00-05 to y'))), [0, 0]);
  assert.deepEqual(changed(rows(report('2026-12-18')), rows(report('2026-12-18', 'REVIEW | rows: samples | 1\n'))), [1, 0]);
  const control = (time) => controlRows('shared-ci', { x: { noticed: [`STOP | receipts: PR 827 | 52 of 53 proven, 0 pending, applied ${time}`], result: 'RESULT | STOP' } });
  assert.deepEqual(changed(control('2026-12-18 10:00:00+00 to x'), control('2026-12-19 05:00:00-05 to y')), [0, 0]);
  assert.deepEqual(changed(controlRows('shared-ci', { x: { noticed: ['STOP | a'], result: 'RESULT | STOP' } }), controlRows('shared-ci', { x: { noticed: [], result: 'RESULT | STOP' } })), [0, 1]);
});

test('a role that cannot read the receipts is recorded by what it could not read, not by every trigger it then finds unexpected', () => {
  const ledger = 'STOP | ledger is fully visible to this role | 0 receipts', rows = 'STOP | rows: disputed payments without evidence | this role cannot count them';
  const control = (...noticed) => controlRows('shared-ci', { blind: { noticed, result: `RESULT | STOP | ${noticed.length} stop, 0 review` } }).map((r) => r[2]);
  assert.deepEqual(control(ledger, 'STOP | trigger present, but the receipts say it should not be | x on public.y (no recorded file)', rows), [ledger, rows, 'RESULT | STOP | count left out']);
  // Without that first line nothing is left out.
  assert.equal(control('STOP | trigger is disabled | x on public.y', rows).length, 3);
});

test('a repeated line that appears once less is a difference', () => {
  assert.deepEqual(differences('a\na\nb', 'a\nb'), { added: [], gone: ['a'] });
});

test('final checks: what one history breaks in the other is listed, with the clean order that shows it alone', () => {
  const run = (all, failed, last = { files: 1, checks: ['1.sql:1'], failed: [], refused: [] }) => ({ checks: all, failed: failed.map((check) => ({ check, message: `${check} failed` })), refused: [], last });
  const order = (name, lists) => ({ lists, lastApply: { files: 2, checks: ['9.sql:1'], failed: [{ check: '9.sql:1', message: 'm' }], refused: [] } });
  const old = ['1.sql:1', '2.sql:1', '3.sql:1'];
  const runs = {
    release: order('release', { release: run([...old, '9.sql:1'], ['1.sql:1', '9.sql:1']) }),
    pr827: order('pr827', { pr827: run([...old, '8.sql:1'], ['1.sql:1', '2.sql:1']) }),
    'shared-ci': order('shared-ci', { both: run([...old, '8.sql:1', '9.sql:1'], ['1.sql:1', '2.sql:1', '3.sql:1', '8.sql:1', '9.sql:1']) }),
  };
  const rows = finalCheckRows(runs, ['shared-ci']);
  const mixed = rows.filter((r) => r[0] === 'shared-ci' && r[1] === 'whole ledger').map((r) => r.slice(3, 6));
  // 1 fails everywhere and 9 already fails on clean release. 2 passes there, so PR 827 breaks it: an earlier version left that out.
  assert.deepEqual(mixed, [['2.sql:1', 'passes', 'fails'], ['3.sql:1', 'passes', 'passes'], ['8.sql:1', 'not there', 'passes']]);
  // A check that newly fails on the clean release itself shows up as a new line.
  const worse = structuredClone(runs); worse.release.lists.release.failed.push({ check: '3.sql:1', message: 'm' });
  assert.ok(differences(text(rows), text(finalCheckRows(worse, ['shared-ci']))).added.some((l) => l.startsWith('release ~ whole ledger ~ release ~ 3.sql:1')));
  assert.equal(rows.filter((r) => r[1].startsWith('last apply')).length, 2);
});

test('what can start a file is found through any kind of import and through other files', () => {
  const target = 'services/accountDeletion/DeletionDryRun.ts';
  const base = { [target]: '', 'services/accountDeletion/verification.ts': "import { a } from './DeletionDryRun.js';", 'routes/other.ts': "import { b } from '../lib/x.js';" };
  const from = (text, file = 'routes/account.ts') => startersOf({ ...base, [file]: text }, [target]).filter((f) => f === file);
  assert.deepEqual(startersOf(base, [target]), ['services/accountDeletion/verification.ts']);
  for (const text of ["import { x } from '../services/accountDeletion/DeletionDryRun.js';", "import {\n  x,\n  y,\n} from \"../services/accountDeletion/DeletionDryRun.js\";",
    "const m = await import('../services/accountDeletion/DeletionDryRun.js');", "import '../services/accountDeletion/DeletionDryRun.js';", "export * from '../services/accountDeletion/DeletionDryRun.js';",
    "import { verify } from '../services/accountDeletion/verification.js';", "void import(`../services/accountDeletion/verification.js`);"]) assert.deepEqual(from(text), ['routes/account.ts'], text);
  for (const text of ["import type { Report } from '../services/accountDeletion/DeletionDryRun.js';", "import { x } from '../services/other/DeletionDryRun.js';", "import { x } from '../lib/x.js';"]) assert.deepEqual(from(text), [], text);
});

test('only the three version-dependent records use the PostgreSQL 17 evidence', () => {
  for (const name of ['files-release.csv', 'indirect-tables.csv', 'rollback.csv']) {
    assert.equal(evidenceFile(name, '16.15'), name);
    assert.equal(evidenceFile(name, '17.12 (Ubuntu)'), 'pg17/' + name);
  }
  assert.equal(evidenceFile('verifier.csv', '17.12'), 'verifier.csv');
  for (const v of [undefined, '', '18.0', '17x']) assert.throws(() => evidenceFile('rollback.csv', v));
});

for (const [name, prefix] of [
  ['3363_place_copies_client_column_grants.sql:179', 'POSTCONDITION FAILED (3363): a client role lost a column of post_media it must keep: '],
  ['3520_user_stamps_client_column_grants.sql:333', 'POSTCONDITION FAILED (3520): a client role lost a column it must keep: '],
  ['3801_posts_release_timing_columns_withheld.sql:294', 'POSTCONDITION FAILED (3801): a client role lost a posts column it must keep: '],
]) {
  test(name + ' compares all grants including duplicates regardless of order', () => {
    const msg = prefix + 'authenticated.id, anon.id.';
    const expected = prefix + 'anon.id, authenticated.id.';
    assert.equal(stableFailure(name, msg), expected);
    assert.equal(stableFailure('different', msg), msg);
    for (const other of ['Unexpected ' + msg, msg.slice(0, -1), prefix + 'staff.id, anon.id.']) {
      assert.equal(stableFailure(name, other), other);
    }
    for (const list of ['anon.id.', 'anon.id, anon.id, authenticated.id.', 'authenticated.id, anon.city.']) {
      assert.notEqual(stableFailure(name, prefix + list), expected);
    }
  });
}
