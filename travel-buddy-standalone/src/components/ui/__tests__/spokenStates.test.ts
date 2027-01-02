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
import { appSources, attribute, isTag, lastName, place, readApp, tagName, type Source, type Tag } from './appTree.ts';

const NAMES_ITSELF = /^SettingsRow$/;
type App = ReturnType<typeof readApp>;

/** The objects a tag spreads, `null` for one that cannot be followed. */
const spreads = (app: App, source: Source, n: Tag) => (ts.isJsxElement(n) ? n.openingElement : n).attributes.properties.filter(ts.isJsxSpreadAttribute).map(a => {
  const made = ts.isIdentifier(a.expression) ? app.look(source, a.expression.text, a) : { source, node: a.expression };
  return made && typeof made !== 'string' && ts.isObjectLiteralExpression(made.node) ? { source: made.source, node: made.node } : null;
});
const inObject = (o: { node: ts.ObjectLiteralExpression }, name: string) => o.node.properties.find(p => p.name?.getText().replace(/['"]/g, '') === name);

/** A label is there, and none of its branches is `undefined` or empty. */
function named(app: App, source: Source, n: Tag): boolean {
  for (const name of ['accessibilityLabel', 'aria-label']) {
    const label = attribute(n, name); if (label) return !mayBeEmpty(source, label.initializer);
    for (const o of spreads(app, source, n)) { const p = o && inObject(o, name); if (p) return !mayBeEmpty(o.source, ts.isPropertyAssignment(p) ? p.initializer : p.name); }
  }
  return false;

  function mayBeEmpty(source: Source, n: ts.Node | undefined, seen = new Set<ts.Node>()): boolean {
    if (!n || seen.has(n)) return false;
    seen.add(n);
    if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) return mayBeEmpty(source, n.expression, seen);
    if (ts.isStringLiteralLike(n)) return !n.text.trim();
    if (ts.isConditionalExpression(n)) return mayBeEmpty(source, n.whenTrue, seen) || mayBeEmpty(source, n.whenFalse, seen);
    if (ts.isBinaryExpression(n)) return n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || /^(\|\||\?\?)$/.test(n.operatorToken.getText()) && mayBeEmpty(source, n.right, seen);
    if (ts.isIdentifier(n) && n.text !== 'undefined') { const made = app.look(source, n.text, n); return !!made && typeof made !== 'string' && mayBeEmpty(made.source, made.node, seen); }
    return /^(undefined|null|false)$/.test(n.getText());
  }
}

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
        const state = attribute(n, 'accessibilityState');
        const said = attribute(n, 'aria-busy') ? 'aria-busy' : state && described(source, state.initializer) ? 'busy' : attribute(n, 'accessibilityValue') ? 'a value' : null;
        // A value and a label may be left out together, under one condition. That it is the same one is not checked.
        if (said && !(said === 'a value' ? attribute(n, 'accessibilityLabel') ?? attribute(n, 'aria-label') : named(app, source, n))) found.push(`${place(source, n)} says ${said} and has no label`);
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

const PRESSED = /^(ImagePressable|Pressable|RectButton|BorderlessButton|Touchable\w+)$/;
/** Components whose spinner stands beside words that stay, and waits for a picture only: nothing of the button is lost. */
const PICTURE_ONLY: Record<string, string> = { PostReferenceCover: 'the small picture of a shared post, on the card of a memory that keeps its title' };

/**
 * The same button without the state. A spinner that takes the place of the words takes the name with it, and one beside
 * them is not read out. With a label the name stays, and silentFacts.test.ts then asks that it also says it is busy.
 * The spinner is followed into a `const`, a function that draws and a component of the app; a press and a label also into
 * the object of a spread. A spread that cannot be followed is no label.
 *
 * Not seen: a spinner handed over in a prop (an icon beside a title), made by a hook, kept in an object or in a `let`
 * without a type, drawn by a package, or that is no ActivityIndicator; a label that is a prop, the answer of a function
 * or a text put together, that is kept in an object or in a `let`, and turns out empty; a label that a spread after it
 * takes away; a button with only a long press or a press that begins; and a button of the app that does not hand on the
 * label it is given.
 */
export function namelessSpinners(sources: Map<string, string>, mayWait = PICTURE_ONLY): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && isButton(source, n) && !/false/.test(attribute(n, 'accessible')?.initializer?.getText() ?? '') && !named(app, source, n) && spins(source, n, n, new Set())) found.push(`${place(source, n)} draws a spinner and has no label`);
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;

  function isButton(source: Source, n: Tag) { return !!attribute(n, 'onPress') || PRESSED.test(lastName(n)) && spreads(app, source, n).some(o => !o || !!inObject(o, 'onPress')); }
  function spins(source: Source, n: ts.Node, button: Tag, seen: Set<ts.Node>): boolean {
    if (seen.has(n) || ts.isJsxAttribute(n) || ts.isJsxSpreadAttribute(n)) return false;
    seen.add(n);
    if (isTag(n) && n !== button) {
      if (lastName(n) === 'ActivityIndicator') return true;
      const own = tagName(n) in mayWait ? null : app.look(source, tagName(n), n);
      if (own && typeof own !== 'string' && spins(own.source, own.node, button, seen)) return true;
      if (isButton(source, n)) return false; // a button in it, looked at by itself
    }
    const made = app.drawnByName(source, n);
    return !!made && spins(made.source, made.node, button, seen) || !!ts.forEachChild(n, c => spins(source, c, button, seen) || undefined);
  }
}

