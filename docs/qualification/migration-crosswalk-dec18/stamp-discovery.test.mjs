// These hashes are the reviewed sources. A matching receipt skips only the
// exact filename. The four competing Discovery numbers are not aliases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAUSED, pausesFor, rollbackOf } from './rollback-files.mjs';
import { assertUnambiguousOrder, checksumOf, listMigrationFiles, planApply, readSharedPrefixes }
  from '../../../scripts/src/apply-migrations.ts';

const dir = new URL('../../../artifacts/api-server/src/migrations/', import.meta.url);
const source = readFileSync(new URL('dec29-stamp-discovery-sources.csv', import.meta.url), 'utf8');
const rows = source.trimEnd().split('\n').slice(1).map(line => line.split(','));
const disk = rows.map(([, filename]) => ({ filename, sql: readFileSync(new URL(filename, dir), 'utf8') }));
const known = listMigrationFiles();
const stampReceipts = rows.slice(0, 3).map(([filename, , checksum]) => ({ filename, checksum, applied_by: 'manual' }));

test('the stamp trio and the four renamed Discovery scripts preserve the reviewed SQL', () => {
  assert.deepEqual(rows.map(r => r[0].slice(0, 4)), ['4463', '4464', '4465', '4467', '4468', '4469', '4470']);
  assert.deepEqual(rows.map(r => r[1].slice(0, 4)), ['4463', '4464', '4465', '4493', '4494', '4495', '4496']);
  for (const [i, [source, file, hash, owner]] of rows.entries()) {
    assert.equal(checksumOf(disk[i].sql), hash, file);
    assert.equal(file.slice(4), source.slice(4));
    assert.deepEqual(known.filter(name => name.slice(0, 4) === file.slice(0, 4)), [file]);
    if (owner) {
      assert.deepEqual(known.filter(name => name.slice(0, 4) === source.slice(0, 4)), [owner]);
      assert.ok(assertUnambiguousOrder([owner, source], [...known, source], readSharedPrefixes()).length > 0);
    }
  }
  assert.deepEqual(assertUnambiguousOrder(disk.map(r => r.filename), known, readSharedPrefixes()), []);
});

test('matching stamp receipts are skipped in order, while altered or unproven receipts remain visible', () => {
  const planned = planApply(disk, stampReceipts);
  assert.deepEqual(planned.skipped, stampReceipts.map(r => r.filename));
  assert.deepEqual(planned.pending, disk.slice(3).map(r => r.filename));
  assert.deepEqual(planned.drifted, []);
  for (const row of stampReceipts) {
    const drift = planApply(disk, [{ ...row, checksum: '0'.repeat(64) }]);
    assert.deepEqual(drift.drifted.map(d => d.filename), [row.filename]);
    assert.deepEqual(planApply(disk, [{ ...row, applied_by: 'backfill' }]).unproven, [row.filename]);
  }
});

test('a legacy Discovery receipt must be reconciled explicitly even when the contents match', () => {
  for (const [source, renamed, checksum] of rows.slice(3)) {
    const plan = planApply(disk, [{ filename: source, checksum, applied_by: 'ci' }]);
    assert.deepEqual(plan.orphaned, [source]);
    assert.ok(plan.pending.includes(renamed));
  }
});

test('only the three new stamp reversals receive the extra writer pause in the rehearsal', () => {
  const stampFiles = new Set(stampReceipts.map(r => r.filename));
  const extra = "SET rumazi.stamp_writers_paused = 'on';\n";
  assert.ok(!PAUSED.includes('stamp_writers'));
  for (const file of known.filter(name => name >= '4386')) {
    const script = rollbackOf(file);
    if (stampFiles.has(file)) assert.ok(script, file);
    assert.equal(pausesFor(script), stampFiles.has(file) ? PAUSED + extra : PAUSED, file);
  }
});
