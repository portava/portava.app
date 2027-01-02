/**
 * An iPhone puts the text of a one-line field at the bottom of its line height: with the line height of our text sizes it
 * stood too low in the box, and the foot of a g or p was cut off. 190 fields had it. A field of one line takes the
 * size of its text from the tokens and `lineHeight: undefined`; `minHeight` keeps it as tall as a finger needs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { join } from 'node:path';
import { fieldStyles, lineHeightOf, parse, screens } from './fieldStyles.ts';

const ROOT = join(import.meta.dirname, '../../../..');
const style = (text: string) => lineHeightOf(parse('a.tsx', `const s = StyleSheet.create({ a: ${text} });`).sheets[0].node as ts.ObjectLiteralExpression);

test('a text size brings its line height along, unless the style takes it away', () => {
  assert.equal(style('{ ...t.body, flex: 1 }'), 't.body');
  assert.equal(style('{ ...(typography.caption as object) }'), 'typography.caption');
  assert.equal(style('{ fontSize: 15, lineHeight: 22 }'), '22');
  assert.equal(style('{ ...t.body, lineHeight: undefined }'), null);
  assert.equal(style('{ lineHeight: undefined, ...t.body }'), 't.body');
  assert.equal(style('{ fontSize: 15 }'), null);
});

test('no field of one line is drawn with a line height', () => {
  // Most forms draw the fields of the shared kits (formKit, AdminKit, SettingsUI, RoundField), so the app holds fewer of its own than it once did (300).
  const unread: string[] = [], used = fieldStyles(screens(ROOT), ROOT, false, unread);
  assert.deepEqual(unread, [], 'the scan finds the style of every field that has one');
  assert.ok(used.length > 80, `the scan sees the fields of the app (${used.length})`);
  const tall = used.filter((u) => lineHeightOf(u.node)).map((u) => `${u.file}:${u.line} ${u.name} (${lineHeightOf(u.node)})`);
  assert.deepEqual([...new Set(tall)].sort(), []);
});
