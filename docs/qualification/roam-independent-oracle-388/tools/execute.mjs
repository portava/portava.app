// Executes the frozen journeys against an adapter and records every raw reply
// and observation next to the expected one. It never writes to expected/.
//
//   node tools/execute.mjs --adapter /abs/path/adapter.mjs --out /abs/path/results.json
//        [--only J04,J11] [--exclude J07] [--seeded] [--adapter-option k=v ...]
//
// The adapter module must export `createAdapter(options)`; see ../ADAPTER-CONTRACT.md.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareReply, compareObs, scoredMismatches, unobservable } from './compare.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

export function frozenHashes() {
  const map = new Map();
  for (const line of readFileSync(join(root, 'SHA256SUMS'), 'utf8').split('\n')) {
    const m = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    if (m) map.set(m[2], m[1]);
  }
  return map;
}

export function loadExpected({ seeded = false, verify = true } = {}) {
  const dir = join(root, seeded ? 'expected/seeded' : 'expected');
  const hashes = verify ? frozenHashes() : null;
  const out = [];
  for (const f of readdirSync(dir).filter((x) => /^[A-Z].*\.json$/.test(x) && x !== 'INDEX.json').sort()) {
    const buf = readFileSync(join(dir, f));
    const rel = `${seeded ? 'expected/seeded' : 'expected'}/${f}`;
    if (hashes && hashes.get(rel) !== sha(buf)) throw new Error(`${rel} does not match SHA256SUMS: refusing to score against altered expectations`);
    out.push({ file: rel, sha256: sha(buf), expected: JSON.parse(buf) });
  }
  return out;
}

async function walk(nodes, adapter, steps, state) {
  for (const n of nodes) {
    const rec = { i: n.i, kind: n.kind, at: n.at, unscored_step: n.unscored_step ?? null, verdict: null, mismatches: [], actual: {} };
    steps.push(rec);
    if (state.diverged) rec.after_divergence = true;
    try {
      await adapter.advance(n.at);
      if (n.kind === 'command') {
        rec.cmd = n.cmd;
        rec.actual.reply = await adapter.command(n.cmd);
        rec.actual.obs = await adapter.observe();
        rec.mismatches = [...compareReply(n.expect.reply, rec.actual.reply), ...compareObs(n.expect.obs, rec.actual.obs)];
      } else if (n.kind === 'restart') {
        await adapter.restart();
        rec.actual.obs = await adapter.observe();
        rec.mismatches = compareObs(n.expect.obs, rec.actual.obs);
      } else if (n.kind === 'concurrent') {
        rec.cmds = n.cmds;
        rec.actual.replies = await adapter.concurrent(n.cmds);
        rec.actual.obs = await adapter.observe();
        const scored = n.outcomes.map((o) => {
          const ms = [...o.replies.flatMap((r, k) => compareReply(r, rec.actual.replies?.[k], `reply ${k + 1}`)), ...compareObs(o.obs, rec.actual.obs)];
          return { id: o.id, serial_orders: o.serial_orders, mismatches: ms, n: scoredMismatches(ms).length };
        });
        scored.sort((a, b) => a.n - b.n);
        rec.legal_outcomes = scored.map((s) => ({ id: s.id, serial_orders: s.serial_orders, scored_mismatches: s.n }));
        rec.matched_outcome = scored[0].id;
        rec.mismatches = scored[0].mismatches;
        finish(rec, state);
        await walk(n.outcomes.find((o) => o.id === scored[0].id).then, adapter, steps, state);
        return;
      } else if (n.kind === 'crash') {
        rec.cmd = n.cmd;
        await adapter.crash(n.cmd);
        rec.actual.obs = await adapter.observe();
        const scored = n.outcomes.map((o) => {
          const ms = compareObs(o.obs, rec.actual.obs);
          return { id: o.id, mismatches: ms, n: scoredMismatches(ms).length };
        });
        scored.sort((a, b) => a.n - b.n);
        rec.legal_outcomes = scored.map((s) => ({ id: s.id, scored_mismatches: s.n }));
        rec.matched_outcome = scored[0].id;
        rec.mismatches = scored[0].mismatches;
        finish(rec, state);
        await walk(n.outcomes.find((o) => o.id === scored[0].id).then, adapter, steps, state);
        return;
      }
    } catch (err) {
      rec.verdict = 'harness_error';
      rec.error = String(err?.stack ?? err);
      state.error = true;
      state.diverged = true;
      continue;
    }
    finish(rec, state);
  }
}

