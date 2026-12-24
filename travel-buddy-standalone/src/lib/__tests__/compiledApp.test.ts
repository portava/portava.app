/**
 * Shipped builds run through React Compiler (app.json, `reactCompiler`). Tests render the source as it
 * is written, so none of them sees what the compiler changes: inside a component or hook it keeps the
 * answer of a plain call until an argument of that call changes. Two things are then dead in the
 * finished app only:
 *
 *  1. The time, whether an account is still the current one, or what a module keeps, asked for while
 *     drawing (`Date.now()`, `timeAgo(x)`, `request.isCurrent()`, `reported.has(id)`). It is asked once,
 *     and that answer stays on the screen for as long as the screen is open.
 *  2. A value that stands only in the list of a useCallback or useMemo and not in its function. The
 *     compiler throws the list away, so a "Try again" counter no longer makes a new reader.
 *
 * What to do: 'use no memo' as the first statement of the component or hook, or hand the value to the
 * function and use it there. Not seen here: a ref that is read through a function handed in as a prop.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type * as Babel from '@babel/core';
import type { NodePath, types as T } from '@babel/core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fromApp = createRequire(path.join(ROOT, 'package.json'));
const { parseSync, transformSync, traverse, types: t } = fromApp('@babel/core') as typeof Babel; // imported, it cannot load its own lists here
const PRESET = fromApp.resolve('babel-preset-expo');
/** The compiler that Expo's own preset uses, so its version is the one of the shipped builds. */
const COMPILER = createRequire(PRESET).resolve('babel-plugin-react-compiler');

/** Compiled on purpose although the clock stands in their code. Each one says why the first answer is right. */
const FIRST_ANSWER_IS_RIGHT: Record<string, string> = {
  'app/(rent-a-buddy)/checkout.tsx RentABuddyCheckout': 'the clock only fills in for a date that cannot be read, and gives fromHHmm a day; TripDetail.compiled wants this form compiled',
  'app/(rent-a-buddy)/waitlist.tsx RentABuddyWaitlist': 'fromHHmm: only the hour and the minute of its answer are shown',
  'src/components/DatePickerField.tsx DatePickerField': 'where the picker starts while no date is chosen',
  'src/components/SaveButton.tsx SaveButtonForItem': 'the stored bookmark is only the first value of two states; effects follow it',
  'src/components/discovery/DiscoveryMapView.tsx DiscoveryMapView': 'portavaBaseMapStyle builds one style once and keeps it',
  'src/hooks/usePopularCities.ts usePopularCities': 'the stored cities are only the first value of a state; an effect reads them again',
};

/** What a module keeps and never changes while the app runs, or not for the same key. */
const SAME_FOR_EVER: Record<string, string> = {
  'src/features/map/time/timeMachine.ts dtfCache': 'one formatter for each time zone',
  'src/platform/input-assistance/paste/itineraryTimes.ts formatters': 'one formatter for each time zone',
  'src/i18n/core.ts activeCatalog': 'the language of this run: set before the app loads, and choosing another one restarts it',
  'src/i18n/core.ts activeLocale': 'as activeCatalog',
  'src/i18n/core.ts deviceTag': 'as activeCatalog',
  'src/i18n/format.ts clock24': 'the 12/24-hour setting, read once with the language',
  'src/i18n/format.ts weekStart': 'as clock24',
  'src/i18n/typedNumbers.ts signs': 'the decimal sign of a region, asked once for each',
  'src/i18n/typedNumbers.ts keypadSign': 'as clock24',
  'src/i18n/format.ts orders': 'the order of day and month of a region, asked once for each',
  'src/i18n/countries.ts codes': 'the code of every country name, made once',
  'src/i18n/errorText.ts englishOf': 'the English of every text of ours, made once for the language of this run',
};

const HOOK = /^use[A-Z]/;
type Found = { key: string; line: number; text: string };
type Fn = NodePath<T.Function>;
/** A top-level function: what it asks itself (null: nothing), and which functions it calls. */
interface Top { asks: string | null; calls: string[] }
interface Module { tops: Map<string, Top>; from: Map<string, [file: string, name: string]>; stars: string[]; changing: Set<string> }

