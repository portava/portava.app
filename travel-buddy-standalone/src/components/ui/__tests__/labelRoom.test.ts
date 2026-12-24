/**
 * A name or a label needs room of its own on a phone. `flex: 1` means "a share of the room that is left", and
 * React Native starts that share at nothing. Inside a row that is only as wide as what stands in it, two things go wrong:
 *   in a sideways list, or in a row that breaks into lines, nothing is left: the name is there and cannot be seen;
 *   in another row it takes the whole width: what stands beside it is pushed off the screen.
 * A browser measures such a text first, so there it looks right. `flexShrink: 1` on the text does what was meant.
 *
 * jest lays nothing out, so this reads the sources, together with the style sheets of the same file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName } from './appTree.ts';
import { around, sheetsOf, styleOf } from './appStyles.ts';

export function namesWithoutRoom(sources: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [file, text] of sources) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx') || !text.includes('flex: 1')) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), sheets = sheetsOf(tree);
    (function visit(n: ts.Node) {
      const row = isTag(n) && /^(View|Text|Pressable|TouchableOpacity)$/.test(lastName(n)) && Number(styleOf(n, sheets).flex) > 0 ? around(n) : null;
      if (row) {
        const own = styleOf(row, sheets), outer = around(row), out = outer ? styleOf(outer, sheets) : {};
        const asWideAsItsContent = /^row/.test(own.flexDirection ?? '') && !(own.flex || own.flexGrow || own.width || own.alignSelf === 'stretch');
        const sideways = !!outer && /List$|ScrollView$/.test(lastName(outer)) && !!attribute(outer, 'horizontal');
        const inRow = /^row/.test(out.flexDirection ?? '');
        if (asWideAsItsContent && (sideways || (inRow && (out.flexWrap === 'wrap' || !own.flexShrink)))) {
          found.push(`${file}:${tree.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        }
      }
      ts.forEachChild(n, visit);
    })(tree);
  }
  return found;
}

test('a name in a card, a chip or a row has room of its own on a phone', () => {
  assert.deepEqual(namesWithoutRoom(appSources()), []);
});

test('the check sees the three ways a name loses its room, and leaves the good ones alone', () => {
  const look = (body: string) => namesWithoutRoom(new Map([['app/x.tsx', `const X = () => ${body};
    const s = StyleSheet.create({ card: { flexDirection: 'row', maxWidth: 200 }, name: { flex: 1 }, fits: { flexShrink: 1 }, chips: { flexDirection: 'row', flexWrap: 'wrap' }, line: { flexDirection: 'row' }, half: { flexDirection: 'row', flex: 1 } });`]]));
  const card = (name: string, outer: string) => `<${outer}><View style={s.card}><Text style={${name}}>{x}</Text></View></${outer.split(' ')[0]}>`;
  assert.equal(look(card('s.name', 'ScrollView horizontal')).length, 1, 'a card of a sideways list');
  assert.equal(look(`<View style={s.chips}>{all.map((x) => (<View key={x} style={[s.card, on && s.on]}><Text style={s.name}>{x}</Text></View>))}</View>`).length, 1, 'a chip');
  assert.equal(look(card('[s.name, { color }]', 'View style={s.line}')).length, 1, 'the left part of a row');
  assert.deepEqual(look(card('s.fits', 'ScrollView horizontal')), []);
  assert.deepEqual(look(card('s.name', 'View')), [], 'a row as wide as the page');
  assert.deepEqual(look(`<View style={s.line}><View style={s.half}><Text style={s.name}>{x}</Text></View></View>`), []);
});
