/**
 * A row of filter buttons is as high as its buttons only if nobody gives it more. React Native lets every scrolling
 * container grow (`flexGrow: 1`): in a column with height to spare a sideways list takes a share of it, and stretches
 * each button to its own height, up to half a page. `flexGrow: 0` on the list, or a height, does what was meant.
 * A browser does the same, but there the lists of these pages mostly fill the room before anything is left.
 *
 * jest lays nothing out, so this reads the sources: the box around each sideways list, also where the list is the
 * whole of a component or of a function that draws, and is put into its place somewhere else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, upwards, type Source, type Tag } from './appTree.ts';
import { around, sheetsOf, styleOf, type Style } from './appStyles.ts';

const share = (s: Style) => Number(s.flex) > 0 || Number(s.flexGrow) > 0 || /%|window|screen/i.test(`${s.height ?? ''} ${s.minHeight ?? ''}`) || (s.top !== undefined && s.bottom !== undefined);

export function listsThatGrow(sources: Map<string, string>): string[] {
  const app = readApp(sources), sheets = new Map<Source, Map<string, Style>>(), found: string[] = [];
  const styles = (source: Source, n: Tag, name?: string) => { let own = sheets.get(source); if (!own) sheets.set(source, own = sheetsOf(source.tree)); return styleOf(n, own, name); };

  /** The tags around this one, wherever it is put. A page has none, and what is handed to a list as a row or a heading gets the height it asks for. */
  function boxes(source: Source, n: ts.Node, seen = new Set<ts.Node>()): Array<{ source: Source; box: Tag }> {
    const nodes = new Set([...source.made.values()].flat().map(m => m.node)), way = upwards(n), near = around(n), made = way.find(x => nodes.has(x));
    if (way.slice(0, way.indexOf(near ?? made ?? source.tree)).some(ts.isJsxAttribute)) return [];
    if (near) return [{ source, box: near }];
    if (!made || seen.has(made)) return [];
    seen.add(made);
    const uses: Array<{ source: Source; box: Tag }> = [], name = [...source.made].find(([, all]) => all.some(m => m.node === made))![0];
    for (const [file, text] of sources) {
      if (!file.endsWith('.tsx') || (file !== source.file && !text.includes(`<${name}`))) continue;
      const other = app.load(file);
      (function visit(x: ts.Node) {
        if (isTag(x) ? app.kindOf(other, x).made?.node === made : file === source.file && app.drawnByName(source, x)?.node === made) uses.push(...boxes(other, x, seen));
        ts.forEachChild(x, visit);
      })(other.tree);
    }
    return uses;
  }

  /** Has this box height that what stands in it does not need? With `limited`: or can what stands in it be too high for it? */
  function spare(source: Source, box: Tag, limited = false): boolean {
    const kind = app.kindOf(source, box), own = styles(source, box);
    if (kind.lists) return share(styles(source, box, 'contentContainerStyle'));
    if (/^row/.test(own.flexDirection ?? '')) return false;
    if (share(own) || lastName(box) === 'Modal' || (limited && own.maxHeight !== undefined)) return true;
    if (!kind.made) return false;
    let inside = false; // a component of the app: the box it puts its children into
    (function visit(x: ts.Node) {
      if (ts.isJsxExpression(x) && /^\{\s*(props\.)?children\s*\}$/.test(x.getText())) { const at = around(x); if (at && at !== box) inside ||= spare(kind.made!.source, at, limited); }
      ts.forEachChild(x, visit);
    })(kind.made.node);
    return inside;
  }

  /** A list below it that asks for the height of all its rows: then every child that may shrink gives some up. */
  function long(source: Source, box: Tag): boolean {
    let hit = false;
    ts.forEachChild(box, function visit(x: ts.Node): void {
      if (isTag(x) && around(x) === box) hit ||= !!app.kindOf(source, x).lists && !attribute(x, 'horizontal') && !(Number(styles(source, x).flex) > 0);
      else ts.forEachChild(x, visit);
    });
    return hit;
  }

  for (const [file, text] of sources) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx') || !text.includes('horizontal')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      const sideways = isTag(n) && attribute(n, 'horizontal');
      if (isTag(n) && sideways && !/false/.test(sideways.initializer?.getText() ?? '') && !attribute(n, 'pagingEnabled') && app.kindOf(source, n).lists) {
        const own = styles(source, n), fixed = own.height !== undefined || own.position === 'absolute';
        const boxed = boxes(source, n);
        if (!fixed && own.flexGrow !== '0' && own.maxHeight === undefined && boxed.some(at => spare(at.source, at.box))) found.push(`${place(source, n)} grows`);
        else if (!fixed && own.flexShrink !== '0' && boxed.some(at => spare(at.source, at.box, true) && long(at.source, at.box))) found.push(`${place(source, n)} shrinks`);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

test('a sideways list does not take height that its buttons do not need', () => {
  assert.deepEqual(listsThatGrow(appSources()), []);
});

test('the check follows a list to the place it is put into, and leaves the good ones alone', () => {
  const look = (body: string, more = '') => listsThatGrow(new Map([['app/x.tsx', `import { FlatList, KeyboardAvoidingView, ScrollView, View } from 'react-native';
    const Page = () => ${body}; ${more}
    const s = StyleSheet.create({ page: { flex: 1 }, sheet: { maxHeight: '85%' }, held: { flexGrow: 0, flexShrink: 0 }, half: { flexGrow: 0 }, pad: { padding: 16 }, line: { flexDirection: 'row', flex: 1 } });`]])).map(x => x.split(' ').pop());
  const bar = (rest = '') => `<ScrollView horizontal ${rest}>{all.map((x) => <Chip key={x} />)}</ScrollView>`;
  assert.deepEqual(look(`<View style={s.page}>${bar()}</View>`), ['grows']);
  assert.deepEqual(look(`<View style={s.page}><Bar /></View>`, `const Bar = () => ${bar()};`), ['grows'], 'a component of its own');
  assert.deepEqual(look(`<View style={s.page}>{bar()}</View>`, `const bar = () => ${bar()};`), ['grows'], 'a function that draws');
  assert.deepEqual(look(`<KeyboardSafeScrollView>${bar()}</KeyboardSafeScrollView>`, `const KeyboardSafeScrollView = ({ children }) => <KeyboardAvoidingView style={[{ flex: 1 }, style]}>{children}</KeyboardAvoidingView>;`), ['grows'], 'a box that is a component');
  assert.deepEqual(look(`<View style={s.page}>${bar('style={s.half}')}<FlatList data={all} /></View>`), ['shrinks'], 'above a long list');
  assert.deepEqual(look(`<View style={s.sheet}>${bar('style={s.half}')}<ScrollView /></View>`), ['shrinks'], 'in a sheet');
  assert.deepEqual(look(`<View style={s.page}>${bar('style={s.held}')}<FlatList data={all} /></View>`), []);
  assert.deepEqual(look(`<View style={s.page}><View style={s.pad}>${bar()}</View></View>`), [], 'a box as high as its content');
  assert.deepEqual(look(`<View style={s.page}><ScrollView>${bar()}</ScrollView></View>`), [], 'a page that scrolls');
  assert.deepEqual(look(`<View style={s.line}>${bar()}</View>`), [], 'a row');
  assert.deepEqual(look(`<View style={s.page}><FlatList data={all} ListHeaderComponent={${bar()}} /></View>`), [], 'the heading of a list');
  assert.deepEqual(look(`<View style={s.page}><FlatList horizontal pagingEnabled data={all} /></View>`), [], 'pages to turn');
});
