'use strict';
const { host } = require('./hosts.cjs');

/**
 * Walks outwards from a JSX element to whatever decides how assistive
 * technology sees it: an accessible wrapper that groups it, a hidden subtree,
 * or a Modal, which starts a fresh surface. Crosses variables, render helpers,
 * slots ("children", "right={...}") and component call sites.
 */
class Context {
  constructor(model, names) { this.m = model; this.ts = model.ts; this.names = names; this.outer = new Map(); this.slots = new Map(); this.busy = new Set(); }

  /** Is this element one accessible stop that swallows what is inside it? */
  group(el, env) {
    const t = this.m.tagTarget(this.m.opening(el).tagName, env ?? { comp: this.m.owner(el), call: null });
    const ts = t.multi ?? [t];
    const a = this.m.attr(el, 'accessible', env);
    const set = a.state === 'present' ? (a.isTrue ? true : this.m.value(a.expr, a.env)?.v) : a.state === 'unknown' ? undefined : null;
    if (a.state === 'present' && typeof set !== 'boolean') return 'unknown';
    if (set === false) return false;
    if (a.state === 'unknown') return 'unknown';
    const kinds = ts.map((x) => (x.mod ? host(x.mod, x.name) : null));
    if (set === true) return kinds.every((k) => k && k.container) ? true : false;
    if (kinds.length && kinds.every((k) => k?.type === 'press')) return true;
    if (kinds.some((k) => k?.type === 'press')) return 'unknown';
    return false;
  }

  kind(el) { const t = this.m.tagTarget(this.m.opening(el).tagName, { comp: this.m.owner(el), call: null }); return t.mod ? host(t.mod, t.name).type : t.comp ? 'component' : 'other'; }

