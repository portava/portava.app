/** A delayed memory receipt belongs to the initiating account and the current list filter. */
import { Alert } from 'react-native';
import { invalidateDiscoveryCaches } from '../../src/services/discoveryViewerScope';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

// NOTE: intentional stub — expo-router's focus effect needs a navigator; here it runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return { router: { back: jest.fn(), push: jest.fn() }, useFocusEffect: (cb: () => void) => R.useEffect(cb, [cb]) };
});
// These isolated service spies use one synthetic login. The recovery suite exercises the real observer.
jest.mock('../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../src/services/messagingOwnerRequest'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'synthetic-user', isCurrent: () => true }),
}));
const mockFetch = jest.fn();
const mockTeach = jest.fn();
// NOTE: intentional stub — the real service does an authed fetch.
jest.mock('../../src/services/compass', () => ({
  ...jest.requireActual('../../src/services/compass'),
  fetchCompassMemories: (...a: unknown[]) => mockFetch(...a),
  teachCompassMemory: (...a: unknown[]) => mockTeach(...a),
  forgetCompassMemory: (...a: unknown[]) => mockForget(...a),
}));
// NOTE: intentional stub — circles are not under test.
jest.mock('../../src/services/circles', () => ({ getMyCircles: () => mockCircles() }));
// NOTE: intentional stub — the bottom filler reads safe-area insets.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentional stub — no native safe-area provider under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import CompassMemoriesScreen from '../compass-memories.tsx';

const base = { userId: 'synthetic-user', tripId: null, conversationId: null, category: 'general', source: 'taught',
  confidence: 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
const CIRCLE = { ...base, id: 'synthetic-mem-circle', scope: 'circle', circleOwnerId: 'synthetic-owner', content: 'Synthetic: crew memory' };
const TAUGHT = { ...base, id: 'synthetic-mem-new', scope: 'long_term', circleOwnerId: null, content: 'Synthetic: taught from All' };

it('a teach reply that arrives after a filter switch is not shown under the new filter', async () => {
  mockFetch.mockImplementation(async (scope?: string) => ({ ok: true, data: scope === 'circle' ? [CIRCLE] : [] }));
  let answer!: (value: unknown) => void;
  mockTeach.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await render(<CompassMemoriesScreen />);
  await act(async () => {});

  await fireEvent.changeText(screen.getByTestId('teach-input'), TAUGHT.content);
  await fireEvent(screen.getByTestId('teach-input'), 'submitEditing');      // teach starts under "All"
  await fireEvent.press(screen.getByTestId('scope-filter-circle'));          // switch to Circles while pending
  await screen.findByText(CIRCLE.content);
  await act(async () => { answer({ ok: true, data: TAUGHT }); });            // long-term reply arrives

  expect(screen.getByText(CIRCLE.content)).toBeTruthy();
  expect(screen.queryByText(TAUGHT.content)).toBeNull();
});

const mockCircles = jest.fn();
const mockForget = jest.fn();

function holdTeach() {
  let done!: (v: unknown) => void;
  mockTeach.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
  return (data: typeof TAUGHT | typeof CIRCLE) => act(async () => { done({ ok: true, data }); });
}

async function teach() {
  await fireEvent.changeText(screen.getByTestId('teach-input'), TAUGHT.content);
  await fireEvent(screen.getByTestId('teach-input'), 'submitEditing');
}

beforeEach(() => {
  mockTeach.mockReset();
  mockFetch.mockReset().mockResolvedValue({ ok: true, data: [] });
  mockCircles.mockReset().mockResolvedValue([]);
  mockForget.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => { jest.restoreAllMocks(); });

it('issues one list request per filter and does not reread circles on every tap', async () => {
  await render(<CompassMemoriesScreen />);
  await fireEvent.press(screen.getByTestId('scope-filter-circle'));
  await fireEvent.press(screen.getByTestId('scope-filter-circle'));
  await fireEvent.press(screen.getByTestId('scope-filter-all'));
  expect(mockFetch.mock.calls.map(args => args[0])).toEqual([undefined, 'circle', undefined]);
  expect(mockCircles).toHaveBeenCalledTimes(1);
});

it('uses the latest filter when a matching personal receipt arrives after moving away from Circles', async () => {
  const done = holdTeach();
  await render(<CompassMemoriesScreen />);
  await fireEvent.press(screen.getByTestId('scope-filter-circle'));
  await teach();
  await fireEvent.press(screen.getByTestId('scope-filter-long_term'));
  await done(TAUGHT);
  expect(screen.getByText(TAUGHT.content)).toBeTruthy();
  expect(mockTeach).toHaveBeenCalledTimes(1);
});

it('a pending list read cannot erase a later confirmed matching save', async () => {
  const done = holdTeach();
  let stale!: (v: unknown) => void;
  await render(<CompassMemoriesScreen />);
  await teach();
  mockFetch.mockReturnValueOnce(new Promise(resolve => { stale = resolve; }));
  await fireEvent.press(screen.getByTestId('scope-filter-long_term'));
  mockFetch.mockResolvedValue({ ok: true, data: [TAUGHT] });
  await done(TAUGHT);
  await act(async () => { stale({ ok: true, data: [] }); });
  expect(screen.getAllByText(TAUGHT.content)).toHaveLength(1);
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(mockTeach).toHaveBeenCalledTimes(1);
});

it('withholds confirmation when the receipt names a different audience', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const done = holdTeach();
  await render(<CompassMemoriesScreen />);
  await teach();
  await done(CIRCLE);
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
  expect(screen.queryByText(CIRCLE.content)).toBeNull();
  expect(alert).toHaveBeenCalledTimes(1);
});

it('retires an open forget confirmation after a filter change', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, data: [TAUGHT] });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<CompassMemoriesScreen />);
  await fireEvent.press(screen.getByTestId('memory-forget-' + TAUGHT.id));
  const confirm = alert.mock.calls[0]![2]![1]!.onPress!;
  await fireEvent.press(screen.getByTestId('scope-filter-circle'));
  await act(async () => { await confirm(); });
  expect(mockForget).not.toHaveBeenCalled();
});

it('a new viewer cannot see an old confirmation or a pending personal save', async () => {
  const done = holdTeach();
  await render(<CompassMemoriesScreen />);
  await teach();
  await act(async () => { invalidateDiscoveryCaches(); });
  await done(TAUGHT);
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
  expect(screen.queryByText(TAUGHT.content)).toBeNull();
});
