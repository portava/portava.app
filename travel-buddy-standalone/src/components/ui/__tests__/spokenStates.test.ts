/**
 * On Android, React Native puts "busy" into the spoken description of a control, after its label. Without a label "busy"
 * is all there is: it replaces the words drawn inside, and nothing takes it back when the work has ended, because an
 * empty description is not written (BaseViewManager.updateViewContentDescription). The button is then called "busy" for
 * good. The same goes for a half-checked box and for a spoken value. So whatever says one of these has a label.
 *
 * Not looked at: a control that takes its attributes from elsewhere, and SettingsRow, whose title is its label.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, upwards, type Source } from './appTree.ts';

const NAMES_ITSELF = /^SettingsRow$/;

export function namelessStates(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];

  /** `{ busy }`, `{ busy: saving }`, one of two such, a `const` of them, or a state handed over, of which nothing is known. */
  function described(source: Source, n: ts.Node | undefined, seen = new Set<ts.Node>()): boolean {
    if (!n || seen.has(n)) return false;
    seen.add(n);
    if (ts.isObjectLiteralExpression(n)) return n.properties.some(p => ts.isSpreadAssignment(p) ? described(source, p.expression, seen) : p.name?.getText() === 'busy' || p.name?.getText() === 'checked' && /['"]mixed['"]/.test(p.getText()));
    if (ts.isIdentifier(n)) {
      if (n.text === 'undefined') return false;
      const made = app.look(source, n.text, n);
      return !made || typeof made === 'string' || described(made.source, made.node, seen);
    }
    return !!ts.forEachChild(n, c => (ts.isConditionalExpression(n) && c === n.condition ? undefined : described(source, c, seen) || undefined));
  }

  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && !NAMES_ITSELF.test(lastName(n)) && !(ts.isJsxElement(n) ? n.openingElement : n).attributes.properties.some(ts.isJsxSpreadAttribute)) {
        const label = attribute(n, 'accessibilityLabel') ?? attribute(n, 'aria-label'), state = attribute(n, 'accessibilityState');
        const said = attribute(n, 'aria-busy') ? 'aria-busy' : state && described(source, state.initializer) ? 'busy' : attribute(n, 'accessibilityValue') ? 'a value' : null;
        if (said && !label) found.push(`${place(source, n)} says ${said} and has no label`);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const page = (attributes: string, tag = 'Pressable') => namelessStates(new Map([['app/page.tsx', `const Page = ({ saving, state, ...rest }) => { const mine = { busy: saving }, open = { expanded: saving }; return <${tag} ${attributes}><Text>Save</Text></${tag}>; };`]])).length;

test('a control that can be called "busy" and nothing else is found', () => {
  assert.deepEqual([
    'accessibilityState={{ busy: saving }}', 'accessibilityState={{ disabled: true, busy }}', 'accessibilityState={saving ? { busy: true } : undefined}', 'accessibilityState={mine}', 'accessibilityState={state}',
    'accessibilityState={{ ...mine, disabled: true }}', 'aria-busy={saving}', "accessibilityState={{ checked: saving ? 'mixed' : true }}", "accessibilityValue={{ text: 'Two' }}",
  ].map(a => page(a)), [1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

test('one with a label, one that says nothing of this, and one that is named elsewhere are not', () => {
  assert.deepEqual([
    'accessibilityLabel="Save" accessibilityState={{ busy: saving }}', 'aria-label="Save" aria-busy={saving}', 'accessibilityState={{ disabled: busy !== null, selected: busy }}', 'accessibilityState={open}',
    '{...rest} accessibilityState={{ busy: saving }}',
  ].map(a => page(a)), [0, 0, 0, 0, 0]);
  assert.equal(page('title="Language" accessibilityState={{ busy: saving }}', 'SettingsRow'), 0);
});

test('every control of the app that says it is busy has a label', () => {
  assert.deepEqual(namelessStates(appSources()), [], 'Give it an accessibilityLabel: the words that are drawn.');
});

/**
 * The same button without the state. A spinner that takes the place of the words takes the name with it, and one beside
 * them is not read out. With a label the name stays, and silentFacts.test.ts then asks that it also says it is busy.
 * Not seen: a spinner that a component of its own draws, and one handed over as an icon beside a label or a title.
 */
export function namelessSpinners(sources: Map<string, string>): string[] {
  const app = readApp(sources), found = new Set<string>();
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && lastName(n) === 'ActivityIndicator') {
        const button = upwards(n).slice(1).find(t => ts.isJsxAttribute(t) || isTag(t) && !!attribute(t, 'onPress'));
        if (button && isTag(button) && !attribute(button, 'accessibilityLabel') && !attribute(button, 'aria-label') && !/false/.test(attribute(button, 'accessible')?.initializer?.getText() ?? '')) found.add(`${place(source, button)} draws a spinner and has no label`);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return [...found];
}

test('a button with a spinner and no label is found, and one with a label is not', () => {
  const of = (attributes: string) => namelessSpinners(new Map([['app/page.tsx', `const Page = ({ saving }) => <View><Pressable ${attributes}>{saving ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable></View>;`]])).length;
  assert.deepEqual([of('onPress={go}'), of('onPress={go} disabled={saving}'), of('onPress={go} accessibilityLabel="Save"'), of('onPress={go} aria-label="Save"'), of('onPress={go} accessible={false}')], [1, 1, 0, 0, 0]);
  for (const beside of ['<View><ActivityIndicator /><Pressable onPress={go}><Text>Go</Text></Pressable></View>', '<OurButton label="Go" onPress={go} icon={<ActivityIndicator />} />']) assert.equal(namelessSpinners(new Map([['app/page.tsx', `const Page = () => ${beside};`]])).length, 0);
});

test('every button of the app keeps its name while it draws a spinner', () => {
  assert.deepEqual(namelessSpinners(appSources()), [], 'Give it an accessibilityLabel, the words that are drawn, and accessibilityState={{ busy }}.');
});
