/**
 * Share through Telegraph in the action rail opens the share sheet of the app. Its other rows, Share Post and Copy Link, are
 * done after the sheet has gone down, so the rail may not take the sheet out before.
 * The rail, its panel, the sheet and the check of the post are real; the network and the phone's own sheets are replaced.
 */
import React from 'react';
import { Alert, Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { MediaActionRail } from '../components/MediaActionRail.tsx';
import * as actions from '../services/mediaActions.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../services/apiToken.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { unfollowUser } from '../../../services/follows.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: as on an iPhone, a sheet that is taken out of the page never reports that it has gone down.
jest.mock('react-native', () => require('../../../__fixtures__/modalDismissal.ts').withModalDismissal(jest.requireActual('react-native')));
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
jest.mock('../services/mediaActions.ts', () => ({ ...jest.requireActual('../services/mediaActions.ts'), fetchMediaActions: jest.fn() }));
// NOTE: intentionally exhaustive stubs — none of them takes part in a share.
jest.mock('../../../hooks/useMediaAnalytics.ts', () => ({ useMediaAnalytics: () => ({ record: jest.fn() }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('../../../components/PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn() }) }));

const POST = '11111111-1111-4111-8111-111111111111';
const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL, realOS = Platform.OS;
let checks: Array<() => void>;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 'login');
  const session = { access_token: observedOwnerAccessToken('me', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as never);
  checks = [];
  global.fetch = jest.fn((url: string) => (String(url).endsWith('?check=share')
    ? new Promise((resolve) => { checks.push(() => resolve({ ok: true, status: 200, json: async () => ({ id: POST, canShare: true, canRepost: true }) } as Response)); })
    : Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as Response))) as unknown as typeof fetch;
  jest.mocked(actions.fetchMediaActions).mockResolvedValue({ ok: true, data: { mediaId: POST, generatedAt: null, entityRefs: [{ kind: 'media', id: POST, label: null }],
    actions: [{ id: 'share_telegraph', label: 'Share through Telegraph', outcome: 'share', target: { method: 'POST', endpoint: '/share', params: { objectType: 'POST', objectId: POST } } }] } } as never);
  jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  jest.mocked(Share.share).mockRestore(); jest.mocked(Alert.alert).mockRestore();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: realOS });
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  await act(async () => { _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
});

const settle = async (step: () => unknown = () => {}) => { await act(async () => { await step(); await new Promise((r) => setTimeout(r, 0)); }); };
async function press(label: string) {
  await render(<MediaActionRail mediaId={POST} visible onClose={() => {}} />);
  await settle();
  await settle(() => { void fireEvent.press(screen.getByLabelText('Share through Telegraph')); });
  await settle(() => { void fireEvent.press(screen.getAllByText(label).at(-1)!); });
}
const rows: Array<[string, () => unknown[][], string[]]> = [
  ['Share Post', () => jest.mocked(Share.share).mock.calls, []],
  ['Copy Link', () => jest.mocked(Clipboard.setStringAsync).mock.calls, ['Copied']],
];

it.each(rows)('"%s" is done, and the sheet can be opened again', async (label, done, said) => {
  await press(label);
  expect(checks).toHaveLength(1); // right when the sheet has reported that it is down
  await settle(() => checks[0]!());
  expect(done()).toHaveLength(1);
  expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(said);
  expect(screen.queryByText('Copy Link')).toBeNull();
  await settle(() => { void fireEvent.press(screen.getByLabelText('Share through Telegraph')); });
  expect(screen.getByText('Copy Link')).toBeTruthy();
});

it.each(rows)('"%s" is done after an unfollow during the check, which builds the rail anew', async (label, done, said) => {
  await press(label);
  await settle(() => unfollowUser('creator'));
  await settle(() => checks[0]?.());
  await settle(() => checks[1]?.());
  expect(done()).toHaveLength(1);
  expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(said);
});
