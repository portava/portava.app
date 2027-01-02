import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareEventMenu, type MasterRankingShadow } from '../lib/masterRanking/shadow.js';

const fixture = JSON.parse(readFileSync(new URL('../../../../docs/qualification/pulse-trips/events.json', import.meta.url), 'utf8'));
const scope = { viewerId: fixture.context.viewer_id, surface: 'trip_planning' as const, tripId: 'fixture-trip', city: 'Tokyo',
  eventIds: fixture.candidates.map((row: { candidate_id: string }) => row.candidate_id) };
const batch = { city: scope.city, tripId: scope.tripId, context: { ...fixture.context, surface: scope.surface }, candidates: fixture.candidates };

const cases: [string, Awaited<ReturnType<MasterRankingShadow['read']>>, string][] = [
  ['missing facts', null, 'MISSING_OWNER_FACTS'],
  ['different traveler', { ...batch, context: { ...batch.context, viewer_id: 'other' } }, 'SCOPE_MISMATCH'],
  ['different surface', { ...batch, context: { ...batch.context, surface: 'pulse' } }, 'SCOPE_MISMATCH'],
  ['different trip', { ...batch, tripId: 'other' }, 'SCOPE_MISMATCH'],
  ['different city', { ...batch, city: null }, 'SCOPE_MISMATCH'],
  ['one item ID claimed by two creators', {...batch,candidates:[
    ...batch.candidates,{...batch.candidates[0],creator_id:'conflicting-creator'}]}, 'CATALOG_MISMATCH'],
  ['extra candidate', { ...batch, candidates: [...batch.candidates, { candidate_id: 'other' }] }, 'CATALOG_MISMATCH'],
  ['partial candidates', { ...batch, candidates: batch.candidates.slice(1) }, 'CATALOG_MISMATCH'],
  ['foreign candidate', { ...batch, candidates: [{ candidate_id: 'private' }, ...batch.candidates.slice(1)] }, 'CATALOG_MISMATCH'],
  ['old clock', { ...batch, context: { ...batch.context, now_s: batch.context.now_s - 1 } }, 'FRESH_RANKING_REQUIRED'],
];
for (const [name, data, reason] of cases) {
  test(`shadow withholds a result for ${name}`, async () => {
    const received: unknown[] = [];
    await compareEventMenu({ read: async () => data, nowSeconds: () => batch.context.now_s, observe: r => { received.push(r); } }, scope);
    assert.deepEqual(received, [{ status: 'unavailable', reason }]);
  });
}
test('clock movement during ranking requires a fresh owner read', async () => {
  let now = batch.context.now_s;
  const received: unknown[] = [];
  await compareEventMenu({ read: async () => batch, nowSeconds: () => now++, observe: r => { received.push(r); } }, scope);
  assert.deepEqual(received, [{ status: 'unavailable', reason: 'FRESH_RANKING_REQUIRED' }]);
});
test('a failed owner read produces an unavailable result without exposing the error message', async () => {
  const received: unknown[] = [];
  await compareEventMenu({
    read: async () => { throw new Error('private owner detail'); },
    nowSeconds: () => batch.context.now_s,
    observe: result => { received.push(result); },
  }, scope);
  assert.deepEqual(received, [{ status: 'unavailable', reason: 'OWNER_READ_UNAVAILABLE' }]);
});

test('an unavailable HTTP comparison emits only the reference error diagnostic', async () => {
  const seen: unknown[] = [];
  await compareEventMenu({
    read: async () => { throw new Error('private owner detail'); },
    nowSeconds: () => batch.context.now_s,
    observe: (_, receipt) => { seen.push(receipt); },
  }, scope, 'fixture-digest');
  assert.deepEqual(seen, [{mode: 'SHADOW', error: 'OWNER_READ_UNAVAILABLE', served: false}]);
});
