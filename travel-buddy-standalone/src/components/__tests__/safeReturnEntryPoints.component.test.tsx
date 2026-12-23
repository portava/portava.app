/**
 * Safe Return opened from a chat (the safety bar, the coordination panel) and from the
 * route screen: the button is never dead.
 *
 * None of these places shows the person's timer. The REAL setup sheet runs here against a
 * timer service in memory, because it stays closed when a timer is already open, and only
 * the real one can show that the place then says so. A check in progress, a timer that is
 * active or missed and a timer that was just started are each told.
 * The Circle screen has the same cases in app/__tests__/circlePresence.needHelp.component.test.tsx.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafetyModeBar } from '../../features/telegraph/safety/SafetyModeBar.tsx';
import type { SafetyModeResponse } from '../../features/telegraph/safety/safetyModeApi.ts';
import { CoordinationPanel } from '../../features/telegraph/coordination/CoordinationPanel.tsx';
import type { CoordinationResponse } from '../../features/telegraph/coordination/coordinationApi.ts';
import RouteScreen from '../../../app/route/[id].tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — controlled SDK events for the real login observer.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
const mockPush = jest.fn();
// NOTE: intentional stub — the navigator is not mounted; the test asserts where the person is sent.
jest.mock('expo-router', () => {
  const R = require('react');
  const Stack = ({ children }: { children?: unknown }) => R.createElement(R.Fragment, null, children);
  Stack.Screen = () => null;
  const router = { push: (...args: unknown[]) => mockPush(...args), back: jest.fn() };
  return {
    Stack, router, useRouter: () => router, useLocalSearchParams: () => ({ id: 'plan-1' }),
    useFocusEffect: (effect: () => (() => void) | void) => R.useEffect(() => effect(), [effect]),
  };
});
const mockTimer = { getActiveSession: jest.fn(), getTrustedContacts: jest.fn(), createSession: jest.fn(), startSession: jest.fn() };
jest.mock('../../services/safeReturn', () => ({
  ...jest.requireActual('../../services/safeReturn'),
  getActiveSession: (...a: unknown[]) => mockTimer.getActiveSession(...a),
  getTrustedContacts: (...a: unknown[]) => mockTimer.getTrustedContacts(...a),
  createSession: (...a: unknown[]) => mockTimer.createSession(...a),
  startSession: (...a: unknown[]) => mockTimer.startSession(...a),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
}));

// The route screen around its Safe Return button.
jest.mock('../../services/routePlan', () => ({
  ...jest.requireActual('../../services/routePlan'),
  acceptRoutePlan: async (id: string) => ({ id, status: 'active', acceptedAt: '2026-09-06T00:00:00Z', alreadyAccepted: false }),
}));
// NOTE: intentional stub — the real hook reads the plan over the network.
jest.mock('../../hooks/useRoutePlan', () => ({
  useRoutePlan: () => ({
    plan: {
      plan: {
        id: 'plan-1', title: 'Test Route', status: 'draft', ownerUserId: 'me', tripId: null,
        tripAccommodationLocation: null, endLocation: null, startLocation: null,
        routeStyle: 'custom', isApproximated: true, compassExplanation: null,
      },
      quoteRequestsAvailable: false,
      stops: [{ id: 's1', title: 'Stop One', sourceType: 'place', checkpointStatus: 'pending', location: null, orderIndex: 0 }],
      legs: [],
    },
    loading: false, error: null, markArrived: jest.fn(), skipStop: jest.fn(), patchStop: jest.fn(), refresh: jest.fn(),
    completedCount: 0, totalCount: 1, progressFraction: 0, nextStop: null, memberProgress: null,
  }),
}));
// NOTE: intentional stub — map rendering needs native modules.
jest.mock('../RouteMinimapView', () => ({
  RouteMinimapView: ({ onExpand }: { onExpand: () => void }) => {
    const { Text } = require('react-native');
    return require('react').createElement(Text, { onPress: onExpand }, 'Open map');
  },
}));
// NOTE: intentional stub — map rendering needs native modules.
jest.mock('../RouteFullMapModal', () => ({
  RouteFullMapModal: ({ visible }: { visible: boolean }) => visible ? require('react').createElement(require('react-native').Text, null, 'Full map') : null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../services/compass', () => ({ postCompassAsk: async () => ({}) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'me', isAuthed: true, loading: false, configured: true }) }));
// NOTE: intentional stub — a real provider needs the device location.
jest.mock('../../context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { permissionStatus: 'granted', place: { city: null } },
    resolvedLocation: { place: { city: null }, coords: null }, requestLocation: async () => {},
  }),
}));
// NOTE: intentional stub — scroll and inset hooks need a native host view.
jest.mock('../../hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, navBarProgress: { value: 0 } }));
// NOTE: intentional stub — same reason.
jest.mock('../../hooks/useBottomInset', () => ({ useStickyBarInset: () => ({ inset: 0, onBarLayout: () => {} }) }));

const SAFETY = {
  threadId: 't1', generatedAt: 'x', mode: 'SAFETY_EVENT', since: 'x', raisedBy: 'u2', clearedAt: null, reason: 'Someone needs help.',
  affordances: { promoted: ['OFFICIAL_HELP', 'ROUTE_OR_RETURN'], deprioritized: [] }, derivedFrom: 'THREAD_SAFETY_SIGNALS_ONLY',
} as SafetyModeResponse;
const mockSend = jest.fn();
jest.mock('../../features/telegraph/kinds/kindsApi.ts', () => ({
  ...jest.requireActual('../../features/telegraph/kinds/kindsApi.ts'), sendTypedMessage: (...a: unknown[]) => mockSend(...a),
}));
const RETURNING = {
  coordination: {
    threadId: 't1', generatedAt: 'x', plan: { objectId: 'plan-1', title: 'Dinner', startsAt: 'x', endsAt: 'y', leaveByAt: 'z' },
    state: 'RETURNING', coordinating: true, legalNext: [], quickStates: [], arrivedCount: 0, onMyWayCount: 0,
    decisions: [], commitments: [], rendezvous: [],
  }, stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE', scanned: 1,
} as CoordinationResponse;

const PLACES: Record<string, { show: () => Promise<unknown>; button: () => ReturnType<typeof screen.getByRole> }> = {
  'the safety bar': {
    show: () => render(<SafetyModeBar threadId="t1" initialResponse={SAFETY} />),
    button: () => screen.getByTestId('telegraph-safety-affordance-ROUTE_OR_RETURN'),
  },
  'the coordination panel': {
    show: () => render(<CoordinationPanel threadId="t1" initialResponse={RETURNING} />),
    button: () => screen.getByTestId('telegraph-coordination-safe-return'),
  },
  'the route screen': {
    show: async () => {
      await render(<RouteScreen />);
      await fireEvent.press(screen.getByText('Start Route'));
      await screen.findByLabelText('Safe Return');
    },
    button: () => screen.getByLabelText('Safe Return'),
  },
};

type Button = { text: string; onPress?: () => void };
let alert: jest.SpyInstance;
let answerCheck!: (result: unknown) => Promise<void>;
const shown = () => alert.mock.calls.at(-1) as [string, string, Button[]];
const viewTimer = () => act(async () => { shown()[2].find(b => b.text === 'View timer')!.onPress!(); });

beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'one');
  mockTimer.getActiveSession.mockImplementation(() => new Promise(resolve => {
    answerCheck = result => act(async () => { resolve(result); });
  }));
  mockTimer.getTrustedContacts.mockResolvedValue([]);
  mockTimer.createSession.mockResolvedValue({ ok: true, session: { id: 'timer-1', status: 'pending' } });
  mockTimer.startSession.mockResolvedValue({ ok: true, session: { id: 'timer-1', status: 'active' } });
});
afterEach(async () => {
  await cleanup();
  alert.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe.each(Object.keys(PLACES))('Safe Return from %s', name => {
  const { show, button } = PLACES[name]!;
  async function openWithCheckRunning() {
    await show();
    await fireEvent.press(button());
    expect(screen.getAllByText(/^Checking/)).not.toHaveLength(0);
  }

  it('shows that a check is still running, and does not start a second one', async () => {
    await openWithCheckRunning();
    expect(button()).toBeDisabled();
    await fireEvent.press(button());
    expect(mockTimer.getActiveSession).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    await answerCheck({ session: null });
    expect(screen.queryByText(/^Checking/)).toBeNull();
    expect(screen.getByText('Start Safe Return')).toBeTruthy();
  });

  it.each(['active', 'missed'])('tells that a timer (%s) is already open, with a way to it', async status => {
    await openWithCheckRunning();
    await answerCheck({ session: { id: 'timer-1', status } });
    expect(screen.queryByText(/^Checking/)).toBeNull();
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('You already have a Safe Return timer');
    await viewTimer();
    expect(mockPush.mock.calls).toEqual([['/safety-history']]);
    // Not a dead end: the button works again.
    await fireEvent.press(button());
    expect(mockTimer.getActiveSession).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText(/^Checking/)).not.toHaveLength(0);
  });

  it('says that Safe Return is switched off instead of opening a form that cannot work', async () => {
    await openWithCheckRunning();
    await answerCheck({ session: null, featureEnabled: false });
    expect(screen.queryByText(/^Checking/)).toBeNull();
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Safe Return is not available', expect.stringMatching(/no timer was set up[^]*emergency services/)]);
    expect(mockTimer.createSession).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });

  // iOS can refuse the form while another sheet is open. The button can only be pressed when no form covers it.
  it('starts a new check when the form should be open but the button can still be pressed', async () => {
    await openWithCheckRunning();
    await answerCheck({ session: null });
    expect(button()).toBeEnabled();
    await fireEvent.press(button());
    expect(mockTimer.getActiveSession).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText(/^Checking/)).not.toHaveLength(0);
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    await answerCheck({ session: null });
    expect(screen.getAllByText('Start Safe Return')).toHaveLength(1);
  });

  it('confirms a timer that was just started', async () => {
    await openWithCheckRunning();
    await answerCheck({ session: null });
    await fireEvent.press(screen.getByText('Start Safe Return'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shown()[0]).toBe('You have a Safe Return timer');
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(mockTimer.startSession).toHaveBeenCalledTimes(1);
    await viewTimer();
    expect(mockPush.mock.calls).toEqual([['/safety-history']]);
  });
});

it.each([
  ['no timer', { session: null }],
  ['a timer', { session: { id: 'timer-1', status: 'active' } }],
])('"Emergency help" ends a Safe Return check on its way: its answer (%s) opens nothing over the emergency sheet', async (_, answer) => {
  await render(<SafetyModeBar threadId="t1" initialResponse={SAFETY} />);
  const button = () => screen.getByTestId('telegraph-safety-affordance-ROUTE_OR_RETURN');
  await fireEvent.press(button());
  expect(screen.getByText('Checking Safe Return…')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-OFFICIAL_HELP'));
  expect(screen.queryByText('Checking Safe Return…')).toBeNull();
  await answerCheck(answer);
  expect(screen.queryByText('Start Safe Return')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
  // The person can ask for Safe Return again.
  expect(button()).toBeEnabled();
  await fireEvent.press(button());
  await answerCheck({ session: null });
  expect(screen.getByText('Start Safe Return')).toBeTruthy();
});

it.each([
  ['Call', 'CALL'], ['Block or report', 'BLOCK_OR_REPORT'], ['Share where you are', 'LOCATION_SCOPE'], ['Emergency help', 'OFFICIAL_HELP'],
])('"%s" in the safety bar ends a check that the bar or the panel below it has on its way', async (label, id) => {
  const opened = jest.fn();
  const everything = { ...SAFETY, affordances: { promoted: ['ROUTE_OR_RETURN', id], deprioritized: [] } } as SafetyModeResponse;
  await render(<>
    <SafetyModeBar threadId="t1" initialResponse={everything} onCall={opened} onBlockOrReport={opened} onLocationScope={opened} />
    <CoordinationPanel threadId="t1" initialResponse={RETURNING} />
  </>);
  for (const place of ['the safety bar', 'the coordination panel']) {
    await fireEvent.press(PLACES[place]!.button());
    expect(screen.getAllByText(/^Checking/)).not.toHaveLength(0);
    await fireEvent.press(screen.getByLabelText(label));
    expect(screen.queryByText(/^Checking/)).toBeNull();
    await answerCheck({ session: null });
    expect(screen.queryByText('Start Safe Return')).toBeNull();
    expect(PLACES[place]!.button()).toBeEnabled();
  }
  expect(opened).toHaveBeenCalledTimes(id === 'OFFICIAL_HELP' ? 0 : 2);
});

it('draws no safety control that the screen cannot perform', async () => {
  const everything = { ...SAFETY, affordances: { promoted: ['CALL', 'BLOCK_OR_REPORT', 'LOCATION_SCOPE'], deprioritized: [] } } as SafetyModeResponse;
  await render(<SafetyModeBar threadId="t1" initialResponse={everything} />);
  for (const label of ['Call', 'Block or report', 'Share where you are']) expect(screen.queryByLabelText(label)).toBeNull();
});

it('gives one form when two places of a chat were both asked for Safe Return', async () => {
  await render(<>
    <SafetyModeBar threadId="t1" initialResponse={SAFETY} />
    <CoordinationPanel threadId="t1" initialResponse={RETURNING} />
  </>);
  await fireEvent.press(PLACES['the safety bar']!.button());
  const answerFirst = answerCheck;
  await fireEvent.press(PLACES['the coordination panel']!.button());
  expect(PLACES['the safety bar']!.button()).toBeEnabled();
  await answerFirst({ session: null });
  expect(screen.queryByText('Start Safe Return')).toBeNull();
  await answerCheck({ session: null });
  expect(screen.getAllByText('Start Safe Return')).toHaveLength(1);
});

it('the full map of the route screen ends a check on its way, and Safe Return can be asked for again', async () => {
  const { show, button } = PLACES['the route screen']!;
  await show();
  await fireEvent.press(button());
  await fireEvent.press(screen.getByText('Open map'));
  expect(screen.getByText('Full map')).toBeTruthy();
  await answerCheck({ session: null });
  expect(screen.queryByText('Start Safe Return')).toBeNull();
  expect(button()).toBeEnabled();
  await fireEvent.press(button());
  await answerCheck({ session: null });
  expect(screen.getByText('Start Safe Return')).toBeTruthy();
});

it.each(['still open', 'closed'])('a call for help from the safety bar that fails after a timer was found is told by a dialog only over the open one (%s)', async dialog => {
  let finish!: () => void;
  mockSend.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: false, error: 'not_sent', message: 'Your status was not sent.' });
  }));
  await render(<SafetyModeBar threadId="t1" initialResponse={{ ...SAFETY, affordances: { promoted: ['CURRENT_STATUS', 'ROUTE_OR_RETURN'], deprioritized: [] } } as SafetyModeResponse} />);
  await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
  await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-ROUTE_OR_RETURN'));
  await answerCheck({ session: { id: 'timer-1', status: 'active' } });
  expect(shown()[0]).toBe('You already have a Safe Return timer');
  if (dialog === 'closed') await act(async () => { shown()[2].find(b => b.text === 'Close')!.onPress!(); });
  alert.mockClear();
  await act(async () => { finish(); });
  expect(alert.mock.calls.map(([title]) => title)).toEqual(dialog === 'closed' ? [] : ['Request for help']);
  expect(screen.getByRole('alert')).toHaveTextContent('Your status was not sent.');
});
