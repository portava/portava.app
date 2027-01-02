/** The message field in a browser: as high as its words, up to a limit, and lower again when words are taken away. */
import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { useGrowingField } from '../composer/useGrowingField.ts';

/** A browser's field: it never reports less than its own height. A line is 22 high, with 11 above and below. */
function browserField() {
  const field = { lines: 1, style: { height: '', flexBasis: '' }, get scrollHeight() { return Math.max(parseInt(this.style.height || '0', 10), this.lines * 22 + 22); } };
  return field as unknown as HTMLElement & { lines: number };
}
const LINES: Record<string, number> = { '': 1, one: 1, two: 2, three: 3, nine: 9 };

async function open(text: string) {
  const field = browserField();
  const at = (words: string) => { field.lines = LINES[words]; return { words }; };
  const view = await renderHook(({ words }: { words: string }) => {
    const grows = useGrowingField(words, 44, 132);
    if (grows.style) Object.assign(field.style, { height: `${grows.style.height}px`, flexBasis: `${grows.style.flexBasis}px` });
    return grows;
  }, { initialProps: at(text) });
  await act(async () => { view.result.current.onLayout?.({ nativeEvent: { target: field, layout: {} } } as never); });
  return { field, view, write: (words: string) => view.rerender(at(words)), height: () => view.result.current.style?.height };
}

describe('the message field', () => {
  afterEach(() => jest.restoreAllMocks());
  const browser = () => { jest.replaceProperty(Platform, 'OS', 'web'); };

  it('grows with the words, stops at its limit, and gets lower again', async () => {
    browser();
    const { write, height, view, field } = await open('');
    expect(height()).toBe(44);
    for (const [words, high] of [['one', 44], ['three', 88], ['nine', 132], ['two', 66], ['one', 44], ['nine', 132], ['', 44]] as const) {
      await write(words);
      expect([words, height()]).toEqual([words, high]);
    }
    expect(view.result.current.style).toEqual({ height: 44, flexBasis: 44 }); // the field stretches: without a basis its height counts for nothing
    expect(field.style.height).toBe('44px'); // measuring leaves it as it was
  });

  it('is as high as a draft that was there before it', async () => {
    browser();
    expect((await open('three')).height()).toBe(88);
  });

  it('is left alone on a phone, which does this by itself', async () => {
    const { view } = await open('three');
    expect(view.result.current).toEqual({});
  });
});
