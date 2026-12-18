'use strict';
const path = require('path');

/**
 * Resolves JSX tags, components, props and constants over one TypeScript program.
 * "env" is how a component is being rendered: { comp, call: { el, env } } for a
 * known call site, or { comp, call: null } when the caller is not yet chosen.
 */
class Model {
  constructor({ ts, program, checker, root, files }) {
    Object.assign(this, { ts, program, checker, root });
    /** Excluded files still show which shared components are on screen, but none of their controls are judged. */
    this.graphOnly = new Set(files.filter((f) => f.cls === 'excluded').map((f) => f.rel));
    this.production = new Map(files.map((f) => [path.resolve(f.abs), f.rel]));
    this.comps = new Map();
    this.sites = new Map();
    this.refs = new Map();
    this.elements = [];
    this.sourceFiles = program.getSourceFiles().filter((s) => this.production.has(path.resolve(s.fileName)));
    this.#index();
  }

  rel(node) { const sf = node.getSourceFile(); return this.production.get(path.resolve(sf.fileName)) ?? path.relative(this.root, sf.fileName); }
  line(node) { const sf = node.getSourceFile(); return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1; }
  at(node) { return `${this.rel(node)}:${this.line(node)}`; }
  text(node) { return node.getText().replace(/\s+/g, ' ').trim(); }
  opening(el) { return this.ts.isJsxElement(el) ? el.openingElement : el; }

