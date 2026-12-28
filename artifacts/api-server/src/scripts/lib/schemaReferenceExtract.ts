/**
 * Schema-reference extraction — the AST half of the write-path/read-path check.
 *
 * WHY THIS IS ITS OWN MODULE
 * --------------------------
 * `checkWritePathColumns.ts` did two separable things in one file: it EXTRACTED
 * every `.from("t").select(...)` / `.insert|.upsert|.update({...})` column
 * reference from the TypeScript AST, and it DIFFED those references against the
 * LIVE database over the Supabase Management API.
 *
 * Only the second half needs a database. The first half is a pure function of
 * the repository. But the two were welded together by a module-level
 * `import "../lib/ciProdReadOnlyAuditGuard.mjs"`, which refuses to run without
 * live credentials — so the extraction could not be reused by anything that
 * does not have a database.
 *
 * That mattered, because the live lane is not reliably available: of 100
 * sampled live-DB runs, 64 were cancelled and 45% of commits received no
 * verdict at all. A check that can only run on a starved lane is a check that
 * mostly does not run — which is how `places.country` reached `main`.
 *
 * Extracting this module lets ONE extractor feed TWO checks with different
 * schema sources and different availability:
 *
 *   check:schema-references   (static)  extraction + CANONICAL schema
 *                                       (baseline + migrations, in-repo).
 *                                       No network, no credentials, never
 *                                       starved.
 *   check:write-path-columns  (live)    extraction + LIVE schema.
 *                                       Answers a different question: has the
 *                                       database drifted from what the repo
 *                                       declares?
 *
 * Together they imply "code matches live" without the code check needing the
 * database. Neither duplicates the other: static owns code-vs-declared-schema,
 * live owns declared-schema-vs-database.
 *
 * This file is deliberately free of imports that reach a network or read an
 * environment variable. Adding one would re-create the coupling it exists to
 * remove; `src/test/schemaReferenceStatic.test.ts` asserts that it stays clean.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

// ── AST extraction ────────────────────────────────────────────────────────────

const WRITE_METHODS = new Set(["insert", "upsert", "update"]);
// A bounded walk, not an evaluation of application code. Nested, finite row
// builders are readable; cycles and deeper/dynamic shapes remain unresolved.
const MAX_RESOLUTION_DEPTH = 16;
type PayloadShape = { keys: string[]; unresolved: boolean };
const activePayloadBindings = new Map<ts.Node, PayloadShape>();

export interface WriteSite {
  file: string; // relative to artifacts/api-server
  line: number; // 1-based
  table: string;
  method: string;
  columns: string[]; // statically resolved payload keys
  unresolved: boolean; // payload (or part of it) could not be resolved
}

export interface SkippedSite {
  file: string;
  line: number;
  method: string;
  reason: string;
}


function listTsFiles(dir: string): string[] {
  // A single-FILE entry scans that file alone. Added for census-discovery §70:
  // check:write-path-columns scans routes/ but not lib/, and §70 moved Discovery
  // search's read sites from routes/discoverySearch.ts into one lib/ file, which
  // that check now names on its own rather than widening to all of lib/.
  if (statSync(dir).isFile()) return [dir];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listTsFiles(full));
    } else if (
      entry.endsWith(".ts") &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Walk DOWN a call chain expression (`a.from("t").eq(...).update({...})`
 * seen from the `.update` call) looking for a `.from("<literal>")` call.
 * Returns the table name, "<dynamic>" if `.from()` was called with a
 * non-literal, or null if no `.from()` appears in the chain.
 */
function unwrap(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)
    || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)
    || ts.isTypeAssertionExpression(expr)) expr = expr.expression;
  return expr;
}

function findTableInChain(expr: ts.Expression): string | null {
  let cur: ts.Expression = expr;
  while (true) {
    if (ts.isCallExpression(cur)) {
      const callee = cur.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "from") {
          const arg = cur.arguments[0] && unwrap(cur.arguments[0]);
          if (arg && ts.isStringLiteralLike(arg)) return arg.text;
          return "<dynamic>";
        }
        cur = callee.expression; // step past this chained call
        continue;
      }
      return null;
    }
    if (ts.isPropertyAccessExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isNonNullExpression(cur)
    ) {
      cur = cur.expression;
      continue;
    }
    return null;
  }
}

/** Collect statically visible keys from an object literal. Returns whether
 * anything non-static (spread of unresolvable value, computed key) was hit. */
function keysFromObjectLiteral(
  obj: ts.ObjectLiteralExpression,
  sf: ts.SourceFile,
  usePos: number,
  depth: number,
): { keys: string[]; unresolved: boolean } {
  const keys: string[] = [];
  let unresolved = false;
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name;
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
        keys.push(name.text);
      } else {
        unresolved = true; // computed key
      }
    } else if (ts.isSpreadAssignment(prop)) {
      const inner = resolvePayload(prop.expression, sf, usePos, depth + 1, true);
      if (inner) {
        keys.push(...inner.keys);
        unresolved = unresolved || inner.unresolved;
      } else {
        unresolved = true;
      }
    } else {
      unresolved = true; // method/accessor — not a column write anyway
    }
  }
  return { keys, unresolved };
}

