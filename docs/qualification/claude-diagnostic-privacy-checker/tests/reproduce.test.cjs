'use strict';
/** Shows each defect on the FROZEN snapshot. These tests pass because the defect is there. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defects, clean } = require('./cases/table.cjs');
const { FROZEN } = require('./lib/harness.cjs');

for (const c of defects) test(`${c.finding} reproduced: ${c.name}`, async () => assert.equal(c.leaks(await c.run(FROZEN)), true));
for (const c of clean) test(`${c.finding} clean control: ${c.name}`, async () => {
  const r = await c.run(FROZEN);
  assert.equal(c.leaks(r), false);
  for (const k of c.keep) assert.match(c.text(r), k);
});
