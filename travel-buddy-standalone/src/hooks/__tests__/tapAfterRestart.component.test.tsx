/**
 * Android hands the tap that started the app to every run of the process. After a restart for another language the
 * tap must not open its screen again, least of all for somebody else who has signed in since.
 */
import type { RestartNote } from '../../i18n/ownRestart.ts';

const mockSession: { userId: string | null; sessionRevision: number; loading: boolean } = { userId: 'ann', sessionRevision: 1, loading: false };
const mockOpened: string[] = [];
const mockTap = { actionIdentifier: 'default', notification: { date: 1, request: { identifier: 'n1', content: { data: { actionUrl: '/trip/of-ann' } } } } };
let mockListenerGetsIt = false;
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: (path: string) => { mockOpened.push(`${mockSession.userId}: ${path}`); } } }));
// NOTE: intentional session stub. The root layout supplies this state.
jest.mock('../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../lib/safeNotifications.ts', () => ({
  ...jest.requireActual('../../lib/safeNotifications.ts'),
  getLastNotificationResponseAsync: async () => (mockListenerGetsIt ? null : mockTap),
  addNotificationResponseReceivedListener: (listener: (tap: unknown) => void) => {
    if (mockListenerGetsIt) void Promise.resolve().then(() => listener(mockTap));
    return { remove: () => {} };
  },
}));

const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
/** One run of the app, after what the run before has left for it. */
async function run(note: RestartNote | null) {
  jest.resetModules();
  const restart = require('../../i18n/ownRestart.ts') as typeof import('../../i18n/ownRestart.ts');
  restart.beginAfter(JSON.parse(JSON.stringify(note)));
  const { renderHook } = require('@testing-library/react-native/pure') as typeof import('@testing-library/react-native');
  const { useNotificationHandler } = require('../useNotificationHandler.ts') as typeof import('../useNotificationHandler.ts');
  const screen = await renderHook(useNotificationHandler);
  await settle();
  return { note: async () => (await restart.handOverToNextRun(true)).note, close: () => screen.unmount() };
}
beforeEach(() => { mockOpened.length = 0; Object.assign(mockSession, { userId: 'ann' }); });

it.each([['looks the last tap up', false], ['is told of it', true]])('opens a tap once, however often the app restarts itself and %s', async (_how, listenerGetsIt) => {
  mockListenerGetsIt = listenerGetsIt;
  const first = await run(null);
  expect(mockOpened).toEqual(['ann: /trip/of-ann']);
  await first.close();
  mockSession.userId = 'bob';
  const second = await run(await first.note());
  await second.close();
  await (await run(await second.note())).close();
  expect(mockOpened).toEqual(['ann: /trip/of-ann']);
});

it('still opens a tap made while signed out once more after the sign-in, over a restart too', async () => {
  mockListenerGetsIt = false;
  mockSession.userId = null;
  const first = await run(null);
  await first.close();
  mockSession.userId = 'ann';
  await (await run(await first.note())).close();
  expect(mockOpened).toEqual(['null: /trip/of-ann', 'ann: /trip/of-ann']);
});