test('a button with a spinner and no label is found, and one with a label is not', () => {
  const of = (attributes: string) => namelessSpinners(new Map([['app/page.tsx', `const Page = ({ saving }) => <View><Pressable ${attributes}>{saving ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable></View>;`]])).length;
  assert.deepEqual([of('onPress={go}'), of('onPress={go} disabled={saving}'), of('onPress={go} accessibilityLabel="Save"'), of('onPress={go} aria-label="Save"'), of('onPress={go} accessible={false}')], [1, 1, 0, 0, 0]);
  for (const beside of ['<View><ActivityIndicator /><Pressable onPress={go}><Text>Go</Text></Pressable></View>', '<OurButton label="Go" onPress={go} icon={<ActivityIndicator />} />']) assert.equal(namelessSpinners(new Map([['app/page.tsx', `const Page = () => ${beside};`]])).length, 0);
});

/** A page with a button on it, and beside it whatever else the app is made of. */
const drawn = (jsx: string, before = '', more: Array<[string, string]> = []) => namelessSpinners(new Map([['app/page.tsx', `import { Card } from './card.tsx'; const Page = ({ saving, go }) => { ${before} return <View>${jsx}</View>; };`], ...more])).length;

test('a spinner that is written elsewhere is found in the button that draws it', () => {
  const inner = 'const inner = saving ? <ActivityIndicator /> : <Text>Save</Text>;', render = 'const renderInner = () => saving ? <ActivityIndicator /> : <Text>Save</Text>;';
  assert.equal(drawn('<Pressable onPress={go}>{inner}</Pressable>', inner), 1);
  assert.equal(drawn('<Pressable onPress={go}>{renderInner()}</Pressable>', render), 1);
  assert.equal(drawn('<Pressable onPress={go}>{saving ? spinner : <Text>Save</Text>}</Pressable>', 'const spinner = <ActivityIndicator />;'), 1);
  // The circle card of a chat: a component of its own draws the spinner, and is only handed the press.
  assert.equal(drawn('<Pressable onPress={go}><Card onPress={go} /></Pressable>', '', [['app/card.tsx', 'export const Card = ({ saving }) => <View>{saving ? <ActivityIndicator /> : <Text>View</Text>}</View>;']]), 1);
  for (const wrap of ['React.memo(Base)', 'memo(Base)', 'forwardRef(Base)']) {
    assert.equal(drawn('<Pressable onPress={go}><Card /></Pressable>', '', [['app/card.tsx', `const Base = ({ saving }) => saving ? <ActivityIndicator /> : <Text>Save</Text>; export const Card = ${wrap};`]]), 1, wrap);
  }
  assert.equal(drawn('<Pressable onPress={go} accessibilityLabel="Save">{inner}</Pressable>', inner), 0);
  assert.equal(drawn('<View>{inner}<Pressable onPress={go}><Text>Go</Text></Pressable></View>', inner), 0);
  assert.equal(drawn('<Pressable onPress={go}><Card /></Pressable>', '', [['app/card.tsx', 'export const Card = ({ saving }) => <Pressable onPress={save} accessibilityLabel="Save">{saving ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable>;']]), 0); // the button in it is looked at by itself
});

test('a label that is sometimes undefined or empty is no label', () => {
  const of = (label: string, before = '') => drawn(`<Pressable onPress={go} accessibilityLabel=${label}>{saving ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable>`, before);
  assert.deepEqual(["{saving ? undefined : 'Save'}", "{saving ? '' : 'Save'}", "{saving ? null : 'Save'}", "{!saving && 'Save'}", '{title ?? undefined}', '""'].map(l => of(l)), [1, 1, 1, 1, 1, 1]);
  assert.equal(of('{label}', "const label = saving ? undefined : 'Save';"), 1);
  assert.deepEqual(["{saving ? 'Saving' : 'Save'}", "{title ?? 'Save'}", "{title || 'Save'}", '{`Save ${title}`}'].map(l => of(l)), [0, 0, 0, 0]);
  assert.equal(page("accessibilityLabel={saving ? undefined : 'Save'} accessibilityState={{ busy: saving }}"), 1); // it is then called "busy" and nothing else
});

test('a button that is given its press through a spread is found', () => {
  const of = (attributes: string, before = '') => drawn(`<Pressable ${attributes}>{saving ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable>`, before);
  assert.deepEqual([of('{...press}', 'const press = { onPress: go };'), of('{...rest}'), of('{...press} onPress={go}', 'const press = { disabled: saving };')], [1, 1, 1]);
  assert.deepEqual([of('{...press}', "const press = { onPress: go, accessibilityLabel: 'Save' };"), of('{...rest} accessibilityLabel="Save"'), of('style={s.box}')], [0, 0, 0]);
});

test('every button of the app keeps its name while it draws a spinner', () => {
  assert.deepEqual(namelessSpinners(appSources()), [], 'Give it an accessibilityLabel, the words that are drawn, and accessibilityState={{ busy }}.');
});
