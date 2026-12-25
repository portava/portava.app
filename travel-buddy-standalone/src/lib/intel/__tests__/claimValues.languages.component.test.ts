/**
 * What a chip says about a place when the server sends a value as a bare code: who is there, what is played, whether
 * something is left, how a route runs. English shows the code as it always has, the other languages its words.
 */
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const VALUES = [
  ['crowd.mix', 'expat'], ['music.current', 'hip_hop'], ['inventory.status', 'sold_out'], ['transit.condition', { level: 'closed' }], ['vibe.state', 'high_energy'],
] as const;

describe.each([
  ['en', ['Expat', 'Hip_hop', 'Sold_out', 'Closed', 'High_energy']],
  ['ko', ['외국인 거주자', '힙합', '매진', '운행 중단', '활기참']],
  ['zh', ['旅居外国人', '嘻哈', '已售罄', '停运', '热闹']],
] as const)('a value that is a code, in %s', (locale, words) => {
  const app = inLanguage(locale, () => require('../display.ts') as typeof import('../display.ts'));
  it('is shown in the words of the language', () => {
    const { formatClaimValue } = app();
    expect(VALUES.map(([claim, value]) => formatClaimValue(claim, value))).toEqual(words);
  });
});
