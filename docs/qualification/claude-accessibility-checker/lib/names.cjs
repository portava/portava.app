'use strict';
const { host } = require('./hosts.cjs');

/**
 * Accessible-name evaluation. Every result says whether a name is present
 * always, sometimes, never or unknown, and which caller props it depends on.
 */
const mk = (v, o = {}) => ({ v, texts: [], dyn: false, glyph: false, spinner: false, when: [], deps: new Set(), why: new Set(), ...o });
const merge = (list) => {
  const m = mk('never');
  for (const x of list) { m.texts.push(...x.texts); m.dyn ||= x.dyn; m.spinner ||= x.spinner; m.when.push(...x.when); x.deps.forEach((d) => m.deps.add(d)); x.why.forEach((d) => m.why.add(d)); }
  m.texts = [...new Set(m.texts)].slice(0, 12); m.when = [...new Set(m.when)].slice(0, 8);
  return m;
};
/** Siblings: one sure name is enough for the whole group. */
const seq = (list) => {
  const m = merge(list);
  const sure = list.filter((x) => x.v === 'always');
  m.v = sure.length ? 'always' : list.some((x) => x.v === 'unknown') ? 'unknown' : list.some((x) => x.v === 'sometimes') ? 'sometimes' : 'never';
  const named = list.filter((x) => x.v !== 'never');
  m.glyph = named.length > 0 && named.every((x) => x.glyph);
  if (m.v === 'always' || m.v === 'never') m.deps = m.v === 'never' ? m.deps : new Set();
  return m;
};
/** Alternatives: all of them must be named. */
const alt = (list, when) => {
  if (!list.length) return mk('never');
  const m = merge(list);
  const vs = new Set(list.map((x) => x.v));
  m.v = vs.size === 1 ? [...vs][0] : vs.has('unknown') ? 'unknown' : 'sometimes';
  const named = list.filter((x) => x.v !== 'never');
  m.glyph = named.length > 0 && named.every((x) => x.glyph);
  if (m.v === 'sometimes' && when) m.when = [...new Set([when, ...m.when])].slice(0, 8);
  return m;
};

const isGlyphText = (s) => /\S/.test(s) && !/[\p{L}\p{N}]/u.test(s);

class Names {
  constructor(model) { this.m = model; this.ts = model.ts; }

  literal(s) { const t = s.replace(/\s+/g, ' ').trim(); return t ? mk('always', { texts: [t], glyph: isGlyphText(t) }) : mk('never'); }

  hidden(el, env) {
    const on = (n) => { const a = this.m.attr(el, n, env); return a.state === 'present' && (a.isTrue || (a.expr && this.m.value(a.expr, a.env)?.v === true)); };
    const imp = this.m.attr(el, 'importantForAccessibility', env);
    return on('accessibilityElementsHidden') || on('aria-hidden') || (imp.state === 'present' && imp.expr && this.m.value(imp.expr, imp.env)?.v === 'no-hide-descendants');
  }

