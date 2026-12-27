/**
 * Compass Remembers (app/compass-memories.tsx) — the named memory controls in the real screen.
 *
 * The component hands Forget, Edit and Teach to this screen. Pinned here, through
 * the controls a screen reader reaches by name:
 *  - Forget asks "Forget this memory?" first; nothing is forgotten until the
 *    person confirms, and Cancel forgets nothing;
 *  - a refused edit says so and keeps the memory as it was;
 *  - teaching to a circle or to "Just me" reaches the service with that target,
 *    and the confirmation names who the memory is for.
 *
 * All data is synthetic; services are local spies.
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — expo-router's focus effect needs a navigator; here it runs once on mount.
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return { router: { canGoBack: () => true, back: jest.fn(), push: jest.fn() }, useFocusEffect: (cb: () => void) => R.useEffect(cb, [cb]) };
});

// These isolated service spies use one synthetic login. The recovery suite exercises the real observer.
jest.mock('../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../src/services/messagingOwnerRequest'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'synthetic-user', isCurrent: () => true }),
}));
const mockFetch = jest.fn();
const mockTeach = jest.fn();
const mockUpdate = jest.fn();
const mockForget = jest.fn();
// NOTE: intentional stub — the real service does an authed fetch.
jest.mock('../../src/services/compass', () => ({
  ...jest.requireActual('../../src/services/compass'),
  fetchCompassMemories: (...a: unknown[]) => mockFetch(...a),
  teachCompassMemory: (...a: unknown[]) => mockTeach(...a),
  updateCompassMemory: (...a: unknown[]) => mockUpdate(...a),
  forgetCompassMemory: (...a: unknown[]) => mockForget(...a),
}));
// NOTE: intentional stub — two synthetic circles; the real service reads Supabase.
jest.mock('../../src/services/circles', () => ({
  getMyCircles: async () => [
    { ownerId: 'synthetic-owner-lisbon', name: 'Lisbon Crew' },
    { ownerId: 'synthetic-owner-hanoi', name: 'Hanoi Walkers' },
  ],
}));
// NOTE: intentional stub — the bottom filler reads safe-area insets.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentional stub — no native safe-area provider under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import CompassMemoriesScreen from '../compass-memories.tsx';

const MEM = {
  id: 'synthetic-mem-1', userId: 'synthetic-user', scope: 'long_term', circleOwnerId: null, tripId: null,
  conversationId: null, category: 'food', content: 'Synthetic: prefers quiet cafes', source: 'taught',
  confidence: 0.9, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};

type AlertButton = { text?: string; style?: string; onPress?: () => unknown };

async function open() {
  await render(<CompassMemoriesScreen />);
  await act(async () => {});
  await screen.findByText(MEM.content);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFetch.mockResolvedValue({ ok: true, data: [MEM] });
});
afterEach(() => jest.restoreAllMocks());

describe('Compass Remembers screen — named memory controls', () => {
  it('the Back button has a full touch target independent of the heading', async () => {
    await open();
    const back = screen.getByRole('button', { name: 'Go back' });
    expect(back).toHaveStyle({ width: 48, height: 48 });
    await fireEvent.press(back);
    expect(jest.requireMock('expo-router').router.back).toHaveBeenCalledTimes(1);
  });

  it('Forget asks first, Cancel forgets nothing, and only the confirmed choice forgets that memory', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockForget.mockResolvedValue({ ok: true });
    await open();

    await fireEvent.press(screen.getByRole('button', { name: 'Forget memory 1 of 1' }));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe('Forget this memory?');
    expect(mockForget).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2] as AlertButton[];
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Forget']);
    await act(async () => { await buttons[0]!.onPress!(); await buttons[1]!.onPress!(); });
    expect(mockForget).not.toHaveBeenCalled();
    expect(screen.getByText(MEM.content)).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Forget memory 1 of 1' }));
    const fresh = alert.mock.calls[1]![2] as AlertButton[];
    await act(async () => { await fresh[1]!.onPress!(); });
    expect(mockForget).toHaveBeenCalledTimes(1);
    expect(mockForget).toHaveBeenCalledWith('synthetic-mem-1', expect.objectContaining({ reviewedAt: MEM.updatedAt }));
    expect(screen.queryByText(MEM.content)).toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockTeach).not.toHaveBeenCalled();
  });

  it('a refused edit says so and keeps the memory as it was', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockUpdate.mockResolvedValue({ ok: false, error: 'http_503' });
    await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Edit memory 1 of 1' }));
    await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Synthetic: refused edit');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Could not update', expect.any(String)));
    expect(mockUpdate).toHaveBeenCalledWith('synthetic-mem-1', { content: 'Synthetic: refused edit' }, expect.objectContaining({ reviewedAt: MEM.updatedAt }));
    expect(screen.getByText(MEM.content)).toBeTruthy();
    expect(mockForget).not.toHaveBeenCalled();
  });

  it('teaching reaches the service with the chosen target and the confirmation names it', async () => {
    mockTeach.mockImplementation(async (statement: string, opts: { circleOwnerId?: string }) => ({
      ok: true,
      data: { ...MEM, id: `synthetic-new-${opts.circleOwnerId ?? 'me'}`, content: statement,
        scope: opts.circleOwnerId ? 'circle' : 'long_term', circleOwnerId: opts.circleOwnerId ?? null },
    }));
    await open();
    await screen.findByRole('radio', { name: 'Remember for Hanoi Walkers' });

    await fireEvent.press(screen.getByRole('radio', { name: 'Remember for Hanoi Walkers' }));
    await fireEvent.changeText(screen.getByTestId('teach-input'), 'Synthetic: crew likes walking tours');
    await fireEvent.press(screen.getByRole('button', { name: 'Remember' }));
    await waitFor(() => expect(screen.getByTestId('teach-confirmation')).toBeTruthy());
    expect(mockTeach).toHaveBeenCalledWith('Synthetic: crew likes walking tours', { circleOwnerId: 'synthetic-owner-hanoi' }, expect.objectContaining({ isCurrent: expect.any(Function) }));
    expect(screen.getByText('Remembered for Hanoi Walkers')).toBeTruthy();

    await fireEvent.press(screen.getByRole('radio', { name: 'Remember for just me' }));
    await fireEvent.changeText(screen.getByTestId('teach-input'), 'Synthetic: I avoid red-eye flights');
    await fireEvent.press(screen.getByRole('button', { name: 'Remember' }));
    await waitFor(() => expect(screen.getByText('Remembered for you')).toBeTruthy());
    expect(mockTeach).toHaveBeenLastCalledWith('Synthetic: I avoid red-eye flights', {}, expect.objectContaining({ isCurrent: expect.any(Function) }));
    expect(mockTeach).toHaveBeenCalledTimes(2);
    expect(mockForget).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
