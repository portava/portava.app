/** Reads the style sheets of a source and what a tag asks for in them, for tests about room and colour on a phone. */
import ts from 'typescript';
import { attribute, type Tag } from './appTree.ts';

export type Style = Record<string, string>;

export function sheetsOf(tree: ts.SourceFile): Map<string, Style> {
  const sheets = new Map<string, Style>();
  (function visit(n: ts.Node) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isCallExpression(n.initializer) || ts.isArrowFunction(n.initializer))) {
      let made: ts.Node | undefined = ts.isArrowFunction(n.initializer) ? n.initializer.body : n.initializer.arguments[0]; // `const makeStyles = (p) => StyleSheet.create({ … })`
      while (made && !ts.isObjectLiteralExpression(made)) made = ts.isArrowFunction(made) ? made.body : ts.isParenthesizedExpression(made) ? made.expression : ts.isCallExpression(made) ? made.arguments[0] : undefined;
      for (const p of made?.properties ?? []) {
        if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.initializer)) sheets.set(`${n.name.text}.${p.name.getText()}`, written(p.initializer));
      }
    }
    ts.forEachChild(n, visit);
  })(tree);
  return sheets;
}

export function written(o: ts.ObjectLiteralExpression): Style {
  const style: Style = {};
  for (const p of o.properties) if (ts.isPropertyAssignment(p)) style[p.name.getText()] = p.initializer.getText().replace(/['"]/g, '');
  return style;
}

/** What the tag asks for, every branch of a condition taken together. */
export function styleOf(n: Tag, sheets: Map<string, Style>, name = 'style'): Style {
  const style: Style = {}, given = attribute(n, name)?.initializer;
  if (given) (function visit(x: ts.Node) {
    if (ts.isConditionalExpression(x)) { visit(x.whenTrue); visit(x.whenFalse); return; }
    if (ts.isPropertyAccessExpression(x)) { Object.assign(style, sheets.get(x.getText())); return; }
    if (ts.isObjectLiteralExpression(x)) { Object.assign(style, written(x)); return; }
    ts.forEachChild(x, visit);
  })(given);
  return style;
}

/** The tag around this one, also when this one is drawn for each entry of a list, or by a function that is called on the spot. */
export function around(n: ts.Node): Tag | null {
  let p = n.parent;
  while (p && !ts.isJsxElement(p) && (!ts.isFunctionLike(p) || (ts.isArrowFunction(p) && ts.isCallExpression(ts.isParenthesizedExpression(p.parent) ? p.parent.parent : p.parent)))) p = p.parent;
  return p && ts.isJsxElement(p) ? p : null;
}
