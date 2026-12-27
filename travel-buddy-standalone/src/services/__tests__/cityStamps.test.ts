import { it } from 'node:test';
import assert from 'node:assert/strict';
import { stampFront, nearby, activities, lights, readStyle, cleanDistrict, original } from '../../lib/cityStamps/personal.ts';
import { CITY_ALIASES, CITY_CENTROIDS } from '../../lib/cityCentroids.ts';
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
    assert.equal(design(scene.city,design(scene.city,scene.country).country).scene,scene);
    const mini = plate(scene.city,scene.country,44);
    assert.ok(!artwork.has(mini),scene.city);
    artwork.add(mini);
  }
  assert.ok(artwork.size >= 227);
});

it('prints repeatable, distinct pictures for the offline city index, including historical names', () => {
  const seen = new Map<string,string>();
  for (const city of Object.keys(CITY_CENTROIDS)) {
    assert.ok(design(city).scene, city);
    const normalized = normalizeName(design(city).city);
    const small = plate(city,undefined,44);
    assert.equal(small,plate(city,undefined,44));
    assert.equal(seen.get(small) ?? normalized,normalized);
    assert.doesNotMatch(small,/NaN|undefined|Infinity/);
    seen.set(small, normalized);
  }
  for (const [alias, canonical] of Object.entries(CITY_ALIASES)) {
    assert.equal(plate(alias), plate(canonical), alias);
  }
  assert.ok(seen.size > 200);
  assert.notEqual(plate('Springfield','US',44),plate('Springfield','AU',44));
  assert.doesNotMatch(plate('A</text><script>alert(1)</script>','GB'), /<script>/);
});

it('keeps real landmarks tied to their country while extending to new places', () => {
  assert.equal(design('San José', 'United States').scene, undefined);
  assert.equal(design('San José', 'Costa Rica').scene?.city, 'San José');
  assert.equal(plate('Kiev','UA'), plate('Kyiv','Ukraine'));
  assert.equal(plate('Gothenburg','SE'), plate('Göteborg','Sweden'));
  assert.notEqual(plate('Springfield','US',44),plate('Springfield','CA',44));
});

it('draws every light and activity separately, with bounded and escaped district captions', () => {
  const print = (style: typeof original) => cityStampSvg(design('Tokyo','JP'),180,'proof',style);
  assert.equal(print(original),plate('Tokyo','JP'));
  const variants = new Set<string>();
  for (const light of Object.keys(lights) as (keyof typeof lights)[]) {
    for (const activity of Object.keys(activities) as (keyof typeof activities)[]) {
      const art = print({ light, activity, district: 'Asakusa' });
      assert.doesNotMatch(art,/undefined|NaN|Infinity/);
      variants.add(art);
    }
  }
  assert.equal(variants.size, 65);
  assert.notEqual(print({...original,district: 'Shibuya'}), print({...original,district: 'Shinjuku'}));
  assert.equal(cleanDistrict('Main   Square <&>'), 'Main Square');
  assert.equal(cleanDistrict('a'.repeat(200)).length, 22);
  assert.doesNotMatch(print({...original,district: 'a</text><script>'}), /<script>/);
  assert.equal(readStyle('bad'), null);
  assert.equal(readStyle(JSON.stringify({...original, light: 'constructor'})), null);
});

it('changes the main picture for every suggested neighborhood even without text, badges or a lighting change', () => {
  const pictures = new Set<string>();
  for (const scene of scenes) {
    const base = design(scene.city, scene.country);
    const thumbnail = (district: string) => cityStampSvg(base, 40, 'tile', { ...original, light:'day', district });
    const city = thumbnail('');
    assert.ok(nearby(scene.city).length >= 2, scene.city);
    for (const area of nearby(scene.city)) {
      const art = thumbnail(area.name);
      assert.notEqual(art, city, area.name);
      assert.doesNotMatch(art, /undefined|NaN/);
      assert.equal(pictures.has(art), false, area.name);
      pictures.add(art);
    }
  }
  assert.equal(pictures.size, 472);
  const small = (city: string, district: string) =>
    cityStampSvg(design(city), 40, 'tile', { ...original, district });
  assert.equal(small('Tokyo', 'Shibuya'), small('東京', '渋谷区'));
  assert.equal(small('Tokyo', 'Shinjuku City'), small('Tokyo', 'Shinjuku'));
  assert.equal(small('Kyoto', 'Shibuya'), small('Kyoto', ''));
  assert.equal(small('Tokyo', 'Manhattan'), small('Tokyo', ''));
});

it('preserves complete print editions and rejects invalid or unsafe additions', () => {
  const style = { ...original, district:'Shibuya', season:'spring', weather:'rain', trip:'friends',
    occasion:'birthday', culture:'ride', edition:'second', inscription:'A day together', date:'2024-02-29' } as const;
  assert.deepEqual(stampFront(style), style);
  for (const patch of [{date:'2025-02-29'},{trip:'abc'},{inscription:'<svg>'},{weather:'storm'}])
    assert.equal(stampFront({...style,...patch}),null);
  assert.notEqual(cityStampSvg(design('Tokyo'),180,'print',style), plate('Tokyo'));
});
