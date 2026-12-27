/** The timing file: only in a build made for measuring, only on the phone, no content. */
import { renderHook } from '@testing-library/react-native';
import { useContentTiming } from '../deviceTiming.ts';

const mockFiles = new Map<string, string>();
const mockDisk = { full: false };
// NOTE: only the three legacy members the recorder uses, over a map.
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///caches/',
  readAsStringAsync: async (uri: string) => {
    if (!mockFiles.has(uri)) throw new Error('no such file');
    return mockFiles.get(uri);
  },
  writeAsStringAsync: async (uri: string, text: string) => {
    if (mockDisk.full) throw new Error('disk full');
    mockFiles.set(uri, text);
  },
}));

const FILE = 'file:///caches/device-timing.json';
const dev = globalThis as unknown as { __DEV__: boolean };
/** A new start of the app: the module is loaded anew, the file stays. */
function launch(): typeof import('../deviceTiming.ts') {
  let loaded!: typeof import('../deviceTiming.ts');
  jest.isolateModules(() => { loaded = require('../deviceTiming.ts'); });
  return loaded;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 120));
const rows = () => JSON.parse(mockFiles.get(FILE) ?? '[]');

let fetchSpy: jest.SpyInstance, logSpy: jest.SpyInstance;
beforeEach(() => {
  mockFiles.clear(); dev.__DEV__ = false;
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({} as Response);
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { dev.__DEV__ = true; delete process.env.EXPO_PUBLIC_DEVICE_TIMING; jest.restoreAllMocks(); });

it.each([undefined, '', '0', 'true'])('writes nothing when the build variable is %p', async value => {
  if (value !== undefined) process.env.EXPO_PUBLIC_DEVICE_TIMING = value;
  const timing = launch();
  expect(timing.deviceTimingOn()).toBe(false);
  timing.recordScreen('Inbox', 'cold', 'saved', Date.now());
  await settle();
  expect(mockFiles.size).toBe(0);
});

it('writes screen, kind and time to one file on the phone, and sends nothing', async () => {
  process.env.EXPO_PUBLIC_DEVICE_TIMING = '1';
  const first = launch();
  first.recordScreen('Inbox', 'cold', 'saved', Date.now() - 100);
  first.recordScreen('Telegraph', 'cold', 'any', Date.now() - 250);
  await settle();
  expect(rows().map((r: { screen: string }) => r.screen)).toEqual(['Inbox', 'Telegraph']);
  expect(Object.keys(rows()[0]).sort()).toEqual(['launch', 'ms', 'open', 'screen', 'sinceJsMs', 'source']);
  expect(rows()[0].ms).toBeGreaterThanOrEqual(100);
  expect(rows()[1].ms).toBeGreaterThanOrEqual(250);

  // Ending and opening the app again adds to the same file under a new launch.
  const second = launch();
  second.recordScreen('Inbox', 'cold', 'saved', Date.now());
  await settle();
  expect(rows()).toHaveLength(3);
  expect(rows()[2].launch).not.toBe(rows()[0].launch);
  expect([...mockFiles.keys()]).toEqual([FILE]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(logSpy).not.toHaveBeenCalled();
});

it('counts until the content is drawn, not until it was asked for', async () => {
  process.env.EXPO_PUBLIC_DEVICE_TIMING = '1';
  const frames: Array<() => void> = [];
  jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => { frames.push(() => cb(0)); return 1; });
  const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
  const timing = launch();
  timing.recordScreen('Inbox', 'cold', 'saved', 9_900);
  now.mockReturnValue(10_050); frames.shift()!();
  now.mockReturnValue(10_066); frames.shift()!();
  await settle();
  expect(rows()[0].ms).toBe(166);
});

it('content that was in memory at the first frame is marked so, and only the first content counts', async () => {
  process.env.EXPO_PUBLIC_DEVICE_TIMING = '1';
  const late = await renderHook((p: { shown: boolean }) => useContentTiming('Late', p.shown), { initialProps: { shown: false } });
  await settle();
  expect(rows()).toEqual([]);
  await late.rerender({ shown: true }); await late.rerender({ shown: false }); await late.rerender({ shown: true });
  await renderHook(() => useContentTiming('Early', true));
  await settle();
  expect(rows().map((r: { screen: string; source: string }) => [r.screen, r.source])).toEqual([['Late', 'any'], ['Early', 'memory']]);
});

it('leaves out a time that has no start, and a file that cannot be written breaks nothing', async () => {
  process.env.EXPO_PUBLIC_DEVICE_TIMING = '1';
  const timing = launch();
  timing.recordScreen('Pulse', 'cold', 'any', 0);
  await settle();
  expect(mockFiles.size).toBe(0);
  mockDisk.full = true;
  timing.recordScreen('Pulse', 'cold', 'any', Date.now());
  await settle();
  mockDisk.full = false;
  timing.recordScreen('Trips', 'cold', 'any', Date.now());
  await settle();
  expect(rows().map((r: { screen: string }) => r.screen)).toEqual(['Pulse', 'Trips']);
});
