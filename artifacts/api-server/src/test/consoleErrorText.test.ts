/**
 * consoleErrorText.test.ts: no server line on `console` prints the text of an error.
 *
 * lib/logger.ts strips database text from everything it writes. A line written with
 * `console.*` never passes through it, and a database error can repeat the refused
 * row, so an error printed there puts a person's data in the server's output. Such
 * a line prints `errorText(error)` (the code and the rule that refused the row) or
 * goes through the logger.
 *
 * The scan reads the syntax tree. It follows an error through a local variable, a
 * template, `JSON.stringify`, `String`, a function of the same file that prints its
 * parameter, and a variable that holds a console method. It cannot follow one into
 * another file, so a helper that prints belongs with its callers or uses the logger.
 *
 * Run: node --import tsx/esm --test src/test/consoleErrorText.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { errorText } from "../lib/logger.js";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Fields that carry the text of an error, and the names an error is held under. */
const RAW_FIELD = /^(?:message|details?|hint|stack|cause|error|err|reason|dbError)$/;
const ERROR_NAME = /^(?:e|ex|err|error|reason|cause|thrown|threw)$|(?:Err|Error|Errors|Reason|Threw|Thrown|_err|_error)$/;
/** A key that promises an error: its value must be shown to be safe. */
const ERROR_KEY = /^(?:err|error|message|details?|hint|stack|cause)$/;

export interface Finding { line: number; text: string }

/** Values that carry an error's field name and were read as safe. A new expression in the same file is still reported. */
const REVIEWED: Record<string, { texts: string[]; why: string }> = {
  "lib/chatSync.ts": { texts: ["settled.message"], why: "settleCircleSeats builds it from the name of the step and errorText()" },
  "lib/places/placeCollectionsWorker.ts": { texts: ["page.error"], why: "readOverduePage returns errorText() of the failed read, never its message" },
  "lib/stamps/generationWorker.ts": { texts: ["heroQc.reason", "composedQc.reason"], why: "composition/rasterize.ts: a fixed code and the names of the picture checks that failed" },
  "services/appeals/resolveAppeal.ts": {
    texts: ["classified.reason", "r.message", "r.reason", "plan.reason", "plan.detail", "detail"],
    why: "deferRestoration prints why a person must decide: our own sentences and refusal codes. A failed read answers before any of these is reached",
  },
};

/** Command line scripts: a person or a check runs one, reads its output there and then, and no server loads it. */
const SCRIPTS = new Map<string, string>(([
  ["reads the files of this repository and no person's data: the text is a missing file, a parse error or a rule that the source breaks", [
    "checkDataRights", "checkDeletionCoverage", "checkDiscoveryQueryPaths", "checkFrozenDir", "checkLayoverDecisionDiff", "checkLocationPurposes",
    "checkMemoryCertification", "checkMigrationPrefixes", "checkMigrationSessionState", "checkNoMoneyInRanking", "checkSchedulerCoverage",
    "checkSchedulerRelativeWindows", "checkSilentSupabaseReads", "checkTripDecisionDiff", "checkTripKernelWriters", "checkUncheckedSupabaseReads",
  ]],
  ["reads the schema, the flags or counts of a database and writes no row: the text is why that read failed", [
    "auditLiveVsCanonical", "auditMediaUrlShapes", "auditMigrationsVsLive", "auditShadowAppendOnly", "auditUnreferencedObjects",
    "check-media-bucket-privacy", "checkAuthorizationContract", "checkDiscoveryCacheKeys", "checkMediaUrlsExternalOnly", "checkMigrationLedger",
    "checkMissingLiveColumns", "checkRankEventsSurfaces", "checkUndeclaredProductionObjects", "checkWritePathColumns", "reportDiscoveryDivergence",
    "reportDiscoveryEcosystem", "reportDiscoveryOutcomes", "reportDiscoveryServePoints", "reportDiscoveryTraceCoverage", "reportInputMetrics",
    "reportIntelFunnel", "reportIntelLineageAudit", "reportMigrationInventory", "reportOsmTagCoverage",
  ]],
  ["started by hand for one repair or backfill: whoever runs it needs the full refusal to decide about running it again", [
    "backfill-canonical-places", "backfill-media-assets", "backfillFeedVariants", "backfillStampCountries", "reconcileStampCatalog",
    "recoverTrailChargebacks", "set-media-buckets-private",
  ]],
  ["started by hand to create or check demo and test accounts: the rows it names are its own", [
    "fix-demo-events-city", "fix-demo-memories", "fix-demo-stamps", "seed-demo-buddies", "seed-demo-city-events", "seed-demo-profile", "seed-demo-social",
    "seed-portava-account", "seed-test-media", "stamp-smoke-check", "verify-approval-and-reconcile", "verify-buddy-live", "verify-demo-profile",
    "verify-events-discovery", "verifyModerationFkE2E",
  ]],
] as [string, string[]][]).flatMap(([reason, names]) => names.map((name) => [`scripts/${name}.ts`, reason] as [string, string])));

