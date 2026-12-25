/**
 * `color.haze` is the colour of dividers and card edges. A text or a hint in a field written in it cannot be read on
 * paper or on a card, so every one that uses it has to stand on a dark ground named here.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { appSources } from '../../components/ui/__tests__/appTree.ts';
import { color } from '../tokens.ts';

/** Text styles that are drawn on `color.ink` only: the immersive cards. */
const ON_INK = ['src/components/DiscoveryWall.tsx: heroSub', 'src/components/TripPage.tsx: meta', 'src/components/domainCards.tsx: sub'];

const channel = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const light = (hex: string) => [1, 3, 5].reduce((sum, i, n) => sum + channel(parseInt(hex.slice(i, i + 2), 16)) * [0.2126, 0.7152, 0.0722][n]!, 0);
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

/** `file: name` of every text colour and every hint in a field that is, or can be, the line colour. */
function inLineColour(file: string, code: string): string[] {
  const all: string[] = [], tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  (function visit(n: ts.Node) {
    const text = ts.isPropertyAssignment(n) && n.name.getText() === 'color', hint = ts.isJsxAttribute(n) && n.name.getText() === 'placeholderTextColor';
    if ((text || hint) && /color\.haze\b|['"]#E8E5DE['"]/i.test(n.initializer?.getText() ?? '')) {
      let style = '', tag = '';
      for (let p: ts.Node | undefined = n.parent; p && !tag; p = p.parent) {
        if (!style && ts.isPropertyAssignment(p)) style = p.name.getText();
        if (ts.isJsxAttribute(p)) tag = p.name.getText();
      }
      if (tag !== 'android_ripple') all.push(`${file}: ${hint ? 'placeholderTextColor' : style || 'a style on the spot'}`);
    }
    ts.forEachChild(n, visit);
  })(tree);
  return all;
}

test('the line colour cannot be read on light grounds, and the one for quiet text can', () => {
  for (const ground of [color.paper, color.paperRaised]) {
    assert.ok(contrast(color.haze, ground) < 1.3);
    assert.ok(contrast(color.mute, ground) >= 4.5);
  }
  assert.ok(contrast(color.haze, color.ink) >= 4.5);
});

test('it is seen in a style sheet, in a condition and in a field, not in a border or the wave of a press', () => {
  const code = `
    <Text style={[s.a, !city && { color: color.haze }]}>x</Text>;
    <TextInput placeholderTextColor={color.haze} />;
    <Pressable android_ripple={{ color: color.haze }} style={{ borderColor: color.haze }} />;
    const s = StyleSheet.create({ sub: { ...t.small, color: '#E8E5DE' }, star: { color: on ? color.ink : color.haze }, line: { backgroundColor: color.haze } });`;
  assert.deepEqual(inLineColour('x.tsx', code), ['x.tsx: a style on the spot', 'x.tsx: placeholderTextColor', 'x.tsx: sub', 'x.tsx: star']);
});

test('no text and no hint in a field on a light ground is written in the line colour', () => {
  const all = [...appSources()].filter(([file]) => !file.endsWith('tokens.ts')).flatMap(([file, code]) => inLineColour(file, code));
  assert.deepEqual(all.sort(), [...ON_INK].sort(), 'take color.mute; a text that is drawn on color.ink only goes into ON_INK');
});
