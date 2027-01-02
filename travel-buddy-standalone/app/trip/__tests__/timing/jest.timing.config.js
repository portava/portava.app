'use strict';
/**
 * The measured tree's own jest.config.js, plus one compiler mode:
 *   off   as the ordinary component tests run
 *   on    React Compiler as Expo's Metro runs it for shipped builds
 *   skip  as `on`, but TripDetailScreen opts out: what the compiler did to
 *         the screen before 265de3865, reproduced on the current source
 */
const path = require('node:path');

const root = process.env.TRIP_TIMING_ROOT;
const mode = process.env.TRIP_TIMING_COMPILER;
if (!root || !['off', 'on', 'skip'].includes(mode)) throw new Error('run this through run-timing.mjs');
const base = require(path.join(root, 'jest.config.js'));
const preset = require(require.resolve('jest-expo/jest-preset', { paths: [root] }));

let patched = 0;
const transform = Object.fromEntries(Object.entries(preset.transform).map(([pattern, value]) => {
  if (mode === 'off' || !Array.isArray(value) || !value[1]?.caller) return [pattern, value];
  patched += 1;
  return [pattern, [value[0], {
    ...value[1],
    caller: { ...value[1].caller, supportsReactCompiler: true },
    ...(mode === 'skip' ? { plugins: [...(value[1].plugins ?? []), path.join(__dirname, 'skipTripScreen.js')] } : {}),
  }]];
}));
if (mode !== 'off' && !patched) throw new Error('jest-expo no longer passes a babel caller');

module.exports = { ...base, rootDir: root, transform, testSequencer: path.join(__dirname, 'listedOrder.js') };
