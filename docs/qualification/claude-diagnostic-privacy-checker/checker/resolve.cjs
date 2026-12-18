'use strict';
/**
 * Sink resolution and value tracing over a TypeScript program.
 * No type information from node_modules is available (the snapshot has none),
 * so every answer that rests on an unresolvable declaration says so.
 */
const LOG_METHODS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'log', 'dir', 'table']);
const SENTRY_CAPTURE = new Set(['captureException', 'captureMessage', 'captureEvent', 'captureFeedback']);
const SCOPE_METHODS = new Set(['setUser', 'setTag', 'setTags', 'setContext', 'setExtra', 'setExtras', 'addBreadcrumb', 'setFingerprint']);
const LOGGER_NAME = /^_?(log|logger|reqLog|requestLog|pinoLogger)$/i;
const PASS_THROUGH_METHODS = new Set(['slice', 'substring', 'substr', 'trim', 'toLowerCase', 'toUpperCase', 'toString', 'join', 'concat', 'replace', 'replaceAll', 'normalize', 'padStart', 'padEnd', 'flat', 'filter', 'sort', 'reverse', 'map', 'split', 'at', 'toISOString', 'values', 'keys']);
const PASS_THROUGH_FUNCS = new Set(['String', 'encodeURIComponent', 'decodeURIComponent', 'JSON.stringify', 'JSON.parse', 'Array.from', 'Object.values', 'Object.entries', 'structuredClone']);
const NUMERIC_FUNCS = new Set(['Number', 'parseInt', 'parseFloat', 'Math.round', 'Math.floor', 'Math.ceil', 'Math.max', 'Math.min', 'Math.abs', 'Date.now', 'Boolean', 'Array.isArray']);