  unwrap(e) {
    const ts = this.ts;
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression?.(e) || ts.isTypeAssertionExpression(e))) e = e.expression;
    return e;
  }

  /** Follows imports to a declaration, or names the package it comes from. */
  resolveName(id) {
    const ts = this.ts;
    let s = this.checker.getSymbolAtLocation(id);
    if (id.parent && ts.isShorthandPropertyAssignment(id.parent)) s = this.checker.getShorthandAssignmentValueSymbol(id.parent) ?? s;
    const seen = new Set();
    // A type import may share its name with a local component; the local value wins.
    const own = s?.declarations?.find((x) => (ts.isFunctionDeclaration(x) && x.body) || ts.isVariableDeclaration(x) || ts.isClassDeclaration(x));
    if (own) return { decl: own };
    while (s && s.flags & ts.SymbolFlags.Alias && !seen.has(s)) {
      seen.add(s);
      const d = s.declarations?.[0];
      const holder = d && ts.findAncestor(d, (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n));
      const spec = holder?.moduleSpecifier?.text;
      if (spec && !spec.startsWith('.') && !spec.startsWith('@/')) {
        const name = ts.isImportSpecifier(d) || ts.isExportSpecifier(d) ? (d.propertyName ?? d.name).text : ts.isNamespaceImport(d) ? '*' : 'default';
        return { mod: spec, name };
      }
      const next = this.checker.getImmediateAliasedSymbol?.(s) ?? this.checker.getAliasedSymbol(s);
      if (!next || next === s) break;
      s = next;
    }
    const decl = s?.valueDeclaration ?? s?.declarations?.[0];
    const late = decl && this.#required(decl);
    return late ? { decl: late } : decl ? { decl } : null;
  }

  /** const { Screen } = require('./screen'), used to break an import cycle. */
  #required(d) {
    const ts = this.ts;
    if (!ts.isBindingElement(d) || !ts.isVariableDeclaration(d.parent.parent)) return null;
    const call = this.unwrap(d.parent.parent.initializer);
    if (!call || !ts.isCallExpression(call) || call.expression.getText() !== 'require' || !ts.isStringLiteralLike(call.arguments[0] ?? call)) return null;
    const file = ts.resolveModuleName(call.arguments[0].text, d.getSourceFile().fileName, this.program.getCompilerOptions(), ts.sys).resolvedModule?.resolvedFileName;
    const mod = file && this.program.getSourceFile(file)?.symbol;
    let sym = mod?.exports?.get((d.propertyName ?? d.name).getText());
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = this.checker.getAliasedSymbol(sym);
    return sym?.valueDeclaration ?? null;
  }

  /** The function behind a component declaration, through memo, forwardRef and similar wrappers. */
  componentFrom(node, depth = 0) {
    const ts = this.ts;
    if (!node || depth > 8) return null;
    node = this.unwrap(node);
    if (!node) return null;
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node.body ? { comp: this.comp(node) } : null;
    if (ts.isVariableDeclaration(node)) return this.componentFrom(node.initializer, depth + 1);
    if (ts.isExportAssignment(node)) return this.componentFrom(node.expression, depth + 1);
    if (ts.isClassDeclaration(node)) {
      const r = node.members.find((m) => ts.isMethodDeclaration(m) && m.name.getText() === 'render');
      return r ? { comp: this.comp(r, node.name?.text) } : null;
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return this.tagTarget(node, { comp: null, call: null }, depth + 1);
    if (ts.isConditionalExpression(node)) {
      const o = [this.componentFrom(node.whenTrue, depth + 1), this.componentFrom(node.whenFalse, depth + 1)].filter(Boolean);
      return o.length ? { multi: o } : null;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (/createAnimatedComponent$/.test(callee) || /(^|\.)(memo|forwardRef|observer|lazy|assign)$/.test(callee) || /^with[A-Z]/.test(callee)) return this.componentFrom(node.arguments[0], depth + 1);
    }
    return null;
  }

  comp(fn, name) {
    const ts = this.ts;
    if (this.comps.has(fn)) return this.comps.get(fn);
    if (!name) name = this.fnName(fn) ?? 'anonymous';
    const c = { fn, name, rel: this.rel(fn), id: `${this.rel(fn)}#${name}` };
    this.comps.set(fn, c);
    return c;
  }

  fnName(fn) {
    const ts = this.ts;
    if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
    let p = fn.parent;
    while (p && (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p))) p = p.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isExportAssignment(p)) return 'default';
    if (ts.canHaveModifiers?.(fn) && ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return 'default';
    return null;
  }

  isFn(n) { const ts = this.ts; return ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n); }
  isComponentFn(fn) { const n = this.fnName(fn); return !!n && (n === 'default' || /^[A-Z]/.test(n) || (n === 'render' && this.ts.isMethodDeclaration(fn))); }

  owner(node) {
    let last = null;
    for (let n = node.parent; n; n = n.parent) if (this.isFn(n)) { last = n; if (this.isComponentFn(n)) return this.comp(n, n.name && this.ts.isMethodDeclaration(n) ? n.parent.name?.text : undefined); }
    return last ? this.comp(last) : null;
  }

  /** What a JSX tag renders: a package component, an app component, several options, or a caller-supplied one. */
  tagTarget(tag, env, depth = 0) {
    const ts = this.ts;
    if (depth > 8) return { unknown: 'too many hops' };
    if (ts.isPropertyAccessExpression(tag)) {
      const base = ts.isIdentifier(tag.expression) ? this.resolveName(tag.expression) : null;
      if (base?.mod) return { mod: base.mod, name: base.name === '*' || /^(Animated|React|Reanimated)$/.test(tag.expression.getText()) ? tag.name.text : `${tag.expression.getText()}.${tag.name.text}` };
      // import * as Cards from './cards'; <Cards.Place />
      let sym = this.checker.getSymbolAtLocation(tag.name);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = this.checker.getAliasedSymbol(sym);
      const member = sym?.valueDeclaration && !ts.isPropertyAssignment(sym.valueDeclaration) ? this.componentFrom(sym.valueDeclaration, depth + 1) : null;
      if (member) return member;
      const p = this.propOf(tag, env);
      if (p) return this.#tagFromProp(p, env, depth);
      const r = this.resolveNode(tag, env);
      if (r && r.node !== tag) return (ts.isIdentifier(r.node) || ts.isPropertyAccessExpression(r.node)) ? this.tagTarget(r.node, r.env, depth + 1) : this.componentFrom(r.node, depth + 1) ?? { prop: tag.name.text, type: '' };
      return { prop: tag.name.text, type: '' };
    }
    if (!ts.isIdentifier(tag)) return { unknown: tag.getText() };
    const r = this.resolveName(tag);
    if (r?.mod) return { mod: r.mod, name: r.name === 'default' || r.name === '*' ? tag.text : r.name };
    const p = this.propOf(tag, env);
    if (p) return this.#tagFromProp(p, env, depth);
    if (r?.decl) {
      const c = this.componentFrom(r.decl, depth + 1);
      if (c) return c;
      if (ts.isVariableDeclaration(r.decl) || ts.isBindingElement(r.decl) || ts.isParameter(r.decl)) return { prop: tag.text, type: r.decl.type?.getText() ?? '' };
    }
    return { unknown: tag.getText() };
  }

  #tagFromProp(p, env, depth) {
    const b = this.bound(p, env);
    if (b?.expr) { const e = this.unwrap(b.expr); return this.tagTarget(e, b.env, depth + 1); }
    return { prop: p.name, type: this.propInfo(p.comp, p.name)?.type ?? '' };
  }

  /** True when a constant written in source, such as SHOW_LOCK = false, keeps this element from being drawn. */
  switchedOff(el) {
    const ts = this.ts; const K = ts.SyntaxKind; const env = { comp: this.owner(el), call: null };
    const known = (e) => { e = this.unwrap(e); if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.AmpersandAmpersandToken) { const a = known(e.left), b = known(e.right); return a === false || b === false ? false : a === true && b === true ? true : undefined; } const r = this.resolveNode(e, env)?.node; return r?.kind === K.FalseKeyword ? false : r?.kind === K.TrueKeyword ? true : undefined; };
    for (let n = el; n.parent && !this.isFn(n.parent); n = n.parent) {
      const p = n.parent;
      if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.AmpersandAmpersandToken && p.right === n && known(p.left) === false) return true;
      if (ts.isConditionalExpression(p) && p.whenTrue === n && known(p.condition) === false) return true;
      if (ts.isConditionalExpression(p) && p.whenFalse === n && known(p.condition) === true) return true;
    }
    return false;
  }

  // ── props ────────────────────────────────────────────────────────────────

  /** If this expression reads a prop of a component, which one. */
  propOf(e) {
    const ts = this.ts;
    e = this.unwrap(e);
    if (!e) return null;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const d = this.resolveName(e.expression)?.decl;
      if (d && ts.isParameter(d) && this.isComponentFn(d.parent) && d.parent.parameters[0] === d) return { comp: this.comp(d.parent), name: e.name.text };
      return null;
    }
    if (!ts.isIdentifier(e)) return null;
    const d = this.resolveName(e)?.decl;
    if (!d || !ts.isBindingElement(d) || !ts.isObjectBindingPattern(d.parent)) return null;
    const holder = d.parent.parent;
    const key = (d.propertyName ?? d.name).getText();
    if (ts.isParameter(holder) && this.isComponentFn(holder.parent) && holder.parent.parameters[0] === holder) return d.dotDotDotToken ? { comp: this.comp(holder.parent), rest: d } : { comp: this.comp(holder.parent), name: key, dflt: d.initializer };
    if (ts.isVariableDeclaration(holder) && holder.initializer && ts.isIdentifier(this.unwrap(holder.initializer))) {
      const pd = this.resolveName(this.unwrap(holder.initializer))?.decl;
      if (pd && ts.isParameter(pd) && this.isComponentFn(pd.parent) && pd.parent.parameters[0] === pd) return d.dotDotDotToken ? { comp: this.comp(pd.parent), rest: d } : { comp: this.comp(pd.parent), name: key, dflt: d.initializer };
    }
    return null;
  }

  propInfo(comp, name) {
    const prm = comp?.fn.parameters?.[0];
    if (!prm) return null;
    const s = this.checker.getPropertyOfType(this.checker.getTypeAtLocation(prm), name);
    const d = s?.declarations?.[0];
    if (!d) return null;
    const type = d.type?.getText() ?? '';
    return { optional: !!d.questionToken || /\b(undefined|null)\b/.test(type), type };
  }

  envOf(comp, env) { for (let e = env; e; e = e.call?.env) if (e.comp === comp) return e; return null; }

  /** The value a caller gives a prop: { expr, env }, { absent: true }, or null when the caller is not chosen. */
  bound(p, env) {
    const e = this.envOf(p.comp, env);
    if (!e?.call) return null;
    const a = this.attr(e.call.el, p.name, e.call.env);
    if (a.state === 'present') return { expr: a.expr, isTrue: a.isTrue, env: a.env, children: a.children };
    if (a.state === 'unknown') return { unknown: true, deps: a.deps, env: e.call.env };
    return p.dflt ? { expr: p.dflt, env: e } : { absent: true };
  }

  /** Reads one attribute of a JSX element, through spreads. */
  attr(el, name, env) {
    const ts = this.ts;
    const op = this.opening(el);
    if (name === 'children' && ts.isJsxElement(el) && this.childList(el).length) return { state: 'present', children: el, env };
    const props = [...op.attributes.properties].reverse();
    let unknown = null;
    for (const a of props) {
      if (ts.isJsxAttribute(a)) {
        if (a.name.getText() !== name) continue;
        if (!a.initializer) return { state: 'present', isTrue: true, env, node: a };
        if (ts.isStringLiteral(a.initializer)) return { state: 'present', expr: a.initializer, env, node: a };
        return { state: 'present', expr: a.initializer.expression, env, node: a };
      }
      const r = this.#fromSpread(a.expression, name, env);
      if (r.state === 'present') return r;
      if (r.state === 'unknown') unknown = unknown ?? r;
    }
    return unknown ?? { state: 'absent' };
  }

  #fromSpread(expr, name, env) {
    const ts = this.ts;
    const e = this.unwrap(expr);
    if (ts.isConditionalExpression(e)) {
      const a = this.#fromSpread(e.whenTrue, name, env), b = this.#fromSpread(e.whenFalse, name, env);
      return a.state === 'absent' && b.state === 'absent' ? { state: 'absent' } : { state: 'unknown', deps: [], why: 'conditional spread' };
    }
    if (ts.isObjectLiteralExpression(e)) {
      for (const p of [...e.properties].reverse()) {
        if (ts.isPropertyAssignment(p) && p.name.getText().replace(/['"]/g, '') === name) return { state: 'present', expr: p.initializer, env };
        if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return { state: 'present', expr: p.name, env };
        if (ts.isSpreadAssignment(p)) { const r = this.#fromSpread(p.expression, name, env); if (r.state !== 'absent') return r; }
      }
      return { state: 'absent' };
    }
    if (/\.panHandlers$/.test(e.getText())) return { state: 'absent' };
    if (ts.isIdentifier(e)) {
      const p = this.propOf(e);
      const d = this.resolveName(e)?.decl;
      const whole = d && ts.isParameter(d) && this.isComponentFn(d.parent) && d.parent.parameters[0] === d ? this.comp(d.parent) : null;
      if (p?.rest || whole) {
        const comp = whole ?? p.comp;
        if (p?.rest && p.rest.parent.elements.some((x) => x !== p.rest && (x.propertyName ?? x.name).getText() === name)) return { state: 'absent' };
        if (!this.declaresProp(comp, name)) return { state: 'absent' };
        const ce = this.envOf(comp, env);
        if (!ce?.call) return { state: 'unknown', deps: [`${comp.id}.${name}`], why: `spread of ${e.text}` };
        return this.attr(ce.call.el, name, ce.call.env);
      }
      if (p) { const b = this.bound(p, env); if (b?.expr) return this.#fromSpread(b.expr, name, b.env); if (b?.absent) return { state: 'absent' }; }
      if (d && ts.isVariableDeclaration(d) && d.initializer) return this.#fromSpread(d.initializer, name, env);
    }
    return { state: 'unknown', deps: [], why: `spread of ${this.text(e).slice(0, 40)}` };
  }

  /** False only when the component's own props type is fully written out and omits the name. */
  declaresProp(comp, name) {
    if (this.propInfo(comp, name)) return true;
    const prm = comp.fn.parameters?.[0];
    const t = prm?.type;
    if (!t) return true;
    return this.#opaque(t, 0);
  }
  #opaque(t, depth) {
    const ts = this.ts;
    if (depth > 6) return true;
    if (ts.isTypeLiteralNode(t)) return false;
    if (ts.isParenthesizedTypeNode(t)) return this.#opaque(t.type, depth + 1);
    if (ts.isIntersectionTypeNode(t) || ts.isUnionTypeNode(t)) return t.types.some((x) => this.#opaque(x, depth + 1));
    if (ts.isTypeReferenceNode(t)) {
      const r = ts.isIdentifier(t.typeName) ? this.resolveName(t.typeName) : null;
      const n = t.typeName.getText();
      if (/^(Omit|Pick|Partial|Readonly|Required)$/.test(n) && t.typeArguments) return this.#opaque(t.typeArguments[0], depth + 1);
      if (!r?.decl) return true;
      if (ts.isTypeAliasDeclaration(r.decl)) return this.#opaque(r.decl.type, depth + 1);
      if (ts.isInterfaceDeclaration(r.decl)) return (r.decl.heritageClauses ?? []).some((h) => h.types.some((x) => { const q = ts.isIdentifier(x.expression) ? this.resolveName(x.expression) : null; return !q?.decl || (ts.isInterfaceDeclaration(q.decl) && !!q.decl.heritageClauses); }));
    }
    return true;
  }

  childList(el) {
    const ts = this.ts;
    const kids = el.children ?? [];
    return kids.filter((c) => !(ts.isJsxText(c) && !c.text.trim()) && !(ts.isJsxExpression(c) && !c.expression));
  }

  // ── constants ────────────────────────────────────────────────────────────

  /** Follows constants, object members, bound props and StyleSheet.create to a literal node. */
  resolveNode(e, env, depth = 0) {
    const ts = this.ts;
    e = this.unwrap(e);
    if (!e || depth > 12) return null;
    const p = this.propOf(e);
    if (p?.name) {
      const b = this.bound(p, env);
      if (b?.expr) return this.resolveNode(b.expr, b.env, depth + 1);
      if (!b || b.unknown || b.children || b.isTrue) return { node: e, env };
      return { absent: true };
    }
    if (ts.isIdentifier(e)) {
      if (e.text === 'undefined') return { absent: true };
      const r = this.resolveName(e);
      const d = r?.decl;
      if (d && ts.isVariableDeclaration(d) && d.initializer && (d.parent.flags & ts.NodeFlags.Const)) return this.resolveNode(d.initializer, env, depth + 1);
      if (d && ts.isEnumMember(d) && d.initializer) return this.resolveNode(d.initializer, env, depth + 1);
      return { node: e, env };
    }
    if (ts.isPropertyAccessExpression(e) || (ts.isElementAccessExpression(e) && ts.isStringLiteral(this.unwrap(e.argumentExpression) ?? e))) {
      const key = ts.isPropertyAccessExpression(e) ? e.name.text : this.unwrap(e.argumentExpression).text;
      const b = this.resolveNode(e.expression, env, depth + 1);
      const o = b?.node && this.#objectOf(b.node, b.env, depth);
      if (o) { const m = this.#member(o.node, key, o.env, depth); if (m) return m; }
      return { node: e, env };
    }
    if (ts.isCallExpression(e)) { const o = this.#objectOf(e, env, depth); if (o) return o; }
    return { node: e, env };
  }

  #objectOf(n, env, depth) {
    const ts = this.ts;
    n = this.unwrap(n);
    if (!n || depth > 12) return null;
    if (ts.isObjectLiteralExpression(n)) return { node: n, env };
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText();
      if (/StyleSheet\.(create|flatten)$/.test(callee) && n.arguments[0]) return this.#objectOf(this.resolveNode(n.arguments[0], env, depth + 1)?.node, env, depth + 1);
      if (/^use\w*Styles?$/.test(callee) && n.arguments[0]) {
        const f = this.resolveNode(n.arguments[0], env, depth + 1)?.node;
        const body = f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) ? f.body : null;
        if (body) { const ret = ts.isBlock(body) ? body.statements.find(ts.isReturnStatement)?.expression : body; return ret ? this.#objectOf(ret, env, depth + 1) : null; }
      }
    }
    return null;
  }

  #member(obj, key, env, depth) {
    const ts = this.ts;
    for (const p of [...obj.properties].reverse()) {
      if (ts.isPropertyAssignment(p) && p.name.getText().replace(/['"]/g, '') === key) return this.resolveNode(p.initializer, env, depth + 1);
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return this.resolveNode(p.name, env, depth + 1);
      if (ts.isSpreadAssignment(p)) { const b = this.resolveNode(p.expression, env, depth + 1); const o = b?.node && this.#objectOf(b.node, b.env, depth + 1); const m = o && this.#member(o.node, key, o.env, depth + 1); if (m) return m; }
    }
    return null;
  }

  object(e, env) { const r = this.resolveNode(e, env); return r?.node ? this.#objectOf(r.node, r.env, 0) : null; }

  /** A literal value, or undefined when it cannot be known from source. */
  value(e, env, depth = 0) {
    const ts = this.ts;
    const u = this.unwrap(e);
    if (u && ts.isPropertyAccessExpression(u) && u.name.text === 'length' && depth < 12) {
      const a = this.resolveNode(u.expression, env);
      if (a?.node && ts.isArrayLiteralExpression(a.node) && !a.node.elements.some(ts.isSpreadElement)) return { v: a.node.elements.length };
    }
    const r = this.resolveNode(e, env);
    if (!r || depth > 12) return undefined;
    if (r.absent) return { v: undefined };
    const n = r.node;
    if (ts.isStringLiteralLike(n)) return { v: n.text };
    if (ts.isNumericLiteral(n)) return { v: Number(n.text) };
    if (n.kind === ts.SyntaxKind.TrueKeyword) return { v: true };
    if (n.kind === ts.SyntaxKind.FalseKeyword) return { v: false };
    if (n.kind === ts.SyntaxKind.NullKeyword) return { v: null };
    if (ts.isPrefixUnaryExpression(n)) {
      const a = this.value(n.operand, r.env, depth + 1);
      if (a && n.operator === ts.SyntaxKind.MinusToken) return { v: -a.v };
      if (a && n.operator === ts.SyntaxKind.ExclamationToken) return { v: !a.v };
    }
    if (ts.isBinaryExpression(n)) {
      const a = this.value(n.left, r.env, depth + 1), b = this.value(n.right, r.env, depth + 1);
      const K = ts.SyntaxKind, o = n.operatorToken.kind;
      if (o === K.BarBarToken && a) return a.v ? a : b;
      if (o === K.QuestionQuestionToken && a) return a.v !== null && a.v !== undefined ? a : b;
      if (o === K.AmpersandAmpersandToken && a) return a.v ? b : a;
      if (a && b) {
        if (o === K.PlusToken) return { v: a.v + b.v };
        if (o === K.MinusToken) return { v: a.v - b.v };
        if (o === K.AsteriskToken) return { v: a.v * b.v };
        if (o === K.SlashToken) return { v: a.v / b.v };
        if (o === K.GreaterThanToken) return { v: a.v > b.v };
        if (o === K.LessThanToken) return { v: a.v < b.v };
        if (o === K.EqualsEqualsEqualsToken || o === K.EqualsEqualsToken) return { v: a.v === b.v };
        if (o === K.ExclamationEqualsEqualsToken || o === K.ExclamationEqualsToken) return { v: a.v !== b.v };
      }
    }
    return undefined;
  }

  /** Truth of a condition when it is decided by literals or by what a caller did not pass. */
  truth(e, env) {
    const ts = this.ts;
    e = this.unwrap(e);
    if (!e) return undefined;
    const p = this.propOf(e);
    if (p?.name) {
      const b = this.bound(p, env);
      if (!b) return undefined;
      if (b.absent) return false;
      if (b.isTrue || b.children) return true;
      if (b.unknown) return undefined;
      return this.truth(b.expr, b.env);
    }
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) { const t = this.truth(e.operand, env); return t === undefined ? undefined : !t; }
    if (ts.isBinaryExpression(e)) {
      const o = e.operatorToken.kind;
      if (o === ts.SyntaxKind.AmpersandAmpersandToken) { const a = this.truth(e.left, env), b = this.truth(e.right, env); return a === false || b === false ? false : a && b ? true : undefined; }
      if (o === ts.SyntaxKind.BarBarToken) { const a = this.truth(e.left, env), b = this.truth(e.right, env); return a || b ? true : a === false && b === false ? false : undefined; }
    }
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e) || ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isObjectLiteralExpression(e)) return true;
    const v = this.value(e, env);
    return v ? !!v.v : undefined;
  }

  /** Call sites that are in scope for judging. */
  callSites(comp) { return (this.sites.get(comp) ?? []).filter((s) => !this.graphOnly.has(this.rel(s))); }

  // ── index ────────────────────────────────────────────────────────────────

  #index() {
    const ts = this.ts;
    for (const sf of this.sourceFiles) {
      const visit = (n) => {
        if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
          const target = this.tagTarget(this.opening(n).tagName, { comp: this.owner(n), call: null });
          this.elements.push({ el: n, target });
          for (const t of target?.multi ?? [target]) if (t?.comp) (this.sites.get(t.comp) ?? this.sites.set(t.comp, []).get(t.comp)).push(n);
        } else if (ts.isIdentifier(n) && /^[A-Z]/.test(n.text) && !ts.isJsxOpeningLikeElement(n.parent) && !ts.isJsxClosingElement(n.parent) && !ts.isImportSpecifier(n.parent) && !ts.isImportClause(n.parent) && !ts.isTypeReferenceNode(n.parent) && !(n.parent.name === n)) {
          const r = this.resolveName(n);
          if (r?.decl && (ts.isFunctionDeclaration(r.decl) || ts.isVariableDeclaration(r.decl))) { const c = this.componentFrom(r.decl); if (c?.comp && this.isComponentFn(c.comp.fn)) (this.refs.get(c.comp) ?? this.refs.set(c.comp, []).get(c.comp)).push(n); }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  }
}

module.exports = { Model };
