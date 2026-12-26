/**
 * Whoever sends a report is told that somebody will look at it. So every table of reports has a route for administrators
 * that reads it, and this file knows which.
 *
 * It goes red when
 *   - a table `reports` or `…_reports` is created, or written by the server or the app, and stands in none of the lists below;
 *   - a route that is named here does not read its table any more, or does not ask first whether an administrator is there;
 *   - a list says something that is not true any more.
 *
 * A new kind of report needs no table: `fileModerationReport` (routes/moderation.ts) files it where the moderators look,
 * and docs/admin/moderation-coverage.md says what else a kind needs. A table of its own needs a route of its own, and a
 * line in READ_BY_ADMINISTRATORS.
 *
 * Run: node --import tsx/esm --test src/test/reportTablesAreRead.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { extractTableAccess, listSourceFiles, listSqlFiles } from "../scripts/lib/tableAccessExtract.js";

const SRC = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(SRC, "../../..");
const APP = path.join(REPO, "travel-buddy-standalone");
/** Everything that runs. Scripts, tests and the generated types do not. */
const SERVER = ["routes", "services", "lib", "compass", "domain", "server"].map((dir) => path.join(SRC, dir));

interface Reader { file: string; route: `${"GET" | "POST"} ${string}`; /** The function with the query, where the route does not ask itself. */ through?: [file: string, name: string] }

/** The route where the administrators read what was reported. */
const READ_BY_ADMINISTRATORS: Readonly<Record<string, Reader>> = {
  moderation_reports: { file: "routes/admin.ts", route: "GET /admin/moderation/reports" },
  reports: { file: "routes/admin.ts", route: "GET /admin/reports" },
  discovery_place_reports: { file: "routes/admin.ts", route: "GET /admin/venues/reported", through: ["lib/reportedVenueQueue.ts", "readReportedVenueQueue"] },
  place_image_reports: { file: "routes/adminPlaceImages.ts", route: "GET /admin/place-images/reports" },
  place_mismatch_reports: { file: "routes/adminPlaceMismatch.ts", route: "GET /admin/place-mismatch-reports" },
  rent_buddy_support_reports: { file: "routes/rentABuddy.ts", route: "GET /rent-a-buddy/admin/support/reports" },
};

/** These are written, and an administrator reads something else instead, or nothing yet. Nothing may be added here. */
const OTHERWISE: Readonly<Record<string, string>> = {
  hidden_gem_reports: "a report raises hidden_gems.report_count, by which GET /admin/hidden-gems/reported lists the gems",
  event_reports: "the host reads them (GET /events/:id/safety-summary); the app files a report of an event in moderation_reports",
  trail_reports: "counted for the standing of a Trail (readOpenReportCounts)",
  hashtag_reports: "from before this file",
  rab_intro_contact_reports: "from before this file",
};

/** Neither the server nor the app writes these. */
const NOT_WRITTEN: Readonly<Record<string, string>> = {
  highlight_reports: "POST /highlights/:id/report files in moderation_reports",
  message_reports: "older reports about a message; POST /messages/:id/report files in reports",
  thread_reports: "older reports about a conversation; POST /threads/:id/report files in reports",
  rab_cash_reports: "no report about anybody: an amount of cash that a person of a booking states, written by a function of the database",
};

const isReportTable = (table: string): boolean => /(^|_)reports$/.test(table);

const parsed = (file: string): ts.SourceFile => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

/** `router.get("/path", …)` with everything in it, or a named function. */
function findNode(source: ts.SourceFile, matches: (node: ts.Node) => boolean): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => { if (!found && matches(node)) found = node; if (!found) ts.forEachChild(node, visit); };
  visit(source);
  return found;
}
const routeIn = (source: ts.SourceFile, route: string): ts.Node | undefined => {
  const [verb, at] = route.split(" ");
  return findNode(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === verb!.toLowerCase() && node.arguments[0] !== undefined && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === at);
};
const functionIn = (source: ts.SourceFile, name: string): ts.Node | undefined => findNode(source, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name);

/** The database's own tables, from every file that creates one. */
function createdTables(dirs: string[]): string[] {
  const made = listSqlFiles(dirs).flatMap((file) => [...readFileSync(file, "utf8").matchAll(/^\s*CREATE TABLE (?:IF NOT EXISTS )?(?:"?public"?\.)?"?(\w+)"?/gim)].map((m) => m[1]!));
  return [...new Set(made)];
}

interface Tree { src: string; repo: string; server: string[]; app: string[]; sql: string[] }
interface Lists { read: Readonly<Record<string, Reader>>; otherwise: Readonly<Record<string, string>>; notWritten: Readonly<Record<string, string>> }

