/**
 * Timing probe for the Trip Detail and booking benchmark. Test-only.
 *
 * Every step is split into parts that do not overlap:
 *   dispatchMs  finding the handler and running it up to its first await
 *   renderMs    React render phase (Profiler actualDuration)
 *   layoutMs    layout effects       passiveMs  passive effects
 *   otherMs     the rest: commit, act() scheduling, microtasks, test renderer
 * `hookMs` is the screen's own hooks and is INSIDE renderMs, so never add it.
 *
 * Owner replies are mocks. No value here is a network, service or device time.
 */
import { jest } from '@jest/globals';
import React from 'react';
import { appendFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';
import { act, render } from '@testing-library/react-native';

export type Step = {
  name: string; wallMs: number; dispatchMs: number; renderMs: number; layoutMs: number;
  passiveMs: number; otherMs: number; hookMs: number; commits: number;
};
type Extra = Record<string, unknown>;

let bucket = { renderMs: 0, layoutMs: 0, passiveMs: 0, hookMs: 0, commits: 0 };
let hookDepth = 0;
let steps: Step[] = [];
let startedAt = 0;
let cpuAt = process.cpuUsage();
let load1 = 0;

// React Native's Jest setup makes performance.now a jest.fn over Date.now: whole
// milliseconds, and every reading is kept in mock.calls. React times each component
// through it, so by default the probe gives React the real clock.
// TRIP_TIMING_CLOCK=stock keeps the mock, to measure what it adds.
const appClock = globalThis.performance as unknown as { now: () => number };
const stockClock = process.env.TRIP_TIMING_CLOCK === 'stock' && 'mock' in appClock.now ? appClock.now as ReturnType<typeof jest.fn> : null;
if (!stockClock) appClock.now = () => performance.now();
let clockCallsAt = 0;
let modulesAt = 0;
const modulesLoaded = () => Object.keys(require.cache).length;

export const now = () => performance.now();
export const sinceStart = () => now() - startedAt;

/** A real hook, with its outermost calls timed. */
export function timedHook<A extends unknown[], R>(hook: (...args: A) => R): (...args: A) => R {
  return function useTimed(...args: A): R {
    const at = now();
    hookDepth += 1;
    try { return hook(...args); } finally {
      hookDepth -= 1;
      if (hookDepth === 0) bucket.hookMs += now() - at;
    }
  };
}

// onCommit and onPostCommit exist in React's development and profiling builds only, and have no public types.
const Profiler = React.Profiler as unknown as React.ComponentType<Extra>;
const profile = {
  id: 'timing',
  onRender: (_id: string, _phase: string, actual: number) => { bucket.renderMs += actual; bucket.commits += 1; },
  onCommit: (_id: string, _phase: string, effects: number) => { bucket.layoutMs += effects; },
  onPostCommit: (_id: string, _phase: string, effects: number) => { bucket.passiveMs += effects; },
};

export function beginSample() {
  steps = [];
  clockCallsAt = stockClock?.mock.calls.length ?? 0;
  modulesAt = modulesLoaded();
  load1 = loadavg()[0] ?? 0;
  cpuAt = process.cpuUsage();
  startedAt = now();
}

async function measured(name: string, work: () => Promise<number>): Promise<Step> {
  bucket = { renderMs: 0, layoutMs: 0, passiveMs: 0, hookMs: 0, commits: 0 };
  const at = now();
  const dispatchMs = await work();
  const wallMs = now() - at;
  const { renderMs, layoutMs, passiveMs } = bucket;
  const step = { name, wallMs, dispatchMs, ...bucket, otherMs: wallMs - dispatchMs - renderMs - layoutMs - passiveMs };
  steps.push(step);
  return step;
}

export const mountStep = (name: string, screen: React.ReactElement) =>
  measured(name, async () => { await render(<Profiler {...profile}>{screen}</Profiler>); return 0; });

/** `dispatch` runs inside act(), so its synchronous part ends before React renders anything. */
export const eventStep = (name: string, dispatch: () => unknown) => measured(name, async () => {
  let dispatchMs = 0;
  await act(async () => {
    const at = now();
    const settled = dispatch();
    dispatchMs = now() - at;
    await settled;
  });
  return dispatchMs;
});

/** Appends one raw line when TRIP_TIMING_OUT is set; ordinary test runs write nothing. */
export function endSample(extra: Extra) {
  const totalMs = sinceStart();
  const cpu = process.cpuUsage(cpuAt);
  const record = {
    arm: process.env.TRIP_TIMING_ARM ?? 'local', set: process.env.TRIP_TIMING_SET ?? 'local',
    round: Number(process.env.TRIP_TIMING_ROUND ?? 0), position: Number(process.env.TRIP_TIMING_POSITION ?? 0),
    totalMs, cpuMs: (cpu.user + cpu.system) / 1000, load1,
    modulesLoaded: modulesLoaded() - modulesAt, mockedClockReads: stockClock ? stockClock.mock.calls.length - clockCallsAt : null,
    ...extra, steps,
  };
  const out = process.env.TRIP_TIMING_OUT;
  if (out) {
    appendFileSync(out, `${JSON.stringify(record, (_key, value) =>
      typeof value === 'number' ? Math.round(value * 1000) / 1000 : value)}\n`);
  }
  return record;
}

/** Sample 0 is the cold one: the first mount in the process, after its modules loaded. */
export const sampleIndexes = () =>
  Array.from({ length: Math.max(2, Number(process.env.TRIP_TIMING_SAMPLES ?? 2)) }, (_, index) => index);

/** Counts and refuses every real request, so a missing mock cannot turn into network time. */
export function guardNetwork() {
  const attempts: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: unknown) => {
    attempts.push(String((input as { url?: string })?.url ?? input));
    return Promise.reject(new TypeError('the timing benchmark has no network'));
  }) as typeof fetch;
  return { attempts, restore: () => { globalThis.fetch = original; } };
}

/** Which functions run compiled. Reads stacks, so call it only after the timed samples. */
export async function compiledFunctions(run: () => Promise<unknown>): Promise<Set<string>> {
  const names = new Set<string>();
  const runtime = require('react/compiler-runtime') as { c: (size: number) => unknown };
  const real = runtime.c;
  runtime.c = size => {
    const caller = new Error().stack?.split('\n')[2]?.match(/at (?:Object\.)?(\w+)/)?.[1];
    if (caller) names.add(caller);
    return real(size);
  };
  try { await run(); } finally { runtime.c = real; }
  return names;
}