const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);

function nameOf(fn: ts.FunctionLikeDeclaration): string | undefined {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  const p = fn.parent;
  if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) && ts.isIdentifier(p.name)) return p.name.text;
  return undefined;
}

/** The variable, parameter or caught value that an identifier names, looking outward from where it is used. */
function declarationOf(id: ts.Identifier): ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | undefined {
  let found: ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | undefined;
  const inName = (name: ts.BindingName, holder: ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement): void => {
    if (ts.isIdentifier(name)) { if (name.text === id.text) found = holder; return; }
    for (const el of name.elements) if (ts.isBindingElement(el)) inName(el.name, el);
  };
  for (let p: ts.Node | undefined = id.parent; p && !found; p = p.parent) {
    if (isFunction(p)) p.parameters.forEach((one) => inName(one.name, one));
    else if (ts.isCatchClause(p) && p.variableDeclaration) inName(p.variableDeclaration.name, p.variableDeclaration);
    else if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer)) p.initializer.declarations.forEach((d) => inName(d.name, d));
    else if (ts.isBlock(p) || ts.isSourceFile(p) || ts.isCaseClause(p)) {
      for (const s of p.statements) if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => inName(d.name, d));
    }
  }
  return found;
}

/** What a `let` that starts empty is given later, as in `let said = null; … said = error.message`. */
function assignmentsTo(d: ts.VariableDeclaration, name: string): ts.Expression[] {
  if (!ts.isVariableDeclarationList(d.parent) || !(d.parent.flags & ts.NodeFlags.Let)) return [];
  const found: ts.Expression[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === name) found.push(n.right);
    ts.forEachChild(n, walk);
  };
  walk(d.parent.parent.parent);
  return found;
}

/** A console method named anywhere in an expression, as in `log?.warn ?? console.warn`. */
function namesConsole(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "console") return true;
  if (isFunction(node)) return false;
  return ts.forEachChild(node, (c) => namesConsole(c) || undefined) ?? false;
}

