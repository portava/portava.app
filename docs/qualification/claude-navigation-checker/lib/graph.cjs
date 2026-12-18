'use strict';
const { ts } = require('./common.cjs');
const { closure } = require('./program.cjs');
const { resolve, literalSegs } = require('./routes.cjs');
const { isUnconditional } = require('./sinks.cjs');

/** Which screens can render a given source file. */
function screenLookup(index, routes) {
  const byFile = new Map(); for (const r of routes) for (const f of r.siblings) byFile.set(f, r.id);
  const cache = new Map();
  return (file) => { if (!cache.has(file)) { const up = closure(file, index.importers); cache.set(file, { screens: [...up].filter((f) => byFile.has(f)).map((f) => byFile.get(f)).sort(), global: [...up].some((f) => /(^|\/)_layout\./.test(f)) }); } return cache.get(file); };
}

function analyseGraph({ sites, routes, registry, screensOf, config, layoutScreens }) {
  const edges = new Map(); const incoming = new Map(); const globalTargets = new Set();
  const link = (from, to, how) => { if (!edges.has(from)) edges.set(from, new Set()); edges.get(from).add(to); if (from !== to) { if (!incoming.has(to)) incoming.set(to, new Set()); incoming.get(to).add(how); } };
  const auto = [];
  for (const s of sites) {
    const src = screensOf(s.file);
    for (const t of s.targets || []) {
      const to = t.screen ? [t.screen] : t.candidates || []; if (!to.length) continue;
      for (const id of to) {
        if (s.share) { if (!incoming.has(id)) incoming.set(id, new Set()); incoming.get(id).add('generated link'); continue; }
        for (const from of src.screens) link(from, id, `${s.file}:${s.line}`);
        if (src.global) { globalTargets.add(id); if (!incoming.has(id)) incoming.set(id, new Set()); incoming.get(id).add(`${s.file}:${s.line} (always mounted)`); }
        const own = routes.find((r) => r.siblings.includes(s.file));
        if (own && (s.redirect || (s.action === 'router.replace' && inEffect(s.node)))) auto.push({ from: own.id, to: id, unconditional: isUnconditional(s.node), file: s.file, line: s.line });
      }
    }
  }
  const tabs = layoutScreens.filter((l) => l.navigator === 'Tabs' && l.name).map((l) => `${l.file.replace(/\/_layout\..*$/, '').replace(new RegExp(`^${config.appDir}/`), '')}/${l.name}`);
  const visible = layoutScreens.filter((l) => l.navigator === 'Tabs' && l.name && !l.hidden).map((l) => `${l.file.replace(/\/_layout\..*$/, '').replace(new RegExp(`^${config.appDir}/`), '')}/${l.name}`);
  const start = [...config.entryRoutes, ...visible, ...globalTargets]; const seen = new Set(start); const q = [...start];
  while (q.length) for (const n of edges.get(q.pop()) || []) if (!seen.has(n)) { seen.add(n); q.push(n); }
  const reg = new Map(((registry && registry.routes) || []).map((r) => [r.path, r]));
  const unreached = routes.filter((r) => !seen.has(r.id)).map((r) => { const g = reg.get(r.id) || {}; return { screen: r.id, file: r.file, linkedOnlyFrom: [...(incoming.get(r.id) || [])].slice(0, 5), registryDeepLink: g.deepLink || null, featureFlag: g.featureFlag || null, adminOnly: !!g.adminOnly }; });
  return { edges, incoming, unreached, reached: seen.size, tabs, autoRedirects: auto, ...cycles(auto) };
}

function inEffect(node) { for (let n = node; n.parent; n = n.parent) if (ts.isCallExpression(n) && /^use(Layout|Focus)?Effect$/.test(n.expression.getText())) return true; return false; }

