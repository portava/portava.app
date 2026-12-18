'use strict';
/*
 * Probe-mode Jest config: the tree's own jest.config.js plus the journey probe.
 * JOURNEY_APP_ROOT = <lab>/work/<version>/travel-buddy-standalone
 */
const path = require('node:path');
const appRoot = process.env.JOURNEY_APP_ROOT;
if (!appRoot) throw new Error('JOURNEY_APP_ROOT is required');
const base = require(path.join(appRoot, 'jest.config.js'));
process.env.JOURNEY_TEST_RENDERER = path.join(appRoot, 'node_modules/test-renderer');
module.exports = {
  ...base,
  rootDir: appRoot,
  setupFiles: [...(base.setupFiles || []), path.join(__dirname, 'perf-setup.js')],
  // The probe files are plain CommonJS outside the app; never Babel-transform them.
  transformIgnorePatterns: [...(base.transformIgnorePatterns || []), '^' + path.dirname(__dirname).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/'],
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^test-renderer$': path.join(__dirname, 'test-renderer-probe.js'),
  },
};
