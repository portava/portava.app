'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { check, at, FIX, fs, path } = require('./support.cjs');
const { reviews } = JSON.parse(fs.readFileSync(path.join(FIX, 'reviews.json'), 'utf8'));
const r = check('broken', { reviews });

test('a confirmed review promotes its call site and is counted once', () => {
  const [s] = at(r, 'unread-param.tsx'); assert.equal(s.status, 'confirmed'); assert.equal(s.toolStatus, 'suspected');
  assert.equal(r.confirmedCount, check('broken').confirmedCount + 1);
});
test('a dismissal clears only the named rule and keeps the record', () => {
  const [s] = at(r, 'nullable-id.tsx'); assert.equal(s.status, 'valid'); assert.equal(s.targets[0].issues[0].dismissedBy, 'R-dismiss'); assert.equal(r.dismissed.length, 1);
});
test('a review whose source text changed has no effect and is reported as stale', () => {
  assert.deepEqual(r.staleReviews.map((x) => x.id), ['R-stale', 'R-no-site']); assert.equal(at(r, 'empty-id.tsx')[0].status, 'suspected');
});
test('a finding about a screen needs no call site', () => {
  assert.deepEqual(r.screenFindings, ['R-screen']); const f = r.suspected.reviewed.find((x) => x.id === 'R-screen'); assert.equal(f.anchors[0].line, fs.readFileSync(path.join(FIX, 'broken/app/invite.tsx'), 'utf8').split('\n').findIndex((l) => l.includes('export default function Invite')) + 1);
});
test('a dismissal cannot hide a defect the checker proved', () => {
  const j = check('broken'); const { run } = require('../lib/run.cjs'); const { config } = require('./support.cjs');
  const out = run(path.join(FIX, 'broken'), config(), { reviews: [{ id: 'X', title: 'x', verdict: 'dismissed', sites: [{ file: 'src/cases/missing-screen.tsx', text: 'evnts' }], anchors: [{ file: 'src/cases/missing-screen.tsx', text: 'evnts' }] }] });
  assert.equal(out.sites.filter((s) => s.status === 'confirmed').length, j.sites.filter((s) => s.status === 'confirmed').length);
  const kept = out.sites.find((s) => s.file === 'src/cases/missing-screen.tsx'); assert.deepEqual(kept.issues.map((i) => [i.rule, i.level]), [['NAV001', 'confirmed']]);
});
test('around picks one of two calls that read alike', () => {
  const { run } = require('../lib/run.cjs'); const { config } = require('./support.cjs'); const file = 'src/cases/twins.tsx';
  const review = (m) => run(path.join(FIX, 'broken'), config(), { reviews: [{ id: 'T', title: 't', verdict: 'confirmed', severity: 'low', sites: [{ file, text: "'/events'", ...m }], anchors: [{ file, text: 'Wrong door' }] }] }).review.applied[0].locations.length;
  assert.equal(review({}), 2); assert.equal(review({ around: "onPress={() => router.push('/events')}>Wrong door" }), 1);
});