/**
 * Resolve a payload expression to its column keys.
 * Handles object literals, arrays of object literals, conditional
 * expressions (union of both branches), lexical initializers and their bounded
 * mutations, local/relative named row builders, and `xs.map(cb)` batches.
 */
function resolvePayload(
  expr: ts.Expression,
  sf: ts.SourceFile,
  usePos: number,
  depth = 0,
  spread = false,
): { keys: string[]; unresolved: boolean } | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isAwaitExpression(expr) ||
    (ts.isSatisfiesExpression?.(expr) ?? false)
  ) {
    return resolvePayload(
      (expr as ts.ParenthesizedExpression).expression,
      sf,
      usePos,
      depth,
      spread,
    );
  }
  // Object spread of null/booleans/numbers contributes no properties. This
  // does NOT bless null as a row or infer keys from a parameter's type.
  if (spread && (expr.kind === ts.SyntaxKind.NullKeyword
    || expr.kind === ts.SyntaxKind.FalseKeyword || expr.kind === ts.SyntaxKind.TrueKeyword
    || ts.isNumericLiteral(expr)
    || ts.isIdentifier(expr) && expr.text === "undefined" && !findBinding(expr.text, sf, expr.getStart(sf)))) {
    return { keys: [], unresolved: false };
  }
  // A falsy left operand of && has no enumerable keys; only the right branch
  // can add columns. || and ?? do not have that property and stay unresolved.
  if (spread && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return resolvePayload(expr.right, sf, expr.right.getStart(sf), depth + 1, true);
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return keysFromObjectLiteral(expr, sf, usePos, depth);
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const keys: string[] = [];
    let unresolved = false;
    for (const el of expr.elements) {
      const inner = resolvePayload(el, sf, usePos, depth + 1);
      if (inner) {
        keys.push(...inner.keys);
        unresolved = unresolved || inner.unresolved;
      } else {
        unresolved = true;
      }
    }
    return { keys, unresolved };
  }
  if (ts.isConditionalExpression(expr)) {
    const a = resolvePayload(expr.whenTrue, sf, usePos, depth + 1, spread);
    const b = resolvePayload(expr.whenFalse, sf, usePos, depth + 1, spread);
    if (!a && !b) return null;
    return {
      keys: [...(a?.keys ?? []), ...(b?.keys ?? [])],
      unresolved: !a || !b || a.unresolved || b.unresolved,
    };
  }
  if (ts.isIdentifier(expr)) {
    // Same-file const/let with a statically resolvable initializer.
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (binding && init) {
      const active = activePayloadBindings.get(binding.node);
      if (active) return active;
      const current: PayloadShape = { keys: [], unresolved: true };
      activePayloadBindings.set(binding.node, current);
      try {
        const first = resolvePayload(init, sf, init.getStart(sf), depth + 1, spread);
        if (!first) return null;
        current.keys.push(...first.keys);
        current.unresolved = first.unresolved;
        // Mutable row builders still have finite keys when every assignment
        // names them. Unknown replacements/computed keys keep the blind spot.
        for (const write of writesTo(binding.node, sf)) {
          if (write.key !== undefined) current.keys.push(write.key);
          else if (write.computedKey) {
            const keys = resolveColumnKeys(write.computedKey, sf, depth + 1);
            if (keys) current.keys.push(...keys);
            else current.unresolved = true;
          }
          else if (write.expression) {
            // Only built-in array append/prepend shapes are understood here.
            // An arbitrary object's method with the same name is not a row
            // builder contract, even when its initial keys are visible.
            if (write.arrayItem && !ts.isArrayLiteralExpression(unwrap(init))) {
              current.unresolved = true;
              continue;
            }
            const shape = resolvePayload(write.expression, sf, write.expression.getStart(sf), depth + 1, write.spread ?? spread);
            if (shape) { current.keys = [...new Set([...current.keys, ...shape.keys])]; current.unresolved ||= shape.unresolved; }
            else current.unresolved = true;
          } else current.unresolved = true;
        }
        return { keys: [...new Set(current.keys)], unresolved: current.unresolved };
      } finally { activePayloadBindings.delete(binding.node); }
    }
    return null;
  }
  // `rowFor(a, b)` — a payload built by a NAMED function declared in the same
  // file. This tree factors row construction into small exported builders so
  // they can be unit-tested directly (see LayoverDecisionStore's
  // certifiedComputationRowFor / timeBudgetRowFor / returnPlanRowFor, each
  // asserted on in test/layoverDecisionLedger.test.ts). Before this case those
  // sites resolved to NOTHING and became allowlisted blind spots, which
  // punished the better-factored code: inlining the literal at the call site
  // would have made the checker happy and the tests worse.
  //
  // A named export from a relative TypeScript source can also be read without
  // running that module. Parameter payloads, package imports and arbitrary
  // returned values remain unknown; only the actual return expressions count.
  // Nested builders share the same depth bound and propagate unknown branches.
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    const fn = findFunctionDeclaration(expr.expression.text, sf, expr.expression.getStart(sf));
    if (fn) return resolveFunctionReturn(fn, sf, usePos, depth + 1, spread);
    const imported = findImportedDeclaration(expr.expression.text, sf, expr.expression.getStart(sf));
    if (imported && ts.isFunctionDeclaration(imported.node)) {
      return resolveFunctionReturn(imported.node, imported.sf, imported.node.getStart(imported.sf), depth + 1, spread);
    }
    return null;
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)
    && ts.isIdentifier(expr.expression.expression) && expr.expression.expression.text === "Object"
    && expr.expression.name.text === "freeze" && !findBinding("Object", sf, expr.getStart(sf))
    && expr.arguments.length === 1) {
    return resolvePayload(expr.arguments[0], sf, expr.arguments[0].getStart(sf), depth + 1, spread);
  }
  if (ts.isPropertyAccessExpression(expr)
    || ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)
      && !["map", "flatMap"].includes(expr.expression.name.text)) {
    const member = ts.isPropertyAccessExpression(expr) ? expr : expr.expression as ts.PropertyAccessExpression;
    const values = propertyValues(member.expression, member.name.text, sf, depth + 1);
    if (!values) return null;
    if (values.some(value => !value) && (!spread || ts.isCallExpression(expr))) return null;
    const shapes = values.map(value => {
      if (!value) return spread && !ts.isCallExpression(expr) ? { keys: [], unresolved: false } : null;
      const expression = unwrap(value.expr);
      if (!ts.isCallExpression(expr)) return resolvePayload(expression, value.sf, expression.getStart(value.sf), depth + 1, spread);
      return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)
        ? resolveFunctionReturn(expression, value.sf, expression.getStart(value.sf), depth + 1, spread) : null;
    });
    return { keys: shapes.flatMap(shape => shape?.keys ?? []), unresolved: shapes.some(shape => !shape || shape.unresolved) };
  }
  // `xs.map(cb)` / `xs.flatMap(cb)` — a batch of rows built from ONE row
  // shape. The array is variable-length so it can never be an array literal,
  // but the row shape is right there in the callback, and the columns a batch
  // insert writes are exactly that shape's keys. Resolving it turns every
  // batch writer in the tree from a blind spot into a checked site.
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    (expr.expression.name.text === "map" ||
      expr.expression.name.text === "flatMap") &&
    expr.arguments.length >= 1
  ) {
    const cb = expr.arguments[0];
    if (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) {
      return resolveFunctionReturn(cb, sf, usePos, depth + 1);
    }
    return null;
  }
  return null;
}

