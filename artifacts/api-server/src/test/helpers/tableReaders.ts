/**
 * Every place in the server's code that can read a table, for the lists in circleReaders.test.ts and circleChatDoors.test.ts.
 *
 * The code is parsed, not searched with patterns, so a comment is not found and a cast, a constant or a line break does
 * not hide anything. What is found:
 *   reads   how many times `from(...)` gets the table's name, also through a cast or a constant that holds it.
 *   open    those that do not stand directly inside a call of the gate, by the function or the route they stand in. The
 *           second read of the same place is "name (2)", so that a gate moved from one read to another is seen.
 *   gates   how many calls of the gate there are; one may get a query that was built before.
 *   others  the name anywhere else: embedded in another table's select, in SQL, given to a helper, kept in a constant or
 *           a list.
 * A name that only says which table could not be read is not reported: see LABELS.
 *
 * databaseReaders finds the database functions and views that read a table, or call one that does, in the migrations.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const under = (dir: string) => readdirSync(join(SRC, dir), { recursive: true }) as string[];

/** The server's code by file, without tests, scripts and the generated types. */
export function serverCode(): Map<string, string> {
  // The proposals for account deletion name every table for the owner and read none.
  const files = under(".").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/^(test|scripts|lib\/deletion\/proposals)\//.test(f) && f !== "lib/database.types.ts");
  return new Map(files.map((f) => [f, readFileSync(join(SRC, f), "utf8")]));
}

/** Who gets the name of a table only to say which one could not be read. */
const LABELS = new Set(["Error", "EventAccessUnavailableError", "DiscoverySearchReadError", "refuseUnreadableAccess", "refuseUnreadable", "failed", "denyUnreadable", "noteContextFailure"]);

export interface Found { reads: number; gates: number; open: string[]; others: string[] }

/** Without the casts, brackets and marks that do not change what it is. */
function bare(node: ts.Node): ts.Node {
  while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}
function around(node: ts.Node): ts.Node {
  let up = node.parent;
  while (ts.isAsExpression(up) || ts.isParenthesizedExpression(up) || ts.isNonNullExpression(up) || ts.isTypeAssertionExpression(up) || ts.isSatisfiesExpression(up)) up = up.parent;
  return up;
}
const calledName = (call: ts.CallExpression | ts.NewExpression): string => {
  const f = bare(call.expression);
  return ts.isIdentifier(f) ? f.text : ts.isPropertyAccessExpression(f) ? f.name.text : "";
};
const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail =>
  ts.isStringLiteralLike(n) || n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle || n.kind === ts.SyntaxKind.TemplateTail;

const ROUTE = /^(?:get|post|put|patch|delete|use|all)$/;
/** The function a statement stands in, or the route: "GET /threads/:id". */
function placeOf(node: ts.Node): string {
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    const up = n.parent;
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isFunctionExpression(n)) && n.name) return n.name.getText();
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) && up.initializer === n) return up.name.getText();
    if (ts.isCallExpression(up) && ts.isPropertyAccessExpression(up.expression) && ROUTE.test(up.expression.name.text) && up.arguments[0] && up.arguments[0] !== n && up.arguments.includes(n as ts.Expression)) {
      const path = up.arguments[0];
      return `${up.expression.name.text.toUpperCase()} ${ts.isStringLiteralLike(path) ? path.text : path.getText()}`;
    }
  }
  return "the file";
}

/** The second one of the same name is "name (2)". */
const numbering = () => { const seen = new Map<string, number>(); return (name: string) => { const n = (seen.get(name) ?? 0) + 1; seen.set(name, n); return n === 1 ? name : `${name} (${n})`; }; };

/** Whether `from(...)`, with everything chained to it, is an argument of the gate. */
function directlyIn(call: ts.Node, gate: string): boolean {
  let n = call;
  for (;;) {
    const up = around(n);
    let self = n;
    while (self.parent !== up) self = self.parent;
    if (ts.isPropertyAccessExpression(up) && up.expression === self) { n = up; continue; }
    if (ts.isCallExpression(up) && up.expression === self) { n = up; continue; }
    return ts.isCallExpression(up) && calledName(up) === gate;
  }
}

/** The names of the constants that hold the table's name, in all files. */
export function constantsFor(table: string, code: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const text of code) for (const m of text.matchAll(new RegExp(`\\b(\\w+)\\s*(?::\\s*[\\w<>"' |]+)?=\\s*["'\`]${table}["'\`]`, "g"))) names.add(m[1]!);
  return names;
}

/** Those constants, and the other names that an import of this file gives them: `import { SEATS as S }`. */
function withRenamedImports(file: ts.SourceFile, constants: ReadonlySet<string>): Set<string> {
  const names = new Set(constants);
  for (const s of file.statements) {
    const bindings = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : undefined;
    if (bindings && ts.isNamedImports(bindings)) for (const e of bindings.elements) if (e.propertyName && constants.has(e.propertyName.text)) names.add(e.name.text);
  }
  return names;
}

