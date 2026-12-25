import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { forwardChevron, inOrder, isolate, ltrText, messageTemplate, setActiveLocale, type Catalog, type MessageKey } from '../core.ts';
import { ltrBox, ltrInput, readingBox, readingSign, scrolledFromStart, sideSlop, startFromLeft, textDirection } from '../direction.ts'; import { APP_LOCALES } from '../locales.ts';

const arabic = (texts: Record<string, string> = {}) => setActiveLocale('ar', { test: texts } as Catalog);
afterEach(() => setActiveLocale('en', null));

/** Where the phone or the browser says a list of `pages` pages stands when page `page` fills the screen. */
const scroll = (x: number, width = 300, pages = 4) => ({ contentOffset: { x }, contentSize: { width: width * pages }, layoutMeasurement: { width } });

describe('scrolledFromStart', () => {
  it('names the same page in both directions, on a phone and in a browser', () => {
    const pageAt = (x: number, rtl: boolean, web: boolean) => Math.round(scrolledFromStart(scroll(x), rtl, web) / 300);
    // English, both: the first page is at 0 and x grows.
    for (const web of [false, true]) assert.deepEqual([0, 300, 600, 900].map((x) => pageAt(x, false, web)), [0, 1, 2, 3]);
    // Arabic on a phone: the first page is at the right end, and x still counts from the left.
    assert.deepEqual([900, 600, 300, 0].map((x) => pageAt(x, true, false)), [0, 1, 2, 3]);
    // Arabic in a browser: 0 at the first page, then below it.
    assert.deepEqual([0, -300, -600, -900].map((x) => pageAt(x, true, true)), [0, 1, 2, 3]);
  });
});

describe('layout helpers', () => {
  it('do nothing in a left-to-right language', () => {
    for (const locale of APP_LOCALES.filter((one) => one !== 'ar')) {
      setActiveLocale(locale, {});
      assert.deepEqual([ltrBox(), readingBox(), ltrInput(), readingSign(), startFromLeft(20, 100, 390)], [undefined, undefined, undefined, 1, 20]);
      assert.deepEqual([ltrText('+84 90'), inOrder('Hanoi', 'Hue'), forwardChevron()], ['+84 90', 'Hanoi → Hue', '›']);
      assert.deepEqual(sideSlop(4, 12), { left: 4, right: 12 });
    }
  });

  it('put a box that was measured from the left in the same place when the side it is given counts from the right', () => {
    arabic();
    const [left, width, screen] = [20, 100, 390];
    const start = startFromLeft(left, width, screen); // counted from the right edge
    assert.equal(screen - start - width, left);
    assert.deepEqual(sideSlop(4, 12), { left: 12, right: 4 });
  });

  it('turn a finger that moves to the left into forward in English and back in Arabic', () => {
    assert.ok(-80 * readingSign() < 0);
    arabic();
    assert.ok(-80 * readingSign() > 0);
  });
});

describe('text that holds its own direction', () => {
  it('keeps a number left to right, and names in the order of reading', () => {
    arabic();
    assert.equal(ltrText('+84 90 123'), '\u2066+84 90 123\u2069');
    assert.equal(ltrText(''), '');
    assert.equal(inOrder('Hanoi', 'Hue'), '\u200F\u2068Hanoi\u2069 ← \u2068Hue\u2069');
    assert.equal(inOrder(), '');
  });

  it('leaves what joins a value to the sentence outside of its marks', () => {
    arabic();
    const [on, off] = ['\u2068', '\u2069'];
    assert.deepEqual(['/20', ', Vietnam', ' · 3 km', ' — Hue', 'Note: ', ' · '].map(isolate),
      [`/${on}20${off}`, `, ${on}Vietnam${off}`, ` · ${on}3 km${off}`, ` — ${on}Hue${off}`, `${on}Note${off}: `, ' · ']);
    for (const whole of ['Nam', '-5', '–5', '+3', '(3)', '@nam', '$25', 'Cong (Old Town)', 'two\nlines']) assert.equal(isolate(whole), `${on}${whole}${off}`);
  });

  it('marks an Arabic line that would take its direction from a Latin word or from nothing, and no other line', () => {
    const texts = { brand: 'Portava يطلب الإذن', pair: '{from} ← {to}', plain: 'مرحبا {name}', count: '{count} صور', latin: 'Portava' };
    arabic(texts);
    const shown = (key: string) => messageTemplate(`test.${key}` as MessageKey, 3);
    for (const key of ['brand', 'pair'] as const) assert.equal(shown(key), `\u200F${texts[key]}`);
    for (const key of ['plain', 'count', 'latin'] as const) assert.equal(shown(key), texts[key]);
    // Not translated yet: an English sentence stays one.
    arabic();
    assert.equal(messageTemplate('stamps.portava', undefined), 'PORTAVA');
  });

  it('takes its direction from its first letter that is not held, and from the screen when it has none', () => {
    arabic();
    const parts = [isolate('Nam'), ' ', { props: { children: ['أرسل', ' photo'] } }]; // as in <Text>{name} <Text>…</Text></Text>
    for (const text of [parts, '«مرحبا» Nam', '\u200FPortava', '18:05 – 19:30', '· 3 / 5']) assert.equal(textDirection(text), 'rtl');
    for (const text of ['Nam أرسل', `${isolate('سارة')} sent you`, 'Đà Nẵng', 'Ế ẩm']) assert.equal(textDirection(text), 'ltr');
    for (const text of ['안녕하세요 مرحبا', '你好！', '「東京」 أرسل', 'Привет', 'สวัสดี']) assert.equal(textDirection(text), 'ltr', text); // somebody else's post on an Arabic screen
    // Nothing to read (a picture, or a component that draws the words itself), or a left-to-right language: the platform decides.
    assert.equal(textDirection([null, false, { props: {} }]), undefined);
    setActiveLocale('en', null);
    assert.equal(textDirection('مرحبا'), undefined);
  });
});