/**
 * Union the payload keys of every `return` a callback can take.
 *
 * A concise-body arrow (`(r) => ({ ... })`) has one. A block body may have
 * several, and a batch whose rows differ by branch writes the union of their
 * columns — so all of them count, and a branch we cannot read marks the whole
 * thing unresolved rather than silently narrowing the answer.
 */
function resolveFunctionReturn(
  fn: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration,
  sf: ts.SourceFile,
  usePos: number,
  depth: number,
  spread = false,
): { keys: string[]; unresolved: boolean } | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  // A FunctionDeclaration may have no body at all (an overload signature or an
  // ambient declaration). There is nothing to read, and guessing is exactly the
  // blind spot this resolver exists to remove.
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) {
    return resolvePayload(fn.body as ts.Expression, sf, fn.body.getStart(sf), depth, spread);
  }
  const returns: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    // Do not descend into nested functions: their `return` belongs to them.
    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node)
    ) {
      return;
    }
    if (ts.isReturnStatement(node) && node.expression) returns.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  if (returns.length === 0) return null;
  const keys: string[] = [];
  let unresolved = false;
  for (const r of returns) {
    const inner = resolvePayload(r, sf, r.getStart(sf), depth + 1, spread);
    if (inner) {
      keys.push(...inner.keys);
      unresolved = unresolved || inner.unresolved;
    } else {
      unresolved = true;
    }
  }
  return { keys, unresolved };
}

type ExpressionSource = { expr: ts.Expression; sf: ts.SourceFile };
/** Read a named member from finite object-return branches. Missing members are
 * distinct from unreadable members; only object-spread use may omit the former.
 * Later explicit properties override earlier spreads, as in JavaScript. */
