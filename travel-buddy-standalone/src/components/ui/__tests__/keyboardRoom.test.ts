/**
 * The iPhone's keyboard lies over the lower part of the page. A text field there, and the button below it, can be
 * reached only if something makes room: the list around it (automaticallyAdjustKeyboardInsets, which also scrolls the
 * field above the keyboard), or KeyboardSafeView / KeyboardSafeScrollView around it.
 *
 * Only a phone has a keyboard, so this reads the sources: every list of a page, and every sheet.
 * A text field of a page outside any list, such as the search field at its top, has nothing that makes room: those are named one by one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, everyList, isTag, lastName, place, readApp, tagName, upwards, type Kind, type Made, type Source, type Tag } from './appTree.ts';
import { sheetsOf, styleOf } from './appStyles.ts';

const WRAPPER = /^(KeyboardSafeView|KeyboardSafeScrollView|KeyboardAvoidingView|KeyboardAwareScrollView)$/;
/** A window of its own: nothing outside it makes room in it. */
const WINDOW = /^(Modal|PortavaSheet)$/;
const SETTLED: Record<string, string> = {
  CommentsSheet: 'moves with the keyboard by itself',
  TelegraphSearchScreen: 'as tall as the screen, with the text field at its top',
  CountrySelectorModal: 'as tall as the screen, with the text field at its top',
  Ask: 'the window of a booking: a KeyboardSafeScrollView stands around what is put into it',
};

/** The text fields of the staff kit (AdminKit): each counts in the page that draws it, not once for all in the kit. */
const KIT_FIELD = /^(AdminSearch|AdminField)$/;

const inWrapper = (n: Tag) => WRAPPER.test(upwards(n).filter(isTag).map(lastName).find(name => WRAPPER.test(name) || WINDOW.test(name)) ?? '');
function makesRoom(n: Tag, kind: Kind): boolean {
  if (lastName(n) === 'BookPage') return !!attribute(n, 'form'); // with it, a FormScrollView in a KeyboardSafeScrollView stands around what is put into it
  if (WINDOW.test(lastName(n))) return !!attribute(n, 'avoidKeyboard');
  return WRAPPER.test(lastName(n)) || !!kind.lists && everyList(kind, t => !!attribute(t, 'automaticallyAdjustKeyboardInsets') || inWrapper(t));
}

/** What still needs room, seen from outside: text fields, and lists with the text field they hold. */
interface Open { fields: Set<string>; lists: Map<string, string> }

export const fieldsUnderTheKeyboard = (sources: Map<string, string>) => fieldsWithoutRoom(sources).covered;
/** `alone`: the text fields of a page that stand in no list, no window and no wrapper. */
export function fieldsWithoutRoom(sources: Map<string, string>): { covered: string[]; alone: string[] } {
  const { exported, kindOf, draws, drawnByName } = readApp(sources);
  const found = new Set<string>(), alone = new Set<string>(), known = new Map<ts.Node, Open>();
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
      if (kind.field || KIT_FIELD.test(lastName(n))) { open.fields.add(place(source, n)); return; }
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
    if (!page || typeof page === 'string') continue;
    const open = openInside(page, []); report(open);
    for (const field of open.fields) alone.add(field);
  }
  return { covered: [...found].sort(), alone: [...alone].sort() };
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

/** Text fields that stand in no list, no window and no wrapper, by file. Each stands in the upper part of its page, above an open keyboard;
 * the one of the layover card (LayoverCrewLocationCard, drawn with the field of formKit, whose text field stands in ui/Modal) is never
 * opened where that card stands outside the list. */
