/**
 * The clock, the battery and the signal are drawn by the phone over the top of the page. The app asks for dark ones
 * (app/_layout.tsx), so a page whose top is dark has to ask for light ones, or they cannot be read there. The ways to ask:
 * `<DarkPage>`, `<PhotoTop />` in a photograph, `<FrontStatusBar style="light" />`, or a shared top that has one in it.
 *
 * Where the dark top scrolls away with the page, a light clock would end up on the white rest of it. There it has to turn:
 * `<PhotoScroll>` with a `<PhotoTop />` in it, `<PageClock past={past} />`, a style that `useHeroClock` decides. Or the
 * ground under it stays dark: `<DarkTop />`, or a bar that gets an ink ground once the page has moved up (`BookBar`).
 *
 * Until December 2026 a page wrote its dark top itself, and this test looked for it in the page's own styles. Now most tops
 * are ink, photographs and tickets that the pages share, so it follows a page to what it draws first, through the
 * components, their properties and their children, and asks which ground lies under the clock there and which clock is asked
 * for in the same state of the page.
 *
 * A clock that goes by a condition is only accepted for the pages listed at the end, where the ground goes by the same one.
 *
 * Not seen: a window of its own (`Modal`); a photograph that is bright at its top (each counts as dark, for it has a shade);
 * whether the scrolling part really hands its `onScroll` to `useHeroClock`;
 * a colour that is only known when the app runs; how tall things are, so a page too short to scroll its top away is named too.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, functionAround, isTag, lastName, place, readApp, tagName, upwards, type Made, type Source, type Tag } from '../../components/ui/__tests__/appTree.ts';
import { contrastOf } from '../readableOn.ts';

/** Which component a function was drawn as: its props are written on that tag. */
type Drawn = { fn: ts.Node; tag: Tag | null; /** Called with these, and not drawn as a tag. */ args?: Here[]; source: Source; by: Drawn } | null;
interface Here { source: Source; node: ts.Node; by: Drawn; /** What stands between the two ends of a tag, one after the other. */ row?: Here[] }
/** `turns`: light or dark, whichever the scrolling asks for. `either`: light or dark for another reason. `waits`: a `<PhotoScroll>`, which turns only if a `<PhotoTop />` in it says how tall the photograph is (`tells`). */
type Clock = 'light' | 'dark' | 'turns' | 'either' | 'waits' | 'tells' | 'may tell';
/** What lies under the clock in one state of a page. `at`: the first and the last components on the way to it, or the tag itself. `scrolls`: it goes up with the page. `behind`: a dark ground stays there then. */
interface Top { at: string; ground: string | null; dark: boolean; scrolls: boolean; behind: boolean; clocks: Clock[] }

