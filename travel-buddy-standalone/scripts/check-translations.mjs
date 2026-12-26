#!/usr/bin/env node
/**
 * check:translations — the app's own words come from the language files, in every language.
 *
 *   node scripts/check-translations.mjs              fails on what is described below
 *   node scripts/check-translations.mjs --list app/  names every text still written into the code under a path
 *   node scripts/check-translations.mjs --update     records a LOWER number of such texts after a cleanup
 *
 * It fails when
 *   1. a file has more English texts written into it than UNTRANSLATED_TEXTS_BASELINE.json allows (0 for a new
 *      file), or fewer: the list only shrinks, so a cleanup is recorded in the same change;
 *   2. a text of the English language file is missing in another language, or a translation is empty, has other
 *      {placeholders}, lacks a plural form of its language, or belongs to no English text;
 *   3. a text is in the language files but nothing in the app uses it.
 *
 * It does not judge whether a translation is good. Languages nobody has checked yet are marked `review: 'machine'`
 * in src/i18n/locales.ts and Settings says so.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { findAppTexts } from './lib/find-app-texts.mjs';

/** Code whose English is not for the people who use the app. Each path needs its reason. */
export const NOT_FOR_TRANSLATION = [
  [/^app\/admin\/|^app\/\(rent-a-buddy\)\/admin\/|^src\/(components|screens)\/admin\//, 'screens for staff, who work in English'],
  [/^src\/services\/(admin\w*|appealsAdmin|trailReviewsAdmin|reportedContentRemoval|reportedReviewRemoval)\.ts$/, 'behind the screens for staff'],
  [/^src\/navigation\/portavaRoutes\.ts$/, 'a list of routes for developers'],
  [/^src\/platform\/input-assistance\/(examples\/|contexts\/fieldInventory\.ts$)/, 'examples and an inventory for developers'],
  [/^src\/features\/(wall\/certification|map\/perf)\//, 'test pictures and measurements'],
  [/^src\/lib\/(city|country)Centroids\.ts$/, 'lookup tables by stored name'],
  [/^src\/platform\/input-assistance\/data\//, 'values as they are stored; codeText() and countryName() show them'],
  [/^src\/lib\/(deploymentConsistency|buildDiagnostics|crashReporter|sentry|jsOnlySentry|serviceErrorLog)\.ts$|^src\/lib\/e2ee\//, 'messages for developers and crash reports'],
];
/** Language files whose texts are found by a value from the server, not by a key in the code. */
const LOOKED_UP_BY_VALUE = new Set(['codes', 'countries']);
/** The files of src/i18n that use texts of their own: "5 min ago", "Tomorrow", "Min age: enter a number such as 20." */
const HELPERS = new Set(['src/i18n/format.ts', 'src/i18n/typedNumbers.ts']);
const ROOTS = ['app', 'src', 'components'];
const PLURAL_FORMS = { en: ['one', 'other'], vi: ['other'], ar: ['zero', 'one', 'two', 'few', 'many', 'other'], ko: ['other'], zh: ['other'], es: ['one', 'other'], pt: ['one', 'other'], fr: ['one', 'other'], ja: ['other'], th: ['other'] };

const SKIPPED_DIRS = new Set(['__tests__', '__mocks__', '__fixtures__', 'node_modules']);
function sourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) walk(path); }
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) && (!path.startsWith('src/i18n/') || HELPERS.has(path))) out.push(path);
    }
  };
  ROOTS.filter((dir) => existsSync(join(root, dir))).forEach(walk);
  return out.sort();
}
const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** { namespace: { key: string | { form: string } } }, read as data: a language file holds nothing but plain texts. */
export function readCatalog(root, locale) {
  const dir = join(root, 'src/i18n/catalogs', locale);
  const problems = []; const catalog = {};
  const value = (node, where) => {
    while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isBinaryExpression(node)) return value(node.left, where) + value(node.right, where);
    if (!ts.isObjectLiteralExpression(node)) { problems.push(`${where}: not a plain text`); return ''; }
    const out = {};
    for (const property of node.properties) {
      const key = property.name?.text;
      if (key === undefined || !ts.isPropertyAssignment(property)) { problems.push(`${where}: not a plain entry`); continue; }
      if (key in out) problems.push(`${where}.${key} is written twice`);
      out[key] = value(property.initializer, `${where}.${key}`);
    }
    return out;
  };
  const index = readFileSync(join(dir, 'index.ts'), 'utf8');
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts') && name !== 'index.ts')) {
    const ns = file.slice(0, -3);
    const source = parse(file, readFileSync(join(dir, file), 'utf8'));
    const declaration = source.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]).find((d) => d.name.text === ns);
    if (!declaration) { problems.push(`${locale}/${file} exports no \`${ns}\``); continue; }
    if (!new RegExp(`from '\\./${ns}\\.ts'`).test(index)) problems.push(`${locale}/index.ts does not include ${ns}`);
    catalog[ns] = value(declaration.initializer, `${locale} ${ns}`);
  }
  return { catalog, problems };
}

