/**
 * Reads the sources of the app and follows a tag or a name to where it is written, for tests that ask what is drawn
 * together. Not seen: something handed over in a prop other than `children`, or returned by a hook.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const LIST = /^(ScrollView|FlatList|SectionList|VirtualizedList|FlashList|KeyboardAwareScrollView|DraggableFlatList)$/;

export type Tag = ts.JsxElement | ts.JsxSelfClosingElement;
export interface Source { file: string; tree: ts.SourceFile; imports: Map<string, { from: string | null; name: string }>; exports: Map<string, { from: string; name: string } | ts.Node>; stars: string[]; made: Map<string, Array<{ node: ts.Node; scope: ts.Node }>> }
/** Something written in the app: a component, a function that draws, an element kept in a variable. */
export interface Made { source: Source; node: ts.Node }
/** `lists`: for each scrolling container behind a tag, the tags on the way to it, any of which may carry a property for it. */
export interface Kind { field?: true; lists?: Tag[][]; made?: Made }

export const isTag = (n: ts.Node): n is Tag => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);
const opening = (n: Tag) => (ts.isJsxElement(n) ? n.openingElement : n);
export const tagName = (n: Tag) => opening(n).tagName.getText();
export const lastName = (n: Tag) => tagName(n).split('.').pop()!;
export const attribute = (n: Tag, name: string) => opening(n).attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
export function functionAround(n: ts.Node): ts.Node | undefined { let p = n.parent; while (p && !ts.isFunctionLike(p)) p = p.parent; return p; }
export function upwards(n: ts.Node): ts.Node[] { const path: ts.Node[] = []; for (let p: ts.Node | undefined = n; p; p = p.parent) path.push(p); return path; }
export const place = (source: Source, n: ts.Node) => `${source.file}:${source.tree.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
/** Every scrolling container behind this tag has a property, on the tag itself or on the way. */
export const everyList = (kind: Kind, has: (n: Tag) => boolean) => kind.lists!.every(way => way.some(has));

/** The components behind a name of their own: `createAnimatedComponent(Pressable)`, `last ? DraftDismiss : Pressable`. */
export function standsFor(made: Made | string | null): string[] {
  if (!made || typeof made === 'string') return [];
  const { node } = made;
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].map(n => n.getText().split('.').pop()!);
  const animated = ts.isCallExpression(node) ? /createAnimatedComponent\(\s*(?:\w+\.)?(\w+)/.exec(node.getText()) : null;
  return animated ? [animated[1]!] : [];
}

export function appSources(): Map<string, string> {
  const sources = new Map<string, string>();
  (function collect(dir: string) {
    for (const e of readdirSync(join(APP_ROOT, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (dir ? !/^__(tests|mocks|fixtures)__$/.test(e.name) : /^(app|src)$/.test(e.name)) collect(path); }
      else if (dir && /\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name)) sources.set(path, readFileSync(join(APP_ROOT, path), 'utf8'));
    }
  })('');
  assert.ok(sources.size > 1000, 'the sources of the app were not found');
  return sources;
}

export function readApp(sources: Map<string, string>) {
  const read = new Map<string, Source>();
  const find = (path: string) => ['', '.tsx', '.ts', '/index.tsx', '/index.ts'].map(end => path + end).find(p => sources.has(p)) ?? null;
  function load(file: string): Source {
    const known = read.get(file); if (known) return known;
    const tree = ts.createSourceFile(file, sources.get(file)!, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const s: Source = { file, tree, imports: new Map(), exports: new Map(), stars: [], made: new Map() };
    read.set(file, s);
    const target = (spec: ts.Expression) => { const t = (spec as ts.StringLiteral).text; return t.startsWith('.') ? find(join(dirname(file), t)) : t.startsWith('@/') ? find(t.slice(2)) : null; };
    for (const n of tree.statements) {
      if (ts.isImportDeclaration(n) && n.importClause) {
        const from = target(n.moduleSpecifier), named = n.importClause.namedBindings;
        if (n.importClause.name) s.imports.set(n.importClause.name.text, { from, name: 'default' });
        if (named && ts.isNamedImports(named)) for (const e of named.elements) s.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
      } else if (ts.isExportDeclaration(n)) {
        const from = n.moduleSpecifier ? target(n.moduleSpecifier) : file;
        if (from && n.exportClause && ts.isNamedExports(n.exportClause)) for (const e of n.exportClause.elements) s.exports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
        else if (from && !n.exportClause) s.stars.push(from);
      } else if (ts.isExportAssignment(n)) s.exports.set('default', n.expression);
      else if (ts.isFunctionDeclaration(n) && n.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) s.exports.set('default', n);
    }
    const keep = (name: string, node: ts.Node, at: ts.Node) => { const all = s.made.get(name) ?? []; all.push({ node, scope: functionAround(at) ?? tree }); s.made.set(name, all); };
    (function visit(n: ts.Node) {
      if (ts.isFunctionDeclaration(n) && n.name) keep(n.name.text, n, n);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) keep(n.name.text, n.initializer, n);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && !n.initializer && /ReactNode|Element/.test(n.type?.getText() ?? '')) keep(n.name.text, ts.factory.createArrayLiteralExpression(setLater(n.name.text, functionAround(n) ?? tree)), n);
      ts.forEachChild(n, visit);
    })(tree);
    return s;
  }
  /** `let body; … body = <List />;`: everything the name is set to. */
  function setLater(name: string, scope: ts.Node): ts.Expression[] {
    const all: ts.Expression[] = [];
    (function visit(n: ts.Node) {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === name) all.push(n.right);
      ts.forEachChild(n, visit);
    })(scope);
    return all;
  }
  /** `React.memo(Card)`, `forwardRef(Card)`: the component that is written under its own name. */
  function unwrapped(source: Source, node: ts.Node): Made | string | null {
    const own = ts.isCallExpression(node) && /^(React\.)?(memo|forwardRef)$/.test(node.expression.getText()) ? node.arguments[0] : undefined;
    return own && ts.isIdentifier(own) ? look(source, own.text, source.tree) ?? { source, node } : { source, node };
  }
  /** What a name stands for at this place: a definition of the app, or the name a package exports. */
  function look(source: Source, name: string, at: ts.Node): Made | string | null {
    for (const scope of upwards(at)) { const own = source.made.get(name)?.find(d => d.scope === scope); if (own) return unwrapped(source, own.node); }
    const i = source.imports.get(name); if (!i) return null;
    return i.from ? exported(i.from, i.name) : i.name === 'default' ? name : i.name;
  }
  function exported(file: string, name: string): Made | string | null {
    const source = load(file), e = source.exports.get(name);
    if (e && 'kind' in e) return ts.isIdentifier(e) ? look(source, e.text, source.tree) : unwrapped(source, e);
    if (e) return e.from === file ? look(source, e.name, source.tree) : exported(e.from, e.name);
    if (source.made.has(name)) return look(source, name, source.tree);
    for (const from of source.stars) { const hit = exported(from, name); if (hit) return hit; }
    return null;
  }

  function kindOf(source: Source, n: Tag): Kind {
    const plain = (name: string): Kind => (name === 'TextInput' ? { field: true } : LIST.test(name) ? { lists: [[n]] } : {});
    const name = tagName(n);
    if (name.includes('.')) return plain(lastName(n));
    if (name === 'AppHeader' && !/search/.test(attribute(n, 'variant')?.getText() ?? '')) return {}; // only this variant has a text field
    const made = look(source, name, n);
    if (!made || typeof made === 'string') return made ? plain(made) : {};
    const animated = ts.isCallExpression(made.node) && /createAnimatedComponent\(\s*(?:\w+\.)?(\w+)/.exec(made.node.getText());
    if (animated) return plain(animated[1]!);
    const lists = listsOfChildren(made);
    return lists.length ? { made, lists: lists.map(way => [n, ...way]) } : { made };
  }
  const wrappers = new Map<ts.Node, Tag[][]>();
  /** A component that puts its children or its props into lists of its own: the ways to them. */
  function listsOfChildren(made: Made): Tag[][] {
    const known = wrappers.get(made.node); if (known) return known;
    const ways: Tag[][] = [], passedOn = new Set<string>(); // `props`, or `...rest` under any name
    wrappers.set(made.node, ways);
    (function visit(n: ts.Node) {
      if ((ts.isParameter(n) || ts.isBindingElement(n) && n.dotDotDotToken) && ts.isIdentifier(n.name)) passedOn.add(n.name.text);
      if (isTag(n) && (/\{\s*(props\.)?children\s*\}/.test(n.getText()) || opening(n).attributes.properties.some(a => ts.isJsxSpreadAttribute(a) && (passedOn.has(a.expression.getText()) || /props$/i.test(a.expression.getText()))))) ways.push(...kindOf(made.source, n).lists ?? []);
      ts.forEachChild(n, visit);
    })(made.node);
    return ways;
  }
  const jsx = new Map<ts.Node, boolean>();
  function draws(node: ts.Node): boolean {
    const known = jsx.get(node); if (known !== undefined) return known;
    const hit = isTag(node) || ts.isJsxFragment(node) || !!ts.forEachChild(node, draws);
    jsx.set(node, hit); return hit;
  }
  /** `{row}`, `renderRow()`, `renderItem={renderRow}`: something drawn here that is written elsewhere. */
  function drawnByName(source: Source, n: ts.Node): Made | null {
    if (!ts.isIdentifier(n)) return null;
    const p = n.parent;
    const used = ts.isJsxExpression(p) || ts.isCallExpression(p) && p.expression === n || ts.isConditionalExpression(p) && p.condition !== n || ts.isBinaryExpression(p) && p.right === n;
    if (!used) return null;
    const attr = upwards(n).find(x => ts.isJsxAttribute(x) || isTag(x) || ts.isFunctionLike(x));
    if (attr && ts.isJsxAttribute(attr) && !/^(render|List|Item|header|footer|children)/i.test(attr.name.getText())) return null;
    const made = look(source, n.text, n);
    return made && typeof made !== 'string' && draws(made.node) && !upwards(n).includes(made.node) ? made : null;
  }
  return { load, look, exported, kindOf, draws, drawnByName, resolve: (file: string, spec: string) => (spec.startsWith('.') ? find(join(dirname(file), spec)) : spec.startsWith('@/') ? find(spec.slice(2)) : null) };
}