function propertyValues(expr: ts.Expression, key: string, sf: ts.SourceFile, depth: number): Array<ExpressionSource | undefined> | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  expr = unwrap(expr);
  if (ts.isAwaitExpression(expr)) return propertyValues(expr.expression, key, sf, depth + 1);
  if (ts.isIdentifier(expr)) {
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    if (binding && writesTo(binding.node, sf).length) return null;
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (init) return propertyValues(init, key, sf, depth + 1);
    const imported = findImportedDeclaration(expr.text, sf, expr.getStart(sf));
    return imported && ts.isVariableDeclaration(imported.node) && imported.node.initializer
      ? propertyValues(imported.node.initializer, key, imported.sf, depth + 1) : null;
  }
  if (ts.isConditionalExpression(expr)) {
    const a = propertyValues(expr.whenTrue, key, sf, depth + 1), b = propertyValues(expr.whenFalse, key, sf, depth + 1);
    return a && b ? [...a, ...b] : null;
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    const local = findFunctionDeclaration(expr.expression.text, sf, expr.getStart(sf));
    const imported = local ? null : findImportedDeclaration(expr.expression.text, sf, expr.getStart(sf));
    const fn = local ?? (imported && ts.isFunctionDeclaration(imported.node) ? imported.node : undefined);
    const source = local ? sf : imported?.sf;
    if (!fn?.body || !source) return null;
    const returned: Array<ts.Expression | undefined> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node)) returned.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    if (!returned.length) return null;
    const branches = returned.map(value => value ? propertyValues(value, key, source, depth + 1) : null);
    return branches.every(branch => branch !== null) ? branches.flatMap(branch => branch!) : null;
  }
  if (!ts.isObjectLiteralExpression(expr)) return null;
  let values: Array<ExpressionSource | undefined> | null = [undefined];
  for (const property of expr.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = propertyValues(property.expression, key, sf, depth + 1);
      if (!spread) values = null;
      else if (!spread.includes(undefined)) values = spread;
      else if (values) values = [...values, ...spread.filter(value => value !== undefined)];
    } else if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
      if (!(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) values = null;
      else if (property.name.text === key) values = [{ expr: ts.isPropertyAssignment(property) ? property.initializer : property.name, sf }];
    } else if (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === key) values = null;
  }
  return values;
}

// Resolve lexical bindings rather than the nearest same-spelled declaration in
// the file. A callback parameter must never borrow an unrelated row/constant.
interface Binding { node: ts.Node; scope: ts.Node; depth: number; ambiguous?: boolean }
const bindingCache = new WeakMap<ts.SourceFile, Map<string, Binding[]>>();

function declarationScope(node: ts.Node, blockScoped: boolean): ts.Node {
  let scope = node.parent;
  while (scope && !ts.isSourceFile(scope)) {
    if (ts.isFunctionLike(scope)) return scope;
    if (blockScoped && (ts.isBlock(scope) || ts.isCaseBlock(scope) || ts.isCatchClause(scope)
      || ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope))) return scope;
    scope = scope.parent;
  }
  return scope;
}

function findBinding(name: string, sf: ts.SourceFile, usePos: number): Binding | undefined {
  let bindings = bindingCache.get(sf);
  if (!bindings) {
    bindings = new Map();
    const add = (nameNode: ts.BindingName | ts.Identifier, node: ts.Node, scope: ts.Node): void => {
      if (!ts.isIdentifier(nameNode)) {
        for (const element of nameNode.elements) if (ts.isBindingElement(element)) add(element.name, node, scope);
        return;
      }
      let depth = 0;
      for (let at: ts.Node | undefined = scope; at; at = at.parent) depth++;
      const list = bindings!.get(nameNode.text) ?? [];
      list.push({ node, scope, depth });
      bindings!.set(nameNode.text, list);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node)) {
        const blockScoped = !ts.isVariableDeclarationList(node.parent)
          || !!(node.parent.flags & ts.NodeFlags.BlockScoped);
        add(node.name, node, declarationScope(node, blockScoped));
      } else if (ts.isParameter(node)) {
        add(node.name, node, node.parent);
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        add(node.name, node, declarationScope(node, true));
      } else if (ts.isFunctionExpression(node) && node.name) {
        add(node.name, node, node);
      } else if ((ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) {
        add(node.name, node, declarationScope(node, true));
      } else if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
        add(node.name, node, sf);
      } else if (ts.isImportClause(node) && node.name) {
        add(node.name, node, sf);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    bindingCache.set(sf, bindings);
  }
  const visible = (bindings.get(name) ?? []).filter(b => b.scope.pos <= usePos && usePos < b.scope.end);
  if (!visible.length) return undefined;
  const depth = Math.max(...visible.map(b => b.depth));
  const closest = visible.filter(b => b.depth === depth);
  return closest.length === 1 ? closest[0] : { ...closest[0], ambiguous: true };
}

function findFunctionDeclaration(name: string, sf: ts.SourceFile, usePos: number): ts.FunctionDeclaration | undefined {
  const binding = findBinding(name, sf, usePos);
  return binding && !binding.ambiguous && ts.isFunctionDeclaration(binding.node)
    && writesTo(binding.node, sf).length === 0 ? binding.node : undefined;
}