function createResolver(ts, program, rel) {
  const checker = program.getTypeChecker();
  const K = ts.SyntaxKind;

  function unwrap(n) {
    while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) ||
      ts.isTypeAssertionExpression(n) || ts.isAwaitExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression;
    return n;
  }
  function rawSymbol(node) {
    try { return checker.getSymbolAtLocation(node); } catch { return undefined; }
  }
  function symbolOf(node) {
    let s = rawSymbol(node);
    if (s && (s.flags & ts.SymbolFlags.Alias)) {
      const a = checker.getAliasedSymbol(s);
      if (a && a.escapedName !== 'unknown' && a.declarations && a.declarations.length) return a;
    }
    // `{ record }` shorthand: follow the value, not the property.
    if (s && node.parent && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node) {
      let v = checker.getShorthandAssignmentValueSymbol(node.parent);
      if (v && (v.flags & ts.SymbolFlags.Alias)) { const a = checker.getAliasedSymbol(v); if (a && a.declarations) v = a; }
      return v || s;
    }
    return s;
  }
  function declOf(node) { const s = symbolOf(node); return s && (s.valueDeclaration || (s.declarations && s.declarations[0])); }
  function importModuleOf(node) {
    const s = rawSymbol(node);
    const d = s && s.declarations && s.declarations[0];
    let p = d;
    while (p && !ts.isImportDeclaration(p)) p = p.parent;
    return p && ts.isStringLiteral(p.moduleSpecifier) ? p.moduleSpecifier.text : null;
  }
  const isSentryModule = (m) => !!m && m.startsWith('@sentry/');

  // ── sinks ────────────────────────────────────────────────────────────────
  function resolveSink(node, depth = 0, seen = new Set()) {
    node = unwrap(node);
    if (!node || depth > 14 || seen.has(node)) return null;
    seen.add(node);
    const go = (n) => resolveSink(n, depth + 1, seen);

    if (ts.isBinaryExpression(node) && [K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken].includes(node.operatorToken.kind)) {
      const l = go(node.left), r = go(node.right);
      if (l && r) return { ...l, alternative: r.kind };
      return l || r;
    }
    if (ts.isConditionalExpression(node)) return go(node.whenTrue) || go(node.whenFalse);

    if (ts.isIdentifier(node)) {
      const s = symbolOf(node);
      if (node.text === 'console' && (!s || !s.declarations || !s.declarations.length)) return { kind: 'consoleObject' };
      const mod = importModuleOf(node);
      if (isSentryModule(mod)) return { kind: 'sentryObject' };
      const d = s && (s.valueDeclaration || (s.declarations && s.declarations[0]));
      if (!d) {
        if (LOGGER_NAME.test(node.text)) return { kind: 'loggerObject', resolution: 'unresolved', note: 'no declaration in source root' };
        return null;
      }
      if (ts.isVariableDeclaration(d) && d.initializer) return go(d.initializer) || namedLogger(node.text, 'unresolved-initializer');
      if (ts.isBindingElement(d)) return resolveBinding(d, depth, seen) || namedLogger(node.text, 'destructured-unresolved');
      if (ts.isParameter(d)) {
        const viaScope = scopeParam(d);
        if (viaScope) return viaScope;
        if (d.initializer) { const r = go(d.initializer); if (r) return { ...r, resolution: 'injected-with-default' }; }
        if (LOGGER_NAME.test(node.text) || (d.type && !ts.isTypeLiteralNode(d.type) && /\bLogger\b|\bWarnLog\b/.test(d.type.getText()))) {
          return loggerTyped(d) === 'method' ? { kind: 'loggerMethod', method: node.text, resolution: 'injected' } : { kind: 'loggerObject', resolution: 'injected' };
        }
        return null;
      }
      if (ts.isImportSpecifier(d) || ts.isImportClause(d) || ts.isNamespaceImport(d)) return namedLogger(node.text, 'import-outside-root');
      return null;
    }
    if (ts.isPropertyAccessExpression(node) || (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : node.argumentExpression.text;
      const base = go(node.expression);
      if (base) {
        if (base.kind === 'consoleObject' && LOG_METHODS.has(name)) return { ...base, kind: 'consoleMethod', method: name };
        if (base.kind === 'loggerObject' && LOG_METHODS.has(name)) return { ...base, kind: 'loggerMethod', method: name };
        if (base.kind === 'sentryObject') {
          if (SENTRY_CAPTURE.has(name)) return { ...base, kind: 'sentryCapture', method: name };
          if (SCOPE_METHODS.has(name)) return { ...base, kind: 'scopeMethod', method: name };
          if (name === 'init') return { ...base, kind: 'sentryInit', method: name };
          if (/^(withScope|configureScope|withIsolationScope)$/.test(name)) return { ...base, kind: 'sentryScopeRunner', method: name };
          if (name === 'default') return base;
          return { ...base, kind: 'sentryOther', method: name };
        }
        if (base.kind === 'scopeObject' && SCOPE_METHODS.has(name)) return { ...base, kind: 'scopeMethod', method: name };
        if (/Method$|Capture$/.test(base.kind) && ['call', 'apply', 'bind'].includes(name)) return { ...base, invoke: name };
        return null;
      }
      if (LOGGER_NAME.test(name)) {
        const b = unwrap(node.expression);
        const reqLike = ts.isIdentifier(b) && /^(req|request|_req)$/.test(b.text);
        // `x.log` on something that is not a request: accept only when it is a typed member/options bag.
        if (reqLike) return { kind: 'loggerObject', resolution: 'request-logger' };
        const ms = symbolOf(ts.isPropertyAccessExpression(node) ? node.name : node);
        const md = ms && ms.declarations && ms.declarations[0];
        if (md && ts.isPropertyAssignment(md)) { const r = go(md.initializer); if (r) return r; }
        return { kind: 'loggerObject', resolution: 'injected' };
      }
      // member of a local object literal / options bag
      const ms = ts.isPropertyAccessExpression(node) ? symbolOf(node.name) : null;
      const md = ms && ms.declarations && ms.declarations[0];
      if (md && ts.isPropertyAssignment(md)) return go(md.initializer);
      return null;
    }
    if (ts.isCallExpression(node)) {
      const c = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(c)) {
        const base = go(c.expression);
        if (base && base.kind === 'loggerObject' && c.name.text === 'child') return { ...base, child: node };
        if (base && /Method$|Capture$/.test(base.kind) && c.name.text === 'bind') return base;
      }
      if (ts.isIdentifier(c)) {
        if (c.text === 'pino' || importModuleOf(c) === 'pino') return { kind: 'loggerObject', resolution: 'pino' };
        if (c.text === 'require' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && isSentryModule(node.arguments[0].text)) return { kind: 'sentryObject', resolution: 'deferred-require' };
        const d = declOf(c);
        const body = d && (ts.isFunctionDeclaration(d) ? d : (ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) ? d.initializer : null));
        if (body && body.body) {
          if (!ts.isBlock(body.body)) return go(body.body);
          let hit = null;
          const visit = (n) => { if (hit || (n !== body && ts.isFunctionLike(n))) return; if (ts.isReturnStatement(n) && n.expression) { hit = go(n.expression) || hit; } ts.forEachChild(n, visit); };
          ts.forEachChild(body.body, visit);
          return hit;
        }
      }
      return null;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const spreads = node.properties.filter(ts.isSpreadAssignment);
      for (const s of spreads) { const r = go(s.expression); if (r) return { ...r, resolution: 'spread-wrapper' }; }
      return null;
    }
    return null;
  }
  function namedLogger(name, why) { return LOGGER_NAME.test(name) ? { kind: 'loggerObject', resolution: 'unresolved', note: why } : null; }
  function loggerTyped(param) { return param.type && ts.isFunctionTypeNode(param.type) ? 'method' : 'object'; }
  function scopeParam(p) {
    const fn = p.parent; const call = fn && fn.parent;
    if (!call || !ts.isCallExpression(call) || !call.arguments.includes(fn)) return null;
    const r = resolveSink(call.expression, 1, new Set());
    return r && r.kind === 'sentryScopeRunner' ? { kind: 'scopeObject' } : null;
  }
  function resolveBinding(el, depth, seen) {
    const name = (el.propertyName || el.name).getText();
    const holder = el.parent.parent;
    let base = null;
    if (ts.isVariableDeclaration(holder) && holder.initializer) base = resolveSink(holder.initializer, depth + 1, seen);
    if (base && base.kind === 'consoleObject' && LOG_METHODS.has(name)) return { ...base, kind: 'consoleMethod', method: name };
    if (base && base.kind === 'loggerObject' && LOG_METHODS.has(name)) return { ...base, kind: 'loggerMethod', method: name };
    if (base && base.kind === 'sentryObject' && SENTRY_CAPTURE.has(name)) return { ...base, kind: 'sentryCapture', method: name };
    if (el.initializer) { const r = resolveSink(el.initializer, depth + 1, seen); if (r) return { ...r, resolution: 'injected-with-default' }; }
    if (LOGGER_NAME.test(name)) {
      const init = ts.isVariableDeclaration(holder) && holder.initializer && unwrap(holder.initializer);
      if (init && ts.isIdentifier(init) && /^(req|request)$/.test(init.text)) return { kind: 'loggerObject', resolution: 'request-logger' };
      return { kind: 'loggerObject', resolution: 'injected' };
    }
    return null;
  }

  // ── values ───────────────────────────────────────────────────────────────
  function enclosingFunction(node) { let p = node.parent; while (p && !ts.isFunctionLike(p)) p = p.parent; return p || null; }
  function functionName(fn) {
    if (!fn) return '<module>';
    if (fn.name) return fn.name.getText();
    const p = fn.parent;
    if (p && ts.isVariableDeclaration(p)) return p.name.getText();
    if (p && ts.isPropertyAssignment(p)) return p.name.getText();
    if (p && ts.isCallExpression(p)) {
      const c = p.expression;
      if (ts.isPropertyAccessExpression(c) && p.arguments[0] && ts.isStringLiteralLike(p.arguments[0])) return `${c.name.text.toUpperCase()} ${p.arguments[0].text}`;
      if (ts.isIdentifier(c) && /^use[A-Z]/.test(c.text) && p.parent && ts.isVariableDeclaration(p.parent)) return p.parent.name.getText();
      const outer = enclosingFunction(p); const on = functionName(outer);
      return on;
    }
    return functionName(enclosingFunction(fn));
  }
  function thrownParam(p) {
    const fn = p.parent, call = fn && fn.parent;
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
    const m = call.expression.name.text;
    return (m === 'catch' && call.arguments[0] === fn) || (m === 'then' && call.arguments[1] === fn);
  }
  /** Where a value comes from. `path` is a stable, human-readable origin. */
  function trace(node, depth = 0, seen = new Set()) {
    node = unwrap(node);
    if (!node) return [{ origin: 'none', path: '' }];
    if (depth > 16 || seen.has(node)) return [{ origin: 'unresolved', path: 'cycle-or-depth' }];
    seen = new Set(seen); seen.add(node);
    const go = (n) => trace(n, depth + 1, seen);
    const suffix = (arr, s) => arr.map((o) => ({ ...o, path: o.path + s }));

    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(node.kind) || ts.isBigIntLiteral(node) || ts.isRegularExpressionLiteral(node)) return [{ origin: 'literal', path: '' }];
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return [{ origin: 'literal', path: '' }];
      const d = declOf(node);
      if (!d) return [{ origin: importModuleOf(node) ? 'import' : 'unresolved', path: node.text }];
      if (d.parent && ts.isCatchClause(d.parent)) return [{ origin: 'thrown', path: node.text }];
      if (ts.isParameter(d)) {
        if (thrownParam(d)) return [{ origin: 'thrown', path: node.text }];
        const fn = d.parent;
        if (/^(_?req|request)$/.test(node.text)) return [{ origin: 'request', path: 'req' }];
        if (ts.isFunctionLike(fn)) return [{ origin: 'param', path: node.text, fn, index: fn.parameters.indexOf(d) }];
        return [{ origin: 'param', path: node.text }];
      }
      if (ts.isBindingElement(d)) return traceBinding(d, depth, seen);
      if (ts.isVariableDeclaration(d)) {
        if (d.initializer) return go(d.initializer);
        // `let x; … x = value` — union of the assignments in the same function.
        const a = assignments(d);
        if (a.length) return a.slice(0, 4).flatMap(go);
        const p = d.parent && d.parent.parent;
        if (p && (ts.isForOfStatement(p) || ts.isForInStatement(p))) return suffix(go(p.expression), '[]');
        return [{ origin: 'local', path: node.text }];
      }
      if (ts.isFunctionLike(d)) return [{ origin: 'function', path: node.text }];
      if (ts.isEnumMember(d) || ts.isEnumDeclaration(d)) return [{ origin: 'literal', path: '' }];
      return [{ origin: 'declared', path: node.text }];
    }
    if (ts.isPropertyAccessExpression(node)) {
      const n = node.name.text;
      if (n === 'length' || n === 'size') return [{ origin: 'aggregate', path: node.getText() }];
      return suffix(go(node.expression), '.' + n);
    }
    if (ts.isElementAccessExpression(node)) return suffix(go(node.expression), ts.isStringLiteralLike(node.argumentExpression) ? '.' + node.argumentExpression.text : '[]');
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if ([K.QuestionQuestionToken, K.BarBarToken, K.PlusToken, K.CommaToken].includes(op)) return [...go(node.left), ...go(node.right)];
      if (op === K.AmpersandAmpersandToken) return go(node.right);
      return [{ origin: 'aggregate', path: 'computed' }];
    }
    if (ts.isConditionalExpression(node)) return [...go(node.whenTrue), ...go(node.whenFalse)];
    if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((s) => go(s.expression));
    if (ts.isPrefixUnaryExpression(node) || ts.isTypeOfExpression(node)) return [{ origin: 'aggregate', path: 'computed' }];
    if (ts.isArrayLiteralExpression(node)) return node.elements.length ? node.elements.flatMap((e) => go(ts.isSpreadElement(e) ? e.expression : e)) : [{ origin: 'literal', path: '' }];
    if (ts.isObjectLiteralExpression(node)) return [{ origin: 'object', path: '{…}', node }];
    if (ts.isNewExpression(node)) {
      const n = node.expression.getText();
      if (/Error$/.test(n)) return [{ origin: 'constructed-error', path: n, node }];
      if (n === 'Date') return [{ origin: 'aggregate', path: 'Date' }];
      return [{ origin: 'call', path: 'new ' + n }];
    }
    if (ts.isCallExpression(node)) {
      const c = unwrap(node.expression);
      const text = c.getText().replace(/\s+/g, '');
      if (NUMERIC_FUNCS.has(text)) return [{ origin: 'aggregate', path: text }];
      if (PASS_THROUGH_FUNCS.has(text)) return node.arguments[0] ? go(node.arguments[0]) : [{ origin: 'literal', path: '' }];
      if (ts.isPropertyAccessExpression(c)) {
        const m = c.name.text;
        if (m === 'from' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) return [{ origin: 'db', path: 'db:' + node.arguments[0].text }];
        if (m === 'rpc' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) return [{ origin: 'db', path: 'rpc:' + node.arguments[0].text }];
        if (PASS_THROUGH_METHODS.has(m)) return go(c.expression);
        if (/^(safeParse|parse|safeParseAsync|parseAsync)$/.test(m) && node.arguments[0]) return go(node.arguments[0]);
        if (m === 'json' || m === 'text') return [{ origin: 'response-body', path: text + '()' }];
        const b = go(c.expression);
        if (b.length && b[0].origin === 'db') return b;           // .select().eq()… keeps the table
      }
      if (text === 'fetch' || /[fF]etch$/.test(text)) return [{ origin: 'response', path: text }];
      return [{ origin: 'call', path: text.length > 60 ? text.slice(0, 57) + '…' : text, node }];
    }
    return [{ origin: 'unresolved', path: ts.SyntaxKind[node.kind] }];
  }
  function traceBinding(el, depth, seen) {
    const name = el.dotDotDotToken ? '…rest' : ts.isArrayBindingPattern(el.parent) ? '[]' : (el.propertyName || el.name).getText();
    const holder = el.parent.parent;
    if (ts.isVariableDeclaration(holder)) {
      if (holder.initializer) return trace(holder.initializer, depth + 1, seen).map((o) => ({ ...o, path: o.path + '.' + name }));
      const p = holder.parent && holder.parent.parent;
      if (p && ts.isForOfStatement(p)) return trace(p.expression, depth + 1, seen).map((o) => ({ ...o, path: o.path + '[].' + name }));
    }
    if (ts.isParameter(holder)) {
      const fn = holder.parent;
      return [{ origin: 'param', path: name, fn, index: fn.parameters.indexOf(holder), member: name }];
    }
    if (ts.isBindingElement(holder)) return traceBinding(holder, depth + 1, seen).map((o) => ({ ...o, path: o.path + '.' + name }));
    return [{ origin: 'unresolved', path: name }];
  }
  const assignmentCache = new Map();
  function assignments(decl) {
    if (assignmentCache.has(decl)) return assignmentCache.get(decl);
    const out = []; assignmentCache.set(decl, out);
    const scope = enclosingFunction(decl) || decl.getSourceFile();
    const target = symbolOf(decl.name);
    const visit = (n) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === K.EqualsToken && ts.isIdentifier(n.left) && n.left.text === decl.name.text && symbolOf(n.left) === target) out.push(n.right);
      ts.forEachChild(n, visit);
    };
    visit(scope);
    return out;
  }

  return { ts, checker, unwrap, symbolOf, declOf, importModuleOf, resolveSink, trace, enclosingFunction, functionName, rel, SCOPE_METHODS };
}
module.exports = { createResolver };
