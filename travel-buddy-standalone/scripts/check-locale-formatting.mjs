#!/usr/bin/env node
/**
 * check:locale-formatting — dates, times, numbers and money are written by src/i18n/format.ts, never by the screen.
 *
 *   node scripts/check-locale-formatting.mjs            fails on what is described below
 *   node scripts/check-locale-formatting.mjs --update   records a LOWER number after a cleanup
 *
 * A screen that writes them itself shows "3:30 PM" on a phone with a 24-hour clock, American dates in Vietnam, digits
 * nobody expects in Egypt, and "5m ago" in every language. It fails on
 *   1. toLocaleDateString, toLocaleTimeString and toLocaleString, and on Intl.DateTimeFormat and Intl.NumberFormat.
 *      `Intl.DateTimeFormat().resolvedOptions()` is fine: it only asks the phone for its time zone;
 *   2. the parts of Intl that the phone's JavaScript engine does not have, such as Intl.PluralRules: they work in the
 *      tests and end the app on a phone;
 *   3. a list of month or weekday names, and AM or PM chosen by hand;
 *   4. a dollar sign in front of a number, and a number with "m", "min", "h", "d" or "km" behind it.
 *
 * A calculation is something else: a time zone's clock read back as numbers, a key, a value for the server. It says so
 * on its line or on the line before:   // locale-format-ok: <why nobody reads this>
 * Without a reason the comment does not count, and one that exempts nothing has to go.
 *
 * LOCALE_FORMATTING_BASELINE.json names the files that are not done yet, with their number. It only shrinks.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOTS = ['app', 'src', 'components'];
/** The helper itself, and pictures and measurements for developers. */
const NOT_CHECKED = /^src\/(i18n|features\/(wall\/certification|map\/perf))\//;
const SKIPPED_DIRS = new Set(['__tests__', '__mocks__', '__fixtures__', 'node_modules']);
const BASELINE = 'scripts/LOCALE_FORMATTING_BASELINE.json';

const DIRECT = new Set(['toLocaleDateString', 'toLocaleTimeString', 'toLocaleString']);
const NOT_ON_PHONES = new Set(['PluralRules', 'RelativeTimeFormat', 'ListFormat', 'DurationFormat', 'Segmenter', 'DisplayNames', 'Locale']);
const NAMES = [['Jan', 'Feb', 'Mar'], ['January', 'February', 'March'], ['Mon', 'Tue', 'Wed'], ['Monday', 'Tuesday', 'Wednesday'], ['Mo', 'Tu', 'We']];
const UNIT = /^ ?(m|min|mins|h|hr|hrs|d|w|km)(?![\p{L}\p{N}_/-])/u;
const EXEMPTION = /\/\/\s*locale-format-ok\b:?\s*(.*?)\s*$/;

const strings = (node, out = new Set()) => {
  if (ts.isStringLiteralLike(node)) out.add(node.text);
  else ts.forEachChild(node, (child) => { strings(child, out); });
  return out;
};
const isIntl = (node) => ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Intl';
/** Does this expression stand for a number, as far as its look says? A name, a sum or a call may; a text does not. */
const mayBeNumber = (node) => !ts.isStringLiteralLike(node) && !ts.isTemplateExpression(node) && !(ts.isConditionalExpression(node) && [node.whenTrue, node.whenFalse].some((side) => ts.isStringLiteralLike(side) || ts.isTemplateExpression(side)));

