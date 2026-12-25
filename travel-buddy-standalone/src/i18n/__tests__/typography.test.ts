import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { setActiveLocale } from '../core.ts';
import { installReadableStyles, readableStyle } from '../typography.ts';

const stamp = { fontFamily: 'Courier', fontSize: 30, lineHeight: 32, letterSpacing: -0.8, fontStyle: 'italic', color: 'red' };
afterEach(() => setActiveLocale('en', null));

it('leaves English styles exactly as they are', () => {
  const sheet = { create: (styles: unknown) => styles };
  const { create } = sheet;
  installReadableStyles(sheet);
  assert.equal(sheet.create, create);
  assert.equal(readableStyle(stamp), stamp);
});

it('gives Arabic joined, upright letters, its own font and room, and Vietnamese room for its marks', () => {
  setActiveLocale('ar', {});
  assert.deepEqual(readableStyle(stamp), { fontSize: 30, lineHeight: 42, color: 'red' });
  setActiveLocale('vi', {});
  assert.deepEqual(readableStyle(stamp), { fontSize: 30, lineHeight: 39, letterSpacing: -0.8, fontStyle: 'italic', color: 'red' });
});

it('gives Korean, Chinese, Japanese and Thai upright signs with the space they bring themselves, and lines with room', () => {
  for (const [locale, lineHeight] of [['ko', 42], ['zh', 42], ['ja', 42], ['th', 45]] as const) {
    setActiveLocale(locale, {});
    assert.deepEqual(readableStyle(stamp), { fontSize: 30, lineHeight, color: 'red' }, locale);
  }
});

it('leaves Spanish, Portuguese and French the letters of the design, with room for the marks on capitals', () => {
  for (const locale of ['es', 'pt', 'fr'] as const) {
    setActiveLocale(locale, {});
    assert.deepEqual(readableStyle(stamp), { ...stamp, lineHeight: 36 }, locale);
  }
});

it('reaches every style sheet made after the start, and shrinks no line', () => {
  setActiveLocale('ar', {});
  const sheet = { create: (styles: Record<string, object>) => ({ ...styles, made: true }) };
  installReadableStyles(sheet);
  assert.deepEqual(sheet.create({ a: { letterSpacing: 2 }, b: { fontSize: 10, lineHeight: 30 }, c: { flex: 1 } }),
    { a: {}, b: { fontSize: 10, lineHeight: 30 }, c: { flex: 1 }, made: true });
});