const parse = (file: string, source: string) => parseSync(source, {
  filename: file, babelrc: false, configFile: false,
  parserOpts: { plugins: file.endsWith('x') ? ['jsx', 'typescript'] : ['typescript'] },
}) as T.File;

const calledName = (to: T.Node) => (t.isIdentifier(to) ? to.name : t.isMemberExpression(to) && t.isIdentifier(to.property) ? to.property.name : '');

/** `Date.now()`, `performance.now()`, `new Date()` or `….isCurrent()`, as text; null for anything else. */
function asksDirectly(node: T.Node): string | null {
  if (t.isNewExpression(node)) return t.isIdentifier(node.callee, { name: 'Date' }) && !node.arguments.length ? 'new Date()' : null;
  if (!t.isCallExpression(node) && !t.isOptionalCallExpression(node)) return null;
  const to = node.callee;
  if (!(t.isMemberExpression(to) || t.isOptionalMemberExpression(to)) || !t.isIdentifier(to.property)) return null;
  if (to.property.name === 'isCurrent') return '.isCurrent()';
  return to.property.name === 'now' && t.isIdentifier(to.object) && /^(Date|performance)$/.test(to.object.name) ? `${to.object.name}.now()` : null;
}

/** What the list of a useCallback or useMemo names and its function never uses. */
function onlyInList(node: T.Node): T.Node[] {
  if (!t.isCallExpression(node) || !/^use(Callback|Memo)$/.test(calledName(node.callee))) return [];
  const [fn, list] = node.arguments;
  if (!t.isFunction(fn) || !t.isArrayExpression(list)) return [];
  const names = (of: T.Node) => { const all = new Set<string>(); t.traverseFast(of, (one) => { if (t.isIdentifier(one) || t.isJSXIdentifier(one)) all.add(one.name); }); return [...all]; };
  const used = names(fn);
  return list.elements.filter((one): one is T.Expression => { const own = one ? names(one) : []; return own.length > 0 && !own.some((name) => used.includes(name)); });
}

/** The names of everything that this file puts something in or takes something out of. */
function filledIn(tree: T.File): Set<string> {
  const names = new Set<string>();
  t.traverseFast(tree, (node) => {
    const to = t.isCallExpression(node) || t.isOptionalCallExpression(node) ? node.callee : null;
    if (t.isMemberExpression(to) && t.isIdentifier(to.object) && /^(set|add|delete|clear)$/.test(calledName(to))) names.add(to.object.name);
  });
  return names;
}
const isStore = (value: T.Node | null | undefined) => t.isNewExpression(value) && /^(Map|Set)$/.test(calledName(value.callee));

function ownName(fn: Fn): string | null {
  const id = fn.isFunctionDeclaration() ? fn.node.id : fn.parentPath?.isVariableDeclarator() ? fn.parentPath.node.id : null;
  return t.isIdentifier(id) ? id.name : null;
}

class Sources {
  private readonly modules = new Map<string, Module | null>();
  private readonly answers = new Map<string, string | null>();
  /** The stores of SAME_FOR_EVER that were met. */
  readonly same = new Set<string>();
  constructor(private readonly read: (file: string) => string | null) {}

  private isSame(file: string, name: string): boolean {
    const key = `${file} ${name}`;
    if (key in SAME_FOR_EVER) this.same.add(key);
    return key in SAME_FOR_EVER;
  }

  private resolve(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null;
    const base = path.posix.join(path.posix.dirname(from), spec);
    return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((end) => base + end).find((file) => /\.tsx?$/.test(file) && this.module(file)) ?? null;
  }

