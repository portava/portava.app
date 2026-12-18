'use strict';
const fs = require('fs');
const path = require('path');

function loadTypescript(explicit) {
  const tries = [explicit, process.env.A11Y_TYPESCRIPT, path.join(__dirname, '..', '..', 'baseline', 'typescript.js')].filter(Boolean);
  for (const t of tries) if (fs.existsSync(t)) return { ts: require(path.resolve(t)), from: path.resolve(t) };
  throw new Error('No TypeScript parser found. Pass --typescript <path to typescript.js>.');
}

/** One program over the production files. No packages and no standard library are read. */
function createProgram(ts, root, files) {
  const options = {
    noLib: true, types: [], allowJs: true, checkJs: false, noEmit: true, skipLibCheck: true,
    jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true,
    moduleSuffixes: ['.ios', '.native', '.android', ''],
    baseUrl: root, paths: { '@/*': ['src/*'] }, strict: true,
  };
  const program = ts.createProgram({ rootNames: [path.join(__dirname, '..', 'stubs', 'externals.d.ts'), ...files], options });
  return { program, checker: program.getTypeChecker() };
}

module.exports = { loadTypescript, createProgram };
