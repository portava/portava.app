/**
 * Trust record: the number of events to decide, and the events themselves, agree.
 *
 *   T1  an event to decide below the newest 20 is counted, is said to be there, and is one press away
 *   T2  the server sends at most 50 events and no total: at 50 the page says that older ones may wait
 *   T3  Confirm and Dismiss are spoken with their event, its minus is a word, and the form names the event and its decision
 *   T4  the questions before a cap or a restriction is lifted use words, not codes, and name the person's record
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { dayOnly } from '../../lib/dateTime/dayTime.ts';
import TrustDetailScreen from '../../../app/admin/trust-detail.tsx';
import { confirmTrustEvent, fetchUserTrustDetail, liftTrustCap, liftTrustRestriction } from '../../services/trustAdmin.ts';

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
// NOTE: intentionally exhaustive; insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../hooks/useRequireAdmin'), useRequireAdmin: jest.fn() }));
jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false, userId: 'admin-test', roleLoaded: true, role: 'admin' }),
}));
jest.mock('../../services/trustAdmin', () => ({
  ...jest.requireActual('../../services/trustAdmin'),
  fetchUserTrustDetail: jest.fn(), confirmTrustEvent: jest.fn(), dismissTrustEvent: jest.fn(),
  applyTrustRestriction: jest.fn(), liftTrustRestriction: jest.fn(), liftTrustCap: jest.fn(),
}));

const day = dayOnly;
const event = (n: number, status = 'confirmed') => ({
  id: `ev-${n}`, event_type: `synthetic_event_${n}`, status, category: 'plan_attendance', delta: -5, severity: 'medium', created_at: '2026-07-01T12:00:00Z',
});
const open = async (events: unknown[], more: object = {}) => {
  jest.mocked(fetchUserTrustDetail).mockResolvedValue({
    profile: { public_level: 'reliable_traveler', overall_score: 70, categories: {} }, caps: [], restrictions: [], openReviews: [], events, ...more,
  } as never);
  await render(<TrustDetailScreen />);
  await fireEvent.changeText(screen.getByTestId('reason-input'), 'access check');
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  await screen.findByText('Events');
};

beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('admin-test');
  seedObservedOwnerSession('admin-test', 'session-one');
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

it('T1 an event to decide below the newest 20 can be reached and decided', async () => {
  await open(Array.from({ length: 23 }, (_, i) => event(i + 1, i === 0 || i === 21 ? 'pending_review' : 'confirmed')));
  expect(screen.getByText('2 pending')).toBeTruthy();
  expect(screen.queryAllByText('Confirm')).toHaveLength(1);
  expect(screen.getByText('The newest 20 of 23 events are shown. 1 of the others needs a decision.')).toBeTruthy();

  await fireEvent.press(screen.getByText('Show all 23 events'));
  expect(screen.queryAllByText('Confirm')).toHaveLength(2);
  expect(screen.getByText('Synthetic event 23')).toBeTruthy();
  expect(screen.queryByText(/^The newest 20 of/)).toBeNull();
  expect(screen.queryByTestId('trust-events-cut')).toBeNull();

  jest.mocked(confirmTrustEvent).mockResolvedValue({ ok: true } as never);
  await fireEvent.press(screen.getAllByText('Confirm')[1]!);
  await fireEvent.changeText(screen.getByTestId('reason-input'), 'seen');
  await fireEvent.press(screen.getByTestId('reason-confirm-btn'));
  await waitFor(() => expect(confirmTrustEvent).toHaveBeenCalledWith('ev-22', 'seen', expect.anything()));

  await fireEvent.press(await screen.findByText('Show only the newest 20'));
  expect(screen.queryByText('Synthetic event 23')).toBeNull();
});

it('T2 at 50 events the page says that the server sends no older ones', async () => {
  await open(Array.from({ length: 50 }, (_, i) => event(i + 1)));
  expect(screen.getByTestId('trust-events-cut')).toHaveTextContent('Only the newest 50 events are sent to this page. Older ones may still be waiting for a decision.');
});

it('T2 CONTROL: with 20 events all are drawn, and nothing is said to be missing', async () => {
  await open(Array.from({ length: 20 }, (_, i) => event(i + 1)));
  expect(screen.getByText('Synthetic event 20')).toBeTruthy();
  expect(screen.queryByTestId('trust-all-events')).toBeNull();
  expect(screen.queryByTestId('trust-events-cut')).toBeNull();
  expect(screen.queryByText(/^The newest/)).toBeNull();
});

it('T3 the buttons and the form name the event', async () => {
  await open([event(1, 'pending_review'), event(2, 'pending_review')]);
  const words = `Synthetic event 2, Attendance minus 5, ${day('2026-07-01T12:00:00Z')}`;
  expect(screen.getByRole('button', { name: `Confirm. ${words}` })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: `Dismiss. ${words}` }));
  expect(screen.getByTestId('reason-about')).toHaveTextContent(words);
  // "Confirm" is the other decision about the same event, so the form that dismisses does not use it.
  expect(screen.getByTestId('reason-confirm-btn')).toHaveTextContent('Dismiss event');
  expect(screen.getByTestId('reason-confirm-btn').props.accessibilityLabel).toBe(`Dismiss event. ${words}`);
});

it('T4 lifting a cap or a restriction is asked in words', async () => {
  await open([], {
    caps: [{ id: 'cap-1', category: 'respect_safety', ceilingScore: 40, reasonCode: 'admin_override', expiresAt: null, createdAt: '2026-07-01T12:00:00Z' }],
    restrictions: [{ id: 'res-1', restriction_type: 'private_plan_access', reason: 'synthetic', is_active: true, expires_at: null, created_at: '2026-07-01T12:00:00Z' }],
  });
  await fireEvent.press(screen.getByRole('button', { name: /^Lift\. .*respect and safety/i }));
  expect(screen.getByText('Remove the cap on respect and safety (ceiling 40)?')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('reason-cancel-btn'));
  await fireEvent.press(screen.getByRole('button', { name: 'Lift. Restriction on private plan access' }));
  expect(screen.getByText('Lift the restriction on private plan access?')).toBeTruthy();
  expect(liftTrustCap).not.toHaveBeenCalled();
  expect(liftTrustRestriction).not.toHaveBeenCalled();
  expect(screen.queryByText(/respect_safety|private_plan_access/)).toBeNull();
});
