/**
 * Reporting somebody's Memory. The page takes the Memory from the screen whenever the app is not in front, which is also
 * so while Android's photo library is open. The report sheet and its words must outlive that, but not the account.
 *
 * The page, the way to the server and the report sheet are the real ones; the server's answers and the login are played.
 */
import React from 'react';
import { Alert, AppState, StyleSheet } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import MemoryDetailScreen from '../[id].tsx';
import { noteDiscoveryViewer, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn() },
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]), useLocalSearchParams: () => ({ id: mockId }),
}));
// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the real context starts auth work.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockUser, sessionRevision: mockRevision }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the photo library is native.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn() }) }));
// NOTE: intentionally exhaustive — each of the next four has its own suite.
jest.mock('../../../src/features/memories/actions/MemoryActionBar.tsx', () => ({ MemoryActionBar: () => null, isAutoAction: () => false }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../../src/components/stamps/StampButton.tsx', () => ({ StampButton: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../../src/features/memories/RememberTogetherPanel.tsx', () => ({ RememberTogetherPanel: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../../src/features/memories/MemoryResurfacingControl.tsx', () => ({ MemoryResurfacingControl: () => null }));

const me = '11111111-1111-4111-8111-111111111111', ana = '22222222-2222-4222-8222-222222222222', somebodyElse = '55555555-5555-4555-8555-555555555555';
const first = '33333333-3333-4333-8333-333333333333', second = '44444444-4444-4444-8444-444444444444';
let mockUser: string, mockId: string, mockToken: string, mockRevision: number, owner: string, name: string | null, shown: boolean;
const base = process.env.EXPO_PUBLIC_API_BASE_URL, original = global.fetch;
const sent: Array<{ to: string; body: unknown; as: string }> = [];
let answer: { status: number; body: unknown };
const memory = (id: string) => ({ id, ownerId: owner, owner: { id: owner, name, handle: 'ana' }, title: `Memory ${id === first ? 'one' : 'two'}`,
  visibility: 'public', state: 'published', createdAt: '2026-12-16T10:00:00Z', items: [], tags: [] });
const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Headers() });

/** The system tells the app where it stands. */
const listeners = new Set<(state: string) => void>();
const become = (state: string) => act(async () => { listeners.forEach((told) => told(state)); });
beforeEach(() => {
  mockUser = me; mockId = first; mockRevision = 1; owner = ana; name = 'Ana'; shown = true;
  setDiscoveryViewerFromSession(me); seedObservedOwnerSession(me, 'phone');
  mockToken = observedOwnerAccessToken(me, 'phone');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  sent.length = 0;
  answer = { status: 201, body: { ok: true, reportId: 'r1' } };
  global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const to = String(url).replace('https://api.test', '');
    if (init.method === 'POST') {
      sent.push({ to, body: init.body ? JSON.parse(String(init.body)) : null, as: String(new Headers(init.headers).get('authorization')) });
      return to.endsWith('/block') ? reply(200, { blocked: true, userId: ana }) : reply(answer.status, answer.body);
    }
    if (!to.startsWith('/api/memories/') || !shown) return reply(404, { error: 'not_found' });
    return reply(200, { memory: memory(to.split('/')[3].split('?')[0]) });
  }) as unknown as typeof fetch;
  listeners.clear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, told: (state: string) => void) => { listeners.add(told); return { remove: () => { listeners.delete(told); } }; }) as never);
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

const sees = (words: string) => screen.queryAllByText(words).length > 0;
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const details = () => screen.queryByLabelText('Additional report details (optional)')?.props.value;
const reports = () => sent.filter(({ to }) => to === '/api/moderation/report').map(({ body, as }) => [body, as === `Bearer ${observedOwnerAccessToken(me, 'phone')}`]);
const THE_REPORT = [{ subjectType: 'memory', subjectId: first, category: 'spam', details: 'half a sentence' }, true];
async function begin() {
  const page = await render(<MemoryDetailScreen />);
  await screen.findAllByText('Memory one');
  await press('Report this memory');
  await press('Spam');
  await press('Next');
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Additional report details (optional)'), 'half a sentence'); });
  return page;
}

