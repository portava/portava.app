'use strict';
const { ts, unwrap, isFunctionLike, oneLine } = require('./common.cjs');
const { resolve, isGroup, literalSegs } = require('./routes.cjs');
const { toHrefs, textOf, toSegments, splitUrl } = require('./href.cjs');
const { screenParams } = require('./params.cjs');

const RULES = {
  NAV001: ['confirmed', 'dead-target', 'No screen file answers this path'],
  NAV002: ['confirmed', 'missing-dynamic-param', 'A [param] in the pathname is never supplied'],
  NAV003: ['confirmed', 'conflicting-param', 'The same parameter is supplied twice with different values'],
  NAV004: ['confirmed', 'platform-gap', 'The path has no screen on a platform that ships this call'],
  NAV005: ['confirmed', 'redirect-cycle', 'Automatic redirects lead back to the same screen'],
  NAV006: ['confirmed', 'screen-without-default-export', 'The target file exports no screen component'],
  NAV101: ['suspected', 'unread-param', 'The call sends a parameter the target screen never reads'],
  NAV102: ['suspected', 'missing-query-param', 'The target declares a required parameter this call does not send'],
  NAV103: ['suspected', 'id-kind', 'The value looks like an id of a different kind'],
  NAV104: ['suspected', 'nullable-id', 'The id can be null or undefined and no guard is visible'],
  NAV105: ['suspected', 'duplicate-param', 'The same parameter is supplied twice'],
  NAV106: ['suspected', 'empty-id', 'A fallback makes the id an empty string, so the path loses a segment'],
  NAV107: ['suspected', 'link-without-screen', 'A generated web or app link has no matching app screen'],
  NAV108: ['suspected', 'slash-in-value', 'The path only matches if a runtime value contains a slash'],
  NAV110: ['suspected', 'dead-route-in-shared-field', 'A typed field this call reads is given a path with no screen somewhere in source'],
  NAV109: ['suspected', 'missing-argument', 'A navigation helper is called without its destination'],
};

class Classifier {
  constructor({ prog, ev, index, routes, readers, config, hidden, registry, filesByRel }) {
    Object.assign(this, { prog, ev, index, routes, readers, config, hidden, filesByRel });
    this.flags = new Map(((registry && registry.routes) || []).map((r) => [r.path, r]));
    this.paramCache = new Map();
    this.excluded = config.excludedDestinations.map((e) => ({ re: new RegExp(e.pattern), reason: e.reason }));
    this.kindOf = new Map(Object.entries(config.idKinds.names).flatMap(([k, names]) => names.map((n) => [n, k])));
  }
  params(route, p) { const k = `${route.id}|${p}`; if (!this.paramCache.has(k)) this.paramCache.set(k, screenParams(route, this.readers, this.index, p)); return this.paramCache.get(k); }
  issue(rule, detail, extra) { return { rule, level: RULES[rule][0], name: RULES[rule][1], detail, ...extra }; }

  classifySite(site) {
    const platforms = this.filesByRel.get(site.file).platforms; site.platforms = platforms;
    const done = (status, why, targets = []) => Object.assign(site, { status, why, targets, issues: targets.flatMap((t) => t.issues || []) });
    if (site.history) return done('intentional', 'history navigation');
    if (site.setParams) return done('intentional', 'updates parameters on the current screen');
    if (site.reload) return done('intentional', 'reload');
    if (site.delegatedTo) return done('delegated', `helper body, checked at ${site.delegatedCallers} caller(s) of ${site.delegatedTo}`);
    if (site.passedCalls) return done('delegated', `router method passed as a value, checked at ${site.passedCalls} call(s)`);
    if (site.nativeNavigation || site.passedAsValue) return done('runtime-only', 'navigation object used without a path');
    if (!site.target) return site.missingArgument ? done('suspected', 'helper called without a destination', [{ text: '(none)', issues: [this.issue('NAV109', 'no destination argument')] }]) : done('runtime-only', 'no destination in source');
    const values = this.ev.evaluate(site.target);
    const hrefs = toHrefs(values, this.ev).filter((h) => h.kind !== 'none');
    if (!hrefs.length) return done('runtime-only', 'target is always null in source');
    const targets = hrefs.map((h) => this.classifyHref(h, site, platforms));
    site.targetValues = targets.length;
    const rank = ['confirmed', 'suspected', 'runtime-only', 'valid', 'excluded', 'intentional'];
    const worst = rank.find((r) => targets.some((t) => t.status === r));
    let status = worst; let why = null;
    if (worst === 'runtime-only') why = [...new Set(targets.filter((t) => t.status === 'runtime-only').map((t) => t.reason))].join(', ');
    if (worst === 'valid' && site.redirect) { status = 'intentional'; why = 'redirect to a screen that exists'; }
    return done(status, why, targets);
  }

