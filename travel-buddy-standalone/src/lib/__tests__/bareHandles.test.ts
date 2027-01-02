/**
 * Somebody who does not show their name is "@handle", seen and spoken. The server
 * sends no name for them, so every `name ?? handle` of the app put the bare handle
 * where a name stands. `primaryIdentityText` and its companions in lib/displayIdentity.ts
 * and lib/identityLine.ts decide it in one place; this test finds a component, a screen
 * or a service that decides it anew:
 *
 *   `x.name ?? x.handle`, `|| username`, `x.name ? x.name : x.handle`   a name that falls back to the bare handle
 *   `<Text>{x.handle}</Text>`                                           the bare handle as a text of its own
 *   `View ${x.handle}'s highlights`                                     the bare handle in a sentence
 *
 * `@${x.handle}` and `@{x.handle}` are fine. Not seen: a handle under another name
 * (a server's `label`), and one that a function hands over.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, place, readApp, type Source } from '../../components/ui/__tests__/appTree.ts';

/** The helpers themselves. */
const HELPERS = new Set(['src/lib/displayIdentity.ts', 'src/lib/identityLine.ts', 'src/utils/identity.ts']);

/** The file and the words, and why the bare handle is right there. */
const REASONS: Record<string, string> = {
  "src/components/AvailabilityGrid.tsx a.name ?? a.handle": 'orders the rows, it is not shown',
  "src/components/AvailabilityGrid.tsx b.name ?? b.handle": 'orders the rows, it is not shown',
  'src/components/interaction/PersonPassport.tsx handle': 'a prop: every page hands it over with its "@" (handleUnderName, secondaryIdentityText)',
  'src/components/privacy/PrivateProfileWall.tsx displayName ?? handle': 'only its first letter is shown, in the circle',
  'src/components/profile/PersonRow.tsx handle': 'a prop: every list hands it over with its "@" (handleUnderName)',
  'src/features/passport/pass.tsx handle': 'a prop: both passports hand it over with its "@"',
  'src/services/tagging.ts s.name ?? s.handle': 'the list of mentions shows "@handle" for every person who has one, not this name',
};

const HANDLE = /^\w*([hH]andle|[uU]sername)$/;
/** `x.name`, `displayName`, `display_name`, `title`: a word for what a person is called; `username` and `pathname` are none. */
const saysName = (n: ts.Node) => (n.getText().match(/\w+/g) ?? []).some((word) => /^(name|title|label)$|_name$|(Name|Title|Label)$/.test(word));

/** `x`, `(x)`, `x!`, `x as string`, `x?.trim()`: the `x`. */
function bare(n: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) return bare(n.expression);
  if (ts.isCallExpression(n) && !n.arguments.length && ts.isPropertyAccessExpression(n.expression) && /^(trim|toUpperCase|toString)$/.test(n.expression.name.text)) return bare(n.expression.expression);
  return n;
}
const isFallback = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && /^(\|\||\?\?)$/.test(n.operatorToken.getText());

