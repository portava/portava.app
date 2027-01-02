/** A day that is stored without a clock is that day everywhere: west of London it was shown as the day before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayOnly } from './dayTime.ts';

const zone = process.env.TZ;
test('dayOnly keeps a calendar day, and reads a moment on the clock of the phone', () => {
  try {
    for (const [TZ, moment] of [['America/Los_Angeles', 'Dec 23, 2026'], ['UTC', 'Dec 24, 2026'], ['Asia/Tokyo', 'Dec 24, 2026']]) {
      process.env.TZ = TZ;
      assert.equal(dayOnly('2026-12-24'), 'Dec 24, 2026', TZ);
      assert.equal(dayOnly('2026-12-24T03:00:00Z'), moment, TZ);
      assert.equal(dayOnly(new Date('2026-12-24T03:00:00Z')), moment, TZ);
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});
