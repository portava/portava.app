/**
 * A window (`Modal`) that is not transparent begins behind the clock and the battery: on Android always, on an iPhone
 * unless it is a page sheet. So the first thing in it keeps that room free. This reads the sources and finds each one
 * that does not. (The pages themselves: app/__tests__/clearOfTheClock.component.test.tsx.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, type Source, type Tag } from './appTree.ts';

export function windowsUnderTheClock(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  /** The first tags drawn in here, one inside the other. */
  function first(n: ts.Node): Tag[] {
    if (isTag(n)) return [n, ...(ts.isJsxElement(n) ? inside(n.children) : [])];
    return ts.isJsxText(n) ? [] : inside(n.getChildren());
  }
  function inside(nodes: readonly ts.Node[]): Tag[] { for (const n of nodes) { const hit = first(n); if (hit.length) return hit; } return []; }
  const clear = (source: Source, sheet: boolean) => (n: Tag) => {
    if (lastName(n) === 'ClockRoom') return sheet || !attribute(n, 'sheet');
    if (lastName(n) === 'SafeAreaView') return true; // see the last test
    const style = `${attribute(n, 'style')?.getText()} ${attribute(n, 'contentContainerStyle')?.getText()}`;
    return /insets\.top/.test(style) || [...style.matchAll(/\b(?:s|styles)\.(\w+)/g)].some(([, name]) => Number(new RegExp(`\\b${name}: \\{[^}]*paddingTop: (\\d+)`).exec(source.tree.text)?.[1]) >= 55);
  };
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (ts.isJsxElement(n) && lastName(n) === 'Modal' && /^(undefined|.*false.*)$/.test(`${attribute(n, 'transparent')?.getText()}`)) {
        const sheet = /pageSheet|formSheet/.test(attribute(n, 'presentationStyle')?.getText() ?? '');
        if (!inside(n.children).slice(0, 3).some(clear(source, sheet))) found.push(place(source, n));
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

test('a window whose first line lies under the clock is found', () => {
  const of = (props: string, body: string) => windowsUnderTheClock(new Map([['app/page.tsx', `import { SafeAreaView } from 'react-native-safe-area-context';\nconst s = { full: { flex: 1, paddingTop: 60 }, low: { paddingTop: 48 } };\nexport default () => <Modal visible ${props}>${body}</Modal>;`]])).length;
  assert.deepEqual([of('', '<View><Text /></View>'), of('presentationStyle="pageSheet"', '<View><Text /></View>'), of('', '<ClockRoom sheet /><View />'), of('', '<View style={s.low} />')], [1, 1, 1, 1]);
  assert.deepEqual([of('', '<ClockRoom /><View />'), of('presentationStyle="pageSheet"', '<ClockRoom sheet /><View />'), of('transparent', '<View />'), of('', '<SafeAreaView />'), of('', '<View style={{ paddingTop: insets.top }} />'), of('', '<View style={s.full} />')], [0, 0, 0, 0, 0, 0]);
});

/** Right as it is: the reason. */
const ELSEWHERE: Record<string, string> = {
  'src/components/AboveSheets.tsx': 'an empty window that only holds the layer above it; what is drawn there keeps its own room',
  'src/components/PostTakeover.tsx': 'the page of a post, which has its own header',
  'src/components/RouteFullMapModal.tsx': 'a map up to the edges; its buttons keep clear of the clock',
  'src/components/ThreadSafetySheet.tsx': 'the safety number page, which has its own room',
};
test('no window of the app begins under the clock', () => {
  assert.deepEqual(windowsUnderTheClock(appSources()).map(l => l.replace(/:\d+$/, '')), Object.keys(ELSEWHERE), 'Put <ClockRoom /> first, or <ClockRoom sheet /> into a page sheet.');
});

test('no page uses the SafeAreaView of React Native, which does nothing on Android', () => {
  const of = (code: string) => /import[^;]*\bSafeAreaView\b[^;]*from 'react-native';/.test(code);
  assert.deepEqual([of("import { SafeAreaView, View } from 'react-native';"), of("import { View } from 'react-native'; import { SafeAreaView } from 'react-native-safe-area-context';")], [true, false]);
  assert.deepEqual([...appSources()].filter(([, code]) => of(code)).map(([file]) => file), [], 'Import it from react-native-safe-area-context.');
});
