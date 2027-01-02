/**
 * On iOS a marker of MapLibre is one element for VoiceOver that hides what is in it, and it has no name unless the marker
 * gives it one. `SpokenMarker` asks for the name. So no other file takes the marker, or the annotation it is made of on
 * iOS, from the library. The map of Google in LayoverGoogleRouteMap.tsx is another library.
 *
 * Followed: a named import, a re-export, and what is taken out of the whole library, whether that comes from an import, a
 * `require`, an assignment or another name for any of them. Not seen: the library handed to a function, returned by one
 * that has a name, or got with `import(…).then(…)`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, place, readApp } from './appTree.ts';

const LIBRARY = '@maplibre/maplibre-react-native';
const WRAPPER = 'src/components/map/SpokenMarker.tsx';
const ANNOTATION = /^(Marker|ViewAnnotation)$/;
const LOADS = /\b(require|import)\(\s*['"]@maplibre\/maplibre-react-native['"]\s*\)/;

export function bareMarkers(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const [file, text] of sources) {
    if (file === WRAPPER || !text.includes(LIBRARY)) continue;
    const source = app.load(file), whole = new Set<string>();
    const isLibrary = (n: ts.Expression | undefined): boolean => {
      if (!n) return false;
      if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n)) return isLibrary(n.expression);
      if (ts.isBinaryExpression(n) && /^(\?\?|\|\|)$/.test(n.operatorToken.getText())) return isLibrary(n.left);
      return ts.isIdentifier(n) ? whole.has(n.text) : ts.isCallExpression(n) && LOADS.test(n.getText());
    };
    const report = (n: ts.Node) => found.push(place(source, n));
    const named = (n: ts.ImportSpecifier | ts.ExportSpecifier) => { if (!n.isTypeOnly && ANNOTATION.test((n.propertyName ?? n.name).text)) report(n); };
    (function visit(n: ts.Node) {
      if (ts.isImportDeclaration(n) && (n.moduleSpecifier as ts.StringLiteral).text === LIBRARY && n.importClause && !n.importClause.isTypeOnly) {
        const { name, namedBindings } = n.importClause;
        if (name) whole.add(name.text);
        if (namedBindings && ts.isNamespaceImport(namedBindings)) whole.add(namedBindings.name.text);
        else if (namedBindings) namedBindings.elements.forEach(named);
      }
      if (ts.isExportDeclaration(n) && n.moduleSpecifier && (n.moduleSpecifier as ts.StringLiteral).text === LIBRARY && !n.isTypeOnly) {
        if (n.exportClause && ts.isNamedExports(n.exportClause)) n.exportClause.elements.forEach(named);
        else report(n);
      }
      if (ts.isImportEqualsDeclaration(n) && !n.isTypeOnly && ts.isExternalModuleReference(n.moduleReference) && (n.moduleReference.expression as ts.StringLiteral).text === LIBRARY) whole.add(n.name.text);
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isLibrary(n.right)) {
        if (ts.isIdentifier(n.left)) whole.add(n.left.text);
        else if (ts.isObjectLiteralExpression(n.left)) for (const e of n.left.properties) if (e.name && ANNOTATION.test(e.name.getText().replace(/['"]/g, ''))) report(e);
      }
      if (ts.isVariableDeclaration(n) && isLibrary(n.initializer)) {
        if (ts.isIdentifier(n.name)) whole.add(n.name.text);
        else if (ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) {
          if (e.dotDotDotToken) whole.add(e.name.getText());
          else if (ANNOTATION.test((e.propertyName ?? e.name).getText().replace(/['"]/g, ''))) report(e);
        }
      }
      if (ts.isPropertyAccessExpression(n) && ANNOTATION.test(n.name.text) && isLibrary(n.expression)) report(n);
      if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && ANNOTATION.test(n.argumentExpression.text) && isLibrary(n.expression)) report(n);
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return [...new Set(found)];
}

const page = (code: string, file = 'src/Page.tsx') => bareMarkers(new Map([[file, code]])).length;
const SAFE = `const _ml: any = (() => { try { return require('${LIBRARY}'); } catch { return {}; } })();`;

test('a marker taken from the library is found', () => {
  assert.deepEqual([
    `${SAFE} const { Map, Marker } = _ml as typeof import('${LIBRARY}');`,
    `${SAFE} const { Marker: Pin } = _ml;`,
    `${SAFE} export const Page = () => <_ml.Marker lngLat={at}><View /></_ml.Marker>;`,
    `${SAFE} const { Map, ...rest } = _ml; const Pin = rest['Marker'];`,
    `import { ViewAnnotation } from '${LIBRARY}';`,
    `import { Marker as Pin, type MarkerProps } from '${LIBRARY}';`,
    `import * as ML from '${LIBRARY}'; const { ViewAnnotation } = ML;`,
    `const Pin = require('${LIBRARY}').Marker;`,
    `export { Marker } from '${LIBRARY}';`,
    `export * from '${LIBRARY}';`,
    `let ml: any; try { ml = require('${LIBRARY}'); } catch { ml = {}; } const { Marker } = ml;`,
    `let Marker: any; try { ({ Marker } = require('${LIBRARY}')); } catch {}`,
    `const sdk = (() => { try { return require('${LIBRARY}'); } catch { return null; } })(); const { Marker } = sdk ?? {};`,
    `import ML = require('${LIBRARY}'); const Pin = (ML || {}).Marker;`,
  ].map(code => page(code)), Array(14).fill(1));
});

test('the rest of the library, a type, the marker of another library and the wrapper itself are not', () => {
  assert.deepEqual([
    `${SAFE} const { Map, Camera, UserLocation } = _ml as typeof import('${LIBRARY}');`,
    `import type { Marker, CameraRef } from '${LIBRARY}';`,
    `import { type Marker, Camera } from '${LIBRARY}';`,
    `${SAFE} const { Map } = _ml; const maps = require('react-native-maps'); const { Marker } = maps;`,
    `import { SpokenMarker } from './components/map/SpokenMarker.tsx'; ${SAFE} export const Page = () => <SpokenMarker name="Here" lngLat={at}><View /></SpokenMarker>;`,
  ].map(code => page(code)), [0, 0, 0, 0, 0]);
  assert.equal(page(`${SAFE} const { Marker } = _ml;`, WRAPPER), 0);
});

test('every marker of the app has a name for VoiceOver', () => {
  assert.deepEqual(bareMarkers(appSources()), [], 'Draw it with SpokenMarker, and give that the words of the accessibilityLabel in it.');
});