function findInitializer(name: string, sf: ts.SourceFile, usePos: number): ts.Expression | undefined {
  const binding = findBinding(name, sf, usePos);
  return binding && !binding.ambiguous && ts.isVariableDeclaration(binding.node)
    && ts.isIdentifier(binding.node.name) ? binding.node.initializer : undefined;
}

type BindingWrite = { key?: string; computedKey?: ts.Expression; expression?: ts.Expression; spread?: boolean; arrayItem?: boolean };
const writesCache = new WeakMap<ts.SourceFile, Map<ts.Node, BindingWrite[]>>();
function writesTo(declaration: ts.Node, sf: ts.SourceFile): BindingWrite[] {
  let writes = writesCache.get(sf);
  if (!writes) {
    writes = new Map();
    const add = (target: ts.Expression, write: BindingWrite): void => {
      target = unwrap(target);
      if (!ts.isIdentifier(target)) return;
      const binding = findBinding(target.text, sf, target.getStart(sf));
      if (!binding || binding.ambiguous) return;
      const list = writes!.get(binding.node) ?? [];
      list.push(write);
      writes!.set(binding.node, list);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node)
        && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        const left = unwrap(node.left);
        if (ts.isIdentifier(left)) add(left, node.operatorToken.kind === ts.SyntaxKind.EqualsToken ? { expression: node.right } : {});
        else if (ts.isPropertyAccessExpression(left)) add(left.expression, { key: left.name.text });
        else if (ts.isElementAccessExpression(left)) {
          const key = left.argumentExpression && unwrap(left.argumentExpression);
          add(left.expression, key && ts.isStringLiteralLike(key) ? { key: key.text } : { computedKey: key });
        }
      } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Object"
        && node.expression.name.text === "assign" && node.arguments[0]) {
        if (findBinding("Object", sf, node.getStart(sf))) add(node.arguments[0], {});
        else for (const source of node.arguments.slice(1)) add(node.arguments[0], { expression: source, spread: true });
      } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"].includes(node.expression.name.text)) {
        if (node.expression.name.text === "push" || node.expression.name.text === "unshift") {
          for (const item of node.arguments) add(node.expression.expression, {
            expression: ts.isSpreadElement(item) ? item.expression : item,
            arrayItem: true,
          });
        } else add(node.expression.expression, {});
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    writesCache.set(sf, writes);
  }
  return writes.get(declaration) ?? [];
}

// Read only relative TypeScript sources. No module is imported or executed;
// package/default/namespace imports and computed exports remain unknown.
const importSourceCache = new WeakMap<ts.SourceFile, Map<string, ts.SourceFile | null>>();
function relativeSource(sf: ts.SourceFile, specifier: string): ts.SourceFile | null {
  if (!specifier.startsWith(".")) return null;
  let sources = importSourceCache.get(sf);
  if (!sources) { sources = new Map(); importSourceCache.set(sf, sources); }
  if (sources.has(specifier)) return sources.get(specifier)!;
  const base = resolve(dirname(sf.fileName), specifier);
  const candidates = /\.js$/.test(base) ? [base.replace(/\.js$/, ".ts")]
    : /\.ts$/.test(base) ? [base] : [base + ".ts", join(base, "index.ts")];
  const file = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile());
  const source = file ? ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true) : null;
  sources.set(specifier, source);
  return source;
}

function findImportedDeclaration(name: string, sf: ts.SourceFile, usePos: number): { node: ts.VariableDeclaration | ts.FunctionDeclaration; sf: ts.SourceFile } | null {
  const binding = findBinding(name, sf, usePos);
  if (!binding || binding.ambiguous || !ts.isImportSpecifier(binding.node) || binding.node.isTypeOnly) return null;
  const declaration = binding.node.parent.parent.parent;
  if (!ts.isImportDeclaration(declaration) || declaration.importClause?.isTypeOnly
    || !ts.isStringLiteralLike(declaration.moduleSpecifier)) return null;
  const imported = relativeSource(sf, declaration.moduleSpecifier.text);
  if (!imported) return null;
  const exportedName = binding.node.propertyName?.text ?? binding.node.name.text;
  for (const statement of imported.statements) {
    if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === exportedName
      && writesTo(statement, imported).length === 0) return { node: statement, sf: imported };
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.Const)) {
      const variable = statement.declarationList.declarations.find(d => ts.isIdentifier(d.name) && d.name.text === exportedName);
      if (variable?.initializer && writesTo(variable, imported).length === 0) return { node: variable, sf: imported };
    }
  }
  return null;
}

/** Finite string alternatives, kept separate so concatenation cannot invent
 * a column by joining two mutually exclusive projections. */
type SelectStrings = { texts: string[]; unresolved: boolean };
const UNKNOWN_SELECT = "(__unresolved__)";
const MAX_SELECT_ALTERNATIVES = 64;

