'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, broken, cleanup, of } = require('./helpers.cjs');
test.after(cleanup);

const N = 'src/components/names.tsx', W = 'src/components/wrappers.tsx', S = 'src/components/states.tsx';
const finding = (targets, extra = {}) => [{ id: 'T-1', rank: 1, severity: 'high', verdict: 'confirmed', title: 't', targets, evidence: [], ...extra }];
const BACK = { file: N, quote: 'onPress={() => router.back()}', rule: 'unnamed' };
const CARD = { file: W, quote: 'style={{ padding: 1 }} onPress={open}', rule: 'swallows-controls' };

test('a confirmed finding is open while its quote is there and the rule fires', () => {
  const r = scan('app1', finding([BACK, CARD]));
  assert.equal(r.reviews[0].status, 'open');
  assert.equal(of(r, 'IconOnly')[0].class, 'confirmed');
  assert.equal(of(r, 'InnerSave')[0].class, 'confirmed');
  assert.deepEqual(r.reviews[0].screens, ['app/(tabs)/index.tsx', 'app/settings/index.tsx']);
});
test('repairing the code closes it', () => {
  const root = broken('app1', [[N, 'onPress={() => router.back()} accessibilityRole="button"', 'onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back"'], [W, 'style={{ padding: 1 }} onPress={open}', 'style={{ padding: 1 }} onPress={open} accessible={false}']]);
  const r = scan(root, finding([BACK, CARD]));
  assert.deepEqual([r.reviews[0].status, ...r.reviews[0].targets.map((t) => t.status)], ['fixed', 'fixed', 'fixed']);
  assert.notEqual(of(r, 'IconOnly')[0].class, 'confirmed');
});
test('repairing one of two leaves it partly open', () => {
  const root = broken('app1', [[W, 'style={{ padding: 1 }} onPress={open}', 'style={{ padding: 1 }} onPress={open} accessible={false}']]);
  assert.equal(scan(root, finding([BACK, CARD])).reviews[0].status, 'partly-open');
});
test('rewritten code becomes stale, with a count of the same rule in that file', () => {
  const t = scan(broken('app1', [[N, 'onPress={() => router.back()}', 'onPress={() => router.dismiss()}']]), finding([BACK])).reviews[0];
  assert.equal(t.status, 'stale'); assert.equal(t.targets[0].status, 'stale'); assert.ok(t.targets[0].stillInFile > 0);
});
test('layout changes alone do not make a quote stale', () => {
  assert.equal(scan(broken('app1', [[N, 'onPress={() => router.back()}', 'onPress={() =>\n      router.back()}']]), finding([BACK])).reviews[0].status, 'open');
});
test('a quote that matches several places must say which one', () => {
  const q = { file: N, quote: 'accessibilityRole="button"', rule: 'unnamed' };
  assert.match(scan('app1', finding([q])).reviews[0].targets[0].why, /matches \d+ places/);
  assert.equal(scan('app1', finding([{ ...q, nth: 4 }])).reviews[0].status, 'open');
});
test('lost evidence asks for a new review', () => {
  const r = scan('app1', finding([BACK], { evidence: [{ file: N, quote: 'not in the file', says: 'x' }] }));
  assert.equal(r.reviews[0].status, 'evidence-changed');
});
test('a false positive clears the rule it was judged on and no other', () => {
  const r = scan('app1', finding([CARD, { file: N, quote: '<TouchableOpacity onPress={onClose}>', rule: 'unnamed' }], { verdict: 'false-positive' }));
  assert.deepEqual(of(r, 'InnerSave')[0].dismissed, ['swallowed-by-wrapper']);
  assert.notEqual(of(r, 'InnerSave')[0].class, 'potential');
  assert.deepEqual(of(r, 'IconOnlyTouchable')[0].dismissed, ['unnamed']);
});
test('an error text can be a target', () => {
  const t = { file: S, quote: '<Text>', nth: 6, rule: 'failure-not-announced' };
  const r = scan('app1', finding([t])); assert.equal(r.reviews[0].status, 'open');
});
