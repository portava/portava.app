'use strict';
const { ts, unwrap, propName } = require('./common.cjs');
const { callName } = require('./evaluate.cjs');
const { closure } = require('./program.cjs');

/**
 * For each source file, list the URL parameters it reads through useLocalSearchParams or
 * useGlobalSearchParams. `open` means the whole object escapes, so the list may be short.
 */
function readersByFile({ sourceFiles, relOf, checker }, index) {
  const out = new Map();
  for (const sf of sourceFiles) {
    const rec = { names: new Map(), open: false, calls: 0 };
    const visit = (n) => {
      if (ts.isCallExpression(n) && /^use(Local|Global)SearchParams$/.test(callName(n))) { rec.calls++; readCall(n, rec, checker, index); }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    if (rec.calls) out.set(relOf(sf), rec);
  }
  return out;
}

function readCall(call, rec, checker, index) {
  const note = (name, required) => { const cur = rec.names.get(name); rec.names.set(name, { required: required || !!(cur && cur.required) }); };
  let typed = false;
  if (call.typeArguments && call.typeArguments[0]) {
    const t = checker.getTypeFromTypeNode(call.typeArguments[0]);
    for (const s of checker.getPropertiesOfType(t)) {
      typed = true; const d = s.valueDeclaration; const optional = !!(s.flags & ts.SymbolFlags.Optional) || (d && d.type && /undefined|null/.test(d.type.getText()));
      note(s.name, !optional);
    }
  }
  let p = call.parent; while (p && (ts.isAsExpression(p) || ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p))) p = p.parent;
  if (ts.isAsExpression(call.parent) || (p && ts.isVariableDeclaration(p) && p.type)) {
    const tn = ts.isAsExpression(call.parent) ? call.parent.type : p.type;
    for (const s of checker.getPropertiesOfType(checker.getTypeFromTypeNode(tn))) { typed = true; note(s.name, false); }
  }
  if (p && ts.isVariableDeclaration(p)) {
    if (ts.isObjectBindingPattern(p.name)) { for (const e of p.name.elements) { if (e.dotDotDotToken) { if (!typed) rec.open = true; } else note(propName(e.propertyName || e.name), false); } return; }
    const sf = call.getSourceFile(); const d = p;
    const visit = (n) => {
      if (ts.isIdentifier(n) && n !== d.name && n.text === d.name.text) {
        const s = checker.getSymbolAtLocation(n);
        if (s && s.valueDeclaration === d) {
          const q = n.parent;
          if (ts.isPropertyAccessExpression(q) && q.expression === n) note(q.name.text, false);
          else if (ts.isElementAccessExpression(q) && ts.isStringLiteralLike(q.argumentExpression)) note(q.argumentExpression.text, false);
          else if (ts.isVariableDeclaration(q) && ts.isObjectBindingPattern(q.name)) q.name.elements.forEach((e) => note(propName(e.propertyName || e.name), false));
          else if (!typed) rec.open = true;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return;
  }
  if (p && ts.isPropertyAccessExpression(p)) { note(p.name.text, false); return; }
  if (!typed) rec.open = true;
}

/** What a screen reads = its own file plus the shipped modules it renders. */
function screenParams(route, readers, index, platform) {
  const file = route.files[platform].rel; const own = readers.get(file);
  const names = new Map(); let open = false;
  for (const f of closure(file, index.imports)) { const r = readers.get(f); if (!r) continue; if (r.open) open = true; for (const [k, v] of r.names) names.set(k, { required: f === file && v.required, via: f }); }
  if (own) for (const [k, v] of own.names) names.set(k, { required: v.required, via: file });
  return { names, open };
}

module.exports = { readersByFile, screenParams, unwrap };