  private module(file: string): Module | null {
    if (this.modules.has(file)) return this.modules.get(file)!;
    const source = this.read(file);
    if (source === null) { this.modules.set(file, null); return null; }
    const found: Module = { tops: new Map(), from: new Map(), stars: [], changing: new Set() };
    this.modules.set(file, found);
    const bodies: [string, T.Node][] = [], { changing } = found, tree = parse(file, source), filled = filledIn(tree);
    for (const item of tree.program.body) {
      if (t.isExportAllDeclaration(item)) { found.stars.push(item.source.value); continue; }
      if (t.isImportDeclaration(item)) {
        for (const one of item.specifiers) if (!t.isImportNamespaceSpecifier(one)) {
          found.from.set(one.local.name, [item.source.value, t.isImportDefaultSpecifier(one) ? 'default' : t.isIdentifier(one.imported) ? one.imported.name : one.imported.value]);
        }
        continue;
      }
      if (t.isExportNamedDeclaration(item) && item.source) {
        for (const one of item.specifiers) if (t.isExportSpecifier(one)) found.from.set(t.isIdentifier(one.exported) ? one.exported.name : one.exported.value, [item.source.value, one.local.name]);
        continue;
      }
      const own = (t.isExportNamedDeclaration(item) || t.isExportDefaultDeclaration(item)) && item.declaration ? item.declaration : item;
      if (t.isFunctionDeclaration(own)) { if (own.id) bodies.push([own.id.name, own]); if (t.isExportDefaultDeclaration(item)) bodies.push(['default', own]); }
      if (t.isVariableDeclaration(own)) for (const one of own.declarations) if (t.isIdentifier(one.id)) {
        if (t.isFunction(one.init)) bodies.push([one.id.name, one.init]); else if ((own.kind === 'let' || (isStore(one.init) && filled.has(one.id.name))) && !this.isSame(file, one.id.name)) changing.add(one.id.name);
      }
    }
    for (const [name, body] of bodies) {
      let asks: string | null = null; const calls = new Set<string>();
      t.traverseFast(body, (node) => {
        asks ??= asksDirectly(node);
        if (t.isCallExpression(node) && t.isIdentifier(node.callee)) calls.add(node.callee.name);
        else if (t.isIdentifier(node) && changing.has(node.name)) asks ??= `the changing value ${node.name}`;
      });
      found.tops.set(name, { asks, calls: [...calls] });
    }
    return found;
  }

  /** Why the answer of this function can change although its arguments do not; null when nothing says so. */
  asks(file: string, name: string): string | null {
    const key = `${file}#${name}`;
    if (this.answers.has(key)) return this.answers.get(key)!;
    this.answers.set(key, null); // a function that calls itself
    const here = this.module(file), top = here?.tops.get(name);
    let why = top?.asks ?? null;
    if (here && !top) {
      const [spec, other] = here.from.get(name) ?? [null, name];
      for (const one of spec === null ? here.stars : [spec]) { const next = this.resolve(file, one); if (next) why ??= this.asks(next, other); }
    }
    for (const call of top?.calls ?? []) { if (why) break; const inner = this.asks(file, call); if (inner) why = `${call} > ${inner}`; }
    this.answers.set(key, why);
    return why;
  }

