import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { approvedPlan, through4496 } from './verify-release-plan.mjs';
import { installedHistory } from '../booking-recovery/candidate/installed-history.mjs';

test('booking recovery starts after the actual December 29 and 31 installation batches', () => {
  const { earlier, december29, december31 } = installedHistory();
  const numbers = batch => batch.map(f => Number(f.filename.slice(0, 4)));
  assert.equal(earlier.length, 26);
  assert.deepEqual(numbers(december29), [4463,4464,4465,4476,4477,4480,4482,4483,4485,4491,4492,4493,4494,4495,4496]);
  assert.deepEqual(numbers(december31), [4486,4487,4488,4490,4497,4498,4499,4500,4501]);
  const applied = [...earlier, ...december29, ...december31].map(f => f.filename);
  assert.equal(new Set(applied).size, 50);
  assert.ok(applied.every(name => name >= '4440'));
});

test('the old 151-file approval cannot qualify the current booking rehearsal', () => {
  assert.throws(() => installedHistory(through4496), /ordered booking history/);
});

test('the booking rehearsal rejects altered SQL even in the last batch', () => {
  assert.throws(() => installedHistory(approvedPlan, name =>
    readFileSync(new URL('../../../artifacts/api-server/src/migrations/' + name, import.meta.url), 'utf8')
      + (name.startsWith('4501_') ? '\n' : '')), /4501_location_off_time/);
});
