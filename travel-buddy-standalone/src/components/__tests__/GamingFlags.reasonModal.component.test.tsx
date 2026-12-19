/**
 * GamingFlags — cross-platform note modal test.
 *
 * The "Mark Reviewed" flow used iOS-only Alert.prompt (a silent no-op on
 * Android/web). It now uses ReasonPromptModal with an OPTIONAL note. This
 * test pins that the modal opens, submits with an empty note (note is
 * optional here), and passes a typed note through to the service.
 */
import React from 'react';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { cleanup, render, waitFor, screen, fireEvent } from '@testing-library/react-native';
import GamingFlagsScreen from '../../../app/admin/gaming-flags.tsx';
import { fetchGamingFlags, markGamingFlagReviewed } from '../../services/trustAdmin.ts';

// Only the SDK transport is synthetic. Exercise the app's sign-in observer.
jest.mock('../../lib/supabase.ts', () => {
  const actual = jest.requireActual('../../lib/supabase.ts');
  const listeners = new Set();
  return { ...actual, isSupabaseConfigured: true, supabase: { ...actual.supabase, auth: {
    ...actual.supabase.auth, listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));
// NOTE: intentionally exhaustive — requireActual pulls native-module internals
// that are not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../hooks/useRequireAdmin'), useRequireAdmin: jest.fn() }));
jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, userId: 'admin-test', roleLoaded: true, role: 'admin' }),
}));
jest.mock('../../services/trustAdmin', () => ({
  ...jest.requireActual('../../services/trustAdmin'),
  fetchGamingFlags:       jest.fn(),
  markGamingFlagReviewed: jest.fn(),
}));

const mockFlags  = fetchGamingFlags as jest.Mock;
const mockReview = markGamingFlagReviewed as jest.Mock;

const flag = {
  id: 'flag-1',
  status: 'open',
  review_type: 'gaming_suspected',
  user_id: 'user-1',
  created_at: '2026-07-01T00:00:00Z',
  metadata: { pattern: 'rapid_jump' },
};

beforeEach(() => {
  setDiscoveryViewerFromSession('admin-test');
  seedObservedOwnerSession('admin-test', 'session-one');
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('GamingFlags reason modal', () => {
  it('marks a flag reviewed via the modal with a note', async () => {
    mockFlags.mockResolvedValue({ flags: [flag], total: 1 });
    mockReview.mockResolvedValue({ ok: true, reviewId: 'flag-1', status: 'dismissed' });

    await render(<GamingFlagsScreen />);
    await waitFor(() => expect(screen.getByText('Mark Reviewed')).toBeTruthy());
    expect(screen.queryByTestId('reason-modal')).toBeNull();

    await fireEvent.press(screen.getByText('Mark Reviewed'));
    await waitFor(() => expect(screen.getByTestId('reason-modal')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('reason-input'), 'legit streak');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('legit streak'),
    );

    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    await waitFor(() => {
      expect(mockReview).toHaveBeenCalledWith('flag-1', 'legit streak', expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) }));
      // Row removed after success
      expect(screen.queryByText('Mark Reviewed')).toBeNull();
    });
  });

  it('note is optional — submits with undefined when left blank', async () => {
    mockFlags.mockResolvedValue({ flags: [flag], total: 1 });
    mockReview.mockResolvedValue({ ok: true, reviewId: 'flag-1', status: 'dismissed' });

    await render(<GamingFlagsScreen />);
    await waitFor(() => expect(screen.getByText('Mark Reviewed')).toBeTruthy());

    await fireEvent.press(screen.getByText('Mark Reviewed'));
    await waitFor(() => expect(screen.getByTestId('reason-confirm-btn')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    await waitFor(() => expect(screen.queryByText('Mark Reviewed')).toBeNull());
    await waitFor(() => expect(mockReview).toHaveBeenCalledWith('flag-1', undefined, expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) })));
  });

  it('double-tapping the modal confirm marks the flag reviewed exactly once', async () => {
    mockReview.mockClear();
    mockFlags.mockResolvedValue({ flags: [flag], total: 1 });
    mockReview.mockResolvedValue({ ok: true, reviewId: 'flag-1', status: 'dismissed' });

    await render(<GamingFlagsScreen />);
    await waitFor(() => expect(screen.getByText('Mark Reviewed')).toBeTruthy());

    await fireEvent.press(screen.getByText('Mark Reviewed'));
    await waitFor(() => expect(screen.getByTestId('reason-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('reason-input'), 'note');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('note'),
    );

    // Fire both taps in the same turn, before the first render can dismiss the modal.
    const btn = screen.getByTestId('reason-confirm-btn');
    await Promise.all([fireEvent.press(btn), fireEvent.press(btn)]);

    await waitFor(() => expect(screen.queryByText('Mark Reviewed')).toBeNull());
    expect(mockReview).toHaveBeenCalledTimes(1);
    expect(mockReview).toHaveBeenCalledWith('flag-1', 'note', expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) }));
  });
});