function concatenateSelect(left: SelectStrings | null, right: SelectStrings | null): SelectStrings | null {
  if (!left && !right) return null;
  const a = left?.texts ?? [UNKNOWN_SELECT], b = right?.texts ?? [UNKNOWN_SELECT];
  if (a.length * b.length > MAX_SELECT_ALTERNATIVES) return { texts: [UNKNOWN_SELECT], unresolved: true };
  return { texts: [...new Set(a.flatMap(x => b.map(y => x + y)))], unresolved: !left || !right || left.unresolved || right.unresolved };
}

function selectReturns(fn: ts.FunctionDeclaration, sf: ts.SourceFile, depth: number): SelectStrings | null {
  if (!fn.body || depth > MAX_RESOLUTION_DEPTH) return null;
  const expressions: Array<ts.Expression | undefined> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) expressions.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  if (!expressions.length) return null;
  const results = expressions.map(expr => expr ? resolveSelectString(expr, sf, expr.getStart(sf), depth + 1) : null);
  // Parameter-dependent helpers remain one unresolved projection. Reading a
  // fixed prefix from their body cannot prove what their callers append.
  if (results.some(result => !result || result.unresolved)) return null;
  const texts = [...new Set(results.flatMap(result => result!.texts))];
  return texts.length > MAX_SELECT_ALTERNATIVES ? { texts: [UNKNOWN_SELECT], unresolved: true }
    : { texts, unresolved: results.some(result => result!.unresolved) };
}

function literalStringArray(expr: ts.Expression, sf: ts.SourceFile, depth: number): string[] | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  expr = unwrap(expr);
  if (ts.isIdentifier(expr)) {
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    if (binding && writesTo(binding.node, sf).length) return null;
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (init) return literalStringArray(init, sf, depth + 1);
    const imported = findImportedDeclaration(expr.text, sf, expr.getStart(sf));
    return imported && ts.isVariableDeclaration(imported.node) && imported.node.initializer
      ? literalStringArray(imported.node.initializer, imported.sf, depth + 1) : null;
  }
  if (!ts.isArrayLiteralExpression(expr)) return null;
  const items: string[] = [];
  for (const item of expr.elements) {
    if (ts.isSpreadElement(item)) {
      const nested = literalStringArray(item.expression, sf, depth + 1);
      if (!nested) return null;
      items.push(...nested);
    } else {
      const text = resolveSelectString(item, sf, item.getStart(sf), depth + 1);
      if (!text || text.unresolved || text.texts.length !== 1) return null;
      items.push(text.texts[0]);
    }
  }
  return items;
}

/** A finite property-key source, never a type assertion or request value.
 * Supports the common `for (const key of COLUMNS)` / Object.entries(map)
 * builders while keeping arbitrary computed assignments on the ledger. */
function resolveColumnKeys(expr: ts.Expression, sf: ts.SourceFile, depth: number): string[] | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  expr = unwrap(expr);
  if (ts.isStringLiteralLike(expr)) return [expr.text];
  if (ts.isIdentifier(expr)) {
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    if (!binding || binding.ambiguous || writesTo(binding.node, sf).length) return null;
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (init) return resolveColumnKeys(init, sf, depth + 1);
    if (!ts.isVariableDeclaration(binding.node) || !ts.isVariableDeclarationList(binding.node.parent)) return null;
    const loop = binding.node.parent.parent;
    if (!ts.isForOfStatement(loop) || binding.node.parent.declarations.length !== 1) return null;
    if (ts.isIdentifier(binding.node.name)) return literalStringArray(loop.expression, sf, depth + 1);
    const source = unwrap(loop.expression);
    if (!ts.isArrayBindingPattern(binding.node.name) || !ts.isCallExpression(source)
      || !ts.isPropertyAccessExpression(source.expression) || source.expression.name.text !== "entries"
      || !ts.isIdentifier(source.expression.expression) || source.expression.expression.text !== "Object"
      || findBinding("Object", sf, source.getStart(sf)) || source.arguments.length !== 1) return null;
    const index = binding.node.name.elements.findIndex(element => ts.isBindingElement(element)
      && ts.isIdentifier(element.name) && element.name.text === expr.text);
    if (index !== 0 && index !== 1) return null;
    const element = binding.node.name.elements[index];
    if (!ts.isBindingElement(element) || element.dotDotDotToken || element.initializer) return null;
    const record = literalStringRecord(source.arguments[0], sf, depth + 1);
    return record ? record.map(entry => entry[index]) : null;
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.arguments.length === 0
    && (expr.expression.name.text === "toLowerCase" || expr.expression.name.text === "toUpperCase")) {
    const keys = resolveColumnKeys(expr.expression.expression, sf, depth + 1);
    const lower = expr.expression.name.text === "toLowerCase";
    return keys?.map(key => lower ? key.toLowerCase() : key.toUpperCase()) ?? null;
  }
  const combine = (left: string[] | null, right: string[] | null): string[] | null =>
    !left || !right || left.length * right.length > MAX_SELECT_ALTERNATIVES
      ? null : [...new Set(left.flatMap(a => right.map(b => a + b)))];
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return combine(resolveColumnKeys(expr.left, sf, depth + 1), resolveColumnKeys(expr.right, sf, depth + 1));
  }
  if (ts.isTemplateExpression(expr)) {
    let keys: string[] | null = [expr.head.text];
    for (const span of expr.templateSpans) {
      keys = combine(keys, resolveColumnKeys(span.expression, sf, depth + 1));
      keys = combine(keys, [span.literal.text]);
    }
    return keys;
  }
  return null;
}

