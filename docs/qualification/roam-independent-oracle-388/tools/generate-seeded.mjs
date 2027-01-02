// Draws the frozen seeded sequences with fast-check and writes
// scenarios/seeded.json. The JSON, not this script, is what is frozen: the
// expected histories are built from the JSON, so they do not depend on the
// generator's internals.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { createWorld } from '../model/roam-model.mjs';
import { configArb, rawArb, fixtureFor, concretize, step, admissible } from '../property/sequence.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(readFileSync(join(root, 'property/seeds.json'), 'utf8')).frozen_sequences;
const arb = fc.record({ config: configArb, raws: fc.array(rawArb, { minLength: 120, maxLength: 120 }) });

const journeys = [];
for (const seed of cfg.seeds) {
  const samples = await fc.sample(arb, { seed, numRuns: cfg.runs_per_seed });
  samples.forEach((s, k) => {
    const fixture = fixtureFor(s.config);
    const m = { world: createWorld(fixture), n: 0, accepted: [] };
    const steps = [];
    let at = 10;
    for (const raw of s.raws) {
      if (steps.length >= cfg.max_commands) break;
      const cmd = concretize(m, raw);
      if (!cmd || !admissible(m, cmd)) continue;
      if (cmd.op === 'tick') {
        at += cmd.dt;
        step(m, cmd);
        continue;
      }
      if (m.world.now < at) step(m, { op: 'tick', dt: at - m.world.now });
      step(m, cmd);
      steps.push({ at, cmd });
    }
    if (steps.length < cfg.min_commands) return;
    journeys.push({
      id: `S${String(journeys.length + 1).padStart(2, '0')}`,
      title: `Seeded sequence (seed ${seed}, draw ${k + 1}): capacity ${s.config.capacity}, waitlist ${s.config.waitlist ? 'on' : 'off'}`,
      tags: ['seeded'],
      requirements: [],
      seed,
      draw: k + 1,
      fixture,
      steps,
    });
  });
}
writeFileSync(join(root, 'scenarios/seeded.json'), JSON.stringify({ generator: 'tools/generate-seeded.mjs', fast_check_version: JSON.parse(readFileSync(join(root, 'node_modules/fast-check/package.json'), 'utf8')).version, seeds: cfg.seeds, journeys }, null, 1) + '\n');
const ops = {};
for (const j of journeys) {
  const m = { world: createWorld(j.fixture), n: 0, accepted: [] };
  for (const s of j.steps) {
    if (m.world.now < s.at) step(m, { op: 'tick', dt: s.at - m.world.now });
    const r = step(m, s.cmd);
    const k = `${s.cmd.op}:${r.outcome}${r.reason ? `:${r.reason}` : ''}`;
    ops[k] = (ops[k] ?? 0) + 1;
  }
}
console.log(`seeded journeys: ${journeys.length}, commands: ${journeys.reduce((n, j) => n + j.steps.length, 0)}`);
console.log(Object.entries(ops).sort().map(([k, v]) => `${k} ${v}`).join('\n'));
