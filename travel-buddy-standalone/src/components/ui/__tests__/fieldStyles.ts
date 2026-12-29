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

/** Every style object given to a field; `multi` picks the fields of several lines instead. */
export function fieldStyles(files: string[], root: string, multi = false): FieldStyle[] {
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
        }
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
