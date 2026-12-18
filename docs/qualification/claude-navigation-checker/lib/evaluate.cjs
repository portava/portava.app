'use strict';
const { ts, unwrap, isFunctionLike, propName, lineOf, oneLine, splitName } = require('./common.cjs');
const SK = ts.SyntaxKind;

/**
 * Static evaluator for navigation targets. It returns every value an expression can take:
 *   { k:'str', parts:[{lit}|{hole,...}], origin }   text, with runtime values as holes
 *   { k:'obj'|'arr'|'fn', node, env }               literal object, array or function
 *   { k:'null' }                                    null, undefined or false
 *   { k:'un', reason, node }                        not knowable from source, with the reason
 * Deep mode follows parameters to callers, props to JSX usages and typed properties to the
 * places that assign them. Shallow mode (used for ids inside a path) stops at constants.
 */
class Evaluator {
  constructor(prog, index, config) {
    Object.assign(this, { checker: prog.checker, relOf: prog.relOf, ix: index, config });
    this.memo = new Map(); this.returnCache = new Map(); this.spreadCache = new Map(); this.origins = new Set(); this.max = config.limits.alternatives; this.maxDepth = config.limits.depth;
  }

  loc(node) { const sf = node.getSourceFile(); return { file: this.relOf(sf), line: lineOf(sf, node.getStart()) }; }
  un(reason, node, extra) { return [{ k: 'un', reason, node, ...extra }]; }
  str(text, node) { this.origins.add(node); return { k: 'str', parts: [{ lit: text }], origin: this.loc(node) }; }

  sym(node) {
    let s = this.checker.getSymbolAtLocation(node);
    if (s && node.parent && ts.isShorthandPropertyAssignment(node.parent)) s = this.checker.getShorthandAssignmentValueSymbol(node.parent) || s;
    if (s && s.flags & ts.SymbolFlags.Alias) { const a = this.checker.getAliasedSymbol(s); if (a && a.declarations && a.declarations.length) return a; }
    return s;
  }
  decl(node) { const s = this.sym(node); return s ? s.valueDeclaration || (s.declarations && s.declarations[0]) : undefined; }

  /** { module, name } when an identifier was imported from a package or file that is named in source. */
  importOf(node) {
    const s = this.checker.getSymbolAtLocation(node); const d = s && s.declarations && s.declarations[0];
    if (!d) return null;
    if (ts.isImportSpecifier(d)) return { module: d.parent.parent.parent.moduleSpecifier.text, name: (d.propertyName || d.name).text };
    if (ts.isImportClause(d)) return { module: d.parent.moduleSpecifier.text, name: 'default' };
    if (ts.isNamespaceImport(d)) return { module: d.parent.parent.moduleSpecifier.text, name: '*' };
    return null;
  }

  /** The function a declaration or expression stands for, looking through memo/useCallback/forwardRef. */
  fnOf(n, depth = 0) {
    if (!n || depth > 8) return null;
    n = unwrap(n);
    if (isFunctionLike(n)) return n;
    if (ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) return this.fnOf(n.initializer, depth + 1);
    if (ts.isExportAssignment(n)) return this.fnOf(n.expression, depth + 1);
    if (ts.isShorthandPropertyAssignment(n)) return this.fnOf(this.decl(n.name), depth + 1);
    if (ts.isCallExpression(n) && this.config.functionWrappers.includes(callName(n))) return this.fnOf(n.arguments[0], depth + 1);
    if (ts.isIdentifier(n)) return this.fnOf(this.decl(n), depth + 1);
    return null;
  }

