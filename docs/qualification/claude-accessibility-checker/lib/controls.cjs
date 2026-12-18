'use strict';
const crypto = require('crypto');
const { host } = require('./hosts.cjs');

const HANDLER = /^on(Press|LongPress|PressIn|PressOut|Responder\w+|Touch(Start|End|Move)|Click)$/;
const PURPOSES = [
  ['retry', /\bretry|reload|refetch|try ?again|refresh(?!ing)/i],
  ['back', /router\.back|goBack|onBack\b|\bback\b|ChevronLeft|ArrowLeft/i],
  ['cancel', /cancel/i],
  ['dismiss', /dismiss|onClose|\bclose\b|doClose|handleClose|set\w*(Open|Visible|Show\w*)\(false\)|setShow\w*\(false\)/i],
  ['save', /\bsave|submit|onConfirm|handleDone|\bdone\b|publish/i],
  ['remove', /delete|remove|discard|block|report/i],
];
const ON_WORD = /(^|[a-z.])(active|selected|checked|expanded|current|chosen|picked|toggled|isOn|on)$/i;
const BUSY_WORD = /disabled|loading|busy|pending|pressed|hovered|working|locked|(sav|submitt|send|upload|delet|invit|toggl|join|remov|cancel|updat|process|confirm|load|mov|retry|adopt|accept|declin|resolv)ing/i;

class Controls {
  constructor({ model, names, context, size, config }) { Object.assign(this, { m: model, ts: model.ts, names, context, size, config }); }

  all() {
    const out = []; const seen = new Map();
    for (const { el, target } of this.m.elements) {
      if (this.m.graphOnly.has(this.m.rel(el))) continue;
      const c = this.#control(el, target);
      if (!c) continue;
      const h = crypto.createHash('sha1').update(this.m.text(this.m.opening(el))).digest('hex').slice(0, 8);
      const base = `${c.component}|${c.tag}|${h}`; const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      c.key = n > 1 ? `${base}|${n}` : base;
      Object.defineProperty(c, 'el', { value: el, enumerable: false });
      out.push(c);
    }
    return out;
  }

  #control(el, target) {
    const { m, ts } = this;
    const op = m.opening(el); const tag = op.tagName.getText();
    const attrs = op.attributes.properties;
    const jsxAttrs = attrs.filter(ts.isJsxAttribute).map((a) => a.name.getText());
    const pan = attrs.some((a) => ts.isJsxSpreadAttribute(a) && /[pP]anHandlers|dragHandlers/.test(a.expression.getText()));
    const options = (target?.multi ?? [target]).map((t) => (t?.mod ? host(t.mod, t.name) : null));
    const h = options.find((o) => o && ['press', 'button', 'switch', 'input', 'slider', 'native-picker', 'link'].includes(o.type)) ?? options.find(Boolean);
    const owner = m.owner(el); const env = { comp: owner, call: null };
    const base = { file: m.rel(el), line: m.line(el), component: owner?.name ?? '(module)', componentId: owner?.id ?? m.rel(el), tag };