export function findRawErrorPrints(file: string, text: string): Finding[] {
  if (!text.includes("console")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const findings = new Map<number, Finding>();
  /** Functions of this file that print a parameter: name to the printed positions. */
  const printers = new Map<string, Set<number>>();
  let grew = false;

  const report = (n: ts.Node): void => {
    const start = n.getStart(sf);
    if (!findings.has(start)) findings.set(start, { line: sf.getLineAndCharacterOfPosition(start).line + 1, text: n.getText(sf).replace(/\s+/g, " ").slice(0, 120) });
  };

  /** A parameter that reaches the console makes its function a printer, checked where it is called. */
  const printsParameter = (d: ts.ParameterDeclaration): boolean => {
    const name = nameOf(d.parent as ts.FunctionLikeDeclaration);
    if (!name) return false;
    const at = (d.parent as ts.FunctionLikeDeclaration).parameters.indexOf(d);
    const known = printers.get(name) ?? new Set<number>();
    if (!known.has(at)) { known.add(at); printers.set(name, known); grew = true; }
    return true;
  };

  /** Follow a printed value. `strict` is for a key that promises an error: what cannot be shown safe is reported. */
  const printed = (node: ts.Node, strict: boolean, seen: Set<ts.Node>, at: ts.Node = node): void => {
    const on = (n: ts.Node | undefined, s = strict): void => { if (n) printed(n, s, seen, at === node ? n : at); };
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node)
      || ts.isSpreadElement(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) return on(node.expression);
    if (ts.isConditionalExpression(node)) { on(node.whenTrue); on(node.whenFalse); return; }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return on(node.right);
      if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) { on(node.left); on(node.right); }
      return;
    }
    if (ts.isTemplateExpression(node)) { node.templateSpans.forEach((s) => on(s.expression)); return; }
    if (ts.isArrayLiteralExpression(node)) { node.elements.forEach((e) => on(e)); return; }
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p)) on(p.initializer, strict || ERROR_KEY.test(p.name.getText(sf).replace(/["']/g, "")));
        else if (ts.isShorthandPropertyAssignment(p)) on(p.name, strict || ERROR_KEY.test(p.name.text));
        else if (ts.isSpreadAssignment(p)) on(p.expression);
      }
      return;
    }
    if (ts.isElementAccessExpression(node)) return on(node.expression);
    if (ts.isPropertyAccessExpression(node)) { if (RAW_FIELD.test(node.name.text)) report(at); return; }
    if (ts.isNewExpression(node)) { node.arguments?.forEach((a) => on(a)); return; }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === "errorText") return;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.getText(sf) !== "JSON") on(callee.expression);
      node.arguments.forEach((a) => { if (!isFunction(a)) on(a); });
      return;
    }
    if (!ts.isIdentifier(node) || node.text === "undefined") return;
    if (seen.has(node)) return;
    seen.add(node);
    const d = declarationOf(node);
    if (d && ts.isBindingElement(d) && d.propertyName && RAW_FIELD.test(d.propertyName.getText(sf))) return report(at);
    if (d && ts.isVariableDeclaration(d) && ts.isCatchClause(d.parent)) return report(at);
    // What a call returns is not what it was given, unless it only turns a value into text.
    const tells = (from: ts.Expression) => !ts.isAwaitExpression(from)
      && (!ts.isCallExpression(from) || /^(?:String|JSON\.stringify|errorText)$|\.(?:slice|trim|toString|join|replace)$/.test(from.expression.getText(sf)));
    if (d && ts.isVariableDeclaration(d)) {
      const given = [d.initializer, ...assignmentsTo(d, node.text)].filter((from): from is ts.Expression => !!from && from.kind !== ts.SyntaxKind.NullKeyword);
      for (const from of given.filter(tells)) printed(from, strict, seen, at);
      if (given.length > 0 && given.every(tells)) return;
    }
    if (d && ts.isParameter(d) && printsParameter(d)) return;
    if (strict || ERROR_NAME.test(node.text)) report(at);
  };

  const holdsConsole = (e: ts.Expression): boolean => {
    let root: ts.Expression = e;
    while (ts.isPropertyAccessExpression(root) || ts.isParenthesizedExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
    if (!ts.isIdentifier(root)) return namesConsole(root);
    if (root.text === "console") return true;
    const d = declarationOf(root);
    return Boolean(d && d.initializer && namesConsole(d.initializer));
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const bound = ts.isPropertyAccessExpression(callee) && callee.name.text === "call";
      const name = ts.isIdentifier(callee) ? callee.text : undefined;
      if (holdsConsole(bound ? callee.expression : callee)) node.arguments.slice(bound ? 1 : 0).forEach((a) => printed(a, false, new Set()));
      else if (name && printers.has(name)) { for (const i of printers.get(name)!) if (node.arguments[i]) printed(node.arguments[i]!, false, new Set()); }
      // Handed over bare: `promise.catch(console.error)`.
      else if (ts.isPropertyAccessExpression(callee) && /^(?:catch|then)$/.test(callee.name.text)) node.arguments.forEach((a) => { if (!isFunction(a) && namesConsole(a)) report(a); });
    }
    ts.forEachChild(node, visit);
  };
  do { grew = false; visit(sf); } while (grew);
  return [...findings.values()].sort((a, b) => a.line - b.line);
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name), rel = relative(SRC, path).split(sep).join("/");
    if (rel === "test") continue;
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.ts$/.test(name) && !/\.(?:d|test)\.ts$/.test(name)) out.push(rel);
  }
  return out;
}

