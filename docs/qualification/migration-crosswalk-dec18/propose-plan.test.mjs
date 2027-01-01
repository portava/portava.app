import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { HEADER, proposePlan, recordedRollback, STATUS } from './propose-plan.mjs';
import { through4496, approvedPlan, before4485, with4485, qualificationPlan, recordedPlan, through4484, verifyReleasePlan } from './verify-release-plan.mjs';

const text = readFileSync(new URL('dec29-proposal-4496.csv', import.meta.url), 'utf8');
const rows = text.trimEnd().split('\n').slice(1).map((l) => l.split(','));
const files = rows.map((r) => r[2]);
const localText = readFileSync(new URL('dec29-proposal-4501.csv', import.meta.url), 'utf8');
const localFiles = localText.trimEnd().split('\n').slice(1).map(line => line.split(',')[2]);

test('the proposal holds the order, the digests and the shapes of the files as they are now', () => {
  assert.equal(proposePlan(files, recordedRollback('rollback-through-4496.csv'), recordedRollback('pg17/rollback-through-4496.csv')), text);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(files, [...files].sort());
});

test('the held proposal preserves the approved order and covers every release file from 4407 on', () => {
  const later = readdirSync(new URL('../../../artifacts/api-server/src/migrations/', import.meta.url)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= '4407').sort();
  assert.deepEqual(localFiles.filter((f) => f >= '4407'), later);
  assert.deepEqual(localFiles.filter(f => files.includes(f)), files);
  assert.equal(proposePlan(localFiles), localText);
  assert.equal(proposePlan(localFiles, recordedRollback('rollback-local-160.csv'), recordedRollback('pg17/rollback-local-160.csv')), localText);
  assert.ok(localText.trimEnd().split('\n').slice(1).every(row => row.startsWith(STATUS + ',')));
  assert.throws(() => verifyReleasePlan({}, {}, localText), /Approved file list SHA-256/);
  assert.equal(localText.trimEnd().split('\n').map(line => line.slice(line.indexOf(',') + 1)).join('\n') + '\n', qualificationPlan);
  assert.equal(text.trimEnd().split('\n').map(line => line.slice(line.indexOf(',') + 1)).join('\n') + '\n', through4496);
  assert.equal(qualificationPlan, approvedPlan);
  const previous = with4485.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  assert.deepEqual(files.filter(file => previous.includes(file)), previous);
  assert.deepEqual(files.filter(file => !previous.includes(file)), [
    '4463_passport_stamp_styles.sql', '4464_stamp_print_editions.sql',
    '4465_passport_stamp_styles_service_permissions.sql', '4493_rank_events_behavior_observations.sql',
    '4494_coalesce_canonical_discovery_ticks.sql', '4495_discovery_event_range.sql',
    '4496_optimize_discovery_context_and_window_joins.sql',
  ]);
});

test('the deployment proposal remains held and cannot substitute for the approved file list', () => {
  assert.equal(text.split('\n')[0], HEADER);
  assert.ok(rows.every((r) => r.length === 12 && r[0] === STATUS && r[5] === 'not read'));
  assert.throws(() => verifyReleasePlan({}, {}, text), /Approved file list SHA-256/);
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
  const previousFiles = through4484.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  const rebuilt = proposePlan(previousFiles, recordedRollback('rollback-through-4484.csv'), recordedRollback('pg17/rollback-through-4484.csv'));
  assert.equal(rebuilt.replaceAll(STATUS, 'deployment proposal of 2026-12-28 (release held)'), previous);
});

test('reproduce the earlier 143 files from their own rollback records', () => {
  const previous = readFileSync(new URL('dec29-proposal-4492.csv', import.meta.url), 'utf8');
  const order = before4485.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  const rebuilt = proposePlan(order, recordedRollback('rollback-approved-143.csv'), recordedRollback('pg17/rollback-approved-143.csv'));
  assert.equal(rebuilt, previous);
  assert.equal(rebuilt.trimEnd().split('\n').map(row => row.slice(row.indexOf(',') + 1)).join('\n') + '\n', before4485);
});

test('rebuild the previous 144-file proposal with its original reversals', () => {
  const order = with4485.trimEnd().split('\n').slice(1).map(line => line.split(',')[1]);
  const original = readFileSync(new URL('dec29-proposal-with-4485.csv', import.meta.url), 'utf8');
  assert.equal(proposePlan(order, recordedRollback('rollback-approved-144.csv'),
    recordedRollback('pg17/rollback-approved-144.csv')), original);
});
