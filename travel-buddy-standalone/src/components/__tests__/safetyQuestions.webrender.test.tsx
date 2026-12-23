/**
 * The safety acts of the app in a browser: each question is really seen, and its
 * answer really acts. Real react-native-web and the real screens; only what goes
 * to the server is replaced. Before lib/webAlert.ts every one of them was silent.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// A call for help goes by the login, so somebody is really signed in: the real observer, a synthetic account.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/circle.ts', () => ({ ...jest.requireActual('../../services/circle.ts'), postNeedHelp: jest.fn() }));
jest.mock('../../services/blocks.ts', () => ({ ...jest.requireActual('../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../services/reports.ts', () => ({ ...jest.requireActual('../../services/reports.ts'), reportContent: jest.fn() }));
jest.mock('../../services/friends.ts', () => ({ ...jest.requireActual('../../services/friends.ts'), getCircleMembers: jest.fn(), removeCircleMember: jest.fn() }));
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  ...jest.requireActual('../../context/BlockedIdsContext.tsx'), useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));
// NOTE: intentionally exhaustive — the real hook reads the network; the question of TripPage is the subject.
jest.mock('../../hooks/useTripSavedPlaces.ts', () => ({ useTripSavedPlaces: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn(), useRouter: () => ({ push: jest.fn() }) }));
// NOTE: intentional stub — needs native crypto and is not under test here.
jest.mock('../../screens/SafetyNumberScreen', () => ({ SafetyNumberScreen: () => null }));

import { installWebAlert } from '../../lib/webAlert.ts';
import { WebAlertHost } from '../WebAlertHost.tsx';
import { CheckInActions } from '../circle/CheckInActions.tsx';
import { CircleMemberRow } from '../circle/CircleMemberRow.tsx';
import { MyCircleMembersPanel } from '../circle/MyCircleMembersPanel.tsx';
import { ThreadSafetySheet } from '../ThreadSafetySheet.tsx';
import { TripSavedPlacesSection } from '../TripPage.tsx';
import { postNeedHelp } from '../../services/circle.ts';
import { blockUser } from '../../services/blocks.ts';
import { reportContent } from '../../services/reports.ts';
import { getCircleMembers, removeCircleMember } from '../../services/friends.ts';
import { useTripSavedPlaces } from '../../hooks/useTripSavedPlaces.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

let root: Root;
let container: HTMLDivElement;
beforeAll(() => { installWebAlert(); setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 'web'); });
beforeEach(() => {
  jest.clearAllMocks();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const show = (node: React.ReactNode) => act(async () => { root.render(<><WebAlertHost />{node}</>); });
const question = () => document.querySelector<HTMLElement>('[data-testid="web-alert"]');
const choices = () => Array.from((question()?.querySelectorAll<HTMLElement>('[role="button"]') ?? []));
const answer = (text: string) => act(async () => { choices().find((choice) => choice.textContent === text)!.click(); });
const click = (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
/** A row of a sheet, pressed by its words. */
const clickText = (text: string) => act(async () => {
  Array.from(document.querySelectorAll<HTMLElement>('[dir="auto"]')).find((node) => node.textContent === text)!.click();
});

describe('"I need help" in a circle', () => {
  const help = (isHost: boolean, onNeedHelp: () => void) => show(
    <CheckInActions contextType="trip" contextId="t1" onCheckInComplete={() => {}} onNeedHelp={onNeedHelp} isHost={isHost} />,
  );

  it('asks a member, alerts the host, and says so', async () => {
    jest.mocked(postNeedHelp).mockResolvedValue({ ok: true, data: { acknowledged: true } } as never);
    const safeReturn = jest.fn();
    await help(false, safeReturn);
    await click('[data-testid="circle-need-help"]');
    expect(choices().map((choice) => choice.textContent)).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
    expect(postNeedHelp).not.toHaveBeenCalled();
    await answer('Alert the host');
    expect(postNeedHelp).toHaveBeenCalledWith('trip', 't1', undefined, expect.objectContaining({ ownerId: 'me' }));
    expect(question()!.textContent).toContain('Alerting your host');
    await answer('OK');
    await click('[data-testid="circle-need-help"]');
    await answer('Open Safe Return');
    expect(safeReturn).toHaveBeenCalledTimes(1);
  });

  it('says that an alert was not sent, and tries again', async () => {
    jest.mocked(postNeedHelp).mockResolvedValue({ ok: true, data: { acknowledged: true } } as never)
      .mockResolvedValueOnce({ ok: false, error: 'db_error', status: 500 } as never);
    await help(false, jest.fn());
    await click('[data-testid="circle-need-help"]');
    await answer('Alert the host');
    expect(question()!.textContent).toContain('Alert not sent');
    await answer('Try Again');
    expect(postNeedHelp).toHaveBeenCalledTimes(2);
    await answer('OK');
  });

  it('asks a host', async () => {
    const safeReturn = jest.fn();
    await help(true, safeReturn);
    await click('[data-testid="circle-need-help"]');
    await answer('Open Safe Return');
    expect(safeReturn).toHaveBeenCalledTimes(1);
  });
});