  /** Everything in this file that is dead in the finished app. */
  check(file: string): { asked: Found[]; listed: Found[] } {
    const source = this.read(file)!, asked: Found[] = [], listed: Found[] = [];
    if (!/\buse[A-Z]\w*\s*[(<]|<[A-Z]/.test(source)) return { asked, listed };
    const why = (node: T.Node): string | null => {
      const name = t.isCallExpression(node) && t.isIdentifier(node.callee) && !HOOK.test(node.callee.name) ? node.callee.name : null;
      const inner = name === null ? null : this.asks(file, name);
      return asksDirectly(node) ?? (inner && `${name} > ${inner}`);
    };
    const tree = parse(file, source), changing = this.module(file)!.changing;
    let any = changing.size > 0;
    t.traverseFast(tree, (node) => { any ||= why(node) !== null || onlyInList(node).length > 0; });
    if (!any) return { asked, listed };
    const calls: [NodePath, string][] = [], lists: [NodePath, string][] = [];
    const ask = (at: NodePath) => {
      const said = why(at.node), name = t.isCallExpression(at.node) && t.isIdentifier(at.node.callee) ? at.node.callee.name : null;
      const hidden = name !== null && at.scope.getBinding(name)?.scope !== at.scope.getProgramParent(); // a local function of the same name
      if (said && !hidden) calls.push([at, said]);
      for (const one of onlyInList(at.node)) lists.push([at, source.slice(one.start!, one.end!)]);
    };
    const read = (at: NodePath<T.Identifier>) => {
      if (changing.has(at.node.name) && at.isReferencedIdentifier() && at.scope.getBinding(at.node.name)?.scope === at.scope.getProgramParent()) calls.push([at, `the changing value ${at.node.name}`]);
    };
    traverse(tree, { NewExpression: ask, OptionalCallExpression: ask, CallExpression: ask, Identifier: read });

    /** `useState(Date.now)` and `useRef(…)` want the first answer. */
    const first = (at: NodePath) => !!at.findParent((up) => up.isCallExpression() && /^use(State|Ref|Reducer)$/.test(calledName(up.node.callee)));
    const runsAtOnce = (value: NodePath): boolean => {
      const call = value.parentPath;
      return !!call?.isCallExpression() && (call.node.callee === value.node
        || t.isMemberExpression(call.node.callee) && /^(map|filter|some|every|find|findIndex|reduce|flatMap|sort|forEach)$/.test(calledName(call.node.callee)));
    };
    /** The function that `is` names and that runs this code while it draws; null for a handler, an effect or a kept function. */
    const drawing = (at: NodePath, is: (fn: Fn) => string | null, seen: Set<T.Node> = new Set()): string | null => {
      const fn = at.getFunctionParent();
      if (!fn || seen.has(fn.node)) return null;
      seen.add(fn.node);
      const name = is(fn);
      if (name !== null) return name;
      if (runsAtOnce(fn)) return drawing(fn, is, seen);
      const own = ownName(fn);
      if (own === null || HOOK.test(own)) return null; // a hook runs by itself every time, and is judged by itself
      for (const use of (fn.parentPath ?? fn).scope.getBinding(own)?.referencePaths ?? []) if (runsAtOnce(use) && !first(use)) { const by = drawing(use, is, seen); if (by) return by; }
      return null;
    };
    const drawn = calls.filter(([at]) => !first(at) && drawing(at, (fn) => (!fn.getFunctionParent() || /^([A-Z]|use[A-Z])/.test(ownName(fn) ?? '') ? 'maybe' : null)));
    if (!drawn.length && !lists.length) return { asked, listed };

    const compiled = new Map<string, string>();
    transformSync(source, {
      filename: path.join(ROOT, file), babelrc: false, configFile: false, ast: false, code: false,
      parserOpts: { plugins: ['jsx', 'typescript'] },
      plugins: [[COMPILER, { target: '19', logger: { logEvent: (_: unknown, event: { kind: string; fnName?: string | null; fnLoc?: T.SourceLocation }) => {
        if (event.kind === 'CompileSuccess' && event.fnLoc) compiled.set(`${event.fnLoc.start.line}:${event.fnLoc.start.column}`, event.fnName ?? '?');
      } } }]],
    });
    const isCompiled = (fn: Fn) => compiled.get(`${fn.node.loc!.start.line}:${fn.node.loc!.start.column}`) ?? null;
    const place = (at: NodePath, by: string, text: string) => ({ key: `${file} ${by}`, line: at.node.loc!.start.line, text });
    for (const [at, said] of drawn) { const by = drawing(at, isCompiled); if (by !== null) asked.push(place(at, by, said)); }
    for (const [at, value] of lists) { const fn = at.getFunctionParent(), by = fn && isCompiled(fn); if (by) listed.push(place(at, by, value)); }
    return { asked, listed };
  }
}

function shippedFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const one = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!/^(node_modules|__tests__|__mocks__|__fixtures__)$/.test(entry.name)) walk(one); }
      else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)) files.push(one);
    }
  };
  walk('app'); walk('src');
  return files;
}
const said = (found: Found[]) => found.map((one) => `${one.key}:${one.line} ${one.text}`);

