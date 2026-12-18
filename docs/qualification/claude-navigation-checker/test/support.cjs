'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run } = require('../lib/run.cjs');
const { toJson } = require('../lib/report.cjs');

const WORK = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const config = () => JSON.parse(fs.readFileSync(path.join(WORK, 'nav-check.config.json'), 'utf8'));
const cache = new Map();

/** Run the checker in-process on a fixture app and return the same JSON the CLI writes. */
function check(name, { reviews } = {}) {
  const key = `${name}|${reviews ? 'r' : ''}`;
  if (!cache.has(key)) cache.set(key, toJson(run(path.join(FIX, name), config(), { reviews: reviews || [] }), { root: name, revision: null, typescript: 'test' }));
  return cache.get(key);
}
/** Call sites of one fixture file, in source order. */
const at = (json, file) => json.sites.filter((s) => s.file === file || s.file === `src/cases/${file}`);
const rules = (site) => [...new Set(site.targets.flatMap((t) => t.issues.map((i) => i.rule)))].sort();
const cli = (...args) => { const r = spawnSync(process.execPath, [path.join(WORK, 'nav-check.cjs'), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };

module.exports = { WORK, FIX, config, check, at, rules, cli, fs, path };
