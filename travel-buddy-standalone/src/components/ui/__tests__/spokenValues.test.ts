/**
 * On Android a spoken value is not taken back by one without a text: TalkBack keeps reading what has gone from the
 * screen, or loses the name too when the whole value goes. `spokenValue` gives an empty text instead. This finds each
 * accessibilityValue that can be nothing, or whose text can, and was not made with it.
 *
 * Followed: `undefined`, `null`, `a?.b`, `a && b`, both sides of `?`, the right of `??` and `||`, a `const` of the same
 * file, and a function of the app whose written return type has one of the two. Not seen: a field or a prop that may be
 * left out, unless something of the above says so.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { appSources, attribute, isTag, place, readApp, type Source } from './appTree.ts';

/** Each value that can be nothing: where it stands, and the attribute. */
export function lostValues(sources: Map<string, string>): Array<{ at: string; attribute: ts.JsxAttribute }> {
  const app = readApp(sources), found: Array<{ at: string; attribute: ts.JsxAttribute }> = [];

  function nothing(source: Source, n: ts.Node | undefined, seen = new Set<ts.Node>()): boolean {
    if (!n || seen.has(n)) return false;
    seen.add(n);
    const of = (x: ts.Node | undefined) => nothing(source, x, seen);
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isJsxExpression(n)) return of(n.expression);
    if (n.kind === ts.SyntaxKind.NullKeyword) return true;
    if (ts.isConditionalExpression(n)) return of(n.whenTrue) || of(n.whenFalse);
    if (ts.isBinaryExpression(n)) {
      const sign = n.operatorToken.kind;
      return sign === ts.SyntaxKind.AmpersandAmpersandToken || (sign === ts.SyntaxKind.BarBarToken || sign === ts.SyntaxKind.QuestionQuestionToken) && of(n.right);
    }
    if (ts.isObjectLiteralExpression(n)) return n.properties.some(p => p.name?.getText() === 'text' && (ts.isPropertyAssignment(p) ? of(p.initializer) : ts.isShorthandPropertyAssignment(p) && of(p.name)));
    if (ts.isIdentifier(n)) {
      if (n.text === 'undefined') return true;
      const made = app.look(source, n.text, n);
      return !!made && typeof made !== 'string' && !ts.isFunctionLike(made.node) && nothing(made.source, made.node, seen);
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const made = app.look(source, n.expression.text, n);
      return !!made && typeof made !== 'string' && ts.isFunctionLike(made.node) && /\b(undefined|null)\b/.test(made.node.type?.getText() ?? '');
    }
    return ts.isOptionalChain(n);
  }

  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      const value = isTag(n) ? attribute(n, 'accessibilityValue') : undefined;
      if (value && nothing(source, value.initializer)) found.push({ at: place(source, n), attribute: value });
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const page = (value: string) => lostValues(new Map([['app/page.tsx', `const when = (t: string): string | null => null; const name = (t: string): string => t;\nexport default function Page({ item, on }) { const city = item.city ?? undefined; const whole = \`\${item.city}\`; return <Pressable accessibilityLabel="Open" accessibilityValue=${value} />; }`]])).length;

test('a value that can be nothing is found', () => {
  assert.deepEqual([
    '{{ text: item.city || undefined }}', '{{ text: item.city ?? null }}', "{{ text: on ? 'On' : undefined }}", '{{ text: on && item.city }}', '{{ text: item?.city }}',
    '{{ text: city }}', '{{ text: when(item.date) }}', "{on ? { text: 'On' } : undefined}", '{{ text: (on ? undefined : item.city) as string }}',
  ].map(page), [1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

test('one that always has a text, and one made with spokenValue, are not', () => {
  assert.deepEqual([
    '{{ text: whole }}', '{{ text: name(item.city) }}', "{{ text: [item.city, on && 'On'].filter(Boolean).join(', ') }}", "{{ text: on ? 'On' : 'Off' }}", '{{ text: item?.city ?? "No city" }}',
    '{{ min: 0, max: 3, now: 1 }}', '{spokenValue(item.city)}', '{spokenValue(on && item?.city)}',
  ].map(page), [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('nothing to say is an empty text, which takes the old one back', () => {
  assert.deepEqual([undefined, null, false as const, '', 'Open'].map(spokenValue), [{ text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: 'Open' }]);
});

test('no control of the app can keep saying what has gone from the screen', () => {
  assert.deepEqual(lostValues(appSources()).map(v => v.at), [], 'Give it accessibilityValue={spokenValue(…)}.');
});