/** Everything that is wrong, in words that say what to do. */
function wrong(tree: Tree, { read, otherwise, notWritten }: Lists): string[] {
  const out: string[] = [];
  const inServer = extractTableAccess(tree.server, tree.repo), inApp = extractTableAccess(tree.app, tree.repo);
  const writes = new Map<string, string>();
  for (const { writes: found } of [inServer, inApp]) for (const [table, [first]] of found) if (isReportTable(table) && !writes.has(table)) writes.set(table, `${first!.file}:${first!.line}`);

  const listed = [read, otherwise, notWritten].flatMap((list) => Object.keys(list));
  for (const table of [...new Set([...writes.keys(), ...createdTables(tree.sql).filter(isReportTable)])].sort()) {
    const times = listed.filter((name) => name === table).length;
    if (times > 1) out.push(`${table} stands in more than one list`);
    if (times === 0) out.push(`${table}${writes.has(table) ? ` is written at ${writes.get(table)}, and` : ":"} no administrator is known to read it. File the report with fileModerationReport, or give the table a route and name it in READ_BY_ADMINISTRATORS`);
  }

  const readsIn = (file: string, node: ts.Node, source: ts.SourceFile, table: string): number[] => {
    const lines = [node.getStart(source), node.getEnd()].map((at) => source.getLineAndCharacterOfPosition(at).line + 1);
    return (inServer.reads.get(table) ?? []).filter((r) => r.file === path.relative(tree.repo, path.join(tree.src, file)) && r.line >= lines[0]! && r.line <= lines[1]!).map((r) => r.line);
  };
  for (const [table, { file, route, through }] of Object.entries(read)) {
    const source = parsed(path.join(tree.src, file)), handler = routeIn(source, route);
    if (!handler) { out.push(`${table}: there is no ${route} in ${file}`); continue; }
    if (!/^[^]*?await requireAdmin\(req, res/.test(handler.getText(source))) out.push(`${table}: ${route} does not ask for an administrator`);
    if (!through) { if (readsIn(file, handler, source, table).length === 0) out.push(`${table}: ${route} does not read it`); continue; }
    const other = parsed(path.join(tree.src, through[0])), query = functionIn(other, through[1]);
    if (!query || readsIn(through[0], query, other, table).length === 0) out.push(`${table}: ${through[1]} in ${through[0]} does not read it`);
    if (!findNode(handler as ts.SourceFile, (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === through[1])) out.push(`${table}: ${route} does not call ${through[1]}`);
  }

  for (const table of Object.keys(otherwise)) if (!writes.has(table)) out.push(`${table} is not written any more: it belongs into NOT_WRITTEN`);
  for (const table of Object.keys(notWritten)) if (writes.has(table)) out.push(`${table} is written again, at ${writes.get(table)}`);
  // One of them that got its route belongs into the first list, where the route is held to it.
  const adminRoutes = tree.server.flatMap((dir) => listSourceFiles(dir)).filter((file) => Object.keys(otherwise).some((table) => inServer.reads.get(table)?.some((r) => path.join(tree.repo, r.file) === file)));
  for (const file of adminRoutes) {
    const source = parsed(file), rel = path.relative(tree.src, file);
    findNode(source, (node) => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0]) || !/^\/(.+\/)?admin\//.test(node.arguments[0].text)) return false;
      for (const table of Object.keys(otherwise)) if (readsIn(rel, node, source, table).length) out.push(`${table} is read by ${node.expression.name.text.toUpperCase()} ${node.arguments[0].text} now: name it in READ_BY_ADMINISTRATORS`);
      return false;
    });
  }
  return out;
}

const REAL: Tree = { src: SRC, repo: REPO, server: SERVER, app: [path.join(APP, "src"), path.join(APP, "app")], sql: [path.join(SRC, "migrations"), path.join(SRC, "..", "baseline"), path.join(SRC, "test", "db", "proposals")] };
const LISTS: Lists = { read: READ_BY_ADMINISTRATORS, otherwise: OTHERWISE, notWritten: NOT_WRITTEN };

