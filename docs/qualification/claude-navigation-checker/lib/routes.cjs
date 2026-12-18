'use strict';
const { ts, PLATFORMS, PLATFORM_EXT, splitName, propName, unwrap, lineOf, fs, path } = require('./common.cjs');

const isGroup = (s) => /^\(.+\)$/.test(s);
const isCatchAll = (s) => /^\[\.\.\..+\]$/.test(s);
const isDynamic = (s) => /^\[[^.].*\]$/.test(s);
const paramOf = (s) => (isCatchAll(s) ? s.slice(4, -1) : isDynamic(s) ? s.slice(1, -1) : null);
/** '(a,b)' is Expo's array syntax: the same file belongs to each listed group. */
const groupNames = (s) => s.slice(1, -1).split(',').map((x) => `(${x.trim()})`);

/** Build one route per app file, per platform, with base files overridden by platform siblings. */
function buildRoutes(files, config) {
  const byId = new Map();
  for (const f of files) {
    if (f.category !== 'screen') continue;
    const nm = splitName(f.rel);
    const id = nm.base.slice(config.appDir.length + 1);
    if (!byId.has(id)) {
      const raw = id.split('/');
      const segs = raw[raw.length - 1] === 'index' ? raw.slice(0, -1) : raw;
      byId.set(id, {
        id, segs, isIndex: raw[raw.length - 1] === 'index', files: {}, siblings: [],
        params: segs.map(paramOf).filter(Boolean),
        pattern: `/${segs.filter((s) => !isGroup(s)).join('/')}`,
      });
    }
    const r = byId.get(id);
    r.siblings.push(f.rel);
    for (const p of nm.platform ? PLATFORM_EXT[nm.platform] : PLATFORMS) {
      const cur = r.files[p];
      // the most specific platform file wins: .ios over .native over the base file
      const rank = nm.platform === null ? 0 : nm.platform === '.native' ? 1 : 2;
      if (!cur || rank > cur.rank) r.files[p] = { rel: f.rel, rank };
    }
  }
  const routes = [...byId.values()];
  for (const r of routes) { r.platforms = PLATFORMS.filter((p) => r.files[p]); r.file = (r.files.ios || r.files.android || r.files.web).rel; }
  return routes.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Match path segments against one route. A segment is
 *   { lit:'x' } literal text, { hole:true } one runtime value, { hole:true, lits:[..] } text mixed with a runtime value.
 * Returns null or { holeAsStatic, groupsNamed } where holeAsStatic counts runtime values that
 * would have to equal a fixed folder name for the route to match.
 */
function matchOne(segs, route) {
  let best = null;
  const go = (i, j, acc) => {
    if (j === route.segs.length) { if (i === segs.length && (!best || acc.groupsNamed > best.groupsNamed)) best = { ...acc }; return; }
    const r = route.segs[j];
    if (isGroup(r)) {
      if (i < segs.length && segs[i].lit !== undefined && groupNames(r).includes(segs[i].lit)) go(i + 1, j + 1, { ...acc, groupsNamed: acc.groupsNamed + 1 });
      go(i, j + 1, acc);
      return;
    }
    if (isCatchAll(r)) {
      for (let k = i + 1; k <= segs.length; k++) if (segs.slice(i, k).every((s) => !(s.lit !== undefined && isGroup(s.lit)))) go(k, j + 1, { ...acc, bind: { ...acc.bind, [paramOf(r)]: segs.slice(i, k) } });
      return;
    }
    if (i >= segs.length) return;
    const s = segs[i];
    if (s.lit !== undefined && isGroup(s.lit)) return; // a group name the route does not have
    if (isDynamic(r)) { if (s.lit === '') return; go(i + 1, j + 1, { ...acc, bind: { ...acc.bind, [paramOf(r)]: [s] } }); return; }
    if (s.lit !== undefined) { if (s.lit === r) go(i + 1, j + 1, acc); return; }
    if (mixedCouldEqual(s, r)) go(i + 1, j + 1, { ...acc, holeAsStatic: acc.holeAsStatic + 1 });
  };
  go(0, 0, { holeAsStatic: 0, groupsNamed: 0, bind: {} });
  return best;
}
function mixedCouldEqual(seg, name) {
  if (!seg.parts) return true;
  const first = seg.parts[0]; const last = seg.parts[seg.parts.length - 1];
  return (first.lit === undefined || name.startsWith(first.lit)) && (last.lit === undefined || name.endsWith(last.lit));
}

const specificity = (r) => r.segs.filter((s) => !isGroup(s)).map((s) => (isCatchAll(s) ? 2 : isDynamic(s) ? 1 : 0));
function compareSpecificity(a, b) {
  const x = specificity(a); const y = specificity(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 3) - (y[i] ?? 3); if (d) return d; }
  return 0;
}