const PICTURE = /^(Image|ExpoImage|ImageBackground|CachedImage|Video|VideoView|MapView)$/, LIST = /^(ScrollView|FlatList|SectionList|FlashList|KeyboardAwareScrollView|DraggableFlatList|Scroller)$/;
/** A photograph, under the shade it has at its top. */
const PHOTO = '#141416';
/** Nothing of the page: its clock, its name for the navigator, a window of its own. */
const NOT_DRAWN = /^(FrontStatusBar|StatusBar|Screen|Modal|Head|PageClock)$/;
/** How a page says how tall the clock is. */
const CLOCK_ROOM = /insets\.top|safeTop|floatingTop|\btop \+|: top\b|\bclock\b/;
/** Whether the black signs cannot be read on this ground (WCAG: less than 4.5 to 1). */
function isDark(ground: string): boolean {
  const solid = ground.replace(/^rgba?\((\d+), ?(\d+), ?(\d+).*/, (_, ...rgb) => `#${rgb.slice(0, 3).map(c => Number(c).toString(16).padStart(2, '0')).join('')}`);
  return (contrastOf('#000000', solid) ?? 21) < 4.5;
}
/** Not a ground: what lies under it shows. */
const isClear = (ground: string) => ground === 'transparent' || /^rgba\(.*, ?0?\.[0-4]\d*\)$/.test(ground);

/** What every page draws under the clock, in each state it has. */
function topsOfPages(sources: Map<string, string>): Map<string, Top[]> {
  const app = readApp(sources);
  /** `null`, `false`: this branch draws nothing. */
  const NOTHING: Here = { source: null!, node: null!, by: null };
  /** The function of a component, also out of `memo` and `forwardRef`. */
  const functionOf = (made: Made): ts.FunctionLikeDeclaration | null => {
    let n: ts.Node = made.node;
    for (let i = 0; i < 6; i++) {
      if (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return n;
      if (ts.isCallExpression(n) && n.arguments[0]) n = n.arguments[0]; else if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression; else return null;
    }
    return null;
  };
  /** What a function gives back: every way out of it, without those that its own tag rules out. */
  function returns(fn: ts.FunctionLikeDeclaration, by: Drawn = null, source: Source | null = null): ts.Expression[] {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const all: ts.Expression[] = [], is = (node: ts.Node) => (source ? truth({ source, node, by }) : null);
    /** Whether it goes on after this statement. */
    function walk(n: ts.Node): boolean {
      if (ts.isReturnStatement(n)) { if (n.expression) all.push(n.expression); return false; }
      if (ts.isIfStatement(n)) { const so = is(n.expression), then = so === false || walk(n.thenStatement), other = so === true ? false : n.elseStatement ? walk(n.elseStatement) : true; return so === true ? then : so === false ? other : then || other; }
      if (ts.isBlock(n)) return n.statements.every(walk);
      if (ts.isSwitchStatement(n)) { for (const c of n.caseBlock.clauses) c.statements.every(walk); return true; }
      if (ts.isTryStatement(n)) { walk(n.tryBlock); return true; }
      return !ts.isThrowStatement(n);
    }
    walk(fn.body); return all;
  }
  /** Whether a condition holds here, where the tag says so in plain letters: a property that is set, left out, or a word. */
  function truth(at: Here, deep = 0): boolean | null {
    const n = at.node, on = (node: ts.Node) => truth({ ...at, node }, deep + 1);
    if (deep > 12) return null;
    if (at.row) return true;
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword || ts.isIdentifier(n) && n.text === 'undefined') return false;
    if (ts.isStringLiteralLike(n)) return n.text !== '';
    if (isTag(n) || ts.isJsxFragment(n)) return true;
    if (ts.isParenthesizedExpression(n) || ts.isJsxExpression(n) && n.expression) return on(n.expression!);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) { const so = on(n.operand); return so === null ? null : !so; }
    if (ts.isBinaryExpression(n)) {
      const kind = n.operatorToken.kind;
      if (kind === ts.SyntaxKind.AmpersandAmpersandToken) { const a = on(n.left), b = on(n.right); return a === false || b === false ? false : a && b ? true : null; }
      if (kind === ts.SyntaxKind.BarBarToken) { const a = on(n.left), b = on(n.right); return a || b ? true : a === false && b === false ? false : null; }
      if (kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        const word = (node: ts.Node) => { const all = values({ ...at, node }, deep + 1); return all.length === 1 && all[0]!.node && ts.isStringLiteralLike(all[0]!.node) ? all[0]!.node.text : all.length === 1 && !all[0]!.node ? '' : null; };
        const a = word(n.left), b = word(n.right); return a === null || b === null ? null : (a === b) === (kind === ts.SyntaxKind.EqualsEqualsEqualsToken);
      }
      return null;
    }
    if (ts.isIdentifier(n)) {
      const prop = given(at, n.text);
      if (prop) {
        if (prop.rest) return null;
        if (!prop.said) return prop.open ? null : prop.otherwise ? on(prop.otherwise) : false;
        return prop.said.length ? truth(prop.said[0]!, deep + 1) : true;
      }
      const made = app.look(at.source, n.text, n);
      return made && typeof made !== 'string' && made.node !== n && !ts.isFunctionLike(made.node) && !ts.isCallExpression(made.node) ? truth({ source: made.source, node: made.node, by: at.by }, deep + 1) : null;
    }
    return null;
  }
  /** A tag with `{...something}` on it: what it does not name may be in there. */
  const handsOn = (tag: Here) => (ts.isJsxElement(tag.node) ? tag.node.openingElement : tag.node as ts.JsxSelfClosingElement).attributes.properties.some(ts.isJsxSpreadAttribute);
  /** The property of a component a name stands for here: what its tag says, or null when the name is not one. */
  function given(at: Here, name: string): { said: Here[] | null; rest: Here | null; /** Its tag may say it in `{...something}`. */ open?: boolean; otherwise?: ts.Expression } | null {
    for (let by = at.by; by; by = by.by) {
      if (!upwards(at.node).includes(by.fn)) continue;
      const { parameters } = by.fn as ts.FunctionLikeDeclaration;
      if (by.args) { const i = parameters.findIndex(p => ts.isIdentifier(p.name) && p.name.text === name); if (i >= 0) return { said: by.args[i] ? [by.args[i]!] : null, rest: null, otherwise: parameters[i]!.initializer }; continue; }
      const [p] = parameters, tag: Here = { source: by.source, node: by.tag!, by: by.by };
      if (!p) continue;
      if (ts.isIdentifier(p.name)) { if (p.name.text === name) return { said: null, rest: tag }; continue; }
      if (ts.isObjectBindingPattern(p.name)) for (const e of p.name.elements) if (ts.isIdentifier(e.name) && e.name.text === name) return e.dotDotDotToken ? { said: null, rest: tag } : { said: property(tag, ((e.propertyName ?? e.name) as ts.Identifier).text), rest: null, open: handsOn(tag), otherwise: e.initializer };
    }
    return null;
  }
  /** A property of a tag, also one that is handed on with `{...rest}`. */
  function property(tag: Here, name: string): Here[] | null {
    const n = tag.node as Tag;
    if (name === 'children' && ts.isJsxElement(n)) return [{ ...tag, row: n.children.map(node => ({ source: tag.source, node, by: tag.by })) }];
    const own = attribute(n, name);
    if (own) return own.initializer ? [{ ...tag, node: own.initializer }] : [];
    for (const a of (ts.isJsxElement(n) ? n.openingElement : n).attributes.properties) {
      if (!ts.isJsxSpreadAttribute(a) || !ts.isIdentifier(a.expression)) continue;
      const rest = given({ ...tag, node: a.expression }, a.expression.text);
      if (rest?.rest) { const hit = property(rest.rest, name); if (hit) return hit; }
    }
    return null;
  }
  const unpacked = new Map<Source, Map<string, Array<{ from: ts.Expression; name: string; scope: ts.Node }>>>();
  /** `const { styles: s } = useLook(make)`: what `s` stands for at this place. */
  function handed(at: Here, name: string, deep: number): Here[] | null {
    let all = unpacked.get(at.source);
    if (!all) {
      const found = all = new Map<string, Array<{ from: ts.Expression; name: string; scope: ts.Node }>>(); unpacked.set(at.source, all);
      (function visit(n: ts.Node) {
        if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer) for (const e of n.name.elements) if (ts.isIdentifier(e.name) && !e.dotDotDotToken) found.set(e.name.text, [...found.get(e.name.text) ?? [], { from: n.initializer, name: ((e.propertyName ?? e.name) as ts.Identifier).text, scope: functionAround(n) ?? at.source.tree }]);
        ts.forEachChild(n, visit);
      })(at.source.tree);
    }
    const own = upwards(at.node).flatMap(scope => all.get(name)?.filter(d => d.scope === scope) ?? [])[0];
    return own ? values({ ...at, node: own.from }, deep + 1).flatMap(o => o.node && ts.isObjectLiteralExpression(o.node) ? member(o, own.name, deep + 1) : []) : null;
  }
  /** What an expression can stand for, every branch of a condition: tags, texts, objects, functions. */
  function values(at: Here, deep = 0): Here[] {
    if (!at.node || at.row) return [at];
    const n = at.node, on = (node: ts.Node) => values({ ...at, node }, deep + 1);
    if (deep > 24) return [];
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isJsxExpression(n)) return n.expression ? on(n.expression) : [NOTHING];
    if (ts.isConditionalExpression(n)) { const so = truth({ ...at, node: n.condition }, deep + 1); return [...(so === false ? [] : on(n.whenTrue)), ...(so === true ? [] : on(n.whenFalse))]; }
    if (ts.isBinaryExpression(n)) {
      if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) { const so = truth({ ...at, node: n.left }, deep + 1); return so === false ? [NOTHING] : so ? on(n.right) : [...on(n.right), NOTHING]; }
      if (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken) return [...on(n.left), ...on(n.right)];
      return [at];
    }
    if (n.kind === ts.SyntaxKind.NullKeyword || n.kind === ts.SyntaxKind.FalseKeyword) return [NOTHING];
    if (ts.isIdentifier(n)) {
      if (n.text === 'undefined') return [NOTHING];
      const prop = given(at, n.text);
      if (prop) {
        if (prop.rest) return [at];
        if (prop.said) return prop.said.flatMap(v => values(v, deep + 1));
        return prop.otherwise ? on(prop.otherwise) : [NOTHING];
      }
      const made = app.look(at.source, n.text, n);
      if (made && typeof made !== 'string' && made.node !== n) return values({ source: made.source, node: made.node, by: at.by }, deep + 1);
      const own = made ? null : handed(at, n.text, deep); return own?.length ? own : [at];
    }
    if (ts.isPropertyAccessExpression(n)) {
      if (ts.isIdentifier(n.expression)) { const prop = given(at, n.expression.text); if (prop?.rest) { const said = property(prop.rest, n.name.text); return said ? said.flatMap(v => values(v, deep + 1)) : [NOTHING]; } }
      const found = values({ ...at, node: n.expression }, deep + 1).flatMap(o => o.node && ts.isObjectLiteralExpression(o.node) ? member(o, n.name.text, deep) : []);
      return found.length ? found : [at];
    }
    if (ts.isElementAccessExpression(n)) return values({ ...at, node: n.expression }, deep + 1).flatMap(o => o.node && ts.isObjectLiteralExpression(o.node) ? o.node.properties.flatMap(p => ts.isPropertyAssignment(p) ? values({ ...o, node: p.initializer }, deep + 1) : []) : []);
    if (ts.isCallExpression(n)) {
      const called = n.expression.getText(), first = n.arguments[0];
      if (/(^|\.)createElement$/.test(called)) return [{ ...at, row: n.arguments.slice(2).map(node => ({ ...at, node })) }];
      if (/(^|\.)(create|freeze|flatten|useMemo|useCallback)$/.test(called) && first) return on(first).flatMap(v => v.node && /useMemo$/.test(called) && functionOf({ source: v.source, node: v.node }) ? returns(functionOf({ source: v.source, node: v.node })!, v.by, v.source).flatMap(node => values({ ...v, node }, deep + 1)) : [v]);
      if (/\.map$/.test(called) && first) return [...on(first).flatMap(v => out(v, deep)), NOTHING];
      const own = on(n.expression).flatMap(function each(v): Here[] { return v.row ? v.row.flatMap(x => values(x, deep + 1)).flatMap(each) : [v]; }).flatMap(v => out(v, deep, n.arguments.map(node => ({ ...at, node }))));
      return own.length ? own : [at];
    }
    return [at];
  }
  /** What a function draws when it is called with these. */
  const out = (v: Here, deep: number, args?: Here[]): Here[] => { const fn = v.node && (ts.isFunctionLike(v.node) ? v.node as ts.FunctionLikeDeclaration : null); if (!fn) return []; const by: Drawn = args ? { fn, tag: null, args, source: v.source, by: v.by } : v.by; return returns(fn, by, v.source).flatMap(node => values({ source: v.source, node, by }, deep + 1)); };
  /** What an object says for one name, also from what is spread into it. */
  function member(o: Here, name: string, deep: number): Here[] {
    let found: Here[] = [];
    for (const p of (o.node as ts.ObjectLiteralExpression).properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText().replace(/['"]/g, '') === name) found = values({ ...o, node: p.initializer }, deep + 1);
      else if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) found = values({ ...o, node: p.name }, deep + 1);
      else if (ts.isSpreadAssignment(p)) { const more = values({ ...o, node: p.expression }, deep + 1).flatMap(v => v.node && ts.isObjectLiteralExpression(v.node) ? member(v, name, deep + 1) : []); if (more.length) found = more; }
    }
    return found;
  }
  /** The objects of a style, the later ones over the earlier; `sure` when no condition decides. */
  function styles(at: Here, sure = true): Array<{ style: Here; sure: boolean; when?: Here }> {
    const n = at.node; if (!n) return [];
    if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return n.expression ? styles({ ...at, node: n.expression }, sure) : [];
    if (ts.isArrayLiteralExpression(n)) return n.elements.flatMap(node => styles({ ...at, node }, sure));
    if (ts.isArrowFunction(n)) return returns(n).flatMap(node => styles({ ...at, node }, sure));
    const cond = ts.isConditionalExpression(n) ? n.condition : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? n.left : null, so = cond && truth({ ...at, node: cond });
    if (so !== null && so !== undefined && cond) return ts.isConditionalExpression(n) ? styles({ ...at, node: so ? n.whenTrue : n.whenFalse }, sure) : so ? styles({ ...at, node: (n as ts.BinaryExpression).right }, sure) : [];
    const all = values(at).filter(v => v.node), branch = ts.isConditionalExpression(n) || ts.isBinaryExpression(n);
    return all.flatMap(v => ts.isObjectLiteralExpression(v.node) ? [{ style: v, sure: sure && !branch, ...(cond ? { when: { ...at, node: cond } } : {}) }] : v.node !== n && (ts.isArrayLiteralExpression(v.node) || ts.isArrowFunction(v.node)) ? styles(v, sure && !branch) : /absoluteFill/.test(v.node.getText()) ? [{ style: v, sure: sure && !branch }] : []);
  }
  /** `fills`: from edge to edge. `room`: it says how tall the clock is. `inset`: a block of its own that does not begin at the edge of the page. */
  interface Look { grounds: Array<string | null>; absolute: boolean; fills: boolean; room: boolean; atTop: boolean; pads: boolean; inset: boolean; /** A dark ground it gets once the page has moved up. */ later: boolean }
  /** What a tag looks like by its styles, every branch of a condition taken together. */
  function look(tag: Here, ...names: string[]): Look {
    const is: Look = { grounds: [null], absolute: false, fills: false, room: false, atTop: true, pads: false, inset: false, later: false };
    if (lastName(tag.node as Tag) === 'LinearGradient') for (const list of (property(tag, 'colors') ?? []).flatMap(v => values(v))) { // its first colour is the one at the top
      const top = list.node && ts.isArrayLiteralExpression(list.node) && list.node.elements[0] ? values({ ...list, node: list.node.elements[0] }).find(v => v.node && ts.isStringLiteralLike(v.node) && !isClear(v.node.text)) : undefined;
      if (top) is.grounds = [(top.node as ts.StringLiteralLike).text];
    }
    for (const name of names) for (const at of property(tag, name) ?? []) for (const { style, sure, when } of styles(at)) {
      if (!ts.isObjectLiteralExpression(style.node)) { if (/absoluteFill/.test(style.node.getText())) is.absolute = is.fills = true; continue; }
      const own = member(style, 'backgroundColor', 0).map(v => (v.node && ts.isStringLiteralLike(v.node) && !isClear(v.node.text) ? v.node.text : null));
      if (when && own.some(g => g && isDark(g)) && scrolling(when)) is.later = true;
      if (own.length) is.grounds = sure ? own : [...is.grounds, ...own];
      if (sure && member(style, 'position', 0).some(v => v.node && ts.isStringLiteralLike(v.node) && v.node.text === 'absolute')) is.absolute = true;
      const has = (...props: string[]) => props.some(p => member(style, p, 0).some(v => v.node && v.node.getText() !== '0'));
      is.pads ||= has('padding', 'paddingTop', 'paddingVertical'); is.inset ||= sure && has('margin', 'marginTop', 'marginVertical', 'borderRadius');
      if (member(style, 'bottom', 0).length && !member(style, 'top', 0).length) is.atTop = false;
      if (['paddingTop', 'height', 'marginTop', 'minHeight'].some(p => member(style, p, 0).some(v => v.node && CLOCK_ROOM.test(v.node.getText()))) || /\b(paddingTop|height|marginTop):[^,}]*(insets\.top|\btop\b|clock)/.test(style.node.getText())) is.room = true;
    }
    return is;
  }

  /** Whether scrolling decides this: `past` of useHeroClock, or a state that is set from how far the page has gone up. */
  function scrolling(at: Here, deep = 0): boolean {
    if (deep > 8) return false;
    let hit = false;
    (function visit(n: ts.Node) {
      if (hit) return;
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        const name = n.text, prop = given({ ...at, node: n }, name), around = upwards(n).filter(ts.isFunctionLike).pop()?.getText() ?? '';
        if (prop && !prop.rest) { hit = !!prop.said?.some(v => !v.row && scrolling(v, deep + 1)); return; }
        const hook = new RegExp(`(?:\\{[^}]*\\b${name}\\b[^}]*\\}|\\b${name}) = (use\\w+)\\(`).exec(around)?.[1], asked = hook && app.look(at.source, hook, n);
        if (asked && typeof asked !== 'string') { hit = /contentOffset/.test(asked.node.getText()); return; }
        const setter = new RegExp(`\\[${name}, (\\w+)\\] = useState`).exec(around)?.[1];
        if (setter) { hit = new RegExp(`\\b${setter}\\([^;\\n]*(contentOffset|\\by\\b|offset)`).test(around); return; }
        const made = app.look(at.source, name, n);
        if (made && typeof made !== 'string' && made.node !== n && !ts.isFunctionLike(made.node)) hit = scrolling({ source: made.source, node: made.node, by: at.by }, deep + 1);
        return;
      }
      ts.forEachChild(n, visit);
    })(at.node);
    return hit;
  }
  /** The clock one `<FrontStatusBar>` asks for. */
  function clockOf(tag: Here): Clock[] {
    const said = property(tag, 'style'); if (!said?.[0]) return [];
    const all = values(said[0]).filter(v => v.node).map(v => ts.isStringLiteralLike(v.node) ? v.node.text : '?'), light = all.includes('light') || all.includes('?'), dark = all.includes('dark') || all.includes('?');
    return [light && dark ? (scrolling(said[0]) ? 'turns' : 'either') : light ? 'light' : 'dark'];
  }
  const asks = new Map<ts.Node, boolean>();
  /** Whether a clock is asked for anywhere in what this component draws. */
  function mayAsk(made: Made): boolean {
    const known = asks.get(made.node); if (known !== undefined) return known;
    asks.set(made.node, false);
    let hit = false;
    (function visit(n: ts.Node) {
      if (hit) return;
      if (isTag(n)) { if (/^(FrontStatusBar|StatusBar)$/.test(lastName(n))) { hit = true; return; } const next = tagName(n).includes('.') ? null : app.look(made.source, tagName(n), n); if (next && typeof next !== 'string' && mayAsk(next)) { hit = true; return; } }
      const named = ts.isIdentifier(n) ? app.drawnByName(made.source, n) : null;
      if (named && mayAsk(named)) { hit = true; return; }
      ts.forEachChild(n, visit);
    })(made.node);
    asks.set(made.node, hit); return hit;
  }
  /** The clocks of a `<PhotoScroll>` that was not told how tall its photograph is. */
  const waiting = (tag: Here, all: Array<{ from: ts.Node; clock: Clock }>) => (lastName(tag.node as Tag) !== 'PhotoScroll' || property(tag, 'photoHeight') ? all : all.map(c => (c.clock === 'turns' ? { ...c, clock: 'waits' as const } : c)));
  /** The clocks asked for in one thing that is drawn, each with the tag it comes from. What a component is given counts where that component draws it. */
  function clocksIn(at: Here, deep = 0): Array<{ from: ts.Node; clock: Clock }> {
    const found: Array<{ from: ts.Node; clock: Clock }> = [], seen = new Set<ts.Node>();
    const add = (from: ts.Node, all: Clock[], perhaps: boolean) => { for (const clock of all) found.push({ from, clock: perhaps && clock === 'light' ? 'either' : perhaps && clock === 'tells' ? 'may tell' : clock }); };
    if (deep <= 14) (function visit(v: Here, perhaps: boolean): void {
      if (v.row) return v.row.forEach(x => visit(x, perhaps));
      const n = v.node; if (seen.has(n)) return; seen.add(n);
      const cond = ts.isConditionalExpression(n) ? n.condition : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? n.left : null;
      if (cond) {
        const so = truth({ ...v, node: cond }), [yes, no] = ts.isConditionalExpression(n) ? [n.whenTrue, n.whenFalse] : [(n as ts.BinaryExpression).right, null];
        if (so !== false) visit({ ...v, node: yes }, perhaps || so === null);
        if (no && so !== true) visit({ ...v, node: no }, perhaps || so === null);
        return;
      }
      if (isTag(n)) {
        if (lastName(n) === 'Modal') return; // a clock in a window of its own is asked for only while that window is open
        if (/^(FrontStatusBar|StatusBar)$/.test(lastName(n))) return add(n, clockOf(v), perhaps);
        const made = tagName(n).includes('.') ? null : app.look(v.source, tagName(n), n), fn = made && typeof made !== 'string' ? functionOf(made) : null;
        if (fn && made && typeof made !== 'string') {
          if (lastName(n) === 'PhotoTop') return add(n, ['tells'], perhaps);
          if (!mayAsk(made) && !mayAsk({ source: v.source, node: n })) return;
          const by: Drawn = { fn, tag: n, source: v.source, by: v.by };
          for (const node of returns(fn, by, made.source)) add(n, waiting(v, clocksIn({ source: made.source, node, by }, deep + 1)).map(c => c.clock), perhaps);
          return;
        }
        for (const name of ['children', 'ListHeaderComponent']) if (!attribute(n, name)) property(v, name)?.forEach(x => visit(x, perhaps)); // also what comes with `{...rest}`
      }
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
        const prop = given(v, n.text);
        if (prop) { prop.said?.forEach(x => visit(x, perhaps)); return; }
        const named = app.drawnByName(v.source, n);
        if (named && mayAsk(named)) visit({ source: named.source, node: named.node, by: v.by }, perhaps);
      }
      ts.forEachChild(n, node => visit({ ...v, node }, perhaps));
    })(at, false);
    return found;
  }

  /** On the way down to what is drawn first. `strip`: a dark ground comes under the clock once the page has moved up. */
  interface State { ground: string | null; at: string; scrolls: boolean; behind: string | null; strip?: boolean; /** Inside a `<PhotoScroll>`: a `<PhotoTop />` tells it the height there, and has no clock of its own. */ told?: boolean; /** The components on the way. */ trail: string[]; clocks: Array<{ from: ts.Node; clock: Clock }>; way: ts.Node[] }
  const clocksAt = (st: State): Clock[] => {
    const all = st.clocks.map(c => c.clock), told = st.told || all.includes('waits'), tells = all.includes('tells') || all.includes('may tell');
    return [...new Set(all.flatMap((c): Clock[] => (c === 'waits' ? [tells ? 'turns' : 'light'] : c === 'tells' ? (told ? [] : ['light']) : c === 'may tell' ? (told ? [] : ['either']) : [c])))];
  };
  const end = (st: State): Top => ({ at: [...new Set([...st.trail.slice(0, 1), ...st.trail.slice(-3)])].join(' > ') || st.at, ground: st.ground, dark: st.ground !== null && isDark(st.ground), scrolls: st.scrolls, behind: !!st.strip || st.behind !== null && isDark(st.behind), clocks: clocksAt(st) });
  /** Children that are handed on, in the place where they are drawn. */
  const flat = (list: Here[]): Here[] => list.flatMap(n => { const all = values(n); return all.length === 1 && all[0]!.row ? flat(all[0]!.row) : [n]; });
  /** `empty`: it may draw nothing, and then the next one lies under the clock. */
  type Found = { tops: Top[]; empty: boolean };
  /** The first of these that is drawn under the clock. What lies over the others there, on a ground of its own, comes before them. */
  function row(nodes: Here[], st: State): Found {
    const tops: Top[] = [];
    nodes = flat(nodes);
    for (const n of nodes) {
      const all = values(n), sure = all.every(v => v.node);
      for (const v of all) if (v.node && !v.row && isTag(v.node)) {
        const host = hostOf(v); if (!host) continue;
        const is = look(host, 'style'), name = lastName(host.node as Tag);
        if (is.absolute && is.atTop && is.room && is.later) st = { ...st, strip: true };
        const over = is.fills && PICTURE.test(name) ? [PHOTO] : is.fills || is.absolute && is.atTop && is.room ? is.grounds : [null];
        if (!over.every(g => g !== null)) continue;
        tops.push(...over.map(ground => end({ ...st, ground, at: place(v.source, v.node) })));
        if (sure) return { tops, empty: false };
      }
    }
    for (const n of nodes) { const f = first(n, st); tops.push(...f.tops); if (!f.empty) return { tops, empty: false }; }
    return { tops, empty: true };
  }
  /** The one thing a component draws, when it is always the same tag. */
  function hostOf(v: Here, deep = 0): Here | null {
    if (tagName(v.node as Tag).includes('.') || deep > 4) return v;
    const made = app.look(v.source, tagName(v.node as Tag), v.node); if (!made || typeof made === 'string') return v;
    const fn = functionOf(made), all = fn ? returns(fn, { fn, tag: v.node as Tag, source: v.source, by: v.by }, made.source) : []; if (all.length !== 1) return null;
    const [only, more] = values({ source: made.source, node: all[0]!, by: { fn: fn!, tag: v.node as Tag, source: v.source, by: v.by } }).filter(x => x.node);
    return only && !more && isTag(only.node) ? hostOf(only, deep + 1) : null;
  }
  /** A light part of a page that reaches from side to side and is always there. */
  const isSheet = (at: Here) => values(at).every(v => {
    const host = v.node && !v.row && isTag(v.node) ? hostOf(v) : null, is = host && !/^(Text|Pressable)$/.test(lastName(host.node as Tag)) ? look(host, 'style') : null;
    return !!is && !is.inset && !is.absolute && is.grounds.every(g => g !== null && !isDark(g));
  });
  /** What of this lies under the clock. */
  function first(at: Here, st: State): Found {
    const tops: Top[] = []; let empty = false;
    if (at.node && !at.row && ts.isJsxText(at.node)) return at.node.text.trim() ? { tops: [end(st)], empty: false } : { tops, empty: true };
    for (const v of values(at)) {
      if (!v.node) { empty = true; continue; }
      const f = v.row ? row(v.row, st) : ts.isJsxFragment(v.node) ? row(v.node.children.map(node => ({ ...v, node })), st)
        : ts.isArrayLiteralExpression(v.node) ? row(v.node.elements.map(node => ({ ...v, node })), st)
        : ts.isJsxText(v.node) ? first(v, st) : isTag(v.node) ? drawn(v, st)
        : ts.isIdentifier(v.node) || ts.isPropertyAccessExpression(v.node) || ts.isCallExpression(v.node) ? { tops: [], empty: true } : { tops: [end(st)], empty: false };
      tops.push(...f.tops); empty ||= f.empty;
    }
    return { tops, empty };
  }
  /** One tag: down into a component, or into what it holds, to the place where its content begins below the clock. */
  function drawn(tag: Here, st: State): Found {
    const n = tag.node as Tag, name = lastName(n);
    if (NOT_DRAWN.test(name) || st.way.length > 60 || st.way.filter(w => w === n).length > 1) return { tops: [], empty: true };
    const made = tagName(n).includes('.') ? null : app.look(tag.source, tagName(n), n), way = [...st.way, n];
    if (made && typeof made !== 'string') {
      const fn = functionOf(made);
      if (fn) {
        const by: Drawn = { fn, tag: n, source: tag.source, by: tag.by }, tops: Top[] = []; let empty = false;
        for (const node of returns(fn, by, made.source)) {
          const at = { source: made.source, node, by };
          const f = first(at, { ...st, way, told: st.told || name === 'PhotoScroll', trail: [...st.trail, place(tag.source, n)], clocks: [...st.clocks.filter(c => c.from !== n), ...waiting(tag, clocksIn(at))] });
          tops.push(...f.tops); empty ||= f.empty;
        }
        return { tops, empty };
      }
    }
    const is = look(tag, 'style'), here = place(tag.source, n), children = property(tag, 'children') ?? [];
    // Something that lies over the page: only what has a ground of its own counts, and what lies under it may be seen as well.
    if (is.absolute && !PICTURE.test(name)) return { tops: is.atTop && !is.grounds.some(Boolean) ? row(children, { ...st, ground: null, way }).tops.filter(top => top.ground !== null) : [], empty: true };
    if (PICTURE.test(name)) return { tops: [end({ ...st, ground: name === 'MapView' ? st.ground : PHOTO, at: here })], empty: false };
    const tops: Top[] = []; let empty = false;
    if (is.inset || /^(Text|TextInput)$/.test(name) || /^(Pressable|Touchable)/.test(name) && attribute(n, 'style')) return { tops: [end(st)], empty: false };
    const picture = (next: State) => { const f = row(flat(children).filter(c => values(c).some(v => v.node && !v.row && isTag(v.node) && (h => h && look(h, 'style').fills)(hostOf(v)))), next); return f.empty ? [...f.tops, end(next)] : f.tops; };
    for (const own of is.grounds) {
      const next: State = own === null ? { ...st, way } : { ...st, way, ground: own, at: here };
      if (LIST.test(name)) {
        const inside = look(tag, 'contentContainerStyle');
        for (const g of inside.grounds) {
          const page: State = { ...next, scrolls: true, behind: st.scrolls ? st.behind : next.ground, ...(g ? { ground: g } : {}) };
          if (inside.pads) { tops.push(end(page)); continue; }
          const head = property(tag, 'ListHeaderComponent'), item = property(tag, 'renderItem');
          const all = [...(head ?? []).flatMap(h => [h, ...values(h).flatMap(v => out(v, 0))]), ...children, ...(item ?? []).flatMap(h => values(h).flatMap(v => out(v, 0)))];
          if (page.behind !== null && isDark(page.behind) && flat(all).some(isSheet)) page.behind = null; // the page is dark, but what comes up over it is not
          const f = row(all, page);
          tops.push(...f.tops); if (f.empty) tops.push(end(page));
        }
        continue;
      }
      if (is.pads || is.room || name === 'ClockRoom' || (name === 'SafeAreaView' && /^undefined$|top/.test(`${attribute(n, 'edges')?.getText()}`))) { tops.push(...picture(next)); continue; }
      const f = row(children, next);
      tops.push(...f.tops);
      if (f.empty) { if (own !== null) tops.push(end(next)); else empty = true; }
    }
    return { tops, empty };
  }

  const pages = new Map<string, Top[]>();
  // These have the bar of the phone above them, which is white.
  const native = new Set([...(sources.get('app/_layout.tsx') ?? '').matchAll(/<Stack\.Screen name="([^"]+)" options=\{\{[^}]*headerShown: true/g)].map(m => `app/${m[1]}.tsx`));
  for (const file of [...sources.keys()].sort()) {
    if (!/^app\/.*\.tsx$/.test(file) || /\.web\.tsx$/.test(file) || native.has(file) || file === 'app/(tabs)/_layout.tsx' /* its dark part is the sidebar of a wide window, beside the page: only an Android tablet has a clock over the two, and one colour cannot serve both */) continue;
    const page = app.exported(file, 'default'), fn = page && typeof page !== 'string' ? functionOf(page) : null;
    if (!fn || !page || typeof page === 'string' || page.source.file !== file && page.source.file.startsWith('app/')) continue; // the same page under a second address
    const all = returns(fn).flatMap(node => { const at: Here = { source: page.source, node, by: null }; return first(at, { ground: null, at: place(page.source, node), scrolls: false, behind: null, clocks: clocksIn(at), way: [], trail: [] }).tops; });
    pages.set(file, all.filter((top, i) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(top)) === i));
  }
  return pages;
}