const placeholders = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Everything wrong with one language, compared with English. */
export function compareCatalogs(english, translated, locale) {
  const problems = [];
  const forms = PLURAL_FORMS[locale];
  if (!forms) return [`${locale}: add its plural forms to PLURAL_FORMS`];
  for (const [ns, texts] of Object.entries(english)) {
    for (const [key, source] of Object.entries(texts)) {
      const where = `${locale} ${ns}.${key}`;
      const target = translated[ns]?.[key];
      if (target === undefined) { problems.push(`${where} is missing: ${JSON.stringify(typeof source === 'string' ? source : source.other)}`); continue; }
      const plural = typeof source !== 'string';
      if (plural !== (typeof target !== 'string')) { problems.push(`${where}: English ${plural ? 'has' : 'has no'} plural forms, the translation ${plural ? 'has none' : 'has'}`); continue; }
      const wanted = placeholders(plural ? Object.values(source).join(' ') : source);
      if (!plural) {
        if (!target.trim()) problems.push(`${where} is empty`);
        else if (!same(placeholders(target), wanted)) problems.push(`${where} needs the placeholders [${wanted}], has [${placeholders(target)}]`);
        continue;
      }
      const lacking = forms.filter((form) => !target[form]?.trim());
      if (lacking.length) problems.push(`${where} lacks the plural form ${lacking.join(', ')}`);
      const others = wanted.filter((name) => name !== 'count');
      for (const [form, text] of Object.entries(target)) {
        if (!forms.includes(form)) problems.push(`${where}: ${locale} has no plural form "${form}"`);
        // "one photo" may leave the number out; every other value has to be there.
        else if (!same(placeholders(text).filter((name) => name !== 'count'), others) || placeholders(text).some((name) => !wanted.includes(name) && name !== 'count')) problems.push(`${where} (${form}) needs the placeholders [${wanted}], has [${placeholders(text)}]`);
      }
    }
  }
  for (const [ns, texts] of Object.entries(translated)) for (const key of Object.keys(texts)) {
    if (english[ns]?.[key] === undefined) problems.push(`${locale} ${ns}.${key} translates a text English does not have`);
  }
  return problems;
}

/** English written into the code, and the keys the code uses. `under` limits it to files whose path begins so. */
export function readApp(root, under = '') {
  const texts = {}; const used = new Set();
  for (const path of sourceFiles(root).filter((file) => file.startsWith(under))) {
    const content = readFileSync(join(root, path), 'utf8');
    for (const [, key] of content.matchAll(/['"`]([a-zA-Z]+\.[a-zA-Z\d]+)['"`]/g)) used.add(key);
    if (NOT_FOR_TRANSLATION.some(([where]) => where.test(path))) continue;
    const found = findAppTexts(parse(path, content));
    if (found.length) texts[path] = found.map(({ line, text, why }) => ({ line, text, why }));
  }
  return { texts, used };
}

const BASELINE = 'scripts/UNTRANSLATED_TEXTS_BASELINE.json';
const readBaseline = (root) => (existsSync(join(root, BASELINE)) ? JSON.parse(readFileSync(join(root, BASELINE), 'utf8')).files : {});

export function check(root) {
  const { texts, used } = readApp(root);
  const { catalog: english, problems } = readCatalog(root, 'en');
  const baseline = readBaseline(root);
  for (const path of [...new Set([...Object.keys(texts), ...Object.keys(baseline)])].sort()) {
    const now = texts[path]?.length ?? 0; const allowed = baseline[path] ?? 0;
    if (now > allowed) problems.push(`${path}: ${now} English text(s) written into the code, ${allowed} allowed. Move the new one to src/i18n/catalogs and use tr():\n${texts[path].map((t) => `      line ${t.line}  ${JSON.stringify(t.text)}`).slice(0, 12).join('\n')}`);
    else if (now < allowed) problems.push(`${path}: ${now} left of ${allowed}. Record it: node scripts/check-translations.mjs --update`);
  }
  const locales = readdirSync(join(root, 'src/i18n/catalogs')).filter((name) => name !== 'en');
  for (const locale of locales) {
    const { catalog, problems: broken } = readCatalog(root, locale);
    problems.push(...broken, ...compareCatalogs(english, catalog, locale));
  }
  for (const [ns, entries] of Object.entries(english)) for (const key of Object.keys(entries)) {
    if (!LOOKED_UP_BY_VALUE.has(ns) && !used.has(`${ns}.${key}`)) problems.push(`en ${ns}.${key} is used nowhere: remove it from every language`);
  }
  const count = Object.values(texts).reduce((sum, list) => sum + list.length, 0);
  return { problems, count, messages: Object.values(english).reduce((sum, entries) => sum + Object.keys(entries).length, 0), locales };
}

function update(root) {
  const { texts } = readApp(root);
  const before = existsSync(join(root, BASELINE)) ? readBaseline(root) : null;
  const files = Object.fromEntries(Object.entries(texts).map(([path, list]) => [path, list.length]));
  const grown = before && Object.keys(files).filter((path) => files[path] > (before[path] ?? 0));
  if (grown?.length) throw new Error(`The list only shrinks. More texts than before in:\n  ${grown.join('\n  ')}`);
  writeFileSync(join(root, BASELINE), `${JSON.stringify({ '//': 'English texts still written into the code, per file. Only shrinks: node scripts/check-translations.mjs --update', files }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const [mode, path = ''] = process.argv.slice(2);
  if (mode === '--list') {
    for (const [file, list] of Object.entries(readApp(root, path).texts)) for (const t of list) console.log(`${file}:${t.line}  [${t.why}]  ${JSON.stringify(t.text)}`);
  } else {
    if (mode === '--update') update(root);
    const { problems, count, messages, locales } = check(root);
    if (problems.length) { console.error(`check:translations: ${problems.length} problem(s)\n`); console.error(problems.slice(0, 200).map((p) => `  - ${p}`).join('\n')); process.exit(1); }
    console.log(`check:translations: ${messages} texts in English and ${locales.join(', ')}; ${count} still written into the code.`);
  }
}
