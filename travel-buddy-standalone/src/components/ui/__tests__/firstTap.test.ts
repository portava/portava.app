/**
 * While the keyboard is open, a button must act on the first tap. A scrolling container without
 * keyboardShouldPersistTaps="handled" keeps that tap for itself and only closes the keyboard
 * (_handleStartShouldSetResponderCapture in React Native's ScrollView). Every container above the button counts,
 * also the page around an open sheet: a touch climbs the React tree, through a Modal too.
 *
 * jest does not run React Native's touch handling, so this reads the sources. A list needs the property when a text
 * field is
 *   inside it, through child components and sheets, or
 *   beside it: drawn at the same time in the same window, by the same component or by child components.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, everyList, functionAround, isTag, lastName, place, readApp, tagName, upwards, type Kind, type Made, type Source, type Tag } from './appTree.ts';

/** Drawn in a window of its own, over the page. */
const SHEET = /^(Modal|\w*(Sheet|Modal|Dialog|Viewer|Menu|Overlay|Picker))$/;

interface Parts { field: boolean; lists: Set<string> }

const tapsPass = (n: Tag) => /handled|always/.test(attribute(n, 'keyboardShouldPersistTaps')?.getText() ?? '');
const keepsTap = (kind: Kind) => !!kind.lists && !everyList(kind, tapsPass);

export function listsThatKeepTheFirstTap(sources: Map<string, string>): string[] {
  const { load, kindOf, draws, drawnByName } = readApp(sources);
  const inside = new Map<ts.Node, string | null>();
  /** Where a text field below this node is, sheets included. */
  function fieldBelow(source: Source, node: ts.Node, stack: ts.Node[] = []): string | null {
    const follow = (made: Made) => {
      if (inside.has(made.node)) return inside.get(made.node)!;
      if (stack.includes(made.node)) return null;
      const hit = fieldBelow(made.source, made.node, [...stack, made.node]);
      if (hit || !stack.length) inside.set(made.node, hit);
      return hit;
    };
    return ts.forEachChild(node, function visit(n: ts.Node): string | undefined {
      if (isTag(n)) {
        const kind = kindOf(source, n);
        if (kind.field) return place(source, n);
        if (kind.made && !keepsTap(kind)) { const hit = follow(kind.made); if (hit) return hit; }
      }
      const named = drawnByName(source, n), hit = named && follow(named);
      return hit || ts.forEachChild(n, visit);
    }) ?? null;
  }

  const drawn = new Map<ts.Node, Parts>();
  /** Text fields and lists that keep the tap, in the window of this tag; those of an own sheet are not in it. */
  function partsOf(source: Source, n: ts.Node, stack: ts.Node[]): Parts {
    const parts: Parts = { field: false, lists: new Set() };
    const add = (made: Made) => {
      if (stack.includes(made.node)) return;
      const known = drawn.get(made.node) ?? { field: false, lists: new Set<string>() };
      if (!drawn.has(made.node)) {
        const within = [...stack, made.node];
        (function visit(x: ts.Node) {
          if (x !== made.node && (ts.isVariableDeclaration(x) && x.initializer && draws(x.initializer) || ts.isFunctionDeclaration(x))) return; // counts where it is drawn
          const p = partsOf(made.source, x, within); known.field ||= p.field; for (const l of p.lists) known.lists.add(l);
          if (!(isTag(x) && SHEET.test(lastName(x)))) ts.forEachChild(x, visit);
        })(made.node);
        drawn.set(made.node, known);
      }
      parts.field ||= known.field; for (const l of known.lists) parts.lists.add(l);
    };
    if (isTag(n)) {
      if (SHEET.test(lastName(n))) return parts;
      const kind = kindOf(source, n);
      if (kind.field) parts.field = true;
      else if (keepsTap(kind)) parts.lists.add(place(source, n));
      else if (kind.made) add(kind.made);
    } else { const named = drawnByName(source, n); if (named) add(named); }
    return parts;
  }

  const found = new Map<string, string>();
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = load(file), components = new Map<ts.Node, Array<{ n: ts.Node; parts: Parts }>>();
    (function visit(n: ts.Node) {
      if (isTag(n) && keepsTap(kindOf(source, n))) {
        const field = fieldBelow(source, n);
        if (field) found.set(place(source, n), `${place(source, n)} <${tagName(n)}> around the text field at ${field}`);
      }
      const parts = isTag(n) || ts.isIdentifier(n) ? partsOf(source, n, []) : null;
      if (parts && (parts.field || parts.lists.size)) { const c = componentOf(n); components.set(c, [...components.get(c) ?? [], { n, parts }]); }
      ts.forEachChild(n, visit);
    })(source.tree);
    for (const all of components.values()) for (const a of all) for (const list of a.parts.lists) {
      const field = found.has(list) ? undefined : all.find(b => b.n !== a.n && b.parts.field && windowOf(a.n) === windowOf(b.n) && together(a.n, b.n));
      if (field) found.set(list, `${list} beside the text field at ${place(source, field.n)}`);
    }
  }
  return [...found.values()].sort();
}