function literalStringRecord(expr: ts.Expression, sf: ts.SourceFile, depth: number): Array<[string, string]> | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  expr = unwrap(expr);
  if (ts.isIdentifier(expr)) {
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    if (binding && writesTo(binding.node, sf).length) return null;
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (init) return literalStringRecord(init, sf, depth + 1);
    return null;
  }
  if (!ts.isObjectLiteralExpression(expr)) return null;
  const entries: Array<[string, string]> = [];
  for (const property of expr.properties) {
    if (!ts.isPropertyAssignment(property)
      || !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) return null;
    const values = resolveSelectString(property.initializer, sf, property.getStart(sf), depth + 1);
    if (!values || values.unresolved || values.texts.length !== 1) return null;
    entries.push([property.name.text, values.texts[0]]);
  }
  return entries;
}

/**
 * Read literals, lexical constants, relative named exports, finite conditional
 * projections and fixed-return helpers. Application code is never executed.
 * Dynamic branches/spreads/calls remain unknown, including when no base column
 * is visible alongside the unknown part of a projection.
 */
function resolveSelectString(
  expr: ts.Expression,
  sf: ts.SourceFile,
  usePos: number,
  depth = 0,
): SelectStrings | null {
  if (depth > MAX_RESOLUTION_DEPTH) return null;
  expr = unwrap(expr);
  if (ts.isAwaitExpression(expr)) return resolveSelectString(expr.expression, sf, expr.expression.getStart(sf), depth + 1);
  if (ts.isStringLiteralLike(expr)) return { texts: [expr.text], unresolved: false };
  if (ts.isIdentifier(expr)) {
    const binding = findBinding(expr.text, sf, expr.getStart(sf));
    if (binding && writesTo(binding.node, sf).length) return null;
    const init = findInitializer(expr.text, sf, expr.getStart(sf));
    if (init) return resolveSelectString(init, sf, init.getStart(sf), depth + 1);
    const imported = findImportedDeclaration(expr.text, sf, expr.getStart(sf));
    if (imported && ts.isVariableDeclaration(imported.node) && imported.node.initializer) {
      return resolveSelectString(imported.node.initializer, imported.sf, imported.node.getStart(imported.sf), depth + 1);
    }
    return null;
  }
  if (ts.isConditionalExpression(expr)) {
    const a = resolveSelectString(expr.whenTrue, sf, expr.whenTrue.getStart(sf), depth + 1);
    const b = resolveSelectString(expr.whenFalse, sf, expr.whenFalse.getStart(sf), depth + 1);
    if (!a || !b) return null;
    const texts = [...new Set([...a.texts, ...b.texts])];
    return texts.length > MAX_SELECT_ALTERNATIVES ? { texts: [UNKNOWN_SELECT], unresolved: true }
      : { texts, unresolved: a.unresolved || b.unresolved };
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return concatenateSelect(resolveSelectString(expr.left, sf, usePos, depth + 1), resolveSelectString(expr.right, sf, usePos, depth + 1));
  }
  if (ts.isTemplateExpression(expr)) {
    let value: SelectStrings | null = { texts: [expr.head.text], unresolved: false };
    for (const span of expr.templateSpans) {
      value = concatenateSelect(value, resolveSelectString(span.expression, sf, span.expression.getStart(sf), depth + 1));
      value = concatenateSelect(value, { texts: [span.literal.text], unresolved: false });
    }
    return value;
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    const fn = findFunctionDeclaration(expr.expression.text, sf, expr.expression.getStart(sf));
    if (fn) return selectReturns(fn, sf, depth + 1);
    const imported = findImportedDeclaration(expr.expression.text, sf, expr.expression.getStart(sf));
    return imported && ts.isFunctionDeclaration(imported.node) ? selectReturns(imported.node, imported.sf, depth + 1) : null;
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "join") {
    const array = literalStringArray(expr.expression.expression, sf, depth + 1);
    const separator = expr.arguments.length === 0 ? { texts: [","], unresolved: false }
      : resolveSelectString(expr.arguments[0], sf, usePos, depth + 1);
    if (!array || !separator || separator.unresolved || separator.texts.length !== 1) return null;
    return { texts: [array.join(separator.texts[0])], unresolved: false };
  }
  return null;
}

