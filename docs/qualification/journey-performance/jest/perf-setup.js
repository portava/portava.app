'use strict';
/*
 * Journey probe runtime (setupFiles entry, probe mode only).
 *
 * Records, between begin() and end():
 *   - every React commit of the rendered tree (wall time + Profiler actualDuration),
 *   - the first commit at which each named stop condition became true,
 *   - every call of a watched mock owner (issue time, settle time, outcome, args),
 *   - process CPU time, event-loop utilisation and the 1-minute load average.
 * One NDJSON line per sample is appended to $JOURNEY_PERF_OUT.
 * It never changes what a mock returns or when it settles.
 */
const { performance } = require('node:perf_hooks');
const fs = require('node:fs');
const os = require('node:os');

const OUT = process.env.JOURNEY_PERF_OUT;
const st = { active: false, commits: [], calls: [], marks: [] };
const now = () => performance.now();

function safeArgs(args) {
  try {
    return JSON.parse(JSON.stringify(args, (k, v) => (typeof v === 'function' ? '[fn]' : v)));
  } catch {
    return '[unserializable]';
  }
}

function evaluate(fn) {
  try { return fn() ? true : false; } catch { return undefined; }
}

// Opt-in (JOURNEY_COUNT_INTL=1): count date formatters built and Date#toLocaleString calls per sample.
// Attribution only; the wrappers add a function call per use, so timings from such runs are not reported.
const intl = { built: 0, toLocaleString: 0 };
if (process.env.JOURNEY_COUNT_INTL === '1' && typeof Intl !== 'undefined') {
  const Real = Intl.DateTimeFormat;
  const Counting = function DateTimeFormat(...args) { intl.built += 1; return new Real(...args); };
  Object.setPrototypeOf(Counting, Real);
  Counting.prototype = Real.prototype;
  Intl.DateTimeFormat = Counting;
  const toLocale = Date.prototype.toLocaleString;
  Date.prototype.toLocaleString = function toLocaleString(...args) { intl.toLocaleString += 1; return toLocale.apply(this, args); };
}

const api = {
  begin(meta, conditions) {
    intl.built = 0;
    intl.toLocaleString = 0;
    st.active = true;
    st.meta = meta;
    st.conditions = conditions || {};
    st.first = {};
    st.lastFalse = {};
    st.commits = [];
    st.calls = [];
    st.marks = [];
    st.load = os.loadavg();
    st.elu0 = performance.eventLoopUtilization();
    st.cpu0 = process.cpuUsage();
    st.t0 = now();
  },
  commit(actualDuration, phase) {
    if (!st.active) return;
    const t = now() - st.t0;
    const index = st.commits.length;
    st.commits.push({ t, renderMs: actualDuration, phase });
    for (const [name, fn] of Object.entries(st.conditions)) {
      if (st.first[name]) continue;
      const v = evaluate(fn);
      if (v === true) st.first[name] = { commit: index, t, how: 'at-commit' };
      else if (v === false) st.lastFalse[name] = index;
    }
  },
  mark(name) {
    if (st.active) st.marks.push({ name, t: now() - st.t0 });
  },
  watch(name, fn) {
    if (!fn || !fn.mock || !Array.isArray(fn.mock.calls)) return;
    const state = fn.mock;
    const calls = state.calls;
    if (Object.prototype.hasOwnProperty.call(calls, '__journeyWatched')) return;
    const push = calls.push;
    Object.defineProperty(calls, '__journeyWatched', { value: true, enumerable: false });
    Object.defineProperty(calls, 'push', {
      enumerable: false,
      configurable: true,
      value: function journeyPush(args) {
        if (st.active) {
          const rec = { name, t: now() - st.t0, args: safeArgs(args) };
          st.calls.push(rec);
          const results = state.results;
          const index = results.length; // jest-mock pushes the result entry right after the call
          queueMicrotask(() => {
            const r = results[index];
            if (!r) { rec.outcome = 'unknown'; return; }
            if (r.type === 'return' && r.value && typeof r.value.then === 'function') {
              r.value.then(
                () => { rec.settledT = now() - st.t0; rec.outcome = 'fulfilled'; },
                () => { rec.settledT = now() - st.t0; rec.outcome = 'rejected'; },
              );
            } else {
              rec.settledT = rec.t;
              rec.outcome = r.type;
            }
          });
        }
        return push.apply(this, arguments);
      },
    });
  },
  watchModule(label, mod, isMock) {
    if (!mod) return;
    for (const key of Object.keys(mod)) {
      let v;
      try { v = mod[key]; } catch { continue; }
      if (typeof v === 'function' && isMock(v)) api.watch(label + '#' + key, v);
    }
  },
  watchAll(label, obj, isMock) {
    api.watchModule(label, obj, isMock);
    return obj;
  },
  end(extra) {
    const elapsed = now() - st.t0;
    const cpu = process.cpuUsage(st.cpu0);
    const elu = performance.eventLoopUtilization(st.elu0);
    for (const [name, fn] of Object.entries(st.conditions)) {
      if (st.first[name]) continue;
      const v = evaluate(fn);
      if (v === true) {
        // Not checkable (or false) at earlier commits: it became true at the first
        // commit after the last commit where it was observed false.
        const i = (st.lastFalse[name] ?? -1) + 1;
        const c = st.commits[i];
        st.first[name] = c ? { commit: i, t: c.t, how: 'after-last-false-commit' } : { commit: null, t: elapsed, how: 'at-stop' };
      } else {
        st.first[name] = null;
      }
    }
    const seen = new Map();
    let duplicates = 0;
    for (const c of st.calls) {
      const key = c.name + ' ' + JSON.stringify(c.args);
      if (seen.has(key)) { duplicates += 1; c.duplicate = true; }
      seen.set(key, true);
    }
    const renderMs = st.commits.reduce((s, c) => s + (typeof c.renderMs === 'number' ? c.renderMs : 0), 0);
    const record = {
      ...st.meta,
      elapsedMs: elapsed,
      cpuUserMs: cpu.user / 1000,
      cpuSystemMs: cpu.system / 1000,
      eventLoopUtilization: elu.utilization,
      load1: st.load[0],
      load5: st.load[1],
      commits: st.commits.length,
      renderMs,
      commitLog: st.commits,
      conditions: st.first,
      calls: st.calls,
      ownerCallsTotal: st.calls.length,
      duplicateCalls: duplicates,
      marks: st.marks,
      ...(process.env.JOURNEY_COUNT_INTL === '1' ? { intlFormattersBuilt: intl.built, toLocaleStringCalls: intl.toLocaleString } : {}),
      ...(extra || {}),
    };
    st.active = false;
    if (OUT) fs.appendFileSync(OUT, JSON.stringify(record) + '\n');
    return record;
  },
};

globalThis.__journeyPerf = api;
