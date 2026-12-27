/**
 * A page that a notice, a link or a browser refresh opened first has no page below it. There `router.back()` alone does
 * nothing: the Back button stands on the page and leads nowhere. `returnToPreviousScreen` (RouteBackButton.tsx) goes
 * back when it can, and else to the page that this one belongs to.
 *
 * Every `router.back` of the app is looked at, not only those on a button: a button often calls a function. One counts
 * as asked when the function it stands in also asks `router.canGoBack`. One that is handed over without a call
 * (`onBack={router.back}`) stands in no function that could ask, so it never counts as asked. Not looked at: whether the page it then opens
 * instead is a sensible one (coldStart.waysBack.component.test.tsx presses the buttons).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, functionAround, place, readApp } from './appTree.ts';

/** Looked at, and right as they are: how many, and why. The number only goes down; a file without any left goes off the list. */
const REVIEWED: Record<string, [number, string]> = {
  'app/(rent-a-buddy)/buddy-dashboard/offer-create.tsx': [2, 'after the offer was sent, or the request had closed; the page opens from a request inside the app'],
  'app/(rent-a-buddy)/buddy-dashboard/safety.tsx': [1, 'after a session was ended there; the page opens from the buddy dashboard'],
  'app/memory/edit.tsx': [2, 'after a save; the page opens from the Memory'],
  'app/post/edit/[id].tsx': [1, 'after a save; the page opens from the post'],
  'app/profile/change-password.tsx': [1, 'after the password was changed; the page opens from Settings'],
  'app/trip/edit.tsx': [1, 'only when the page below is that trip; else it opens the trip'],
};

export function backWithoutAsking(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'back' && /^(router|navigation|nav)$|^useRouter\(\)$/.test(n.expression.getText())
        && !(ts.isCallExpression(n.parent) && n.parent.expression === n && /\bcanGoBack\b/.test((functionAround(n) ?? source.tree).getText()))) found.push(place(source, n));
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const of = (body: string) => backWithoutAsking(new Map([['app/page.tsx', body]])).length;

test('a Back button that needs a page below it is found, however it is written', () => {
  assert.deepEqual([
    of('export default () => <Pressable onPress={() => router.back()} />;'),
    of('export default () => <AppHeader onBack={router.back} />;'),
    of('export default function Page() { const leave = () => router.back(); return <Pressable onPress={leave} />; }'),
    of('export function Header({ onBack = () => router.back() }) { return <Pressable onPress={onBack} />; }'),
    of('export default function Page() { const known = router.canGoBack(); return <Pressable onPress={() => router.back()} />; }'),
    of('export default function Page() { const leave = () => (router.canGoBack() ? router.back() : router.replace("/")); return <><Pressable onPress={leave} /><AppHeader onBack={router.back} /></>; }'),
  ], [1, 1, 1, 1, 1, 1]);
});

test('one that asks first is not', () => {
  assert.deepEqual([
    of("export default () => <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />;"),
    of("function leave() { if (router.canGoBack()) router.back(); else router.replace('/'); }"),
    of("export default () => <Pressable onPress={() => returnToPreviousScreen('/')} />;"),
    of('player.back(); // router.back() in words only'),
  ], [0, 0, 0, 0]);
});

test('every Back button of the app leads somewhere when no page is below', () => {
  const left = new Map<string, string[]>();
  for (const at of backWithoutAsking(appSources())) { const file = at.replace(/:\d+$/, ''); left.set(file, [...left.get(file) ?? [], at]); }
  const more = [...left].filter(([file, all]) => all.length > (REVIEWED[file]?.[0] ?? 0)).flatMap(([, all]) => all);
  assert.deepEqual(more, [], "Use returnToPreviousScreen('/the/page/this/one/belongs/to').");
  const gone = Object.entries(REVIEWED).filter(([file, [count]]) => (left.get(file)?.length ?? 0) < count).map(([file]) => file);
  assert.deepEqual(gone, [], 'Fewer are left there: lower the number, or take the file off the list.');
});

/** Pages of the root whose system header has no Back of ours. With no page below, that header draws none. */
export function headersWithoutBack(layout: string, page: (name: string) => string): string[] {
  const source = ts.createSourceFile('app/_layout.tsx', layout, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), found: string[] = [];
  (function visit(n: ts.Node) {
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === 'Stack.Screen' && /headerShown: true/.test(n.getText())) {
      const name = /name="([^"]+)"/.exec(n.getText())?.[1] ?? '?';
      if (!/\bheaderLeft\b|\bmediaReturnHeader\(/.test(n.getText() + page(name))) found.push(name);
    }
    ts.forEachChild(n, visit);
  })(source);
  return found;
}

test('a page with the system header has a way back when nothing lies below it', () => {
  const screen = (options: string) => headersWithoutBack(`<Stack><Stack.Screen name="roam/x" options={{ ${options} }} /></Stack>`, () => '');
  assert.deepEqual([screen('headerShown: true'), screen("headerShown: true, headerLeft: backWhenAlone('/')"), screen('headerShown: false')], [['roam/x'], [], []]);
  const sources = appSources(), layout = sources.get('app/_layout.tsx')!;
  assert.ok((layout.match(/headerShown: true/g) ?? []).length >= 10, 'the pages are still found');
  assert.deepEqual(headersWithoutBack(layout, (name) => sources.get(`app/${name}.tsx`) ?? ''), [], "Give it headerLeft: backWhenAlone('/the/page/it/belongs/to').");
});
