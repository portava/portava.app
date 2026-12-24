#!/usr/bin/env node
/**
 * check:rtl-layout — every screen mirrors in a language that runs right to left.
 *
 *   node scripts/check-rtl-layout.mjs            fails on what is described below
 *   node scripts/check-rtl-layout.mjs --update   records a LOWER number after a cleanup
 *
 * It fails when a file has more of these than RTL_LAYOUT_BASELINE.json allows (0 for a new file), or fewer (the list
 * only shrinks, so a cleanup is recorded in the same change):
 *   side      a style that names a side: left, marginRight, borderLeftWidth, borderTopLeftRadius ... Write start and
 *             end. A phone would swap the two by itself, the web build would not. The same value on both sides is fine.
 *   icon      a direction icon taken from lucide-react-native, or written as an Ionicons name. It would point the wrong
 *             way: import it from src/components/icons/directional.tsx.
 *   scroll    arithmetic on contentOffset.x. Right to left it counts from the wrong end, and differently on the web:
 *             use scrolledFromStart() (src/i18n/direction.ts).
 *
 * Some places must not mirror: a sticker on a photo, a video's scrubber, a turn on a route. Say why next to it, in the
 * style object, on its line or on the line above:   // rtl-ok: on the photo
 * and put the measured box in an ltrBox() (src/i18n/direction.ts), or a phone will count its `left` from the right.
 *
 * It does not see: sideways movement (translateX, a gesture's dx), rotation, or whether an ltrBox is where it has to be.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

/** Each side with its logical name. */
export const LOGICAL = {
  left: 'start', right: 'end',
  marginLeft: 'marginStart', marginRight: 'marginEnd', paddingLeft: 'paddingStart', paddingRight: 'paddingEnd',
  borderLeftWidth: 'borderStartWidth', borderRightWidth: 'borderEndWidth',
  borderLeftColor: 'borderStartColor', borderRightColor: 'borderEndColor',
  borderTopLeftRadius: 'borderTopStartRadius', borderTopRightRadius: 'borderTopEndRadius',
  borderBottomLeftRadius: 'borderBottomStartRadius', borderBottomRightRadius: 'borderBottomEndRadius',
};
const otherSide = (name) => name.replace(/left|right|Left|Right/, (side) => ({ left: 'right', right: 'left', Left: 'Right', Right: 'Left' })[side]);
const IONICONS = /^(arrow|chevron|caret)-(back|forward)/;
const ICONS_FILE = 'src/components/icons/directional.tsx';
const SCROLL_FILE = 'src/i18n/direction.ts';
const BASELINE = 'scripts/RTL_LAYOUT_BASELINE.json';
const ROOTS = ['app', 'src', 'components'];
const KINDS = ['side', 'icon', 'scroll'];
const REASON = /rtl-ok:[ \t]*[^\s*/]/;

const SKIPPED_DIRS = new Set(['__tests__', '__mocks__', '__fixtures__', 'node_modules']);
export function sourceFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) walk(path); }
      else if (/\.[jt]sx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name)) out.push(path);
    }
  };
  ROOTS.filter((dir) => existsSync(join(root, dir))).forEach(walk);
  return out.sort();
}
export const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
const visit = (node, fn) => { fn(node); node.forEachChild((child) => visit(child, fn)); };
const nameOf = (property) => (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : '');

/** 'animated' in useAnimatedStyle(), 'style' in another style, null in any other object: `hitSlop`, a record, a style that is itself called "left". */
function placeOf(object, file) {
  let depth = 0;
  for (let node = object.parent; node; node = node.parent) {
    if (ts.isPropertyAssignment(node)) depth += 1;
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText(file);
      if (/(^|\.)StyleSheet\.create$/.test(called)) return depth > 0 ? 'style' : null;
      if (/useAnimatedStyle$/.test(called)) return 'animated';
    }
    if (ts.isJsxAttribute(node)) return /^style$|Style$/.test(node.name.getText(file)) ? 'style' : null;
    const type = (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionLike(node)) && node.type;
    if (type && /\b(View|Text|Image)Style\b/.test(type.getText(file))) return 'style';
  }
  return null;
}

/** The properties of style objects that name a side: { property, name, line, place, reason }. A pair with one value is left out. */
export function sideStyles(file) {
  const text = file.text; const lines = file.getLineStarts(); const out = [];
  const lineAt = (at) => file.getLineAndCharacterOfPosition(at).line;
  const lineText = (line) => (line < 0 ? '' : text.slice(lines[line], lines[line + 1] ?? text.length));
  // insets.left with insets.right is a pair too: the sides of the screen itself
  const valueOf = (property) => (ts.isShorthandPropertyAssignment(property) ? property.name.text : property.initializer.getText(file).replace(/\s+/g, '')).replace(/\.(left|right)\b/g, '.side');
  visit(file, (object) => {
    if (!ts.isObjectLiteralExpression(object)) return;
    const own = object.properties.filter((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && Object.hasOwn(LOGICAL, nameOf(p))
      && !(ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.initializer)));
    const place = own.length > 0 && placeOf(object, file);
    if (!place) return;
    const around = [text.slice(object.getStart(file), object.getEnd()), lineText(lineAt(object.getStart(file)) - 1), lineText(lineAt(object.getEnd()))];
    const reason = around.some((part) => REASON.test(part));
    for (const property of own) {
      const other = object.properties.find((p) => nameOf(p) === otherSide(nameOf(property)));
      if (other && valueOf(other) === valueOf(property)) continue;
      out.push({ property, name: nameOf(property), line: lineAt(property.getStart(file)) + 1, place, reason });
    }
  });
  return out;
}