    if (target?.unknown || target?.prop !== undefined || h?.type === 'unknown') {
      if (!jsxAttrs.some((n) => HANDLER.test(n))) return null;
      return { ...base, kind: 'unresolved-wrapper', purpose: this.#purpose(el), flags: [], unresolved: [`<${tag}> could not be traced to a component`], context: [], device: [] };
    }
    if (!h) return null;
    const interactive = ['press', 'button', 'switch', 'input', 'slider', 'native-picker', 'link'].includes(h.type);
    const handlers = jsxAttrs.filter((n) => HANDLER.test(n));
    if (!interactive && !pan && h.type !== 'gesture' && !handlers.length) return null;

    let kind = h.type;
    if (pan || h.type === 'gesture') kind = 'gesture';
    else if (!interactive) kind = handlers.some((n) => /Responder|Touch/.test(n)) ? 'gesture' : h.type === 'text' ? 'text-press' : 'view-press';
    const c = { ...base, kind, purpose: this.#purpose(el), flags: [], unresolved: [], device: [] };
    const press = m.attr(el, 'onPress', env), long = m.attr(el, 'onLongPress', env);
    if (kind === 'press') {
      const noPress = press.state === 'absent' || (press.expr && this.#noop(press.expr, env));
      const noLong = long.state === 'absent';
      if (noPress && noLong && !handlers.some((n) => /PressIn|PressOut/.test(n))) kind = c.kind = press.state === 'absent' ? 'inert' : 'shield';
      else if (!m.childList(el).length && (['dismiss', 'cancel'].includes(c.purpose) || /set\w+\((null|false)\)/.test(m.text(press.expr ?? op)))) kind = c.kind = 'backdrop';
    }
    c.longPressOnly = kind === 'press' && press.state === 'absent' && long.state !== 'absent';
    c.role = this.#role(el, h, env);
    const events = new Map();
    for (const x of this.context.of(el)) { const k = `${x.end}|${x.by ? m.at(x.by) : ''}`; if (!events.has(k)) events.set(k, x); }
    c.context = [...events.values()].filter((x) => x.by || x.end !== 'screen').map((x) => ({ end: x.end, by: x.by ? m.at(x.by) : null, byEl: x.by, via: x.via.slice(0, 6) }));
    const acc = m.attr(el, 'accessible', env);
    c.notFocusable = acc.state === 'present' && !acc.isTrue && m.value(acc.expr, env)?.v === false;
    if (kind === 'shield' || kind === 'inert') { c.name = null; return this.#strip(c); }

    if (kind === 'gesture') {
      c.name = null;
      const states = ['onAccessibilityAction', 'accessibilityActions'].map((n) => m.attr(el, n, env).state);
      const act = states.includes('present');
      if (!act && states.includes('unknown')) c.unresolved.push('the gesture handlers arrive through a spread');
      else if (!act && !this.#moveButtons(el)) c.flags.push('gesture-without-equivalent');
      return this.#strip(c);
    }
    const inst = this.#instances(env, (e) => this.names.control(el, h, e), el);
    c.name = this.#worst(inst);
    if (inst.length > 1 || inst[0].path.length) c.instances = inst.map((i) => ({ caller: i.path.join(' < '), name: i.r.v, texts: i.r.texts, when: i.r.when, source: i.r.source, unresolved: i.unresolved || undefined }));
    this.#rules(c, el, h, env, inst);
    return this.#strip(c);
  }

  /** A button in the same row that moves the item, such as "Move Stamps left", does the same job as the drag. */
  #moveButtons(el) {
    const { m, ts } = this; let hit = false;
    const row = ts.findAncestor(el.parent, (n) => ts.isJsxElement(n));
    if (!row) return false;
    const visit = (n) => {
      if (hit || n === el) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
        const t = m.tagTarget(m.opening(n).tagName, { comp: m.owner(n), call: null });
        if (t.mod && host(t.mod, t.name).type === 'press' && /\bmove\w*|reorder/i.test(m.text(m.opening(n)))) { hit = true; return; }
      }
      ts.forEachChild(n, visit);
    };
    visit(row);
    return hit;
  }

  #strip(c) { for (const x of c.context ?? []) { const b = x.byEl; delete x.byEl; if (b) Object.defineProperty(x, 'byEl', { value: b, enumerable: false }); } return c; }

  /** Evaluates with the caller unknown, then per call site while the answer still depends on a caller. */
  #instances(env, fn, el) {
    const { m } = this; const out = [];
    const rec = (e, path, depth) => {
      if (out.length >= 300) return;
      const r = fn(e);
      if (!r.deps.size) { out.push({ path, r, env: e }); return; }
      let top = e; while (top.call) top = top.call.env;
      const all = top.comp ? m.callSites(top.comp) : [];
      // The first hop can be ruled out when this caller's props mean the control is never drawn.
      const sites = depth === 0 && el ? all.filter((s) => this.context.renders(el, top.comp, s)) : all;
      if (depth === 0 && all.length && !sites.length) { r.v = 'always'; r.why.add('no caller draws this control'); out.push({ path, r, env: e }); return; }
      if (depth >= this.config.maxCallerDepth || !sites.length) { out.push({ path, r, env: e, unresolved: sites.length ? 'caller chain too deep' : 'no JSX caller found' }); return; }
      for (const s of sites) {
        const callerEnv = { comp: m.owner(s), call: null };
        const bind = (x) => (x.call ? { comp: x.comp, call: { el: x.call.el, env: bind(x.call.env) } } : { comp: x.comp, call: { el: s, env: callerEnv } });
        rec(bind(e), [...path, m.at(s)], depth + 1);
      }
    };
    rec(env, [], 0);
    return out;
  }

  #worst(inst) {
    const order = { never: 0, sometimes: 1, unknown: 2, always: 3 };
    const w = [...inst].sort((a, b) => order[a.r.v] - order[b.r.v])[0].r;
    return { v: w.v, source: w.source, texts: w.texts, when: w.when, glyph: w.glyph, spinner: w.spinner, why: [...w.why] };
  }

