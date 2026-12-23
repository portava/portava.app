/**
 * CompassTravelerRow — Follow and More options work independently of opening
 * the profile.
 *
 * Accessibility inventory (reviewed checker at e4c0705cf): A11Y-08. The traveler
 * card was one Pressable around Follow (line 266) and More options (282).
 * Also found while verifying: Follow used `disabled`, and a disabled Pressable
 * declines the touch, so a tap on "Following", "Requested" or a pending Follow
 * fell through to the card and opened the profile.
 *
 * Mounts the real row with synthetic travelers; services are local spies.
 *
 * Checks:
 *  - the profile, Follow and More options are separate named stops;
 *  - Follow reports pending, ignores repeated taps, and a tap on a pending or
 *    finished Follow never falls through to the profile (touch path);
 *  - a refused follow restores Follow and opens nothing;
 *  - opening the profile never follows; a private traveler offers no profile;
 *  - More options asks before reporting or blocking and never follows or navigates;
 *  - labels carry no ids.
 */
import React from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { CompassTravelerRow } from '../CompassTravelerRow.tsx';
import { fetchCompassSettings, fetchCompassTravelerMatches, type CompassTravelerResult } from '../../../services/compass.ts';
import { followUser } from '../../../services/follows.ts';
import { reportContent } from '../../../services/reports.ts';
import { blockUser } from '../../../services/blocks.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
}));
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassSettings: jest.fn(),
  fetchCompassTravelerMatches: jest.fn(),
}));
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: jest.fn(async () => null),
}));
jest.mock('../../../services/follows.ts', () => ({
  ...jest.requireActual('../../../services/follows.ts'), followUser: jest.fn(),
}));
jest.mock('../../../services/reports.ts', () => ({
  ...jest.requireActual('../../../services/reports.ts'), reportContent: jest.fn(),
}));
jest.mock('../../../services/blocks.ts', () => ({
  ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn(),
}));

const push = jest.mocked(router.push);
const follow = jest.mocked(followUser);
const report = jest.mocked(reportContent);
const block = jest.mocked(blockUser);

function traveler(userId: string, displayName: string, over: Partial<CompassTravelerResult['data']> = {}): CompassTravelerResult {
  return {
    id: userId, title: displayName, category: 'traveler', type: 'traveler', reason: 'Synthetic shared interests', city: 'Bath',
    data: { userId, username: displayName.toLowerCase(), displayName, avatarUrl: null, homeCity: 'Bath', isPrivate: false,
      verified: false, sharedInterests: [], reasonCode: 'shared', followStatus: 'not_following', ...over },
  } as CompassTravelerResult;
}
const ADA = traveler('synthetic-user-ada', 'Ada');
const SAM = traveler('synthetic-user-sam', 'Sam', { followStatus: 'following', verified: true });
const KIM = traveler('synthetic-user-kim', 'Kim', { isPrivate: true });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const button = (name: string) => screen.getByRole('button', { name });
type AlertButton = { text?: string; style?: string; onPress?: () => unknown };

async function mount() {
  await render(<CompassTravelerRow city="Bath" />);
  await screen.findByText('Ada');
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(fetchCompassSettings).mockResolvedValue({ ok: true, data: { show_people_recommendations: true } } as never);
  jest.mocked(fetchCompassTravelerMatches).mockResolvedValue({ ok: true, data: [ADA, SAM, KIM] } as never);
});
afterEach(() => jest.restoreAllMocks());

