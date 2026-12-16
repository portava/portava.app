/**
 * TrustDetail — cross-platform reason modal test.
 *
 * Alert.prompt is iOS-only (silent no-op on Android/web). The trust-detail
 * screen now collects reasons via ReasonPromptModal. This test pins that
 * confirming a pending trust event opens the modal, requires a reason, and
 * passes the typed reason to the service.
 */
import React from 'react';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { cleanup, render, waitFor, screen, fireEvent } from '@testing-library/react-native';
import TrustDetailScreen from '../../../app/admin/trust-detail.tsx';
import { fetchUserTrustDetail, confirmTrustEvent } from '../../services/trustAdmin.ts';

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
  useLocalSearchParams: jest.fn(() => ({ userId: 'user-1' })),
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
  fetchUserTrustDetail:  jest.fn(),
  confirmTrustEvent:     jest.fn(),
  dismissTrustEvent:     jest.fn(),
  applyTrustRestriction: jest.fn(),
  liftTrustRestriction:  jest.fn(),
  liftTrustCap:          jest.fn(),
}));

const mockFetch   = fetchUserTrustDetail as jest.Mock;
const mockConfirm = confirmTrustEvent as jest.Mock;

const detail = {
  profile: { public_level: 'reliable_traveler', overall_score: 70, categories: {} },
  caps: [],
  restrictions: [],
  openReviews: [],
  events: [{
    id: 'ev-1',
    event_type: 'no_show',
    status: 'pending_review',
    category: 'plan_attendance',
    delta: -5,
    severity: 'medium',
    created_at: '2026-07-01T00:00:00Z',
  }],
};

beforeEach(() => {
  mockFetch.mockClear();
  setDiscoveryViewerFromSession('admin-test');
  seedObservedOwnerSession('admin-test', 'session-one');
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('TrustDetail reason modal', () => {
  it('confirms a pending event via the modal and passes the reason', async () => {
    mockFetch.mockResolvedValue(detail);
    mockConfirm.mockResolvedValue({ ok: true, eventId: 'ev-1', status: 'confirmed' });

    await render(<TrustDetailScreen />);

    // The screen now shows the access gate modal first. Submit a reason so
    // the data load fires and the trust-event list renders.
    await fireEvent.changeText(screen.getByTestId('reason-input'), 'audit access check');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('audit access check'),
    );
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));

    await waitFor(() => expect(screen.getByText('Confirm')).toBeTruthy());

    // No modal yet
    expect(screen.queryByTestId('reason-modal')).toBeNull();

    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.getByTestId('reason-modal')).toBeTruthy());

    // Confirm is disabled without a reason — service must not be called.
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    expect(mockConfirm).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId('reason-input'), '  verified with host  ');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('  verified with host  '),
    );

    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith('ev-1', 'verified with host', expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) }));
      // Modal closed after submit
      expect(screen.queryByTestId('reason-modal')).toBeNull();
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('Confirm')).toBeTruthy());
  });

  it('double-tapping the modal confirm submits the event confirmation exactly once', async () => {
    mockConfirm.mockClear();
    mockFetch.mockResolvedValue(detail);
    mockConfirm.mockResolvedValue({ ok: true, eventId: 'ev-1', status: 'confirmed' });

    await render(<TrustDetailScreen />);

    // Submit the access gate so the data load fires.
    await fireEvent.changeText(screen.getByTestId('reason-input'), 'audit access check');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('audit access check'),
    );
    await fireEvent.press(screen.getByTestId('reason-confirm-btn'));

    await waitFor(() => expect(screen.getByText('Confirm')).toBeTruthy());

    await fireEvent.press(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.getByTestId('reason-input')).toBeTruthy());

    await fireEvent.changeText(screen.getByTestId('reason-input'), 'verified');
    await waitFor(() =>
      expect(screen.getByTestId('reason-input').props.value).toBe('verified'),
    );

    // Fire both taps in the same turn, before the first render can dismiss the modal.
    const btn = screen.getByTestId('reason-confirm-btn');
    await Promise.all([fireEvent.press(btn), fireEvent.press(btn)]);

    await waitFor(() => expect(screen.getByText('Confirm')).toBeTruthy());
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm).toHaveBeenCalledWith('ev-1', 'verified', expect.objectContaining({ signal: expect.anything(), isCurrent: expect.any(Function) }));
  });
});
