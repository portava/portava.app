'use strict';
/**
 * Re-checks hand-reviewed findings against the code being scanned.
 *
 * A finding never carries a line number. Each target holds an exact quote from
 * the element's opening tag and the rule that made it a fault. It is open only
 * when the quote is still there AND the rule still fires on that element.
 * "Evidence" quotes are facts the reviewer relied on that no rule can check;
 * if one disappears the finding is set aside for a new review.
 */
const squash = (s) => s.replace(/\s+/g, ' ').trim();

class Reviews {
  constructor({ model, context, controls, silent, reviews }) {
    this.m = model; this.context = context; this.ts = model.ts; this.controls = controls; this.reviews = reviews;
    this.byEl = new Map(controls.map((c) => [c.el, c]));
    this.silent = new Map(silent.map((s) => [s.el, s]));
    this.files = new Map(model.sourceFiles.map((f) => [model.rel(f), f]));
    this.flat = new Map();
  }

  /** The file's text with runs of white space collapsed, plus a map back to real positions. */
  #flat(sf) {
    if (this.flat.has(sf)) return this.flat.get(sf);
    const src = sf.text; let out = ''; const pos = []; let gap = false;
    for (let i = 0; i < src.length; i++) {
      if (/\s/.test(src[i])) { gap = out.length > 0; continue; }
      if (gap) { out += ' '; pos.push(i - 1); gap = false; }
      out += src[i]; pos.push(i);
    }
    const r = { out, pos }; this.flat.set(sf, r); return r;
  }

  find(file, quote, nth) {
    const sf = this.files.get(file);
    if (!sf) return { why: 'file is missing or outside the scanned set' };
    const { out, pos } = this.#flat(sf); const q = squash(quote); const hits = [];
    for (let i = out.indexOf(q); i >= 0; i = out.indexOf(q, i + 1)) hits.push(pos[i]);
    if (!hits.length) return { why: 'quoted source is gone' };
    if (hits.length > 1 && !nth) return { why: `quote matches ${hits.length} places` };
    const at = hits[(nth ?? 1) - 1];
    return at === undefined ? { why: 'fewer matches than expected' } : { sf, at, line: sf.getLineAndCharacterOfPosition(at).line + 1 };
  }

  /** Innermost element whose opening tag contains the position. */
  #element(sf, at) {
    const { ts } = this; let hit = null;
    const visit = (n) => {
      if (at < n.getStart(sf) || at >= n.end) return;
      if (ts.isJsxOpeningElement(n)) hit = n.parent; else if (ts.isJsxSelfClosingElement(n)) hit = n;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return hit;
  }

  /** True for the wrapper itself and for a wrapper drawn inside it on the same surface. */
  #within(inner, outer) {
    for (let n = inner; n; n = n.parent) {
      if (n === outer) return true;
      if (this.ts.isJsxElement(n) && this.context.kind(n) === 'modal') return false;
    }
    return false;
  }

  #fires(t, el) {
    if (t.rule === 'swallows-controls') return this.context.group(el) === true ? this.controls.filter((c) => !c.off && !['inert', 'shield', 'backdrop'].includes(c.kind) && c.context?.some((x) => x.end === 'swallowed' && this.#within(x.byEl, el))) : [];
    if (t.rule === 'failure-not-announced') { const s = this.silent.get(el); return s && !s.announced ? [{ silent: s }] : []; }
    const c = this.byEl.get(el);
    return c && !c.off && c.flags.includes(t.rule) ? [c] : [];
  }

  check() {
    return this.reviews.map((r) => {
      const targets = (r.targets ?? []).map((t) => {
        const f = this.find(t.file, t.quote, t.nth);
        if (f.why) {
          const left = this.controls.filter((c) => c.file === t.file && (t.rule === 'swallows-controls' ? c.flags.includes('swallowed-by-wrapper') : c.flags.includes(t.rule))).length;
          return { ...t, status: 'stale', why: f.why, stillInFile: left };
        }
        const el = this.#element(f.sf, f.at);
        if (!el) return { ...t, status: 'stale', why: 'quote is no longer inside a JSX opening tag', line: f.line };
        const hits = this.#fires(t, el);
        const controls = hits.filter((h) => h.key);
        const out = { ...t, line: f.sf.getLineAndCharacterOfPosition(el.getStart(f.sf)).line + 1, status: hits.length ? 'open' : 'fixed', controls };
        Object.defineProperty(out, 'el', { value: el, enumerable: false });
        return out;
      });
      const evidence = (r.evidence ?? []).map((e) => { const f = this.find(e.file, e.quote, e.nth ?? 1); return { ...e, status: f.why ? 'stale' : 'holds', line: f.line, why: f.why }; });
      const open = targets.filter((t) => t.status === 'open').length;
      const stale = targets.filter((t) => t.status === 'stale').length;
      const moved = evidence.some((e) => e.status === 'stale');
      let status = open === targets.length ? 'open' : open ? 'partly-open' : stale ? 'stale' : 'fixed';
      if (open && moved) status = 'evidence-changed';
      return { ...r, targets, evidence, status, openTargets: open, staleTargets: stale };
    });
  }
}

module.exports = { Reviews, squash };