/** [{ line, what }] for one file. */
export function findDirectFormatting(path, content) {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const add = (node, what) => found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, what });
  const unitAfter = (number, text, node) => {
    const unit = mayBeNumber(number) && UNIT.exec(text)?.[1];
    if (unit) add(node, `a number with "${unit}" behind it: formatSpan(), formatAgo(), formatDistance()`);
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && DIRECT.has(node.expression.name.text)) {
      add(node.expression.name, `${node.expression.name.text}(): formatDate(), formatTime(), formatNumber()`);
    }
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && isIntl(node.expression)) {
      const name = node.expression.name.text;
      const asksOnly = !node.arguments?.length && ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'resolvedOptions';
      if (NOT_ON_PHONES.has(name)) add(node, `Intl.${name} does not exist on phones`);
      else if ((name === 'DateTimeFormat' || name === 'NumberFormat') && !asksOnly) add(node, `Intl.${name}: formatDate(), formatTime(), formatNumber(), formatMoney()`);
    }
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
      const texts = strings(node);
      if (NAMES.some((three) => three.every((name) => texts.has(name)))) {
        add(node, 'a list of month or weekday names: monthName(), weekdayName(), weekdayOrder()');
        return; // not once more for the lists inside it
      }
    }
    if (ts.isConditionalExpression(node)) {
      const sides = [node.whenTrue, node.whenFalse].map((side) => (ts.isStringLiteralLike(side) ? side.text.trim().toLowerCase() : ''));
      if (sides.sort().join() === 'am,pm') add(node, 'AM or PM chosen by hand: formatTime(), formatHour()');
    }
    if (ts.isTemplateExpression(node)) {
      let before = node.head.text;
      for (const span of node.templateSpans) {
        if (before.endsWith('$') && mayBeNumber(span.expression)) add(span, 'a dollar sign in front of a number: formatUsd()');
        unitAfter(span.expression, span.literal.text, span);
        before = span.literal.text;
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      if (ts.isStringLiteralLike(node.left) && node.left.text.endsWith('$')) add(node, 'a dollar sign in front of a number: formatUsd()');
      if (ts.isStringLiteralLike(node.right)) unitAfter(node.left, node.right.text, node.right);
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      node.children.forEach((child, i) => {
        const next = node.children[i + 1];
        if (ts.isJsxText(child) && /\$$/.test(child.text) && next && ts.isJsxExpression(next)) add(next, 'a dollar sign in front of a number: formatUsd()');
        if (ts.isJsxExpression(child) && child.expression && next && ts.isJsxText(next)) unitAfter(child.expression, next.text, child);
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What is wrong in one file after its exemptions: { findings, problems }. */
export function readFile(path, content) {
  const lines = content.split('\n'); const used = new Set(); const problems = [];
  const reasonAt = (line) => EXEMPTION.exec(lines[line - 1] ?? '')?.[1];
  const findings = findDirectFormatting(path, content).filter(({ line }) => {
    // Its own line, or the line before when that holds nothing else.
    const at = reasonAt(line) !== undefined ? line : /^\s*\/\//.test(lines[line - 2] ?? '') && reasonAt(line - 1) !== undefined ? line - 1 : 0;
    if (!at) return true;
    used.add(at);
    return reasonAt(at).length < 12;
  });
  lines.forEach((_, i) => {
    if (reasonAt(i + 1) === undefined) return;
    if (!used.has(i + 1)) problems.push(`${path}:${i + 1}: this "locale-format-ok" exempts nothing. Remove it.`);
    else if (reasonAt(i + 1).length < 12) problems.push(`${path}:${i + 1}: "locale-format-ok" needs a reason: why does nobody read this?`);
  });
  return { findings, problems };
}

/** Code that a person's screen is made of. */
const isChecked = (path) => /\.tsx?$/.test(path) && !/\.test\.|\.d\.ts$/.test(path) && !NOT_CHECKED.test(path) && !path.split('/').some((dir) => SKIPPED_DIRS.has(dir));

/** Every problem of these files ({ path: content }) beside the list of what is not done yet, and what that list should say now. */
export function judge(files, baseline) {
  const problems = []; const counts = {};
  for (const path of Object.keys(files).filter(isChecked).sort()) {
    const { findings, problems: comments } = readFile(path, files[path]);
    problems.push(...comments);
    const allowed = baseline[path] ?? 0;
    if (findings.length) counts[path] = findings.length;
    if (findings.length > allowed) {
      problems.push(`${path}: ${findings.length} written by hand, ${allowed} allowed. Use src/i18n/index.ts:\n${findings.map((f) => `      line ${f.line}  ${f.what}`).slice(0, 12).join('\n')}`);
    } else if (findings.length < allowed) problems.push(`${path}: ${findings.length} left of ${allowed}. Record it: node scripts/check-locale-formatting.mjs --update`);
  }
  for (const path of Object.keys(baseline)) if (!(path in files)) problems.push(`${path} is in ${BASELINE} and no longer exists. Record it: node scripts/check-locale-formatting.mjs --update`);
  return { problems, counts };
}

/** What stops new numbers from being recorded: the list only shrinks. */
export const grown = (baseline, counts) => Object.entries(counts).filter(([path, count]) => count > (baseline[path] ?? 0))
  .map(([path, count]) => `${path}: ${count} written by hand, ${baseline[path] ?? 0} allowed. The list only shrinks.`);

function readApp(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) walk(path); }
      else if (isChecked(path)) files[path] = readFileSync(join(root, path), 'utf8');
    }
  };
  ROOTS.filter((dir) => existsSync(join(root, dir))).forEach(walk);
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const baseline = JSON.parse(readFileSync(join(root, BASELINE), 'utf8')).files;
  const update = process.argv.includes('--update');
  const now = judge(readApp(root), baseline);
  const problems = update ? grown(baseline, now.counts) : now.problems;
  if (problems.length) {
    console.error(`check:locale-formatting — ${problems.length} problem(s)\n\n${problems.map((p) => `  ✗ ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  if (update) writeFileSync(join(root, BASELINE), `${JSON.stringify({ files: now.counts }, null, 2)}\n`);
  console.log(update ? `Recorded in ${BASELINE}.` : 'check:locale-formatting — dates, times, numbers and money go through src/i18n/format.ts.');
}
