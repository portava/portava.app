import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Platform, Text } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { MenuFocusScope } from '../MenuFocusScope.tsx';
import { UserMiniProfileCard } from '../UserMiniProfileCard.tsx';
import { UserOverflowMenu } from '../UserOverflowMenu.tsx';
import { _resetMenuAnnouncementsForTests } from '../menuAnnouncements.ts';

const mockMounted = new Set<{ shown: boolean; props: any }>();
// NOTE: iOS delivers dismissal after native animation, and only to a mounted modal.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  const React = jest.requireActual('react');
  const Modal = (props: any) => {
    const entry = React.useRef({ shown: false }).current;
    entry.props = props;
    if (props.visible) entry.shown = true;
    React.useEffect(() => { mockMounted.add(entry); return () => { mockMounted.delete(entry); }; }, [entry]);
    return props.visible ? React.createElement(rn.View, null, props.children) : null;
  };
  return new Proxy(rn, { get: (target, property, receiver) =>
    property === 'Modal' ? Modal : Reflect.get(target, property, receiver) });
});
// NOTE: replace only the native focus bridge.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
const mockBlock = jest.fn();
// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../../services/blocks.ts', () => ({ blockUser: async (id: string) => {
  const result = await mockBlock(id);
  // The real service retires cached content before it resolves.
  if (result.ok) jest.requireActual('../../../services/discoveryViewerScope.ts').invalidateDiscoveryCaches();
  return result;
} }));
const mockStore: { ids: Set<string>; notify: () => void } = { ids: new Set(), notify: () => {} };
// NOTE: a live block list without the network load.
jest.mock('../../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: mockStore.ids, blockerIds: new Set(), isLoading: false,
    addBlock: (id: string) => { mockStore.ids = new Set([...mockStore.ids, id]); mockStore.notify(); } }),
}));
// NOTE: intentionally exhaustive. The card's relationship lookup reads the API.
jest.mock('../../../hooks/useUserInteractionContext.ts', () => ({ useUserInteractionContext: () => ({ context: null }) }));
// NOTE: intentionally exhaustive. Derived from the lookup above.
jest.mock('../../../hooks/useRelationshipLabel.ts', () => ({ useRelationshipLabel: () => null }));
// NOTE: intentional stub. Navigation is not under test.
jest.mock('../UserAvatarButton.tsx', () => ({ UserAvatarButton: () => null }));
// NOTE: intentional stub. Navigation is not under test.
jest.mock('../UserNameButton.tsx', () => ({ UserNameButton: () => null }));

const focus = moveAccessibilityFocusTo as jest.Mock;
const announce = AccessibilityInfo.announceForAccessibilityWithOptions as jest.Mock;
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.press(button(name));
const wait = () => act(async () => { jest.advanceTimersByTime(3500); });
const settle = () => act(async () => {
  if (Platform.OS !== 'ios') return;
  for (const entry of [...mockMounted]) {
    if (!entry.shown || entry.props.visible) continue;
    entry.shown = false;
    entry.props.onDismiss?.();
  }
});
let setPeople!: (ids: string[]) => void;
function List({ card = false }: { card?: boolean }) {
  const [ids, set] = React.useState(['a', 'b', 'c']);
  const [, tick] = React.useReducer((n: number) => n + 1, 0);
  const title = React.useRef<Text>(null);
  setPeople = set;
  mockStore.notify = tick;
  return (
    <>
      <Text ref={title} testID="title">People</Text>
      <MenuFocusScope order={ids} fallback={title}>
        {ids.map(id => card
          ? <UserMiniProfileCard key={id} userId={id} handle={id} displayName={id} />
          : <UserOverflowMenu key={id} userId={id} displayName={id} />)}
      </MenuFocusScope>
    </>
  );
}
const openBlock = async (id: string) => { await press(`More options for ${id}`); await press('Block'); await settle(); };
const focused = () => focus.mock.calls.map(([node]) => node.props.accessibilityLabel ?? node.props.testID);

const native = Platform.OS;
beforeEach(() => {
  jest.useFakeTimers();
  _resetMenuAnnouncementsForTests();
  focus.mockClear(); announce.mockClear();
  mockBlock.mockReset().mockResolvedValue({ ok: true });
  mockStore.ids = new Set();
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); Platform.OS = native; });