describe('what React Compiler would freeze', () => {
  const sample = (file: string, files: Record<string, string>) => new Sources((name) => files[name] ?? null).check(file);
  const CLOCK = "export const ago = (at: number) => `${Date.now() - at} ms`;";

  it('finds the time and the account asked for while drawing, also through other files and local helpers', () => {
    const page = `
      import { label } from './label.ts';
      export function Row({ at, items, request }: { at: number; items: number[]; request: { isCurrent(): boolean } }) {
        const line = (one: number) => <Text key={one}>{label(one)}</Text>;
        const open = Date.now() < at;
        return <View visible={request.isCurrent()}>{label(at)}{items.map(line)}{String(open)}</View>;
      }`;
    const files = { 'src/row.tsx': page, 'src/label.ts': "import { ago } from './ago.ts';\nexport function label(at: number) { return ago(at); }", 'src/ago.ts': CLOCK };
    assert.deepEqual(said(sample('src/row.tsx', files).asked).map((one) => one.replace('src/row.tsx Row:', '')).sort(),
      ['4 label > ago > Date.now()', '5 Date.now()', '6 .isCurrent()', '6 label > ago > Date.now()']);
    const left = page.replace('        const line', "        'use no memo'; const line");
    assert.deepEqual(sample('src/row.tsx', { ...files, 'src/row.tsx': left }).asked, []);
  });

  it('finds what a module keeps, and leaves a table that never changes and a first value alone', () => {
    const page = (more: string) => `
      const NAMES = new Map([['a', 'Ada']]), reported = new Set<string>(); let last = '';
      const count = () => reported.size;
      export function Sheet({ id }: { id: string }) {
        const done = reported.has(id); const [first] = useState(count()); const [again] = useState(() => reported.has(id));
        return <Button disabled={done} title={NAMES.get(id)} hint={last} onPress={() => { ${more} }}>{first}{again}</Button>;
      }`;
    const found = (more: string) => said(sample('src/sheet.tsx', { 'src/sheet.tsx': page(more) }).asked).map((one) => one.replace('src/sheet.tsx Sheet:', ''));
    assert.deepEqual(found('reported.add(id);').sort(), ['5 the changing value reported', '6 the changing value last']);
    assert.deepEqual(found('last = id;'), ['6 the changing value last']);
  });

  it('leaves the time in a handler, an effect or a first value alone', () => {
    const page = `
      import { ago } from './ago.ts';
      export function Row({ at, tell }: { at: number; tell: (text: string) => void }) {
        const [first] = useState(() => Date.now()); const kept = useRef(new Date());
        useEffect(() => { tell(ago(at)); }, [at, tell]);
        return <Pressable onPress={() => tell(ago(at))}>{first}<Child kept={kept} /></Pressable>;
      }`;
    assert.deepEqual(sample('src/row.tsx', { 'src/row.tsx': page, 'src/ago.ts': CLOCK }).asked, []);
  });

  it('finds a value that stands only in a list', () => {
    const page = (inside: string) => `
      export function Page({ id }: { id: string }) {
        const [attempt, setAttempt] = useState(0);
        const read = useCallback(() => load(id${inside}), [id, attempt]);
        return <Reader read={read} onRetry={() => setAttempt((n) => n + 1)} />;
      }`;
    assert.deepEqual(said(sample('src/page.tsx', { 'src/page.tsx': page('') }).listed), ['src/page.tsx Page:4 attempt']);
    assert.deepEqual(sample('src/page.tsx', { 'src/page.tsx': page(', attempt') }).listed, []);
  });

  it('nothing in the app is frozen by it', () => {
    const files = shippedFiles();
    assert.ok(files.length > 2000, `only ${files.length} files were read`);
    const sources = new Sources((file) => (existsSync(path.join(ROOT, file)) ? readFileSync(path.join(ROOT, file), 'utf8') : null));
    const all = files.map((file) => sources.check(file));
    const asked = all.flatMap((one) => one.asked);
    assert.deepEqual(said(asked.filter((one) => !(one.key in FIRST_ANSWER_IS_RIGHT))), []);
    assert.deepEqual(said(all.flatMap((one) => one.listed)), []);
    const unused = [...Object.keys(FIRST_ANSWER_IS_RIGHT).filter((key) => !asked.some((one) => one.key === key)), ...Object.keys(SAME_FOR_EVER).filter((key) => !sources.same.has(key))];
    assert.deepEqual(unused, [], 'these no longer need an exception');
  });
});
