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
import { appSources, attribute, isTag, lastName, place, readApp, type Source } from './appTree.ts';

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
