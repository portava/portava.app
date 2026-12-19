// Live model-based property for the evaluator (fast-check commands, seeded,
// with shrinking). It drives the adapter and the reference model side by side
// and compares after every command with the frozen comparison rules.
//
//   node property/model-based.mjs --adapter /abs/path/adapter.mjs [--seed 388001] [--runs 200]
//
// A failure prints the seed, the replay path and the shrunk command list.
// Results from this property are reported separately from the frozen journeys.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as fc from 'fast-check';
import { createWorld, observe } from '../model/roam-model.mjs';
import { compareReply, compareObs, scoredMismatches } from '../tools/compare.mjs';
import { configArb, rawArb, fixtureFor, concretize, step, admissible } from './sequence.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const seeds = JSON.parse(readFileSync(join(root, 'property/seeds.json'), 'utf8')).live_property;

class RawCommand {
  constructor(raw) {
    this.raw = raw;
    this.last = null;
  }
  check(m) {
    const cmd = concretize(m, this.raw);
    return !!cmd && admissible(m, cmd);
  }
  async run(m, real) {
    const cmd = concretize(m, this.raw);
    this.last = cmd;
    const expected = step(m, cmd);
    await real.advance(m.world.now);
    if (cmd.op === 'tick') return;
    const actual = await real.command(cmd);
    const bad = scoredMismatches([...compareReply(expected, actual), ...compareObs(observe(m.world), await real.observe())]);
    if (bad.length) throw new Error(`mismatch after ${JSON.stringify(cmd)}: ${JSON.stringify(bad.slice(0, 4))}`);
  }
  toString() {
    return this.last ? JSON.stringify(this.last) : `raw:${this.raw.kind}`;
  }
}

export function property(adapterFactory, maxCommands = seeds.max_commands) {
  const commands = fc.commands([rawArb.map((r) => new RawCommand(r))], { maxCommands });
  return fc.asyncProperty(configArb, commands, async (config, cmds) => {
    const fixture = fixtureFor(config);
    const real = await adapterFactory();
    await real.setup(fixture, {});
    try {
      await fc.asyncModelRun(() => ({ model: { world: createWorld(fixture), n: 0, accepted: [] }, real }), cmds);
    } finally {
      await real.teardown?.();
    }
  });
}

export async function runProperty(adapterFactory, { seed, numRuns = seeds.runs_per_seed } = {}) {
  try {
    await fc.assert(property(adapterFactory), { seed, numRuns });
  } catch (err) {
    // The message carries the seed, the replay path and the shrunk command list.
    return { seed, runs: numRuns, failed: true, message: String(err?.message ?? err) };
  }
  return { seed, runs: numRuns, failed: false, message: null };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
  const mod = await import(pathToFileURL(arg('adapter')).href);
  const list = arg('seed') ? [Number(arg('seed'))] : seeds.seeds;
  let failed = 0;
  for (const seed of list) {
    const r = await runProperty(() => mod.createAdapter({}), { seed, numRuns: Number(arg('runs') ?? seeds.runs_per_seed) });
    console.log(`seed ${seed}: ${r.failed ? 'FAILED' : `passed ${r.runs} runs`}`);
    if (r.failed) {
      failed++;
      console.log(r.message.split('\n').slice(0, 12).map((l) => `  ${l}`).join('\n'));
    }
  }
  process.exit(failed ? 1 : 0);
}
