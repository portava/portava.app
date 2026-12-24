/**
 * The iPhone's keyboard lies over the lower part of the page. A text field there, and the button below it, can be
 * reached only if something makes room: the list around it (automaticallyAdjustKeyboardInsets, which also scrolls the
 * field above the keyboard), or KeyboardSafeView / KeyboardSafeScrollView around it.
 *
 * Only a phone has a keyboard, so this reads the sources: every list of a page, and every sheet.
 * Not looked at: a text field of a page outside any list, such as the search field at its top.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, everyList, isTag, lastName, place, readApp, tagName, upwards, type Kind, type Made, type Source, type Tag } from './appTree.ts';

const WRAPPER = /^(KeyboardSafeView|KeyboardSafeScrollView|KeyboardAvoidingView|KeyboardAwareScrollView)$/;
/** A window of its own: nothing outside it makes room in it. */
const WINDOW = /^(Modal|PortavaSheet)$/;
const SETTLED: Record<string, string> = {
  CommentsSheet: 'moves with the keyboard by itself',
  TelegraphSearchScreen: 'as tall as the screen, with the text field at its top',
  CountrySelectorModal: 'as tall as the screen, with the text field at its top',
};

const inWrapper = (n: Tag) => WRAPPER.test(upwards(n).filter(isTag).map(lastName).find(name => WRAPPER.test(name) || WINDOW.test(name)) ?? '');
function makesRoom(n: Tag, kind: Kind): boolean {
  if (WINDOW.test(lastName(n))) return !!attribute(n, 'avoidKeyboard');
  return WRAPPER.test(lastName(n)) || !!kind.lists && everyList(kind, t => !!attribute(t, 'automaticallyAdjustKeyboardInsets') || inWrapper(t));
}

/** What still needs room, seen from outside: text fields, and lists with the text field they hold. */
interface Open { fields: Set<string>; lists: Map<string, string> }

export function fieldsUnderTheKeyboard(sources: Map<string, string>): string[] {
  const { exported, kindOf, draws, drawnByName } = readApp(sources);
  const found = new Set<string>(), known = new Map<ts.Node, Open>();
  const take = (into: Open, from: Open) => { for (const f of from.fields) into.fields.add(f); for (const [l, f] of from.lists) into.lists.set(l, f); };
  const report = ({ lists }: Open) => { for (const [list, field] of lists) found.add(`${list} around the text field at ${field}`); };

  function openIn(source: Source, node: ts.Node, stack: ts.Node[]): Open {
    const open: Open = { fields: new Set(), lists: new Map() };
    (function visit(n: ts.Node) {
      if (n !== node && (ts.isVariableDeclaration(n) && n.initializer && draws(n.initializer) || ts.isFunctionDeclaration(n))) return; // counts where it is drawn
      if (!isTag(n)) {
        const named = drawnByName(source, n);
        if (named) take(open, openInside(named, stack));
        ts.forEachChild(n, visit); return;
      }
      if (lastName(n) in SETTLED) return;
      const kind = kindOf(source, n), here = `${place(source, n)} <${tagName(n)}>`;
      if (kind.field) { open.fields.add(place(source, n)); return; }
      const below: Open = { fields: new Set(), lists: new Map() };
      ts.forEachChild(n, child => take(below, openIn(source, child, stack)));
      if (kind.made) take(below, openInside(kind.made, stack));
      if (makesRoom(n, kind)) return;
      if (WINDOW.test(lastName(n))) {
        report(below); for (const field of below.fields) found.add(`${here} around the text field at ${field}`);
      } else if (kind.lists && !attribute(n, 'horizontal')) {
        for (const field of below.fields) below.lists.set(here, field);
        take(open, { fields: new Set(), lists: below.lists });
      } else take(open, below);
    })(node);
    return open;
  }
  function openInside(made: Made, stack: ts.Node[]): Open {
    const nothing: Open = { fields: new Set(), lists: new Map() };
    if (stack.includes(made.node)) return nothing;
    if (!known.has(made.node)) known.set(made.node, openIn(made.source, made.node, [...stack, made.node]));
    return known.get(made.node)!;
  }

  for (const file of sources.keys()) {
    const page = /^app\/.*\.tsx$/.test(file) && !file.endsWith('_layout.tsx') && exported(file, 'default');
    if (page && typeof page !== 'string') report(openInside(page, []));
  }
  return [...found].sort();
}

test('a text field without room for the keyboard is found, in a list and in a sheet', () => {
  const page = (body: string) => `import { FlatList, Modal, ScrollView, TextInput, View } from 'react-native';\nimport { KeyboardSafeScrollView } from '../src/KeyboardSafeView.tsx'; import { Form } from '../src/Form.tsx'; import { SafeShell, Shell } from '../src/Shell.tsx';\nexport default function Page() { const row = () => <Form />; return ${body}; }`;
  const app = (pages: Record<string, string>) => fieldsUnderTheKeyboard(new Map([
    ['src/Form.tsx', "import { TextInput } from 'react-native';\nexport const Form = () => <TextInput />;"],
    ['src/Shell.tsx', "import { ScrollView } from 'react-native';\nexport function Shell({ children }: any) { return <ScrollView>{children}</ScrollView>; }\nexport function SafeShell({ children }: any) { return <KeyboardSafeScrollView><ScrollView>{children}</ScrollView></KeyboardSafeScrollView>; }"],
    ...Object.entries(pages).map(([name, body]) => [`app/${name}.tsx`, page(body)] as const),
  ])).map(l => l.split(' around')[0]);
  assert.deepEqual(app({
    list: '<ScrollView><Form /></ScrollView>', rows: '<FlatList renderItem={row} />', shell: '<Shell><Form /></Shell>',
    sheet: '<View><Modal><View><Form /></View></Modal></View>', sheetInRoom: '<KeyboardSafeScrollView><Modal><TextInput /></Modal></KeyboardSafeScrollView>',
  }), ['app/list.tsx:3 <ScrollView>', 'app/rows.tsx:3 <FlatList>', 'app/sheet.tsx:3 <Modal>', 'app/sheetInRoom.tsx:3 <Modal>', 'app/shell.tsx:3 <Shell>']);
  assert.deepEqual(app({
    itself: '<ScrollView automaticallyAdjustKeyboardInsets><Form /></ScrollView>', around: '<KeyboardSafeScrollView><View><ScrollView><Form /></ScrollView></View></KeyboardSafeScrollView>',
    inSheet: '<Modal><KeyboardSafeScrollView><Form /></KeyboardSafeScrollView></Modal>', shell: '<SafeShell><Form /></SafeShell>', noField: '<ScrollView><View /></ScrollView>', top: '<View><Form /><FlatList /></View>',
  }), []);
});

test('no list and no sheet of the app leaves its text field under the keyboard', () => {
  const found = fieldsUnderTheKeyboard(appSources());
  assert.deepEqual(found, [], `Add automaticallyAdjustKeyboardInsets to the list, or KeyboardSafeView around the text field:\n${found.join('\n')}`);
});