  #noop(e, env) {
    const { m, ts } = this;
    const n = m.resolveNode(e, env)?.node;
    if (!n || !(ts.isArrowFunction(n) || ts.isFunctionExpression(n))) return false;
    const stop = (x) => /^\w+\??\.(stopPropagation|preventDefault)\??\.?\(\)$/.test(m.text(x));
    if (!ts.isBlock(n.body)) return stop(n.body) || m.text(n.body) === 'undefined';
    return n.body.statements.every((s) => ts.isExpressionStatement(s) && stop(s.expression));
  }

  #purpose(el) {
    const t = this.m.text(el).slice(0, 900);
    const head = this.m.text(this.m.opening(el));
    const on = /on(?:Press|LongPress|ValueChange)=\{(.{0,160})/.exec(head)?.[1] ?? '';
    for (const src of [on, head, t]) for (const [p, re] of PURPOSES) if (re.test(src)) return p;
    return 'other';
  }

  #role(el, h, env) {
    const { m } = this;
    for (const n of ['accessibilityRole', 'role']) {
      const a = m.attr(el, n, env);
      if (a.state === 'present') { const v = a.expr ? m.value(a.expr, a.env) : undefined; return { v: 'explicit', value: v?.v ?? m.text(a.expr) }; }
      if (a.state === 'unknown') return { v: 'unknown' };
    }
    return h.role ? { v: 'native', value: h.role } : { v: 'missing' };
  }

  /** Keys written in accessibilityState and the aria- shorthands. null when the object cannot be read. */
  #state(el, env) {
    const { m, ts } = this; const keys = new Set();
    for (const n of ['selected', 'checked', 'expanded', 'disabled', 'busy']) if (m.attr(el, `aria-${n}`, env).state !== 'absent') keys.add(n);
    const a = m.attr(el, 'accessibilityState', env);
    if (a.state === 'unknown') return null;
    if (a.state === 'present') {
      const branches = []; const split = (e) => { e = m.unwrap(e); if (ts.isConditionalExpression(e)) { split(e.whenTrue); split(e.whenFalse); } else branches.push(e); };
      split(a.expr);
      for (const b of branches) {
        if (b.getText() === 'undefined') continue;
        const o = m.object(b, a.env);
        if (!o) return null;
        for (const p of o.node.properties) { if (ts.isSpreadAssignment(p)) return null; keys.add(p.name.getText()); }
      }
    }
    return keys;
  }

  #conditions(e, out, depth = 0) {
    const { m, ts } = this;
    const visit = (n) => {
      if (ts.isConditionalExpression(n)) out.push(m.unwrap(n.condition));
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) out.push(m.unwrap(n.left));
      ts.forEachChild(n, visit);
    };
    visit(e);
    return out;
  }

  #initOf(n) {
    const d = this.ts.isIdentifier(n) ? this.m.resolveName(n)?.decl : null;
    return d && this.ts.isVariableDeclaration(d) && d.initializer ? this.m.unwrap(d.initializer) : null;
  }

  /** Conditions that change only how the control looks and read like "this one is on". */
  #visualState(el, env) {
    const { m, ts } = this; const conds = [];
    const look = (x, self) => {
      if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x)) {
        if (!self) { const t = m.tagTarget(m.opening(x).tagName, env); if (t.mod && ['press', 'switch', 'input'].includes(host(t.mod, t.name).type)) return; }
        for (const a of m.opening(x).attributes.properties) if (ts.isJsxAttribute(a) && a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression && /^(style|color|fill|stroke|backgroundColor|variant)$/.test(a.name.getText())) this.#conditions(a.initializer.expression, conds);
        for (const c of x.children ?? []) look(c, false);
      } else ts.forEachChild(x, (c) => look(c, false));
    };
    look(el, true);
    const on = new Map();
    const words = (n) => {
      if (ts.isPrefixUnaryExpression(n)) return words(m.unwrap(n.operand));
      if (ts.isBinaryExpression(n) && /^(===|==|!==)$/.test(n.operatorToken.getText())) {
        const r = n.right.getText();
        if (BUSY_WORD.test(n.getText())) return false;
        if (/^(null|undefined|0|''|""|true|false|Platform)/.test(r) || /Platform\.|\.length|index\b|idx\b|^i\b/.test(m.text(n))) return false;
        return true;
      }
      if (ts.isCallExpression(n)) return /\.(has|includes)\(/.test(n.getText());
      if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) {
        const t = n.getText(); if (BUSY_WORD.test(t)) return false;
        if (ON_WORD.test(t)) return true;
        const i = this.#initOf(n); return !!i && i !== n && (ts.isBinaryExpression(i) || ts.isCallExpression(i)) && words(i);
      }
      return false;
    };
    for (const c of conds) if (words(c)) on.set(m.text(c).replace(/^!/, ''), c);
    return on;
  }

  #mentions(node, cond) { return !!node && this.m.text(node).replace(/\s/g, '').includes(cond.replace(/\s/g, '')); }

  #rules(c, el, h, env, inst) {
    const { m, ts } = this; const add = (f) => { if (!c.flags.includes(f)) c.flags.push(f); };
    const bad = inst.filter((i) => i.r.v === 'never'), some = inst.filter((i) => i.r.v === 'sometimes');
    const focusable = !c.notFocusable;
    if (focusable) {
      if (bad.length && c.kind === 'native-picker') c.device.push('native-picker-name');
      else if (bad.length) add({ input: 'input-unnamed', backdrop: 'unnamed-backdrop' }[c.kind] ?? 'unnamed');
      else if (some.length) add(some.some((i) => i.r.spinner) ? 'name-lost-while-busy' : 'sometimes-unnamed');
      if (inst.some((i) => i.r.v === 'always' && i.r.glyph)) add('symbol-only-name');
      if (c.kind === 'input' && inst.some((i) => i.r.source === 'placeholder' && i.r.v !== 'never')) add('input-placeholder-only');
      if (inst.some((i) => i.r.v === 'unknown')) c.unresolved.push(...new Set(inst.filter((i) => i.r.v === 'unknown').flatMap((i) => [...i.r.why, i.unresolved].filter(Boolean))));
      if (c.role.v === 'missing' && c.kind !== 'backdrop') add('missing-role');
      if (c.role.v === 'unknown') c.unresolved.push('role arrives through a spread');
    } else {
      c.device.push('wrapper-not-focusable');
    }
    if (c.role.value === 'adjustable' && h.type !== 'slider' && m.attr(el, 'onAccessibilityAction', env).state === 'absent') add('adjustable-without-actions');

    if (c.context.some((x) => x.end === 'swallowed')) { add('swallowed-by-wrapper'); c.alwaysSwallowed = c.context.every((x) => x.end === 'swallowed'); }
    if (c.context.some((x) => x.end === 'hidden')) add('hidden-from-assistive-tech');

    if (focusable && ['press', 'text-press', 'view-press'].includes(c.kind)) {
      const st = this.#state(el, env);
      if (st === null) c.unresolved.push('accessibilityState could not be read');
      else {
        const vis = this.#visualState(el, env);
        const label = m.attr(el, 'accessibilityLabel', env).expr, hint = m.attr(el, 'accessibilityHint', env).expr;
        const dis = m.attr(el, 'disabled', env).expr;
        const open = [...vis].filter(([t, node]) => {
          if (this.#mentions(dis, t)) return false;
          if (['selected', 'checked', 'expanded'].some((k) => st.has(k))) return false;
          if (this.#mentions(label, t) || this.#mentions(hint, t)) return false;
          const p = m.propOf(node); if (p?.name && !m.callSites(p.comp).some((s) => m.attr(s, p.name, { comp: m.owner(s), call: null }).state !== 'absent')) return false;
          return !(label ? false : this.#textVaries(el, t));
        });
        if (open.length) { add('state-visual-only'); c.stateConditions = open.map(([t]) => t).slice(0, 4); }
        c.states = [...st];
      }
      const dis = m.attr(el, 'disabled', env);
      const on = m.attr(el, 'onPress', env).expr && m.unwrap(m.attr(el, 'onPress', env).expr);
      if (dis.state === 'absent' && !(st?.has('disabled')) && on && ts.isConditionalExpression(on) && [on.whenTrue, on.whenFalse].some((x) => m.unwrap(x).getText() === 'undefined')) add('disabled-not-exposed');
      if (c.longPressOnly) c.device.push('long-press-only');
      else if (m.attr(el, 'onLongPress', env).state !== 'absent' && m.attr(el, 'accessibilityHint', env).state === 'absent' && m.attr(el, 'accessibilityActions', env).state === 'absent') c.device.push('long-press-not-announced');
      if (c.kind === 'text-press' && this.#insideText(el)) c.device.push('inline-link');
    }
    if (c.kind === 'press' || c.kind === 'view-press') {
      const sizes = inst.map((i) => this.size.of(el, i.env)).filter(Boolean);
      const s = sizes.sort((a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h))[0];
      if (s) { c.size = s; if (Math.min(s.w, s.h) < this.config.minTouch) add('small-target'); }
    }
  }

  /** The control's own drawn text changes with the condition, so a reader hears a difference. */
  #textVaries(el, cond) {
    const { m, ts } = this; let hit = false;
    const visit = (n) => {
      if (hit) return;
      if (ts.isJsxExpression(n) && n.expression && !ts.isJsxAttribute(n.parent)) {
        const e = m.unwrap(n.expression);
        const c = ts.isConditionalExpression(e) ? e.condition : ts.isBinaryExpression(e) ? e.left : null;
        if (c && this.#mentions(c, cond)) { const r = this.names.expr(e, { comp: m.owner(el), call: null }); if (r.v !== 'never' && !r.glyph) hit = true; }
      }
      ts.forEachChild(n, visit);
    };
    visit(el);
    return hit;
  }

  #insideText(el) {
    const p = this.ts.findAncestor(el.parent, (n) => this.ts.isJsxElement(n));
    if (!p) return false;
    const t = this.m.tagTarget(p.openingElement.tagName, { comp: this.m.owner(p), call: null });
    return t.mod ? host(t.mod, t.name).type === 'text' : false;
  }

  /** Call sites that hand an accessibility prop to a component that never reads it. */
  droppedProps() {
    const { m, ts } = this; const out = [];
    for (const { el, target } of m.elements) {
      if (!target?.comp || m.graphOnly.has(m.rel(el))) continue;
      for (const a of m.opening(el).attributes.properties) {
        if (!ts.isJsxAttribute(a) || !/^accessibility(Label|Role|State|Hint)$/.test(a.name.getText())) continue;
        if (!this.#reads(target.comp, a.name.getText())) out.push({ file: m.rel(el), line: m.line(el), component: target.comp.name, definedIn: target.comp.rel, prop: a.name.getText(), el });
      }
    }
    return out;
  }

  #reads(comp, name) {
    const { m, ts } = this; let hit = false;
    const visit = (n) => {
      if (hit) return;
      if ((ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) && !ts.isBindingElement(n.parent)) { const p = m.propOf(n); if (p && p.comp === comp && (p.name === name || p.rest)) hit = true; }
      if (ts.isIdentifier(n) && !hit) { const d = comp.fn.parameters[0]; if (d && ts.isIdentifier(d.name) && n.text === d.name.text && !ts.isPropertyAccessExpression(n.parent) && n.parent !== d) hit = true; }
      ts.forEachChild(n, visit);
    };
    if (comp.fn.body) visit(comp.fn.body);
    return hit;
  }

  /** Drawn failure text with neither an alert role nor a live region on it or around it. */
  silentFailures() {
    const { m, ts } = this; const out = [];
    const FAIL = /(err(or)?|fail(ed|ure)?)(\b|[A-Z_]|$)/i;
    for (const { el, target } of m.elements) {
      if (target?.mod !== 'react-native' || target.name !== 'Text' || m.graphOnly.has(m.rel(el))) continue;
      const cond = ts.findAncestor(el.parent, (n) => ts.isConditionalExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) || m.isFn(n));
      const test = cond && (ts.isConditionalExpression(cond) ? cond.condition : ts.isBinaryExpression(cond) ? cond.left : null);
      const body = m.text(el).slice(0, 400);
      if (!test || !FAIL.test(m.text(test)) || (ts.isConditionalExpression(cond) && el.pos >= cond.whenFalse.pos)) continue;
      let live = false;
      for (let n = el; n && !m.isFn(n); n = n.parent) if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) if (/accessibilityLiveRegion|accessibilityRole="alert"|role="alert"|aria-live/.test(m.opening(n).getText())) live = true;
      const announces = /announceForAccessibility/.test(el.getSourceFile().text);
      out.push({ file: m.rel(el), line: m.line(el), component: m.owner(el)?.name, when: m.text(test).slice(0, 90), text: body.slice(0, 120), announced: live || announces, el });
    }
    return out;
  }
}

module.exports = { Controls };
