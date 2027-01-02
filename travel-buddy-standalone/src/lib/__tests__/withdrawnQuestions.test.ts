/**
 * In a browser a question goes away unanswered when another account signs in (lib/webAlert.ts).
 * Whoever waits for the answer hears that in `onDismiss`. A promise that only the buttons settle
 * would keep its screen busy for the next person.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import ts from 'typescript';

/** The questions inside a `new Promise` whose buttons settle it, and whether `onDismiss` settles it too. */
function awaitedQuestions(name: string, source: string): { where: string; settled: boolean }[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { where: string; settled: boolean }[] = [];
  const visit = (node: ts.Node, settle: string | null): void => {
    let inside = settle;
    if (ts.isNewExpression(node) && node.expression.getText(file) === 'Promise') {
      const run = node.arguments?.[0];
      if (run && ts.isFunctionLike(run)) inside = run.parameters[0]?.name.getText(file) ?? null;
    }
    if (inside && ts.isCallExpression(node) && /^(Alert\.alert|showAlert)$/.test(node.expression.getText(file))) {
      const settles = new RegExp(`\\b${inside}\\b`);
      if (settles.test(node.arguments[2]?.getText(file) ?? '')) {
        const options = node.arguments[3]?.getText(file) ?? '';
        found.push({ where: `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, settled: options.includes('onDismiss') && settles.test(options) });
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(file, null);
  return found;
}

it('CONTROL: a promise that only the buttons settle is found', () => {
  const ask = (options: string) => `new Promise((done) => { Alert.alert('Sure?', '', [{ text: 'No', onPress: () => done(false) }]${options}); });`;
  assert.deepEqual(awaitedQuestions('a.ts', ask('')), [{ where: 'a.ts:1', settled: false }]);
  assert.deepEqual(awaitedQuestions('a.ts', ask(', { onDismiss: () => done(false) }')), [{ where: 'a.ts:1', settled: true }]);
});

it('every awaited question also ends when it is taken away', () => {
  const root = join(import.meta.dirname, '../../..');
  const found = ['app', 'src'].flatMap((top) => (readdirSync(join(root, top), { recursive: true }) as string[])
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('__tests__'))
    .flatMap((name) => {
      const source = readFileSync(join(root, top, name), 'utf8');
      return source.includes('new Promise') ? awaitedQuestions(`${top}/${name}`, source) : [];
    }));
  assert.ok(found.length >= 6, `only ${found.length} found`);
  assert.deepEqual(found.filter(({ settled }) => !settled), []);
});