/**
 * Resolve a path to a screen on one platform.
 * status: 'match' | 'runtime-choice' (a runtime value picks between fixed screens) | 'none'
 */
function resolve(segs, routes, platform, sourceGroups = []) {
  const hits = [];
  for (const r of routes) { if (!r.platforms.includes(platform)) continue; const m = matchOne(segs, r); if (m) hits.push({ r, m }); }
  const certain = hits.filter((h) => h.m.holeAsStatic === 0);
  if (!certain.length) return hits.length ? { status: 'runtime-choice', candidates: hits.map((h) => h.r.id) } : { status: 'none' };
  const shared = (r) => r.segs.filter((s) => isGroup(s) && sourceGroups.includes(s)).length;
  const groups = (r) => r.segs.filter(isGroup).length;
  certain.sort((a, b) => compareSpecificity(a.r, b.r) || b.m.groupsNamed - a.m.groupsNamed || shared(b.r) - shared(a.r) || groups(a.r) - groups(b.r) || (a.r.id < b.r.id ? -1 : 1));
  const top = certain[0];
  const rivals = certain.slice(1).filter((h) => compareSpecificity(h.r, top.r) === 0 && h.m.groupsNamed === top.m.groupsNamed).map((h) => h.r.id);
  return { status: 'match', route: top.r, bind: top.m.bind, rivals, staticSiblings: hits.filter((h) => h.m.holeAsStatic > 0).map((h) => h.r.id) };
}

/** Read PORTAVA_ROUTES / PORTAVA_LAYOUT_FILES from the registry with the parser, not a text scan. */
function readRegistry(root, config) {
  const file = path.join(root, config.registryFile);
  if (!fs.existsSync(file)) return null;
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out = { routes: [], layouts: [] };
  const read = (arr) => arr.elements.map(unwrap).filter(ts.isObjectLiteralExpression).map((o) => {
    const row = { line: lineOf(sf, o.getStart()) };
    for (const p of o.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const v = unwrap(p.initializer); const k = propName(p.name);
      row[k] = ts.isStringLiteralLike(v) ? v.text : v.kind === ts.SyntaxKind.TrueKeyword ? true : v.kind === ts.SyntaxKind.FalseKeyword ? false : v.kind === ts.SyntaxKind.NullKeyword ? null : v.getText();
    }
    return row;
  });
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const init = unwrap(n.initializer);
      if (ts.isArrayLiteralExpression(init)) {
        if (n.name.getText() === config.registryRoutes) out.routes = read(init);
        if (n.name.getText() === config.registryLayouts) out.layouts = read(init);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function reconcileRegistry(registry, routes, files, config) {
  if (!registry) return { present: false };
  const strip = (rel) => splitName(rel).base.slice(config.appDir.length + 1);
  const layoutIds = files.filter((f) => f.category === 'layout').map((f) => strip(f.rel));
  const special = files.filter((f) => f.category === 'special').map((f) => strip(f.rel));
  const regIds = registry.routes.map((r) => r.path); const regLayouts = registry.layouts.map((r) => r.path);
  const dup = (xs) => [...new Set(xs.filter((x, i) => xs.indexOf(x) !== i))];
  const keys = new Set(registry.routes.map((r) => r.key));
  const ids = new Set(routes.map((r) => r.id));
  return {
    present: true, screenFiles: routes.length, registeredScreens: registry.routes.length, layoutFiles: layoutIds.length, registeredLayouts: registry.layouts.length,
    filesMissingFromRegistry: routes.map((r) => r.id).filter((id) => !regIds.includes(id)),
    registryWithoutFile: registry.routes.filter((r) => !ids.has(r.path) && !special.includes(r.path)).map((r) => ({ key: r.key, path: r.path, line: r.line })),
    layoutsMissingFromRegistry: layoutIds.filter((id) => !regLayouts.includes(id)), layoutsWithoutFile: regLayouts.filter((id) => !layoutIds.includes(id)),
    duplicatePaths: dup(regIds), duplicateKeys: dup(registry.routes.map((r) => r.key)),
    unknownParents: registry.routes.filter((r) => r.parent && !keys.has(r.parent)).map((r) => ({ key: r.key, parent: r.parent, line: r.line })),
  };
}

/** A literal path string ('/trip/[id]') to segments. */
const literalSegs = (p) => p.split('/').filter(Boolean).map((lit) => ({ lit }));

module.exports = { buildRoutes, resolve, readRegistry, reconcileRegistry, isGroup, isDynamic, isCatchAll, paramOf, literalSegs };
