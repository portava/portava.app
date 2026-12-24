/**
 * VoiceOver and TalkBack read a button's name: the text inside it, or its `accessibilityLabel`. A button that shows only
 * an icon, a picture or a character such as "✕" has no name, and a person who does not see it cannot tell what it does.
 * This reads the sources and finds each element with a press of its own that has neither. `accessible={false}` takes one
 * off the list on purpose: the area behind a sheet that has its own way out, or a picture beside a button that does the same.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, tagName, type Made, type Source, type Tag } from './appTree.ts';

const PRESSED = /^(Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton)$/;
const NAME = /^(accessibilityLabel|aria-label|accessibilityLabelledBy|aria-labelledby|alt)$/;
const open = (n: Tag) => (ts.isJsxElement(n) ? n.openingElement : n);
const from = (source: Source, name: string) => source.tree.statements.find((i): i is ts.ImportDeclaration => ts.isImportDeclaration(i) && new RegExp(`\\b${name}\\b`).test(i.importClause?.getText() ?? ''))?.moduleSpecifier.getText() ?? '';
const text = (a: ts.JsxAttribute | undefined) => a?.initializer?.getText().replace(/^\{|\}$|['"]/g, '');

export function namelessButtons(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [], asked = new Map<ts.Node, boolean>();

  /** Whether a press on this tag is a button of its own: one of React Native, or one made of it with `createAnimatedComponent`. */
  function pressed(source: Source, n: Tag): boolean {
    if (PRESSED.test(lastName(n))) return true;
    const made = app.look(source, tagName(n), n);
    return !!made && typeof made !== 'string' && ts.isCallExpression(made.node) && /createAnimatedComponent\(\s*(?:\w+\.)?(\w+)/.test(made.node.getText()) && PRESSED.test(/createAnimatedComponent\(\s*(?:\w+\.)?(\w+)/.exec(made.node.getText())![1]!);
  }
  const hidden = (n: Tag) => text(attribute(n, 'accessible')) === 'false' || attribute(n, 'accessibilityElementsHidden') || attribute(n, 'aria-hidden') || /^no/.test(text(attribute(n, 'importantForAccessibility')) ?? '');
  const labelled = (n: Tag) => open(n).attributes.properties.some(a => ts.isJsxAttribute(a) && NAME.test(a.name.getText()) && !/^(undefined|null|)$/.test(text(a) ?? ''));

  /** Something in here can be read aloud: a word, a value inside a text, or a name. */
  function says(source: Source, n: ts.Node, inText: boolean): boolean {
    if (ts.isJsxText(n)) return inText && /[\p{L}\p{N}]/u.test(n.text);
    if (ts.isJsxAttribute(n) || ts.isJsxSpreadAttribute(n)) return false;
    if (isTag(n)) {
      if (hidden(n)) return false;
      if (labelled(n)) return true;
      const name = lastName(n), isText = /Text$/.test(name) && !tagName(n).includes('TextInput');
      const made = app.look(source, tagName(n), n);
      const inside = ts.isJsxElement(n) && n.children.some(c => says(source, c, inText || isText));
      return inside || !!made && typeof made !== 'string' && part(made);
    }
    if (ts.isJsxExpression(n)) return !!n.expression && says(source, n.expression, inText);
    if (ts.isConditionalExpression(n)) return says(source, n.whenTrue, inText) || says(source, n.whenFalse, inText);
    if (ts.isBinaryExpression(n)) return n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? says(source, n.right, inText) : says(source, n.left, inText) || says(source, n.right, inText);
    if (ts.isStringLiteralLike(n)) return inText && /[\p{L}\p{N}]/u.test(n.text);
    if (inText && !ts.isJsxFragment(n)) return true; // a value: its text is not known here
    if (ts.isIdentifier(n) && n.text === 'children') return true; // named by the page that fills it
    const made = app.drawnByName(source, n);
    if (made) return part(made);
    return !!ts.forEachChild(n, c => says(source, c, inText));
  }
  /** An icon of a font is a text: its character is read aloud together with the words beside it. */
  function glyph(source: Source, n: ts.Node): boolean {
    return isTag(n) && /vector-icons/.test(from(source, tagName(n))) || !!ts.forEachChild(n, c => (isTag(c) && pressed(source, c) ? false : glyph(source, c)));
  }
  /** Something written elsewhere that is drawn in here. */
  function part(made: Made): boolean {
    const known = asked.get(made.node); if (known !== undefined) return known;
    asked.set(made.node, false);
    const hit = says(made.source, made.node, false);
    asked.set(made.node, hit); return hit;
  }

  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && pressed(source, n) && (attribute(n, 'onPress') || attribute(n, 'onLongPress')) && !labelled(n) && !hidden(n)) {
        const handedOn = open(n).attributes.properties.some(ts.isJsxSpreadAttribute), children = ts.isJsxElement(n) ? n.children : [];
        if (!handedOn) {
          if (!children.some(c => says(source, c, false))) found.push(`${place(source, n)} has no name`);
          else if (glyph(source, n)) found.push(`${place(source, n)} reads the character of its icon aloud`);
        }
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const page = (body: string, more: Record<string, string> = {}) => namelessButtons(new Map(Object.entries({
  'app/page.tsx': `import { Pressable, Text, View } from 'react-native'; import { ArrowLeft } from 'lucide-react-native'; import { Ionicons } from '@expo/vector-icons'; import { Row } from '../src/Row.tsx'; import { ChevronLeft, Send } from '../src/directional.tsx';\nexport default function Page({ on, name, children }) { ${body} }`,
  'src/Row.tsx': "import { Text, View } from 'react-native'; export function Row({ label }) { return <View><Text>{label}</Text></View>; } export function Dot() { return <View />; }",
  'src/directional.tsx': "import { ChevronLeft as Left, ChevronRight as Right, Send as Plane } from 'lucide-react-native'; import { View } from 'react-native'; function mirrored(Icon) { return () => <View><Icon /></View>; } export const ChevronLeft = RTL ? Right : Left; export const Send = RTL ? mirrored(Plane) : Plane;",
  ...more,
})));
const NAMELESS: Record<string, string> = {
  'an icon': 'return <Pressable onPress={go}><ArrowLeft /></Pressable>;',
  'one of two icons': 'return <Pressable onPress={go}>{on ? <ArrowLeft /> : <View />}</Pressable>;',
  'an icon that follows the direction of reading': 'return <Pressable onPress={go}><ChevronLeft /></Pressable>;',
  'an icon that is turned round': 'return <Pressable onPress={go}><Send /></Pressable>;',
  'a character that is a picture': 'return <Pressable onPress={go}><Text>✕</Text></Pressable>;',
  'an icon kept in a variable': 'const icon = <ArrowLeft />; return <Pressable onPress={go}>{icon}</Pressable>;',
  'an empty area': 'return <Pressable style={s.backdrop} onPress={close} />;',
  'an animated button': 'const Moving = Animated.createAnimatedComponent(Pressable); return <Moving onPress={go}><ArrowLeft /></Moving>;',
  'a component without a text': "return <Pressable onPress={go}><Dot /></Pressable>;",
  'an icon of a font beside its text': 'return <Pressable onPress={go}><Ionicons name="add" /><Text>Submit</Text></Pressable>;',
};
const NAMED: Record<string, string> = {
  'a label': 'return <Pressable accessibilityLabel="Back" onPress={go}><ArrowLeft /></Pressable>;',
  'a text': 'return <Pressable onPress={go}><ArrowLeft /><Text>Back</Text></Pressable>;',
  'a value': 'return <Pressable onPress={go}><Text>{name}</Text></Pressable>;',
  'a component with a text': 'return <Pressable onPress={go}><Row label={name} /></Pressable>;',
  'what the page puts into it': 'return <Pressable onPress={go}><View>{children}</View></Pressable>;',
  'the area behind a sheet that has its own way out': 'return <Pressable accessible={false} style={s.backdrop} onPress={close} />;',
  'a picture beside a button that does the same': 'return <View><Pressable accessible={false} onPress={go}><ArrowLeft /></Pressable><Pressable onPress={go}><Text>Open</Text></Pressable></View>;',
  'an icon of a font with a label': 'return <Pressable accessibilityLabel="Submit" onPress={go}><Ionicons name="add" /><Text>Submit</Text></Pressable>;',
};
for (const [what, body] of Object.entries(NAMELESS)) test(`finds ${what}`, () => assert.equal(page(body).length, 1));
for (const [what, body] of Object.entries(NAMED)) test(`accepts ${what}`, () => assert.deepEqual(page(body), []));

test('every button of the app has a name', () => {
  assert.deepEqual(namelessButtons(appSources()), [], 'Give it an accessibilityLabel, in the words used elsewhere: "Back", "Close", "Clear", "More options".');
});

/**
 * A pressable is one single element for VoiceOver, and what lies inside it is out of reach. So one that holds another
 * either says `accessible={false}` (a sheet, or a card whose texts lead to the same place) or offers the inner button as
 * an action of its own.
 */
export function buttonsOutOfReach(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node, around: Tag | null) {
      if (isTag(n)) {
        const own = PRESSED.test(lastName(n)) || !!attribute(n, 'onPress') || /^(TextInput|Switch)$/.test(lastName(n));
        if (around && own) found.push(`${place(source, around)} holds <${tagName(n)}>`);
        if (/^(Modal|FullWindowOverlay)$/.test(lastName(n))) around = null;
        else if (PRESSED.test(lastName(n))) around = /^false\b/.test(text(attribute(n, 'accessible')) ?? '') || attribute(n, 'accessibilityActions') ? null : n;
      }
      ts.forEachChild(n, child => visit(child, around));
    })(source.tree, null);
  }
  return [...new Set(found)];
}

