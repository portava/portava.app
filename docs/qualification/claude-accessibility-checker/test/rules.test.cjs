'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, of, flags } = require('./helpers.cjs');

const r = scan('app1');
const expect = (title, table) => test(title, () => { for (const [component, want, kind] of table) assert.deepEqual(flags(r, component, kind), want, component); });

expect('names: explicit and inherited names pass', [['ExplicitName', []], ['InheritedText', []], ['InheritedImageLabel', []], ['SwitchNamed', []], ['InputLabelled', []], ['BusyKeepsName', []]]);
expect('names: icon-only, empty and symbol-only names are found', [
  ['IconOnly', ['unnamed']], ['IconOnlyTouchable', ['unnamed', 'missing-role']], ['EmptyLabel', ['unnamed']], ['StarOnly', ['symbol-only-name']],
  ['SwitchUnnamed', ['unnamed']], ['InputBare', ['input-unnamed']], ['InputPlaceholder', ['input-placeholder-only']],
]);
expect('hidden text gives no name, and a hidden decoration does no harm', [['HiddenTextOnly', ['unnamed']], ['HiddenDecoration', []]]);
expect('a name that is swapped for a spinner is found', [['BusyLosesName', ['name-lost-while-busy']]]);

test('wrappers: a forwarded label is judged at each caller', () => {
  assert.deepEqual(flags(r, 'IconButton'), []);
  assert.deepEqual(flags(r, 'LeakyIconButton'), ['unnamed']);
  const inst = of(r, 'LeakyIconButton')[0].instances;
  assert.deepEqual(inst.map((i) => i.name).sort(), ['always', 'never'], 'one caller passes a label, one does not');
  assert.match(inst.find((i) => i.name === 'never').caller, /wrappers\.tsx:\d+/);
});
test('wrappers: a label that is accepted and dropped is found', () => {
  assert.deepEqual(flags(r, 'SwallowsLabel'), ['unnamed']);
  assert.deepEqual(r.dropped.map((d) => [d.component, d.prop]), [['SwallowsLabel', 'accessibilityLabel']]);
});
test('wrappers: a label passed through ...rest counts', () => assert.equal(of(r, 'ForwardsRest')[0].name.v, 'always'));

expect('grouping: a control inside an accessible wrapper is found', [['InnerSave', ['swallowed-by-wrapper']], ['NestedReport', ['swallowed-by-wrapper']]]);
expect('grouping: accessible={false}, a sibling backdrop and a Modal all break the group', [['InnerSaveOk', []], ['SiblingReport', []], ['InModal', []]]);

expect('state: a change shown only by colour is found', [['SelectedByColour', ['state-visual-only']]]);
expect('state: accessibilityState or changing words are enough', [['SelectedAnnounced', []], ['SelectedByWords', []]]);
expect('state: a handler switched off silently is found, native disabled is not', [['DisabledSilently', ['disabled-not-exposed']], ['DisabledNatively', []]]);
test('state: only the error with an alert role counts as announced', () => assert.deepEqual(r.silent.map((s) => [s.component, s.announced]).sort(), [['SilentError', false], ['SpokenError', true]]));

expect('gestures: drag-only is found; an action or move buttons are equivalents', [['DragOnly', ['gesture-without-equivalent']], ['DragWithAction', []], ['DragWithButtons', [], 'gesture']]);
test('gestures: long press alone is left for a device', () => { const c = of(r, 'LongPressOnly')[0]; assert.equal(c.class, 'device-only'); assert.deepEqual(c.device, ['long-press-only']); });

test('ambiguous props are unresolved, never called a defect', () => {
  for (const n of ['SpreadProps', 'UnknownWrapper']) { const c = of(r, n)[0]; assert.equal(c.class, 'unresolved', n); assert.ok(c.unresolved.length, n); assert.ok(!c.flags.includes('unnamed'), n); }
  assert.ok(!of(r, 'ComputedLabel')[0].flags.includes('unnamed'), 'a label from unreadable code is not called missing');
});

test('touch size is worked out only from declared numbers', () => {
  assert.deepEqual([of(r, 'IconOnly')[0].size.w, of(r, 'IconOnly')[0].flags.includes('small-target')], [22, true]);
  assert.equal(of(r, 'InheritedText')[0].size, undefined, 'a box sized by text is not computed');
});

test('a shared control is listed once, with every screen that draws it', () => {
  const c = of(r, 'IconOnly'); assert.equal(c.length, 1);
  assert.deepEqual(c[0].screens, ['app/(tabs)/index.tsx', 'app/settings/index.tsx']);
  assert.deepEqual(c[0].areas, ['Pulse', 'Settings']);
});

test('excluded files are counted and never judged', () => {
  assert.equal(of(r, 'Excluded').length, 0);
  assert.deepEqual(r.totals.files, { production: 10, excluded: 1, test: 2, 'web-sibling': 1 });
  assert.deepEqual(r.totals.excludedControls, { 'RAB and Buddy workflows': 1, 'web-only platform sibling': 1 });
});
test('screens outside the ten areas and undrawn components keep their own class', () => { assert.equal(of(r, 'Other')[0].class, 'other-screen'); assert.equal(of(r, 'Orphan')[0].class, 'no-screen'); });
test('a component loaded with require() is still traced to its screen', () => { assert.deepEqual(flags(r, 'LatePanel'), ['unnamed']); assert.deepEqual(of(r, 'LatePanel')[0].screens, ['app/(tabs)/index.tsx']); });
test('a control behind a constant that is false is set apart', () => assert.equal(of(r, 'LockRow')[0].class, 'switched-off'));
test('totals reconcile', () => assert.equal(Object.values(r.totals.byClass).reduce((a, b) => a + b, 0), r.controls.length));
