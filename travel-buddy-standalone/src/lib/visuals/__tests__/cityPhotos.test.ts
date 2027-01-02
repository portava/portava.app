import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cityCode, cityPhotoUri, scenePhotoUri } from '../cityPhotos.ts';

const photoId = (uri: string | null) => uri?.match(/photo-([\w-]+)/)?.[1] ?? null;

test('a city is found however its name is written', () => {
  const paris = photoId(cityPhotoUri('Paris'));
  assert.ok(paris);
  for (const name of ['paris', ' Paris ', 'Paris, France', 'PARIS, FR', 'Paris, Île-de-France, France']) {
    assert.equal(photoId(cityPhotoUri(name)), paris, name);
  }
  assert.equal(photoId(cityPhotoUri('New York City')), photoId(cityPhotoUri('New York, NY, USA')));
  assert.equal(photoId(cityPhotoUri('Ciudad de México')), photoId(cityPhotoUri('Mexico City')));
  assert.equal(cityCode('Saigon'), 'SGN');
});

test('no city is shown with a picture of another place', () => {
  for (const name of ['Paris, Texas', 'London, Ontario', 'Barcelona, Venezuela', 'Cebu City', 'Oslo', 'constructor', '', null, undefined]) {
    assert.equal(cityPhotoUri(name), null, String(name));
  }
});

test('a ticket always has a code to print', () => {
  assert.equal(cityCode('Tokyo, Japan'), 'TYO');
  assert.equal(cityCode('Cebu City'), 'CEB');
  assert.equal(cityCode('Oslo'), 'OSL');
  assert.equal(cityCode('São Paulo, Brazil'), 'SAO');
  assert.equal(cityCode('St. Louis'), 'STL');
  assert.equal(cityCode('京都'), '京都');
  assert.equal(cityCode(null), '');
});

test('a picture is asked for in whole pixels', () => {
  assert.match(cityPhotoUri('Tokyo', 226.4, 231.6) ?? '', /&w=226&h=232&/);
  assert.match(scenePhotoUri('wing', 400.5, 300), /&w=401&h=300&/);
});

test('the shade of a photograph a page begins with is deep enough for the white clock, whatever the picture', () => {
  const source = readFileSync(fileURLToPath(new URL('../../../components/ui/CityPhoto.tsx', import.meta.url).href), 'utf8');
  const [, colors, places] = /  hero: \{ colors: \[([^\]]+)\], locations: \[([^\]]+)\]/.exec(source)!;
  const alpha = [...colors!.matchAll(/rgba\(20,20,22,([\d.]+)\)/g)].map((m) => Number(m[1])), at = places!.split(',').map(Number);
  assert.equal(alpha.length, at.length);
  const light = (c: number) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  for (const height of [380, 460, 560]) for (const y of [17, 28, 39]) { // the lines of the clock on an iPhone
    const i = at.findIndex((_, n) => y / height <= at[n + 1]!), part = (y / height - at[i]!) / (at[i + 1]! - at[i]!);
    const a = alpha[i]! + (alpha[i + 1]! - alpha[i]!) * part;
    const ground = 0.2126 * light(20 * a + 255 * (1 - a)) + 0.7152 * light(20 * a + 255 * (1 - a)) + 0.0722 * light(22 * a + 255 * (1 - a));
    assert.ok(1.05 / (ground + 0.05) >= 4.5, `${height} high, ${y} from the top: ${(1.05 / (ground + 0.05)).toFixed(2)}`);
  }
});
