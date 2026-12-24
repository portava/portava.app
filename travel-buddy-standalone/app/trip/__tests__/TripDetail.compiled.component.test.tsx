/**
 * The Trip screen must stay compilable by React Compiler (app.json turns it on
 * for shipped builds; Jest renders uncompiled source, so no render test notices
 * a skip). One `finally`, or a conditional inside a `try`, makes the compiler
 * skip the whole component, and every state change then re-renders every card.
 *
 * Booking checkout is checked too: compiled, a field edit re-renders that field
 * rather than the form.
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { transformFileSync } from '@babel/core';
import { act, renderHook } from '@testing-library/react-native';
import { useTripClock } from '../../../src/features/trips/shared/useTripClock.ts';
import { settleThen } from '../../../src/lib/settleThen.ts';

const ROOT = path.resolve(__dirname, '../../..');
type CompilerEvent = { kind: string; fnName?: string | null; detail?: { reason?: string; options?: { reason?: string } } };

/** Compile with Expo's own preset and caller, so the compiler version and options match Metro's. */
function compile(file: string) {
  const events: CompilerEvent[] = [];
  const preset = createRequire(path.join(ROOT, 'package.json')).resolve('babel-preset-expo');
  const caller = { name: 'metro', bundler: 'metro', platform: 'ios', supportsReactCompiler: true };
  const result = transformFileSync(path.join(ROOT, file), {
    babelrc: false, configFile: false, caller,
    presets: [[preset, { 'react-compiler': { logger: { logEvent: (_: unknown, event: CompilerEvent) => events.push(event) } } }]],
  });
  return {
    code: result?.code ?? '',
    compiled: events.filter(e => e.kind === 'CompileSuccess').map(e => e.fnName),
    skipped: events.filter(e => e.kind !== 'CompileSuccess').map(e => e.detail?.reason ?? e.detail?.options?.reason ?? e.kind),
  };
}

describe('React Compiler coverage', () => {
  it.each([
    ['app/trip/[id].tsx', 'TripDetailScreen'],
    ['app/(rent-a-buddy)/checkout.tsx', 'RentABuddyCheckout'],
  ])('%s compiles %s', (file, component) => {
    const { compiled, skipped } = compile(file);
    expect(skipped).toEqual([]);
    expect(compiled).toContain(component);
  });

  it('leaves the clock hook uncached', () => {
    expect(compile('src/features/trips/shared/useTripClock.ts').code).not.toMatch(/compiler-runtime/);
  });
});

describe('useTripClock', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('ends the trip and moves the date on the first render after midnight', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-10T23:59:00Z') });
    const trip = { status: 'active', endDate: '2026-09-10', timezone: 'UTC' };
    const { result, rerender } = await renderHook(() => useTripClock(trip));
    expect(result.current).toEqual({ todayDate: '2026-09-10', windowEnded: false, displayStatus: 'active' });
    await act(async () => { jest.setSystemTime(new Date('2026-09-11T00:01:00Z')); });
    await rerender(undefined);
    expect(result.current).toEqual({ todayDate: '2026-09-11', windowEnded: true, displayStatus: 'completed' });
  });

  it('goes by the day at the destination, which is not the one of UTC', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-10T23:30:00Z') }); // half past six in the morning of the 11th in Da Nang
    const { result } = await renderHook(() => useTripClock({ status: 'active', endDate: '2026-09-12', timezone: 'Asia/Ho_Chi_Minh' }));
    expect(result.current.todayDate).toBe('2026-09-11');
  });

  it('claims nothing about a trip that has not loaded', async () => {
    const { result } = await renderHook(() => useTripClock(null));
    expect(result.current).toMatchObject({ windowEnded: false, displayStatus: null });
  });
});

describe('settleThen', () => {
  it('finishes after success and after failure, and still reports the failure', async () => {
    const order: string[] = [];
    await settleThen(async () => { order.push('work'); }, () => { order.push('done'); });
    await expect(settleThen(async () => { throw new Error('offline'); }, () => { order.push('done'); })).rejects.toThrow('offline');
    expect(order).toEqual(['work', 'done', 'done']);
  });
});