/** Everything of the three kinds in one file: [{ kind, line, what }]. `icons` are the names the icon module gives. */
export function findProblems(path, text, icons) {
  if (!/left|right|contentOffset|lucide-react-native|Ionicons|rtl-ok/i.test(text)) return [];
  const file = parse(path, text); const found = [];
  const lineOf = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const lines = text.split('\n');
  const excused = (node) => {
    const last = file.getLineAndCharacterOfPosition(node.getEnd()).line;
    return [lineOf(node) - 2, lineOf(node) - 1, last].some((line) => REASON.test(lines[line] ?? ''));
  };
  for (const { name, line, reason } of sideStyles(file)) if (!reason) found.push({ kind: 'side', line, what: `${name} → ${LOGICAL[name]}` });
  visit(file, (node) => {
    if (path !== ICONS_FILE && (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier?.text === 'lucide-react-native') {
      const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      const taken = (names?.elements ?? []).filter((e) => !e.isTypeOnly && icons.has((e.propertyName ?? e.name).text));
      if (taken.length && !excused(node)) for (const e of taken) found.push({ kind: 'icon', line: lineOf(e), what: `${e.getText(file)} from lucide-react-native` });
    }
    if (ts.isJsxAttribute(node) && node.name.getText(file) === 'name' && node.parent.parent.tagName.getText(file) === 'Ionicons'
      && ts.isStringLiteral(node.initializer ?? node) && IONICONS.test(node.initializer.text) && !excused(node)) found.push({ kind: 'icon', line: lineOf(node), what: `Ionicons "${node.initializer.text}": ionicon('...')` });
    if (path !== SCROLL_FILE && ts.isPropertyAccessExpression(node) && node.name.text === 'x' && /(^|\.)contentOffset$/.test(node.expression.getText(file).replace(/[?!\s]/g, '')) && !excused(node)) {
      found.push({ kind: 'scroll', line: lineOf(node), what: node.getText(file) });
    }
    if (path !== SCROLL_FILE && ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && /(^|\.)contentOffset$/.test(node.initializer?.getText(file) ?? '')
      && node.name.elements.some((e) => (e.propertyName ?? e.name).getText(file) === 'x') && !excused(node)) found.push({ kind: 'scroll', line: lineOf(node), what: node.getText(file) });
  });
  lines.forEach((line, i) => { if (/rtl-ok\b/.test(line) && !REASON.test(line)) found.push({ kind: 'reason', line: i + 1, what: 'rtl-ok needs its reason: rtl-ok: on the photo' }); });
  return found.sort((a, b) => a.line - b.line);
}

/** The names that src/components/icons/directional.tsx gives. */
export function directionalIcons(root) {
  const file = join(root, ICONS_FILE);
  return new Set(existsSync(file) ? [...readFileSync(file, 'utf8').matchAll(/^export const ([A-Z][a-z]\w*) =/gm)].map((match) => match[1]) : []);
}
const readBaseline = (root) => (existsSync(join(root, BASELINE)) ? JSON.parse(readFileSync(join(root, BASELINE), 'utf8')).files : {});

export function check(root) {
  const icons = directionalIcons(root); const baseline = readBaseline(root);
  const files = {}; const problems = [];
  for (const path of sourceFiles(root)) {
    const found = findProblems(path, readFileSync(join(root, path), 'utf8'), icons);
    for (const one of found.filter((f) => f.kind === 'reason')) problems.push(`${path}:${one.line}  ${one.what}`);
    if (found.some((f) => f.kind !== 'reason')) files[path] = found;
  }
  const counts = {};
  for (const path of [...new Set([...Object.keys(files), ...Object.keys(baseline)])].sort()) {
    for (const kind of KINDS) {
      const list = (files[path] ?? []).filter((f) => f.kind === kind); const allowed = baseline[path]?.[kind] ?? 0;
      if (list.length) (counts[path] ??= {})[kind] = list.length;
      if (list.length > allowed) problems.push(`${path}: ${list.length} of kind "${kind}", ${allowed} allowed\n${list.slice(0, 12).map((f) => `      line ${f.line}  ${f.what}`).join('\n')}`);
      else if (list.length < allowed) problems.push(`${path}: ${list.length} of kind "${kind}" left of ${allowed}. Record it: node scripts/check-rtl-layout.mjs --update`);
    }
  }
  return { problems, counts, baseline };
}

export function update(root) {
  const { counts, baseline } = check(root);
  const grown = existsSync(join(root, BASELINE)) && Object.entries(counts).flatMap(([path, kinds]) => Object.keys(kinds).filter((kind) => kinds[kind] > (baseline[path]?.[kind] ?? 0)).map((kind) => `${path} (${kind})`));
  if (grown && grown.length) throw new Error(`The list only shrinks. More than before in:\n  ${grown.join('\n  ')}`);
  writeFileSync(join(root, BASELINE), `${JSON.stringify({ '//': 'What does not mirror yet, per file and kind. Only shrinks: node scripts/check-rtl-layout.mjs --update', files: counts }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--update')) update(root);
  const { problems, counts } = check(root);
  if (problems.length) { console.error(`check:rtl-layout: ${problems.length} problem(s)\n\n${problems.slice(0, 200).map((p) => `  - ${p}`).join('\n')}\n\nThe top of scripts/check-rtl-layout.mjs says what to write instead.`); process.exit(1); }
  const left = Object.values(counts).flatMap((kinds) => Object.values(kinds)).reduce((sum, n) => sum + n, 0);
  console.log(`check:rtl-layout: everything mirrors but ${left} known place(s) in ${Object.keys(counts).length} file(s).`);
}