const IN_THE_UPPER_PART: Record<string, number> = {
  'app/(rent-a-buddy)/admin/bookings.tsx': 2, 'app/(rent-a-buddy)/admin/buddies.tsx': 2,
  'app/close-friends.tsx': 1, 'app/gems/index.tsx': 1,
  'app/admin/airports.tsx': 1, 'app/admin/feature-flags.tsx': 1, 'app/admin/geocode-cache.tsx': 1, 'app/admin/hashtags.tsx': 1, 'app/admin/stamps/queue.tsx': 1,
  'app/admin/user-moderation.tsx': 1, 'app/admin/visuals/index.tsx': 1,
  'src/components/map/MapSearchSheet.tsx': 1, 'src/components/ui/Modal.tsx': 1,
  'src/features/media/screens/MediaSearchScreen.tsx': 2, 'src/features/memories/MemorySearchScreen.tsx': 1,
  'src/features/passport/CompassRemembersScreen.tsx': 1, 'src/platform/input-assistance/components/SmartInput.tsx': 1,
};
test('a text field that nothing makes room for stands in the upper part of its page', () => {
  const { alone } = fieldsWithoutRoom(new Map([['src/Low.tsx', "import { TextInput } from 'react-native';\nexport const Low = () => <TextInput />; export const Lifted = () => <KeyboardSafeScrollView hangsAtBottom><TextInput /></KeyboardSafeScrollView>;"],
    ['app/map.tsx', "import { ScrollView, TextInput, View } from 'react-native'; import { Low, Lifted } from '../src/Low.tsx';\nexport default function Page() { return <View><Map /><Low /><Lifted /><ScrollView><TextInput /></ScrollView></View>; }"]]));
  assert.deepEqual(alone, ['src/Low.tsx:2']);
  const now: Record<string, number> = {};
  for (const field of fieldsWithoutRoom(appSources()).alone) { const file = field.replace(/:\d+$/, ''); now[file] = (now[file] ?? 0) + 1; }
  assert.deepEqual(now, IN_THE_UPPER_PART, 'A new one: look at it with an open keyboard. At the bottom of its page it needs KeyboardSafeScrollView with hangsAtBottom.');
});

/**
 * Room is not enough. An iPhone does not move a list to a text field for several lines, and
 * `automaticallyAdjustKeyboardInsets` does nothing on Android. FormScrollView does both, so a plain ScrollView may hold
 * neither. (A FlatList with such a field would need the same; the two of the admin pages are in OTHER.)
 */
const OTHER = /^app\/(admin\/trail-reviews|\(rent-a-buddy\)\/admin\/reviews)\.tsx:/;
export function plainFormLists(sources: Map<string, string>): string[] {
  const { load, look, kindOf, drawnByName } = readApp(sources), found: string[] = [], known = new Map<ts.Node, [field: boolean, lines: boolean]>();
  const isList = (source: Source, n: Tag) => /^(ScrollView|FlatList|SectionList)$/.test(lastName(n)) && look(source, tagName(n), n) === lastName(n);
  /** Whether a text field, and one for several lines, is drawn in here and not in a list or a window of its own. */
  function holds(source: Source, node: ts.Node): [boolean, boolean] {
    let field = false, lines = false;
    const take = ([f, l]: [boolean, boolean]) => { field ||= f; lines ||= l; };
    const into = (made: Made) => { if (!known.has(made.node)) { known.set(made.node, [false, false]); known.set(made.node, holds(made.source, made.node)); } take(known.get(made.node)!); };
    (function visit(n: ts.Node) {
      if (isTag(n)) {
        if (n !== node && (WINDOW.test(lastName(n)) || lastName(n) in SETTLED || /ScrollView$|List$/.test(lastName(n)) && !attribute(n, 'horizontal'))) return;
        const kind = kindOf(source, n), several = !!attribute(n, 'multiline');
        if (kind.field) take([true, several]);
        if (kind.made && n !== node) { into(kind.made); if (several) lines = true; }
      } else { const named = drawnByName(source, n); if (named) into(named); }
      ts.forEachChild(n, visit);
    })(node);
    return [field, lines];
  }
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx') || file.endsWith('/FormScrollView.tsx')) continue;
    const source = load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && isList(source, n) && !attribute(n, 'horizontal')) {
        const [field, lines] = holds(source, n);
        if (lines || field && attribute(n, 'automaticallyAdjustKeyboardInsets')) found.push(`${place(source, n)} <${tagName(n)}>`);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

test('a plain list around a field for several lines, or one that only an iPhone makes smaller, is found', () => {
  const of = (body: string) => plainFormLists(new Map([
    ['src/Note.tsx', "import { TextInput } from 'react-native';\nexport const Note = () => <TextInput multiline />; export const Name = () => <TextInput />;"],
    ['src/FormScrollView.tsx', "import { ScrollView } from 'react-native';\nexport function FormScrollView(props) { return <ScrollView {...props} />; }"],
    ['app/page.tsx', `import { Modal, ScrollView, TextInput, View } from 'react-native'; import { Note, Name } from '../src/Note.tsx'; import { FormScrollView } from '../src/FormScrollView.tsx';\nexport default function Page() { return ${body}; }`],
  ])).length;
  for (const body of ['<ScrollView><TextInput multiline /></ScrollView>', '<ScrollView><View><Note /></View></ScrollView>', '<ScrollView automaticallyAdjustKeyboardInsets><Name /></ScrollView>']) assert.equal(of(body), 1, body);
  for (const body of ['<ScrollView><Name /></ScrollView>', '<FormScrollView automaticallyAdjustKeyboardInsets><Note /></FormScrollView>', '<ScrollView><Modal><Note /></Modal></ScrollView>', '<ScrollView horizontal><Note /></ScrollView>', '<ScrollView automaticallyAdjustKeyboardInsets><View /></ScrollView>']) assert.equal(of(body), 0, body);
});

test('every form of the app uses FormScrollView or KeyboardSafeView', () => {
  assert.deepEqual(plainFormLists(appSources()).filter(l => !OTHER.test(l)), [], 'Use FormScrollView in place of ScrollView.');
});

/**
 * An iPhone shows a page sheet below the clock, and everything in it counts from the top of the sheet, but the keyboard
 * from the top of the screen. A wrapper that is not told so ends that much behind the keyboard.
 */
export function sheetsWithoutTheirTop(sources: Map<string, string>): string[] {
  const { load } = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = load(file);
    (function visit(n: ts.Node, sheet: boolean) {
      if (isTag(n)) {
        const name = lastName(n);
        if (name === 'Modal') sheet = /pageSheet|formSheet/.test(attribute(n, 'presentationStyle')?.getText() ?? '');
        const wrapper = /^KeyboardSafe(Scroll)?View$|^KeyboardAvoidingView$/.test(name);
        if (sheet && (wrapper || name === 'FormScrollView')) {
          const told = wrapper ? /insets\.top/.test(`${attribute(n, 'offset')?.getText()}`) : /insets\.top/.test(`${attribute(n, 'sheetTop')?.getText()}`);
          if (!told) found.push(`${place(source, n)} <${name}>`);
          if (wrapper) sheet = false; // a list inside ends where the wrapper ends
        }
      }
      ts.forEachChild(n, child => visit(child, sheet));
    })(source.tree, false);
  }
  return found;
}

