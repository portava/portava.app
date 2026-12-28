import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { HEADER, proposePlan, recordedRollback, STATUS } from './propose-plan.mjs';
import { recordedPlan, verifyReleasePlan } from './verify-release-plan.mjs';

const text = readFileSync(new URL('dec27-plan-proposal.csv', import.meta.url), 'utf8');
const rows = text.trimEnd().split('\n').slice(1).map((l) => l.split(','));
const files = rows.map((r) => r[2]);

test('the proposal holds the order, the digests and the shapes of the files as they are now', () => {
  assert.equal(proposePlan(files, recordedRollback('rollback-through-4462.csv'),
    recordedRollback('pg17/rollback-through-4462.csv')), text);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(files, [...files].sort());
});

test('it names every release file from 4407 on, and every file of the approved plan', () => {
  const later = readdirSync(new URL('../../../artifacts/api-server/src/migrations/', import.meta.url)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '4407').sort();
  assert.deepEqual(files.filter((f) => f >= '4407'), later);
  const approved = recordedPlan.trimEnd().split('\n').slice(1).map((l) => l.split(',')[1]);
  assert.deepEqual(approved.filter((f) => !files.includes(f)), []);
  assert.deepEqual(files.slice(0, approved.length), approved);
});

test('every row says that nobody has approved it, and it is refused as the approved plan', () => {
  assert.equal(text.split('\n')[0], HEADER);
  assert.ok(rows.every((r) => r.length === 12 && r[0] === STATUS && r[5] === 'not read'));
  assert.throws(() => verifyReleasePlan({}, {}, text), assert.AssertionError);
});
