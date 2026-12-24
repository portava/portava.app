/**
 * The refusals that are written inside the database.
 *
 * A command function (trip_kernel_execute and its like) answers `{ ok: false, reason, detail: '…' }`, and the routes hand
 * the detail on: a screen shows it when it has no words of its own for the reason. Only what is installed counts, so the
 * migrations are read in the order they are applied: a later CREATE FUNCTION takes the place of the earlier one, and a
 * block that rewrites the installed text (lib/transformedFunction.ts) adds to it.
 *
 * LIMITS. A detail that is a variable is followed to the texts assigned to it in the same function. One that is written in
 * a way this file cannot read to its end stops the check. SQLERRM is the database's own wording; it is not one of our
 * sentences and is left out. RAISE EXCEPTION never reaches anybody: its text
 * is a database failure, and those are answered in general words (lib/http.ts SANITIZED_CODES).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { VALUE, type FailureSentence } from "./failureSentences.js";
import { transformedFunctionName } from "./transformedFunction.js";

/**
 * Functions that only the team's tools and jobs call. Every other function that writes a detail counts as answering
 * people, so a new one has to be translated or named here.
 */
const FOR_THE_TEAM = new Set(["trail_admin_merge", "trail_admin_curate", "trail_review_decide", "discovery_admin_replay", "discovery_stop_measurements", "creator_ledger_append"]);

/** The migrations as they are applied: by name, then the declared moves and skips (ORDER_OVERRIDES.json explains them). */
function inOrder(folder: string): string[] {
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const { overrides } = JSON.parse(readFileSync(path.join(folder, "ORDER_OVERRIDES.json"), "utf8")) as { overrides: { skip?: string; move?: string; before?: string; after?: string }[] };
  for (const { skip, move, before, after } of overrides) {
    files.splice(files.indexOf((skip ?? move)!), 1);
    if (move) files.splice(before ? files.indexOf(before) : files.indexOf(after!) + 1, 0, move);
  }
  return files;
}

interface Part { file: string; line: number; text: string }

/** Every dollar-quoted body of a file, with the statement up to it. Comments and other quotes are stepped over. */
function bodiesOf(sql: string): { head: string; body: string; at: number }[] {
  const found: { head: string; body: string; at: number }[] = [];
  const skip = (from: number, end: string) => { const to = sql.indexOf(end, from); return to < 0 ? sql.length : to + end.length; };
  let head = "";
  for (let i = 0; i < sql.length;) {
    const rest = sql.slice(i, i + 2);
    if (rest === "--") { i = skip(i, "\n"); continue; }
    if (rest === "/*") { i = skip(i + 2, "*/"); continue; }
    if (sql[i] === "'") { i = skip(i + 1, "'"); continue; }
    const tag = sql[i] === "$" ? /^\$\w*\$/.exec(sql.slice(i, i + 64))?.[0] : undefined;
    if (tag) {
      const end = skip(i + tag.length, tag);
      found.push({ head, body: sql.slice(i + tag.length, end - tag.length), at: i + tag.length });
      i = end;
      continue;
    }
    head = sql[i] === ";" ? "" : head + sql[i];
    i += 1;
  }
  return found;
}

const CREATES = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:\w+\.)?"?(\w+)"?\s*\(/i;
const LITERAL = "'(?:[^'$]|'')*'";
/** `'detail', <expression>` up to the comma or bracket that ends it. A format() call is read as its first text. */
const DETAIL = new RegExp(`'detail'\\s*,\\s*(?:format\\s*\\(\\s*(${LITERAL})|((?:${LITERAL}|[\\w.]+(?:\\([^()]*(?:\\([^()]*\\))?[^()]*\\))?|::\\w+|->>?|\\s|\\|\\|)+)(?=([^]?)))`, "gi");

const unquoted = (literal: string) => literal.slice(1, -1).replaceAll("''", "'");
/** `'trip status ' || v_status || ' is unknown'` as "trip status {} is unknown". */
const spoken = (expression: string) => expression.split("||").map((piece) => (piece.trim().startsWith("'") ? unquoted(piece.trim().replace(/::\w+$/, "")) : VALUE)).join("");

function detailsIn({ file, line, text }: Part): { sentence: string; origin: string }[] {
  const found: { sentence: string; origin: string }[] = [];
  const add = (sentence: string, at: number) => found.push({ sentence: sentence.replace(/\s+/g, " ").trim(), origin: `migrations/${file}:${line + text.slice(0, at).split("\n").length - 1}` });
  for (const match of text.matchAll(DETAIL)) {
    const [, format, expression = "", next] = match;
    if (!format && !/^[,)$]?$/.test(next!)) throw new Error(`migrations/${file}:${line + text.slice(0, match.index).split("\n").length - 1}: this detail cannot be read to its end: ${expression.trim()} … Write it as a text, a variable, format() or texts joined with ||, or teach lib/sqlSentences.ts the new form.`);
    const variable = /^\s*([a-z]\w*)\s*$/i.exec(expression)?.[1];
    if (format) add(unquoted(format).replace(/%[sIL]/g, VALUE), match.index);
    else if (!variable) add(spoken(expression), match.index);
    else for (const set of text.matchAll(new RegExp(`\\b${variable}\\s*:=\\s*(${LITERAL})`, "g"))) add(unquoted(set[1]!), set.index);
  }
  return found;
}

/** The sentences of the installed functions, in the form lib/failureSentences.ts gives those of the routes. */
export function extractSqlSentences(folder: string): FailureSentence[] {
  const installed = new Map<string, Part[]>();
  for (const file of inOrder(folder)) {
    const sql = readFileSync(path.join(folder, file), "utf8");
    if (!/\bFUNCTION\b|pg_get_functiondef/i.test(sql)) continue;
    for (const { head, body, at } of bodiesOf(sql)) {
      const part: Part = { file, line: sql.slice(0, at).split("\n").length, text: body };
      const created = CREATES.exec(head)?.[1]?.toLowerCase();
      const rewritten = created ? null : transformedFunctionName(`${head.trim()} ${body}`);
      if (created) installed.set(created, [part]);
      else if (rewritten) installed.set(rewritten, [...(installed.get(rewritten) ?? []), part]);
    }
  }
  const all = new Map<string, FailureSentence>();
  for (const [name, parts] of installed) for (const { sentence, origin } of parts.flatMap(detailsIn)) {
    if (!/[A-Za-z]{2}\s|\s[A-Za-z]{2}/.test(sentence)) continue; // a code or a value, not a sentence
    const audience = FOR_THE_TEAM.has(name) ? "staff" : "person";
    const known = all.get(sentence);
    if (!known) all.set(sentence, { text: sentence, audience, origins: [origin] });
    else { known.origins.push(origin); if (audience === "person") known.audience = audience; }
  }
  return [...all.values()].map((one) => ({ ...one, origins: [...new Set(one.origins)] }));
}
