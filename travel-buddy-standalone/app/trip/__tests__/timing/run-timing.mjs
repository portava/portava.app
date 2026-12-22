#!/usr/bin/env node
/**
 * Matched timing runs. One Jest process per arm, one at a time; each round visits
 * every set, and reverses the arms on even rounds. Round 0 fills the transform
 * caches and is never summarised. See README.md.
 *
 *   node app/trip/__tests__/timing/run-timing.mjs --out raw.ndjson --cache DIR [--trees DIR] [--rounds 20] [--samples 50] [--sets a,b]
 *
 * --trees holds <revision>/travel-buddy-standalone exports for the historical sets.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const { values } = parseArgs({ options: {
  out: { type: 'string' }, cache: { type: 'string' }, trees: { type: 'string' }, sets: { type: 'string' },
  rounds: { type: 'string', default: '20' }, samples: { type: 'string', default: '50' }, first: { type: 'string', default: '0' },
} });
if (!values.out || !values.cache) throw new Error('--out and --cache are required');

const TRIPS = ['TripDetail'];
const BOOKING = ['BookingCheckout'];
// V8 compiles the screens at a different mount in each arm. Without its compilers
// that cannot happen, and Hermes on a phone has none either.
const NO_JIT = ['--no-opt', '--no-maglev', '--no-sparkplug'];
/** set: [files, arms]; arm: [label, tree, compiler, clock, node flags]. The first arm is the baseline. */
const SETS = {
  // The compiler repair on today's source, an A/A repeat, and the cost of the mocked clock.
  'trips-repair': [TRIPS, [['skipped', '.', 'skip', 'real'], ['shipped', '.', 'on', 'real'], ['shipped-again', '.', 'on', 'real'], ['stock-clock', '.', 'on', 'stock']]],
  'trips-repair-no-jit': [TRIPS, [['skipped', '.', 'skip', 'real', NO_JIT], ['shipped', '.', 'on', 'real', NO_JIT]]],
  // The isolated p95 regression, as first measured (no compiler, mocked clock) and with a real clock.
  'trips-readiness': [TRIPS, [['before', '903004044', 'off', 'stock'], ['after', '97d5d9556', 'off', 'stock']]],
  'trips-readiness-clock': [TRIPS, [['before', '903004044', 'off', 'real'], ['after', '97d5d9556', 'off', 'real']]],
  // The mixed booking result. Checkout is byte-identical in both trees, so this is an A/A test.
  'booking-alone': [BOOKING, [['before', '8aff52536', 'off', 'stock'], ['after', 'f104e165a', 'off', 'stock']]],
  'booking-mixed': [[...TRIPS, ...BOOKING], [['before', '8aff52536', 'off', 'stock'], ['after', 'f104e165a', 'off', 'stock']]],
  // What the ordinary component tests render against what ships.
  'booking-compiler': [BOOKING, [['tests', '.', 'off', 'real'], ['shipped', '.', 'on', 'real']]],
  'booking-compiler-no-jit': [BOOKING, [['tests', '.', 'off', 'real', NO_JIT], ['shipped', '.', 'on', 'real', NO_JIT]]],
};
const chosen = Object.entries(SETS).filter(([name, [, arms]]) =>
  (!values.sets || values.sets.split(',').includes(name)) && (values.trees || arms.every(arm => arm[1] === '.')));

function treeRoot(tree) {
  if (tree === '.') return ROOT;
  const root = resolve(values.trees, tree, 'travel-buddy-standalone');
  if (!existsSync(join(root, 'node_modules'))) throw new Error(`no export with dependencies at ${root}`);
  const copy = join(root, 'app/trip/__tests__/timing');
  if (existsSync(copy)) {
    // A historical export can also be a developer's worktree. Never replace its files.
    for (const name of readdirSync(HERE)) {
      const target = join(copy, name);
      if (!existsSync(target) || !readFileSync(target).equals(readFileSync(join(HERE, name)))) {
        throw new Error(`Timing files differ in ${copy}. Use a fresh export for this comparison.`);
      }
    }
  } else {
    cpSync(HERE, copy, { recursive: true, force: false, errorOnExist: true });
  }
  return root;
}
const roots = new Map(chosen.flatMap(([, [, arms]]) => arms.map(arm => arm[1])).map(tree => [tree, null]));
for (const tree of roots.keys()) roots.set(tree, treeRoot(tree));

function run(set, files, [label, tree, compiler, clock, flags = []], round, position) {
  const root = roots.get(tree);
  const cache = resolve(values.cache, `${tree === '.' ? 'current' : tree}-${compiler}`);
  mkdirSync(cache, { recursive: true });
  const timing = join(root, 'app/trip/__tests__/timing');
  const { SUPABASE_URL: _url, SUPABASE_SERVICE_ROLE_KEY: _key, ...env } = process.env;
  const result = spawnSync(process.execPath, [
    ...flags,
    'node_modules/jest/bin/jest.js', '-c', join(timing, 'jest.timing.config.js'), '--watchman=false', '--runInBand', '--forceExit',
    '--silent', '--cacheDirectory', cache, '-t', 'sample|compiler mode',
    '--runTestsByPath', ...files.map(file => join(timing, `${file}.timing.component.test.tsx`)),
  ], { cwd: root, encoding: 'utf8', env: {
    ...env, CI: 'true', TZ: 'UTC', EXPO_NO_DOTENV: '1', TRIP_TIMING_ROOT: root, TRIP_TIMING_COMPILER: compiler, TRIP_TIMING_CLOCK: clock,
    TRIP_TIMING_SET: set, TRIP_TIMING_ARM: label, TRIP_TIMING_ROUND: String(round), TRIP_TIMING_POSITION: String(position),
    TRIP_TIMING_SAMPLES: round === 0 ? '2' : values.samples, TRIP_TIMING_OUT: resolve(values.out),
  } });
  if (result.status !== 0) throw new Error(`${set} ${label} round ${round} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
}

for (let round = Number(values.first); round <= Number(values.rounds); round += 1) {
  const at = Date.now();
  for (const [set, [files, arms]] of chosen) {
    const order = round % 2 ? arms : [...arms].reverse();
    order.forEach((arm, position) => run(set, files, arm, round, position));
  }
  console.log(`round ${round} ${((Date.now() - at) / 1000).toFixed(0)}s load ${loadavg().map(value => value.toFixed(1)).join(' ')}`);
}
