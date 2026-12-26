/**
 * TripPlanSection: what it says when the server could not check everything that was shared, and what it calls an entry
 * made from a hidden gem, or a layover. The answer goes through the real fetchTripPlan.
 */
import React from 'react'; import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => (() => void) | void) => { const R = require('react'); R.useEffect(() => cb(), [cb]); },
}));
jest.mock('../../../../lib/supabase.ts', () => ({ ...jest.requireActual('../../../../lib/supabase.ts'), isSupabaseConfigured: true }));
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: jest.fn(async () => 'token') }));
let mockPoll: (r: object) => void;
// NOTE: intentional stub — the poll is in the test's hands.
jest.mock('../../../../hooks/usePlanSync.ts', () => ({ usePlanSync: (_id: string, o: { onResult: typeof mockPoll }) => { mockPoll = o.onResult; return { syncNow: async () => {} }; } }));
jest.mock('../../../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../../../services/safeReturn.ts'),
  getSuggestion: jest.fn(async () => ({ suggest: false })),
  getActiveSession: jest.fn(async () => ({ session: null })),
}));
// NOTE: intentional stub — not under test, and pulls in the native map.
jest.mock('../../../../components/itinerary/MapView', () => ({ ItineraryMapView: () => null }));
// NOTE: intentional stubs — not under test.
jest.mock('../../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => ({ SafeReturnSetupSheet: () => null }));
jest.mock('../../../../components/RouteBuilderSheet.tsx', () => ({ RouteBuilderSheet: () => null }));
jest.mock('../../../../components/AddToPlanSheet.tsx', () => ({ AddToPlanSheet: () => null }));
jest.mock('../../../../components/itinerary/PlanItemSheet.tsx', () => ({ PlanItemSheet: () => null }));
// NOTE: intentional stub — not under test.
jest.mock('../TripPlanSettingsSheet.tsx', () => ({ TripPlanSettingsSheet: () => null }));

import { TripPlanSection } from '../TripPlanSection.tsx';

const item = (id: string, sourceType: string) => ({
  id, tripId: 't1', creatorId: 'me', title: id, category: 'activity', status: 'tentative', sourceType, sourceId: null,
  dayDate: '2031-05-10', startsAt: null, endsAt: null, locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null,
  locationIsPrivate: false, lockType: 'flexible', warnings: [], createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z',
});
const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const show = async (answer: object) => {
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify(answer))) as never;
  await render(<TripPlanSection tripId="t1" currentUserId="me" isOwner safeReturn={safeReturn} />);
  await act(async () => {});
};
const notice = () => screen.queryByTestId('trip-plan-incomplete');

it('says that a plan may be missing, also when the list is empty, until an answer that is whole', async () => {
  await show({ items: [], canEdit: true, incomplete: true });
  expect(notice()).toHaveTextContent(/A plan may be missing/);
  await act(async () => mockPoll({ items: [], canEdit: true }));
  expect(notice()).toBeNull();
  await act(async () => mockPoll({ items: [], canEdit: true, incomplete: true }));
  expect(notice()).toBeTruthy();
});

it('says nothing of the kind about a whole plan (control), and names both kinds of entry made from a gem', async () => {
  await show({ items: [item('Cove', 'hidden_gem'), item('Falls', 'hidden_gem_by_submitter'), item('Cafe', 'place')], canEdit: true });
  expect(notice()).toBeNull();
  expect(screen.getAllByText('Hidden Gem')).toHaveLength(2);
  expect(screen.getAllByText('Place')).toHaveLength(1);
});

it('a layover is a kind of its own: named once on its row, found by its own filter, and no longer lost under "Other"', async () => {
  const layover = { ...item('Layover in London (LHR)', 'layover_session'), category: 'layover', sourceId: 's1' }, other = { ...item('Private plan', 'manual'), category: 'other' };
  await show({ items: [layover, other], canEdit: true });
  const rows = () => ['Layover in London (LHR)', 'Private plan'].filter((title) => screen.queryByText(title));
  expect(screen.getAllByText('Layover')).toHaveLength(2); // the filter, and the one tag of the row
  await fireEvent.press(screen.getByRole('button', { name: 'Layover' }));
  expect(rows()).toEqual(['Layover in London (LHR)']);
  await fireEvent.press(screen.getByRole('button', { name: 'Other' }));
  expect(rows()).toEqual(['Private plan']);
});

it('the head of a plan with entries breaks into two lines: in one, "Add" lay beyond the edge of a phone', async () => {
  await show({ items: [item('Cafe', 'place')], canEdit: true });
  const head = StyleSheet.flatten(screen.getByText('Trip Plan').parent!.props.style);
  expect(head).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end' });
  expect(screen.getByText('Add')).toBeTruthy();
});
