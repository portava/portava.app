import { act, renderHook } from '@testing-library/react-native';
import { getLivePulseItems, isLivePulseDismissed, livePulseItemKey, type LivePulseItem } from '../../services/livePulse.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { useLivePulse } from '../useLivePulse.ts';

jest.mock('../../services/livePulse.ts', () => ({
  ...jest.requireActual('../../services/livePulse.ts'), getLivePulseItems: jest.fn(),
}));

const fetchItems = jest.mocked(getLivePulseItems);
type Batch = Awaited<ReturnType<typeof getLivePulseItems>>;
const card = (id: string, expires_at: string | null = null): LivePulseItem => ({
  id, item_type: 'trip', item_id: id, title: id, city: null, expires_at,
  starts_at: null, ends_at: null, status_label: 'My Plan', user_relationship: 'joined',
  is_joinable: false, people_count: null, subtitle: null, reason_labels: [],
  primary_action: null, secondary_action: null,
});
const batch = (id: string, ...items: LivePulseItem[]): Batch => ({ ok: true, items, sessionId: id });

beforeEach(() => { jest.useFakeTimers(); fetchItems.mockReset(); });
afterEach(() => { jest.useRealTimers(); });

it('hides the previous city immediately and discards a late refresh from that city', async () => {
  const replies: ((value: Batch) => void)[] = [];
  fetchItems.mockImplementation(() => new Promise(resolve => replies.push(resolve)));
  const screen = await renderHook(({ city }: { city: string }) => useLivePulse({ citySlug: city }),
    { initialProps: { city: 'rome' } });
  await act(async () => replies[0](batch('first', card('Rome trip'))));
  await act(async () => { screen.result.current.refresh(); });
  await screen.rerender({ city: 'cebu' });
  expect(screen.result.current.items).toEqual([]);
  expect(screen.result.current.sessionId).toBeNull();
  await act(async () => replies[2](batch('second', card('Cebu trip'))));
  await act(async () => replies[1](batch('late', card('Old trip'))));
  expect(screen.result.current.items.map(item => item.id)).toEqual(['Cebu trip']);
  expect(screen.result.current.sessionId).toBe('second');
});

it('keeps the served order and removes a card exactly at its owner expiry', async () => {
  const start = new Date('2026-12-11T12:00:00Z');
  jest.setSystemTime(start);
  fetchItems.mockResolvedValue(batch('serve', card('short', new Date(+start + 1000).toISOString()), card('open'), card('bad', 'invalid')));
  const screen = await renderHook(() => useLivePulse());
  await act(async () => jest.advanceTimersByTime(999));
  expect(screen.result.current.items.map(i => i.id)).toEqual(['short', 'open']);
  await act(async () => jest.advanceTimersByTime(1));
  expect(screen.result.current.items.map(i => i.id)).toEqual(['open']);
  expect(fetchItems).toHaveBeenCalledTimes(1);
});

it('drops the last private timer immediately on account switch and ignores the old response', async () => {
  setDiscoveryViewerFromSession('first');
  const replies: ((value: Batch) => void)[] = [];
  fetchItems.mockImplementation(() => new Promise(resolve => replies.push(resolve)));
  const screen = await renderHook(() => useLivePulse());
  const timer: LivePulseItem = { ...card('timer'), item_type: 'safe_return' };
  try {
    await act(async () => replies[0](batch('original', timer)));
    expect(screen.result.current.items).toEqual([timer]);
    await act(async () => { screen.result.current.refresh(); });
    await act(async () => { setDiscoveryViewerFromSession('second'); });
    expect(screen.result.current.items).toEqual([]);
    expect(screen.result.current.sessionId).toBeNull();
    await act(async () => replies[2](batch('next', card('current'))));
    await act(async () => replies[1](batch('late', timer)));
    expect(screen.result.current.sessionId).toBe('next');
    expect(screen.result.current.items.map(item => item.id)).toEqual(['current']);
  } finally {
    await screen.unmount();
    setDiscoveryViewerFromSession(null);
  }
});

it('waits while paused and fetches on return', async () => {
  fetchItems.mockResolvedValue(batch('resume', card('current')));
  const screen = await renderHook(({ paused }: { paused: boolean }) => useLivePulse({ paused }), { initialProps: { paused: true } });
  expect(fetchItems).not.toHaveBeenCalled();
  await screen.rerender({ paused: false });
  expect(screen.result.current.sessionId).toBe('resume');
});

it('requires a fresh serve after blur even on a failed return to the same location', async () => {
  fetchItems.mockResolvedValueOnce(batch('old', card('private')))
    .mockResolvedValueOnce({ ok: false, error: 'offline' });
  const view = await renderHook(({ paused }: { paused: boolean }) => useLivePulse({ paused }),
    { initialProps: { paused: false } });
  expect(view.result.current.sessionId).toBe('old');
  await view.rerender({ paused: true });
  await view.rerender({ paused: false });
  expect(view.result.current.items).toEqual([]);
  expect(view.result.current.sessionId).toBeNull();
  expect(view.result.current.error).toBe('offline');
});