const named = (pages: Map<string, Top[]>, wrong: (top: Top) => boolean) => [...pages].flatMap(([file, tops]) => [...new Set(tops.filter(wrong).map(top => (top.at.startsWith(`${file}:`) ? top.at : `${file}: ${top.at}`)))]);
/** A dark top, and nothing asks for the light clock. */
const forgotten = (pages: Map<string, Top[]>) => named(pages, top => top.dark && top.clocks.every(clock => clock === 'dark'));
/** The light clock stays when the dark top has gone up, and the ground that comes under it is light. A second clock that is always light counts too: the phone takes the one that was mounted last, and that is the one in the photograph. */
const leftBehind = (pages: Map<string, Top[]>) => named(pages, top => top.dark && top.scrolls && !top.behind && top.clocks.some(clock => clock !== 'dark') && (!top.clocks.includes('turns') || top.clocks.includes('light')));
/** The light clock of this state goes by a condition, and whether the dark ground goes by the same one cannot be read here. */
const undecided = (pages: Map<string, Top[]>) => [...pages].filter(([, tops]) => tops.some(top => top.dark && top.clocks.includes('either') && !top.clocks.includes('light') && !top.clocks.includes('turns'))).map(([file]) => file);
/** A state of the page that is light at its top, and its clock is light too. The ground of a picture that did not load is not counted. */
const whiteOnWhite = (pages: Map<string, Top[]>) => named(pages, top => !top.dark && top.ground !== null && !/CachedImage\.tsx:\d+$/.test(top.at) && top.clocks.length > 0 && top.clocks.every(clock => clock === 'light'));
/** A light clock is asked for, and this reader sees no dark top: either there is none, or it is drawn in a way that has to be learnt here. */
const unseen = (pages: Map<string, Top[]>) => [...pages].filter(([, tops]) => tops.some(top => top.clocks.some(clock => clock !== 'dark')) && !tops.some(top => top.dark)).map(([file]) => file);