describe("every table of reports is read by an administrator's route", () => {
  it("on this tree", () => {
    const written = [...extractTableAccess(SERVER, REPO).writes.keys()].filter(isReportTable), created = createdTables(REAL.sql).filter(isReportTable);
    assert.ok(written.length >= 11 && created.length >= 15, `the scan found too little to prove anything: ${written} and ${created}`);
    assert.deepEqual(wrong(REAL, LISTS), []);
  });

  it("the four kinds that have a page of their own are filed in moderation_reports, by the older route of a highlight as well", () => {
    const { writes } = extractTableAccess(SERVER, REPO);
    assert.ok(writes.get("moderation_reports")!.some((w) => w.file.endsWith("routes/moderation.ts")));
    const older = routeIn(parsed(path.join(SRC, "routes/highlights.ts")), "POST /highlights/:id/report")!;
    assert.match(older.getText(), /await fileModerationReport\(/);
    assert.doesNotMatch(older.getText(), /\.from\(/);
  });

  // ── That it can go red ──────────────────────────────────────────────────────
  const planted = (files: Record<string, string>, lists: Partial<Lists> = {}): string[] => {
    const repo = mkdtempSync(path.join(tmpdir(), "report-tables-"));
    try {
      const all: Record<string, string> = { "server/routes/admin.ts": ADMIN, "server/routes/reports.ts": FILED, "sql/0001.sql": "CREATE TABLE IF NOT EXISTS public.reports (id uuid);\n", ...files };
      for (const [name, text] of Object.entries(all)) { mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); writeFileSync(path.join(repo, name), text); }
      return wrong({ src: path.join(repo, "server"), repo, server: [path.join(repo, "server")], app: [path.join(repo, "app")], sql: [path.join(repo, "sql")] },
        { read: { reports: { file: "routes/admin.ts", route: "GET /admin/reports" } }, otherwise: {}, notWritten: {}, ...lists });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  };
  const ADMIN = `router.get("/admin/reports", async (req, res) => {\n  const admin = await requireAdmin(req, res);\n  if (!admin) return;\n  const { data } = await admin.sc.from("reports").select("id");\n  res.json(data);\n});\n`;
  const FILED = `router.post("/reports", async (req, res) => {\n  await sc.from("reports").insert({ id: 1 });\n});\n`;

  it("CONTROL: a small tree with one table and its route has nothing wrong", () => assert.deepEqual(planted({}), []));

  it("a table that a route, a library or the app writes and nobody reads", () => {
    for (const [file, at] of [["server/routes/echoes.ts", "server/routes/echoes.ts:2"], ["server/lib/echoes.ts", "server/lib/echoes.ts:2"], ["app/echoes.ts", "app/echoes.ts:2"]] as const) {
      const [only, ...more] = planted({ [file]: `export async function file(sc: any) {\n  await sc.from("echo_reports").upsert({ id: 1 });\n}\n` });
      assert.deepEqual(more, []);
      assert.ok(only!.startsWith(`echo_reports is written at ${at}, and no administrator is known to read it.`), only);
    }
  });

  it("a table that only the database knows, however it will be written", () => {
    assert.match(planted({ "sql/0002.sql": "create table public.\"echo_reports\" (id uuid);\n" }).join("\n"), /^echo_reports: no administrator is known to read it/);
  });

  it("a route that stopped reading, that asks nobody, or that is gone", () => {
    assert.deepEqual(planted({ "server/routes/admin.ts": ADMIN.replace('"reports"', '"posts"') }), ["reports: GET /admin/reports does not read it"]);
    assert.deepEqual(planted({ "server/routes/admin.ts": ADMIN.replace("await requireAdmin(req, res)", "{ sc }") }), ["reports: GET /admin/reports does not ask for an administrator"]);
    assert.deepEqual(planted({ "server/routes/admin.ts": ADMIN.replace("/admin/reports", "/admin/other") }), ["reports: there is no GET /admin/reports in routes/admin.ts"]);
  });

  it("a query in another function that the route does not call any more, or that asks for something else", () => {
    const through: Partial<Lists> = { read: { reports: { file: "routes/admin.ts", route: "GET /admin/reports", through: ["lib/queue.ts", "readQueue"] } } };
    const admin = ADMIN.replace('admin.sc.from("reports").select("id")', "readQueue(admin.sc)"), queue = `export async function readQueue(sc: any) {\n  return sc.from("reports").select("id");\n}\n`;
    assert.deepEqual(planted({ "server/routes/admin.ts": admin, "server/lib/queue.ts": queue }, through), []);
    assert.deepEqual(planted({ "server/routes/admin.ts": admin.replace("readQueue(", "readOther("), "server/lib/queue.ts": queue }, through), ["reports: GET /admin/reports does not call readQueue"]);
    assert.deepEqual(planted({ "server/routes/admin.ts": admin, "server/lib/queue.ts": queue.replace('"reports"', '"posts"') }, through), ["reports: readQueue in lib/queue.ts does not read it"]);
  });

  it("a list that is not true any more", () => {
    const echo = `router.post("/echo", async (req, res) => {\n  await sc.from("echo_reports").insert({ id: 1 });\n});\n`;
    assert.deepEqual(planted({}, { otherwise: { echo_reports: "" } }), ["echo_reports is not written any more: it belongs into NOT_WRITTEN"]);
    assert.deepEqual(planted({ "server/routes/echo.ts": echo }, { notWritten: { echo_reports: "" } }), ["echo_reports is written again, at server/routes/echo.ts:2"]);
    assert.deepEqual(planted({ "server/routes/echo.ts": echo }, { otherwise: { echo_reports: "" }, notWritten: { echo_reports: "" } }), ["echo_reports stands in more than one list", "echo_reports is written again, at server/routes/echo.ts:2"]);
    const read = `router.get("/admin/echo", async (req, res) => {\n  await sc.from("echo_reports").select("id");\n});\n`;
    assert.deepEqual(planted({ "server/routes/echo.ts": echo + read }, { otherwise: { echo_reports: "" } }), ["echo_reports is read by GET /admin/echo now: name it in READ_BY_ADMINISTRATORS"]);
  });
});
