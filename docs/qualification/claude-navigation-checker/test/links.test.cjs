'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { check, at, rules, FIX, fs, path } = require('./support.cjs');

const good = check('good'); const broken = check('broken');

/** file -> one expectation per call site: [status, screen, rules] */
const GOOD = {
  'grouped-path.tsx': [['valid', '(tabs)/trips']],
  'ungrouped-path.tsx': [['valid', '(tabs)/trips']],
  'group-index.tsx': [['valid', '(tabs)/index']],
  'index-route.tsx': [['valid', 'events/index']],
  'static-over-dynamic.tsx': [['valid', 'event/new']],
  'dynamic-template.tsx': [['valid', 'event/[id]']],
  'object-destination.tsx': [['valid', 'event/[id]']],
  'query-string.tsx': [['valid', 'event/[id]']],
  'catch-all.tsx': [['valid', 'docs/[...path]']],
  'encoded-id.tsx': [['valid', 'event/[id]'], ['valid', 'event/[id]']],
  'constant-table.tsx': [['valid', 'events/index']],
  'go-helper.tsx': [['delegated', null]],
  'helper-caller.tsx': [['valid', 'events/index']],
  'spread-props.tsx': [['valid', 'events/index']],
  'guarded-id.tsx': [['valid', 'event/[id]']],
  'link-component.tsx': [['valid', 'events/index']],
  'hidden-tab.tsx': [['valid', '(tabs)/trips']],
  'platform-sibling.tsx': [['valid', 'camera']],
  'native-only-caller.native.tsx': [['valid', 'scanner']],
  'external-url.tsx': [['intentional', null]],
  'history-back.tsx': [['intentional', null], ['valid', 'events/index']],
  'rab-boundary.tsx': [['excluded', '(rent-a-buddy)/buddy/[id]']],
  'not-a-router.tsx': [],
  'function-table.tsx': [['valid', 'event/[id]']],
  'literal-union.tsx': [['valid', 'events/index']],
  'method-passed-as-value.tsx': [['valid', 'events/index'], ['delegated', null]],
  'self-referencing-spread.tsx': [['runtime-only', 'events/index']],
};
for (const [file, want] of Object.entries(GOOD)) {
  test(`good link: ${file}`, () => {
    const sites = at(good, file);
    assert.deepEqual(sites.map((s) => [s.status, (s.targets[0] && s.targets[0].screen) || null]), want);
    assert.deepEqual(sites.flatMap(rules), [], 'a good link raises no issue');
  });
}

const BROKEN = {
  'missing-screen.tsx': [['confirmed', 'NAV001'], ['confirmed', 'NAV001']],
  'wrong-group.tsx': [['confirmed', 'NAV001']],
  'missing-dynamic-id.tsx': [['confirmed', 'NAV002'], ['confirmed', 'NAV002'], ['confirmed', 'NAV002']],
  'conflicting-param.tsx': [['confirmed', 'NAV003'], ['confirmed', 'NAV003']],
  'platform-gap.tsx': [['confirmed', 'NAV004']],
  'no-default-export.tsx': [['confirmed', 'NAV006']],
  'unread-param.tsx': [['suspected', 'NAV101']],
  'missing-query-param.tsx': [['suspected', 'NAV102']],
  'wrong-id-kind.tsx': [['suspected', 'NAV103']],
  'nullable-id.tsx': [['suspected', 'NAV104']],
  'duplicate-param.tsx': [['suspected', 'NAV105']],
  'empty-id.tsx': [['suspected', 'NAV104,NAV106']],
  'share-link.tsx': [['suspected', 'NAV107'], ['suspected', 'NAV107']],
  'slash-in-value.tsx': [['suspected', 'NAV108']],
  'helper-without-destination.tsx': [['delegated', ''], ['valid', ''], ['suspected', 'NAV109']],
  'shared-field.tsx': [['suspected', 'NAV110']],
  'runtime-server-value.tsx': [['runtime-only', '']],
  'runtime-path-start.tsx': [['runtime-only', '']],
  'runtime-params.tsx': [['runtime-only', '']],
  'runtime-picks-screen.tsx': [['runtime-only', '']],
  'runtime-relative.tsx': [['runtime-only', '']],
  'cold-share.tsx': [['valid', '']],
  'twins.tsx': [['valid', ''], ['valid', '']],
};
for (const [file, want] of Object.entries(BROKEN)) {
  test(`broken or unresolved link: ${file}`, () => assert.deepEqual(at(broken, file).map((s) => [s.status, rules(s).join()]), want));
}

test('every fixture case has an expectation, so a new case cannot pass unnoticed', () => {
  for (const [app, table] of [['good', GOOD], ['broken', BROKEN]]) {
    const files = fs.readdirSync(path.join(FIX, app, 'src/cases')).filter((f) => f !== 'index.tsx');
    assert.deepEqual(files.sort(), Object.keys(table).sort());
  }
});

test('each runtime-only site says why it could not be resolved', () => {
  const why = Object.fromEntries(broken.sites.filter((s) => s.status === 'runtime-only').map((s) => [path.basename(s.file), s.why]));
  assert.deepEqual(why, {
    'runtime-params.tsx': '[id] may come from runtime params', 'runtime-path-start.tsx': 'path-starts-with-runtime-value', 'runtime-picks-screen.tsx': 'runtime-value-selects-the-screen',
    'runtime-relative.tsx': 'relative-path-from-shared-component', 'runtime-server-value.tsx': 'runtime-call',
  });
});

test('each site records file, line, action, expression and required parameters', () => {
  const [s] = at(good, 'object-destination.tsx');
  assert.equal(s.line, 2); assert.equal(s.action, 'router.push'); assert.match(s.expression, /pathname: '\/event\/\[id\]'/); assert.deepEqual(s.targets[0].requiredParams, ['id']);
});

test('relative paths resolve from the folder of the source screen', () => {
  assert.deepEqual(at(good, 'app/settings/index.tsx').map((s) => s.targets[0].screen), ['settings/privacy', 'events/index']);
});

test('all alternatives of a table of route functions are checked', () => {
  assert.deepEqual(at(good, 'function-table.tsx')[0].targets.map((t) => t.screen), ['event/[id]', 'events/index']);
  assert.deepEqual(at(good, 'literal-union.tsx')[0].targets.map((t) => t.screen), ['events/index', '(tabs)/trips']);
});

test('an object that spreads itself ends instead of looping, and keeps the known value', () => {
  const [s] = at(good, 'self-referencing-spread.tsx');
  assert.equal(s.why, 'recursive'); assert.ok(s.targets.some((t) => t.screen === 'events/index'));
});

test('helpers are found without configuration and their callers become call sites', () => {
  assert.deepEqual(good.helpers.map((h) => [h.name, h.argument, h.callers]), [['closeThenGo', 1, 1]]);
  assert.equal(at(good, 'helper-caller.tsx')[0].action, 'helper:closeThenGo');
});

test('a misspelled path names the closest screens', () => {
  assert.deepEqual(at(broken, 'missing-screen.tsx')[1].targets[0].issues[0].near.slice(0, 2).sort(), ['event/[id]', 'events/index']);
});

test('a shared link to a missing screen is suspected, never confirmed', () => {
  for (const s of at(broken, 'share-link.tsx')) assert.equal(s.status, 'suspected');
});
