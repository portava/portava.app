/**
 * What a chip says about a place when the server sends a value as a code: who is there, what is played, whether something
 * is left, how a route runs. The code comes bare or in an object with the field of its kind (api-server quickSignal.ts).
 */
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const VALUES = [
  ['crowd.mix', 'expat'], ['music.current', 'hip_hop'], ['inventory.status', 'sold_out'], ['transit.condition', { level: 'closed' }], ['vibe.state', 'high_energy'],
] as const;
const OBJECTS = [
  ['crowd.mix', { mix: 'expat' }], ['music.current', { genre: 'hip_hop', confidence: 0.8 }], ['music.current', { genre: 'none' }],
  ['inventory.status', { item: 'Bánh mì', status: 'sold_out' }], ['transit.condition', { routeOrMode: 'N1', condition: 'delayed' }], ['transit.condition', { routeOrMode: 'N1' }],
  ['vibe.state', { state: 'going_off' }], ['closure.state', { state: 'permanently_closed' }], ['event.status', { status: 'under_way' }], ['crowd.direction', { direction: 'arriving' }], ['closure.state', { state: '' }],
  ['music.current', { genre: 'salsa' }], ['music.current', { genre: 7 }], // a genre newer than this app is shown in its own word
] as const;

describe.each([
  ['en', ['Expat', 'Hip-hop', 'Sold out', 'Closed', 'High energy'], ['Expat', 'Hip-hop', 'No music', 'Bánh mì: Sold out', 'N1: Delayed', '—', 'Going off', 'Permanently closed', 'Under way', 'People arriving', '—', 'Salsa', '—']],
  ['ko', ['외국인 거주자', '힙합', '매진', '운행 중단', '활기참'], ['외국인 거주자', '힙합', '음악 없음', 'Bánh mì: 매진', 'N1: 지연', '—', '열기 최고조', '폐업', '진행 중', '사람들이 오는 중', '—', 'Salsa', '—']],
  ['zh', ['旅居外国人', '嘻哈', '已售罄', '停运', '热闹'], ['旅居外国人', '嘻哈', '没有音乐', 'Bánh mì：已售罄', 'N1：延误', '—', '气氛火爆', '已永久停业', '进行中', '人们正在到来', '—', 'Salsa', '—']],
] as const)('a value that is a code, in %s', (locale, bare, inObjects) => {
  const app = inLanguage(locale, () => require('../display.ts') as typeof import('../display.ts'));
  it('is shown in the words of the language', () => {
    const { formatClaimValue } = app();
    expect(VALUES.map(([claim, value]) => formatClaimValue(claim, value))).toEqual(bare);
  });
  it('is shown too when it comes in an object, with what it is about', () => {
    const { formatClaimValue } = app();
    expect(OBJECTS.map(([claim, value]) => formatClaimValue(claim, value))).toEqual(inObjects);
  });
});