export function readersIn(code: string, table: string, gate: string, known: ReadonlySet<string> = new Set()): Found {
  const found: Found = { reads: 0, gates: 0, open: [], others: [] };
  const names = [table, ...known];
  if (!names.some((name) => code.includes(name))) return found;
  const numbered = numbering();
  const file = ts.createSourceFile("a.ts", code, ts.ScriptTarget.Latest, true), constants = withRenamedImports(file, known);
  // An embed is asked for by the table's name or by the name of one of its foreign keys. After "!" that name is only a hint.
  const embedded = new RegExp(`(?<!!)\\b${table}(?:_\\w+_fkey)?\\s*(?:![\\w!]*)?\\s*\\(|\\b(?:from|join|into|update)\\s+(?:"?public"?\\.)?"?${table}\\b`, "gi");
  const isLabel = (node: ts.Node): boolean => {
    let up = around(node);
    while (ts.isTemplateSpan(up) || ts.isTemplateExpression(up) || ts.isBinaryExpression(up)) up = around(up);
    return (ts.isCallExpression(up) || ts.isNewExpression(up)) && LABELS.has(calledName(up));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calledName(node) === gate) found.gates += 1;
    if (isText(node) || (ts.isIdentifier(node) && constants.has(node.text))) {
      const whole = ts.isIdentifier(node) || node.text === table, up = around(node);
      const isName = ts.isIdentifier(node) && (ts.isVariableDeclaration(node.parent) || ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent)) && (node.parent as ts.VariableDeclaration).initializer !== node;
      if (isName) { /* what it holds is looked at where the text stands and where it is used */ }
      else if (whole && ts.isCallExpression(up) && calledName(up) === "from") {
        const place = numbered(placeOf(node));
        found.reads += 1;
        if (!directlyIn(up, gate)) found.open.push(place);
      }
      else if (isLabel(node)) { /* it says which table could not be read */ }
      else if (whole) found.others.push(placeOf(node));
      else if (isText(node)) for (const _ of node.text.matchAll(embedded)) found.others.push(placeOf(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** All readers in the server's code, by file. */
export function readers(code: Map<string, string>, table: string, gate: string): Record<string, Found> {
  const constants = constantsFor(table, code.values()), all: Record<string, Found> = {};
  for (const [file, text] of code) {
    const found = readersIn(text, table, gate, constants);
    if (found.reads + found.others.length > 0) all[file] = found;
  }
  return all;
}

/** For a comparison with a list: how many reads and gates a file has, and which reads stand open; and where the table is only named. */
export const readsOf = (found: Record<string, Found>): Record<string, Array<number | string>> =>
  Object.fromEntries(Object.entries(found).filter(([, f]) => f.reads > 0).map(([file, f]) => [file, [f.reads, f.gates, ...f.open]]));
export const namesOf = (found: Record<string, Found>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(found).filter(([, f]) => f.others.length > 0).map(([file, f]) => [file, f.others]));

/**
 * The functions and views in this SQL that name the table, or name one of those. Every version that ever was counts.
 * `known` are functions that read it and are older than the migrations, so that their text is not in them.
 */
export function databaseReaders(sql: Iterable<string>, table: string, known: Iterable<string> = []): Set<string> {
  const bodies: Array<[name: string, words: Set<string>]> = [];
  for (const text of sql) {
    const plain = text.replace(/--.*$/gm, "");
    for (const m of plain.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:"?\w+"?\.)?"?(\w+)"?\s*\(/gi)) {
      const rest = plain.slice(m.index), open = /\bas\s+(\$\w*\$|')/i.exec(rest);
      if (!open) continue;
      const from = open.index + open[0].length, to = rest.indexOf(open[1]!, from);
      bodies.push([m[1]!, new Set(rest.slice(from, to < 0 ? undefined : to).match(/\w+/g))]);
    }
    for (const m of plain.matchAll(/create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?(?:"?\w+"?\.)?"?(\w+)"?([^;]*);/gi)) bodies.push([m[1]!, new Set(m[2]!.match(/\w+/g))]);
  }
  const names = new Set<string>(known);
  for (let more = true; more;) {
    more = false;
    for (const [name, words] of bodies) if (!names.has(name) && (words.has(table) || [...names].some((n) => words.has(n)))) { names.add(name); more = true; }
  }
  return names;
}

/** The migrations, as text. */
export const migrations = (): string[] => under("migrations").filter((f) => f.endsWith(".sql")).map((f) => readFileSync(join(SRC, "migrations", f), "utf8"));

/** Where the server's code names one of these database functions or views, as a whole text: `rpc(...)`, `from(...)` or a constant. Each time by its place: "name in GET /x". */
export function databaseReadersUsed(code: Map<string, string>, names: ReadonlySet<string>): Record<string, string[]> {
  const all: Record<string, string[]> = {};
  for (const [file, text] of code) {
    const there = new Set(text.match(/\w+/g)?.filter((word) => names.has(word)));
    if (there.size === 0) continue;
    const used: string[] = [], numbered = numbering();
    const visit = (node: ts.Node): void => { if (ts.isStringLiteralLike(node) && names.has(node.text)) used.push(numbered(`${node.text} in ${placeOf(node)}`)); ts.forEachChild(node, visit); };
    visit(ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true));
    if (used.length > 0) all[file] = used.sort();
  }
  return all;
}