test('a button inside another one is found, unless the outer one lets it be reached', () => {
  const of = (outer: string, inner = '<Pressable onPress={stop}><Text>Stop</Text></Pressable>') => buttonsOutOfReach(new Map([['app/page.tsx', `export default () => <Pressable ${outer}><View>${inner}</View></Pressable>;`]])).length;
  assert.deepEqual([of('onPress={go}'), of('onPress={go}', '<TextInput />'), of('onPress={go}', '<HighlightRing onPress={see} />')], [1, 1, 1]);
  assert.deepEqual([of('accessible={false} onPress={go}'), of("accessibilityActions={[{ name: 'stop', label: 'Stop' }]} onPress={go}"), of('onPress={go}', '<Text>Go</Text>'), of('onPress={go}', '<Modal><Pressable onPress={stop} /></Modal>')], [0, 0, 0, 0]);
});

/** Right as it is: the reason. */
const IN_REACH: Record<string, string> = {
  'app/messages/[id].tsx holds <CircleStatusCardMessage>': 'the same press handed on, only to know that there is one: the card has no button of its own',
  'app/messages/[id].tsx holds <Pressable>': 'the lock of the header, drawn only once encryption may be claimed (E2EE_CLAIM_UI_ENABLED)',
};
test('no button of the app is out of reach for VoiceOver', () => {
  const found = buttonsOutOfReach(appSources()).map(l => l.replace(/:\d+/, ''));
  assert.deepEqual([...new Set(found)].sort(), Object.keys(IN_REACH).sort());
});