function componentOf(n: ts.Node): ts.Node {
  let last: ts.Node = n.getSourceFile();
  for (let f = functionAround(n); f; f = functionAround(f)) {
    const held = ts.isCallExpression(f.parent) ? f.parent.parent : f.parent;
    const name = (f as ts.FunctionDeclaration).name?.getText() ?? (ts.isVariableDeclaration(held) ? held.name.getText() : '');
    if (/^[A-Z]/.test(name)) return f;
    last = f;
  }
  return last;
}
const windowOf = (n: ts.Node) => upwards(n).slice(1).find(p => ts.isJsxElement(p) && SHEET.test(lastName(p)));

/** Not in two answers of a component, two arms of a condition, or behind `step === 1` and `step === 2`. */
function together(a: ts.Node, b: ts.Node): boolean {
  const pa = upwards(a), pb = upwards(b), common = pa.find(n => pb.includes(n))!;
  const below = (path: ts.Node[]) => path.slice(0, path.indexOf(common));
  const [ta, tb] = [below(pa).at(-1), below(pb).at(-1)];
  if (ts.isConditionalExpression(common) && ta !== common.condition && tb !== common.condition && ta !== tb) return false;
  const component = componentOf(a);
  const answer = (path: ts.Node[]) => below(path).find(n => ts.isReturnStatement(n) && functionAround(n) === component);
  if (answer(pa) && answer(pb)) return false;
  const terms = (path: ts.Node[]) => below(path).flatMap((n, i) => {
    const p = i + 1 < below(path).length ? below(path)[i + 1]! : common;
    const test = ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.right === n ? p.left : ts.isConditionalExpression(p) && p.whenTrue === n ? p.condition : null;
    return test ? test.getText().split('&&').map(t => t.trim().replace(/^\(+/, '')) : [];
  });
  const equals = (t: string) => /^([\w.]+)\s*===\s*(['"\w.]+)/.exec(t);
  return !terms(pa).some(x => terms(pb).some(y => {
    const [ex, ey] = [equals(x), equals(y)];
    return ex && ey ? ex[1] === ey[1] && ex[2] !== ey[2] : x === `!${y}` || y === `!${x}`;
  }));
}

const RN = "import { FlatList, Modal, Pressable, ScrollView, TextInput } from 'react-native';\n";
const lines = (sources: Record<string, string>) => listsThatKeepTheFirstTap(new Map(Object.entries(sources).map(([file, text]) => [file, RN + text]))).map(l => l.split(' ').slice(0, 2).join(' '));

test('a list that holds a text field is found, through child components, sheets and wrappers', () => {
  assert.deepEqual(lines({
    'app/plain.tsx': 'export default function Page() { return <ScrollView>\n<TextInput /></ScrollView>; }',
    'app/fine.tsx': 'export default function Page() { return <ScrollView keyboardShouldPersistTaps="handled"><TextInput /></ScrollView>; }',
    'app/noField.tsx': 'export default function Page() { return <ScrollView><Pressable /></ScrollView>; }',
    'app/child.tsx': "import { Report } from '../src/Report.tsx'; export default function Page() { const row = () => <Report />; return <FlatList renderItem={row} />; }",
    'src/Report.tsx': 'export function Report() { return <Modal><TextInput /></Modal>; }',
    'app/later.tsx': 'export default function Page() { let body: React.ReactNode; body = <TextInput />; return <ScrollView>{body}</ScrollView>; }',
    'app/wrapped.tsx': "import { Shell } from '../src/Shell.tsx'; export default function Page() { return <Shell>\n<TextInput /></Shell>; }",
    'src/Shell.tsx': 'export function Shell({ children }: any) { return <ScrollView>{children}</ScrollView>; }',
    'app/photo.tsx': "import { Photo } from '../src/Photo.tsx'; export default function Page() { return <Photo height={9}><TextInput /></Photo>; }",
    'src/Photo.tsx': 'export function Photo({ height, ...scroll }: any) { return <><ScrollView {...scroll} /></>; }',
  }), ['app/child.tsx:2 <FlatList>', 'app/later.tsx:2 <ScrollView>', 'app/photo.tsx:2 <Photo>', 'app/plain.tsx:2 <ScrollView>', 'app/wrapped.tsx:2 <Shell>']);
});

test('a list beside a text field is found, but not one that is never shown together with it', () => {
  assert.deepEqual(lines({
    'app/search.tsx': "import { Hits } from '../src/Hits.tsx'; export default function Page() { return <><TextInput />\n<Hits /></>; }",
    'src/Hits.tsx': 'export const Hits = () => <FlatList />;',
    'app/steps.tsx': 'export default function Page() { return <>{step === 1 && <TextInput />}{step === 2 && <ScrollView />}</>; }',
    'app/arms.tsx': 'export default function Page() { return open ? <TextInput /> : <ScrollView />; }',
    'app/answers.tsx': 'export default function Page() { if (failed) return <ScrollView />; return <TextInput />; }',
    'app/sheet.tsx': 'export default function Page() { return <><ScrollView /><Modal><TextInput /></Modal></>; }',
  }), ['src/Hits.tsx:2 beside']);
});

test('no list in the app keeps the first tap on a button while somebody types', () => {
  const found = listsThatKeepTheFirstTap(appSources());
  assert.deepEqual(found, [], `Add keyboardShouldPersistTaps="handled" to:\n${found.join('\n')}`);
});
