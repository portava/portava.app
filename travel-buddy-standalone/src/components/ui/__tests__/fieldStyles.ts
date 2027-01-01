/**
 * Finds the styles that fields of one line are drawn with, also where the style sheet lives in another file.
 * Used by fieldTextHeight.test.ts.
 */
import ts from 'typescript';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export type FieldStyle = { file: string; line: number; name: string; node: ts.ObjectLiteralExpression; usedAt: string };
type Sheet = { variable: string; name: string; node: ts.ObjectLiteralExpression };
type Parsed = { source: ts.SourceFile; sheets: Sheet[]; imports: Map<string, string> };

const FIELD = /^(TextInput|DraftInput|SmartInput)$/;
const lineOf = (source: ts.SourceFile, node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

/** The line height a style ends up with: text sizes bring one along, `lineHeight: undefined` takes it away. */
export function lineHeightOf(style: ts.ObjectLiteralExpression): string | null {
  let height: string | null = null;
  for (const p of style.properties) {
    if (ts.isSpreadAssignment(p)) height = p.expression.getText().match(/\b(?:t|type|typography)\.\w+/)?.[0] ?? height;
    else if (ts.isPropertyAssignment(p) && p.name.getText() === 'lineHeight') height = p.initializer.getText() === 'undefined' ? null : p.initializer.getText();
  }
  return height;
}

export function parse(file: string, text: string): Parsed {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const sheets: Sheet[] = [];
  const imports = new Map<string, string>();
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && n.moduleSpecifier.text.startsWith('.')) {
      const base = join(dirname(file), n.moduleSpecifier.text);
      const found = [base, `${base}.ts`, `${base}.tsx`].find((p) => /\.tsx?$/.test(p) && existsSync(p));
      const names = n.importClause?.namedBindings;
      if (found && names && ts.isNamedImports(names)) for (const e of names.elements) imports.set(e.name.text, found);
    }
    if (ts.isCallExpression(n) && n.expression.getText() === 'StyleSheet.create' && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
      const variable = ts.isVariableDeclaration(n.parent) ? n.parent.name.getText() : '';
      for (const p of n.arguments[0].properties)
        if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.initializer)) sheets.push({ variable, name: p.name.getText(), node: p.initializer });
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return { source, sheets, imports };
}

/** The objects a style is made of, followed by name through constants and imports: `fieldBox`, `field.box`, `[a, on && b]`. The shared kits write theirs so. */
function objectsOf(file: string, node: ts.Node, read: (file: string) => Parsed, depth = 0): Array<{ file: string; name: string; node: ts.ObjectLiteralExpression }> {
  if (depth > 8) return [];
  const on = (n: ts.Node, f = file) => objectsOf(f, n, read, depth + 1);
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) || ts.isJsxExpression(node)) return node.expression ? on(node.expression) : [];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((e) => on(e));
  if (ts.isConditionalExpression(node)) return [...on(node.whenTrue), ...on(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return on(node.right);
  if (ts.isObjectLiteralExpression(node)) return [{ file, name: 'inline', node }];
  /** Where a constant is written, here or in the file it is imported from. */
  const written = (name: string, at = file): { file: string; value: ts.Expression } | null => {
    let value: ts.Expression | undefined;
    const { source, imports } = read(at);
    source.forEachChild((s) => { if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.name.getText() === name && d.initializer) value = d.initializer; });
    if (value) return { file: at, value };
    const from = imports.get(name);
    return from && from !== at ? written(name, from) : null;
  };
  if (ts.isIdentifier(node)) { const w = written(node.text); return w ? on(w.value, w.file).map((o) => ({ ...o, name: node.text })) : []; }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const w = written(node.expression.text); if (!w) return [];
    let sheet: ts.Node = w.value; while (ts.isAsExpression(sheet) || ts.isSatisfiesExpression(sheet)) sheet = sheet.expression;
    if (ts.isCallExpression(sheet) && sheet.expression.getText() === 'StyleSheet.create') sheet = sheet.arguments[0];
    const p = ts.isObjectLiteralExpression(sheet) ? sheet.properties.find((x) => x.name?.getText() === node.name.text) : undefined;
    const value = p && ts.isPropertyAssignment(p) ? { file: w.file, value: p.initializer } : p && ts.isShorthandPropertyAssignment(p) ? written(p.name.text, w.file) : null;
    return value ? on(value.value, value.file).map((o) => ({ ...o, name: node.name.text })) : [];
  }
  return [];
}

/** Every style object given to a field; `multi` picks the fields of several lines instead. `unread` receives the fields that have a style which was not found. */
export function fieldStyles(files: string[], root: string, multi = false, unread: string[] = []): FieldStyle[] {
  const cache = new Map<string, Parsed>();
  const read = (file: string) => cache.get(file) ?? (cache.set(file, parse(file, readFileSync(file, 'utf8'))), cache.get(file)!);
  const found: FieldStyle[] = [];
  for (const file of files) {
    if (!/\b(TextInput|DraftInput|SmartInput)\b/.test(readFileSync(file, 'utf8'))) continue;
    const { source, sheets, imports } = read(file);
    const take = (f: string, name: string, node: ts.ObjectLiteralExpression, at: ts.Node) =>
      found.push({ file: relative(root, f), line: lineOf(read(f).source, node), name, node, usedAt: `${relative(root, file)}:${lineOf(source, at)}` });
    const visit = (n: ts.Node): void => {
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && FIELD.test(n.tagName.getText())) {
        const attribute = (name: string) => n.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
        const several = attribute('multiline');
        const always = !!several && (!several.initializer || several.initializer.getText() === '{true}');
        const style = attribute('style')?.initializer;
        const before = found.length;
        if (style && always === multi) {
          const inside = (s: ts.Node): void => {
            if (ts.isPropertyAccessExpression(s) && ts.isIdentifier(s.expression)) {
              const [sheet, name] = [s.expression.text, s.name.text];
              const here = sheets.filter((x) => x.name === name && (x.variable === sheet || !x.variable));
              if (here.length) here.forEach((x) => take(file, name, x.node, n));
              else {
                const from = imports.get(sheet);
                // A sheet made by an imported function carries the name of the field's own variable: look in every import.
                for (const other of from ? [from] : new Set(imports.values()))
                  read(other).sheets.filter((x) => x.name === name && /input|search|field/i.test(name)).forEach((x) => take(other, name, x.node, n));
              }
            } else if (ts.isObjectLiteralExpression(s)) take(file, 'inline', s, n);
            ts.forEachChild(s, inside);
          };
          inside(style);
          if (found.length === before) for (const o of objectsOf(file, style, read)) take(o.file, o.name, o.node, n);
        }
        if (style && always === multi && found.length === before) unread.push(`${relative(root, file)}:${lineOf(source, n)}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  return found;
}

export const screens = (root: string) =>
  ['src', 'app'].flatMap((top) =>
    readdirSync(join(root, top), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tsx') && !f.includes('__tests__'))
      .map((f) => join(root, top, f)));
