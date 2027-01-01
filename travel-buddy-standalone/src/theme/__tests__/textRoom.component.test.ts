import { displayWidth } from '../brand.ts';
import { lineGrowth, wordGrowth } from '../textRoom.ts';

describe('textRoom: how far words may grow with the text size of the phone', () => {
  it('stops where the longest word fills its room', () => {
    const cap = wordGrowth('Imagine something', 40, 330);
    expect(cap).toBeGreaterThan(1);
    expect(displayWidth('something') * 40 * cap).toBeLessThanOrEqual(330);
    expect(displayWidth('something') * 40 * (cap + 0.02)).toBeGreaterThan(330);
  });

  it('looks at the longest word, wherever it stands, and takes the parts of a hyphenated one apart', () => {
    expect(wordGrowth('a Shimokitazawa b', 20, 180)).toBe(wordGrowth('Shimokitazawa', 20, 180));
    expect(wordGrowth('get\u2010togethers', 14, 140)).toBe(wordGrowth('togethers', 14, 140));
  });

  it('never makes words smaller than they are at the usual text size', () => {
    expect(wordGrowth('Donaudampfschifffahrt', 60, 100)).toBe(1);
    expect(lineGrowth('Community Guidelines', 17, 20)).toBe(1);
  });

  it('a name in one line needs room for all of its words', () => {
    expect(lineGrowth('Community Guidelines', 17, 300)).toBeLessThan(wordGrowth('Community Guidelines', 17, 300));
  });
});
