'use strict';
/**
 * The acceptance test for the patches. Point APP_ROOT at any checkout:
 *   APP_ROOT=/path/to/checkout node --test tests/regression.test.cjs
 * It fails on the frozen snapshot and passes on build/patched.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { defects, clean, delivered } = require('./cases/table.cjs');
const M = require('./cases/mobile.cjs');
const { FROZEN, load, collectConsole, printed } = require('./lib/harness.cjs');
const ROOT = path.resolve(process.env.APP_ROOT || path.join(__dirname, '../build/patched'));

for (const c of [...defects, ...clean]) {
  test(`${c.finding} ${c.name}`, async () => {
    const after = await c.run(ROOT);
    assert.equal(c.leaks(after), false, 'the canary reached the sink');
    for (const k of c.keep) assert.match(c.text(after), k, 'a useful diagnostic was lost');
    assert.deepEqual(after.visible, (await c.run(FROZEN)).visible, 'what the person or caller receives changed');
  });
}
for (const [plant, count] of Object.entries(delivered)) {
  test(`DP-07 the person's own media events still arrive: ${plant}`, async () => {
    const { sent } = await M.mediaBatch(ROOT, plant);
    assert.equal(sent.filter((x) => x.as === 'A').flatMap((x) => x.media).length, count);
    assert.equal(sent.some((x) => x.as === 'B'), false);
  });
}
test('DP-07 a failed send is not retried under a later account', async () => assert.equal((await M.mediaBatch(ROOT, 'retry')).sent.length, 1));
test('DP-05 an error whose message is not text does not break the logger', () => {
  const con = collectConsole();
  const m = load('src/lib/serviceErrorLog.ts', { root: ROOT, side: 'mobile', globals: con, stubs: { 'src/lib/sentry.ts': { getSentry: () => null } } });
  m.logServiceError('x.y', { raw: Object.assign(new Error('x'), { message: { a: 1 } }) });
  m.logServiceError('x.y', { raw: Symbol('s') });
  assert.equal(printed(con.lines).length, 2);
});