it('does not revive a prior city when a round trip finishes before its replacement loads', async () => {
  fetchItems.mockResolvedValueOnce(batch('old', card('private'))).mockImplementation(() => new Promise(() => {}));
  const view = await renderHook(({ citySlug }: { citySlug: string }) => useLivePulse({ citySlug }),
    { initialProps: { citySlug: 'rome' } });
  await view.rerender({ citySlug: 'cebu' });
  await view.rerender({ citySlug: 'rome' });
  expect(view.result.current.items).toEqual([]);
  expect(view.result.current.sessionId).toBeNull();
});

it('retires old refresh and dismissal callbacks when another viewer receives the same id', async () => {
  setDiscoveryViewerFromSession('original');
  const gem: LivePulseItem = { ...card('shared'), item_type: 'hidden_gem' };
  fetchItems.mockResolvedValueOnce(batch('original', gem)).mockResolvedValue(batch('replacement', gem));
  const view = await renderHook(() => useLivePulse());
  try {
    const previous = view.result.current;
    await act(async () => { setDiscoveryViewerFromSession('replacement'); });
    await act(async () => { previous.dismiss(gem.id); previous.refresh(); });
    expect(fetchItems).toHaveBeenCalledTimes(2);
    expect(view.result.current.items).toEqual([gem]);
    expect(view.result.current.sessionId).toBe('replacement');
    await act(async () => { view.result.current.dismiss(gem.id); });
    expect(view.result.current.items).toEqual([]);
  } finally {
    await view.unmount();
    setDiscoveryViewerFromSession(null);
  }
});

it('retires the serve on access refusal but keeps the current serve on a transient refresh error', async () => {
  fetchItems.mockResolvedValueOnce(batch('serve', card('plan')))
    .mockResolvedValueOnce({ ok: false, error: 'unreachable' })
    .mockResolvedValueOnce({ ok: false, error: 'forbidden', accessLost: true });
  const view = await renderHook(() => useLivePulse());
  await act(async () => { view.result.current.refresh(); });
  expect(view.result.current.sessionId).toBe('serve');
  await act(async () => { view.result.current.refresh(); });
  expect(view.result.current.sessionId).toBeNull();
  expect(view.result.current.items).toEqual([]);
});

it('rejects a stale dismissal after refresh and keeps a same-id safety timer visible', async () => {
  const gem: LivePulseItem = { ...card('same-id'), item_type: 'hidden_gem' };
  const timer: LivePulseItem = { ...gem, item_type: 'safe_return' };
  fetchItems.mockResolvedValueOnce(batch('one', gem)).mockResolvedValueOnce(batch('two', gem, timer));
  const view = await renderHook(() => useLivePulse());
  const old = view.result.current;
  await act(async () => { old.refresh(); });
  await act(async () => { old.dismiss(gem.id); });
  expect(view.result.current.items).toEqual([gem, timer]);
  await act(async () => { view.result.current.dismiss(gem.id); });
  expect(view.result.current.items).toEqual([timer]);
});

it('requires the reviewed row when two dismissible cards share an id', async () => {
  const one: LivePulseItem = { ...card('alias'), item_type: 'hidden_gem', item_id: 'first' };
  const two: LivePulseItem = { ...one, item_id: 'second' };
  const three: LivePulseItem = { ...one, item_type: 'available_buddy' };
  fetchItems.mockResolvedValue(batch('mixed', one, two, three));
  const view = await renderHook(() => useLivePulse());
  await act(async () => { view.result.current.dismiss(one.id); });
  expect(view.result.current.items).toEqual([one, two, three]);
  await act(async () => { view.result.current.dismiss(one.id, one); });
  expect(view.result.current.items).toEqual([two, three]);
  await act(async () => { view.result.current.refresh(); });
  expect(view.result.current.items).toEqual([two, three]);
});

it('keeps a dismissed card hidden after an unrelated access change, and forgets it for another viewer', async () => {
  setDiscoveryViewerFromSession('first');
  const gem: LivePulseItem = { ...card('gem'), item_type: 'hidden_gem' };
  fetchItems.mockResolvedValue(batch('serve', gem, card('plan')));
  const view = await renderHook(() => useLivePulse());
  try {
    await act(async () => { view.result.current.dismiss(gem.id); });
    expect(view.result.current.items.map(item => item.id)).toEqual(['plan']);
    // An unfollow, mute, block or "Not interested" elsewhere: same account.
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(fetchItems).toHaveBeenCalledTimes(2);
    expect(view.result.current.items.map(item => item.id)).toEqual(['plan']);
    expect(isLivePulseDismissed(livePulseItemKey(gem))).toBe(true);
    // Control: the next account starts with nothing dismissed.
    await act(async () => { setDiscoveryViewerFromSession('second'); });
    expect(isLivePulseDismissed(livePulseItemKey(gem))).toBe(false);
    expect(view.result.current.items.map(item => item.id)).toEqual(['gem', 'plan']);
    // Signing out and back in is an account change too.
    await act(async () => { view.result.current.dismiss(gem.id); });
    await act(async () => { setDiscoveryViewerFromSession(null); });
    await act(async () => { setDiscoveryViewerFromSession('second'); });
    expect(isLivePulseDismissed(livePulseItemKey(gem))).toBe(false);
  } finally {
    await view.unmount();
    setDiscoveryViewerFromSession(null);
  }
});
