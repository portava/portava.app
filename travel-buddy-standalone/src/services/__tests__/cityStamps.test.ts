import { it } from 'node:test';
import assert from 'node:assert/strict';
import { CITY_CENTROIDS } from '../../lib/cityCentroids.ts';
import { cityDesign, scenes, normalizeName } from '../../lib/cityStamps/catalog.ts';
import { cityStampSvg } from '../../lib/cityStamps/postage.ts';
import type { PassportStamp } from '../../types/models.ts';

const stamp: PassportStamp = { kind: 'city', label: 'City Explorer', id: 'abc', earnedAt: '2026-01-02' };
const design = (city: string, country?: string) => cityDesign({ ...stamp, city, country })!;
const plate = (city: string, country?: string, size = 180) => cityStampSvg(design(city, country), size, 'proof');

it('matches city aliases exactly, respects country disambiguation and never reconstructs a hidden place', () => {
  assert.equal(plate('Cebu City','PH'), plate('cebu', 'Philippines'));
  assert.equal(plate('Đà Nẵng','Vietnam'), plate('Da Nang','VN'));
  assert.equal(plate('NYC','US'), plate('New York City','United States'));
  assert.equal(design('Paris','US').scene, undefined);
  assert.equal(design('New London','GB').scene, undefined);
  assert.equal(cityDesign({ ...stamp, label:'Tokyo', city:null }), null);
  assert.equal(cityDesign({ ...stamp, label:'Tokyo', city:'Tokyo', locked:true }), null);
  assert.equal(cityDesign({ ...stamp, kind:'safe', city:'Tokyo' }), null);
  assert.equal(cityDesign({ ...stamp, kind:'plan', city:'Tokyo', verification:'decorative' }), null);
  assert.equal(cityDesign({ ...stamp, label:'Tokyo' })?.scene?.city, 'Tokyo');
});

it('keeps all authored landmark scenes distinct even below the size at which labels are drawn', () => {
  const artwork = new Set<string>();
  for (const scene of scenes) {
    assert.equal(design(scene.city,scene.country).scene,scene);
    const mini = plate(scene.city,scene.country,44);
    assert.ok(!artwork.has(mini),scene.city);
    artwork.add(mini);
  }
  assert.ok(artwork.size >= 40);
});

it('prints repeatable, distinct pictures for the offline city index, including places outside the illustrated set', () => {
  const seen = new Map<string,string>();
  for (const city of Object.keys(CITY_CENTROIDS)) {
    const normalized = normalizeName(design(city).city);
    const small = plate(city,undefined,44);
    assert.equal(small,plate(city,undefined,44));
    assert.equal(seen.get(small) ?? normalized,normalized);
    assert.doesNotMatch(small,/NaN|undefined|Infinity/);
    seen.set(small, normalized);
  }
  assert.ok(seen.size > 200);
  assert.notEqual(plate('Springfield','US',44),plate('Springfield','AU',44));
  assert.doesNotMatch(plate('A</text><script>alert(1)</script>','GB'), /<script>/);
});