function finish(rec, state) {
  const bad = scoredMismatches(rec.mismatches);
  const blind = unobservable(rec.mismatches);
  if (rec.unscored_step) rec.verdict = 'unscored';
  else if (bad.length) rec.verdict = 'mismatch';
  else if (blind.length) rec.verdict = 'unobservable';
  else rec.verdict = 'match';
  if (rec.verdict === 'mismatch') state.diverged = true;
}

export async function executeJourney(expected, adapter) {
  const steps = [];
  const state = { diverged: false, error: false };
  let setupError = null;
  try {
    await adapter.setup(expected.fixture, expected.params);
  } catch (err) {
    setupError = String(err?.stack ?? err);
  }
  if (!setupError) await walk(expected.steps, adapter, steps, state);
  try {
    await adapter.teardown?.();
  } catch { /* preserved results matter more than a teardown error */ }
  const count = (v) => steps.filter((s) => s.verdict === v).length;
  const first = steps.find((s) => s.verdict === 'mismatch');
  let verdict = 'pass';
  if (expected.scoring !== 'scored') verdict = 'unscored';
  else if (setupError || state.error) verdict = 'harness_error';
  else if (count('mismatch')) verdict = 'fail';
  else if (count('unobservable')) verdict = 'incomplete';
  return {
    journey: expected.journey,
    title: expected.title,
    scoring: expected.scoring,
    verdict,
    // Filled in by the evaluator, never by this tool:
    // product_defect | reference_model_mistake | harness_failure
    classification: null,
    first_mismatch_step: first?.i ?? null,
    counts: { steps: steps.length, match: count('match'), mismatch: count('mismatch'), unobservable: count('unobservable'), unscored: count('unscored'), harness_error: count('harness_error') },
    setup_error: setupError,
    steps,
  };
}

export async function executeAll(adapterFactory, { only, exclude, seeded = false, verify = true } = {}) {
  const results = [];
  for (const { file, sha256, expected } of loadExpected({ seeded, verify })) {
    if (only && !only.includes(expected.journey)) continue;
    const excluded = exclude?.includes(expected.journey) ?? false;
    const r = await executeJourney(expected, await adapterFactory());
    results.push({ expected_file: file, expected_sha256: sha256, excluded_as_overlap: excluded, ...r });
  }
  const fresh = results.filter((r) => r.scoring === 'scored' && !r.excluded_as_overlap);
  const tally = (rs) => Object.fromEntries(['pass', 'fail', 'incomplete', 'harness_error'].map((v) => [v, rs.filter((r) => r.verdict === v).length]));
  return {
    summary: {
      fresh_scored: { journeys: fresh.length, ...tally(fresh) },
      excluded_overlap: { journeys: results.filter((r) => r.excluded_as_overlap).length, ...tally(results.filter((r) => r.excluded_as_overlap && r.scoring === 'scored')) },
      unscored_probe_sets: results.filter((r) => r.scoring !== 'scored').length,
    },
    results,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
  const adapterPath = arg('adapter');
  const out = arg('out');
  if (!adapterPath || !out) {
    console.error('usage: node tools/execute.mjs --adapter /abs/adapter.mjs --out /abs/results.json [--only a,b] [--exclude a,b] [--seeded]');
    process.exit(2);
  }
  const options = {};
  process.argv.forEach((a, i) => { if (a === '--adapter-option') { const [k, v] = process.argv[i + 1].split('='); options[k] = v; } });
  const mod = await import(pathToFileURL(adapterPath).href);
  const report = await executeAll(() => mod.createAdapter(options), { only: arg('only')?.split(','), exclude: arg('exclude')?.split(','), seeded: process.argv.includes('--seeded') });
  writeFileSync(out, JSON.stringify({ package_sha256sums: sha(readFileSync(join(root, 'SHA256SUMS'))), ...report }, null, 1));
  console.log(JSON.stringify(report.summary, null, 1));
  for (const r of report.results) console.log(`${r.journey}  ${r.verdict}${r.first_mismatch_step ? `  first mismatch at step ${r.first_mismatch_step}` : ''}${r.excluded_as_overlap ? '  (excluded as overlap)' : ''}`);
}
