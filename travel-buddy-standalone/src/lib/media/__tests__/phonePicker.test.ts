/** Once a login has ended, the pages go only when no camera or library is open. So every call that opens one has to say so. */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources } from '../../../components/ui/__tests__/appTree.ts';

const OPENS = /^launch(Camera|ImageLibrary)Async$/;
const nameOf = (n: ts.Expression) => (ts.isPropertyAccessExpression(n) ? n.name.text : ts.isIdentifier(n) ? n.text : '');

function pickersUnseen(sources: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [file, text] of sources) {
    if (!/launch(Camera|ImageLibrary)Async/.test(text)) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    (function visit(n: ts.Node) {
      if (ts.isCallExpression(n) && OPENS.test(nameOf(n.expression)) && !(ts.isCallExpression(n.parent) && nameOf(n.parent.expression) === 'phonePicker')) {
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
      ts.forEachChild(n, visit);
    })(tree);
  }
  return found;
}

test('a camera or library that opens without a word is found', () => {
  assert.deepEqual(pickersUnseen(new Map([
    ['a.ts', 'await ImagePicker.launchCameraAsync({});'], ['b.tsx', 'const pick = async () => launchImageLibraryAsync();'],
    ['c.ts', 'await phonePicker(ImagePicker.launchCameraAsync({})); await phonePicker(launchImageLibraryAsync());'],
  ])), ['a.ts:1', 'b.tsx:1']);
});

test('every camera and library of the app opens through phonePicker', () => {
  const sources = appSources();
  assert.ok([...sources.values()].some((text) => text.includes('phonePicker(ImagePicker.launchCameraAsync(')));
  assert.deepEqual(pickersUnseen(sources), [], 'Write `await phonePicker(ImagePicker.launch…Async(…))`.');
});
