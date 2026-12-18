#!/usr/bin/env node
'use strict';
/**
 * diagnostic-inventory — offline, deterministic inventory of log and diagnostic
 * calls in a TypeScript source tree.
 *
 *   node diagnostic-inventory.cjs --root <dir> [--typescript <typescript.js>]
 *        [--config <json>] [--dispositions <json>] [--out <dir>] [--check] [--quiet]
 *
 * --check exits 1 when a value that needs review has no reviewed disposition,
 * or when a reviewed disposition no longer matches any call.
 * Reads source only. No network, no writes outside --out.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createResolver } = require('./resolve.cjs');
const { classifyLeaf, NEEDS_REVIEW } = require('./classify.cjs');

function parseArgs(argv) {
  const o = { check: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') o.check = true; else if (a === '--quiet') o.quiet = true;
    else if (/^--(root|typescript|config|dispositions|out)$/.test(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

function runInventory(given) {
  const options = { typescript: path.resolve(__dirname, '../../baseline/typescript.js'), config: path.join(__dirname, 'config.json'), ...given };
  const root = path.resolve(options.root);
  const ts = require(path.resolve(options.typescript));
  const config = options.configObject || JSON.parse(fs.readFileSync(options.config, 'utf8'));
  const K = ts.SyntaxKind;
  const rel = (f) => path.relative(root, f).split(path.sep).join('/');

  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
    }
  })(root);

  const mobile = config.surfaces.find((s) => s.name === 'mobile');
  const program = ts.createProgram(files, {
    noLib: true, noEmit: true, types: [], allowImportingTsExtensions: true, jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: mobile ? { '@/*': [path.join(root, mobile.prefix, 'src/*'), path.join(root, mobile.prefix, '*')] } : undefined,
  });
  const R = createResolver(ts, program, rel);
  const { unwrap, symbolOf, declOf, resolveSink, trace, enclosingFunction, functionName } = R;

  const isTest = (f) => config.testPatterns.some((p) => new RegExp(p).test('/' + f));
  const exclusion = (f) => { const e = config.excluded.find((x) => new RegExp(x.pattern).test(f)); return e ? e.reason : null; };
  const surfaceOf = (f) => (config.surfaces.find((s) => f.startsWith(s.prefix)) || { name: 'other' }).name;

  const stats = { files: files.length, testFiles: 0, excludedFiles: {}, analysedFiles: 0 };
  const analysed = [];
  for (const sf of program.getSourceFiles()) {
    const f = rel(sf.fileName);
    if (f.startsWith('..')) continue;
    if (isTest(f)) { stats.testFiles++; continue; }
    const ex = exclusion(f);
    if (ex) { stats.excludedFiles[ex] = (stats.excludedFiles[ex] || 0) + 1; continue; }
    stats.analysedFiles++;
    analysed.push({ sf, f, surface: surfaceOf(f) });
  }
  analysed.sort((a, b) => (a.f < b.f ? -1 : 1));

  const pos = (sf, n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const clip = (s, n = 140) => { const t = s.replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  // ── build configuration of a call: development, release, all, unknown ─────
  const devRe = new RegExp(`^(${config.devGates.join('|')})$`);
  function gateOf(cond) {
    const t = cond.getText().replace(/\s+/g, '');
    const parts = t.split('&&');
    if (parts.some((p) => devRe.test(p)) || /typeof__DEV__!=='undefined'&&__DEV__/.test(t)) return 'development';
    if (parts.some((p) => devRe.test(p.replace(/^!/, '')) && p.startsWith('!'))) return 'release';
    if (/process\.env(\.|\[')NODE_ENV('\])?!==?['"]production['"]/.test(t)) return 'development';
    if (/process\.env(\.|\[')NODE_ENV('\])?===?['"]production['"]/.test(t)) return 'release';
    return null;
  }
  const exits = (s) => ts.isReturnStatement(s) || ts.isThrowStatement(s) || (ts.isBlock(s) && s.statements.length > 0 && exits(s.statements[s.statements.length - 1]));
  function buildConfig(node) {
    let child = node, p = node.parent;
    while (p) {
      if (ts.isIfStatement(p) && child !== p.expression) {
        const g = gateOf(p.expression);
        if (g) return child === p.thenStatement ? g : g === 'development' ? 'release' : 'development';
      }
      if (ts.isConditionalExpression(p) && child !== p.condition) { const g = gateOf(p.condition); if (g) return child === p.whenTrue ? g : g === 'development' ? 'release' : 'development'; }
      if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.AmpersandAmpersandToken && child === p.right) { const g = gateOf(p.left); if (g) return g; }
      if (ts.isBlock(p) || ts.isSourceFile(p)) {
        for (const s of p.statements) {
          if (s === child) break;
          if (ts.isIfStatement(s) && !s.elseStatement && exits(s.thenStatement)) { const g = gateOf(s.expression); if (g) return g === 'development' ? 'release' : 'development'; }
        }
      }
      child = p; p = p.parent;
    }
    return 'all';
  }

  // ── leaves of a logged argument ───────────────────────────────────────────
  function terminalName(n) {
    n = unwrap(n);
    if (ts.isIdentifier(n)) return n.text;
    if (ts.isPropertyAccessExpression(n)) return n.name.text;
    if (ts.isElementAccessExpression(n)) return ts.isStringLiteralLike(n.argumentExpression) ? n.argumentExpression.text : terminalName(n.expression);
    if (ts.isBinaryExpression(n)) return terminalName(n.left) || terminalName(n.right);
    if (ts.isCallExpression(n)) {
      const c = unwrap(n.expression);
      if (ts.isPropertyAccessExpression(c) && n.arguments.length <= 2 && /^(slice|substring|trim|toString|toLowerCase|toUpperCase|replace|join|map|filter)$/.test(c.name.text)) return terminalName(c.expression);
      if (ts.isIdentifier(c) && c.text === 'String' && n.arguments[0]) return terminalName(n.arguments[0]);
      return ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null;
    }
    if (ts.isConditionalExpression(n)) return terminalName(n.whenTrue) || terminalName(n.whenFalse);
    return null;
  }
  function leavesOf(expr, key, out, flags, depth) {
    const e = unwrap(expr);
    if (!e || depth > 8) return;
    if (ts.isObjectLiteralExpression(e)) {
      for (const p of e.properties) {
        if (ts.isPropertyAssignment(p)) leavesOf(p.initializer, key ? `${key}.${p.name.getText().replace(/^['"]|['"]$/g, '')}` : p.name.getText().replace(/^['"]|['"]$/g, ''), out, flags, depth + 1);
        else if (ts.isShorthandPropertyAssignment(p)) pushLeaf(p.name, key ? `${key}.${p.name.text}` : p.name.text, out, flags);
        else if (ts.isSpreadAssignment(p)) {
          const s = unwrap(p.expression);
          if (ts.isConditionalExpression(s)) { leavesOf(s.whenTrue, key, out, flags, depth + 1); leavesOf(s.whenFalse, key, out, flags, depth + 1); }
          else if (ts.isBinaryExpression(s) && s.operatorToken.kind === K.AmpersandAmpersandToken) leavesOf(s.right, key, out, flags, depth + 1);
          else leavesOf(s, key, out, { ...flags, spread: true }, depth + 1);
        }
      }
      return;
    }
    if (ts.isTemplateExpression(e)) { for (const s of e.templateSpans) leavesOf(s.expression, key, out, { ...flags, template: true }, depth + 1); return; }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken) { leavesOf(e.left, key, out, flags, depth + 1); leavesOf(e.right, key, out, flags, depth + 1); return; }
    if (ts.isArrayLiteralExpression(e)) { for (const x of e.elements) leavesOf(ts.isSpreadElement(x) ? x.expression : x, key, out, flags, depth + 1); return; }
    if (ts.isConditionalExpression(e) && [e.whenTrue, e.whenFalse].some((x) => ts.isObjectLiteralExpression(unwrap(x)))) { leavesOf(e.whenTrue, key, out, flags, depth + 1); leavesOf(e.whenFalse, key, out, flags, depth + 1); return; }
    if (ts.isCallExpression(e)) {
      const t = e.expression.getText().replace(/\s+/g, '');
      if (t === 'JSON.stringify' && e.arguments[0]) return leavesOf(e.arguments[0], key, out, { ...flags, serialized: true }, depth + 1);
    }
    if (ts.isIdentifier(e)) {
      const d = declOf(e);
      if (d && ts.isVariableDeclaration(d) && d.initializer && ts.isObjectLiteralExpression(unwrap(d.initializer)) && !isModuleConst(d)) return leavesOf(d.initializer, key, out, flags, depth + 1);
    }
    pushLeaf(e, key, out, flags);
  }
  const isModuleConst = (d) => d.parent && d.parent.parent && d.parent.parent.parent && ts.isSourceFile(d.parent.parent.parent);
  function pushLeaf(e, key, out, flags) {
    const sanitizer = ts.isCallExpression(e) && config.requestPathSanitizers.includes(e.expression.getText()) ? e.expression.getText() : undefined;
    const origins = trace(e);
    const text = e.getText();
    const leaf = {
      key: key || null, name: terminalName(e), expr: clip(text), origins,
      stringified: !!flags.template || /^String\(/.test(text) || /\.(message|stack)\b/.test(text),
      ...(flags.serialized ? { serialized: true } : {}), ...(flags.spread ? { spread: true } : {}), ...(sanitizer ? { sanitizer } : {}),
    };
    leaf.category = sanitizer ? 'sanitized' : classifyLeaf({ ...leaf, key: key ? key.split('.').pop() : null });
    if (flags.spread && !['error_object', 'static'].includes(leaf.category)) leaf.category = 'opaque_object';
    out.push(leaf);
  }

  // ── collection ───────────────────────────────────────────────────────────
  const records = [];
  const callIndex = new Map();      // declaration node -> call expressions (for wrapper callers)
  const escaped = [];               // sinks passed around as values
  const telemetryModules = new Map(config.telemetryModules.map((m) => [m.file, m]));
  const surfaceFor = (sink, surface) => {
    if (sink.kind === 'sentryCapture') return 'crash_event';
    if (sink.kind === 'scopeMethod') return sink.method === 'addBreadcrumb' ? 'breadcrumb' : 'crash_event_context';
    if (sink.kind === 'sentryInit') return 'reporter_configuration';
    return surface === 'mobile' ? 'device_log' : 'server_log';
  };

  function telemetryCall(node) {
    const c = unwrap(node.expression);
    if (!ts.isIdentifier(c)) {
      if (ts.isPropertyAccessExpression(c)) {
        const d0 = declOf(c.expression.kind ? unwrap(c.expression) : c);
        if (d0 && ts.isVariableDeclaration(d0) && d0.initializer) return hookMethod(unwrap(d0.initializer), c.name.text);
      }
      return null;
    }
    const d = declOf(c);
    if (!d) return null;
    if (ts.isBindingElement(d) && ts.isVariableDeclaration(d.parent.parent) && d.parent.parent.initializer) return hookMethod(unwrap(d.parent.parent.initializer), (d.propertyName || d.name).getText());
    const m = telemetryModules.get(rel(d.getSourceFile().fileName));
    if (m && m.exports && new RegExp(m.exports).test(c.text) && node.getSourceFile() !== d.getSourceFile()) return { surface: m.surface, method: c.text };
    return null;
  }
  function hookMethod(init, name) {
    if (!init || !ts.isCallExpression(init) || !ts.isIdentifier(unwrap(init.expression))) return null;
    const hook = unwrap(init.expression); const d = declOf(hook);
    const m = d && telemetryModules.get(rel(d.getSourceFile().fileName));
    return m && m.hookMethods && m.hookMethods[hook.text] && new RegExp(m.hookMethods[hook.text]).test(name) ? { surface: m.surface, method: `${hook.text}().${name}` } : null;
  }
  function dbWrite(node) {
    const c = unwrap(node.expression);
    if (!ts.isPropertyAccessExpression(c) || !/^(insert|upsert|update)$/.test(c.name.text)) return null;
    let b = unwrap(c.expression);
    while (b && ts.isCallExpression(b) && !(ts.isPropertyAccessExpression(unwrap(b.expression)) && unwrap(b.expression).name.text === 'from')) { const x = unwrap(b.expression); b = ts.isPropertyAccessExpression(x) ? unwrap(x.expression) : null; }
    if (!b || !ts.isCallExpression(b) || !b.arguments[0]) return null;
    const a = unwrap(b.arguments[0]); let table = ts.isStringLiteralLike(a) ? a.text : null;
    if (!table && ts.isIdentifier(a)) { const d = declOf(a); if (d && ts.isVariableDeclaration(d) && d.initializer && ts.isStringLiteralLike(unwrap(d.initializer))) table = unwrap(d.initializer).text; }
    if (!table) return null;
    if (new RegExp(config.auditTable, 'i').test(table)) return { surface: 'audit_record', method: `${c.name.text}:${table}` };
    if (new RegExp(config.analyticsTable, 'i').test(table)) return { surface: 'analytics', method: `${c.name.text}:${table}` };
    return null;
  }
  function addRecord(ctx, node, surface, method, args, extra) {
    const fn = enclosingFunction(node);
    const leaves = [];
    for (const a of args) {
      const u = unwrap(a);
      if (ts.isStringLiteralLike(u) || ts.isFunctionLike(u)) continue;
      leavesOf(a, null, leaves, {}, 0);
    }
    const message = args.map((a) => unwrap(a)).filter((a) => ts.isStringLiteralLike(a)).map((a) => a.text)[0]
      || (args.map((a) => unwrap(a)).filter((a) => ts.isTemplateExpression(a)).map((a) => a.head.text + '${…}')[0]) || null;
    records.push({
      file: ctx.f, line: pos(ctx.sf, node), side: ctx.surface, surface, method, function: functionName(fn) || '<anonymous>',
      config: buildConfig(node), message: message ? clip(message, 120) : null, leaves, fnNode: fn, ...extra,
    });
  }

  for (const ctx of analysed) {
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = unwrap(node.expression);
        if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) {
          const d = declOf(ts.isIdentifier(callee) ? callee : callee.name);
          if (d) { const key = ts.isVariableDeclaration(d) && d.initializer ? unwrap(d.initializer) : d; if (!callIndex.has(key)) callIndex.set(key, []); callIndex.get(key).push({ node, ctx }); }
        }
        const t = telemetryCall(node) || dbWrite(node);
        if (t) addRecord(ctx, node, t.surface, t.method, [...node.arguments], { resolution: 'resolved' });
        else {
          const sink = resolveSink(node.expression);
          if (sink && /^(consoleMethod|loggerMethod|sentryCapture|scopeMethod|sentryInit)$/.test(sink.kind) && sink.invoke !== 'bind') {
            const args = sink.invoke === 'call' ? [...node.arguments].slice(1) : [...node.arguments];
            const resolution = sink.resolution && /injected|unresolved/.test(sink.resolution) ? sink.resolution : 'resolved';
            const family = { consoleMethod: 'console', loggerMethod: 'logger', sentryCapture: 'sentry', scopeMethod: 'sentry', sentryInit: 'sentry' }[sink.kind];
            addRecord(ctx, node, surfaceFor(sink, ctx.surface), `${family}.${sink.method}`, args, { resolution, ...(sink.note ? { note: sink.note } : {}) });
          }
        }
      } else if (ts.isPropertyAccessExpression(node) && node.expression.kind === K.Identifier && node.expression.text === 'console' && !symbolOfConsole(node) && !isCallee(node)) {
        escaped.push({ file: ctx.f, line: pos(ctx.sf, node), sink: node.getText(), usedIn: clip(node.parent.getText(), 100) });
      }
      ts.forEachChild(node, visit);
    };
    visit(ctx.sf);
  }
  function symbolOfConsole(n) { const s = symbolOf(n.expression); return s && s.declarations && s.declarations.length; }
  function isCallee(n) {
    let p = n.parent, c = n;
    while (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === K.QuestionQuestionToken))) { c = p; p = p.parent; }
    if (p && ts.isPropertyAccessExpression(p) && /^(call|apply|bind)$/.test(p.name.text)) return true;
    return p && ts.isCallExpression(p) && p.expression === c;
  }

  // ── wrappers: a logged value that is a parameter belongs to the callers ───
  function callersOf(leaf, depth, seen) {
    const out = [];
    for (const o of leaf.origins) {
      if (o.origin !== 'param' || !o.fn || o.index < 0) continue;
      const key = o.fn;
      if (seen.has(key)) continue;
      for (const { node, ctx } of callIndex.get(key) || []) {
        let arg = node.arguments[o.index];
        if (!arg) { out.push({ file: ctx.f, line: pos(ctx.sf, node), in: functionName(enclosingFunction(node)), argument: null }); continue; }
        const wantedPath = (o.member ? o.path.slice(o.member.length) : o.path.slice((o.fn.parameters[o.index].name.getText()).length)).replace(/^\./, '');
        const first = o.member || wantedPath.split('.')[0];
        const obj = unwrap(arg);
        if (first && ts.isObjectLiteralExpression(obj)) {
          const p = obj.properties.find((x) => x.name && x.name.getText() === first);
          if (p && ts.isPropertyAssignment(p)) arg = p.initializer; else if (p && ts.isShorthandPropertyAssignment(p)) arg = p.name;
          else continue;
        }
        const origins = trace(arg);
        const next = { origins };
        const entry = { file: ctx.f, line: pos(ctx.sf, node), in: functionName(enclosingFunction(node)), argument: clip(arg.getText(), 90), origin: originText(origins) };
        if (depth > 1) { const s2 = new Set(seen); s2.add(key); const up = callersOf(next, depth - 1, s2); if (up.length) entry.callers = up; }
        out.push(entry);
      }
    }
    return out.sort((a, b) => (a.file + String(a.line).padStart(6, '0') < b.file + String(b.line).padStart(6, '0') ? -1 : 1));
  }
  const originText = (origins) => [...new Set(origins.map((o) => `${o.origin}${o.path ? ':' + o.path : ''}`))].sort().join(' | ');

  records.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const ordinals = new Map();
  const review = options.dispositions && fs.existsSync(options.dispositions) ? JSON.parse(fs.readFileSync(options.dispositions, 'utf8')) : {};
  const groups = review.groups || {}, reviewedLeaves = review.leaves || {};
  // Ordered class rules: the first match wins. They cover values whose content
  // depends on something upstream (error objects, internal ids), never content
  // categories, which always need an individual review.
  const classRules = (review.classRules || []).map((r) => ({ ...r, re: Object.fromEntries(Object.entries(r.match || {}).map(([k, v]) => [k, new RegExp(v)])) }));
  const classOf = (leaf) => classRules.find((r) => Object.entries(r.re).every(([k, re]) => re.test(String(leaf[k] ?? ''))));
  const deliveryOf = (r) => ((config.deploymentDependent || []).find((d) => d.side === r.side && d.surfaces.includes(r.surface)) || {}).reason;
  const used = new Set();
  const out = records.map((r) => {
    const base = `${r.file}|${r.function}|${r.method}|${r.message || ''}`;
    const n = (ordinals.get(base) || 0) + 1; ordinals.set(base, n);
    const id = 'D' + crypto.createHash('sha256').update(`${base}|${n}`).digest('hex').slice(0, 10);
    const leaves = r.leaves.map((l) => {
      const leafId = `${id}:${crypto.createHash('sha256').update(`${l.key || ''}|${l.expr}`).digest('hex').slice(0, 6)}`;
      const interesting = NEEDS_REVIEW.has(l.category) || l.category === 'error_message' || l.category === 'error_object';
      const callers = interesting ? callersOf(l, config.wrapperDepth, new Set()) : [];
      const group = reviewedLeaves[leafId];
      const origin = originText(l.origins);
      if (group) { used.add(leafId); if (!groups[group]) throw new Error(`disposition group ${group} is not defined`); }
      const klass = !group && classOf({ category: l.category, side: r.side, surface: r.surface, method: r.method, config: r.config, key: l.key, origin, file: r.file });
      const g = group || (klass && klass.group);
      const verdict = g ? groups[g] : null;
      const disposition = l.category === 'sanitized' ? 'mitigated' : verdict ? verdict.disposition : NEEDS_REVIEW.has(l.category) ? 'needs_review' : 'permitted';
      return {
        leafId, key: l.key, expr: l.expr, category: l.category, origin, disposition,
        ...(g ? { group: g } : {}), ...(verdict && verdict.finding ? { finding: verdict.finding } : {}),
        ...(l.serialized ? { serialized: true } : {}), ...(l.sanitizer ? { sanitizer: l.sanitizer } : {}),
        ...(callers.length ? { callers } : {}),
      };
    });
    const { fnNode, leaves: _l, ...rest } = r;
    const delivery = deliveryOf(r);
    return { id, ...rest, ...(delivery ? { delivery: `unknown: ${delivery}` } : {}), leaves };
  });
  const stale = Object.keys(reviewedLeaves).filter((k) => !used.has(k)).sort();

  const count = (arr, f) => { const m = {}; for (const x of arr) { const k = f(x); m[k] = (m[k] || 0) + 1; } return Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1))); };
  const allLeaves = out.flatMap((r) => r.leaves.map((l) => ({ ...l, surface: r.surface, side: r.side, config: r.config })));
  const bySurfaceDisposition = {};
  for (const l of allLeaves) { const s = (bySurfaceDisposition[l.surface] = bySurfaceDisposition[l.surface] || {}); s[l.disposition] = (s[l.disposition] || 0) + 1; }
  const summary = {
    typescript: ts.version, files: stats, calls: out.length, values: allLeaves.length,
    callsBySurface: count(out, (r) => `${r.side}/${r.surface}`), callsByConfiguration: count(out, (r) => `${r.side}/${r.surface}/${r.config}`),
    callsByResolution: count(out, (r) => r.resolution), callsWithUnknownDelivery: out.filter((r) => r.delivery).length, valuesByCategory: count(allLeaves, (l) => l.category),
    valuesByFinding: count(allLeaves.filter((l) => l.finding), (l) => l.finding), valuesByGroup: count(allLeaves.filter((l) => l.group), (l) => l.group),
    valuesBySurfaceAndDisposition: Object.fromEntries(Object.entries(bySurfaceDisposition).sort(([a], [b]) => (a < b ? -1 : 1))),
    valuesByDisposition: count(allLeaves, (l) => l.disposition), unresolvedOrigins: allLeaves.filter((l) => /unresolved/.test(l.origin)).length,
    unresolvedOriginSites: out.flatMap((r) => r.leaves.filter((l) => /unresolved/.test(l.origin)).map((l) => `${r.file}:${r.line} ${l.expr}`)),
    escapedSinks: escaped.length, staleDispositions: stale.length,
  };
  return { summary, records: out, escaped, stale };
}

if (require.main === module) {
  const o = parseArgs(process.argv.slice(2));
  if (!o.root) { console.error('usage: diagnostic-inventory.cjs --root <dir> [--typescript f] [--dispositions f] [--out dir] [--check]'); process.exit(2); }
  o.dispositions = o.dispositions || path.join(__dirname, 'dispositions.json');
  const r = runInventory(o);
  if (o.out) {
    fs.mkdirSync(o.out, { recursive: true });
    fs.writeFileSync(path.join(o.out, 'inventory.json'), JSON.stringify({ records: r.records, escapedSinks: r.escaped }, null, 1) + '\n');
    fs.writeFileSync(path.join(o.out, 'inventory-summary.json'), JSON.stringify(r.summary, null, 2) + '\n');
  }
  if (!o.quiet) console.log(JSON.stringify(r.summary, null, 2));
  if (o.check) {
    const open = r.records.flatMap((x) => x.leaves.filter((l) => l.disposition === 'needs_review').map((l) => `${x.file}:${x.line} ${x.surface} ${l.category} ${l.expr} [${l.leafId}]`));
    for (const l of open) console.error('UNREVIEWED ' + l);
    for (const s of r.stale) console.error('STALE DISPOSITION ' + s);
    process.exit(open.length || r.stale.length ? 1 : 0);
  }
}
module.exports = { runInventory };
