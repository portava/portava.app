/**
 * For tests that read source code and look for the words it shows. The words moved to the language files, so
 * `>{tr('chat.delete')}<` is given back to the test as `>Delete for everyone<`: the test still pins which text
 * stands in which place, and fails when either changes. `&apos;` comes back as a plain apostrophe; compare with
 * plainApostrophes(needle). Every line keeps its number. Not part of the app: no app file may import it.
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

/** The English text of a key, for a test that finds the key in a table: `tr(LABEL[kind])`. */
export function englishOf(key: string): string {
  const entry = entryOf(key);
  return typeof entry === 'string' ? entry : entry.other;
}

/** `text` with as many line breaks as `before` had, so that everything below it stays where it is. */
function onItsLines(text: string, before: string): string {
  const breaks = (s: string) => s.split('\n').length - 1, one = breaks(text) > breaks(before) ? text.replace(/\s*\n\s*/g, ' ') : text;
  return one + '\n'.repeat(breaks(before) - breaks(one));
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

/** `'a.b'`, or `open ? 'a.b' : 'a.c'`: the keys are written on the spot. */
const keysAreHere = (key: ts.Expression | undefined): key is ts.Expression =>
  !!key && (ts.isStringLiteralLike(key) || (ts.isConditionalExpression(key) && keysAreHere(key.whenTrue) && keysAreHere(key.whenFalse)));

export function sourceInEnglish(source: string): string {
  if (!/\b(trx?|trText)\(/.test(source)) return source;
  const file = ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const render = (node: ts.Node): string => {
    const start = node.getStart(file);
    const edits: { start: number; end: number; text: string }[] = [];
    const visit = (at: ts.Node) => {
      if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && /^(tr|trx|trText)$/.test(at.expression.text)
        && keysAreHere(at.arguments[0])) {
        const parent = at.parent;
        const inJsx = ts.isJsxExpression(parent);
        const range = inJsx ? parent : at;
        const text = written(at, at.arguments[0], inJsx ? (ts.isJsxAttribute(parent.parent) ? 'attribute' : 'child') : 'code');
        edits.push({ start: range.getStart(file) - start, end: range.getEnd() - start, text: onItsLines(text, source.slice(range.getStart(file), range.getEnd())) });
        return;
      }
      ts.forEachChild(at, visit);
    };
    visit(node);
    return edits.reverse().reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source.slice(start, node.getEnd()));
  };
  const written = (call: ts.CallExpression, key: ts.Expression, place: 'attribute' | 'child' | 'code'): string => {
    if (ts.isConditionalExpression(key)) {
      const choice = `${render(key.condition)} ? ${written(call, key.whenTrue, 'code')} : ${written(call, key.whenFalse, 'code')}`;
      return place === 'code' ? `(${choice})` : `{${choice}}`;
    }
    const entry = entryOf((key as ts.StringLiteral).text);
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
      if (place === 'child' && !text.includes('\n')) return filled(text, params, (code) => (code.startsWith('<') ? code : `{${code}}`));
      if (params.size > 0) { const whole = `\`${filled(text.replace(/\n/g, '\\n'), params, (code) => `\${${code}}`)}\``; return place === 'child' ? `{${whole}}` : whole; }
      return place === 'code' ? singleQuoted(text) : /["\n]/.test(text) ? `{${singleQuoted(text)}}` : JSON.stringify(text);
    };
    if (typeof entry === 'string') return place === 'attribute' && params.size > 0 ? `{${one(entry)}}` : one(entry);
    const branch = (text: string) => (/\{\w+\}/.test(text) ? `\`${filled(text, params, (code) => `\${${code}}`)}\`` : singleQuoted(text));
    const choice = `${params.get('count')} === 1 ? ${branch(entry.one ?? entry.other)} : ${branch(entry.other)}`;
    return place === 'code' ? choice : `{${choice}}`;
  };
  return source.slice(0, file.getStart(file)) + render(file);
}
