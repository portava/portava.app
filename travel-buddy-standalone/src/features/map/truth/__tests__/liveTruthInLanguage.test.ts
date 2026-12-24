/**
 * The truth rules of the map in a language other than English. They decide by the age of a reading and never by the
 * words they show for it, so an old reading must not look current where nothing ends in "ago".
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { ar } from '../../../../i18n/catalogs/ar/index.ts';
import { setActiveLocale, withoutMarks } from '../../../../i18n/core.ts';
import type { MapObject } from '../../../../types/mapObjects.ts';

setActiveLocale('ar', ar); // before the module loads: it makes its tables of words once
const { buildWhyLines, freshnessLabel } = require('../liveTruth.ts') as typeof import('../liveTruth.ts');

const NOW = Date.UTC(2026, 7, 28, 12, 0);
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const PLACE: MapObject = {
  id: 'place:p1', kind: 'place', geometry: { type: 'Point', coordinates: [108.22, 16.06] }, title: 'Cộng Cà Phê',
  privacyClass: 'place_level', renderingPriority: 55, activity: 'busy', confidence: 'strong', sourceRefs: ['a', 'b'],
};
const why = (place: Partial<MapObject>) => buildWhyLines({ ...PLACE, ...place }, NOW).map((line) => withoutMarks(line.text));

it('a stale reading says that it is one, a fresh reading does not', () => {
  assert.equal(withoutMarks(freshnessLabel('recent', minutesAgo(12), NOW)), 'قبل 12 دقيقة');
  assert.equal(withoutMarks(freshnessLabel('stale', minutesAgo(12), NOW)), 'آخر تأكيد قبل 12 دقيقة');
});

it('an observation older than a day is called a former one, and what was seen keeps its strength', () => {
  assert.deepEqual(why({ freshness: 'historical', observedAt: minutesAgo(3 * 24 * 60) }), ['عدة تقارير سابقة من مسافرين', 'النشاط المرصود: مزدحم', 'مشاهدة سابقة']);
  assert.deepEqual(why({ freshness: 'recent', observedAt: minutesAgo(12), confidence: 'unverified' }), ['عدة تقارير حديثة من مسافرين', 'النشاط حسب التقارير: مزدحم', 'قبل 12 دقيقة']);
});
