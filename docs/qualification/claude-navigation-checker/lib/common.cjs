'use strict';
const path = require('node:path');
const fs = require('node:fs');

/** Local TypeScript 5.9.3 parser supplied with the assignment. Override for another checkout. */
const TS_PATH = process.env.NAVCHECK_TYPESCRIPT || path.join(__dirname, '..', '..', 'baseline', 'typescript.js');
const ts = require(TS_PATH);

const PLATFORMS = ['ios', 'android', 'web'];
const PLATFORM_EXT = { '.ios': ['ios'], '.android': ['android'], '.native': ['ios', 'android'], '.web': ['web'] };

function toPosix(p) { return p.split(path.sep).join('/'); }

/** Strip code extension and platform suffix: 'map/index.web.tsx' -> { base:'map/index', platform:'.web' } */
function splitName(rel) {
  const m = /^(.*?)(\.(?:ios|android|native|web))?\.(tsx|ts|jsx|js|mjs|cjs)$/.exec(rel);
  if (!m) return null;
  return { base: m[1], platform: m[2] || null, ext: m[3] };
}

function lineOf(sf, pos) { return sf.getLineAndCharacterOfPosition(pos).line + 1; }
function oneLine(s, n = 220) { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; }

/** Remove wrappers that do not change the runtime value. */
function unwrap(node) {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)
    || ts.isTypeAssertionExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression;
  return n;
}

function isFunctionLike(n) {
  return !!n && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n));
}
function enclosingFunction(node) { let n = node.parent; while (n && !isFunctionLike(n)) n = n.parent; return n || null; }

function propName(n) {
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) return n.text;
  if (ts.isComputedPropertyName(n) && ts.isStringLiteralLike(n.expression)) return n.expression.text;
  return null;
}

module.exports = { ts, TS_PATH, PLATFORMS, PLATFORM_EXT, toPosix, splitName, lineOf, oneLine, unwrap, isFunctionLike, enclosingFunction, propName, fs, path };