test('a form in a page sheet that does not know where the sheet begins is found', () => {
  const of = (body: string, props = 'presentationStyle="pageSheet"') => sheetsWithoutTheirTop(new Map([['app/page.tsx', `export default () => <Modal ${props}><View>${body}</View></Modal>;`]])).length;
  assert.deepEqual([of('<KeyboardSafeView />'), of('<FormScrollView automaticallyAdjustKeyboardInsets />'), of('<KeyboardSafeScrollView offset={0} />')], [1, 1, 1]);
  assert.deepEqual([of('<KeyboardSafeView offset={insets.top} />'), of('<FormScrollView sheetTop={insets.top} />'), of('<KeyboardSafeScrollView offset={insets.top + 8}><FormScrollView /></KeyboardSafeScrollView>'), of('<KeyboardSafeView />', 'transparent')], [0, 0, 0, 0]);
});

test('every form in a page sheet of the app knows where the sheet begins', () => {
  assert.deepEqual(sheetsWithoutTheirTop(appSources()), [], 'Give KeyboardSafeView offset={insets.top}, or FormScrollView sheetTop={insets.top}.');
});

/** Every tag that `hit` names and that is drawn inside one that `start` names (or is that one: `itself`), also by a component of its own. A window ends the search. */
function drawnInside(sources: Map<string, string>, start: (n: Tag, kind: Kind, source: Source) => boolean, hit: (n: Tag) => boolean, itself = false): string[] {
  const { load, kindOf, draws, drawnByName } = readApp(sources), found = new Set<string>();
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && start(n, kindOf(source, n), source)) {
        const seen = new Set<ts.Node>();
        const inside = (from: Source, node: ts.Node) => {
          if (seen.has(node)) return;
          seen.add(node);
          (function look(x: ts.Node) {
            if (x !== node && (ts.isVariableDeclaration(x) && x.initializer && draws(x.initializer) || ts.isFunctionDeclaration(x))) return; // counts where it is drawn
            if (isTag(x) && (x !== n || itself)) {
              if (WINDOW.test(lastName(x)) || lastName(x) === 'SaveToCollectionSheet' && !attribute(x, 'embedded')) return; // that sheet draws its window itself, unless it is embedded
              if (hit(x)) { found.add(`${place(from, x)} <${tagName(x)}> in ${place(source, n)} <${tagName(n)}>`); return; }
              if (ROOM.test(lastName(x))) { ts.forEachChild(x, look); return; } // its inside is the shared wrapper itself
              const { made } = kindOf(from, x);
              if (made) inside(made.source, made.node);
            } else if (!isTag(x)) { const named = drawnByName(from, x); if (named) inside(named.source, named.node); }
            ts.forEachChild(x, look);
          })(node);
        };
        inside(source, n);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return [...found].sort();
}

