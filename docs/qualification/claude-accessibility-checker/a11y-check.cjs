#!/usr/bin/env node
'use strict';
/**
 * Offline accessibility check for a React Native source tree.
 *   node a11y-check.cjs <folder with app/ and src/> [--out results] [--fail-on-confirmed]
 * Reads source only. Never runs the app, opens a connection or writes outside --out.
 */
const fs = require('fs');
const path = require('path');
const { run } = require('./lib/run.cjs');
const { report, inventory } = require('./lib/report.cjs');

const USAGE = `Usage: node a11y-check.cjs <input folder> [options]
  --out <folder>          write inventory.json and REPORT.md there
  --fail-on-confirmed     exit 1 when a confirmed finding is still open
  --reviews <file>        reviewed findings (default reviews.json; "none" to skip)
  --config <file>         settings (default a11y-check.config.json)
  --typescript <file>     path to typescript.js
  --revision <text>       label for the report
Exit codes: 0 done, 1 confirmed findings open (only with --fail-on-confirmed), 2 could not run`;

function parse(argv) {
  const o = { out: null, fail: false, reviews: path.join(__dirname, 'reviews.json'), config: path.join(__dirname, 'a11y-check.config.json') };
  const need = (i) => { if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fail-on-confirmed') o.fail = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (['--out', '--reviews', '--config', '--typescript', '--revision'].includes(a)) { o[a.slice(2)] = need(i); i++; }
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else if (o.input) throw new Error('Give one input folder');
    else o.input = a;
  }
  return o;
}

function main() {
  const o = parse(process.argv.slice(2));
  if (o.help) { console.log(USAGE); return 0; }
  if (!o.input) throw new Error(`No input folder given.\n${USAGE}`);
  const config = JSON.parse(fs.readFileSync(o.config, 'utf8'));
  const book = o.reviews === 'none' ? { findings: [] } : JSON.parse(fs.readFileSync(o.reviews, 'utf8'));
  const r = run({ root: o.input, config, reviews: book.findings, typescript: o.typescript });
  r.meta.revision = o.revision ?? null; r.meta.reviewedAt = book.revision ?? null;
  const confirmed = r.reviews.filter((x) => x.verdict === 'confirmed');
  const by = (s) => confirmed.filter((x) => x.status === s);
  const open = confirmed.filter((x) => x.status === 'open' || x.status === 'partly-open');
  console.log(`Input ${r.root}`);
  console.log(`Source digest ${r.meta.sourceDigest}`);
  console.log(`Files: ${Object.entries(r.totals.files).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  console.log(`Controls: ${r.totals.controls}`);
  for (const [k, v] of Object.entries(r.totals.byClass)) console.log(`  ${String(v).padStart(5)}  ${k}`);
  console.log(`Confirmed findings: ${by('open').length} open, ${by('partly-open').length} partly open, ${by('fixed').length} fixed, ${by('stale').length + by('evidence-changed').length} need a new review`);
  for (const f of confirmed) {
    const n = (s) => f.targets.filter((t) => t.status === s).length;
    console.log(`  ${f.id} ${f.status.padEnd(16)} ${n('open')} open, ${n('fixed')} fixed, ${n('stale')} changed  ${f.title}`);
    if (f.status === 'stale' || f.status === 'evidence-changed') for (const t of [...f.targets, ...f.evidence]) if (t.status === 'stale') console.log(`       changed: ${t.file}: ${t.why}${t.stillInFile ? ` (the same rule still fires ${t.stillInFile} times in this file)` : ''}`);
  }
  if (o.out) {
    fs.mkdirSync(o.out, { recursive: true });
    fs.writeFileSync(path.join(o.out, 'inventory.json'), inventory(r));
    fs.writeFileSync(path.join(o.out, 'REPORT.md'), report(r, config));
    console.log(`Wrote ${path.join(o.out, 'inventory.json')} and ${path.join(o.out, 'REPORT.md')}`);
  }
  if (o.fail && open.length) { console.log(`FAIL: ${open.length} confirmed findings are open`); return 1; }
  return 0;
}

try { process.exitCode = main(); } catch (e) { console.error(`Could not run: ${e.message}`); process.exitCode = 2; }
