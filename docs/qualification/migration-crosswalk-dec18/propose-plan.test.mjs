import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { HEADER, proposePlan, recordedRollback, STATUS } from './propose-plan.mjs';
import { approvedPlan, recordedPlan, verifyReleasePlan } from './verify-release-plan.mjs';

const text = readFileSync(new URL('dec29-proposal-4492.csv', import.meta.url), 'utf8');
const rows = text.trimEnd().split('\n').slice(1).map((l) => l.split(','));
const files = rows.map((r) => r[2]);

test('the proposal holds the order, the digests and the shapes of the files as they are now', () => {
  assert.equal(proposePlan(files), text);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(files, [...files].sort());
});

test('it names every release file from 4407 on, and every file of the approved plan', () => {
  const later = readdirSync(new URL('../../../artifacts/api-server/src/migrations/', import.meta.url)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '4407').sort();
  assert.deepEqual(files.filter((f) => f >= '4407'), later);
  const approved = approvedPlan.trimEnd().split('\n').slice(1).map((l) => l.split(',')[1]);
  assert.deepEqual(approved.filter((f) => !files.includes(f)), []);
  assert.deepEqual(files.filter(file => approved.includes(file)), approved);
  assert.deepEqual(files.filter(file => !approved.includes(file)).map(f => f.slice(0, 4)),
    ['4476', '4477', '4480', '4482', '4483', '4491', '4492']);
});

test('the deployment proposal remains held and cannot substitute for the approved file list', () => {
  assert.equal(text.split('\n')[0], HEADER);
  assert.ok(rows.every((r) => r.length === 12 && r[0] === STATUS && r[5] === 'not read'));
  assert.throws(() => verifyReleasePlan({}, {}, text), assert.AssertionError);
});

test('retain the original proposal and its two rehearsals through 4462', () => {
  const history = readFileSync(new URL('dec27-plan-proposal.csv', import.meta.url), 'utf8');
  const original = history.trimEnd().split('\n').slice(1).map(line => line.split(',')[2]);
  assert.equal(original.length, 123);
  assert.deepEqual(files.slice(0, 123), original);
  const historical = recordedPlan.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  assert.deepEqual(original.slice(0, 83), historical);
  assert.equal(proposePlan(original, recordedRollback('rollback-through-4462.csv'),
    recordedRollback('pg17/rollback-through-4462.csv')).replaceAll(STATUS, 'proposal of 2026-12-27; approved by nobody'), history);
});

test('the December 28 proposal and both original rollback records remain reproducible', () => {
  const previous = readFileSync(new URL('dec28-proposal-4484.csv', import.meta.url), 'utf8');
  const approved = approvedPlan.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  const rebuilt = proposePlan(approved, recordedRollback('rollback-through-4484.csv'), recordedRollback('pg17/rollback-through-4484.csv'));
  assert.equal(rebuilt.replaceAll(STATUS, 'deployment proposal of 2026-12-28 (release held)'), previous);
});