it('is offered for the memory of somebody else, and not for one’s own', async () => {
  const page = await render(<MemoryDetailScreen />);
  await screen.findAllByText('Memory one');
  expect(screen.queryAllByRole('button', { name: 'Report this memory' }).length).toBe(1);
  // It stands beside the search, and each of the two also takes the touches around itself.
  const flag = screen.getByTestId('memory-report').props, search = screen.getByTestId('memory-search-entry').props;
  expect(StyleSheet.flatten(flag.style).marginLeft).toBeGreaterThanOrEqual(flag.hitSlop + search.hitSlop);
  await page.unmount();
  owner = me;
  await render(<MemoryDetailScreen />);
  await screen.findAllByText('Memory one');
  expect(screen.queryAllByRole('button', { name: 'Report this memory' }).length).toBe(0);
});

it('sends the report once, thanks for it, and offers to block the person whose memory it is', async () => {
  await begin();
  await press('Submit report');
  expect([reports(), sees('Thanks — our team will review this.'), sees('Also block Ana')]).toEqual([[THE_REPORT], true, true]);
  await press('Done');
  expect([sees('Thanks — our team will review this.'), sees('Memory one')]).toEqual([false, true]);
});

it('somebody who does not show a name is called by the handle', async () => {
  name = null;
  await begin();
  await press('Submit report');
  expect(sees('Also block @ana')).toBe(true);
});

it('a refused report is not thanked for, and its words stay', async () => {
  answer = { status: 404, body: { error: 'not_found', message: 'This content could not be found.' } };
  await begin();
  await press('Submit report');
  expect([reports().length, sees('Thanks — our team will review this.'), details(), jest.mocked(Alert.alert).mock.calls.length]).toEqual([1, false, 'half a sentence', 1]);
});

it.each([
  // The memory itself does not stay on the screen meanwhile.
  ['the photo library lies above the app', async () => { await become('inactive'); await become('background'); }, false, () => become('active')],
  // Nothing is sent until the login is back, which is so with the next request that gets through.
  ['the login cannot be renewed for a moment', () => act(async () => { noteDiscoveryViewer('anon'); }), true, async () => {
    await press('Submit report');
    expect([reports(), jest.mocked(Alert.alert).mock.calls.length]).toEqual([[], 1]);
    await act(async () => { setDiscoveryViewerFromSession(me); });
  }],
])('when %s, the words stay and can still be sent', async (_what, happens, memoryStays, ends) => {
  await begin();
  shown = false; // by now it may not be seen any more
  await happens();
  expect([details(), sees('Memory one')]).toEqual(['half a sentence', memoryStays]);
  await ends();
  expect(details()).toBe('half a sentence');
  await press('Submit report');
  expect(reports()).toEqual([THE_REPORT]);
  await press('Done');
  expect([details(), sees('Memory one')]).toEqual([undefined, false]);
});

it('whoever is blocked from the sheet is not shown any longer once it is closed', async () => {
  await begin();
  await press('Submit report');
  shown = false; // the server does not show their things any more
  await press('Also block Ana');
  expect(sent.map(({ to }) => to)).toEqual(['/api/moderation/report', `/api/users/${ana}/block`]);
  await press('Done');
  expect([sees('Thanks — our team will review this.'), sees('Memory one')]).toEqual([false, false]);
});

it.each([
  ['another memory is opened', () => { mockId = second; }],
  ['somebody else signs in', () => {
    mockUser = somebodyElse; mockRevision = 2;
    setDiscoveryViewerFromSession(mockUser);
    mockToken = observedOwnerAccessToken(mockUser, 'phone');
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockUser, 'phone'));
  }],
])('when %s, the report and its words are gone, also when one comes back', async (_what, changes) => {
  const page = await begin();
  await act(async () => { changes(); });
  await page.rerender(<MemoryDetailScreen />);
  expect([details(), sees('Report'), reports()]).toEqual([undefined, false, []]);
  mockId = first;
  await page.rerender(<MemoryDetailScreen />);
  await screen.findAllByText('Memory one');
  expect([details(), sees('Report')]).toEqual([undefined, false]);
});