/** A small app: the shared parts as they are, and one page. */
const SHARED: Array<[string, string]> = [
  ['src/theme/brand.ts', "export const color = { ink: '#141416', paper: '#FFFFFF' } as const; export const brand = { ink: color.ink, paper: color.paper } as const;"],
  ['src/FrontStatusBar.tsx', "import { StatusBar } from 'expo-status-bar'; export function FrontStatusBar(props) { return useOnScreen() ? <StatusBar {...props} /> : null; }"],
  ['src/DarkPage.tsx', `import { FrontStatusBar } from './FrontStatusBar.tsx'; import { brand } from './theme/brand.ts';
    export function DarkPage({ children, ...area }) { return <SafeAreaView {...area}><FrontStatusBar style="light" />{children}</SafeAreaView>; }
    export function DarkTop() { const { top } = useSafeAreaInsets(); return <View style={{ position: 'absolute', top: 0, left: 0, right: 0, height: top, backgroundColor: brand.ink }}><FrontStatusBar style="light" /></View>; }
    export function PageClock({ past, over = 'light' }) { return <><FrontStatusBar style={past ? 'dark' : over} />{past ? <View /> : null}</>; }
    export function PhotoTop() { const say = useContext(PhotoEnd); if (!say) return <FrontStatusBar style="light" />; return <View style={StyleSheet.absoluteFill} />; }
    export function PhotoScroll({ photoHeight, onScroll, ...scroll }) { const [gone, setGone] = useState(false), [measured, setMeasured] = useState(0), height = photoHeight ?? measured;
      return <PhotoEnd.Provider value={setMeasured}><PageClock past={gone} /><ScrollView {...scroll} onScroll={(e) => { onScroll?.(e); setGone(height > 0 && e.nativeEvent.contentOffset.y > height); }} /></PhotoEnd.Provider>; }`],
  ['src/useHeroClock.ts', 'export function useHeroClock() { const [past, setPast] = useState(false); const onScroll = (event) => setPast(event.nativeEvent.contentOffset.y > 300); return { onScroll, past }; }'],
  ['src/CityPhoto.tsx', "import { brand } from './theme/brand.ts'; const s = StyleSheet.create({ box: { overflow: 'hidden', backgroundColor: brand.ink } }); export function CityPhoto({ style, children }) { return <View style={[s.box, style]}><Image style={StyleSheet.absoluteFill} />{children}</View>; }"],
  ['src/Cover.tsx', `import { CityPhoto } from './CityPhoto.tsx'; import { FrontStatusBar } from './FrontStatusBar.tsx';
    export function Cover({ header, ended }) { return <CityPhoto style={{ minHeight: 400 }}><FrontStatusBar style={ended ? 'dark' : 'light'} />{header}</CityPhoto>; }
    export function SilentCover({ children }) { return <CityPhoto><View style={{ paddingTop: insets.top }}>{children}</View></CityPhoto>; }`],
  ['src/Bar.tsx', "import { brand } from './theme/brand.ts'; const s = { bar: { position: 'absolute', top: 0 }, raised: { backgroundColor: brand.ink } }; export function Bar({ raised }) { return <View style={[s.bar, { paddingTop: insets.top }, raised && s.raised]}><Text>Name</Text></View>; }"],
];
function page(body: string, before = ''): Map<string, Top[]> {
  return topsOfPages(new Map([...SHARED, ['app/page.tsx', `import { DarkPage, DarkTop, PageClock, PhotoScroll, PhotoTop } from '../src/DarkPage.tsx'; import { FrontStatusBar } from '../src/FrontStatusBar.tsx'; import { useHeroClock } from '../src/useHeroClock.ts';
import { CityPhoto } from '../src/CityPhoto.tsx'; import { Cover, SilentCover } from '../src/Cover.tsx'; import { Bar } from '../src/Bar.tsx'; import { brand } from '../src/theme/brand.ts';
const s = StyleSheet.create({ ink: { flex: 1, backgroundColor: brand.ink }, paper: { flex: 1, backgroundColor: brand.paper }, top: { backgroundColor: '#19191C' }, button: { backgroundColor: brand.ink, borderRadius: 20 } });
export default function Page() { const { past, onScroll } = useHeroClock(); ${before} return ${body}; }`]]));
}
const count = (find: typeof forgotten, all: Array<[string, string?]>) => all.map(([body, before]) => find(page(body, before)).length);