  classifyHref(h, site, platforms) {
    if (h.kind === 'unresolved') return { text: h.node ? oneLine(h.node.getText(), 140) : '(unknown)', status: 'runtime-only', reason: h.reason, at: h.node ? this.ev.loc(h.node) : null, issues: [] };
    if (h.kind === 'url') return this.classifyUrl(h, site, platforms);
    if (h.leadingHole) return { text: h.text, status: 'runtime-only', reason: 'path-starts-with-runtime-value', at: h.origin, issues: [] };
    if (site.external) return { text: h.text, status: 'runtime-only', reason: 'external-url-built-at-runtime', at: h.origin, issues: [] };
    const t = { text: h.text, at: h.origin, issues: [], screens: {} };
    let segs = h.segs; const srcSegs = this.sourceRoute(site);
    if (h.relative) { if (!srcSegs) return { ...t, status: 'runtime-only', reason: 'relative-path-from-shared-component' }; segs = joinRelative(srcSegs, h.segs); }
    if (!h.absolute && !h.relative) t.note = 'no leading slash; Expo Router treats it as absolute';
    for (const m of h.missing || []) t.issues.push(m.certain ? this.issue('NAV002', `[${m.name}] has no value in params`) : { rule: 'RT', level: 'runtime-only', detail: `[${m.name}] may come from runtime params` });
    for (const s of h.segs) { const m = s.lit !== undefined && /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(s.lit); if (m) t.issues.push(this.issue('NAV002', `the literal text [${m[1]}] is left in the path`)); }
    if (t.issues.some((i) => i.rule === 'NAV002')) return { ...t, status: 'confirmed' };
    const groups = (srcSegs || []).filter(isGroup); const perPlatform = {};
    for (const p of platforms) perPlatform[p] = resolve(segs, this.routes, p, groups);
    const all = Object.entries(perPlatform); const hit = all.filter(([, r]) => r.status === 'match'); const none = all.filter(([, r]) => r.status === 'none');
    if (!hit.length && none.length === all.length) {
      const deeper = segs.some((s) => s.hole && s.parts.some((p) => p.hole && !p.enc)) && this.couldBeDeeper(segs);
      const rule = site.share ? 'NAV107' : h.emptyAlternative || segs.length < (h.segs.length) ? 'NAV106' : deeper ? 'NAV108' : h.via ? 'NAV110' : 'NAV001';
      t.issues.push(this.issue(rule, `${printPath(segs)} matches no file under ${this.config.appDir}/`, { near: this.nearest(segs) }));
      return { ...t, status: RULES[rule][0] };
    }
    if (!hit.length) return { ...t, status: 'runtime-only', reason: 'runtime-value-selects-the-screen', candidates: [...new Set(all.flatMap(([, r]) => r.candidates || []))] };
    if (none.length) t.issues.push(this.issue('NAV004', `no screen on ${none.map(([p]) => p).join(', ')}`));
    const [p0, first] = hit[0]; const route = first.route;
    Object.assign(t, { screen: route.id, screenFile: route.files[p0].rel, hiddenTab: this.hidden.has(route.id) || undefined, rivals: first.rivals.length ? first.rivals : undefined });
    const reg = this.flags.get(route.id); if (reg && (reg.featureFlag || reg.adminOnly)) t.gate = { featureFlag: reg.featureFlag, adminOnly: reg.adminOnly };
    if (route.noDefaultExport) t.issues.push(this.issue('NAV006', `${t.screenFile} has no default export`));
    const ex = this.excluded.find((e) => e.re.test(route.id));
    if (ex) { t.excludedReason = ex.reason; return { ...t, status: t.issues.some((i) => i.level === 'confirmed') ? 'confirmed' : 'excluded' }; }
    this.checkIds(t, route, first.bind);
    this.checkQuery(t, h, route, p0, site);
    const level = ['confirmed', 'suspected', 'runtime-only'].find((l) => t.issues.some((i) => i.level === l));
    return { ...t, status: level || 'valid', reason: level === 'runtime-only' ? t.issues.find((i) => i.level === level).detail : undefined };
  }