  /** How a function is attached to the program: by name, as a JSX prop, as a callback argument, ... */
  ownerOf(fn) {
    let n = fn;
    while (n.parent) {
      const p = n.parent;
      if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) { n = p; continue; }
      if (ts.isCallExpression(p) && p.arguments[0] === n && this.config.functionWrappers.includes(callName(p))) { n = p; continue; }
      if (ts.isConditionalExpression(p) && p.condition !== n) { n = p; continue; }
      break;
    }
    const p = n.parent;
    if (isFunctionLike(n) && ts.isFunctionDeclaration(n)) return { kind: 'named', name: n.name ? n.name.text : 'default', decl: n };
    if (!p) return { kind: 'other' };
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return { kind: 'named', name: p.name.text, decl: p };
    if (ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent)) return { kind: 'jsxProp', attr: p.parent };
    if (ts.isCallExpression(p)) return { kind: 'callback', call: p, index: p.arguments.indexOf(n) };
    if (ts.isPropertyAssignment(p)) return { kind: 'property', name: propName(p.name), node: p };
    return { kind: 'other' };
  }

  sameFn(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    // X.tsx and X.web.tsx export the same component name; imports resolve to the base file
    const key = (f) => { const o = this.ownerOf(f); const nm = splitName(this.relOf(f.getSourceFile())); return o.kind === 'named' && nm ? `${nm.base}#${o.name}` : null; };
    const k = key(a); return k !== null && k === key(b);
  }
  callers(fn, name) { return (this.ix.calls.get(name) || []).filter((c) => this.sameFn(this.fnOf(calleeId(c)), fn)); }
  usages(fn, name) {
    const direct = (this.ix.jsx.get(name) || []).filter((e) => this.sameFn(this.fnOf(tagId(e)), fn));
    return direct;
  }

  // ── main entry ────────────────────────────────────────────────────────────
  evaluate(node, env = new Map(), ctx = { depth: 0, stack: new Set(), shallow: false }) {
    node = unwrap(node);
    if (!node) return [{ k: 'null' }];
    if (ctx.depth > this.maxDepth) return this.un('depth-limit', node);
    const cacheable = env.size === 0 && ctx.stack.size === 0;
    if (cacheable && this.memo.has(node) && this.memo.get(node)[+ctx.shallow]) return this.memo.get(node)[+ctx.shallow];
    if (ctx.stack.has(node)) return this.un('recursive', node);
    const stack = new Set(ctx.stack); stack.add(node);
    let out = this.step(node, env, { ...ctx, depth: ctx.depth + 1, stack });
    out = dedupe(out);
    if (out.length > this.max) out = [...out.slice(0, this.max), ...this.un('too-many-alternatives', node)];
    if (cacheable) { const m = this.memo.get(node) || []; m[+ctx.shallow] = out; this.memo.set(node, m); }
    return out;
  }

  step(n, env, ctx) {
    if (ts.isStringLiteralLike(n)) return [this.str(n.text, n)];
    if (ts.isNumericLiteral(n)) return [this.str(n.text, n)];
    if (ts.isTemplateExpression(n)) return this.template(n, env, ctx);
    if (n.kind === SK.NullKeyword || n.kind === SK.FalseKeyword) return [{ k: 'null' }];
    if (ts.isIdentifier(n)) return n.text === 'undefined' ? [{ k: 'null' }] : this.identifier(n, env, ctx);
    if (ts.isObjectLiteralExpression(n)) return [{ k: 'obj', node: n, env }];
    if (ts.isArrayLiteralExpression(n)) return [{ k: 'arr', node: n, env }];
    if (isFunctionLike(n)) return [{ k: 'fn', node: n, env }];
    if (ts.isConditionalExpression(n)) return [...this.evaluate(n.whenTrue, env, ctx), ...this.evaluate(n.whenFalse, env, ctx)];
    if (ts.isAwaitExpression(n)) return this.evaluate(n.expression, env, ctx);
    if (ts.isBinaryExpression(n)) return this.binary(n, env, ctx);
    if (ts.isPropertyAccessExpression(n)) return this.property(n, env, ctx);
    if (ts.isElementAccessExpression(n)) return this.element(n, env, ctx);
    if (ts.isCallExpression(n)) return this.call(n, env, ctx);
    if (ts.isPrefixUnaryExpression(n) && n.operator === SK.ExclamationToken) return this.un('boolean', n);
    if (ts.isVoidExpression(n)) return [{ k: 'null' }];
    return this.un('unsupported-expression', n);
  }

  binary(n, env, ctx) {
    const op = n.operatorToken.kind;
    if (op === SK.QuestionQuestionToken || op === SK.BarBarToken) return [...this.evaluate(n.left, env, ctx).filter((v) => v.k !== 'null'), ...this.evaluate(n.right, env, ctx).map((v) => ({ ...v, fallback: true }))];
    if (op === SK.AmpersandAmpersandToken) return [{ k: 'null' }, ...this.evaluate(n.right, env, ctx)];
    if (op === SK.PlusToken) return this.concat([n.left, n.right], n, env, ctx);
    if (op === SK.CommaToken) return this.evaluate(n.right, env, ctx);
    return this.un('unsupported-expression', n);
  }

  template(n, env, ctx) {
    const pieces = [{ text: n.head.text }];
    for (const s of n.templateSpans) pieces.push({ expr: s.expression }, { text: s.literal.text });
    return this.join(pieces, n, env, ctx);
  }
  concat(exprs, n, env, ctx) { return this.join(exprs.map((e) => ({ expr: e })), n, env, ctx); }

  join(pieces, n, env, ctx) {
    this.origins.add(n);
    let acc = [[]]; let emptyFrom = false;
    for (const p of pieces) {
      if (p.text !== undefined) { if (p.text) acc = acc.map((a) => [...a, { lit: p.text }]); continue; }
      const vals = this.evaluate(p.expr, env, { ...ctx, shallow: true });
      const opts = vals.map((v) => this.toParts(v, p.expr, vals.length));
      if (opts.some((o) => o.length === 1 && o[0].lit === '' && vals.length > 1)) emptyFrom = true;
      const next = []; for (const a of acc) for (const o of opts) next.push([...a, ...o]);
      acc = next.length > this.max ? acc.map((a) => [...a, this.hole(p.expr)]) : next;
    }
    const origin = this.loc(n);
    return acc.map((parts) => ({ k: 'str', parts: mergeParts(parts), origin, emptyAlternative: emptyFrom && parts.some((x) => x.emptyAlt) }));
  }

  toParts(v, expr, count) {
    if (v.k === 'str') return v.parts.length === 1 && v.parts[0].lit === '' ? [{ lit: '', emptyAlt: count > 1 }] : v.parts;
    if (v.k === 'null') return [{ ...this.hole(expr), nullLiteral: true }];
    return [v.k === 'un' ? this.hole(v.node || expr, v) : this.hole(expr)];
  }

  /** A runtime value inside a path, described well enough to judge the id it carries. */
  hole(node, v = {}) {
    const e = unwrap(node);
    return { hole: true, node: e, expr: oneLine(e.getText(), 120), enc: !!v.enc, query: !!v.query, transformed: !!v.transformed, reason: v.reason || 'runtime-value' };
  }

  // ── identifiers, parameters and props ─────────────────────────────────────
  identifier(n, env, ctx) {
    const d = this.decl(n);
    if (!d) return this.un('unknown-name', n);
    if (env.has(d)) { const b = env.get(d); return b.node ? this.evaluate(b.node, b.env, ctx) : b.values; }
    if (ts.isVariableDeclaration(d)) return this.variable(d, n, env, ctx);
    if (ts.isBindingElement(d)) return this.binding(d, n, env, ctx);
    if (ts.isParameter(d)) return ctx.shallow ? this.unionOr(n, 'function-parameter') : this.param(d, [], n, ctx);
    if (isFunctionLike(d)) return [{ k: 'fn', node: d, env: new Map() }];
    if (ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)) return this.un('external-module', n);
    if (ts.isEnumMember(d) && d.initializer) return this.evaluate(d.initializer, env, ctx);
    return this.un('unsupported-declaration', n);
  }

  variable(d, n, env, ctx) {
    if (!d.initializer) {
      const loop = d.parent && d.parent.parent;
      if (loop && ts.isForOfStatement(loop)) return this.elements(this.evaluate(loop.expression, env, ctx), n, ctx);
    }
    const isConst = !!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const);
    const vals = d.initializer ? this.evaluate(d.initializer, env, ctx) : [{ k: 'null' }];
    if (isConst) return vals.length === 1 && vals[0].k === 'un' ? this.unionOr(n, vals[0].reason, { ...vals[0] }) : vals;
    const later = (this.ix.assigns.get(d.name.text) || []).filter((a) => this.decl(unwrap(a.left)) === d);
    return [...vals.filter((v) => v.k !== 'null' || !later.length), ...later.flatMap((a) => this.evaluate(a.right, env, ctx))];
  }

  binding(d, n, env, ctx) {
    const path = []; let b = d;
    while (ts.isBindingElement(b)) {
      const pat = b.parent;
      if (ts.isArrayBindingPattern(pat)) path.unshift(pat.elements.indexOf(b)); else if (b.dotDotDotToken) path.unshift('...'); else path.unshift(propName(b.propertyName || b.name));
      b = pat.parent;
    }
    const withDefault = (vals) => (d.initializer ? [...vals.filter((v) => v.k !== 'null'), ...this.evaluate(d.initializer, env, ctx)] : vals);
    if (ts.isParameter(b)) return ctx.shallow ? (env.has(b) ? withDefault(this.walkPath(this.bound(env.get(b), ctx), path, n, ctx)) : this.unionOr(n, 'function-parameter')) : withDefault(this.param(b, path, n, ctx));
    if (!ts.isVariableDeclaration(b) || !b.initializer) return this.un('unsupported-declaration', n);
    const init = unwrap(b.initializer);
    if (ts.isCallExpression(init)) {
      const name = callName(init);
      if (name === 'useState' && path.length === 1 && path[0] === 0) {
        if (ctx.shallow) return this.unionOr(n, 'component-state');
        const setter = b.name.elements[1] && b.name.elements[1].name; const initial = init.arguments[0] ? this.evaluate(init.arguments[0], env, ctx) : [{ k: 'null' }];
        const sets = setter ? (this.ix.calls.get(setter.text) || []).filter((c) => this.decl(calleeId(c)) === b.name.elements[1]) : [];
        return [...initial.map((v) => (v.k === 'fn' ? { k: 'un', reason: 'component-state', node: n } : v)), ...sets.flatMap((c) => (c.arguments[0] ? this.evaluate(c.arguments[0], env, ctx).map((v) => (v.k === 'fn' ? { k: 'un', reason: 'component-state', node: n } : v)) : [{ k: 'null' }]))];
      }
      if (/SearchParams$/.test(name)) return this.un('route-parameter', n);
    }
    return withDefault(this.walkPath(this.evaluate(init, env, ctx), path, n, ctx));
  }
  bound(b, ctx) { return b.node ? this.evaluate(b.node, b.env, ctx) : b.values; }

  walkPath(vals, path, n, ctx) {
    for (const key of path) vals = vals.flatMap((v) => (typeof key === 'number' ? (v.k === 'arr' && v.node.elements[key] ? this.evaluate(v.node.elements[key], v.env, ctx) : this.un('runtime-value', n)) : this.getProp(v, key, n, ctx)));
    return vals;
  }

  getProp(v, name, n, ctx) {
    if (v.k === 'null') return [{ k: 'null' }];
    if (v.k !== 'obj') return this.un(v.k === 'un' ? v.reason : 'runtime-value', n);
    // `state = { ...state, x }` spreads an object into itself
    if (ctx.stack.has(v.node) || ctx.depth > this.maxDepth) return this.un('recursive', n);
    ctx = { ...ctx, depth: ctx.depth + 1, stack: new Set(ctx.stack).add(v.node) };
    for (const p of [...v.node.properties].reverse()) {
      if (ts.isSpreadAssignment(p)) {
        const s = this.evaluate(p.expression, v.env, ctx);
        const hit = s.filter((x) => x.k !== 'null').flatMap((x) => this.getProp(x, name, n, ctx)).filter((x) => x.k !== 'null');
        if (hit.length) return s.some((x) => x.k === 'null') ? [...hit, { k: 'null' }] : hit;
      } else if (propName(p.name) === name) {
        if (ts.isPropertyAssignment(p)) return this.evaluate(p.initializer, v.env, ctx);
        if (ts.isShorthandPropertyAssignment(p)) return this.identifier(p.name, v.env, ctx);
        return [{ k: 'fn', node: p, env: v.env }];
      }
    }
    return [{ k: 'null' }];
  }

  /** A function parameter in deep mode: look at who calls the function, and with what. */
  param(p, path, n, ctx) {
    const fn = p.parent; const idx = fn.parameters.indexOf(p); const owner = this.ownerOf(fn); const env = new Map();
    if (owner.kind === 'named') {
      const uses = idx === 0 ? this.usages(fn, owner.name) : [];
      if (uses.length && path.length) return uses.flatMap((u) => this.walkPath(this.attr(u, path[0], n, ctx), path.slice(1), n, ctx));
      const calls = this.callers(fn, owner.name);
      if (calls.length) return calls.flatMap((c) => this.walkPath(c.arguments[idx] ? this.evaluate(c.arguments[idx], env, ctx) : [{ k: 'null' }], path, n, ctx));
      const asProp = (this.ix.identAttrs.get(owner.name) || []).filter((a) => this.sameFn(this.fnOf(a.initializer.expression), fn));
      if (asProp.length) return asProp.flatMap((a) => this.walkPath(this.propCalls(a, idx, n, ctx), path, n, ctx));
      return this.un('function-parameter-without-visible-caller', n);
    }
    if (owner.kind === 'jsxProp') {
      const el = owner.attr.parent.parent; const name = owner.attr.name.getText();
      if (name === 'renderItem' && path[0] === 'item') {
        const data = this.attr(el, 'data', n, ctx);
        return this.walkPath(this.elements(data, n, ctx), path.slice(1), n, ctx);
      }
      return this.walkPath(this.propCalls(owner.attr, idx, n, ctx), path, n, ctx);
    }
    if (owner.kind === 'callback') {
      const c = unwrap(owner.call.expression);
      if (ts.isPropertyAccessExpression(c) && idx === 0 && owner.index === 0 && ARRAY_CALLBACKS.has(c.name.text)) return this.walkPath(this.elements(this.evaluate(c.expression, env, ctx), n, ctx), path, n, ctx);
      return this.un('runtime-callback', n);
    }
    return this.un('function-parameter-without-visible-caller', n);
  }

  attr(el, name, n, ctx) {
    let spread = false;
    for (const a of el.attributes.properties) {
      if (ts.isJsxSpreadAttribute(a)) { spread = true; continue; }
      if (a.name.getText() !== name) continue;
      if (!a.initializer) return this.un('boolean', n);
      return this.evaluate(ts.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer, new Map(), ctx);
    }
    return spread ? this.un('spread-props', n) : [{ k: 'null' }];
  }

  /** <Child onNavigate={(href) => ...}/> : find where Child calls onNavigate(...) and read the argument. */
  propCalls(attr, idx, n, ctx, depth = 0) {
    const el = attr.parent.parent; const name = attr.name.getText(); const fn = this.fnOf(tagId(el));
    if (!fn) return this.un('event-from-library-component', n);
    if (depth > 6) return this.un('depth-limit', n);
    const sites = this.propSites(fn, name);
    const out = [];
    for (const c of this.ix.calls.get(sites.local) || []) if (sites.isProp(calleeId(c))) out.push(...(c.arguments[idx] ? this.evaluate(c.arguments[idx], new Map(), ctx) : [{ k: 'null' }]));
    for (const a of this.ix.identAttrs.get(sites.local) || []) if (sites.isProp(unwrap(a.initializer.expression))) out.push(...this.propCalls(a, idx, n, ctx, depth + 1));
    for (const el2 of this.spreads(fn)) if (!el2.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText() === name)) out.push(...this.propCalls({ name: attr.name, parent: { parent: el2 } }, idx, n, ctx, depth + 1));
    return out.length ? dedupe(out) : this.un('component-callback-not-called-directly', n);
  }
  /** Child elements that receive this component's props through {...props} or {...rest}. */
  spreads(fn) {
    if (!this.spreadCache.has(fn)) {
      const p = fn.parameters[0]; const ids = new Set(); const found = [];
      if (p && ts.isIdentifier(p.name)) ids.add(p.name.text); else if (p && ts.isObjectBindingPattern(p.name)) for (const e of p.name.elements) if (e.dotDotDotToken) ids.add(e.name.getText());
      if (ids.size && fn.body) { const visit = (x) => { if (ts.isJsxSpreadAttribute(x) && ts.isIdentifier(unwrap(x.expression)) && ids.has(unwrap(x.expression).text)) found.push(x.parent.parent); ts.forEachChild(x, visit); }; visit(fn.body); }
      this.spreadCache.set(fn, found);
    }
    return this.spreadCache.get(fn);
  }
  propSites(fn, name) {
    const p = fn.parameters[0]; let local = name; let el = null;
    if (p && ts.isObjectBindingPattern(p.name)) { el = p.name.elements.find((e) => propName(e.propertyName || e.name) === name); if (el && ts.isIdentifier(el.name)) local = el.name.text; }
    return { local, isProp: (id) => { if (!id) return false; const d = this.decl(id); if (el) return d === el; const q = id.parent; return !!(p && q && ts.isPropertyAccessExpression(q) && q.name === id && this.decl(unwrap(q.expression)) === p); } };
  }

  elements(vals, n, ctx) {
    return vals.flatMap((v) => (v.k === 'arr' ? v.node.elements.flatMap((e) => (ts.isSpreadElement(e) ? this.elements(this.evaluate(e.expression, v.env, ctx), n, ctx) : this.evaluate(e, v.env, ctx))) : v.k === 'null' ? [] : this.un(v.reason || 'runtime-list', n)));
  }

  // ── member access ─────────────────────────────────────────────────────────
  property(n, env, ctx) {
    const base = this.evaluate(n.expression, env, ctx); const name = n.name.text;
    const known = base.filter((v) => v.k === 'obj').flatMap((v) => this.getProp(v, name, n, ctx).map((x) => (v.viaProducer && x.k !== 'null' ? { ...x, viaProducer: true } : x)));
    if (base.length && base.every((v) => v.k === 'obj' || v.k === 'null')) return known;
    if (ctx.shallow) return [...known, ...this.unionOr(n, reasonOf(base))];
    const produced = this.producers(n, ctx);
    if (known.length || produced.length) return [...known, ...produced];
    return this.unionOr(n, reasonOf(base));
  }

  /** Places in shipped source that assign this typed property, e.g. every `detailRoute:` of the same interface. */
  producers(n, ctx) {
    const name = n.name.text; const s = this.checker.getSymbolAtLocation(n.name);
    if (!s || !s.declarations) return [];
    const decls = new Set(s.declarations); const out = [];
    for (const pa of this.ix.props.get(name) || []) {
      if (!decls.has(pa) && !this.assignsTo(pa, name, decls)) continue;
      const vals = ts.isPropertyAssignment(pa) ? this.evaluate(pa.initializer, new Map(), ctx) : this.identifier(pa.name, new Map(), ctx);
      out.push(...vals.filter((v) => v.k !== 'null').map((v) => ({ ...v, viaProducer: true })));
      if (out.length > this.max) break;
    }
    return out;
  }
  assignsTo(pa, name, decls) {
    const t = this.checker.getContextualType(pa.parent); if (!t) return false;
    const types = t.isUnion && t.isUnion() ? t.types : [t];
    return types.some((x) => { const ps = this.checker.getPropertyOfType(x, name); return ps && ps.declarations && ps.declarations.some((d) => decls.has(d)); });
  }

  element(n, env, ctx) {
    const base = this.evaluate(n.expression, env, ctx); const key = this.evaluate(n.argumentExpression, env, { ...ctx, shallow: true });
    const keys = key.every((k) => k.k === 'str' && k.parts.every((p) => p.lit !== undefined)) ? key.map((k) => k.parts.map((p) => p.lit).join('')) : null;
    return base.flatMap((v) => {
      if (v.k === 'arr') return this.elements([v], n, ctx);
      if (v.k !== 'obj') return this.unionOr(n, v.reason || 'runtime-value');
      if (keys) return keys.flatMap((k) => this.getProp(v, k, n, ctx));
      return v.node.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? this.evaluate(p.initializer, v.env, ctx) : this.un('runtime-value', n)));
    });
  }

  // ── calls ─────────────────────────────────────────────────────────────────
  call(n, env, ctx) {
    const c = unwrap(n.expression); const name = callName(n); const arg = n.arguments[0];
    if (ts.isIdentifier(c)) {
      if (name === 'encodeURIComponent' || name === 'encodeURI') return this.evaluate(arg, env, { ...ctx, shallow: true }).map((v) => (v.k === 'str' && v.parts.every((p) => p.lit !== undefined) ? { ...v, parts: [{ lit: encodeURIComponent(v.parts.map((p) => p.lit).join('')) }] } : { k: 'un', reason: 'runtime-value', node: v.node || arg, enc: true }));
      if (name === 'String' && arg) return this.evaluate(arg, env, ctx);
      if (name === 'useMemo') { const f = this.fnOf(arg); return f ? this.returns(f, env, ctx) : this.un('runtime-call', n); }
      if (name === 'useCallback' && arg) return this.evaluate(arg, env, ctx);
    }
    if (ts.isPropertyAccessExpression(c)) {
      if (ARRAY_PICKS.has(name)) { const vals = this.evaluate(c.expression, env, ctx); if (vals.some((v) => v.k === 'arr')) return this.elements(vals, n, ctx); }
      if (name === 'join' && arg && ts.isStringLiteralLike(arg)) {
        const a = this.evaluate(c.expression, env, ctx);
        if (a.length === 1 && a[0].k === 'arr') { const pieces = []; a[0].node.elements.forEach((e, i) => { if (i) pieces.push({ text: arg.text }); pieces.push({ expr: e }); }); return this.join(pieces, n, a[0].env, ctx); }
      }
      if (name === 'toString' && this.isSearchParams(c.expression)) return this.un('query-builder', n, { query: true });
      if (STRING_OPS.has(name)) {
        const r = this.evaluate(c.expression, env, ctx);
        return r.map((v) => (v.k === 'str' && (name === 'trim' || name === 'toString') ? v : v.k === 'null' ? v : { k: 'un', reason: 'text-transformation', node: n, transformed: true }));
      }
    }
    const fn = this.fnOf(c);
    if (fn && fn.body) {
      const next = new Map(env);
      fn.parameters.forEach((p, i) => next.set(p, n.arguments[i] ? { node: n.arguments[i], env } : p.initializer ? { node: p.initializer, env: new Map() } : { values: [{ k: 'null' }] }));
      const vals = this.returns(fn, next, ctx);
      return vals.length ? vals : this.un('runtime-call', n);
    }
    // a function kept in a lookup table: ROUTES[kind](id)
    if (!ts.isPropertyAccessExpression(c) || !ctx.shallow) {
      const held = ts.isIdentifier(c) || ts.isElementAccessExpression(c) ? this.evaluate(c, env, ctx).filter((v) => v.k === 'fn' && v.node.body) : [];
      if (held.length) return held.flatMap((v) => { const next = new Map(v.env || []); v.node.parameters.forEach((p, i) => next.set(p, n.arguments[i] ? { node: n.arguments[i], env } : { values: [{ k: 'null' }] })); return this.returns(v.node, next, ctx); });
    }
    return this.unionOr(n, 'runtime-call');
  }
  isSearchParams(e) { e = unwrap(e); if (ts.isNewExpression(e)) return e.expression.getText() === 'URLSearchParams'; const d = ts.isIdentifier(e) ? this.decl(e) : null; return !!(d && ts.isVariableDeclaration(d) && d.initializer && this.isSearchParams(d.initializer)); }

  returns(fn, env, ctx) {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return this.evaluate(fn.body, env, ctx);
    const out = [];
    for (const r of this.returnsOf(fn)) out.push(...(r.expression ? this.evaluate(r.expression, env, ctx) : [{ k: 'null' }]));
    return out;
  }

  /** Return statements of one function, found without recursion so large screens cannot overflow the stack. */
  returnsOf(fn) {
    if (!this.returnCache.has(fn)) {
      const found = []; const todo = [fn.body];
      while (todo.length) { const x = todo.pop(); if (ts.isReturnStatement(x)) { found.push(x); continue; } if (isFunctionLike(x) || ts.isExpressionStatement(x) || ts.isVariableStatement(x)) continue; const kids = []; ts.forEachChild(x, (c) => { kids.push(c); }); todo.push(...kids.reverse()); }
      this.returnCache.set(fn, found);
    }
    return this.returnCache.get(fn);
  }

  /** If the type is a small set of fixed strings, enumerate them instead of giving up. */
  unionOr(n, reason, extra = {}) {
    const t = this.checker.getTypeAtLocation(n); const parts = t && (t.isUnion() ? t.types : [t]);
    const real = parts && parts.filter((x) => !(x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
    if (real && real.length && real.length <= this.config.limits.literalUnion && real.every((x) => x.isStringLiteral())) return real.map((x) => ({ ...this.str(x.value, n), fromType: true }));
    return [{ k: 'un', node: n, ...extra, reason }];
  }
}

const ARRAY_CALLBACKS = new Set(['map', 'forEach', 'filter', 'find', 'flatMap', 'some', 'every']);
const ARRAY_PICKS = new Set(['find', 'at', 'pop', 'shift']);
const STRING_OPS = new Set(['replace', 'replaceAll', 'trim', 'slice', 'substring', 'toLowerCase', 'toUpperCase', 'split', 'toString', 'concat']);
const reasonOf = (vals) => (vals.find((v) => v.k === 'un') || { reason: 'server-or-state-data' }).reason;

function callName(c) { const e = unwrap(c.expression); return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ''; }
function calleeId(c) { const e = unwrap(c.expression); return ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : e; }
function tagId(el) { return ts.isPropertyAccessExpression(el.tagName) ? el.tagName.name : el.tagName; }
function mergeParts(parts) {
  const out = [];
  for (const p of parts) { const last = out[out.length - 1]; if (p.lit !== undefined && last && last.lit !== undefined) out[out.length - 1] = { lit: last.lit + p.lit, emptyAlt: last.emptyAlt || p.emptyAlt }; else out.push(p); }
  return out;
}
function keyOf(v) { return v.k === 'str' ? `s${v.parts.map((p) => (p.lit !== undefined ? p.lit : `\0${p.expr}`)).join('')}|${v.origin.file}:${v.origin.line}` : v.k === 'un' ? `u${v.reason}|${v.node ? v.node.pos : ''}|${v.node ? v.node.getSourceFile().fileName : ''}` : v.k === 'null' ? 'n' : v; }
function dedupe(vals) { const seen = new Set(); return vals.filter((v) => { const k = keyOf(v); if (seen.has(k)) return false; seen.add(k); return true; }); }

module.exports = { Evaluator, callName, calleeId, tagId };