describe.each(['ios', 'android'] as const)('a menu button that disappears on %s', os => {
  beforeEach(() => { Platform.OS = os; });

  it.each([false, true])('moves to the next row after a block, then announces it (mini profile card: %s)', async card => {
    await render(<List card={card} />);
    await openBlock('b');
    await press('Block');
    expect(focus).not.toHaveBeenCalled();
    await wait();
    expect(focused()).toEqual(['More options for c']);
    expect(announce.mock.calls).toEqual([['b blocked', { queue: true }]]);
    expect(announce.mock.invocationCallOrder[0]).toBeGreaterThan(focus.mock.invocationCallOrder[0]);
  });

  it('returns to the button when a mini profile card menu is cancelled', async () => {
    await render(<List card />);
    await press('More options for b');
    await press('Cancel');
    await settle();
    await wait();
    expect(focused()).toEqual(['More options for b']);
  });

  it('moves on when a refresh removes the row while its menu is open', async () => {
    await render(<List />);
    await press('More options for c');
    await act(async () => { setPeople(['a', 'b']); });
    await wait();
    expect(focused()).toEqual(['More options for b']);
  });

  it('falls back when no row is left', async () => {
    await render(<List />);
    await press('More options for a');
    await act(async () => { setPeople([]); });
    await wait();
    expect(focused()).toEqual(['title']);
  });

  it('does not move when a row disappears without its menu in use', async () => {
    await render(<List />);
    await act(async () => { setPeople(['a', 'b']); });
    await wait();
    expect(focus).not.toHaveBeenCalled();
  });

  it('moves on when a block finishes after its sheet was closed', async () => {
    let finish!: (result: { ok: boolean }) => void;
    mockBlock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<List />);
    await openBlock('b');
    await act(async () => { void press('Block'); });
    await press('Close');
    await settle();
    if (os === 'android') {
      await act(async () => { jest.advanceTimersByTime(1799); });
      expect(focus).not.toHaveBeenCalled();
      await act(async () => { jest.advanceTimersByTime(1); });
    }
    expect(focused()).toEqual(['More options for b']);
    await act(async () => { finish({ ok: true }); });
    await wait();
    expect(focused()).toEqual(['More options for b', 'More options for c']);
  });

  it('does not return focus behind a newer menu during dismissal', async () => {
    await render(<List />);
    await press('More options for b');
    await press('Cancel');
    await settle();
    focus.mockClear();
    await press('More options for a');
    await wait();
    expect(focus).not.toHaveBeenCalled();
    await press('Cancel');
    await settle();
    await wait();
    expect(focused()).toEqual(['More options for a']);
  });

  it('leaves focus alone when another menu is already open', async () => {
    let finish!: (result: { ok: boolean }) => void;
    mockBlock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<List />);
    await openBlock('b');
    await act(async () => { void press('Block'); });
    await press('Close');
    await settle();
    focus.mockClear();
    await press('More options for a');
    await act(async () => { finish({ ok: true }); });
    await wait();
    expect(focus).not.toHaveBeenCalled();
  });

  const slowBlock = async () => {
    let finish!: (result: { ok: boolean }) => void;
    mockBlock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await openBlock('b');
    await act(async () => { void press('Block'); });
    await press('Close');
    await settle();
    return () => act(async () => { finish({ ok: true }); });
  };

  it('leaves focus alone when another menu was used while the block was pending', async () => {
    await render(<List />);
    const finish = await slowBlock();
    await press('More options for a');
    await press('Cancel');
    await settle();
    await wait();
    expect(focused()).toEqual(os === 'ios'
      ? ['More options for b', 'More options for a']
      : ['More options for a']);
    focus.mockClear();
    await finish();
    await wait();
    expect(focus).not.toHaveBeenCalled();
    expect(announce.mock.calls).toEqual([['b blocked', { queue: true }]]);
  });

  it('keeps the return another menu is waiting for when a late block finishes', async () => {
    await render(<List />);
    const finish = await slowBlock();
    await wait();
    focus.mockClear();
    await press('More options for c');
    await press('Cancel');
    await finish();
    await settle();
    await wait();
    expect(focused()).toEqual(['More options for c']);
  });

  it('does not move focus into the list while another screen covers it', async () => {
    let covered = false;
    const navigation = { isFocused: () => !covered } as never;
    await render(<NavigationContext.Provider value={navigation}><List /></NavigationContext.Provider>);
    const finish = await slowBlock();
    focus.mockClear();
    covered = true;
    await finish();
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(focus).not.toHaveBeenCalled();
    expect(announce.mock.calls).toEqual([['b blocked', { queue: true }]]);
  });

  it('does nothing after the whole screen has gone', async () => {
    const ui = await render(<List />);
    await press('More options for b');
    await ui.unmount();
    await wait();
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('a menu button that disappears while Android restores the window', () => {
  beforeEach(() => { Platform.OS = 'android'; });
  const later = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
  const windowFocused = (listen: jest.Mock) => act(async () => {
    for (const [event, handler] of listen.mock.calls) if (event === 'focus') handler();
  });

  it('waits for the window, then moves once and speaks after it', async () => {
    const listen = jest.mocked(AppState.addEventListener).mockClear() as unknown as jest.Mock;
    await render(<List />);
    await openBlock('b');
    await press('Block');
    await later(700);
    await windowFocused(listen);
    await later(1799);
    expect(focus).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    await later(1);
    expect(focused()).toEqual(['More options for c']);
    expect(announce).not.toHaveBeenCalled();
    await later(1200);
    expect(announce.mock.calls).toEqual([['b blocked', { queue: true }]]);
    await later(5000);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('still moves when the window came back before the row disappeared', async () => {
    await render(<List />);
    await openBlock('b');
    await press('Block');
    await later(1800);
    expect(focused()).toEqual(['More options for c']);
  });
});