  classifyUrl(h, site, platforms) {
    const scheme = this.config.appSchemes.find((s) => h.text.startsWith(s));
    if (!scheme) return { text: h.text, status: 'intentional', reason: 'external-url', at: h.origin, issues: [] };
    const parts = h.parts.map((p, i) => (i === 0 ? { ...p, lit: `/${p.lit.slice(scheme.length)}` } : p)); const { pathParts } = splitUrl(parts);
    return this.classifyHref({ ...h, kind: 'path', segs: toSegments(pathParts), absolute: true, query: new Map(), openQuery: true, dup: [] }, { ...site, share: true }, platforms);
  }

  sourceRoute(site) { const f = this.filesByRel.get(site.file); if (!f || f.category !== 'screen') return null; const r = this.routes.find((x) => x.siblings.includes(site.file)); return r ? r.id.split('/') : null; }
  couldBeDeeper(segs) { const lead = []; for (const s of segs) { if (s.lit === undefined) break; if (!isGroup(s.lit)) lead.push(s.lit); } return this.routes.some((r) => { const x = r.segs.filter((s) => !isGroup(s)); return x.length > segs.filter((s) => !(s.lit && isGroup(s.lit))).length && lead.every((l, i) => x[i] === l); }); }
  nearest(segs) {
    const want = segs.filter((s) => !(s.lit && isGroup(s.lit))).map((s) => s.lit); const score = (r) => { const x = r.segs.filter((s) => !isGroup(s)); let n = -Math.abs(x.length - want.length); x.forEach((seg, i) => { if (want[i] === undefined) return; if (seg === want[i]) n += 3; else if (seg.replace(/s$/, '') === String(want[i]).replace(/s$/, '')) n += 2; }); return n; };
    return this.routes.map((r) => [score(r), r.id]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, id]) => id);
  }

  checkIds(t, route, bind) {
    for (const [name, segs] of Object.entries(bind || {})) {
      for (const part of segs.flatMap((s) => s.parts || [])) {
        if (!part.hole) continue;
        if (part.nullLiteral) { if (!part.node || !isGuarded(part.node, this.ev)) t.issues.push(this.issue('NAV104', `${name} is null or undefined in this branch (${part.expr})`)); continue; }
        if (!part.node) continue;
        const accepts = this.config.idKinds.accepts[`${route.id}#${name}`]; const kind = this.idKind(part.node);
        if (accepts && kind && !accepts.includes(kind)) t.issues.push(this.issue('NAV103', `${name} expects ${accepts.join(' or ')}, got ${kind} from \`${part.expr}\``, { expr: part.expr }));
        if (part.optional) t.issues.push(this.issue('NAV104', `${name} is optional in params (${part.expr})`, { expr: part.expr }));
        else if (this.isNullable(part.node) && !isGuarded(part.node, this.ev)) t.issues.push(this.issue('NAV104', `${name} comes from \`${part.expr}\`, which can be null or undefined`, { expr: part.expr }));
      }
    }
  }
  idKind(node) {
    let n = unwrap(node);
    while (ts.isCallExpression(n) && ts.isPropertyAccessExpression(unwrap(n.expression))) n = unwrap(unwrap(n.expression).expression);
    const look = (w) => this.kindOf.get(w.replace(/_/g, '').toLowerCase()) || null;
    const name = ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : null; if (!name) return null;
    if (/^(id|entityId|entity_id)$/.test(name)) { if (name !== 'id' || !ts.isPropertyAccessExpression(n)) return null; const r = unwrap(n.expression); const rn = ts.isIdentifier(r) ? r.text : ts.isPropertyAccessExpression(r) ? r.name.text : null; return rn ? look(rn) : null; }
    const m = /^(.*?)_?(Id|ID|id|Uuid)$/.exec(name); if (m && m[1]) return look(m[1]);
    return look(name) === 'handle' ? 'handle' : null;
  }
  isNullable(node) { const t = this.ev.checker.getTypeAtLocation(node); return !!(t && t.isUnion && t.isUnion() && t.types.some((x) => x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) && !(t.flags & ts.TypeFlags.Any)); }

  checkQuery(t, h, route, platform, site) {
    const reads = this.params(route, platform); const sent = [...h.query.keys()];
    for (const d of h.dup) {
      const a = textOf(d.a); const b = textOf(d.b); if (a === b) continue;
      const fixed = [...d.a, ...d.b].every((p) => p.lit !== undefined);
      t.issues.push(this.issue(fixed ? 'NAV003' : 'NAV105', `${d.key} is ${a || "''"} and ${b || "''"}`));
    }
    for (const k of sent) if (route.params.includes(k)) {
      const q = h.query.get(k); const fromPath = t.issues; const seg = pathValue(h, route, k); const a = seg ? textOf(seg) : ''; const b = q.parts ? textOf(q.parts) : '';
      if (a !== b) { const fixed = [...(seg || []), ...(q.parts || [])].every((p) => p.lit !== undefined); fromPath.push(this.issue(fixed ? 'NAV003' : 'NAV105', `${k} is ${a} in the path and ${b} in the query; the path value wins`)); }
    }
    if (!reads.open) {
      const unread = sent.filter((k) => !reads.names.has(k) && !route.params.includes(k) && !ROUTER_PARAMS.has(k));
      if (unread.length) t.issues.push(this.issue('NAV101', `${route.id} never reads ${unread.join(', ')}`, { params: unread, screenReads: [...reads.names.keys()] }));
    }
    t.requiredParams = [...route.params, ...[...reads.names].filter(([k, v]) => v.required && !route.params.includes(k)).map(([k]) => k)];
    if (!h.openQuery && !site.share) {
      const missing = t.requiredParams.filter((k) => !route.params.includes(k) && !sent.includes(k));
      if (missing.length) t.issues.push(this.issue('NAV102', `${route.id} declares ${missing.join(', ')} as required`, { params: missing }));
    }
  }
}