  /** Text produced by an expression, whether used as a label or drawn as a child. */
  expr(e, env, depth = 0) {
    const { m, ts } = this; const K = ts.SyntaxKind;
    e = m.unwrap(e);
    if (!e) return mk('never');
    if (depth > 24) return mk('unknown', { why: new Set(['too deep']) });
    if (ts.isStringLiteralLike(e)) return this.literal(e.text);
    if (ts.isNumericLiteral(e)) return mk('always', { texts: [e.text] });
    if (ts.isTemplateExpression(e)) { const lit = [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(' ').replace(/\s+/g, ' ').trim(); return mk('always', { dyn: true, texts: lit ? [lit] : [] }); }
    if ([K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(e.kind) || ts.isVoidExpression(e)) return mk('never');
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return this.jsx(e, env, depth + 1);
    if (ts.isConditionalExpression(e)) {
      const t = m.truth(e.condition, env);
      if (t === true) return this.expr(e.whenTrue, env, depth + 1);
      if (t === false) return this.expr(e.whenFalse, env, depth + 1);
      const a = this.expr(e.whenTrue, env, depth + 1), b = this.expr(e.whenFalse, env, depth + 1);
      const c = m.text(e.condition);
      const r = alt([a, b], a.v === 'never' ? c : b.v === 'never' ? `not (${c})` : null);
      if (r.v === 'sometimes') this.#condDeps(e.condition, env, r);
      return r;
    }
    if (ts.isBinaryExpression(e)) {
      const o = e.operatorToken.kind;
      if (o === K.AmpersandAmpersandToken) {
        const t = m.truth(e.left, env);
        if (t === false) return mk('never');
        const b = this.expr(e.right, env, depth + 1);
        if (t === true || b.v === 'never') return b;
        const r = alt([b, mk('never')], `not (${m.text(e.left)})`);
        if (b.v === 'unknown') r.v = 'unknown';
        this.#condDeps(e.left, env, r);
        return r;
      }
      if (o === K.BarBarToken || o === K.QuestionQuestionToken) {
        const a = this.expr(e.left, env, depth + 1);
        if (a.v === 'always' && !a.dyn) return a;
        const b = this.expr(e.right, env, depth + 1);
        if (a.v === 'never') return b;
        if (b.v === 'always') { const r = merge([a, b]); r.v = 'always'; r.deps = new Set(); return r; }
        return a.v === 'always' ? a : alt([a, b]);
      }
      if (o === K.PlusToken) return seq([this.expr(e.left, env, depth + 1), this.expr(e.right, env, depth + 1)]);
      return mk('always', { dyn: true });
    }
    if (ts.isArrayLiteralExpression(e)) return seq(e.elements.map((x) => this.expr(x, env, depth + 1)));
    const p = m.propOf(e);
    if (p?.name) return this.#prop(p, env, depth);
    if (ts.isCallExpression(e)) return this.#call(e, env, depth);
    if (ts.isIdentifier(e)) {
      if (e.text === 'undefined') return mk('never');
      const d = m.resolveName(e)?.decl;
      if (d && ts.isVariableDeclaration(d) && d.initializer && ts.isIdentifier(d.name)) {
        const isConst = d.parent.flags & ts.NodeFlags.Const;
        return isConst ? this.expr(d.initializer, env, depth + 1) : mk('always', { dyn: true });
      }
      return mk('always', { dyn: true });
    }
    if (ts.isPropertyAccessExpression(e)) {
      const v = m.value(e, env);
      if (v && typeof v.v === 'string') return this.literal(v.v);
      if (v && (v.v === null || v.v === undefined || v.v === false)) return mk('never');
      return mk('always', { dyn: true });
    }
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return this.returns(e, env, depth + 1);
    return mk('always', { dyn: true });
  }

  #condDeps(cond, env, r) {
    const visit = (n) => {
      const p = (this.ts.isIdentifier(n) || this.ts.isPropertyAccessExpression(n)) && this.m.propOf(n);
      if (p?.name) { const e = this.m.envOf(p.comp, env); if (!e?.call) { const i = this.m.propInfo(p.comp, p.name); if (!i || i.optional || p.dflt) r.deps.add(`${p.comp.id}.${p.name}`); } }
      this.ts.forEachChild(n, visit);
    };
    visit(cond);
  }

  #prop(p, env, depth) {
    const { m } = this;
    const b = m.bound(p, env);
    if (b) {
      if (b.absent) return mk('never');
      if (b.isTrue) return mk('never');
      if (b.children) return this.children(b.children, b.env, depth + 1);
      if (b.unknown) return mk('unknown', { deps: new Set(b.deps ?? []), why: new Set(['value arrives through a spread']) });
      return this.expr(b.expr, b.env, depth + 1);
    }
    const i = m.propInfo(p.comp, p.name);
    const t = i?.type ?? '';
    const key = `${p.comp.id}.${p.name}`;
    if (/^(string|number)(\s*\|\s*(string|number))*$/.test(t) && !i.optional && !p.dflt) return mk('always', { dyn: true });
    if (p.dflt) { const d = this.expr(p.dflt, env, depth + 1); if (d.v === 'always') return mk('always', { dyn: true, texts: d.texts }); }
    return mk('unknown', { deps: new Set([key]), why: new Set([`depends on the caller's ${p.name}`]) });
  }