export function bareHandles(sources: Map<string, string>, files: Iterable<string> = sources.keys()): Array<{ at: string; key: string }> {
  const app = readApp(sources), found: Array<{ at: string; key: string }> = [];

  /** The handle as it was sent. A local one is followed to where it is made: with its "@", or by a helper, it is fine. */
  function isBareHandle(source: Source, expression: ts.Expression, seen = new Set<ts.Node>()): boolean {
    const n = bare(expression);
    if (seen.has(n)) return false;
    seen.add(n);
    if (ts.isPropertyAccessExpression(n)) return HANDLE.test(n.name.text);
    if (!ts.isIdentifier(n) || !HANDLE.test(n.text)) return false;
    const made = app.look(source, n.text, n);
    if (!made || typeof made === 'string') return true;
    const e = made.node as ts.Expression;
    if (isFallback(e)) return isBareHandle(made.source, e.left, seen) || isBareHandle(made.source, e.right, seen);
    return isBareHandle(made.source, e, seen);
  }
  /** `{x}`, `{shown && x}`, `{shown ? x : null}`: what of it is drawn. */
  function drawn(n: ts.Expression): ts.Expression[] {
    const e = bare(n);
    if (ts.isConditionalExpression(e)) return [...drawn(e.whenTrue), ...drawn(e.whenFalse)];
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return drawn(e.right);
    if (isFallback(e)) return [...drawn(e.left), ...drawn(e.right)];
    return [e];
  }

  for (const file of files) {
    if (HELPERS.has(file)) continue;
    const source = app.load(file);
    const say = (n: ts.Node) => { found.push({ at: place(source, n), key: `${file} ${n.getText().replace(/\s+/g, ' ')}` }); };
    (function visit(n: ts.Node) {
      if (isFallback(n) && isBareHandle(source, n.right) && saysName(n.left)) say(n);
      if (ts.isConditionalExpression(n)) {
        const [yes, no] = [n.whenTrue, n.whenFalse];
        if (isBareHandle(source, no) && saysName(yes) || isBareHandle(source, yes) && saysName(n.condition)) say(n);
      }
      if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
        const all = n.parent.children, before = all[all.indexOf(n) - 1];
        if (!(before && /@\s*$/.test(before.getText()))) for (const e of drawn(n.expression)) if (isBareHandle(source, e)) say(e);
      }
      if (ts.isTemplateExpression(n)) n.templateSpans.forEach((span, i) => {
        const before = i ? n.templateSpans[i - 1]!.literal.text : n.head.text;
        // Beside a space or an apostrophe it is a sentence; "/u/${handle}" and "row-${handle}" are not.
        if ((/\s$/.test(before) || !before && !i && /^['’\s,]/.test(span.literal.text)) && drawn(span.expression).some((e) => isBareHandle(source, e))) say(span.expression);
      });
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

test('nobody is called by their bare handle: "@handle" comes from lib/displayIdentity.ts', () => {
  const found = bareHandles(appSources());
  assert.deepEqual(found.filter((f) => !(f.key in REASONS)).map((f) => `${f.at} ${f.key.slice(f.key.indexOf(' ') + 1)}`), [],
    'Use primaryIdentityText, handleUnderName or personLines. If the bare handle is right there, say why in REASONS.');
});

test('each reason is still needed', () => {
  const keys = new Set(bareHandles(appSources()).map((f) => f.key));
  assert.deepEqual(Object.keys(REASONS).filter((key) => !keys.has(key)), []);
});

/** The words of repaired places as they were, and what stands there now. */
const PLACES: Array<[place: string, was: string, is: string]> = [
  ['the button that takes somebody out of a meetup invitation', "const Chip = ({ u }) => <Pressable accessibilityLabel={`Remove ${u.name || u.handle || 'guest'} from invitees`} />;", 'const Chip = ({ u }) => <Pressable accessibilityLabel={`Remove ${primaryIdentityText(u)} from invitees`} />;'],
  ['the people to add to a group', "const add = (person) => button(`Add ${person.displayName ?? person.username ?? 'traveler'}`);", "const add = (person) => button(`Add ${primaryIdentityText(person, 'traveler')}`);"],
  ['the label of a strip of highlights', "const label = (u) => u.name?.trim() && u.handle ? u.handle : primaryIdentityText(u, '');", 'const label = (u) => primaryIdentityText(u);'],
  ['the letter of its circle', "const letter = (u) => (u.name ?? u.handle ?? '?')[0].toUpperCase();", "const letter = (u) => primaryIdentityText(u).replace(/^@/, '')[0];"],
  ['the picture of a traveler on a layover', 'const Row = ({ p }) => <Avatar uri={p.avatarUrl} name={p.name ?? p.handle} />;', 'const Row = ({ p }) => <Avatar uri={p.avatarUrl} name={primaryIdentityText(p)} />;'],
  ['the bare handle as a text', 'const Row = ({ user }) => <Text>{user.handle}</Text>;', 'const Row = ({ user }) => <Text>@{user.handle}</Text>;'],
  ['the same, in a condition', 'const Row = ({ user }) => <Text>{user.handle ? user.handle : null}</Text>;', 'const Row = ({ user }) => <Text>{user.handle ? `@${user.handle}` : null}</Text>;'],
  ['a handle taken out first', 'const Row = ({ user }) => { const { handle } = user; return <Text>{handle}</Text>; };', 'const Row = ({ user }) => { const handle = handleUnderName(user); return <Text>{handle}</Text>; };'],
  ['the button that confirms who attended', "const Row = ({ r }) => <Pressable accessibilityLabel={`Confirm ${r.handle ?? 'attendee'} attended`} />;", 'const Row = ({ r }) => <Pressable accessibilityLabel={`Confirm ${primaryIdentityText(r)} attended`} />;'],
  ['a handle in a sentence',"const say = (u) => `${u.handle}'s stories`;", "const say = (u) => `@${u.handle}'s stories`;"],
];
for (const [what, was, is] of PLACES) {
  test(`finds ${what}, and not what replaced it`, () => {
    const count = (text: string) => bareHandles(new Map([['src/X.tsx', text]])).length;
    assert.ok(count(was) > 0, was);
    assert.equal(count(is), 0, is);
  });
}

test('leaves alone what names nobody', () => {
  const text = [
    "const open = (p) => router.push(`/u/${p.handle}`);",
    'const Row = ({ p }) => <View testID={`row-${p.handle}`} />;',
    'const matches = (c, q) => c.name?.toLowerCase().includes(q) || c.handle?.toLowerCase().includes(q);',
    'const unsafe = (url) => url.protocol !== "https:" || url.username || url.password;',
    'const missing = (p) => !p.displayName || !p.username;',
    "const line = (r) => { const handle = r.handle ? `@${r.handle}` : null; return r.name || handle || 'Someone'; };",
  ].join('\n');
  assert.deepEqual(bareHandles(new Map([['src/X.tsx', text]])), []);
});
