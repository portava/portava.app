/**
 * Follows a text back from where a person reads it to where it was written: through variables, state, props, results of
 * functions and services. For tests that ask what a page can say.
 */
import ts from 'typescript';
import { isTag, place, readApp, tagName, upwards, type Source, type Tag } from './appTree.ts'; import { englishOf } from '../../../i18n/testing/sourceInEnglish.ts';

type Path = readonly string[];
/** The call through which a function was entered, so that its parameters are what this call handed over. `each`: the list it is called for, `names.map(isolate)`. */
interface Entered { fn: ts.Node; args: readonly ts.Node[]; each?: ts.Node; before: Entered | null }
/** Where the way back ends. `caught`: an error somebody threw; `outside`: an answer of the server or of a library. */
export interface End { kind: 'caught' | 'outside' | 'written' | 'function' | 'setter' | 'open'; node: ts.Node; path: Path; /** On the way it stood under the name of an error. */ failure?: true; /** The English text, when `node` is only its key. */ said?: string; /** It is only a part of a longer text. */ part?: true; /** The properties of an answer or an error that were read on the way. */ met?: readonly ts.Node[] }

const strip = (n: ts.Node): ts.Node => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n) || ts.isAwaitExpression(n) ? strip(n.expression) : n);
const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);
const OF_TEXT = /^(trim|trimStart|trimEnd|slice|substring|substr|replace|replaceAll|toUpperCase|toLowerCase|toString|concat|normalize|padEnd|padStart|toLocaleUpperCase|toLocaleLowerCase)$/;
const OF_LIST = /^(filter|slice|concat|reverse|sort|flat)$/;
/** The helpers of the languages. Some hand on a text they are given; a word written there ('in_review') is a code that they turn into one. The others show a date or a number. */
const OF_LANGUAGE = /^src\/i18n\/(core|codes|countries|format|typedNumbers)\.ts$/, HANDS_ON = /^(isolate|ltrText|withoutMarks|inOrder|codeText|codeLabel|countryName|placeWithCountry|latinDigits|asTyped|formatList|formatLeft|joinDateTime)$/;
const FAILURE = /^(e|err|msg|code|detail|details|hint|statusText)$|error|message|reason|notice|failure|refus|problem/i;
const failed = (name: string, ends: End[]): End[] => (FAILURE.test(name) ? ends.map(e => (e.failure ? e : { ...e, failure: true })) : ends);
/** `answer.state === 'refused' ? answer.detail : …` reads the `detail` of a refusal only: `detail{state=refused}`. */
function read(n: ts.PropertyAccessExpression): string {
  const of = (m: ts.Node) => m.getText().replace(/[?!]/g, ''), object = of(n.expression);
  for (let at: ts.Node = n, p = n.parent; p && !ts.isFunctionLike(p); at = p, p = p.parent) {
    const asked = ts.isConditionalExpression(p) && at === p.whenTrue ? p.condition : ts.isIfStatement(p) && at === p.thenStatement ? p.expression : ts.isBinaryExpression(p) && at === p.right && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? p.left : null;
    const one = asked && strip(asked);
    if (one && ts.isBinaryExpression(one) && one.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isStringLiteral(one.right) && ts.isPropertyAccessExpression(one.left) && of(one.left.expression) === object) return `${n.name.text}{${one.left.name.text}=${one.right.text}}`;
  }
  return n.name.text;
}
const bare = (step: string) => step.replace(/\{.*/, '');
const partOf = (ends: End[]): End[] => ends.map(e => (e.part ? e : { ...e, part: true }));

export function readWords(sources: Map<string, string>) {
  const app = readApp(sources), files = [...sources.keys()];
  const sourceOf = (n: ts.Node): Source => app.load(n.getSourceFile().fileName);

  // ── Names ────────────────────────────────────────────────────────────────
  interface Known { node: ts.Node; scope: ts.Node }
  const known = new Map<Source, Map<string, Known[]>>();
  function namesOf(source: Source): Map<string, Known[]> {
    const done = known.get(source); if (done) return done;
    const names = new Map<string, Known[]>(); known.set(source, names);
    const add = (name: ts.Node, node: ts.Node, scope: ts.Node) => {
      if (ts.isIdentifier(name)) { const all = names.get(name.text) ?? []; all.push({ node, scope }); names.set(name.text, all); }
      else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const e of name.elements) if (ts.isBindingElement(e)) add(e.name, e, scope);
    };
    const block = (n: ts.Node) => { let p = n.parent; while (!ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isForStatement(p) && !ts.isForOfStatement(p) && !ts.isForInStatement(p) && !ts.isCaseBlock(p) && !ts.isFunctionLike(p) && !ts.isCatchClause(p) && !ts.isModuleBlock(p)) p = p.parent; return p; };
    (function visit(n: ts.Node) {
      if (ts.isVariableDeclaration(n)) add(n.name, n, ts.isCatchClause(n.parent) ? n.parent : block(n));
      else if (ts.isParameter(n)) add(n.name, n, n.parent);
      else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) add(n.name, n, block(n));
      else if (ts.isImportClause(n) && n.name) add(n.name, n, source.tree);
      else if ((ts.isImportSpecifier(n) || ts.isNamespaceImport(n))) add(n.name, n, source.tree);
      ts.forEachChild(n, visit);
    })(source.tree);
    return names;
  }
  function meaning(name: string, at: ts.Node): ts.Node | null {
    let best: Known | null = null;
    for (const k of namesOf(sourceOf(at)).get(name) ?? []) if (k.scope.pos <= at.pos && at.end <= k.scope.end && (!best || k.scope.pos >= best.scope.pos && k.scope.end <= best.scope.end)) best = k;
    return best?.node ?? null;
  }

  // ── Uses ─────────────────────────────────────────────────────────────────
  const calls = new Map<string, ts.CallExpression[]>(), tags: Tag[] = [];
  const put = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const all = map.get(key); if (all) all.push(value); else map.set(key, [value]); };
  for (const file of files) (function visit(n: ts.Node) {
    if (ts.isCallExpression(n)) { const c = strip(n.expression); if (ts.isIdentifier(c)) put(calls, c.text, n); else if (ts.isPropertyAccessExpression(c)) put(calls, c.name.text, n); }
    if (isTag(n)) tags.push(n);
    ts.forEachChild(n, visit);
  })(app.load(file).tree);

  let drawnAt: Map<ts.Node, Tag[]> | null = null;
  function tagsOf(component: ts.Node): Tag[] {
    if (!drawnAt) {
      drawnAt = new Map();
      for (const t of tags) {
        const name = (ts.isJsxElement(t) ? t.openingElement : t).tagName;
        for (const e of follow(name as ts.Expression, [], null)) if (e.kind === 'function') put(drawnAt, e.node, t);
      }
    }
    return drawnAt.get(component) ?? [];
  }
  /** `switch (text) { case 'One sentence.': return text; }`: it can only be one of these. */
  const listed = (n: ts.ReturnStatement) => { const c = upwards(n).find(ts.isCaseClause); return !!c && !!n.expression && c.parent.parent.expression.getText() === n.expression.getText(); };
  const returned = new Map<ts.Node, ts.Expression[]>();
  function returnsOf(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
    const done = returned.get(fn); if (done) return done;
    const all: ts.Expression[] = []; returned.set(fn, all);
    if (fn.body && !ts.isBlock(fn.body)) all.push(fn.body);
    else if (fn.body) (function visit(n: ts.Node) { if (ts.isReturnStatement(n) && n.expression && !listed(n)) all.push(n.expression); if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit); })(fn.body);
    return all;
  }

  /** Every call of a function, or of the setter of a state, also where it was handed on under another name. */
  const callers = new Map<ts.Node, ts.CallExpression[]>();
  function callersOf(value: ts.Node): ts.CallExpression[] {
    const done = callers.get(value); if (done) return done;
    const all: ts.CallExpression[] = []; callers.set(value, all);
    const names = new Set<string>();
    const held = ts.isBindingElement(value) ? value : heldBy(value);
    const first = held && nameOf(held); if (first) names.add(first);
    if (first) (function visit(n: ts.Node) { // handed on: `{ onFail: fail }`, `onFail={fail}`, `watch(fail)`
      if (ts.isIdentifier(n) && n.text === first && n.parent !== held && meaning(first, n) === held) {
        const p = n.parent;
        if (ts.isPropertyAssignment(p) && p.initializer === n) names.add(p.name.getText());
        if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) names.add(p.parent.name.getText());
        if (ts.isCallExpression(p) && p.expression !== n) for (const e of follow(p.expression, [], null)) if (e.kind === 'function') { const q = (e.node as ts.FunctionLikeDeclaration).parameters[p.arguments.indexOf(n)]; if (q && ts.isIdentifier(q.name)) names.add(q.name.text); }
      }
      ts.forEachChild(n, visit);
    })(value.getSourceFile());
    for (const name of names) for (const c of calls.get(name) ?? []) if (follow(c.expression, [], null).some(e => e.node === value)) all.push(c);
    return all;
  }
  /** The variable, property or attribute a function is written into. */
  function heldBy(fn: ts.Node): ts.Node | null {
    if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) return fn;
    let p = fn.parent;
    while (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p)) p = p.parent;
    return ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) ? p : ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent) ? p.parent : null;
  }
  function nameOf(n: ts.Node): string | null { const name = (n as { name?: ts.Node }).name; return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : null; }

  // ── The way back ─────────────────────────────────────────────────────────
  const settled = new Map<ts.Node, Map<string, End[]>>(), open = new Set<string>();
  const ids = new Map<ts.Node, number>();
  const idOf = (n: ts.Node) => { let i = ids.get(n); if (i === undefined) { i = ids.size; ids.set(n, i); } return i; };
  let cut = 0, tooFar = 0, depth = 0;
  /** What was found while the way ran in a circle. It holds for this one question only: the rest is found where the circle began. */
  const within = new Map<string, End[]>();

  function follow(from: ts.Node, path: Path, entered: Entered | null): End[] {
    const n = strip(from), key = path.join('.');
    const done = entered ? undefined : settled.get(n)?.get(key); if (done) return done;
    const step = `${idOf(n)}:${path.join('.')}:${entered ? idOf(entered.fn) + '/' + idOf(entered.each ?? entered.args[0]?.parent ?? entered.fn) : ''}`;
    if (open.has(step) || depth > 60 || path.length > 8) { cut += 1; if (!open.has(step)) tooFar += 1; return []; }
    const again = entered ? undefined : within.get(step); if (again) { cut += 1; return again; }
    const before = cut, far = tooFar; open.add(step); depth += 1;
    const seen = new Set<string>(), ends = back(n, path, entered).map(e => (e.path.some(p => p.includes('{')) ? { ...e, path: e.path.map(bare) } : e)).filter(e => { const k = `${idOf(e.node)}:${e.kind}:${e.path.join('.')}:${e.failure}:${e.part}`; return !seen.has(k) && seen.add(k); });
    open.delete(step); depth -= 1;
    if (!entered && cut === before) { const m = settled.get(n) ?? new Map<string, End[]>(); m.set(key, ends); settled.set(n, m); }
    else if (!entered && far === tooFar) within.set(step, ends);
    if (!depth) within.clear();
    return ends;
  }

  function back(n: ts.Node, path: Path, entered: Entered | null): End[] {
    const on = (m: ts.Node | undefined, p: Path = path, e: Entered | null = entered) => (m ? follow(m, p, e) : []);
    const end = (kind: End['kind'], node: ts.Node = n): End[] => [{ kind, node, path }];
    if (isTag(n) || ts.isJsxFragment(n)) return [];
    if (ts.isConditionalExpression(n)) return [...on(n.whenTrue), ...on(n.whenFalse)];
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...on(n.left), ...on(n.right)];
      if (op === ts.SyntaxKind.PlusToken) return partOf([...on(n.left), ...on(n.right)]);
      return op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.EqualsToken || op === ts.SyntaxKind.CommaToken ? on(n.right) : [];
    }
    if (ts.isTemplateExpression(n)) return path.length ? [] : [...end('written'), ...partOf(n.templateSpans.flatMap(s => on(s.expression)))];
    if (ts.isStringLiteralLike(n)) return path.length ? [] : end('written');
    if (isFunction(n)) return path.length ? [] : end('function');
    if (ts.isObjectLiteralExpression(n)) {
      if (!path.length) return [];
      const [step, ...rest] = path as [string, ...string[]], name = bare(step), all: End[] = [];
      const other = n.properties.find(p => ts.isPropertyAssignment(p) && step.startsWith(`{${p.name.getText()}=`, name.length)) as ts.PropertyAssignment | undefined, is = other && strip(other.initializer);
      if (is && ts.isStringLiteral(is) && !step.endsWith(`=${is.text}}`)) return []; // the other kind of answer
      for (const p of [...n.properties].reverse()) {
        if (ts.isSpreadAssignment(p)) { all.push(...on(p.expression)); continue; }
        const own = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : p.name?.getText();
        if (name !== '*' && own !== name) continue;
        if (ts.isPropertyAssignment(p)) all.push(...failed(own ?? '', follow(p.initializer, rest, entered)));
        else if (ts.isShorthandPropertyAssignment(p)) all.push(...failed(own ?? '', follow(p.name, rest, entered)));
        else if (ts.isMethodDeclaration(p) && !rest.length) all.push({ kind: 'function', node: p, path: rest });
        if (name !== '*') break;
      }
      return all;
    }
    if (ts.isArrayLiteralExpression(n)) {
      const [i, ...rest] = path; if (i === undefined) return [];
      const picked = i === '*' ? n.elements : /^\d+$/.test(i) ? [n.elements[Number(i)]] : [];
      return picked.flatMap(e => (!e ? [] : ts.isSpreadElement(e) ? on(e.expression) : on(e, rest)));
    }
    if (ts.isPropertyAccessExpression(n)) return n.name.text === 'length' ? [] : failed(n.name.text, on(n.expression, [read(n), ...path])).map(e => ({ ...e, met: [...(e.met ?? []), n] }));
    if (ts.isElementAccessExpression(n)) { const a = strip(n.argumentExpression); return on(n.expression, [ts.isStringLiteralLike(a) || ts.isNumericLiteral(a) ? a.text : '*', ...path]); }
    if (ts.isNewExpression(n)) return /Error$/.test(n.expression.getText()) && (path[0] === 'message' || !path.length) ? on(n.arguments?.[0], []) : [];
    if (ts.isCallExpression(n)) return ofCall(n, path, entered);
    if (ts.isIdentifier(n)) return failed(n.text, ofName(n, path, entered));
    return [];
  }

  function ofCall(n: ts.CallExpression, path: Path, entered: Entered | null): End[] {
    const on = (m: ts.Node | undefined, p: Path = path, e: Entered | null = entered) => (m ? follow(m, p, e) : []);
    const c = strip(n.expression), args = n.arguments;
    const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
    const object = ts.isPropertyAccessExpression(c) ? c.expression : null;
    /** What a helper of the languages hands on. */
    const given = (fn: ts.Node, rest: Path, of: readonly ts.Node[], at: Path) => (rest.length || !HANDS_ON.test(nameOf(fn) ?? nameOf(fn.parent) ?? '') ? [] : of.flatMap(a => on(a, at)).filter(e => e.kind !== 'written'));
    const results = (f: ts.Node | undefined, p: Path = path) => (f ? follow(f, [], entered).flatMap(e => (e.kind === 'function' ? returnsOf(e.node as ts.FunctionLikeDeclaration).flatMap(r => follow(r, p, { fn: e.node, args: [], before: entered })) : [])) : []);
    if (name === 'String' || name === 'Error') return path.length ? [] : on(args[0], []);
    // `tr(LABEL[kind], { name })`: a key out of a table, and the values that go into its text. (With the key on the spot the text stands here, see appSources.)
    if (/^trx?$/.test(name)) return path.length ? [] : [...on(args[0], []).map(e => (ts.isStringLiteral(e.node) && /^\w+\.\w+$/.test(e.node.text) ? { ...e, said: englishOf(e.node.text) } : e)), ...partOf(on(args[1], ['*']))];
    if (/^(useMemo|runInNewScope)$/.test(name)) return results(args[0]);
    if (/^(useCallback|memo|forwardRef|observer|useEffectEvent)$/.test(name)) return on(args[0]);
    if (name === 'useRef' || name === 'createContext' || name === 'freeze') return on(args[0], name === 'useRef' ? path.slice(1) : path);
    if (name === 'useSyncExternalStore') return results(args[1]);
    if (name === 'useState') return path[0] === '0' ? on(args[0], path.slice(1)) : [];
    if (name === 'useContext' || name === 'use') {
      const context = args[0]?.getText();
      return tags.filter(t => tagName(t) === `${context}.Provider` || tagName(t) === context).flatMap(t => handed(t, ['value', ...path]));
    }
    if (object) {
      if (name === 'then') return [...results(args[0]), ...results(args[1])];
      if (name === 'catch') return [...on(object), ...results(args[0])];
      if (name === 'finally') return on(object);
      if (OF_TEXT.test(name) && !path.length) return on(object, []).filter(e => e.kind !== 'written' || !/^replace/.test(name) || !args[0]?.getText().includes('_')); // `kind.replace(/_/g, ' ')` makes words of a code
      if (OF_LIST.test(name) && path.length) return on(object);
      if (name === 'find' || name === 'at' || name === 'pop' || name === 'shift') return on(object, ['*', ...path]);
      if (name === 'join' && !path.length) return partOf(on(object, ['*']));
      if (name === 'map' || name === 'flatMap') {
        const f = path.length && args[0] ? follow(args[0], [], entered).filter(e => e.kind === 'function') : [], p = path.slice(1);
        return f.flatMap(e => (OF_LANGUAGE.test(e.node.getSourceFile().fileName) ? given(e.node, p, [object], ['*'])
          : returnsOf(e.node as ts.FunctionLikeDeclaration).flatMap(r => follow(r, p, { fn: e.node, args: [], each: object, before: entered }))));
      }
      if (object.getText() === 'Promise') {
        const [i, ...rest] = path;
        if (name === 'race') return on(args[0], ['*', ...path]);
        if (name === 'all' && i !== undefined) return on(args[0], [i, ...rest]);
        if (name === 'resolve') return on(args[0]);
      }
      if (object.getText() === 'Object' && name === 'assign') return args.flatMap(a => on(a));
    }
    const made = follow(n.expression, [], entered).filter(e => e.kind === 'function');
    if (!made.length) return [{ kind: 'outside', node: n, path }];
    return made.flatMap(e => {
      const fn = e.node as ts.FunctionLikeDeclaration;
      if (OF_LANGUAGE.test(fn.getSourceFile().fileName)) return given(fn, path, args, name === 'formatList' ? ['*'] : []);
      if (/^(staffE|e)rrorCopy$/.test(nameOf(fn) ?? '') && fn.getSourceFile().fileName === 'src/lib/errorCopy.ts') return [...on(args[1]), ...on(args[2])];
      return returnsOf(fn).flatMap(r => follow(r, path, { fn, args: [...args], before: entered }));
    });
  }

  function ofName(n: ts.Identifier, path: Path, entered: Entered | null): End[] {
    const on = (m: ts.Node | undefined, p: Path = path) => (m ? follow(m, p, entered) : []);
    const d = meaning(n.text, n);
    if (!d) return [];
    if (ts.isImportClause(d) || ts.isImportSpecifier(d) || ts.isNamespaceImport(d)) return ofImport(d, n, path);
    if (ts.isFunctionDeclaration(d)) return path.length ? [] : [{ kind: 'function', node: d, path }];
    if (ts.isClassDeclaration(d)) return [];
    let root: ts.Node = d, whole = path; const all: End[] = [];
    while (ts.isBindingElement(root)) {
      if (root.initializer) all.push(...on(root.initializer, whole));
      const pattern = root.parent as ts.BindingPattern;
      if (ts.isArrayBindingPattern(pattern)) whole = [String(pattern.elements.indexOf(root)), ...whole];
      else if (!root.dotDotDotToken) whole = [((root.propertyName ?? root.name) as ts.Identifier).text, ...whole];
      root = pattern.parent;
    }
    if (ts.isParameter(root)) return [...all, ...ofParameter(root, whole, entered)];
    if (!ts.isVariableDeclaration(root)) return all;
    if (ts.isCatchClause(root.parent)) return [...all, { kind: 'caught', node: root, path: whole }];
    const list = root.parent.parent;
    if (ts.isForOfStatement(list)) return [...all, ...on(list.expression, ['*', ...whole])];
    const init = root.initializer && strip(root.initializer);
    if (init && ts.isCallExpression(init) && /(^|\.)useState$/.test(init.expression.getText()) && ts.isArrayBindingPattern(root.name)) {
      const [i, ...rest] = whole, setter = root.name.elements[1];
      if (i === '1') return rest.length || !setter ? [] : [{ kind: 'setter', node: setter, path: [] }];
      all.push(...value(init.arguments[0], rest, entered));
      if (setter) for (const c of callersOf(setter)) all.push(...value(c.arguments[0], rest, null));
      return all;
    }
    if (init && ts.isCallExpression(init) && /(^|\.)useReducer$/.test(init.expression.getText())) {
      return whole[0] === '0' ? [...all, ...value(init.arguments[0], whole.slice(1), null), ...on(init.arguments[1], whole.slice(1))] : all;
    }
    all.push(...on(root.initializer, whole));
    if (ts.isIdentifier(root.name)) all.push(...setLater(root, root.name.text, whole, entered));
    return all;
  }
  /** What a state is set to: a value, or a function that makes it out of the last one. */
  function value(n: ts.Node | undefined, path: Path, entered: Entered | null): End[] {
    if (!n) return [];
    const made = strip(n);
    if (isFunction(made)) return returnsOf(made).flatMap(r => follow(r, path, entered));
    const f = follow(made, [], entered).filter(e => e.kind === 'function');
    return f.length ? f.flatMap(e => returnsOf(e.node as ts.FunctionLikeDeclaration).flatMap(r => follow(r, path, null))) : follow(made, path, entered);
  }
  const later = new Map<ts.Node, Array<{ at: Path; value: ts.Expression }>>();
  /** `let text; … text = x;` and `last.current = x;` */
  function setLater(d: ts.VariableDeclaration, name: string, path: Path, entered: Entered | null): End[] {
    let all = later.get(d);
    if (!all) {
      all = []; later.set(d, all);
      const found = all;
      (function visit(n: ts.Node) {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const at: string[] = []; let to = strip(n.left);
          while (ts.isPropertyAccessExpression(to)) { at.unshift(to.name.text); to = strip(to.expression); }
          if (ts.isIdentifier(to) && to.text === name && meaning(name, to) === d) found.push({ at, value: n.right });
        }
        ts.forEachChild(n, visit);
      })(d.getSourceFile());
    }
    return all.flatMap(s => (s.at.every((p, i) => path[i] !== undefined && bare(path[i]!) === p) ? follow(s.value, path.slice(s.at.length), entered && upwards(s.value).includes(entered.fn) ? entered : null) : []));
  }

  function ofImport(d: ts.Node, n: ts.Identifier, path: Path): End[] {
    const source = sourceOf(n), i = source.imports.get(n.text);
    const outside = (): End[] => [{ kind: 'outside', node: n, path }];
    if (ts.isNamespaceImport(d)) {
      const spec = ((d.parent.parent as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral).text;
      const from = app.resolve(source.file, spec);
      if (!from || !path.length) return outside();
      const hit = app.exported(from, bare(path[0]!));
      return hit && typeof hit !== 'string' ? follow(hit.node, path.slice(1), null) : outside();
    }
    if (!i?.from) return outside();
    const hit = app.exported(i.from, i.name);
    if (!hit || typeof hit === 'string') return outside();
    if (isFunction(hit.node)) return path.length ? [] : [{ kind: 'function', node: hit.node, path }];
    return follow(hit.node, path, null);
  }

  /** What a tag hands to a property of its component. */
  function handed(t: Tag, path: Path): End[] {
    const [step, ...rest] = path, name = step && bare(step), given = (ts.isJsxElement(t) ? t.openingElement : t).attributes.properties;
    if (name === undefined || name === 'children') return [];
    const own = given.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name)?.initializer;
    if (own) return follow(ts.isJsxExpression(own) ? own.expression ?? own : own, rest, null);
    return given.flatMap(a => (ts.isJsxSpreadAttribute(a) ? follow(a.expression, path, null) : []));
  }

  function ofParameter(p: ts.ParameterDeclaration, path: Path, entered: Entered | null): End[] {
    const fn = p.parent as ts.FunctionLikeDeclaration, index = fn.parameters.indexOf(p);
    const all = p.initializer ? follow(p.initializer, path, null) : [];
    const own = (() => { for (let e = entered; e; e = e.before) if (e.fn === fn) return e; return null; })();
    if (own?.each) return index ? all : [...all, ...follow(own.each, ['*', ...path], own.before)];
    const each = (c: readonly ts.Node[], e: Entered | null) => c.slice(index).flatMap(a => (ts.isSpreadElement(a) ? follow(a.expression, path, e) : follow(a, path.slice(1), e))); // `...names`
    if (own && own.args.length && p.dotDotDotToken) return each(own.args, own.before);
    if (own && own.args.length) { const a = own.args[index]; return a ? [...all, ...follow(a, path, own.before)] : all; }
    const at = fn.parent;
    if (ts.isCallExpression(at) && at.arguments.includes(fn as ts.Expression) && !/^(useCallback|memo|forwardRef|observer|useEffectEvent)$/.test(lastWord(at.expression))) {
      const word = lastWord(at.expression), object = ts.isPropertyAccessExpression(at.expression) ? at.expression.expression : null;
      if (object && word === 'catch') return [...all, { kind: 'caught', node: p, path }];
      if (object && word === 'then') return [...all, ...(at.arguments[1] === fn ? [{ kind: 'caught' as const, node: p, path }] : follow(object, path, entered))];
      if (object && /^(map|forEach|filter|find|some|every|flatMap|findIndex)$/.test(word)) return index ? all : [...all, ...follow(object, ['*', ...path], entered)];
      const setter = follow(at.expression, [], entered).find(e => e.kind === 'setter');
      if (setter) return all; // the last value of the same state
    }
    const drawn = index ? [] : tagsOf(fn);
    if (drawn.length) return [...all, ...drawn.flatMap(t => handed(t, path))];
    const called = callersOf(fn);
    if (called.length) return [...all, ...called.flatMap(c => (p.dotDotDotToken ? each(c.arguments, null) : c.arguments[index] ? follow(c.arguments[index]!, path, null) : []))];
    return [...all, { kind: 'open', node: p, path }];
  }
  const lastWord = (n: ts.Expression) => { const c = strip(n); return ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : ''; };

  return { app, files, calls, tags, follow, tagsOf, callersOf, meaning, where: (n: ts.Node) => place(sourceOf(n), n) };
}