describe("no server line on the console prints the text of an error", () => {
  const files = sources(SRC);
  const text = new Map(files.map((f) => [f, readFileSync(join(SRC, f), "utf8")] as const));
  const found = new Map(files.map((f) => [f, findRawErrorPrints(f, text.get(f)!)] as const));

  it("holds for every file of the server", () => {
    assert.ok(files.length >= 1000, `only ${files.length} files were read`);
    const lines = [...found].flatMap(([f, all]) => SCRIPTS.has(f) ? []
      : all.filter((one) => !REVIEWED[f]?.texts.includes(one.text)).map((one) => `${f}:${one.line} ${one.text}`));
    assert.deepEqual(lines, [], `\n${lines.join("\n")}\nPrint errorText(error) from lib/logger.ts, or use the logger.`);
  });

  it("exempts only command line scripts that still print one, and that no server file loads", () => {
    for (const [file, reason] of SCRIPTS) {
      assert.match(file, /^scripts\/[^/]+\.ts$/, file);
      assert.ok(reason.length > 40, `${file} needs a reason`);
      assert.ok(found.get(file)?.length, `${file} prints no error text any more, or is gone: take it off the list`);
    }
    const loaded = files.filter((f) => !f.startsWith("scripts/")).flatMap((f) =>
      [...text.get(f)!.matchAll(/(?:from|import)\s*\(?\s*["'](?:\.\.?\/)+scripts\/([^"'/]+?)(?:\.[jt]s)?["']/g)].map((m) => `${f} loads ${m[1]}`));
    assert.deepEqual(loaded, []);
  });

  it("keeps no reviewed exception that has gone", () => {
    for (const [file, { texts, why }] of Object.entries(REVIEWED)) {
      assert.ok(why.length > 40, `${file} needs a reason`);
      assert.deepEqual(texts.filter((one) => !found.get(file)?.some((f) => f.text === one)), [], file);
    }
  });
});

describe("the scan finds each way of printing an error, and passes the safe ones", () => {
  const inHandler = (line: string) => `async function run(sc: any, log: any) {
    const { data, error } = await sc.from("t").select("id");
    try { await sc.go(); } catch (caught: any) { ${line} }
  }`;
  const raw: Record<string, string> = {
    "an error object": `console.error("x failed", error);`,
    "a caught value of any name": `console.error("x failed", caught);`,
    "its message": `console.warn("x failed:", caught?.message);`,
    "its details": `console.log(error.details);`,
    "its hint": `console.info(\`x \${error.hint}\`);`,
    "its stack": `console.debug("x " + caught.stack);`,
    "String()": `console.error(String(caught));`,
    "a JSON line": `console.error(JSON.stringify({ event: "x", id: 1, error: caught instanceof Error ? caught.message : String(caught) }));`,
    "a field": `console.warn("x failed", { id: 1, err: caught });`,
    "a shorthand field": `console.warn("x failed", { error });`,
    "a cut message": `console.warn(caught.message.slice(0, 200));`,
    "a local variable": `const said = caught?.message ?? "none"; console.warn("x failed", said);`,
    "a variable filled later": `let said = null; said = caught.message; console.warn("x failed", said);`,
    "a variable that started with a text": `let said = ""; said = caught; console.warn("x failed", said);`,
    "a line built first": `const line = JSON.stringify({ event: "x", error: caught.message }); console.warn(line);`,
    "the console as a fallback": `(log?.error ?? console.error).call(log ?? console, { err: caught }, "x failed");`,
    "the console held in a variable": `const emit = log?.warn ?? console.warn; emit.call(log ?? console, { err: caught });`,
    "a rejection handed over": `sc.go().catch(console.error);`,
    "a rejection handler": `sc.go().catch((thrown: any) => console.error("x failed", thrown.message));`,
  };
  for (const [name, line] of Object.entries(raw)) {
    it(`reports ${name}`, () => assert.equal(findRawErrorPrints("x.ts", inHandler(line)).length > 0, true, line));
  }

  it("follows a helper of the same file, and a parameter that defaults to the console", () => {
    const helper = `function say(event: string, fields: any) { console.log(JSON.stringify({ event, ...fields })); }`;
    assert.equal(findRawErrorPrints("x.ts", `${helper} ${inHandler(`say("x", { error: caught.message });`)}`).length, 1);
    assert.equal(findRawErrorPrints("x.ts", `${helper} ${inHandler(`say("x", { error: errorText(caught) });`)}`).length, 0);
    const given = (value: string) => `async function go(sc: any, log = { warn: console.warn }) { try { await sc.go(); } catch (e: any) { log.warn("x failed", ${value}); } }`;
    assert.equal(findRawErrorPrints("x.ts", given("e.message")).length, 1);
    assert.equal(findRawErrorPrints("x.ts", given("errorText(e)")).length, 0);
  });

  it("passes a code, an id, a plain sentence, errorText() and the logger", () => {
    for (const line of [
      `console.error("x failed", errorText(caught));`,
      `console.error(JSON.stringify({ event: "x", id: data.id, code: caught.code, error: errorText(caught) }));`,
      `console.warn("x failed", { error: error ? errorText(error) : "nothing returned" });`,
      `let said = null; said = errorText(caught); console.warn("x failed", { error: said });`,
      `log.error({ err: caught }, "x failed");`,
      `console.log("done", data.length, { message: "all good" });`,
    ]) assert.deepEqual(findRawErrorPrints("x.ts", inHandler(line)), [], line);
  });
});

describe("errorText keeps what an operator needs and nothing a person wrote", () => {
  const refused = { code: "23505", message: 'duplicate key value violates unique constraint "posts_slug_key"', details: "Key (slug)=(private-note) already exists." };
  it("gives the code and the rule, also when the error was wrapped", () => {
    assert.equal(errorText(refused), "23505 posts_slug_key");
    assert.equal(errorText(new Error(`write failed: ${refused.details}`, { cause: refused })), "23505 posts_slug_key");
  });
  it("gives a provider's status, and never the text", () => {
    assert.equal(errorText(Object.assign(new Error("private-note"), { status: 429 })), "Error status 429");
    assert.equal(errorText(new Error("private-note")), "Error");
    assert.equal(errorText("private-note"), "Error");
    assert.equal(errorText(null), "no error");
  });
  it("says that a connection failed when there is no code, and nothing around those words", () => {
    assert.equal(errorText({ message: "TypeError: fetch failed", details: "private-note", code: "" }), "fetch failed");
    assert.equal(errorText(new Error("socket hang up")), "socket hang up");
    assert.equal(errorText(new Error("private-note: fetch failed")), "Error");
  });
});