describe('CompassTravelerRow — separate profile, Follow and More options', () => {
  it('offers the profile, Follow and More options as separate named stops', async () => {
    await mount();
    for (const name of ["Open Ada's profile", 'Follow Ada', 'More options for Ada',
      "Open Sam's profile, verified", 'Following Sam', 'Request to follow Kim', 'More options for Kim']) {
      expectSeparateAction(button(name));
    }
    expect(button('Following Sam').props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    expect(button('Follow Ada').props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    // A private traveler the viewer does not follow has no profile to open.
    expect(screen.queryByRole('button', { name: /^Open Kim/ })).toBeNull();
    for (const el of screen.getAllByRole('button')) {
      expect(String(el.props.accessibilityLabel ?? '')).not.toMatch(/synthetic-/);
    }
  });

  it('Follow never opens the profile: pending is busy, and later taps do not fall through', async () => {
    const request = deferred<Awaited<ReturnType<typeof followUser>>>();
    follow.mockReturnValue(request.promise as never);
    await mount();
    const pressing = fireEvent.press(button('Follow Ada'));
    await waitFor(() => expect(button('Follow Ada').props.accessibilityState).toMatchObject({ busy: true, disabled: true }));
    expect(follow).toHaveBeenCalledWith('synthetic-user-ada');

    // A second tap on the pending button, through the touch path, lands on Follow.
    await fireEvent.press(screen.getAllByText('Follow')[0]!.parent!);
    expect(follow).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();

    await act(async () => { request.resolve({ ok: true, data: { following: true, userId: ADA.data.userId } }); });
    await pressing;
    expect(button('Following Ada').props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    // A tap on the finished "Following" button does not open the profile either.
    await fireEvent.press(screen.getAllByText('Following')[0]!.parent!);
    expect(push).not.toHaveBeenCalled();
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it('a tap on an already-followed traveler’s Following never opens the profile', async () => {
    await mount();
    const sam = button('Following Sam');
    await fireEvent.press(sam);
    expect(push).not.toHaveBeenCalled();
    expect(follow).not.toHaveBeenCalled();
  });

  it('a refused follow restores Follow and opens nothing', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    follow.mockResolvedValueOnce({ ok: false, data: null, message: 'private server detail' });
    await mount();
    await fireEvent.press(button('Follow Ada'));
    await waitFor(() => expect(button('Follow Ada').props.accessibilityState).toMatchObject({ busy: false, disabled: false }));
    expect(screen.queryByRole('button', { name: 'Following Ada' })).toBeNull();
    expect(screen.getByText('Could not confirm. Try again.')).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Ada. Could not confirm. Try again.');
    expect(screen.queryByText(/private server detail/)).toBeNull();
    expect(push).not.toHaveBeenCalled();
    follow.mockResolvedValueOnce({ ok: true, data: { following: true, userId: ADA.data.userId } });
    await fireEvent.press(button('Follow Ada'));
    await waitFor(() => expect(button('Following Ada')).toBeTruthy());
    expect(follow).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Could not confirm. Try again.')).toBeNull();
  });

  it('opening the profile never follows, by the screen-reader action or by touch', async () => {
    await mount();
    await fireEvent(button("Open Ada's profile"), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('/profile/synthetic-user-ada');
    await fireEvent.press(screen.getAllByText('Synthetic shared interests')[0]!); // Ada's card body
    expect(push).toHaveBeenCalledTimes(2);
    // A touch on a private traveler's card opens nothing, as before.
    await fireEvent.press(screen.getByText('Kim'));
    expect(push).toHaveBeenCalledTimes(2);
    expect(follow).not.toHaveBeenCalled();
  });

  it('More options asks before reporting or blocking, and never follows or opens the profile', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    report.mockResolvedValue({ ok: true } as never);
    block.mockResolvedValue({ ok: true } as never);
    await mount();

    await fireEvent.press(button('More options for Ada'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe('Ada');
    const menu = alert.mock.calls[0]![2] as AlertButton[];
    expect(menu.map((b) => b.text)).toEqual(['Report', 'Block', 'Cancel']);
    expect(report).not.toHaveBeenCalled();
    expect(block).not.toHaveBeenCalled();

    // Report → reasons; only a chosen reason reports.
    await act(async () => { menu[0]!.onPress!(); });
    const reasons = alert.mock.calls[1]![2] as AlertButton[];
    expect(reasons.map((b) => b.text)).toEqual(['Spam', 'Harassment', 'Impersonation', 'Other', 'Cancel']);
    expect(report).not.toHaveBeenCalled();
    await act(async () => { await reasons[0]!.onPress!(); });
    expect(report).toHaveBeenCalledWith({ target_type: 'user', target_id: 'synthetic-user-ada', reason_code: 'spam' });

    // Block → confirmation; only the confirmed choice blocks, and the card leaves.
    await act(async () => { menu[1]!.onPress!(); });
    const confirm = alert.mock.calls.at(-1)!;
    expect(confirm[0]).toBe('Block Ada?');
    expect(block).not.toHaveBeenCalled();
    await act(async () => { await (confirm[2] as AlertButton[])[0]!.onPress!(); });
    expect(block).toHaveBeenCalledWith('synthetic-user-ada');
    expect(screen.queryByText('Ada')).toBeNull();

    expect(follow).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('a report or a block that somebody else answers after signing in sends nothing', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const press = (call: number, text: string) => act(async () => { await (alert.mock.calls[call]![2] as AlertButton[]).find((b) => b.text === text)!.onPress!(); });
    await mount();
    await fireEvent.press(button('More options for Ada'));
    await press(0, 'Report'); await press(0, 'Block');
    setDiscoveryViewerFromSession('somebody-else');
    for (const reason of ['Spam', 'Harassment', 'Impersonation', 'Other']) await press(1, reason);
    await press(2, 'Block'); await press(0, 'Report'); await press(0, 'Block');
    expect(report).not.toHaveBeenCalled();
    expect(block).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(3);
  });
});

it.each([
  ['outgoing_pending', 'Requested to follow Kim'],
  ['friends', 'Friends with Kim'],
] as const)('renders the private %s receipt without granting profile access', async (status, label) => {
  follow.mockResolvedValueOnce({ ok: true, data: { following: false, userId: KIM.data.userId, friendRequest: true, status } });
  await mount();
  await fireEvent.press(button('Request to follow Kim'));
  expect(button(label).props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  await fireEvent.press(screen.getByText('Kim'));
  expect(screen.queryByRole('button', { name: /^Open Kim/ })).toBeNull();
  expect(push).not.toHaveBeenCalled();
});

it('uses the acknowledged relationship when the profile changed since discovery', async () => {
  follow.mockResolvedValueOnce({ ok: true, data: { following: false, userId: ADA.data.userId, friendRequest: true, status: 'outgoing_pending' } });
  await mount();
  await fireEvent.press(button('Follow Ada'));
  expect(button('Requested to follow Ada')).toBeTruthy();
  expect(screen.queryByText('Following Ada')).toBeNull();
});

it.each([
  null, { following: true }, { userId: SAM.data.userId, following: true },
  { following: false, userId: ADA.data.userId },
  { following: true, userId: ADA.data.userId, friendRequest: true, status: 'friends' as const },
])('leaves Follow retryable for a missing or conflicting confirmation %#', async (data) => {
  follow.mockResolvedValueOnce({ ok: true, data });
  await mount();
  await fireEvent.press(button('Follow Ada'));
  expect(button('Follow Ada').props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  expect(screen.getByText('Could not confirm. Try again.')).toBeTruthy();
  expect(push).not.toHaveBeenCalled();
});

it('releases a rejected follow and ignores an obsolete failure after a city change', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  follow.mockRejectedValueOnce(new Error('synthetic failure'));
  await mount();
  await fireEvent.press(button('Follow Ada'));
  expect(button('Follow Ada').props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  expect(announce).toHaveBeenCalledTimes(1);
  const old = deferred<Awaited<ReturnType<typeof followUser>>>();
  follow.mockReturnValueOnce(old.promise);
  const pending = fireEvent.press(button('Follow Ada'));
  await waitFor(() => expect(follow).toHaveBeenCalledTimes(2));
  await screen.rerender(<CompassTravelerRow city="York" />);
  await screen.findByText('Ada');
  await act(async () => { old.resolve({ ok: false, data: null }); });
  await pending;
  expect(announce).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Could not confirm. Try again.')).toBeNull();
});
