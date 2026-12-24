/**
 * The root Stack as app/_layout.tsx writes it: the options of all pages, and those of each registered page.
 *
 * Read from the source, because a component test cannot mount the root layout: it wires about 50 providers, native
 * tasks and telemetry. A value that is no literal is given as `{ expr }`, so a computed option is never guessed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript'; import { sourceInEnglish } from '../../src/i18n/testing/sourceInEnglish';

/** …/app/__tests__ → the standalone app root. */
export const APP_ROOT = join(__dirname, '..', '..');
const LAYOUT = join(APP_ROOT, 'app', '_layout.tsx');

export type Literal = string | number | boolean | { [key: string]: Literal };
export type Options = { [key: string]: Literal };

function literal(node: ts.Expression, sf: ts.SourceFile): Literal {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isObjectLiteralExpression(node)) {
    const out: Options = {};
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) out[prop.name.getText(sf)] = literal(prop.initializer, sf);
      else out[`<${ts.SyntaxKind[prop.kind]}>`] = { expr: prop.getText(sf) };
    }
    return out;
  }
  return { expr: node.getText(sf) };
}

export function rootStack(): { screenOptions: Options; screens: Map<string, Options> } {
  const sf = ts.createSourceFile(LAYOUT, sourceInEnglish(readFileSync(LAYOUT, 'utf8')), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const stacks: ts.JsxElement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === 'Stack') stacks.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (stacks.length !== 1) throw new Error(`app/_layout.tsx draws ${stacks.length} Stacks, not one`);

  const attribute = (attributes: ts.JsxAttributes, name: string): ts.Expression | undefined => {
    const init = attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === name)?.initializer;
    return init && ts.isJsxExpression(init) ? init.expression : init as ts.StringLiteral | undefined;
  };
  const options = (attributes: ts.JsxAttributes, name: string): Options => {
    const value = attribute(attributes, name);
    return value ? literal(value, sf) as Options : {};
  };
  const screens = new Map<string, Options>();
  for (const child of stacks[0]!.children) {
    if (!ts.isJsxSelfClosingElement(child) || child.tagName.getText(sf) !== 'Stack.Screen') continue;
    const name = (attribute(child.attributes, 'name') as ts.StringLiteral).text;
    if (!name || screens.has(name)) throw new Error(`Stack.Screen "${name}" is registered twice, or has no name`); // one of the two would silently lose
    screens.set(name, options(child.attributes, 'options'));
  }
  return { screenOptions: options(stacks[0]!.openingElement.attributes, 'screenOptions'), screens };
}
