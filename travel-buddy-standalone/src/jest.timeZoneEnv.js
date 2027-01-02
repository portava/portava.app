'use strict';

/**
 * The usual component-test environment, in a zone away from UTC: on a machine
 * that runs in UTC a screen that reads a local hour as a moment looks right.
 *
 *   @jest-environment ./src/jest.timeZoneEnv.js
 *
 * West of UTC, because there a plain "YYYY-MM-DD" read as a moment is also a day
 * early. TZ from the command line wins, so the same tests run in other zones too.
 */
const ReactNativeEnv = require('@react-native/jest-preset/jest/react-native-env.js');

module.exports = class TimeZoneEnv extends ReactNativeEnv {
  async setup() {
    await super.setup();
    this.ownZone = process.env.TZ === undefined;
    if (this.ownZone) process.env.TZ = 'America/Los_Angeles';
  }

  async teardown() {
    if (this.ownZone) delete process.env.TZ;
    await super.teardown();
  }
};
