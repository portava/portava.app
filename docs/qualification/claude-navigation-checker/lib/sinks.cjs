'use strict';
const { ts, unwrap, isFunctionLike, lineOf, oneLine, enclosingFunction } = require('./common.cjs');
const { callName, calleeId, tagId } = require('./evaluate.cjs');

const GO = new Set(['push', 'replace', 'navigate', 'dismissTo', 'prefetch']);
const HISTORY = new Set(['back', 'dismiss', 'dismissAll', 'goBack', 'popToTop', 'pop']);
const OTHER = new Set(['setParams', 'reload']);
const QUERY = new Set(['canGoBack', 'canDismiss']);

/** Find every navigation call site in shipped source. */
function collectSites(prog, ev, config) {
  const sites = []; const layoutScreens = []; let historyQueries = 0; const inbound = [];

  const fromRouter = (id) => {
    if (!id || !ts.isIdentifier(id)) return null;
    const imp = ev.importOf(id);
    if (imp) return imp.module === 'expo-router' && imp.name === 'router' ? 'router' : null;
    const d = ev.decl(id);
    if (d && ts.isVariableDeclaration(d) && d.initializer) {
      const init = unwrap(d.initializer);
      if (ts.isCallExpression(init)) { const n = callName(init); if (n === 'useRouter') return 'router'; if (n === 'useNavigation') return 'navigation'; return null; }
      return ts.isIdentifier(init) ? fromRouter(init) : null;
    }
    if (d && (ts.isParameter(d) || ts.isBindingElement(d))) return id.text === 'router' || (ts.isParameter(d) && d.type && /\bRouter\b/.test(d.type.getText())) ? 'router' : null;
    return !d && id.text === 'router' ? 'router' : null;
  };
  /** const { push } = useRouter() */
  const destructured = (id) => {
    const d = ev.decl(id); if (!d || !ts.isBindingElement(d)) return null;
    const v = d.parent.parent; if (!ts.isVariableDeclaration(v) || !v.initializer) return null;
    const init = unwrap(v.initializer);
    if ((ts.isCallExpression(init) && callName(init) === 'useRouter') || (ts.isIdentifier(init) && fromRouter(init))) return (d.propertyName || d.name).getText();
    return null;
  };

  for (const sf of prog.sourceFiles) {
    const file = prog.relOf(sf);
    if (file === config.registryFile) continue;
    const push = (node, action, target, extra = {}) => sites.push({ file, line: lineOf(sf, node.getStart()), action, node, target, ...extra });
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const c = unwrap(n.expression);
        if (ts.isPropertyAccessExpression(c)) {
          const m = c.name.text; const recv = unwrap(c.expression);
          if (ts.isIdentifier(recv)) {
            const r = GO.has(m) || HISTORY.has(m) || OTHER.has(m) || QUERY.has(m) ? fromRouter(recv) : null;
            if (r && QUERY.has(m)) historyQueries++;
            else if (r === 'router') push(n, `router.${m}`, GO.has(m) ? n.arguments[0] : null, { history: HISTORY.has(m), setParams: m === 'setParams', reload: m === 'reload', params: m === 'setParams' ? n.arguments[0] : null });
            else if (r === 'navigation') push(n, `navigation.${m}`, null, { history: HISTORY.has(m), nativeNavigation: !HISTORY.has(m), nameArg: n.arguments[0] });
            else if (recv.text === 'Linking' && m === 'openURL') push(n, 'Linking.openURL', n.arguments[0], { external: true });
            else if (recv.text === 'Linking' && (m === 'addEventListener' || m === 'getInitialURL')) inbound.push({ file, line: lineOf(sf, n.getStart()), api: `Linking.${m}` });
            else if (/^open(Auth)?(Browser|Session)Async$/.test(m) || (m === 'openAuthSessionAsync')) push(n, `${recv.text}.${m}`, n.arguments[0], { external: true });
          }
        } else if (ts.isIdentifier(c)) {
          if (config.shareLinkBuilders.includes(c.text) && file !== config.shareLinkBuilderFile) push(n, `share:${c.text}`, n.arguments[0], { share: true });
          else if (GO.has(c.text) || HISTORY.has(c.text)) { const m = destructured(c); if (m) push(n, `router.${m}`, GO.has(m) ? n.arguments[0] : null, { history: HISTORY.has(m) }); }
        }
      } else if (ts.isPropertyAccessExpression(n) && (GO.has(n.name.text) || HISTORY.has(n.name.text)) && !(ts.isCallExpression(n.parent) && unwrap(n.parent.expression) === n)) {
        const recv = unwrap(n.expression);
        if (ts.isIdentifier(recv) && fromRouter(recv) === 'router' && !ts.isTypeQueryNode(n.parent)) push(n, `router.${n.name.text}`, null, { history: HISTORY.has(n.name.text), passedAsValue: true });
      } else if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
        const id = tagId(n); const imp = ts.isIdentifier(id) ? ev.importOf(ts.isPropertyAccessExpression(n.tagName) ? unwrap(n.tagName.expression) : id) : null;
        if (imp && imp.module === 'expo-router') {
          const attr = (k) => { const a = n.attributes.properties.find((x) => ts.isJsxAttribute(x) && x.name.getText() === k); return a ? (a.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : a.initializer) : null; };
          if (ts.isPropertyAccessExpression(n.tagName)) { if (n.tagName.name.text === 'Screen' && /(^|\/)_layout\./.test(file)) { const nm = attr('name'); if (nm) layoutScreens.push({ file, line: lineOf(sf, n.getStart()), navigator: imp.name, name: ts.isStringLiteralLike(nm) ? nm.text : null, hidden: /href:\s*null/.test(n.attributes.getText()) }); } } else if (imp.name === 'Redirect') push(n, '<Redirect>', attr('href'), { redirect: true });
          else if (imp.name === 'Link') push(n, '<Link>', attr('href'));
        }
      } else if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) {
        const t = ts.isTemplateExpression(n) ? n.head.text : n.text; const scheme = config.appSchemes.find((s) => t.startsWith(s) && (t.length > s.length || ts.isTemplateExpression(n)));
        if (scheme) push(n, 'share:app-scheme', n, { share: true });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  for (const s of [...sites]) if (s.passedAsValue && !s.history) {
    const calls = callsThroughProperty(s.node, ev); s.passedCalls = calls.length;
    for (const c of calls) sites.push({ file: prog.relOf(c.getSourceFile()), line: lineOf(c.getSourceFile(), c.getStart()), action: `passed:${s.action}`, node: c, target: c.arguments[0] || null });
  }
  const seen = new Set(); const unique = sites.filter((s) => { if (!s.action.startsWith('passed:')) return true; if (seen.has(s.node)) return false; seen.add(s.node); return true; });
  return { sites: unique, layoutScreens, historyQueries, inbound };
}

