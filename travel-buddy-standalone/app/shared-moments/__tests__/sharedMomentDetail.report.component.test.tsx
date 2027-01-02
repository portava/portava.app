/**
 * Reporting a Shared Moment: from the inside, and from the outside, where only its title and description are shown.
 *
 * The page, the way to the server and the report sheet are the real ones; the server's answers and the login are played.
 */
import React from 'react';
import { cleanup, act, fireEvent, render, screen } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockId: string, mockUser: string, mockRevision: number, mockToken: string;
// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null }, router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(cb, [cb]), useLocalSearchParams: () => ({ id: mockId }),
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), SafeAreaView: jest.requireActual('react-native').View }));
// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — the real context starts auth work.
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser, sessionRevision: mockRevision }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: jest.fn(async () => mockToken) }));
// NOTE: intentionally exhaustive — the panels of a Moment have their own suites.
jest.mock('../../../src/features/sharedMoments/SharedMomentPanels.tsx', () => ({ ContributePanel: () => null, JoinRequestsPanel: () => null, MomentFeedPanel: () => null, PendingContributionsPanel: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../../src/features/sharedMoments/RoamOutingsPanel.tsx', () => ({ RoamOutingsPanel: () => null }));
let mockJoined: () => void;
// NOTE: intentionally exhaustive — as above; joining makes the page read the Moment again.
jest.mock('../../../src/features/sharedMoments/SharedMomentJoinPanel.tsx', () => ({ SharedMomentJoinPanel: ({ onJoined }: { onJoined: () => void }) => { mockJoined = onJoined; return null; } }));
const mockLoad = jest.fn(), mockPreview = jest.fn();
jest.mock('../../../src/services/sharedMoments.ts', () => ({ ...jest.requireActual('../../../src/services/sharedMoments.ts'),
  loadSharedMoment: async () => mockLoad(), getSharedMomentPreview: async () => mockPreview() }));
import SharedMomentDetailScreen from '../[id].tsx';

const ME = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const SM = '55555555-5555-4555-8555-555555555555', SECOND = '66666666-6666-4666-8666-666666666666';
const moment = (role: string | null, over: object = {}) => ({ id: mockId, title: 'Sunset at the pier', description: 'Bring a jacket', placeDayId: null, placeId: 'p1', tripId: null,
  joinPolicy: 'approval_required', status: 'active', createdAt: 'x', updatedAt: 'x', role, ...over });
const inside = (role: string, over: object = {}) => { mockLoad.mockImplementation(() => ({ ok: true, data: { moment: moment(role, over), members: [{ userId: 'o', role: 'owner' }], chat: { available: false, reason: 'No chat yet.' } } })); };
const outside = (myRole: string | null) => {
  mockLoad.mockReturnValue({ ok: false, code: 'not_member', message: 'x' });
  mockPreview.mockImplementation(() => ({ ok: true, data: { moment: moment(null), myStatus: null, myRole } }));
};
const base = process.env.EXPO_PUBLIC_API_BASE_URL, original = global.fetch;
const sent: Array<[string, unknown]> = [];
beforeEach(() => {
  mockId = SM; mockUser = ME; mockRevision = 1; mockToken = observedOwnerAccessToken(ME, 'phone');
  mockLoad.mockReset(); mockPreview.mockReset();
  setDiscoveryViewerFromSession(ME); seedObservedOwnerSession(ME, 'phone');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  sent.length = 0;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    sent.push([url, JSON.parse(String(init.body))]);
    return { ok: true, status: 201, json: async () => ({ ok: true, reportId: 'r1' }) };
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

const flags = () => screen.queryAllByRole('button', { name: 'Report this Moment' }).length;
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const details = () => screen.queryByLabelText('Additional report details (optional)')?.props.value;
const write = async () => {
  await press('Report this Moment');
  await press('Harassment or bullying');
  await press('Next');
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Additional report details (optional)'), 'half a sentence'); });
};
const THE_REPORT = ['https://api.test/api/moderation/report', { subjectType: 'shared_moment', subjectId: SM, category: 'harassment', details: 'half a sentence' }];

it.each([
  ['a member', () => inside('member'), 1], ['somebody who manages it for its owner', () => inside('manager'), 1], ['a member, when it is archived', () => inside('member', { status: 'archived' }), 1],
  ['the person whose Moment it is', () => inside('owner'), 0],
  ['somebody who may ask to join', () => outside(null), 1], ['its owner, where only the outside is shown', () => outside('owner'), 0],
  ['somebody still in it to whom it is closed', () => mockLoad.mockReturnValue({ ok: false, code: 'not_found', message: 'x', canLeave: true }), 1],
  ['somebody to whom it is not shown', () => { outside(null); mockPreview.mockReturnValue({ ok: false, code: 'not_found', message: 'x' }); }, 0],
])('%s', async (_who, stands, offered) => {
  stands();
  await render(<SharedMomentDetailScreen />);
  expect(flags()).toBe(offered);
});

it('sends the Moment, thanks for it, and offers nobody for a block', async () => {
  inside('member');
  await render(<SharedMomentDetailScreen />);
  await write();
  await press('Submit report');
  expect([sent, screen.queryAllByText('Thanks. Our team will review this.').length, screen.queryAllByText(/block/i).length]).toEqual([[THE_REPORT], 1, 0]);
  await press('Done');
  expect([screen.queryAllByText('Thanks. Our team will review this.').length, flags()]).toEqual([0, 1]);
});

it('the words stay while the page reads the Moment again', async () => {
  outside(null);
  await render(<SharedMomentDetailScreen />);
  await write();
  let answer!: () => void;
  mockLoad.mockReturnValue(new Promise((resolve) => { answer = () => resolve({ ok: false, code: 'not_found', message: 'x' }); }));
  mockPreview.mockReturnValue({ ok: false, code: 'not_found', message: 'x' });
  await act(async () => { mockJoined(); });
  expect([screen.queryAllByRole('header', { name: 'Sunset at the pier' }).length, flags(), details()]).toEqual([0, 0, 'half a sentence']); // neither its page nor its outside
  await act(async () => { answer(); });
  expect([screen.queryAllByTestId('moment-unavailable').length, details()]).toEqual([1, 'half a sentence']);
  await press('Submit report');
  expect(sent).toEqual([THE_REPORT]);
});

it.each([
  ['another Moment is opened', () => { mockId = SECOND; }],
  ['somebody else signs in', () => { mockUser = OTHER; mockRevision = 2; mockToken = observedOwnerAccessToken(OTHER, 'phone'); setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone'); }],
])('when %s, the report and its words are gone', async (_what, changes) => {
  inside('member');
  const page = await render(<SharedMomentDetailScreen />);
  await write();
  await act(async () => { changes(); });
  await page.rerender(<SharedMomentDetailScreen />);
  expect([details(), screen.queryAllByText('Report').length, sent]).toEqual([undefined, 0, []]);
  mockId = SM;
  await page.rerender(<SharedMomentDetailScreen />);
  expect([details(), flags()]).toEqual([undefined, 1]);
});