  /** Decisive events from a starting node out to the root of its component, or the marker 'root'. */
  local(start, stop, site = null) {
    const { m, ts } = this; const out = []; const seen = new Set();
    const comp = site ? m.tagTarget(m.opening(site).tagName, { comp: m.owner(site), call: null }).comp : null;
    const up = (node, via, hops = [start]) => {
      let n = node;
      if (comp && !this.renders(node, comp, site)) return;
      for (;;) {
        const p = n.parent;
        if (!p || out.length > 40) { out.push({ end: 'unknown', via }); return; }
        if (p === stop) { out.push({ end: 'root', via, hops }); return; }
        if (ts.isJsxElement(p) && n !== p.openingElement) { const r = this.#through(p, 'children', via); if (r) { out.push(...r); return; } n = p; continue; }
        if (ts.isJsxAttribute(p)) {
          const el = p.parent.parent.kind === ts.SyntaxKind.JsxElement ? p.parent.parent : p.parent.parent;
          const holder = ts.isJsxOpeningElement(el) ? el.parent : el;
          const r = this.#through(holder, p.name.getText(), via);
          if (r) { out.push(...r); return; }
          n = holder; continue;
        }
        if (m.isFn(p)) {
          if (seen.has(n)) return;
          seen.add(n);
          if (m.isComponentFn(p)) { out.push({ end: 'root', comp: m.comp(p), via, hops }); return; }
          const call = p.parent;
          const nm = m.fnName(p);
          if (ts.isCallExpression(call) && call.arguments.includes(p) && !/use(Callback|Memo)$/.test(call.expression.getText())) { n = call; continue; }
          if (ts.isCallExpression(call) && call.expression === p) { n = call; continue; }
          if (nm) { this.#uses(p, nm).forEach((u) => up(u, via, [...hops, u])); if (!this.#uses(p, nm).length) out.push({ end: 'unknown', via }); return; }
          if (ts.isJsxExpression(call) || ts.isParenthesizedExpression(call)) { n = p; continue; }
          out.push({ end: 'unknown', via }); return;
        }
        if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
          if (seen.has(p)) return; seen.add(p);
          const us = this.#uses(p, p.name.text);
          if (!us.length) out.push({ end: 'unknown', via });
          us.forEach((u) => up(u, via, [...hops, u])); return;
        }
        n = p;
      }
    };
    up(start, []);
    return out;
  }

  #uses(decl, name) {
    const { m, ts } = this;
    let target = decl;
    if (m.isFn(decl) && !ts.isFunctionDeclaration(decl)) target = ts.findAncestor(decl, (n) => ts.isVariableDeclaration(n));
    const scope = ts.findAncestor(target?.parent, (n) => ts.isBlock(n) || ts.isSourceFile(n)) ?? decl.getSourceFile();
    const out = [];
    const visit = (n) => {
      if (ts.isIdentifier(n) && n.text === name && n.parent.name !== n && out.length < 12) {
        const d = m.resolveName(n)?.decl;
        if (d && (d === target || d === decl)) {
          const inJsx = ts.findAncestor(n, (x) => ts.isJsxExpression(x) || ts.isReturnStatement(x) || ts.isVariableDeclaration(x));
          if (inJsx && !ts.isJsxOpeningLikeElement(n.parent)) out.push(ts.isCallExpression(n.parent) && n.parent.expression === n ? n.parent : n);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(scope);
    return out;
  }

  /** Passing outwards through one element. null means "nothing decided, carry on". */
  #through(el, slot, via) {
    const { m } = this;
    const env = { comp: m.owner(el), call: null };
    const t = m.tagTarget(m.opening(el).tagName, env);
    if (t.comp) {
      const r = this.slot(t.comp, slot, el).filter((x) => x.end !== 'unknown');
      const decided = r.filter((x) => x.end !== 'root');
      if (!decided.length) return null;
      const here = m.at(el);
      return [...decided.map((x) => ({ ...x, via: [...via, here] })), ...(r.some((x) => x.end === 'root') ? this.local(el, null).map((x) => ({ ...x, via: [...via, ...x.via] })) : [])];
    }
    if (t.mod && host(t.mod, t.name).type === 'modal') return [{ end: 'modal', by: el, via }];
    if (this.names.hidden(el, env)) return [{ end: 'hidden', by: el, via }];
    const g = this.group(el, env);
    if (g === true) return [{ end: 'swallowed', by: el, via }];
    return null;
  }

  /** What a component wraps around one of its slots. */
  slot(comp, name, site) {
    const key = `${comp.id}|${name}|${this.m.rel(site)}:${site.pos}`;
    if (this.slots.has(key)) return this.slots.get(key);
    this.slots.set(key, []);
    const { m, ts } = this; const out = [];
    const visit = (n) => {
      if ((ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) && n.parent.name !== n) {
        const p = m.propOf(n);
        if (p?.name === name && p.comp === comp && ts.findAncestor(n, (x) => ts.isJsxExpression(x) || ts.isReturnStatement(x) || ts.isVariableDeclaration(x)) && !this.#isTest(n)) out.push(...this.local(n, comp.fn, site));
      }
      ts.forEachChild(n, visit);
    };
    if (comp.fn.body) visit(comp.fn.body);
    const r = out.length ? out : [{ end: 'root', via: [] }];
    this.slots.set(key, r);
    return r;
  }

  #isTest(n) {
    const { ts } = this; const p = n.parent;
    if (ts.isConditionalExpression(p) && p.condition === n) return true;
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.left === n) return true;
    return ts.isPrefixUnaryExpression(p) || ts.isIfStatement(p);
  }

  /** Every decisive event for an element, following its component out to all callers. */
  of(el) {
    if (this.outer.has(el)) return this.outer.get(el);
    if (this.busy.has(el)) return [];
    this.busy.add(el);
    const out = new Map();
    const put = (x) => { const k = `${x.end}|${x.by ? this.m.at(x.by) : ''}|${(x.path ?? []).slice(0, 3).map((s) => this.m.at(s)).join('<')}`; if (!out.has(k) && out.size < 600) out.set(k, x); };
    for (const x of this.local(el, null)) {
      if (x.end !== 'root' || !x.comp) { put({ ...x, path: [] }); continue; }
      const hops = x.hops ?? [el];
      const sites = this.m.callSites(x.comp).filter((s) => hops.every((h) => this.renders(h, x.comp, s)));
      if (!sites.length) put({ end: 'screen', via: [], path: [] });
      // A prop may be settled only two or three callers up, so each full path is checked again.
      for (const s of sites) for (const y of this.of(s)) if (!y.path.length || hops.every((h) => this.renders(h, x.comp, s, y.path))) put({ ...y, via: [...x.via, this.m.at(s), ...y.via], path: [s, ...y.path] });
    }
    this.busy.delete(el);
    const r = [...out.values()];
    this.outer.set(el, r);
    return r;
  }

  /** False when this call site's props rule the element out, for example because an optional prop is not passed. */
  renders(el, comp, site, path = []) {
    const { m, ts } = this;
    const at = (s, rest) => ({ el: s, env: { comp: m.owner(s), call: rest.length ? at(rest[0], rest.slice(1)) : null } });
    const env = { comp, call: at(site, path.slice(0, 3)) };
    for (let n = el; n.parent && n !== comp.fn; n = n.parent) {
      const p = n.parent;
      if (ts.isConditionalExpression(p) && n !== p.condition) { const t = m.truth(p.condition, env); if (t === (n === p.whenFalse)) return false; }
      if (ts.isBinaryExpression(p) && n === p.right && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && m.truth(p.left, env) === false) return false;
      if (ts.isIfStatement(p) && n !== p.expression) { const t = m.truth(p.expression, env); if (t === (n === p.elseStatement)) return false; }
      if (ts.isBlock(p)) for (const s of p.statements) {
        if (s === n) break;
        if (ts.isIfStatement(s) && !s.elseStatement && m.truth(s.expression, env) === true) { const last = ts.isBlock(s.thenStatement) ? s.thenStatement.statements.at(-1) : s.thenStatement; if (last && ts.isReturnStatement(last)) return false; }
      }
    }
    return true;
  }
}

module.exports = { Context };
