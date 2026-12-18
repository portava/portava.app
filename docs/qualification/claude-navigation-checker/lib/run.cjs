'use strict';
const { ts, fs, path, unwrap, PLATFORMS, lineOf, oneLine } = require('./common.cjs');
const { scan } = require('./scan.cjs');
const { buildRoutes, readRegistry, reconcileRegistry } = require('./routes.cjs');
const { buildProgram, buildIndex } = require('./program.cjs');
const { Evaluator } = require('./evaluate.cjs');
const { readersByFile, screenParams } = require('./params.cjs');
const { collectSites, expandHelpers, handlerChecksHistory } = require('./sinks.cjs');
const { Classifier, RULES } = require('./classify.cjs');
const { screenLookup, analyseGraph, checkDeepLinks, checkLayoutScreens, coldStartBack, selfPushes } = require('./graph.cjs');
const { sweepLiterals } = require('./sweep.cjs');
const { applyReviews } = require('./reviews.cjs');

const STATUSES = ['confirmed', 'suspected', 'runtime-only', 'intentional', 'excluded', 'delegated', 'valid'];

function hasDefaultExport(sf) {
  return sf.statements.some((s) => ts.isExportAssignment(s) || (s.modifiers && s.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
    || (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause) && s.exportClause.elements.some((e) => e.name.text === 'default')));
}

function run(root, config, { reviews = [] } = {}) {
  const files = scan(root, config); const filesByRel = new Map(files.map((f) => [f.rel, f]));
  const routes = buildRoutes(files, config); const registry = readRegistry(root, config);
  const prog = buildProgram(root, files, config); const index = buildIndex(prog);
  for (const sf of prog.sourceFiles) { const rel = prog.relOf(sf); const r = routes.find((x) => x.siblings.includes(rel)); if (r && !hasDefaultExport(sf)) r.noDefaultExport = true; }
  const ev = new Evaluator(prog, index, config);
  const { sites, layoutScreens, historyQueries, inbound } = collectSites(prog, ev, config);
  const direct = sites.length; const helpers = expandHelpers(sites, ev, prog);
  const layoutCheck = checkLayoutScreens(layoutScreens, routes, files.filter((f) => f.category === 'layout').map((f) => f.rel), config);
  const hidden = new Set(layoutCheck.filter((l) => l.hidden && l.ok).map((l) => l.id));
  const readers = readersByFile(prog, index);
  const cls = new Classifier({ prog, ev, index, routes, readers, config, hidden, registry, filesByRel });
  const screensOf = screenLookup(index, routes);
  for (const s of sites) {
    cls.classifySite(s); s.usedBy = screensOf(s.file);
    s.expr = s.target ? oneLine(s.target.getText()) : s.params ? oneLine(s.params.getText()) : '';
    if (s.history) s.checksHistory = handlerChecksHistory(s.node);
    if (s.setParams && s.params) checkSetParams(s, cls, routes, readers, index);
  }
  sites.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.node.pos - b.node.pos)));
  sites.forEach((s, i) => { s.id = `S${String(i + 1).padStart(4, '0')}`; });
  const graph = analyseGraph({ sites, routes, registry, screensOf, config, layoutScreens });
  const sweep = sweepLiterals(prog, ev, routes, config, cls);
  const review = applyReviews(reviews, sites, root);
  const reconciliation = reconcile(files, sites, direct, helpers);
  const cycles = graph.redirectCycles.map((c) => ({ rule: 'NAV005', level: 'confirmed', path: [...c.map((e) => e.from), c[c.length - 1].to], edges: c }));
  return {
    files, routes, registry: reconcileRegistry(registry, routes, files, config), deepLinks: checkDeepLinks(registry, routes), layoutCheck, hidden: [...hidden],
    sites, helpers, inbound, historyQueries, graph, coldBack: coldStartBack(sites, routes), selfPush: selfPushes(sites), cycles, sweep, review, reconciliation, parseErrors: prog.parseErrors, missingFromProgram: prog.missing,
    screenParams: Object.fromEntries(routes.map((r) => { const s = screenParams(r, readers, index, r.platforms[0]); return [r.id, { dynamic: r.params, reads: [...s.names].map(([k, v]) => (v.required ? `${k}!` : k)), open: s.open }]; })),
  };
}

function checkSetParams(s, cls, routes, readers, index) {
  const r = routes.find((x) => x.siblings.includes(s.file)); const o = unwrap(s.params); if (!r || !ts.isObjectLiteralExpression(o)) return;
  const reads = screenParams(r, readers, index, r.platforms[0]); const keys = o.properties.map((p) => p.name && p.name.getText()).filter(Boolean);
  const unread = reads.open ? [] : keys.filter((k) => !reads.names.has(k)); if (unread.length) s.note = `sets ${unread.join(', ')}, which ${r.id} never reads`;
}

/** Every file and every call site must land in exactly one bucket. */
function reconcile(files, sites, direct, helpers) {
  const count = (xs, f) => xs.reduce((m, x) => { const k = f(x); m[k] = (m[k] || 0) + 1; return m; }, {});
  const byCategory = count(files, (f) => f.category); const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])); Object.assign(byStatus, count(sites, (s) => s.status));
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return { files: { total: files.length, byCategory, shipped: files.filter((f) => f.shipped).length, platformVariants: files.filter((f) => f.platformVariant && f.shipped).map((f) => f.rel), balanced: sum(byCategory) === files.length },
    callSites: { total: sites.length, direct, throughHelpers: sites.length - direct, helpers: helpers.length, byStatus, byAction: count(sites, (s) => s.action), balanced: sum(byStatus) === sites.length && Object.keys(byStatus).every((k) => STATUSES.includes(k)) } };
}

module.exports = { run, STATUSES, RULES, PLATFORMS, lineOf, path, fs };