/**
 * Parse a PostgREST select list into base column names.
 *
 * Splits on TOP-LEVEL commas (respecting parentheses so embedded resources
 * stay intact), then per item:
 *   - items containing `(` are embedded resources (`rel(...)`, `rel!hint(...)`)
 *     → skipped (their columns belong to another table)
 *   - `*` and bare `count` → skipped
 *   - `alias:col` → col;  `col::cast` → col;  `col->x` / `col->>x` → col
 *   - quoted identifiers keep their inner text
 */
function parseSelectList(list: string): { columns: string[]; skippedEmbedded: number } {
  const items: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      items.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  items.push(cur);

  const columns: string[] = [];
  let skippedEmbedded = 0;
  for (const raw of items) {
    const item = raw.replace(/\s+/g, "");
    if (item === "") continue;
    if (item.includes("(")) {
      skippedEmbedded++;
      continue; // embedded resource — another table's columns
    }
    // alias:column — keep the part AFTER the colon (but not `::` casts)
    let col = item;
    const aliasIdx = col.indexOf(":");
    if (aliasIdx !== -1 && col[aliasIdx + 1] !== ":") {
      col = col.slice(aliasIdx + 1);
    }
    // strip cast and JSON path operators
    col = col.split("::")[0].split("->")[0];
    // strip surrounding quotes on quoted identifiers
    col = col.replace(/^"(.*)"$/, "$1");
    if (col === "" || col === "*" || col === "count") continue;
    columns.push(col);
  }
  return { columns, skippedEmbedded };
}

function scanFile(
  path: string,
  API_ROOT: string,
  sites: WriteSite[],
  skipped: SkippedSite[],
): void {
  const text = readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const rel = relative(API_ROOT, path);

  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      WRITE_METHODS.has(node.expression.name.text)
    ) {
      const method = node.expression.name.text;
      const table = findTableInChain(node.expression.expression);
      const line =
        sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (table === null) {
        // Not a supabase chain (e.g. Map#insert) — ignore silently.
      } else if (table === "<dynamic>") {
        skipped.push({ file: rel, line, method, reason: "dynamic table name" });
      } else {
        const arg = node.arguments[0];
        const payload = arg ? resolvePayload(arg, sf, node.getStart(sf)) : null;
        if (!payload) {
          skipped.push({
            file: rel,
            line,
            method,
            reason: "payload not statically resolvable",
          });
        } else {
          sites.push({
            file: rel,
            line,
            table,
            method,
            columns: [...new Set(payload.keys)],
            unresolved: payload.unresolved,
          });
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "select"
    ) {
      const table = findTableInChain(node.expression.expression);
      const line =
        sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (table === null) {
        // Not a supabase chain — ignore silently.
      } else if (table === "<dynamic>") {
        skipped.push({ file: rel, line, method: "select", reason: "dynamic table name" });
      } else {
        const arg = node.arguments[0];
        if (arg === undefined) {
          // `.select()` → `*` — nothing to check.
        } else {
          // Keep finite alternatives separate through concatenation, then
          // check their union. An unknown arm stays on the unresolved ledger,
          // including when the other arm is a wildcard.
          const arms = ts.isConditionalExpression(arg) ? [arg.whenTrue, arg.whenFalse] : [arg];
          const projections = arms.map(arm => resolveSelectString(arm, sf, node.getStart(sf)));
          const resolved = projections.every(p => p !== null);
          if (resolved) {
            const columns = projections.flatMap(p => p!.texts.flatMap(text => parseSelectList(text).columns));
            const unresolved = projections.some(p => p!.unresolved);
            // An unknown-only interpolation is still a blind spot even when
            // it yielded no visible base columns. Do not silently drop it.
            sites.push({
              file: rel,
              line,
              table,
              method: "select",
              columns: [...new Set(columns)],
              unresolved,
            });
          } else {
            skipped.push({
              file: rel,
              line,
              method: "select",
              reason: "select list not statically resolvable",
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

/** Everything the extractor found in one pass over `scanDirs`. */
export interface ExtractionResult {
  /** Statically-resolved read/write sites, each with the columns it names. */
  sites: WriteSite[];
  /** Sites whose table or payload could not be statically resolved. */
  skipped: SkippedSite[];
}

/**
 * Extract every statically-resolvable schema reference under `scanDirs`.
 *
 * Pure with respect to the network and the environment: it reads files and
 * returns data. `apiRoot` is only used to make reported paths relative.
 */
export function extractSchemaReferences(
  apiRoot: string,
  scanDirs: string[],
): ExtractionResult {
  const sites: WriteSite[] = [];
  const skipped: SkippedSite[] = [];
  for (const dir of scanDirs) {
    for (const file of listTsFiles(dir)) scanFile(file, apiRoot, sites, skipped);
  }
  return { sites, skipped };
}

export { listTsFiles };
