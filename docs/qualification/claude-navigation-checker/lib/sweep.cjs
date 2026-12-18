'use strict';
const { ts, lineOf, oneLine, propName, unwrap } = require('./common.cjs');
const { callName } = require('./evaluate.cjs');
const { resolve, isGroup } = require('./routes.cjs');
const { toHrefs } = require('./href.cjs');

/**
 * Safety net for the call-site tracer. Lists route-shaped text the tracer never reached, such as a
 * `route:` field in a table. Text passed to a request function is an API path, not a screen path.
 */
function sweepLiterals(prog, ev, routes, config, cls) {
  const heads = new Set(routes.flatMap((r) => { const s = r.segs.filter((x) => !isGroup(x)); return s.length ? [s[0]] : []; }));
  const carriers = /^(route|href|deepLink|detailRoute|screenRoute|actionUrl|destinationRoute|pathname|target|to)$/;
  const rows = [];
  for (const sf of prog.sourceFiles) {
    const file = prog.relOf(sf); if (file === config.registryFile) continue;
    const visit = (n) => {
      if ((ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && !ev.origins.has(n)) {
        const text = ts.isTemplateExpression(n) ? n.head.text : n.text; const m = /^\/(?:\([\w-]+\)\/?)?([\w-]*)/.exec(text);
        if (m && (heads.has(m[1]) || /^\/\([\w-]+\)/.test(text))) { const role = roleOf(n, carriers); rows.push({ file, line: lineOf(sf, n.getStart()), text: oneLine(n.getText(), 160), role: role.role, name: role.name, node: n }); }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  for (const r of rows) {
    const h = toHrefs(ev.evaluate(r.node), ev).find((x) => x.kind === 'path');
    if (h) { const t = cls.classifyHref(h, { file: r.file, platforms: cls.filesByRel.get(r.file).platforms }, cls.filesByRel.get(r.file).platforms); r.status = t.status; r.screen = t.screen || null; r.issues = (t.issues || []).map((i) => `${i.rule}: ${i.detail}`); }
    if (config.documentationFields.includes(r.name) || /\s|,/.test(r.text.replace(/\$\{[^}]*\}/g, '')) && r.role !== 'call-argument') r.documentation = true;
    delete r.node;
  }
  return rows;
}

function roleOf(n, carriers) {
  let p = n.parent; let c = n;
  while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isConditionalExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken))) { c = p; p = p.parent; }
  if (p && ts.isPropertyAssignment(p) && p.initializer === c) { const name = propName(p.name); return { role: carriers.test(name) ? 'route-field' : 'other-field', name }; }
  if (p && ts.isJsxAttribute(p)) return { role: 'jsx-attribute', name: p.name.getText() };
  if (p && ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent)) return { role: 'jsx-attribute', name: p.parent.name.getText() };
  if (p && ts.isCallExpression(p) && unwrap(p.expression) !== c) return { role: 'call-argument', name: callName(p) };
  if (p && ts.isReturnStatement(p)) return { role: 'returned', name: null };
  if (p && ts.isArrowFunction(p)) return { role: 'returned', name: null };
  if (p && ts.isVariableDeclaration(p)) return { role: 'constant', name: p.name.getText() };
  if (p && ts.isArrayLiteralExpression(p)) return { role: 'list-item', name: null };
  return { role: 'other', name: null };
}

module.exports = { sweepLiterals, resolve };
