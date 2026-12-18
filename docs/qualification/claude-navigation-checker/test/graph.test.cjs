'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { check, config, FIX, fs, path } = require('./support.cjs');
const { run } = require('../lib/run.cjs');
const { resolve, literalSegs, buildRoutes } = require('../lib/routes.cjs');

const good = check('good'); const broken = check('broken'); const cycle = check('cycle');

test('unconditional redirect loops are confirmed', () => {
  assert.deepEqual(cycle.confirmed.redirectCycles.map((c) => c.path), [['a', 'b', 'a'], ['self', 'self']]);
  assert.deepEqual(cycle.confirmed.redirectCycles[0].edges, ['app/a.tsx:2', 'app/b.tsx:3']);
});
test('a loop that depends on state is only a lead', () => {
  assert.equal(cycle.graph.conditionalRedirectLoops.length, 1); assert.match(cycle.graph.conditionalRedirectLoops[0].join(), /c -> d .*d -> c/);
});
test('a screen without a link is a lead, not a defect', () => {
  assert.deepEqual(cycle.graph.unreached.map((u) => u.screen), ['orphan']); assert.equal(cycle.confirmedCount, 2);
});
test('a hidden tab is listed as hidden and its links stay valid', () => {
  assert.deepEqual(good.hiddenTabs, ['(tabs)/trips']); assert.equal(good.confirmedCount, 0);
  assert.ok(good.sites.filter((s) => s.targets.some((t) => t.screen === '(tabs)/trips')).every((s) => s.status === 'valid'));
});
test('test-only links stay out of the graph but the file is counted', () => {
  assert.equal(good.sites.filter((s) => /__tests__|nowhere/.test(`${s.file} ${s.expression}`)).length, 0);
  assert.equal(good.reconciliation.files.byCategory.test, 1);
});
test('files and registry are compared in both directions', () => {
  const r = broken.registry;
  assert.deepEqual(r.filesMissingFromRegistry, ['empty']); assert.deepEqual(r.registryWithoutFile.map((x) => x.path), ['gone/index']);
  assert.deepEqual(r.layoutsWithoutFile, ['ghost/_layout']); assert.deepEqual(r.duplicatePaths, ['trip/[id]']); assert.deepEqual(r.unknownParents.map((x) => x.parent), ['evnts']);
  assert.deepEqual(broken.deepLinks.map((d) => [d.deepLink, d.resolvesTo]), [['/journey/[id]', null]]);
  for (const k of ['filesMissingFromRegistry', 'registryWithoutFile', 'layoutsMissingFromRegistry', 'layoutsWithoutFile', 'duplicatePaths', 'duplicateKeys', 'unknownParents']) assert.deepEqual(good.registry[k], [], k);
});
test('a Back without a history check is a lead when a generated link can open the screen first', () => {
  assert.deepEqual(broken.leads.coldStartBack, [{ screen: 'event/[id]', openedBy: ['link built at src/cases/cold-share.tsx:2'], unguardedBack: ['app/event/[id].tsx:4'] }]);
  assert.deepEqual(good.leads.coldStartBack, []);
});
test('a push to the screen it starts from is a lead', () => assert.deepEqual(broken.leads.selfPushes.map((x) => x.screen), ['event/[id]']));

test('every file and every call site is counted once', () => {
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  for (const j of [good, broken, cycle]) {
    assert.equal(sum(j.reconciliation.files.byCategory), j.reconciliation.files.total); assert.equal(sum(j.reconciliation.callSites.byStatus), j.sites.length);
    assert.equal(j.reconciliation.callSites.direct + j.reconciliation.callSites.throughHelpers, j.sites.length); assert.ok(j.reconciliation.files.balanced && j.reconciliation.callSites.balanced);
    assert.equal(new Set(j.sites.map((s) => s.id)).size, j.sites.length);
  }
});
test('each platform gets its own file', () => {
  const r = Object.fromEntries(run(path.join(FIX, 'good'), config()).routes.map((x) => [x.id, x]));
  assert.deepEqual(r.camera.files, { ios: { rel: 'app/camera.native.tsx', rank: 1 }, android: { rel: 'app/camera.native.tsx', rank: 1 }, web: { rel: 'app/camera.web.tsx', rank: 2 } });
  assert.deepEqual(r.scanner.platforms, ['ios', 'android']);
});
test('route matching: static, dynamic, catch-all, groups and group arrays', () => {
  const files = ['(a,b)/x.tsx', 'p/[id].tsx', 'p/new.tsx', 'p/[...rest].tsx', '(g)/q/index.tsx', '(h)/q/index.tsx'].map((f) => ({ rel: `app/${f}`, category: 'screen' }));
  const routes = buildRoutes(files, { appDir: 'app' }); const to = (p, from) => { const r = resolve(literalSegs(p), routes, 'ios', from); return r.status === 'match' ? r.route.id : r.status; };
  assert.equal(to('/x'), '(a,b)/x'); assert.equal(to('/(b)/x'), '(a,b)/x'); assert.equal(to('/(c)/x'), 'none'); assert.equal(to('/p/new'), 'p/new'); assert.equal(to('/p/1'), 'p/[id]'); assert.equal(to('/p/1/2'), 'p/[...rest]'); assert.equal(to('/p'), 'none');
  assert.equal(to('/p/(c)'), 'none', 'a group name is never an id');
  assert.equal(to('/(h)/q'), '(h)/q/index'); assert.equal(to('/q', ['(h)']), '(h)/q/index');
});
test('fixture sources are plain text with no dependency folder', () => assert.equal(fs.existsSync(path.join(FIX, 'good', 'node_modules')), false));
