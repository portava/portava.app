'use strict';
const fs = require('fs');
const path = require('path');
const { run } = require('../lib/run.cjs');
const config = require('../a11y-check.config.json');

const WORK = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const SNAPSHOT = path.join(WORK, '..', 'snapshot', 'travel-buddy-standalone');
const tmp = [];

/** A throwaway copy under test/.tmp with some text replaced. Every replacement must match exactly once. */
function broken(fixture, edits) {
  const base = path.join(__dirname, '.tmp'); fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'copy-')); tmp.push(dir);
  fs.cpSync(path.join(FIX, fixture), dir, { recursive: true });
  for (const [file, from, to] of edits) {
    const p = path.join(dir, file); const s = fs.readFileSync(p, 'utf8');
    if (s.split(from).length !== 2) throw new Error(`"${from.slice(0, 60)}" matches ${s.split(from).length - 1} times in ${file}`);
    fs.writeFileSync(p, s.replace(from, () => to));
  }
  return dir;
}
function cleanup() { for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true }); const b = path.join(__dirname, '.tmp'); if (fs.existsSync(b) && !fs.readdirSync(b).length) fs.rmdirSync(b); }
const scan = (root, reviews = []) => run({ root: path.isAbsolute(root) ? root : path.join(FIX, root), config, reviews });
const of = (r, component, kind) => r.controls.filter((c) => c.component === component && (!kind || c.kind === kind));
/** Flags that matter for a fixture; small boxes are checked on their own. */
const flags = (r, component, kind) => { const l = of(r, component, kind); if (l.length !== 1) throw new Error(`${component}: ${l.length} controls`); return l[0].flags.filter((f) => f !== 'small-target'); };

module.exports = { broken, cleanup, scan, of, flags, config, WORK, FIX, SNAPSHOT };