/**
 * Inside a list nothing bounds a wrapper: it is as tall as what it holds and the room it adds. So the room makes it
 * taller, being taller makes it count again, and the page grows for as long as the keyboard is open.
 */
const ROOM = /^(KeyboardSafeView|KeyboardSafeScrollView|KeyboardAvoidingView|KeyboardRoom)$/;
export const wrappersInLists = (sources: Map<string, string>) => drawnInside(sources, (n, kind) => !!kind.lists && !attribute(n, 'horizontal'), n => ROOM.test(lastName(n)));

/**
 * A bar at the bottom is only as tall as what it holds. Android's "height" would have to take more from it than it has,
 * and then takes nothing; and the wrapper of React Native alone counts from the bar's own box.
 */
export const barsWithoutRoom = (sources: Map<string, string>) => drawnInside(sources, (n, _kind, source) => {
  const s = styleOf(n, sheetsOf(source.tree));
  return s.position === 'absolute' && 'bottom' in s && !('top' in s) && !('height' in s) && !WINDOW.test(lastName(n));
}, n => ROOM.test(lastName(n)) && !attribute(n, 'hangsAtBottom'), true);

test('a wrapper inside a list, and one at the bottom that does not know it hangs there, are found', () => {
  const app = (body: string) => new Map([
    ['src/Bar.tsx', "export const Bar = () => <KeyboardSafeScrollView><TextInput /></KeyboardSafeScrollView>; export const Lifted = () => <KeyboardSafeScrollView hangsAtBottom><TextInput /></KeyboardSafeScrollView>;"],
    ['app/page.tsx', `import { FlatList, Modal, ScrollView, StyleSheet, View } from 'react-native'; import { Bar, Lifted } from '../src/Bar.tsx';\nconst s = StyleSheet.create({ low: { position: 'absolute', bottom: 0 }, all: { position: 'absolute', top: 0, bottom: 0 } });\nexport default function Page() { return ${body}; }`],
  ]);
  for (const body of ['<ScrollView><View><Bar /></View></ScrollView>', '<ScrollView><KeyboardSafeView /></ScrollView>', '<FlatList ListHeaderComponent={<Bar />} />']) assert.equal(wrappersInLists(app(body)).length, 1, body);
  for (const body of ['<ScrollView><Modal><Bar /></Modal></ScrollView>', '<KeyboardSafeScrollView><ScrollView /></KeyboardSafeScrollView>', '<View><Bar /><ScrollView /></View>']) assert.equal(wrappersInLists(app(body)).length, 0, body);
  for (const body of ['<View style={s.low}><Bar /></View>', '<KeyboardSafeScrollView style={s.low} />', '<View style={[s.low, { left: 0 }]}><View><KeyboardAvoidingView /></View></View>']) assert.equal(barsWithoutRoom(app(body)).length, 1, body);
  for (const body of ['<View style={s.low}><Lifted /></View>', '<View style={s.all}><Bar /></View>', '<View style={s.low}><Modal><Bar /></Modal></View>', '<KeyboardSafeScrollView hangsAtBottom style={s.low} />']) assert.equal(barsWithoutRoom(app(body)).length, 0, body);
});

test('no keyboard wrapper of the app stands inside a list, and every bar at the bottom is lifted', () => {
  assert.deepEqual(wrappersInLists(appSources()), [], 'Take the wrapper away: FormScrollView with automaticallyAdjustKeyboardInsets makes the room.');
  assert.deepEqual(barsWithoutRoom(appSources()), [], 'Use KeyboardSafeScrollView with hangsAtBottom.');
});
