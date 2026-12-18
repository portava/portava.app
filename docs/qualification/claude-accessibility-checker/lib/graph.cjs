'use strict';

/** Which screens can render each component, by following JSX and component references from each route file. */
function screens(model, config) {
  const ts = model.ts; const edges = new Map();
  const link = (from, to) => { if (from && to) (edges.get(from) ?? edges.set(from, new Set()).get(from)).add(to); };
  for (const [comp, sites] of model.sites) for (const s of sites) link(model.owner(s), comp);
  for (const [comp, refs] of model.refs) for (const r of refs) link(model.owner(r) ?? `file:${model.rel(r)}`, comp);
  const routes = [];
  for (const sf of model.sourceFiles) {
    const rel = model.rel(sf);
    if (!/^app\/.*\.tsx$/.test(rel)) continue;
    const roots = [];
    for (const s of sf.statements) {
      if (ts.isFunctionDeclaration(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) roots.push(model.comp(s));
      else if (ts.isExportAssignment(s)) { const c = model.componentFrom(s.expression); if (c?.comp) roots.push(c.comp); }
      else if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) if (e.name.text === 'default') { const r = model.resolveName(e.name); const c = r?.decl && model.componentFrom(r.decl); if (c?.comp) roots.push(c.comp); }
    }
    routes.push({ rel, roots });
  }
  const areaOf = (rel) => config.areas.filter((a) => a.routes.some((r) => new RegExp(r).test(rel))).map((a) => a.name);
  const reach = new Map(); const files = new Map();
  for (const r of routes) {
    const seen = new Set(r.roots); const q = [...r.roots];
    while (q.length) { const c = q.pop(); for (const n of [...(edges.get(c) ?? []), ...(edges.get(`file:${c.rel}`) ?? [])]) if (!seen.has(n)) { seen.add(n); q.push(n); } }
    for (const c of seen) { (reach.get(c) ?? reach.set(c, new Set()).get(c)).add(r.rel); (files.get(c.rel) ?? files.set(c.rel, new Set()).get(c.rel)).add(r.rel); }
  }
  return { routes, areaOf, of: (comp, rel) => [...(reach.get(comp) ?? [])].sort(), ofFile: (rel) => [...(files.get(rel) ?? [])].sort() };
}

module.exports = { screens };
