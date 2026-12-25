import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { fullStop, inBrackets, joinSentences, labelled, placeComma, sentenceGap, titleThen, withStop } from '../sentences.ts';
import { speaking } from '../testing/speaking.ts';
import { blockFailedCopy } from '../../features/telegraph/messageActions/messageActionRules.ts';
import { latinDigits } from '../typedNumbers.ts';
import { readClockText } from '../../features/trips/shared/tripLocalTime.ts';
import { travelTimeLabel } from '../../utils/geoDistance.ts';

const put = (locale: 'en' | 'vi' | 'ar' | 'ko' | 'zh') => setActiveLocale(locale, null);
afterEach(() => put('en'));

describe('finished texts one behind the other', () => {
  it('has a space and "." in four languages, and neither in Chinese', () => {
    for (const locale of ['en', 'vi', 'ar', 'ko'] as const) {
      put(locale);
      assert.deepEqual([joinSentences('A.', 'B.'), withStop('A'), labelled('A', 1), titleThen('A', 'B'), `A${inBrackets('B')}`, `A${placeComma()}B`], ['A. B.', 'A.', 'A: 1', 'A. B', 'A (B)', 'A, B'], locale);
    }
    put('zh');
    assert.deepEqual([joinSentences('没有保存。', '请重试。'), withStop('没有保存'), labelled('原因', '垃圾信息'), titleThen('私密', '只有你能看到'), `已结束${inBrackets('估计')}`, `山茶${placeComma()}岘港`],
      ['没有保存。请重试。', '没有保存。', '原因：垃圾信息', '私密。只有你能看到', '已结束（估计）', '山茶，岘港']);
    assert.equal(`一。${sentenceGap()}二${fullStop()}`, '一。二。');
  });

  it('leaves out what is empty, and gives nothing an end twice', () => {
    for (const locale of ['en', 'zh'] as const) {
      put(locale);
      assert.equal(joinSentences('', null, 'A.', undefined, false, 0), 'A.');
      assert.equal(joinSentences(), '');
      for (const said of ['Done.', 'Really?', 'Stop!', 'Loading…', 'حقًا؟', '好了。', '真的？', '停！', '他说“好。”', 'قال \u2068Ana.\u2069', '']) assert.equal(withStop(said), said, `${locale} ${said}`);
    }
  });

  it('keeps the space behind an English sentence that stands in front of a Chinese one', () => {
    put('zh');
    assert.equal(joinSentences('Not saved.', '请重试。', '好。'), 'Not saved. 请重试。好。');
  });
});

describe('where the app uses them', () => {
  it('a refused block reads as one text, whoever wrote its first sentence', async () => {
    assert.match(blockFailedCopy('You cannot block this person'), /^You cannot block this person\. \S/);
    await speaking('zh', () => {
      const said = blockFailedCopy('无法拉黑此人');
      assert.match(said, /^无法拉黑此人。[^\s.]/);
      assert.doesNotMatch(said, /[。！？] |。\.|\.。/);
      assert.match(blockFailedCopy('无法拉黑此人。'), /^无法拉黑此人。[^\s。]/);
    });
  });

  it('a longer drive says "about" where the language has it', async () => {
    assert.equal(travelTimeLabel(10), '~20 min drive');
    await speaking('ko', () => assert.equal(travelTimeLabel(10), '차로 약 20분'));
    await speaking('zh', () => assert.equal(travelTimeLabel(10), '驾车约 20 分钟'));
  });
});

describe('the wide signs of a Chinese keyboard', () => {
  it('reads "19：30" as a time', () => {
    assert.deepEqual(readClockText('１９：３０'), { hour: 19, minute: 30 });
    assert.equal(latinDigits('19：30'), '19:30');
  });
});