  #call(e, env, depth) {
    const { m, ts } = this;
    const c = e.expression;
    if (ts.isPropertyAccessExpression(c)) {
      const n = c.name.text;
      if (n === 'map' || n === 'flatMap') {
        const f = m.unwrap(e.arguments[0]);
        const r = f ? this.expr(f, env, depth + 1) : mk('unknown');
        return r.v === 'always' ? { ...r, v: 'sometimes', when: ['the list is empty'] } : r;
      }
      if (n === 'filter' || n === 'slice' || n === 'concat') return this.expr(c.expression, env, depth + 1);
      if (/^(toUpperCase|toLowerCase|trim|toString|toFixed|charAt|substring|substr|replace|padStart)$/.test(n)) { const r = this.expr(c.expression, env, depth + 1); return r.v === 'unknown' || r.v === 'always' ? r : { ...r }; }
      const pr = m.propOf(c);
      if (!pr) return mk('always', { dyn: true });
    }
    if (ts.isIdentifier(c)) {
      const r = m.resolveName(c);
      const d = r?.decl;
      const fn = d && (ts.isFunctionDeclaration(d) ? d : ts.isVariableDeclaration(d) && d.initializer ? m.unwrap(d.initializer) : null);
      if (c.text === 'useMemo' || c.text === 'useCallback') return this.expr(e.arguments[0], env, depth + 1);
      if (fn && ts.isCallExpression(fn) && /use(Callback|Memo)$/.test(fn.expression.getText())) return this.expr(fn.arguments[0], env, depth + 1);
      if (fn && m.isFn(fn) && fn.body && !m.isComponentFn(fn)) return this.returns(fn, env, depth + 1);
    }
    const p = m.propOf(c);
    if (p?.name) {
      const b = m.bound(p, env);
      if (!b) return mk('unknown', { deps: new Set([`${p.comp.id}.${p.name}`]), why: new Set([`rendered by the caller's ${p.name}()`]) });
      if (b.expr) return this.expr(b.expr, b.env, depth + 1);
      return mk('never');
    }
    return mk('always', { dyn: true });
  }

  /** What a function gives back, over every return that can still happen. */
  returns(fn, env, depth) {
    const { m, ts } = this;
    if (!fn.body) return mk('unknown');
    if (!ts.isBlock(fn.body)) return this.expr(fn.body, env, depth + 1);
    const out = []; const whens = [];
    /** Returns true when control cannot continue past the statement. */
    const run = (s, cond) => {
      if (ts.isReturnStatement(s)) { const r = s.expression ? this.expr(s.expression, env, depth + 1) : mk('never'); out.push(r); if (r.v === 'never' && cond) whens.push(cond); return true; }
      if (ts.isBlock(s)) { for (const x of s.statements) if (run(x, cond)) return true; return false; }
      if (ts.isIfStatement(s)) {
        const t = m.truth(s.expression, env);
        if (t === true) return run(s.thenStatement, cond);
        if (t === false) return s.elseStatement ? run(s.elseStatement, cond) : false;
        const a = run(s.thenStatement, m.text(s.expression));
        const b = s.elseStatement ? run(s.elseStatement, `not (${m.text(s.expression)})`) : false;
        return a && b;
      }
      if (ts.isSwitchStatement(s)) { let all = true, dflt = false; for (const c of s.caseBlock.clauses) { if (ts.isDefaultClause(c)) dflt = true; let done = c.statements.length === 0; for (const x of c.statements) if (run(x, m.text(s.expression))) { done = true; break; } all &&= done; } return all && dflt; }
      if (ts.isTryStatement(s)) return run(s.tryBlock, cond);
      if (ts.isThrowStatement(s)) return true;
      return false;
    };
    let ended = false;
    for (const s of fn.body.statements) if (run(s, null)) { ended = true; break; }
    if (!ended && !out.length) return mk('never');
    return alt(out, whens[0]);
  }

  children(el, env, depth = 0) {
    const { m, ts } = this;
    const list = [];
    for (const c of m.childList(el)) {
      if (ts.isJsxText(c)) list.push(this.literal(c.text));
      else if (ts.isJsxExpression(c)) list.push(this.expr(c.expression, env, depth + 1));
      else list.push(this.jsx(c, env, depth + 1));
    }
    if (!list.length && !ts.isJsxFragment(el)) { const a = m.attr(el, 'children', env); if (a.state === 'present' && a.expr) return this.expr(a.expr, a.env, depth + 1); }
    return this.#exclusive(el, seq(list), list);
  }

  /** {busy ? <Spinner/> : null}{!busy && <Text/>} is one name, not two maybes. Kept as "sometimes" only when no partner covers the gap. */
  #exclusive(el, r, list) {
    if (r.v !== 'sometimes') return r;
    const partial = list.filter((x) => x.v === 'sometimes' && x.when.length === 1).map((x) => x.when[0]);
    const strip = (s) => s.replace(/^not \((.*)\)$/, '$1');
    for (const a of partial) for (const b of partial) {
      if (a === b) continue;
      const neg = (s) => (/^not \(/.test(s) ? strip(s) : `not (${s})`);
      const norm = (s) => s.replace(/^not \(!(\w[\w.]*)\)$/, '$1').replace(/^!(\w[\w.]*)$/, 'not ($1)');
      if (norm(neg(a)) === norm(b)) return { ...r, v: 'always', deps: new Set() };
    }
    return r;
  }

  jsx(el, env, depth = 0) {
    const { m, ts } = this;
    if (depth > 24) return mk('unknown', { why: new Set(['too deep']) });
    if (ts.isJsxFragment(el)) return this.children(el, env, depth + 1);
    if (this.hidden(el, env)) return mk('never');
    const target = m.tagTarget(m.opening(el).tagName, env);
    const one = (t) => {
      if (t.mod) return this.#host(host(t.mod, t.name), t, el, env, depth);
      if (t.comp) return this.#component(t.comp, el, env, depth);
      if (t.prop !== undefined) {
        if (/icon|glyph/i.test(t.prop) || /Lucide|IconProps|ComponentType<\{\s*size|size\?: ?number/.test(t.type)) return mk('never', { why: new Set([`${t.prop} is taken to be an icon`]) });
        const e = env.call ? null : env.comp;
        return mk('unknown', { deps: new Set(e ? [`${e.id}.${t.prop}`] : []), why: new Set([`component ${t.prop} is chosen elsewhere`]) });
      }
      return mk('unknown', { why: new Set([`<${t.unknown}> could not be resolved`]) });
    };
    return target.multi ? alt(target.multi.map(one)) : one(target);
  }

  #host(h, t, el, env, depth) {
    const { m } = this;
    if (['icon', 'nothing', 'modal'].includes(h.type)) return mk('never');
    if (h.type === 'spinner') { const a = m.attr(el, 'accessibilityLabel', env); return a.state === 'present' && a.expr ? this.expr(a.expr, a.env, depth + 1) : mk('never', { spinner: true }); }
    const own = this.explicit(el, env, depth);
    if (own && own.v === 'always') return own;
    if (h.type === 'unknown') return mk('unknown', { why: new Set([`<${t.name}> comes from ${t.mod}`]) });
    if (h.type === 'image' || !h.container) return own ?? mk('never');
    const inner = this.children(el, env, depth + 1);
    return own && own.v !== 'never' ? this.#or(own, inner) : inner;
  }

  #or(a, b) { if (b.v === 'always') { const r = merge([a, b]); r.v = 'always'; r.deps = new Set(); return r; } const r = alt([a, b]); if (a.v === 'sometimes' && b.v === 'never') r.v = 'sometimes'; return r; }

  #component(comp, el, env, depth) {
    for (let e = env, n = 0; e; e = e.call?.env) if (e.comp === comp && ++n > 1) return mk('unknown', { why: new Set([`${comp.name} renders itself`]) });
    return this.returns(comp.fn, { comp, call: { el, env } }, depth + 1);
  }

  /** accessibilityLabel, aria-label or alt on one element. null when none is written. */
  explicit(el, env, depth = 0) {
    for (const n of ['accessibilityLabel', 'aria-label', 'alt']) {
      const a = this.m.attr(el, n, env);
      if (a.state === 'present') return a.isTrue ? mk('never') : this.expr(a.expr, a.env, depth + 1);
      if (a.state === 'unknown') return mk('unknown', { deps: new Set(a.deps ?? []), why: new Set([a.why ?? 'spread']) });
    }
    return null;
  }

  /** Full name of a control: its own label first, then what it contains. */
  control(el, h, env) {
    const own = this.explicit(el, env);
    if (own?.v === 'always') return { ...own, source: 'label' };
    if (h.nameProp) { const a = this.m.attr(el, h.nameProp, env); const r = a.state === 'present' && a.expr ? this.expr(a.expr, a.env) : mk('never'); return { ...r, source: h.nameProp }; }
    if (h.type === 'input') {
      const a = this.m.attr(el, 'placeholder', env);
      const r = a.state === 'present' && a.expr ? this.expr(a.expr, a.env) : a.state === 'unknown' ? mk('unknown', { deps: new Set(a.deps ?? []) }) : mk('never');
      if (own && own.v !== 'never') return { ...this.#or(own, r), source: 'label' };
      return { ...r, source: r.v === 'never' ? 'none' : 'placeholder' };
    }
    const inner = h.container ? this.children(el, env) : mk('never');
    if (own && own.v !== 'never') return { ...this.#or(own, inner), source: 'label' };
    return { ...inner, source: inner.v === 'never' ? 'none' : 'content' };
  }
}

module.exports = { Names, isGlyphText };
