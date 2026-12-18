'use strict';
const { ts, fs, path, splitName, propName, unwrap, isFunctionLike, toPosix } = require('./common.cjs');

/** Build a type-aware program over shipped files only. No emit, no dependency install, no network. */
function buildProgram(root, files, config) {
  const shipped = files.filter((f) => f.shipped);
  const stubs = path.join(__dirname, '..', 'stubs', 'lib.d.ts');
  const options = {
    allowJs: true, noLib: true, noEmit: true, strict: true, types: [], allowImportingTsExtensions: true, resolveJsonModule: false,
    jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, moduleSuffixes: ['', '.native', '.ios', '.android', '.web'],
    paths: Object.fromEntries(Object.entries(config.aliases).map(([k, v]) => [k, v.map((x) => path.join(root, x))])),
  };
  const program = ts.createProgram([stubs, ...shipped.map((f) => f.full)], options);
  const checker = program.getTypeChecker();
  const rootPosix = toPosix(path.resolve(root));
  const relOf = (sf) => (toPosix(sf.fileName).startsWith(`${rootPosix}/`) ? toPosix(sf.fileName).slice(rootPosix.length + 1) : toPosix(sf.fileName));
  const shippedSet = new Set(shipped.map((f) => f.rel));
  const sourceFiles = program.getSourceFiles().filter((sf) => shippedSet.has(relOf(sf)));
  const parseErrors = sourceFiles.filter((sf) => (sf.parseDiagnostics || []).length).map((sf) => ({ file: relOf(sf), errors: sf.parseDiagnostics.length }));
  return { program, checker, sourceFiles, relOf, parseErrors, missing: shipped.filter((f) => !program.getSourceFile(f.full)).map((f) => f.rel) };
}

/** One pass over the syntax trees, so later lookups by name are cheap. */
function buildIndex({ sourceFiles, checker, relOf }) {
  const ix = { calls: new Map(), jsx: new Map(), props: new Map(), assigns: new Map(), identAttrs: new Map(), imports: new Map(), importers: new Map() };
  const add = (m, k, v) => { if (k == null) return; const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const sf of sourceFiles) {
    const rel = relOf(sf); const deps = new Set(); ix.imports.set(rel, deps);
    const dep = (spec) => {
      if (!spec || !ts.isStringLiteralLike(spec)) return;
      const s = checker.getSymbolAtLocation(spec); const d = s && s.declarations && s.declarations[0];
      if (d && ts.isSourceFile(d)) deps.add(relOf(d));
    };
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const c = unwrap(n.expression);
        add(ix.calls, ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null, n);
        if (c.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(c) && c.text === 'require')) dep(n.arguments[0]);
      } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        add(ix.jsx, ts.isIdentifier(n.tagName) ? n.tagName.text : ts.isPropertyAccessExpression(n.tagName) ? n.tagName.name.text : null, n);
      } else if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) add(ix.props, propName(n.name), n);
      else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const l = unwrap(n.left); add(ix.assigns, ts.isIdentifier(l) ? l.text : ts.isPropertyAccessExpression(l) ? `.${l.name.text}` : null, n);
      } else if (ts.isJsxAttribute(n) && n.initializer && ts.isJsxExpression(n.initializer) && n.initializer.expression) {
        const e = unwrap(n.initializer.expression); if (ts.isIdentifier(e)) add(ix.identAttrs, e.text, n);
      } else if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
        const typeOnly = ts.isImportDeclaration(n) ? n.importClause && n.importClause.isTypeOnly : n.isTypeOnly;
        if (!typeOnly) dep(n.moduleSpecifier);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  // a file importing './Map' also loads Map.web.tsx on web
  const variants = new Map();
  for (const rel of ix.imports.keys()) { const nm = splitName(rel); add(variants, nm.base, rel); }
  for (const deps of ix.imports.values()) for (const d of [...deps]) { const nm = splitName(d); if (nm) for (const v of variants.get(nm.base) || []) deps.add(v); }
  for (const [rel, deps] of ix.imports) for (const d of deps) add(ix.importers, d, rel);
  return ix;
}

function closure(start, edges) {
  const seen = new Set([start]); const q = [start];
  while (q.length) for (const n of edges.get(q.pop()) || []) if (!seen.has(n)) { seen.add(n); q.push(n); }
  return seen;
}

module.exports = { buildProgram, buildIndex, closure, isFunctionLike };
