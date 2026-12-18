'use strict';
const { host } = require('./hosts.cjs');

/** Declared size of an element, from literal styles and design tokens only. Conditional styles are ignored. */
class Size {
  constructor(model) { this.m = model; this.ts = model.ts; }

  style(expr, env, out = {}, depth = 0) {
    const { m, ts } = this;
    if (!expr || depth > 8) return out;
    let e = m.unwrap(expr);
    if (ts.isArrowFunction(e) && !ts.isBlock(e.body)) e = m.unwrap(e.body);
    if (ts.isArrayLiteralExpression(e)) { for (const x of e.elements) this.style(x, env, out, depth + 1); return out; }
    if (ts.isBinaryExpression(e) || ts.isConditionalExpression(e)) {
      if (ts.isConditionalExpression(e)) { const t = m.truth(e.condition, env); if (t !== undefined) return this.style(t ? e.whenTrue : e.whenFalse, env, out, depth + 1); }
      out.partial = true; return out;
    }
    const o = m.object(e, env);
    if (!o) { out.partial = true; return out; }
    for (const p of o.node.properties) {
      if (ts.isSpreadAssignment(p)) { this.style(p.expression, o.env, out, depth + 1); continue; }
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) continue;
      const k = p.name.getText().replace(/['"]/g, '');
      if (!/^(width|height|min(Width|Height)|padding\w*|flex|flexGrow|position|left|right|top|bottom|alignSelf|aspectRatio)$/.test(k)) continue;
      const v = m.value(ts.isPropertyAssignment(p) ? p.initializer : p.name, o.env);
      out[k] = v ? v.v : undefined;
    }
    return out;
  }

  slop(el, env) {
    const a = this.m.attr(el, 'hitSlop', env);
    if (a.state === 'absent') return { x: 0, y: 0 };
    if (a.state === 'unknown' || !a.expr) return null;
    const v = this.m.value(a.expr, a.env);
    if (v && typeof v.v === 'number') return { x: 2 * v.v, y: 2 * v.v };
    const o = this.m.object(a.expr, a.env);
    if (!o) return null;
    const side = (k) => { for (const p of o.node.properties) if (this.ts.isPropertyAssignment(p) && p.name.getText() === k) { const q = this.m.value(p.initializer, o.env); return typeof q?.v === 'number' ? q.v : NaN; } return 0; };
    const r = { x: side('left') + side('right'), y: side('top') + side('bottom') };
    return Number.isNaN(r.x + r.y) ? null : r;
  }

  /** Content size when the only content is icons of known size; otherwise null. */
  #content(el, env) {
    const { m, ts } = this; let w = 0, h = 0;
    for (const c of m.childList(el)) {
      let x = ts.isJsxExpression(c) ? m.unwrap(c.expression) : c;
      const opts = ts.isConditionalExpression(x) ? [m.unwrap(x.whenTrue), m.unwrap(x.whenFalse)] : [x];
      for (const o of opts) {
        if (!(ts.isJsxElement(o) || ts.isJsxSelfClosingElement(o))) return null;
        const t = m.tagTarget(m.opening(o).tagName, env);
        const icon = (t.mod && host(t.mod, t.name).type === 'icon') || /icon/i.test(m.opening(o).tagName.getText());
        if (!icon) return null;
        const a = m.attr(o, 'size', env);
        const v = a.state === 'present' && a.expr ? m.value(a.expr, a.env)?.v : a.state === 'absent' && t.mod === 'lucide-react-native' ? 24 : undefined;
        if (typeof v !== 'number') return null;
        w = Math.max(w, v); h = Math.max(h, v);
      }
    }
    return w ? { w, h } : null;
  }

  /** { w, h } in points including hitSlop, or null when either side is not computable. */
  of(el, env) {
    const a = this.m.attr(el, 'style', env);
    if (a.state === 'unknown') return null;
    const s = a.state === 'present' && a.expr ? this.style(a.expr, a.env) : {};
    const slop = this.slop(el, env);
    if (!slop) return null;
    const c = this.#content(el, env);
    const num = (v) => (typeof v === 'number' ? v : null);
    const side = (dim, axis, e1, e2) => {
      const fixed = num(s[dim]);
      if (dim in s && fixed === null) return null;
      const min = num(s[`min${dim[0].toUpperCase()}${dim.slice(1)}`]) ?? 0;
      if (fixed !== null) return Math.max(fixed, min);
      if ((num(s.flex) ?? 0) > 0 || (num(s.flexGrow) ?? 0) > 0 || (s.position === 'absolute' && s[e1.toLowerCase()] !== undefined && s[e2.toLowerCase()] !== undefined) || s.alignSelf === 'stretch') return null;
      if (!c) return min >= 44 ? min : null;
      for (const k of ['padding', `padding${axis}`, `padding${e1}`, `padding${e2}`]) if (k in s && num(s[k]) === null) return null;
      const p = (k) => num(s[k]) ?? num(s[`padding${axis}`]) ?? num(s.padding) ?? 0;
      return Math.max(c[dim[0]] + p(`padding${e1}`) + p(`padding${e2}`), min);
    };
    const w = side('width', 'Horizontal', 'Left', 'Right'), h = side('height', 'Vertical', 'Top', 'Bottom');
    if (w === null || h === null) return null;
    return { w: w + slop.x, h: h + slop.y, declared: { w, h }, hitSlop: slop, partial: !!s.partial };
  }
}

module.exports = { Size };
