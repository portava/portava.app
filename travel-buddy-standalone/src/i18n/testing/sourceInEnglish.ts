/**
 * For tests that read source code and look for the words it shows. The words moved to the language files, so
 * `>{tr('chat.delete')}<` is given back to the test as `>Delete for everyone<`: the test still pins which text
 * stands in which place, and fails when either changes. `&apos;` comes back as a plain apostrophe; compare with
 * plainApostrophes(needle). Not part of the app: no app file may import it.
 */
import ts from 'typescript';
import { en } from '../catalogs/en/index.ts';

type Entry = string | { one?: string; other: string };

function entryOf(key: string): Entry {
  const [ns, name] = key.split('.');
  const entry = (en as unknown as Record<string, Record<string, Entry> | undefined>)[ns]?.[name];
  if (entry === undefined) throw new Error(`${key} is not in the English language file`);
  return entry;
}

/** The English text with its values put back as `${code}`. */
function filled(text: string, params: Map<string, string>, value: (code: string) => string): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const code = params.get(name);
    return code === undefined ? whole : value(code);
  });
}

const singleQuoted = (text: string) =>
  text.includes("'") && !text.includes('"') ? JSON.stringify(text) : `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

export const plainApostrophes = (source: string): string => source.replace(/&apos;/g, "'");

export function sourceInEnglish(source: string): string {
  if (!/\b(trx?|trText)\(/.test(source)) return source;
  const file = ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const render = (node: ts.Node): string => {
    const start = node.getStart(file);
    const edits: { start: number; end: number; text: string }[] = [];
    const visit = (at: ts.Node) => {
      if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && /^(tr|trx|trText)$/.test(at.expression.text)
        && at.arguments[0] && ts.isStringLiteralLike(at.arguments[0])) {
        const parent = at.parent;
        const inJsx = ts.isJsxExpression(parent);
        const range = inJsx ? parent : at;
        edits.push({ start: range.getStart(file) - start, end: range.getEnd() - start, text: written(at, inJsx ? (ts.isJsxAttribute(parent.parent) ? 'attribute' : 'child') : 'code') });
        return;
      }
      ts.forEachChild(at, visit);
    };
    visit(node);
    return edits.reverse().reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source.slice(start, node.getEnd()));
  };
  const written = (call: ts.CallExpression, place: 'attribute' | 'child' | 'code'): string => {
    const entry = entryOf((call.arguments[0] as ts.StringLiteral).text);
    const params = new Map<string, string>();
    const object = call.arguments[1];
    if (object && ts.isObjectLiteralExpression(object)) {
      for (const property of object.properties) {
        if (ts.isShorthandPropertyAssignment(property)) params.set(property.name.text, property.name.text);
        // `?? ''` was added with tr(): a missing value shows nothing there, as an empty JSX child did.
        else if (ts.isPropertyAssignment(property)) params.set(property.name.getText(file), render(property.initializer).replace(/ \?\? ''$/, ''));
      }
    }
    const one = (text: string) => {
      if (place === 'child') return filled(text, params, (code) => (code.startsWith('<') ? code : `{${code}}`));
      if (params.size > 0) return `\`${filled(text, params, (code) => `\${${code}}`)}\``;
      return place === 'code' ? singleQuoted(text) : text.includes('\n') ? `{${singleQuoted(text)}}` : JSON.stringify(text);
    };
    if (typeof entry === 'string') return place === 'attribute' && params.size > 0 ? `{${one(entry)}}` : one(entry);
    const branch = (text: string) => (/\{\w+\}/.test(text) ? `\`${filled(text, params, (code) => `\${${code}}`)}\`` : singleQuoted(text));
    const choice = `${params.get('count')} === 1 ? ${branch(entry.one ?? entry.other)} : ${branch(entry.other)}`;
    return place === 'code' ? choice : `{${choice}}`;
  };
  return source.slice(0, file.getStart(file)) + render(file);
}
