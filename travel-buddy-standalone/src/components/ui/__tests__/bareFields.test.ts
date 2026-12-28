/**
 * A TextInput without a style draws nothing around itself: nobody sees that there is something to fill in. 24 of them had
 * been shipped. Use `TextBox`, or give the field a style.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '../../../..');

/** The opening tag that starts at `from`: braces may hold arrows and tags of their own. */
function openingTag(source: string, from: number): string {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    else if (source[i] === '>' && depth === 0) return source.slice(from, i + 1);
  }
  return source.slice(from);
}

const bareFields = (source: string) =>
  [...source.matchAll(/<(?:TextInput|DraftInput)\s/g)]
    .map((m) => ({ line: source.slice(0, m.index).split('\n').length, tag: openingTag(source, m.index) }))
    .filter(({ tag }) => tag.endsWith('/>') && !/\bstyle=/.test(tag) && !/\s\{\.\.\.\w+\}/.test(tag))
    .map(({ line }) => line);

test('the scan sees a bare field, also behind an arrow function, and leaves the others alone', () => {
  assert.deepEqual(bareFields('<View>\n<TextInput value={v} onChangeText={(t) => set(t)} />\n</View>'), [2]);
  assert.deepEqual(bareFields('<TextInput value={v} style={s.box} /> <TextInput {...props} />'), []);
  assert.deepEqual(bareFields('<TextInput value={v} onChangeText={(t) => set((r) => ({ ...r, [id]: {...p, t} }))} />'), [1]);
  assert.deepEqual(bareFields('<DraftInput value={v} />'), [1]);
  assert.deepEqual(bareFields('useRef<TextInput | null>(null)'), []);
});

test('no text field is drawn without a frame of its own', () => {
  const found = ['src', 'app'].flatMap((top) =>
    readdirSync(join(ROOT, top), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
      .flatMap((file) => bareFields(readFileSync(join(ROOT, top, file), 'utf8')).map((line) => `${relative(ROOT, join(ROOT, top, file))}:${line}`)),
  );
  assert.deepEqual(found, []);
});