/** { navigate: router.replace } : find the calls made to that `navigate` property. */
function callsThroughProperty(node, ev) {
  let n = node; while (ts.isAsExpression(n.parent) || ts.isParenthesizedExpression(n.parent)) n = n.parent;
  if (!ts.isPropertyAssignment(n.parent)) return [];
  const name = n.parent.name.getText(); const type = ev.checker.getContextualType(n.parent.parent); const prop = type && ev.checker.getPropertyOfType(type, name);
  const decls = new Set((prop && prop.declarations) || []); if (!decls.size) return [];
  return (ev.ix.calls.get(name) || []).filter((c) => {
    const d = ev.decl(calleeId(c)); if (!d) return false; if (decls.has(d)) return true;
    if (!ts.isBindingElement(d)) return false;
    const p = ev.checker.getPropertyOfType(ev.checker.getTypeAtLocation(d.parent), (d.propertyName || d.name).getText()); return !!(p && (p.declarations || []).some((x) => decls.has(x)));
  });
}

/**
 * A function whose whole target is one of its own parameters is a navigation helper.
 * Its callers become call sites; the inner call is recorded as delegated.
 */
function expandHelpers(sites, ev, prog) {
  const helpers = new Map(); const done = new Set(); let queue = [...sites];
  while (queue.length) {
    const next = [];
    for (const s of queue) {
      if (!s.target || done.has(s)) continue; done.add(s);
      const t = unwrap(s.target); if (!ts.isIdentifier(t)) continue;
      const d = ev.decl(t); if (!d || !ts.isParameter(d)) continue;
      const fn = d.parent; const owner = ev.ownerOf(fn); if (owner.kind !== 'named') continue;
      if (ev.usages(fn, owner.name).length) continue;
      const idx = fn.parameters.indexOf(d); const calls = ev.callers(fn, owner.name); if (!calls.length) continue;
      s.delegatedTo = owner.name; s.delegatedCallers = calls.length;
      const key = `${s.file}#${owner.name}`; if (helpers.has(key)) continue;
      helpers.set(key, { name: owner.name, file: s.file, line: lineOf(fn.getSourceFile(), fn.getStart()), argument: idx, via: s.action, callers: calls.length });
      for (const c of calls) {
        const sf = c.getSourceFile();
        next.push({ file: prog.relOf(sf), line: lineOf(sf, c.getStart()), action: `helper:${owner.name}`, node: c, target: c.arguments[idx] || null, helper: owner.name, missingArgument: !c.arguments[idx] });
      }
    }
    sites.push(...next); queue = next;
  }
  return [...helpers.values()];
}

/** Text of the handler around a call, used to see whether canGoBack() is checked. */
function handlerChecksHistory(node) {
  let n = node; let hops = 0;
  while (n.parent && hops < 3) {
    const f = enclosingFunction(n); if (!f) break;
    if (/can(GoBack|Dismiss)/.test(f.getText())) { const own = f.getText().length < 4000; if (own) return true; }
    n = f; hops++;
    if (ts.isFunctionDeclaration(f)) break;
  }
  return false;
}

/** Is a Redirect or replace reached on every render, or only under a condition? */
function isUnconditional(node) {
  let n = node;
  while (n.parent) {
    const p = n.parent;
    if (ts.isConditionalExpression(p) && p.condition !== n) return false;
    if (ts.isIfStatement(p) && p.expression !== n) return false;
    if (ts.isBinaryExpression(p) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind) && p.right === n) return false;
    if (ts.isCaseClause(p) || ts.isCatchClause(p)) return false;
    if (isFunctionLike(p)) {
      // an earlier guarded return makes this path conditional
      const body = p.body && ts.isBlock(p.body) ? p.body.statements : [];
      for (const s of body) { if (s.getStart() >= node.getStart()) break; if (ts.isIfStatement(s)) return false; }
      const call = p.parent && ts.isCallExpression(p.parent) ? callName(p.parent) : null;
      if (call === 'useEffect' || call === 'useLayoutEffect' || call === 'useFocusEffect' || call === 'useCallback') { n = p.parent; continue; }
      return ts.isFunctionDeclaration(p) || (ts.isVariableDeclaration(p.parent) && /^[A-Z]/.test(p.parent.name.getText())) || ts.isExportAssignment(p.parent);
    }
    n = p;
  }
  return false;
}

module.exports = { collectSites, expandHelpers, handlerChecksHistory, isUnconditional, oneLine, calleeId };