function cycles(auto) {
  const find = (list) => {
    const adj = new Map(); for (const e of list) { if (!adj.has(e.from)) adj.set(e.from, []); adj.get(e.from).push(e); }
    const out = new Map();
    const walk = (id, path) => { for (const e of adj.get(id) || []) { const i = path.findIndex((x) => x.from === e.to); const next = [...path, e]; if (i >= 0 || e.to === e.from) { const loop = i >= 0 ? next.slice(i) : [e]; const key = loop.map((x) => x.from).sort().join('>'); if (!out.has(key)) out.set(key, loop); } else if (path.length < 12) walk(e.to, next); } };
    for (const id of adj.keys()) walk(id, []);
    return [...out.values()];
  };
  const certain = find(auto.filter((e) => e.unconditional)); const keys = new Set(certain.map((c) => c.map((x) => x.from).sort().join('>')));
  return { redirectCycles: certain, conditionalCycles: find(auto).filter((c) => !keys.has(c.map((x) => x.from).sort().join('>'))) };
}

/** Registry deepLink values should open the screen they are registered on. */
function checkDeepLinks(registry, routes) {
  if (!registry) return [];
  return registry.routes.filter((r) => typeof r.deepLink === 'string').map((r) => {
    const segs = literalSegs(r.deepLink).map((s) => (/^\[.+\]$/.test(s.lit) ? { hole: true, parts: [{ hole: true, expr: s.lit }] } : s));
    const hit = resolve(segs, routes, 'ios'); return { key: r.key, path: r.path, deepLink: r.deepLink, line: r.line, resolvesTo: hit.status === 'match' ? hit.route.id : null, ok: hit.status === 'match' && hit.route.id === r.path };
  });
}

/** Stack.Screen / Tabs.Screen names should name a real child of their layout. */
function checkLayoutScreens(layoutScreens, routes, layoutFiles, config) {
  const layoutIds = layoutFiles.map((f) => f.replace(new RegExp(`^${config.appDir}/`), '').replace(/\/?_layout\.[a-z]+$/, '')).filter(Boolean);
  return layoutScreens.filter((l) => l.name).map((l) => {
    const dir = l.file.replace(new RegExp(`^${config.appDir}/`), '').replace(/\/?_layout\..*$/, ''); const id = dir ? `${dir}/${l.name}` : l.name;
    const ok = routes.some((r) => r.id === id) || layoutIds.includes(id) || l.name === '+not-found';
    return { ...l, id, ok };
  });
}

/**
 * Screens a generated link can open with the app closed, and the Back calls in them that never ask
 * whether there is anything to go back to. A lead: the phone decides whether a link opens the app.
 */
function coldStartBack(sites, routes) {
  const own = (s) => routes.find((r) => r.siblings.includes(s.file)); const by = new Map();
  const add = (id, how) => { if (!by.has(id)) { by.set(id, new Set([how])); return true; } const had = by.get(id).has(how); by.get(id).add(how); return !had; };
  for (const s of sites) if (s.share) for (const t of s.targets || []) if (t.screen) add(t.screen, `link built at ${s.file}:${s.line}`);
  for (let more = true; more;) {
    more = false;
    for (const s of sites) { const r = own(s); if (!r || !by.has(r.id) || !(s.redirect || s.action === 'router.replace')) continue; for (const t of s.targets || []) if (t.screen && t.screen !== r.id && add(t.screen, `replaced from ${s.file}:${s.line}`)) more = true; }
  }
  return [...by].map(([screen, how]) => ({ screen, openedBy: [...how], unguardedBack: sites.filter((s) => /\.(back|goBack)$/.test(s.action) && s.history && !s.checksHistory && (own(s) || {}).id === screen).map((s) => `${s.file}:${s.line}`) })).filter((x) => x.unguardedBack.length);
}

/** A push whose only possible source screen is also its destination opens a second copy of the same screen. */
function selfPushes(sites) {
  return sites.filter((s) => /push$|^helper:/.test(s.action) && !s.usedBy.global && s.usedBy.screens.length === 1 && (s.targets || []).length && s.targets.every((t) => t.screen === s.usedBy.screens[0]))
    .map((s) => ({ site: s.id, at: `${s.file}:${s.line}`, expression: s.expr, screen: s.usedBy.screens[0] }));
}

module.exports = { screenLookup, analyseGraph, checkDeepLinks, checkLayoutScreens, coldStartBack, selfPushes };
