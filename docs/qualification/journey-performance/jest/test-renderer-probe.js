'use strict';
/*
 * Probe-mode stand-in for the `test-renderer` package (moduleNameMapper target).
 * Wraps every root element in a React.Profiler so each commit of the screen
 * under test reports its wall time and render duration to __journeyPerf.
 * The Profiler adds no host element; queries see the same host tree.
 */
const React = require('react');
const real = require(process.env.JOURNEY_TEST_RENDERER);

function onRender(_id, phase, actualDuration) {
  const perf = globalThis.__journeyPerf;
  if (perf) perf.commit(actualDuration, phase);
}

function wrap(element) {
  return React.createElement(React.Profiler, { id: 'journey', onRender }, element);
}

function createRoot(options) {
  const root = real.createRoot(options);
  // Stop conditions query this container: the same instance RNTL's screen binds after render() returns.
  if (globalThis.__journeyPerf) globalThis.__journeyPerf.lastRoot = root;
  const render = root.render;
  root.render = (element) => render(element == null ? element : wrap(element));
  return root;
}

module.exports = Object.assign({}, real, { createRoot });