test('a dark top without a light clock is found, wherever it is drawn', () => {
  assert.deepEqual(count(forgotten, [
    ['<View style={s.ink}><Text>Hello</Text></View>'], // the whole page
    ['<View style={s.paper}><View style={[s.top, { paddingTop: insets.top }]} /></View>'], // only its head
    ['<View style={s.paper}><SilentCover /></View>'], // a photograph out of a shared part
    ['<View style={s.paper}><ScrollView><SilentCover /></ScrollView></View>'],
    ['<View style={s.paper}><FlatList data={rows} ListHeaderComponent={<SilentCover />} /></View>'],
    ['<View style={s.ink}><FrontStatusBar style="dark" /></View>'],
    ['<View style={s.paper}><FrontStatusBar style="dark" /><Text /></View>', 'if (loading) return <View style={s.ink}><ActivityIndicator /></View>;'], // while it waits
    ['<View style={s.ink}><FrontStatusBar style="light" /></View>', 'if (loading) return <View style={s.ink}><ActivityIndicator /></View>;'],
    ['<View style={s.ink}><Modal><FrontStatusBar style="light" /></Modal><Text /></View>'], // asked for only while the other window is open
    ["<LinearGradient colors={[brand.ink, '#303036']} style={{ flex: 1 }}><Text /></LinearGradient>"],
  ]), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(count(forgotten, [
    ['<View style={s.ink}><FrontStatusBar style="light" /><Text>Hello</Text></View>'], ['<DarkPage style={s.ink} edges={["top"]}><Text /></DarkPage>'],
    ['<View style={s.paper}><SilentCover><FrontStatusBar style="light" /></SilentCover></View>'], ['<View style={s.paper}><Cover /></View>'], ['<View style={s.paper}><CityPhoto><PhotoTop /></CityPhoto></View>'],
    ['<View style={s.paper}><View style={{ paddingTop: insets.top }}><View style={s.top} /></View></View>'], ['<View style={s.paper}><Pressable style={s.button} /></View>'], ['<View style={s.paper}><ScrollView contentContainerStyle={{ paddingTop: insets.top }}><SilentCover /></ScrollView></View>'], // dark, but below the clock
  ]), [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('a light clock that stays when the dark top has scrolled away is found', () => {
  assert.deepEqual(count(leftBehind, [
    ['<View style={s.paper}><ScrollView><Cover /><Text /></ScrollView></View>'],
    ['<ScrollView style={s.paper}><Cover header={<Text>Name</Text>} /></ScrollView>'],
    ['<View style={s.paper}><FlatList data={rows} ListHeaderComponent={<Cover />} /></View>'],
    ['<View style={s.paper}><ScrollView><Cover ended={ended} /></ScrollView></View>', 'const [ended] = useState(false);'], // dark for another reason than the scrolling
    ['<View style={s.paper}><FrontStatusBar style="light" /><ScrollView><View style={[s.top, { paddingTop: insets.top }]} /></ScrollView></View>'],
    ['<View style={s.paper}><ScrollView onScroll={onScroll}><Cover /></ScrollView><Bar raised={open} /></View>', 'const [open] = useState(false);'],
    ['<View style={s.ink}><ScrollView><Cover /><View style={s.paper} /></ScrollView></View>'], // a white sheet comes up over the ink
    ['<PhotoScroll style={s.paper}><SilentCover /></PhotoScroll>'], // nothing in it says how tall the photograph is, so the clock never turns
    ['<View style={s.paper}><PageClock past={past} /><ScrollView onScroll={onScroll}><Cover /></ScrollView></View>'], // the clock in the cover is mounted after the one that turns, and stays
    ['<View style={s.paper}><PageClock past={past} /><ScrollView onScroll={onScroll}><SilentCover><PhotoTop /></SilentCover></ScrollView></View>'], // a `<PhotoTop />` outside a `<PhotoScroll>` is such a clock
  ]), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(count(leftBehind, [
    ['<View style={s.paper}><Cover /><ScrollView><Text /></ScrollView></View>'], // it stays where it is
    ['<PhotoScroll style={s.paper}><SilentCover><PhotoTop /></SilentCover></PhotoScroll>'], ['<PhotoScroll photoHeight={400} style={s.paper}><SilentCover /></PhotoScroll>'], ['<PhotoScroll photoHeight={400} style={s.paper}><SilentCover><PhotoTop /></SilentCover></PhotoScroll>'], ['<View style={s.paper}><PageClock past={past} /><ScrollView onScroll={onScroll}><SilentCover /></ScrollView></View>'],
    ["<View style={s.paper}><FrontStatusBar style={past ? 'dark' : 'light'} /><ScrollView onScroll={onScroll}><SilentCover /></ScrollView></View>"],
    ['<View style={s.paper}><ScrollView><Cover /></ScrollView><DarkTop /></View>'], ['<View style={s.paper}><ScrollView onScroll={onScroll}><Cover /></ScrollView><Bar raised={past} /></View>'], // the ground under it stays dark
    ['<View style={s.ink}><ScrollView><Cover /></ScrollView></View>'], ['<View style={s.paper}><ScrollView><Cover ended /></ScrollView></View>'],
  ]), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('a light clock on a light state of a page, and one that goes by a condition, are found', () => {
  const waiting = 'if (loading) return <DarkPage style={s.ink}><ActivityIndicator /></DarkPage>;';
  assert.deepEqual(count(whiteOnWhite, [['<View style={s.paper}><FrontStatusBar style="light" /><Text /></View>', waiting], ['<View style={s.paper}><Text /></View>', waiting]]), [1, 0]);
  assert.deepEqual(count(undecided, [['<View style={s.ink}>{open && <FrontStatusBar style="light" />}<Text /></View>'], ["<View style={s.ink}><FrontStatusBar style={open ? 'light' : 'dark'} /><Text /></View>"], ['<View style={s.ink}><SilentCover>{open ? <PhotoTop /> : null}</SilentCover></View>'], ['<View style={s.ink}><FrontStatusBar style="light" /><Text /></View>']]), [1, 1, 1, 0]);
});

const SOURCES = appSources(), PAGES = topsOfPages(SOURCES);

test('the reader knows the dark tops of the app', () => {
  const dark = [...PAGES].filter(([, tops]) => tops.some(top => top.dark)).map(([file]) => file);
  assert.ok(dark.length >= 90, `it finds the dark pages: ${dark.length} of ${PAGES.size}`);
  // The passport book has a `BookBar`, which gets an ink ground once the page has moved up.
  const chosen = [...SOURCES].filter(([file, text]) => file !== 'src/features/passport/book.tsx' && /const [A-Z]\w* = [^=;\n]*\? *\w*(ScrollView|List|Scroll) *:/.test(text)).map(([file]) => file);
  assert.deepEqual(chosen, [], 'a scrolling part that is chosen by a name of its own is not followed: write both tags out, `form ? <FormScrollView> : <ScrollView>`');
  assert.deepEqual(unseen(PAGES), [], 'these ask for a light clock, and no dark top was found: teach this test how it is drawn, or take the light clock away');
});

test('every page with a dark top asks for a light clock', () => {
  assert.deepEqual(forgotten(PAGES), [], 'put <PhotoTop /> or <FrontStatusBar style="light" /> into the dark part');
});

test('no light clock stays over a page whose dark top has scrolled away', () => {
  assert.deepEqual(leftBehind(PAGES), [], 'take <PhotoScroll> with <PhotoTop /> in the photograph, <PageClock past={past} /> with useHeroClock, or <DarkTop /> after the scrolling part');
});

/** Read by hand on 2026-12-30: the ground and the clock go by the same condition. Discover: a photograph of the city or the orange; Media: Watch and Gems or the Grid; Search: its start or the answers;
 *  Telegraph: the scheme of the phone (`TelegraphClock`); the notice of a trip: a bar of the page above it or not; the layout: the video of a thread, full screen or not (it is named above until it asks for a clock). */
const SAME_CONDITION = ['app/_layout.tsx', 'app/(tabs)/discovery.tsx', 'app/(tabs)/media.tsx', 'app/(tabs)/messages.tsx', 'app/messages/[id].tsx', 'app/messages/conversation-tools.tsx', 'app/messages/nearby.tsx', 'app/messages/recap-curation.tsx', 'app/search.tsx', 'app/trip/[id]/recap.tsx', 'app/trip/chat.tsx'];
/** The page is ink until the stamp is there, and the stamp brings its own dark top. It says so in a way that is not read here. */
const DARK_UNTIL_THEN: Array<[string, string]> = [['app/stamp/[stampId].tsx', '!(stamp && !loading) && styles.dark']];

test('a light clock lies on a dark ground in every state of a page', () => {
  assert.deepEqual(whiteOnWhite(PAGES).filter(at => !DARK_UNTIL_THEN.some(([file, says]) => at.startsWith(`${file}:`) && SOURCES.get(file)?.includes(says))), [], 'this state is light at its top: let the light clock go with the dark one');
  assert.deepEqual(undecided(PAGES).filter(file => !SAME_CONDITION.includes(file)), [], 'the light clock is not always there: ask for it wherever the ground is dark, or read that both go by the same condition and add the page above');
});
