#!/usr/bin/env node
'use strict';
const { fs, path, TS_PATH, ts } = require('./lib/common.cjs');
const { run } = require('./lib/run.cjs');
const { toJson, toMarkdown, toConsole } = require('./lib/report.cjs');

const HELP = `nav-check: offline checker for links between Expo Router screens

  node nav-check.cjs --root <app folder> [options]

  --root <dir>       folder that contains app/ and src/ (required)
  --mode report      always exit 0 after a completed run (default)
  --mode enforce     exit 1 when there is at least one confirmed defect
  --config <file>    settings (default: nav-check.config.json next to this script)
  --reviews <file>   reviewed verdicts (default: reviews.json next to this script, if present)
  --no-reviews       use only what the checker proves by itself
  --out <dir>        write results.json and report.md here
  --revision <text>  revision label to print in the output
  --quiet            print only the totals

Exit codes: 0 finished, 1 confirmed defects in enforce mode, 2 could not run.`;

function args(argv) {
  const o = { mode: 'report', reviews: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const val = () => { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--root') o.root = val(); else if (a === '--mode') o.mode = val(); else if (a === '--config') o.config = val(); else if (a === '--reviews') o.reviews = val();
    else if (a === '--no-reviews') o.reviews = null; else if (a === '--out') o.out = val(); else if (a === '--revision') o.revision = val(); else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.help = true; else throw new Error(`unknown option ${a}`);
  }
  return o;
}

function main() {
  const o = args(process.argv.slice(2)); if (o.help) { console.log(HELP); return 0; }
  if (!o.root) throw new Error('--root is required');
  if (!['report', 'enforce'].includes(o.mode)) throw new Error('--mode must be report or enforce');
  const root = path.resolve(o.root); const config = JSON.parse(fs.readFileSync(o.config || path.join(__dirname, 'nav-check.config.json'), 'utf8'));
  if (!fs.existsSync(path.join(root, config.appDir))) throw new Error(`${root} has no ${config.appDir}/ folder`);
  if (o.out) { const out = path.resolve(o.out); if (out === root || out.startsWith(`${root}${path.sep}`)) throw new Error('--out must be outside the app being checked'); }
  const reviewFile = o.reviews === null ? null : o.reviews || path.join(__dirname, 'reviews.json');
  const reviews = reviewFile && fs.existsSync(reviewFile) ? JSON.parse(fs.readFileSync(reviewFile, 'utf8')).reviews : [];
  const result = run(root, config, { reviews });
  const json = toJson(result, { root: path.basename(root), revision: o.revision || null, typescript: ts.version, reviews: reviewFile ? path.basename(reviewFile) : null });
  if (o.out) { fs.mkdirSync(o.out, { recursive: true }); fs.writeFileSync(path.join(o.out, 'results.json'), `${JSON.stringify(json, null, 1)}\n`); fs.writeFileSync(path.join(o.out, 'report.md'), toMarkdown(json)); }
  console.log(toConsole(json, o.quiet));
  if (!json.reconciliation.files.balanced || !json.reconciliation.callSites.balanced) throw new Error('totals do not reconcile');
  return o.mode === 'enforce' && json.confirmedCount > 0 ? 1 : 0;
}

try { process.exitCode = main(); } catch (e) { console.error(`nav-check: ${e.message}`); if (process.env.NAVCHECK_DEBUG) console.error(e.stack, TS_PATH); process.exitCode = 2; }
