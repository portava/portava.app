'use strict';
const fs = require('fs');
const path = require('path');

const SOURCE = /\.[jt]sx?$/;

/** Every source file under app/ and src/, each given exactly one class. */
function collect(root, config) {
  const tests = config.testPatterns.map((p) => new RegExp(p));
  const web = new RegExp(config.webSiblingPattern);
  const excluded = config.excluded.map((e) => ({ reason: e.reason, re: new RegExp(e.pattern) }));
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (!SOURCE.test(e.name)) { out.push({ rel, abs: p, cls: 'not-source', reason: 'not TypeScript or JavaScript' }); continue; }
      if (tests.some((t) => t.test(rel))) { out.push({ rel, abs: p, cls: 'test', reason: 'test, mock, story or tooling' }); continue; }
      const ex = excluded.find((x) => x.re.test(rel));
      if (ex) { out.push({ rel, abs: p, cls: 'excluded', reason: ex.reason }); continue; }
      if (web.test(e.name)) { out.push({ rel, abs: p, cls: 'web-sibling', reason: 'web-only platform sibling' }); continue; }
      out.push({ rel, abs: p, cls: 'production', reason: null });
    }
  };
  for (const top of ['app', 'src']) if (fs.existsSync(path.join(root, top))) walk(path.join(root, top));
  return out;
}

module.exports = { collect };
