'use strict';
// Probe config + network guard (audit runs only).
const path = require('node:path');
const probe = require('./jest.probe.config.js');
module.exports = { ...probe, setupFiles: [...probe.setupFiles, path.join(__dirname, 'net-guard.js')] };
