/**
 * Places in another language, where a value and its words live side by side: what is shown changes, what is stored or
 * decided on does not.
 *
 * Run: node --import tsx/esm --test src/features/discovery/__tests__/placesInLanguages.test.ts
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { speaking } from '../../../i18n/testing/speaking.ts';
import { shownPlace, shownPlaceName } from '../../../lib/location/shownPlace.ts';
import { listedHoursText } from '../listedHours.ts';
import { whyNowPresentation, type DiscoveryCandidate } from '../candidateProjection.ts';
import { zeroStateSectionLabel } from '../../../platform/input-assistance/geographic/geoSuggestions.ts';
import type { InputSuggestion } from '../../../platform/input-assistance/types/inputSuggestion.ts';

it('shows the country in the language of the reader and leaves every other part of a place alone', async () => {
  const shown = () => ['Đà Nẵng, Vietnam', 'Vietnam', 'Bến Thành Market', 'Savannah, GA, USA'].map(shownPlace);
  assert.deepEqual(shown(), ['Đà Nẵng, Vietnam', 'Vietnam', 'Bến Thành Market', 'Savannah, GA, USA']);
  assert.deepEqual(await speaking('vi', shown), ['Đà Nẵng, Việt Nam', 'Việt Nam', 'Bến Thành Market', 'Savannah, GA, Hoa Kỳ']);
  assert.deepEqual((await speaking('ko', shown)).slice(0, 3), ['Đà Nẵng, 베트남', '베트남', 'Bến Thành Market']);
  assert.deepEqual((await speaking('zh', shown)).slice(0, 3), ['Đà Nẵng，越南', '越南', 'Bến Thành Market']);
  assert.deepEqual((await speaking('ja', shown)).slice(0, 3), ['Đà Nẵng、ベトナム', 'ベトナム', 'Bến Thành Market']);
  assert.deepEqual(await speaking('es', shown), ['Đà Nẵng, Vietnam', 'Vietnam', 'Bến Thành Market', 'Savannah, GA, Estados Unidos']);
  assert.deepEqual((await speaking('ar', shown)).slice(0, 3), ['Đà Nẵng, فيتنام', 'فيتنام', 'Bến Thành Market']);
});

it('a spot without a name is stored under one name and shown in the language of the reader', async () => {
  const spot = { type: 'place' as const, name: 'Current Location' };
  assert.equal(shownPlaceName(spot), 'Current Location');
  assert.equal(await speaking('vi', () => shownPlaceName(spot)), 'Vị trí hiện tại');
  assert.equal(spot.name, 'Current Location');
});

it('names the days of listed hours and keeps them as the data has them in English', async () => {
  const hours = () => listedHoursText('Mo-Fr 09:00-18:00; Su off');
  assert.equal(hours(), 'Listed hours: Mo-Fr 09:00-18:00; Su off');
  assert.equal(await speaking('vi', hours), 'Giờ mở cửa niêm yết: Thứ 2-Thứ 6 09:00-18:00; CN Nghỉ'); // closed all day, which is another word than closed now
});

it('says a claim with a number as a sentence, in English word for word as before', async () => {
  const candidate: DiscoveryCandidate = {
    id: 'p1', whyNow: ['queue_20m', 'reported_vibe_high_energy'], whyForUser: [], confidence: 0.8, truthClass: 'observed', reasons: [],
    freshness: { state: 'fresh', ageMs: 0, servedFrom: 'live' }, whyNowExpiresAtMs: 2_000,
  };
  const claims = () => whyNowPresentation(candidate, 1_000).claims;
  assert.deepEqual(claims(), ['queue 20m', 'reported vibe high energy']);
  assert.equal((await speaking('ar', claims))[0], 'الانتظار في الطابور: \u206820 د\u2069');
});

it('files a place of a trip under the trips also when the reason comes in another language', async () => {
  const row = { id: 'geo.city:default:active_trip:0', type: 'personalized', reason: 'Chuyến đi hiện tại' } as InputSuggestion;
  assert.equal(await speaking('vi', () => zeroStateSectionLabel(row)), 'Chuyến đi của bạn');
  assert.equal(await speaking('vi', () => zeroStateSectionLabel({ ...row, id: 'geo.city:default:current:0' })), 'Gợi ý cho bạn');
});
