/**
 * Every state of /shared-moments/:id has a way out, with and without history.
 *
 * The root Stack hides headers, and a Moment opened from a shared link is the
 * only screen in the stack. The Stack.Screen double below therefore draws what
 * the library's header draws. Native: whatever `headerLeft` returns, else its own
 * Back when a screen sits underneath. Web: its own Back only without a `headerLeft`.
 */
import React from 'react';
import { Alert, Platform } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

const mockNav = { stack: [] as string[], focused: true, listeners: new Set<() => void>() };
// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  const { Platform: P, Pressable, Text, View } = jest.requireActual('react-native');
  const router = {
    push: jest.fn(),
    canGoBack: () => mockNav.stack.length > 1,
    back: jest.fn(() => { if (mockNav.stack.length > 1) mockNav.stack.pop(); }),
    replace: jest.fn((href: string) => { mockNav.stack.splice(-1, 1, href); }),
  };
  return {
    router,
    Stack: { Screen: ({ options }: { options: { title?: string; headerShown?: boolean; headerLeft?: (props: { canGoBack: boolean }) => React.ReactNode } }) => {
      if (!options?.headerShown) return null;
      const canGoBack = router.canGoBack();
      const left = options.headerLeft?.({ canGoBack }) ?? null;
      return (
        <View testID="native-header">
          {left ?? (canGoBack && (P.OS !== 'web' || !options.headerLeft) ? <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} /> : null)}
          <Text>{options.title}</Text>
        </View>
      );
    } },
    useLocalSearchParams: () => ({ id: '55555555-5555-4555-8555-555555555555' }),
    useFocusEffect: (cb: () => void) => {
      const focused = R.useSyncExternalStore(
        (fn: () => void) => { mockNav.listeners.add(fn); return () => mockNav.listeners.delete(fn); },
        () => mockNav.focused,
      );
      R.useEffect(() => (focused ? cb() : undefined), [cb, focused]);
    },
  };
});
jest.mock('react-native-safe-area-context', () => {
  const { View: V } = jest.requireActual('react-native');
  return { ...jest.requireActual('react-native-safe-area-context'), SafeAreaView: V, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
// NOTE: intentionally exhaustive — CachedImage resolves through expo-image.
jest.mock('../../../src/components/CachedImage.tsx', () => ({ CachedImage: () => null }));
jest.mock('../../../src/services/sharedMoments.ts', () => ({
  ...jest.requireActual('../../../src/services/sharedMoments.ts'),
  loadSharedMoment: jest.fn(), getSharedMomentPreview: jest.fn(), leaveSharedMoment: jest.fn(), leaveAndTakeBack: jest.fn(),
  loadSharedMomentFeed: jest.fn(async () => ({ ok: true, data: { items: [], nextCursor: null } })),
  listPendingSharedMomentContributions: jest.fn(async () => ({ ok: true, data: [] })),
  listSharedMomentJoinRequests: jest.fn(async () => ({ ok: true, data: [] })),
  listContributablePosts: jest.fn(async () => ({ ok: true, data: [] })),
}));
import { router } from 'expo-router';
import { getSharedMomentPreview, leaveAndTakeBack, leaveSharedMoment, loadSharedMoment } from '../../../src/services/sharedMoments.ts';
import SharedMomentDetailScreen from '../[id].tsx';

const SM = '55555555-5555-4555-8555-555555555555';
const HERE = `/shared-moments/${SM}`;
const load = loadSharedMoment as jest.Mock;
const preview = getSharedMomentPreview as jest.Mock;
const leave = leaveSharedMoment as jest.Mock;
const takeBack = leaveAndTakeBack as jest.Mock;
const moment = (role: string | null) => ({
  id: SM, title: 'Sunset at the pier', description: null, placeDayId: null, placeId: 'p1', tripId: null,
  joinPolicy: 'approval_required', status: 'active', createdAt: 'x', updatedAt: 'x', role,
});
const member = { ok: true, data: { moment: moment('member'), members: [{ userId: 'o', role: 'owner' }], chat: { available: false, reason: 'No chat yet.' } } };
const notMember = { ok: false, code: 'not_member', message: 'x' };

const CLOSED = { ok: false, code: 'not_found', message: 'x', canLeave: true };

const STACKS = {
  'with history': { before: ['/wall', '/place/p1/moments', HERE], after: ['/wall', '/place/p1/moments'] },
  'on an empty stack': { before: [HERE], after: ['/(tabs)/'] },
};
type Opened = keyof typeof STACKS;
const opened = Object.keys(STACKS) as Opened[];
const start = (how: Opened) => { mockNav.stack = [...STACKS[how].before]; };

async function setFocused(value: boolean) {
  await act(async () => { mockNav.focused = value; mockNav.listeners.forEach((fn) => fn()); });
}

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  load.mockReset(); preview.mockReset(); leave.mockReset(); takeBack.mockReset();
  mockNav.focused = true;
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());
/** Answers the question "Leave this Moment?" with Leave. Nothing was sent before that. */
async function agreeToLeave() {
  expect(leave).not.toHaveBeenCalled();
  const [title, , choices] = alertSpy.mock.calls.pop()!;
  expect(title).toBe('Leave this Moment?');
  await act(async () => { choices[1].onPress(); });
}

const STATES: Record<string, { arrange: () => void; settled: () => Promise<unknown> }> = {
  'a pending read': {
    arrange: () => { load.mockReturnValue(new Promise(() => {})); },
    settled: async () => expect(screen.queryByText('Couldn’t open this Moment')).toBeNull(),
  },
  'a failed read': {
    arrange: () => { load.mockResolvedValue({ ok: false, code: 'network', message: 'You appear to be offline.' }); },
    settled: () => screen.findByText('You appear to be offline.'),
  },
  'an unavailable Moment': {
    arrange: () => { load.mockResolvedValue(notMember); preview.mockResolvedValue({ ok: false, code: 'not_found', message: 'x' }); },
    settled: () => screen.findByTestId('moment-unavailable'),
  },
  'a Moment that is closed to somebody still in it': {
    arrange: () => { load.mockResolvedValue(CLOSED); },
    settled: () => screen.findByTestId('moment-closed'),
  },
  'a preview': {
    arrange: () => { load.mockResolvedValue(notMember); preview.mockResolvedValue({ ok: true, data: { moment: moment(null), myStatus: 'invited', myRole: null } }); },
    settled: () => screen.findByText('You were invited to this Moment'),
  },
  'the detail': {
    arrange: () => { load.mockResolvedValue(member); },
    settled: () => screen.findByTestId('moment-member-view'),
  },
};

describe.each(opened)('opened %s', (how) => {
  it.each(Object.keys(STATES))('Back leaves %s once', async (name) => {
    start(how);
    STATES[name].arrange();
    await render(<SharedMomentDetailScreen />);
    await STATES[name].settled();
    expect(screen.getAllByTestId('native-header')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockNav.stack).toEqual(STACKS[how].after);
  });

  it('Leave waits for the acknowledgement, then exits once', async () => {
    start(how);
    load.mockResolvedValue(member);
    let acknowledge!: (ok: boolean) => void;
    leave.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
    await render(<SharedMomentDetailScreen />);
    const button = await screen.findByRole('button', { name: 'Leave Moment' });
    await act(async () => { void fireEvent.press(button); });
    await agreeToLeave();
    expect(leave).toHaveBeenCalledWith(SM);
    expect(mockNav.stack).toEqual(STACKS[how].before);
    await act(async () => { acknowledge(true); });
    expect(mockNav.stack).toEqual(STACKS[how].after);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('Leave also works where the Moment is closed, and nothing else is asked about it', async () => {
    start(how);
    load.mockResolvedValue(CLOSED);
    leave.mockResolvedValue(true);
    await render(<SharedMomentDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Leave Moment' }));
    await agreeToLeave();
    expect(leave).toHaveBeenCalledWith(SM);
    expect(preview).not.toHaveBeenCalled();
    expect(mockNav.stack).toEqual(STACKS[how].after);
  });

  it('a refused Leave stays and says so', async () => {
    start(how);
    load.mockResolvedValue(member);
    leave.mockResolvedValue(false);
    await render(<SharedMomentDetailScreen />);
    await fireEvent.press(await screen.findByText('Leave Moment'));
    await agreeToLeave();
    expect(mockNav.stack).toEqual(STACKS[how].before);
    expect(alertSpy).toHaveBeenCalledWith('Couldn’t leave Moment');
    expect(screen.getByTestId('moment-member-view')).toBeTruthy();
  });

  it('Retry after a failed read opens the Moment without navigating', async () => {
    start(how);
    load.mockResolvedValueOnce({ ok: false, code: 'network', message: 'You appear to be offline.' }).mockResolvedValueOnce(member);
    await render(<SharedMomentDetailScreen />);
    await fireEvent.press(await screen.findByTestId('moment-retry'));
    expect(await screen.findByTestId('moment-member-view')).toBeTruthy();
    expect(mockNav.stack).toEqual(STACKS[how].before);
  });
});

it.each(opened)('the web header keeps one Back, opened %s', async (how) => {
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  try {
    start(how);
    load.mockResolvedValue(member);
    await render(<SharedMomentDetailScreen />);
    await screen.findByTestId('moment-member-view');
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockNav.stack).toEqual(STACKS[how].after);
  } finally { os.restore(); }
});

it('an acknowledgement after the person already left does not go back again', async () => {
  start('with history');
  load.mockResolvedValue(member);
  let acknowledge!: (ok: boolean) => void;
  leave.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
  const view = await render(<SharedMomentDetailScreen />);
  const button = await screen.findByText('Leave Moment');
  await act(async () => { void fireEvent.press(button); });
  await agreeToLeave();
  await act(async () => { router.back(); });
  await view.unmount();
  await act(async () => { acknowledge(true); });
  expect(mockNav.stack).toEqual(['/wall', '/place/p1/moments']);
});

it('an acknowledgement under another screen exits only when the Moment is in front again', async () => {
  start('with history');
  load.mockResolvedValue(member);
  let acknowledge!: (ok: boolean) => void;
  leave.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
  await render(<SharedMomentDetailScreen />);
  const button = await screen.findByText('Leave Moment');
  await act(async () => { void fireEvent.press(button); });
  await agreeToLeave();
  mockNav.stack.push('/roam/outing');
  await setFocused(false);
  await act(async () => { acknowledge(true); });
  expect(mockNav.stack).toEqual(['/wall', '/place/p1/moments', HERE, '/roam/outing']);
  mockNav.stack.pop();
  await setFocused(true);
  expect(mockNav.stack).toEqual(['/wall', '/place/p1/moments']);
});

it('Leave asks first, and staying sends nothing', async () => {
  start('with history');
  load.mockResolvedValue(member);
  await render(<SharedMomentDetailScreen />);
  await fireEvent.press(await screen.findByText('Leave Moment'));
  const [, , choices] = alertSpy.mock.calls[0];
  expect(choices.map((c: { text: string }) => c.text)).toEqual(['Stay', 'Leave', 'Leave and take back what I added']);
  expect(choices[0].onPress).toBeUndefined();
  expect(leave).not.toHaveBeenCalled();
  expect(takeBack).not.toHaveBeenCalled();
  expect(screen.getByTestId('moment-member-view')).toBeTruthy();
});

describe.each([['a member', member], ['somebody to whom it is closed', CLOSED]] as const)('%s', (_who, answer) => {
  it.each([
    ['done', '/place/p1/moments', []],
    ['left', '/place/p1/moments', ['You left this Moment']], // an older server: they are out, what they added is not
    ['failed', HERE, ['Couldn’t leave Moment']],
  ])('leaves and takes back what they added: %s', async (outcome, top, told) => {
    start('with history');
    load.mockResolvedValue(answer);
    takeBack.mockResolvedValue(outcome);
    await render(<SharedMomentDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Leave Moment' }));
    const [, , choices] = alertSpy.mock.calls.pop()!;
    await act(async () => { choices[2].onPress(); });
    expect(takeBack).toHaveBeenCalledWith(SM);
    expect(leave).not.toHaveBeenCalled();
    expect(mockNav.stack.at(-1)).toBe(top);
    expect(alertSpy.mock.calls.map((c) => c[0])).toEqual(told);
  });

  it('a second Leave while the first is on its way is not sent, and one after a refusal is', async () => {
    start('with history');
    load.mockResolvedValue(answer);
    let acknowledge!: (ok: boolean) => void;
    leave.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
    await render(<SharedMomentDetailScreen />);
    const press = async () => { await fireEvent.press(await screen.findByRole('button', { name: 'Leave Moment' })); };
    await press(); await press(); // two questions, before either was answered
    const [first, second] = alertSpy.mock.calls.splice(0).map((c) => c[2][1].onPress);
    await act(async () => { first(); second(); });
    await press();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled(); // no third question either
    await act(async () => { acknowledge(false); });
    expect(alertSpy.mock.calls.splice(0).map((c) => c[0])).toEqual(['Couldn’t leave Moment']);
    leave.mockResolvedValue(true);
    await press();
    await act(async () => { alertSpy.mock.calls.pop()![2][1].onPress(); });
    expect(leave).toHaveBeenCalledTimes(2);
    expect(mockNav.stack.at(-1)).toBe('/place/p1/moments');
  });
});
