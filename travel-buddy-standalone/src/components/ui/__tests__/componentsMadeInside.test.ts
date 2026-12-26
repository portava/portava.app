/**
 * A component that is made inside another component and used as an element (`<Header />`) is a new
 * component whenever something it uses changes. React then throws the old one away and builds it anew,
 * and a touch that is down on one of its buttons at that moment is lost: the button looks dead. Found on
 * a real iPhone at "Mute" in a conversation; the bottom tab bar was written the same way.
 *
 * What to do: call it (`{header()}`, no hooks inside, lower-case name) or move it out of the component.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function shippedScreens(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const one = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!/^(node_modules|__tests__|__mocks__|__fixtures__)$/.test(entry.name)) walk(one); }
      else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) files.push(one);
    }
  };
  walk('app'); walk('src');
  return files;
}

const isFunction = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node);

/** The function a variable holds, also through useCallback or memo. */
function held(value: ts.Expression | undefined): boolean {
  if (!value) return false;
  if (isFunction(value)) return true;
  return ts.isCallExpression(value) && /^(React\.)?(useCallback|memo)$/.test(value.expression.getText()) && held(value.arguments[0]);
}

function madeInside(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node, owner: ts.Node | null) => {
    const name = ts.isFunctionDeclaration(node) ? node.name
      : ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && held(node.initializer) ? node.name : undefined;
    if (owner && name && /^[A-Z]/.test(name.text)) {
      const look = (inner: ts.Node) => {
        if ((ts.isJsxOpeningElement(inner) || ts.isJsxSelfClosingElement(inner)) && inner.tagName.getText() === name.text) {
          found.push(`${file}:${source.getLineAndCharacterOfPosition(inner.getStart()).line + 1} <${name.text}>`);
        }
        ts.forEachChild(inner, look);
      };
      look(owner);
    }
    ts.forEachChild(node, (child) => visit(child, isFunction(node) ? node : owner));
  };
  visit(source, null);
  return found;
}

describe('components made inside a component', () => {
  it('are found in each form', () => {
    const page = (made: string) => `export function Page({ n }: { n: number }) {\n  ${made}\n  return <View><Bar /></View>;\n}`;
    for (const made of ['function Bar() { return <Text>{n}</Text>; }', 'const Bar = () => <Text>{n}</Text>;', 'const Bar = React.useCallback(() => <Text>{n}</Text>, [n]);', 'const Bar = memo(function Bar() { return <Text>{n}</Text>; });']) {
      assert.deepEqual(madeInside('page.tsx', page(made)), ['page.tsx:3 <Bar>'], made);
    }
  });

  it('leaves alone what is called, and what is made outside', () => {
    assert.deepEqual(madeInside('page.tsx', 'export function Page() { const bar = () => <Text />; return <View>{bar()}</View>; }'), []);
    assert.deepEqual(madeInside('page.tsx', 'const Bar = () => <Text />; export function Page() { return <Bar />; }'), []);
  });

  it('are nowhere in the app', () => {
    const files = shippedScreens();
    assert.ok(files.length > 900, `only ${files.length} files were read`);
    assert.deepEqual(files.flatMap((file) => madeInside(file, readFileSync(path.join(ROOT, file), 'utf8'))), []);
  });
});