describe('a member of a circle', () => {
  const row = () => show(<CircleMemberRow member={{
    userId: 'b', username: 'bea', displayName: 'Bea', avatarUrl: null, status: 'active',
    statusLabel: null, visibilityMode: 'city_only', freshnessLabel: 'now', lastUpdatedAt: null,
    approximateLabel: null, venueLabel: null, publicLat: null, publicLng: null, isStale: false,
    canMessage: false, canViewProfile: true, safetyActionsAllowed: true, presenceAbsent: false,
  }} />);

  it('is reported', async () => {
    jest.mocked(reportContent).mockResolvedValue({ ok: true } as never);
    await row();
    await click('[aria-label="More actions for Bea"]');
    await answer('Report');
    await answer('Harassment');
    expect(reportContent).toHaveBeenCalledWith({ target_type: 'user', target_id: 'b', reason_code: 'harassment' });
    expect(question()!.textContent).toContain('Report sent');
    await answer('OK');
  });

  it('is blocked, and not when the question is cancelled', async () => {
    jest.mocked(blockUser).mockResolvedValue({ ok: true });
    await row();
    for (const [last, times] of [['Cancel', 0], ['Block', 1]] as const) {
      await click('[aria-label="More actions for Bea"]');
      await answer('Block');
      expect(question()!.textContent).toContain('Block Bea?');
      await answer(last);
      expect(blockUser).toHaveBeenCalledTimes(times);
    }
    expect(container.textContent).not.toContain('Bea');
  });

  it('is removed from the trusted circle', async () => {
    jest.mocked(getCircleMembers).mockResolvedValue({ ok: true, data: { members: [{ id: 'b', handle: 'bea', name: null, avatarUrl: null }] } } as never);
    jest.mocked(removeCircleMember).mockResolvedValue({ ok: true, data: { status: 'removed', memberId: 'b' } } as never);
    await show(<MyCircleMembersPanel ownerId="me" />);
    await click('[data-testid="circle-remove-b"]');
    expect(removeCircleMember).not.toHaveBeenCalled();
    await answer('Remove');
    expect(removeCircleMember).toHaveBeenCalledWith('me', 'b');
  });
});

it.each([
  ['Block user', 'Block', 'direct', 'onBlock'],
  ['Leave group', 'Leave', 'group', 'onLeave'],
  ['Delete for me', 'Delete', 'group', 'onDeleteForMe'],
  ['Report conversation', 'Report', 'group', 'onReport'],
] as const)('chat settings: "%s" asks after the sheet has closed, and acts', async (rowText, yes, threadType, name) => {
  const did = jest.fn().mockResolvedValue(undefined);
  function Chat() {
    const [open, setOpen] = React.useState(true);
    return <ThreadSafetySheet visible={open} onClose={() => setOpen(false)} threadType={threadType} otherUserId="b" otherUserName="Bea"
      isMuted={false} onToggleMute={async () => {}} hideAiSuggestions={false} onToggleHideAi={() => {}} {...{ [name]: did }} />;
  }
  await show(<Chat />);
  await clickText(rowText);
  expect(choices().map((choice) => choice.textContent)).toEqual(['Cancel', yes]);
  expect(did).not.toHaveBeenCalled();
  await answer(yes);
  expect(did).toHaveBeenCalledTimes(1);
});

it('"Clear all" of the saved places of a trip asks, and clears', async () => {
  const clearAll = jest.fn().mockResolvedValue(undefined);
  jest.mocked(useTripSavedPlaces).mockReturnValue({
    places: [{ id: 'p', name: 'Place', category: 'food', savedAt: 1, address: null, type: null }],
    loading: false, error: null, syncLabel: null, toggle: jest.fn(), clearAll, remove: jest.fn(), refresh: jest.fn(),
  } as never);
  await show(<TripSavedPlacesSection tripId="t1" />);
  await clickText('Clear all');
  expect(question()!.textContent).toContain('Clear all saved places?');
  expect(clearAll).not.toHaveBeenCalled();
  await answer('Clear all');
  expect(clearAll).toHaveBeenCalledTimes(1);
});
