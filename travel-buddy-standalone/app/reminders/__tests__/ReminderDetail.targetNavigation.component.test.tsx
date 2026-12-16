/**
 * Reminder detail screen (app/reminders/[id].tsx) — target row navigation.
 *
 * Pins the "tap the target row → navigate back to the right screen" half of
 * the reminder round trip for the two newer target types (trip, saved_place):
 *   - trip      → /trip/<targetId>
 *   - saved_place → /place/<targetId>
 * and confirms the row is not pressable (no crash, no navigation) when a
 * reminder has a targetLabel but a target type the route table doesn't cover
 * navigation for (custom never renders a target row at all, since
 * targetLabel is null for custom reminders in practice).
 *
 * Run with: pnpm test:component
 */
import '../../../__mocks__/reminderSessionFixture.ts';
import React from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react-native';


const mockSessionValue = { isAuthed: true, configured: true, userId: 'user-1' };
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => mockSessionValue,
}));

const NOW = Date.now();
function makeReminder(overrides: Record<string, unknown>) {
  return {
    id: 'r-1',
    title: 'Reminder',
    note: null,
    remindAt: new Date(NOW + 60 * 60_000).toISOString(),
    targetType: 'custom',
    targetId: null,
    tripId: null,
    targetLabel: null,
    status: 'upcoming',
    notificationId: 'notif-1',
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

let mockReminder = makeReminder({});
const mockGetReminder = jest.fn(async (..._args: Parameters<typeof import('../../../src/services/reminders.ts').getReminder>) => ({ ...mockReminder }));
jest.mock('../../../src/services/reminders.ts', () => ({
  ...jest.requireActual('../../../src/services/reminders.ts'),
  getReminder: (...args: Parameters<typeof mockGetReminder>) => mockGetReminder(...args),
}));

import { fetchOwnedApi } from '../../../src/services/ownedApiRequest.ts';
jest.mock('../../../src/services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/ownedApiRequest.ts'), fetchOwnedApi: jest.fn(),
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: (...args: unknown[]) => mockPush(...args) },
  useLocalSearchParams: () => ({ id: 'r-1' }),
}));

// NOTE: intentional stub — keyboard-avoidance chrome, not under test here.
jest.mock('../../../src/components/ui/KeyboardSafeView.tsx', () => {
  const { View } = require('react-native');
  return { KeyboardSafeView: ({ children }: any) => <View>{children}</View> };
});

// NOTE: intentional stub — native date/time picker UI, not under test here.
jest.mock('../../../src/components/DateTimePickerField.tsx', () => ({
  DatePickerField: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import ReminderDetailScreen from '../[id].tsx';

describe('ReminderDetailScreen — target row navigation', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('trip reminder: shows the target label and navigates to /trip/<targetId> when tapped', async () => {
    mockReminder = makeReminder({ targetType: 'trip', targetId: 'trip-abc', targetLabel: 'Lisbon trip' });

    await act(async () => { render(<ReminderDetailScreen />); });
    await act(async () => {});

    const row = screen.getByText('Lisbon trip');
    expect(row).toBeTruthy();
    fireEvent.press(row);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/trip/trip-abc');
  });

  it('saved_place reminder: shows the target label and navigates to /place/<targetId> when tapped', async () => {
    mockReminder = makeReminder({ targetType: 'saved_place', targetId: 'place-9', targetLabel: 'Time Out Market' });

    await act(async () => { render(<ReminderDetailScreen />); });
    await act(async () => {});

    const row = screen.getByText('Time Out Market');
    expect(row).toBeTruthy();
    fireEvent.press(row);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/place/place-9');
  });

  it.each([
    ['db/abc-9', undefined, '/place/abc-9'],
    ['g-9', 'hidden_gem', '/gems/g-9'],
    ['node/42', undefined, '/place/node%2F42?savedPlaceId=node%2F42'],
    ['osm/way/123', undefined, '/place/osm%2Fway%2F123?savedPlaceId=osm%2Fway%2F123'],
    ['db/../wrong', undefined, null],
    ['unknown/abc', undefined, null],
    [null, undefined, null],
  ])('routes the saved source %s without guessing an unsupported target', async (targetId, savedPlaceKind, path) => {
    mockReminder = makeReminder({ targetType: 'saved_place', targetId, savedPlaceKind, targetLabel: 'Market' });
    const view = await render(<ReminderDetailScreen />);
    await fireEvent.press(await view.findByText('Market'));
    if (path) expect(mockPush).toHaveBeenCalledWith(path);
    else expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([
    ['hidden_gem', '/gems/'], ['place', '/place/'], [null, '/place/'], ['ambiguous', null],
  ] as const)('looks up a legacy UUID once and honors only the matching source kind %s', async (kind, prefix) => {
    const targetId = '01234567-89ab-4cde-89ab-0123456789ab';
    mockReminder = makeReminder({ targetType: 'saved_place', targetId, targetLabel: 'Market' });
    jest.mocked(fetchOwnedApi).mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ targetId, kind }) });
    const view = await render(<ReminderDetailScreen />);
    await fireEvent.press(await view.findByText('Market'));
    expect(fetchOwnedApi).toHaveBeenCalledTimes(1);
    expect(jest.mocked(fetchOwnedApi).mock.calls[0]?.[0]).toBe('/api/wishlist?reminderTarget=' + targetId);
    if (prefix) expect(mockPush).toHaveBeenCalledWith(prefix + targetId);
    else expect(mockPush).not.toHaveBeenCalled();
  });

  it('retries a failed lookup and handles the older owner-filtered wishlist response', async () => {
    const targetId = '01234567-89ab-4cde-89ab-0123456789ab';
    mockReminder = makeReminder({ targetType: 'saved_place', targetId, targetLabel: 'Market' });
    jest.mocked(fetchOwnedApi).mockReset()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
        places: [{ id: 'other' }, { id: targetId, type: 'hidden_gem', name: 'Never send this' }],
      }) });
    const view = await render(<ReminderDetailScreen />);
    await fireEvent.press(await view.findByText('Market'));
    expect(await view.findByText(/Tap the name to retry/)).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Market'));
    expect(mockPush).toHaveBeenCalledWith('/gems/' + targetId);
    expect(view.queryByText(/Tap the name to retry/)).toBeNull();
  });

  it('retires a pending lookup on unmount and ignores a late result', async () => {
    const targetId = '01234567-89ab-4cde-89ab-0123456789ab';
    mockReminder = makeReminder({ targetType: 'saved_place', targetId, targetLabel: 'Market' });
    let finish!: () => void;
    const response = new Promise<void>(resolve => { finish = resolve; });
    jest.mocked(fetchOwnedApi).mockReset().mockImplementation(async () => {
      await response;
      return { ok: true, status: 200, json: async () => ({ targetId, kind: 'hidden_gem' }) };
    });
    const view = await render(<ReminderDetailScreen />);
    const row = await view.findByText('Market');
    await fireEvent.press(row);
    await fireEvent.press(row);
    expect(fetchOwnedApi).toHaveBeenCalledTimes(1);
    await view.unmount();
    await act(async () => { finish(); });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('custom reminder: no target row is rendered at all (no targetLabel), nothing to navigate', async () => {
    mockReminder = makeReminder({ targetType: 'custom', targetId: null, targetLabel: null });

    await act(async () => { render(<ReminderDetailScreen />); });
    await act(async () => {});

    // The only text on screen matching the (empty) title area shouldn't include a pressable target row.
    expect(screen.queryByTestId('icon-Sparkles')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