const ROUTER_PARAMS = new Set(['initial', 'screen']);
function pathValue(h, route, name) { const shown = h.segs.filter((s) => !(s.lit && isGroup(s.lit))); const i = route.segs.filter((s) => !isGroup(s)).indexOf(`[${name}]`); const s = shown[i]; return s ? (s.parts || [{ lit: s.lit }]) : null; }
function joinRelative(source, segs) {
  // Expo Router resolves './x' against the current screen's directory
  const base = source.slice(0, -1).map((s) => (/^\[/.test(s) ? { hole: true, parts: [{ hole: true, expr: s }] } : { lit: s }));
  for (const s of segs) { if (s.lit === '.') continue; if (s.lit === '..') { while (base.length && base[base.length - 1].lit && isGroup(base[base.length - 1].lit)) base.pop(); base.pop(); } else base.push(s); }
  return base;
}
const printPath = (segs) => `/${segs.map((s) => (s.lit !== undefined ? s.lit : textOf(s.parts || []))).join('/')}`;

const norm = (s) => s.replace(/[?!\s]/g, '');
/** Look for a visible check on the same expression: if, ternary, &&, early return, or disabled={...}. */
function isGuarded(node, ev) {
  const full = norm(node.getText()); const names = new Set([full]);
  for (let n = unwrap(node); ts.isPropertyAccessExpression(n) && n.questionDotToken; n = unwrap(n.expression)) { const s = ev.checker.getSymbolAtLocation(n.name); const t = s && ev.checker.getTypeOfSymbol(s); if (t && t.isUnion() && t.types.some((x) => x.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))) break; names.add(norm(n.expression.getText())); }
  const mentions = (e, depth = 0) => {
    const txt = norm(e.getText()); for (const nm of names) { const i = txt.indexOf(nm); if (i >= 0 && !/[\w$]/.test(txt[i + nm.length] || '') && !/[\w$.]/.test(txt[i - 1] || '')) return true; }
    if (depth > 1) return false;
    let hit = false; const visit = (x) => { if (hit) return; if (ts.isIdentifier(x)) { const d = ev.decl(x); if (d && ts.isVariableDeclaration(d) && d.initializer && !isFunctionLike(unwrap(d.initializer)) && d.initializer.getText().length < 400 && mentions(d.initializer, depth + 1)) hit = true; } ts.forEachChild(x, visit); }; visit(e); return hit;
  };
  for (let n = node; n.parent; n = n.parent) {
    const p = n.parent;
    if ((ts.isIfStatement(p) || ts.isConditionalExpression(p)) && (p.expression || p.condition) !== n && mentions(p.expression || p.condition)) return true;
    if (ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && mentions(p.left)) return true;
    if (ts.isJsxAttribute(p)) { const dis = p.parent.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === 'disabled' && a.initializer); if (dis && mentions(dis.initializer)) return true; }
    if (ts.isBlock(p) || ts.isSourceFile(p)) for (const s of p.statements) { if (s === n) break; if (ts.isIfStatement(s) && /\breturn\b|\bthrow\b|\bcontinue\b/.test(s.thenStatement.getText()) && mentions(s.expression)) return true; }
  }
  return false;
}

module.exports = { Classifier, RULES, literalSegs, printPath };
