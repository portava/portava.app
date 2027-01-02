/**
 * Shared Jest setup for travel-buddy component tests (React 19 + RNTL v14).
 *
 * IS_REACT_ACT_ENVIRONMENT must be `true` BEFORE any RNTL act() call runs.
 *
 * RNTL's act() saves the current value of the global, sets it to true, and
 * restores the saved value afterwards.  jest-expo does not set the global, so
 * without this file every act() call ends by restoring `undefined`.  State
 * updates from async continuations (e.g. a screen's load() resolving) then
 * fire outside act() context between tests, producing:
 *   - "The current testing environment is not configured to support act()"
 *     warnings, and
 *   - "overlapping act()" errors during RNTL cleanup that corrupt
 *     actScopeDepth for all subsequent tests in the file.
 *
 * Setting it once here makes every RNTL act() save true → restore true, so
 * synchronous act-queue scheduling stays active for the whole test run.
 *
 * NOTE: Verified 2026-07-20 — jest-expo 56.0.5 (installed) and 57.0.2
 * (latest) do not set IS_REACT_ACT_ENVIRONMENT in any of their preset setup
 * files.  Remove the declare-global block and the assignment below once a
 * jest-expo release adds native support (grep its src/preset/setup.js for
 * "IS_REACT_ACT_ENVIRONMENT").
 *
 * See src/components/__tests__/TESTING.md for the companion rule: never wrap
 * an Alert button's onPress handler in act().
 *
 * ## Overlapping-act() warning suppression
 *
 * React 19's concurrent-mode scheduler opens its own internal act() scope when
 * it processes a state update that fired outside of a test's explicit act()
 * (e.g. from an async mock continuation).  When the scheduler's scope is still
 * active at the moment RNTL's waitFor launches the next poll's act(), React
 * logs "You seem to have overlapping act() calls."
 *
 * These warnings are cosmetic — all tests pass — and stem from a known
 * React 19 + RNTL v14 interaction where the concurrent scheduler races with
 * waitFor's polling interval.  They are suppressed here so they do not
 * obscure real console errors in CI output.  All other console.error messages
 * (including actual assertion failures and component errors) are forwarded as
 * usual.
 *
 * Verified 2026-07-20: React 19.1.0 + RNTL 14.0.1 still emit the warning
 * when the suppression is removed.  Re-verified 2026-07-20 against latest
 * stable releases (React 19.2.7, RNTL 14.0.1) — neither changelog mentions a
 * fix for this race.  Re-check once a React 19.x or RNTL 14.x release
 * explicitly fixes the concurrent-scheduler / waitFor race.
 */
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// ── Suppress spurious React 19 overlapping-act() warnings ─────────────────────

const _originalConsoleError = console.error.bind(console);
console.error = (...args: Parameters<typeof console.error>) => {
  if (typeof args[0] === 'string') {
    // Both warnings are cosmetic artifacts of the React 19 concurrent-mode
    // scheduler racing with RNTL's waitFor / act() scopes.  They carry no
    // signal about real test failures and are documented in this file's header.
    if (
      args[0].includes('overlapping act() calls') ||
      args[0].includes('not configured to support act(')
    ) {
      return;
    }
  }
  _originalConsoleError(...args);
};

// ── matchMedia polyfill (web renderer only) ────────────────────────────────
// jsdom doesn't implement matchMedia; react-native-reanimated's web build
// reads it at import time (ReducedMotion check) so *.webrender.test.tsx
// files crash on import without this.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// Component suites can load the real client with local fixture settings.
// Stop its refresh timer before React Native's storage module is torn down.
// Looking only at loaded modules avoids initializing auth in unrelated suites.
import { afterAll, jest } from '@jest/globals';

afterAll(async () => {
  const loaded = require.cache[require.resolve('./lib/supabase.ts')];
  // A lightweight test double may provide query methods only.
  await loaded?.exports?.supabase?.auth?.stopAutoRefresh?.();
});

// Most suites render one page without a navigator. The library's
// usePreventRemove() throws there; nothing can be left either, so it does
// nothing. Inside a navigator it is the real one.
jest.mock('@react-navigation/native', () => {
  const library = jest.requireActual<typeof import('@react-navigation/native')>('@react-navigation/native');
  const { useContext } = jest.requireActual<typeof import('react')>('react');
  const usePreventRemove: typeof library.usePreventRemove = (...args) => {
    if (useContext(library.NavigationRouteContext)) library.usePreventRemove(...args);
  };
  return { ...library, usePreventRemove };
});

// React Native's test setup makes performance.now() a mock, and a mock keeps a
// record of every call. React asks for the time for each part of a screen it
// draws, so a long file filled the 4 GB that Node allows and was stopped on
// GitHub (messageTarget.component.test.tsx, 175,000 calls a test). This is the
// same clock without the records; jest.spyOn(performance, 'now') works as before.
if (jest.isMockFunction(globalThis.performance?.now)) {
  const now = Date.now;
  globalThis.performance.now = () => now();
}
