// Guard the native switch call sites, including screens outside the reviewer's
// original sample. This is a source check only. Dynamic names, focus and actual
// activation also need mounted and device checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

function scan(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const switches = new Set<string>();
  const namespaces = new Set<string>();
  for (const item of tree.statements) {
    if (!ts.isImportDeclaration(item) || !ts.isStringLiteral(item.moduleSpecifier)) continue;
    const names = item.importClause?.namedBindings;
    // The shared switch that says when it is being saved is a native switch as well.
    if (/\/SavingSwitch(\.tsx)?$/.test(item.moduleSpecifier.text) && names && ts.isNamedImports(names)) for (const symbol of names.elements) switches.add(symbol.name.text);
    if (item.moduleSpecifier.text !== 'react-native') continue;
    if (names && ts.isNamedImports(names)) {
      for (const symbol of names.elements) if ((symbol.propertyName ?? symbol.name).text === 'Switch') switches.add(symbol.name.text);
    } else if (names) namespaces.add(names.name.text);
  }
  const failures: string[] = [];
  let checked = 0;
  function prop(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) {
    const attr = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(tree) === name);
    const init = attr?.initializer;
    return init && ts.isJsxExpression(init) ? init.expression : init;
  }
  function missing(value: ts.Node | undefined): boolean {
    if (!value || value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.FalseKeyword || value.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (ts.isStringLiteralLike(value)) return !value.text.trim();
    if (ts.isIdentifier(value)) return value.text === 'undefined';
    if (ts.isParenthesizedExpression(value)) return missing(value.expression);
    if (ts.isConditionalExpression(value)) return missing(value.whenTrue) || missing(value.whenFalse);
    return ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
  }
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      const native = switches.has(tag.getText(tree)) || (ts.isPropertyAccessExpression(tag) && tag.name.text === 'Switch' && namespaces.has(tag.expression.getText(tree)));
      const role = prop(node, 'accessibilityRole');
      const custom = role && ts.isStringLiteralLike(role) && role.text === 'switch';
      if (native || custom) {
        checked++;
        const at = file + ':' + (tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1);
        if (missing(prop(node, 'accessibilityLabel'))) failures.push(at + ' missing name');
        if (!native && !prop(node, 'accessibilityState')) failures.push(at + ' missing switch state');
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (!ts.isJsxElement(parent) || parent.openingElement === node) continue;
          const outer = parent.openingElement;
          if (outer.tagName.getText(tree) === 'Modal') break;
          if (['Pressable', 'TouchableOpacity', 'TouchableWithoutFeedback'].includes(outer.tagName.getText(tree))
            && prop(outer, 'accessible')?.kind !== ts.SyntaxKind.FalseKeyword) {
            failures.push(at + ' inside ' + outer.tagName.getText(tree));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return {checked, failures};
}

test('an unnamed or hidden switch cannot pass via an alias, comment, empty branch or false accessible name', () => {
  const result = scan('example.tsx', `
    import { Switch as Toggle } from 'react-native';
    import * as RN from 'react-native';
    import { SavingSwitch } from '../ui/SavingSwitch.tsx';
    const row = <><Toggle /* accessibilityLabel="Label" */ /><Toggle accessibilityLabel={on ? 'Yes' : ''} />
      <RN.Switch accessibilityLabel={false} /><Pressable><Toggle accessibilityLabel="A"/></Pressable>
      <Pressable accessible={false}><Toggle accessibilityLabel="B" /></Pressable><SavingSwitch busy={busy} /></>;
  `);
  assert.equal(result.checked, 6);
  assert.equal(result.failures.filter(x => x.endsWith('missing name')).length, 4);
  assert.equal(result.failures.filter(x => x.endsWith('inside Pressable')).length, 1);
});

test('native switches have their own names and are reachable separately from parent actions', t => {
  const failures: string[] = [];
  let checked = 0;
  function visit(dir: string) {
    for (const entry of readdirSync(dir, {withFileTypes:true})) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['__tests__','__mocks__','(rent-a-buddy)','rent-a-buddy','rab'].includes(entry.name)) visit(file);
      } else if (/\.[jt]sx$/.test(file) && !/\.(?:test|stories|web)\.[jt]sx$/.test(file)) {
        const source = readFileSync(file, 'utf8');
        if (!source.includes('Switch') && !source.includes('switch')) continue;
        const result = scan(file, source);
        checked += result.checked;
        failures.push(...result.failures);
      }
    }
  }
  visit('app'); visit('src');
  t.diagnostic('Inspected ' + checked + ' native and custom switch sites');
  assert.ok(checked > 0);
  assert.deepEqual(failures, []);
});
