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
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

// ── AST extraction ────────────────────────────────────────────────────────────

const WRITE_METHODS = new Set(["insert", "upsert", "update"]);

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
function findTableInChain(expr: ts.Expression): string | null {
  let cur: ts.Expression = expr;
  while (true) {
    if (ts.isCallExpression(cur)) {
      const callee = cur.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "from") {
          let arg = cur.arguments[0];
          while (arg && (ts.isAsExpression(arg) || ts.isParenthesizedExpression(arg))) arg = arg.expression;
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
 * expressions (union of both branches), identifiers whose same-file `const`
 * initializer is an object literal, calls to a row builder DECLARED IN THE
 * SAME FILE (its returns are unioned), and `xs.map(cb)` batches.
 */
function resolvePayload(
  expr: ts.Expression,
  sf: ts.SourceFile,
  usePos: number,
  depth = 0,
  spread = false,
): { keys: string[]; unresolved: boolean } | null {
  if (depth > 3) return null;
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isNonNullExpression(expr) ||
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
  // Spreading null contributes no keys. It is not a row on its own.
  if (spread && expr.kind === ts.SyntaxKind.NullKeyword) return { keys: [], unresolved: false };
  if (ts.isObjectLiteralExpression(expr)) {
    return keysFromObjectLiteral(expr, sf, usePos, depth);
  }
  if (ts.isArrayLiteralExpression(expr)) {
    const keys: string[] = [];
    let unresolved = false;
    for (const el of expr.elements) {
      const inner = resolvePayload(el, sf, usePos, depth);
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
    // Literal arrays and conditional arms stay within this expression.
    // Keep the depth limit for spreads, references and calls.
    const a = resolvePayload(expr.whenTrue, sf, usePos, depth, spread);
    const b = resolvePayload(expr.whenFalse, sf, usePos, depth, spread);
    if (!a && !b) return null;
    return {
      keys: [...(a?.keys ?? []), ...(b?.keys ?? [])],
      unresolved: !a || !b || a.unresolved || b.unresolved,
    };
  }
  if (ts.isIdentifier(expr)) {
    // Same-file const/let with a statically resolvable initializer.
    const init = findInitializer(expr.text, sf, usePos);
    if (init) return resolvePayload(init, sf, usePos, depth + 1, spread);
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
  // The general resolver stays in this file. Imported spreads have a
  // narrower rule below which requires literal return shapes throughout.
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    const fn = findFunctionDeclaration(expr.expression.text, sf);
    if (fn) return resolveFunctionReturn(fn, sf, usePos, depth + 1);
    if (spread) {
      const decl = importedDeclaration(expr.expression, sf);
      if (decl && ts.isFunctionDeclaration(decl)) {
        const keys = spreadKeys(decl);
        if (keys) return { keys, unresolved: false };
      }
    }
    return null;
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
): { keys: string[]; unresolved: boolean } | null {
  if (depth > 3) return null;
  // A FunctionDeclaration may have no body at all (an overload signature or an
  // ambient declaration). There is nothing to read, and guessing is exactly the
  // blind spot this resolver exists to remove.
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) {
    return resolvePayload(fn.body as ts.Expression, sf, usePos, depth);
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
    const inner = resolvePayload(r, sf, usePos, depth + 1);
    if (inner) {
      keys.push(...inner.keys);
      unresolved = unresolved || inner.unresolved;
    } else {
      unresolved = true;
    }
  }
  return { keys, unresolved };
}

// Per-file map of function name → its declaration, for payloads built by a
// named same-file builder. Unlike `initializerCache` this is not
// position-sensitive: a function declaration is hoisted and a file may not
// declare the same function name twice, so there is no "nearest" to choose.
// A name that IS declared more than once (legal only across different scopes)
// resolves to nothing rather than to a guess.
const functionCache = new Map<
  ts.SourceFile,
  Map<string, ts.FunctionDeclaration | null>
>();

function findFunctionDeclaration(
  name: string,
  sf: ts.SourceFile,
): ts.FunctionDeclaration | undefined {
  let map = functionCache.get(sf);
  if (!map) {
    map = new Map();
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name) {
        // Second sighting of a name means ambiguity; record it as unresolvable
        // rather than picking one.
        map!.set(node.name.text, map!.has(node.name.text) ? null : node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    functionCache.set(sf, map);
  }
  return map.get(name) ?? undefined;
}

// Per-file map of variable name → declarations (position + initializer),
// so identifier payloads resolve against the NEAREST declaration BEFORE the
// call site (files legally reuse names like `payload` in separate handlers).
const initializerCache = new Map<
  ts.SourceFile,
  Map<string, { pos: number; init: ts.Expression }[]>
>();

function findInitializer(
  name: string,
  sf: ts.SourceFile,
  usePos: number,
): ts.Expression | undefined {
  let map = initializerCache.get(sf);
  if (!map) {
    map = new Map();
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const list = map!.get(node.name.text) ?? [];
        list.push({ pos: node.getStart(sf), init: node.initializer });
        map!.set(node.name.text, list);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    initializerCache.set(sf, map);
  }
  const decls = map.get(name);
  if (!decls) return undefined;
  let best: { pos: number; init: ts.Expression } | undefined;
  for (const d of decls) {
    if (d.pos < usePos && (!best || d.pos > best.pos)) best = d;
  }
  // Fall back to the sole declaration when the variable is declared after
  // the call site textually (e.g. hoisted helpers) — only safe when unique.
  if (!best && decls.length === 1) best = decls[0];
  return best?.init;
}

// Follow one named relative import, never executing a module or following a
// re-export. Only files explicitly being scanned can initiate a lookup.
const scanRoots = new WeakMap<ts.SourceFile, string>();

// Reject ambiguous names even in sibling scopes. A local binding might
// replace a projection or a nested builder with an unrelated value.
function hasShadow(sf: ts.SourceFile, name: string, original?: ts.FunctionDeclaration): boolean {
  function visit(node: ts.Node): true | undefined {
    if (node !== original && (ts.isVariableDeclaration(node) || ts.isParameter(node) ||
        ts.isBindingElement(node) || ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) || ts.isClassDeclaration(node))) {
      if (node.name && ts.isIdentifier(node.name) && node.name.text === name) return true;
    }
    return ts.forEachChild(node, visit);
  }
  return !!visit(sf);
}

function importedDeclaration(id: ts.Identifier, sf: ts.SourceFile) {
  const root = scanRoots.get(sf);
  if (!root) return;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (stmt.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    const spec = bindings.elements.find(s => !s.isTypeOnly && s.name.text === id.text);
    if (!spec) continue;
    if (hasShadow(sf, id.text)) return;
    const from = stmt.moduleSpecifier.text;
    if (!/^\.{1,2}\/.*\.js$/.test(from)) return;
    const js = resolve(dirname(sf.fileName), from);
    if (statSync(js, { throwIfNoEntry: false })) return;
    const path = js.slice(0, -3) + ".ts";
    if (!statSync(path, { throwIfNoEntry: false })?.isFile() ||
        relative(realpathSync(root), realpathSync(path)).startsWith("..")) return;
    const mod = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    const name = (spec.propertyName ?? spec.name).text;
    for (const decl of mod.statements) {
      if (!ts.isVariableStatement(decl) && !ts.isFunctionDeclaration(decl)) continue;
      if (!decl.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (ts.isFunctionDeclaration(decl)) {
        if (decl.name?.text === name && decl.body && !decl.asteriskToken &&
            !decl.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword || m.kind === ts.SyntaxKind.DefaultKeyword)) return decl;
      } else if (decl.declarationList.flags & ts.NodeFlags.Const) {
        for (const v of decl.declarationList.declarations) {
          if (ts.isIdentifier(v.name) && v.name.text === name) return v;
        }
      }
    }
  }
  return undefined;
}

function literalString(expr: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalString(expr.left), right = literalString(expr.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}

// For an imported spread, accept only literal rows from a single return.
// A nested spread must itself call a local builder with the same constraints.
// In particular, never guess the keys of a returned parameter or mutable row.
function spreadKeys(fn: ts.FunctionDeclaration, depth = 0): string[] | null {
  if (!fn.body || depth > 3) return null;
  const last = fn.body.statements.at(-1);
  if (!last || !ts.isReturnStatement(last) || !last.expression ||
      !fn.body.statements.slice(0, -1).every(ts.isVariableStatement)) return null;
  const keys: string[] = [];
  function collect(expr: ts.Expression): boolean {
    if (ts.isConditionalExpression(expr)) return collect(expr.whenTrue) && collect(expr.whenFalse);
    if (!ts.isObjectLiteralExpression(expr)) return false;
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteralLike(prop.name)) return false;
        keys.push(prop.name.text);
      } else if (ts.isSpreadAssignment(prop) && ts.isCallExpression(prop.expression) &&
                 ts.isIdentifier(prop.expression.expression)) {
        const name = prop.expression.expression.text, sf = fn.getSourceFile();
        const nested = findFunctionDeclaration(name, sf);
        if (!nested || nested.parent !== sf || hasShadow(sf, name, nested) ||
            nested.asteriskToken || nested.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
        const more = spreadKeys(nested, depth + 1);
        if (!more) return false;
        keys.push(...more);
      } else return false;
    }
    return true;
  }
  return collect(last.expression) ? keys : null;
}

/**
 * Resolve a `.select(expr)` argument to its string text.
 *
 * Handles:
 *  - string literals and no-substitution template literals → fully resolved
 *  - identifiers whose same-file const initializer is a resolvable string
 *  - named relative imports of literal string constants
 *  - binary `+` expressions — concatenates both sides; marks unresolved if
 *    either side could not be statically resolved (e.g. an `await` call)
 *  - template expressions with `${}` substitutions — extracts the literal
 *    head/span text and marks unresolved (substitutions are unknowns)
 *
 * Returns null when the expression is fundamentally unresolvable (not a
 * string at all — e.g. a function call result stored in a variable whose
 * initializer is not a string literal).
 */
function resolveSelectString(
  expr: ts.Expression,
  sf: ts.SourceFile,
  usePos: number,
  depth = 0,
): { text: string; unresolved: boolean } | null {
  if (depth > 6) return null;

  // Strip wrapping parens / type assertions
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    (ts.isSatisfiesExpression?.(expr) ?? false)
  ) {
    return resolveSelectString(
      (expr as ts.ParenthesizedExpression).expression,
      sf,
      usePos,
      depth,
    );
  }

  // Literal concatenations do not require chasing identifiers. Resolve long
  // shared lists identically at their declaration and at their import sites.
  const literal = literalString(expr);
  if (literal !== undefined) return { text: literal, unresolved: false };

  // Identifier → try to resolve to its same-file const initializer
  if (ts.isIdentifier(expr)) {
    const init = findInitializer(expr.text, sf, usePos);
    if (init) return resolveSelectString(init, sf, usePos, depth + 1);
    const decl = importedDeclaration(expr, sf);
    const text = decl && ts.isVariableDeclaration(decl) && decl.initializer ? literalString(decl.initializer) : undefined;
    return text === undefined ? null : { text, unresolved: false };
  }

  // Binary `+` — recurse on both sides, concatenate whatever we can resolve
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = resolveSelectString(expr.left, sf, usePos, depth + 1);
    const right = resolveSelectString(expr.right, sf, usePos, depth + 1);
    if (!left && !right) return null;
    return {
      text: (left?.text ?? "") + (right?.text ?? ""),
      unresolved: !left || !right || left.unresolved || right.unresolved,
    };
  }

  // Template expression with ${}  substitutions — extract literal spans
  if (ts.isTemplateExpression(expr)) {
    let text = expr.head.text;
    let unresolved = false;
    for (const span of expr.templateSpans) {
      const sub = resolveSelectString(span.expression, sf, usePos, depth + 1);
      if (sub) {
        text += sub.text;
        unresolved = unresolved || sub.unresolved;
      } else {
        // Unknown substitution — leave a placeholder that the embedded-resource
        // parser will skip (it contains a paren, guaranteeing the "(" skip rule)
        text += "(__unresolved__)";
        unresolved = true;
      }
      text += span.literal.text;
    }
    return { text, unresolved };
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
  scanRoots.set(sf, API_ROOT);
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
          // Only split whole projections. Combining branches inside a string
          // concatenation could invent a column or lose a suffix. Keep an
          // unknown arm on the unresolved ledger, even for a wildcard peer.
          const arms = ts.isConditionalExpression(arg) ? [arg.whenTrue, arg.whenFalse] : [arg];
          const projections = arms.map(arm => resolveSelectString(arm, sf, node.getStart(sf)));
          const resolved = projections.every(p => p !== null);
          if (resolved) {
            const columns = projections.flatMap(p => parseSelectList(p!.text).columns);
            const unresolved = projections.some(p => p!.unresolved);
            if (columns.length > 0 || !unresolved) {
              sites.push({
                file: rel,
                line,
                table,
                method: "select",
                columns: [...new Set(columns)],
                unresolved,
              });
            } else {
              // Resolved to something but extracted 0 columns (e.g. pure `*`
              // or only embedded resources) — no columns to audit; skip.
            }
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
