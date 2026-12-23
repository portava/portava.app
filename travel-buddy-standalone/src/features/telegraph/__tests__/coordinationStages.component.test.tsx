/**
 * Telegraph §9's per-state cells, drawn by the coordination panel —
 * census-telegraph T6 (navigation), T106 (next step, location scope),
 * T107 (Safe Return, shared transport) and T108 (closeout).
 *
 * The server half is `artifacts/api-server/src/services/telegraph/coordinationStages.ts`
 * and its suite; this suite asserts what a person can SEE and DO with it, and
 * the refusal side of each: a control whose action cannot complete is not
 * drawn, a failed write says so, navigation declares nothing, and a closeout
 * put away stays put away.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// NOTE: intentional stub — coordinationApi reaches lib/supabase, which builds a
// client at import time and fails outside an Expo runtime. Labels, affordance
// tables and types are the real ones; only the network calls are replaced.
jest.mock('../coordination/coordinationApi.ts', () => {
  const actual = jest.requireActual('../coordination/coordinationApi.ts');
  return {
    ...actual,
    fetchCoordination: jest.fn(),
    postQuickState: jest.fn(async () => ({ ok: true, data: { id: 'q1' } })),
    postVote: jest.fn(async () => ({ ok: true, data: { id: 'v1' } })),
    proposeSharedRide: jest.fn(async () => ({ ok: true, data: { id: 'p9' } })),
    respondToAction: jest.fn(async () => ({ ok: true, data: { id: 'r9' } })),
  };
});

// NOTE: intentional stub — expo-router's navigator is not mounted under jest; the panel only asks whether its screen is in front.
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (focus: () => () => void) => require('react').useEffect(() => focus(), [focus]),
}));

// NOTE: intentional stub — kindsApi reaches lib/supabase at import time.
jest.mock('../kinds/kindsApi.ts', () => ({
  sendTypedMessage: jest.fn(async () => ({ ok: true, data: { id: 'a1' } })),
}));

// NOTE: intentional stub — the handoff opens the OS maps app through Linking;
// the test asserts WHAT is handed off, which is the panel's decision.
jest.mock('../../../lib/maps.ts', () => ({ openMapsNavigation: jest.fn() }));

// NOTE: intentional stub — the real sheet reaches services/safeReturn (and
// lib/supabase) at import time. The stub renders what the panel passed it.
jest.mock('../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => {
  const { View, Text } = require('react-native');
  return {
    SafeReturnSetupSheet: (p: { visible: boolean; suggestionReason?: string | null }) =>
      p.visible ? (
        <View testID="safe-return-sheet">
          <Text>{p.suggestionReason}</Text>
        </View>
      ) : null,
  };
});

import { CoordinationPanel, closeoutDismissKey, rendezvousDestination } from '../coordination/CoordinationPanel.tsx';
import {
  fetchCoordination,
  postQuickState,
  proposeSharedRide,
  respondToAction,
  type CoordinationResponse,
  type SharedRideView,
} from '../coordination/coordinationApi.ts';
import { openMapsNavigation } from '../../../lib/maps.ts';

const mockedPropose = proposeSharedRide as jest.MockedFunction<typeof proposeSharedRide>;
const mockedRespond = respondToAction as jest.MockedFunction<typeof respondToAction>;
const mockedMaps = openMapsNavigation as jest.MockedFunction<typeof openMapsNavigation>;
const mockedQuick = postQuickState as jest.MockedFunction<typeof postQuickState>;

const ME = 'me-1';
const FRIEND = 'friend-2';

function response(over: Partial<CoordinationResponse['coordination']> = {}): CoordinationResponse {
  return {
    coordination: {
      threadId: 't1',
      generatedAt: 'x',
      plan: { objectId: 'plan-1', title: 'Dinner with Marcus', startsAt: 'x', endsAt: 'y', leaveByAt: 'z' },
      state: 'ACTIVE',
      coordinating: true,
      legalNext: [],
      quickStates: [],
      arrivedCount: 0,
      onMyWayCount: 0,
      decisions: [],
      commitments: [],
      rendezvous: [],
      ...over,
    },
    stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE',
    scanned: 1,
  };
}

function ride(over: Partial<SharedRideView> = {}): SharedRideView {
  return {
    proposalId: 'p1',
    proposedBy: FRIEND,
    proposedAt: 'x',
    title: 'Taxi back',
    detail: null,
    riders: [FRIEND],
    declined: [],
    rosterChecked: true,
    ...over,
  };
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('T106 — Active: next step and optional location scope', () => {
  it('draws the server’s next step and labels it as a suggestion, not a declaration', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          nextStep: { kind: 'OPEN_DECISION', label: 'Decide: Which bar?', at: null, sourceMessageId: 'd1', provenance: 'DERIVED_FROM_THREAD' },
        })}
      />,
    );
    expect(screen.getByTestId('telegraph-coordination-next-step')).toBeTruthy();
    expect(screen.getByText('Next: Decide: Which bar?')).toBeTruthy();
    expect(screen.getByText('suggested')).toBeTruthy();
  });

  it('an older server that sends no next step draws no next-step row', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response()} />);
    expect(screen.queryByTestId('telegraph-coordination-next-step')).toBeNull();
  });

  it('“Share my location” appears only where the screen can open the location sheet, and opens it', async () => {
    const onShareLocation = jest.fn();
    const { rerender } = await render(
      <CoordinationPanel threadId="t1" initialResponse={response()} onShareLocation={onShareLocation} />,
    );
    await fireEvent.press(screen.getByTestId('telegraph-coordination-share-location'));
    expect(onShareLocation).toHaveBeenCalledTimes(1);
    // Verifier F7 ANSWERED (census-telegraph T106, 2026-10-17): the control used to
    // open the place sheet, which sends a pin (label, precision, no expiry), so it was
    // relabelled "Share a place". The screen now opens the SCOPE sheet from here
    // (typedCompose.component.test.tsx, T106: a scoped share with an expiry ≤ the
    // server ceiling and a registry purpose; the screen wiring is pinned there too),
    // so the control says what it does — and only because it does it.
    expect(screen.getByText('Share where you are')).toBeTruthy();
    expect(screen.getByLabelText('Share where you are with this conversation, for a limited time')).toBeTruthy();
    expect(screen.queryByText('Share a place')).toBeNull();

    await rerender(<CoordinationPanel threadId="t1" initialResponse={response()} />);
    expect(screen.queryByTestId('telegraph-coordination-share-location')).toBeNull();
  });
});

describe('T6 — navigation handoff from a meeting point', () => {
  it('“Directions” hands the checkpoint and landmark to the maps app, and declares NOTHING', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          rendezvous: [
            { messageId: 'r1', setBy: FRIEND, at: 'x', payload: { checkpoint: 'Station exit 4', landmark: 'Old Town' } },
          ],
        })}
      />,
    );
    await fireEvent.press(screen.getByTestId('telegraph-rendezvous-directions'));
    expect(mockedMaps).toHaveBeenCalledWith({ name: 'Station exit 4', city: 'Old Town' });
    // §9.1: starting navigation is not "on my way". Nothing is posted.
    expect(mockedQuick).not.toHaveBeenCalled();
  });

  it('a meeting point with no usable checkpoint offers no Directions', async () => {
    expect(rendezvousDestination({ checkpoint: '   ' })).toBeNull();
    expect(rendezvousDestination(null)).toBeNull();
    expect(rendezvousDestination({ checkpoint: 'Pier 2' })).toEqual({ name: 'Pier 2', city: null });
  });
});

describe('T107 — Returning: Safe Return and shared transport', () => {
  it('outside RETURNING there is no getting-back section', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'ACTIVE' })} />);
    expect(screen.queryByTestId('telegraph-coordination-returning')).toBeNull();
  });

  it('“Set up Safe Return” opens the Safe Return sheet, told where the crew is coming back from', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING' })} />);
    expect(screen.queryByTestId('safe-return-sheet')).toBeNull();
    await fireEvent.press(screen.getByTestId('telegraph-coordination-safe-return'));
    expect(screen.getByTestId('safe-return-sheet')).toBeTruthy();
    expect(screen.getByText('Heading back from Dinner with Marcus.')).toBeTruthy();
  });

  it('“Share a ride back” posts a SPLIT_RIDE proposal', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING' })} />);
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    expect(mockedPropose).toHaveBeenCalledWith('t1', 'Share a ride back', expect.stringMatching(/^ride-/));
    expect(screen.queryByTestId('telegraph-shared-ride-error')).toBeNull();
  });

  it.each([
    ['moves on', { ok: true, data: response({ state: 'COMPLETE', coordinating: false }) }],
    ['cannot be read', { ok: false, error: 'network' }],
  ])('T107: an open Safe Return form stays open when the plan %s', async (_what, next) => {
    const read = fetchCoordination as jest.Mock;
    read.mockResolvedValueOnce({ ok: true, data: response({ state: 'RETURNING' }) });
    const view = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    await fireEvent.press(await screen.findByTestId('telegraph-coordination-safe-return'));
    expect(screen.getByText('Heading back from Dinner with Marcus.')).toBeTruthy();
    read.mockResolvedValueOnce(next);
    await view.rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    await waitFor(() => expect(screen.queryByTestId('telegraph-coordination-safe-return')).toBeNull());
    expect(screen.getByText('Heading back from Dinner with Marcus.')).toBeTruthy();
  });

  it('T107: a RETRY after a failed proposal reuses its key; the next ride after a success gets a new one', async () => {
    mockedPropose.mockClear();
    mockedPropose.mockResolvedValueOnce({ ok: false, error: 'db_error', message: 'Try again.' });
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING' })} />);
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    const keys = mockedPropose.mock.calls.map((c) => c[2]);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('T107: after a 409 (identity already used) the retry gets a NEW key instead of looping', async () => {
    mockedPropose.mockClear();
    mockedPropose.mockResolvedValueOnce({ ok: false, error: 'conflict', message: 'This request identity has already been used.' });
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING' })} />);
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    const keys = mockedPropose.mock.calls.map((c) => c[2]);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('a refused proposal SAYS so rather than looking as if it worked', async () => {
    mockedPropose.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'You are blocked in this thread.' });
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING' })} />);
    await fireEvent.press(screen.getByTestId('telegraph-coordination-propose-ride'));
    expect(screen.getByTestId('telegraph-shared-ride-error')).toBeTruthy();
    expect(screen.getByText('You are blocked in this thread.')).toBeTruthy();
  });

  it('a ride the viewer is not on offers Join, which CONFIRMS', async () => {
    await render(
      <CoordinationPanel threadId="t1" viewerId={ME} initialResponse={response({ state: 'RETURNING', sharedRides: [ride()] })} />,
    );
    expect(screen.getByText('Taxi back · 1 riding')).toBeTruthy();
    expect(screen.getByText('Join')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-shared-ride-answer-p1'));
    expect(mockedRespond).toHaveBeenCalledWith('t1', 'p1', 'CONFIRMED');
  });

  it('a ride the viewer is on offers Leave, which DECLINES', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        viewerId={ME}
        initialResponse={response({ state: 'RETURNING', sharedRides: [ride({ riders: [FRIEND, ME] })] })}
      />,
    );
    expect(screen.getByText('Taxi back · 2 riding')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-shared-ride-answer-p1'));
    expect(mockedRespond).toHaveBeenCalledWith('t1', 'p1', 'DECLINED');
  });

  it('VERIFIER F6: the proposer can LEAVE their own ride; an unknown viewer gets no control at all', async () => {
    const { rerender } = await render(
      <CoordinationPanel threadId="t1" viewerId={FRIEND} initialResponse={response({ state: 'RETURNING', sharedRides: [ride()] })} />,
    );
    await fireEvent.press(screen.getByTestId('telegraph-shared-ride-answer-p1'));
    expect(mockedRespond).toHaveBeenCalledWith('t1', 'p1', 'DECLINED');
    await rerender(
      <CoordinationPanel threadId="t1" initialResponse={response({ state: 'RETURNING', sharedRides: [ride()] })} />,
    );
    expect(screen.queryByTestId('telegraph-shared-ride-answer-p1')).toBeNull();
  });

  it('VERIFIER F6: someone already on a ride is not offered a second one (each tap was a new ride)', async () => {
    await render(
      <CoordinationPanel threadId="t1" viewerId={ME} initialResponse={response({ state: 'RETURNING', sharedRides: [ride({ riders: [FRIEND, ME] })] })} />,
    );
    expect(screen.queryByTestId('telegraph-coordination-propose-ride')).toBeNull();
  });

  it('a ride whose riders could not be re-checked against the roster says so', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        viewerId={ME}
        initialResponse={response({ state: 'RETURNING', sharedRides: [ride({ rosterChecked: false })] })}
      />,
    );
    expect(screen.getByText('Who is still in this conversation could not be checked.')).toBeTruthy();
  });
});

describe('T108 — Complete: the closeout', () => {
  const complete = (over: Partial<CoordinationResponse['coordination']> = {}) =>
    response({
      state: 'COMPLETE',
      coordinating: false,
      closeout: {
        planObjectId: 'plan-1',
        title: 'Dinner with Marcus',
        endedAt: 'x',
        offeredUntil: 'y',
        arrivedCount: 3,
        options: ['CREATE_RECAP', 'SAVE_TO_MEMORY', 'DONE'],
      },
      ...over,
    });

  it('a just-completed plan becomes a closeout card with explicit options', async () => {
    const onOpenRecap = jest.fn();
    await render(<CoordinationPanel threadId="t1" initialResponse={complete()} onOpenRecap={onOpenRecap} />);
    expect(await screen.findByTestId('telegraph-closeout')).toBeTruthy();
    expect(screen.getByText('Plan complete')).toBeTruthy();
    expect(screen.getByText('3 said they arrived')).toBeTruthy();
    expect(screen.getByTestId('telegraph-closeout-memory-hint')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-closeout-recap'));
    expect(onOpenRecap).toHaveBeenCalledTimes(1);
  });

  it('with no way to open the recap, no recap button is drawn', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={complete()} />);
    expect(await screen.findByTestId('telegraph-closeout')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-closeout-recap')).toBeNull();
  });

  it('“Done” puts the closeout away for this plan, and it stays away', async () => {
    const { unmount } = await render(<CoordinationPanel threadId="t1" initialResponse={complete()} />);
    await fireEvent.press(await screen.findByTestId('telegraph-closeout-done'));
    expect(screen.queryByTestId('telegraph-closeout')).toBeNull();
    expect(await AsyncStorage.getItem(closeoutDismissKey('t1', 'plan-1'))).toBe('1');
    await unmount();

    await render(<CoordinationPanel threadId="t1" initialResponse={complete()} />);
    // Give the storage read its turn, then assert nothing came back.
    await screen.findByText(/./, {}, { timeout: 50 }).catch(() => null);
    expect(screen.queryByTestId('telegraph-closeout')).toBeNull();
  });

  // Verifier F2 (2026-10-05): the closeout was drawn only when the thread held
  // no commitment and no open decision — never in the threads that coordinated.
  it('VERIFIER F2: a COMPLETE plan with a COMPLETED commitment still shows the closeout', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={complete({
      commitments: [{ commitmentId: 'c1', askedBy: FRIEND, what: 'Book the table', byWhen: null, agreedBy: [], declinedBy: [], completedBy: FRIEND, completedAt: 'x', overdue: false }],
    })} />);
    expect(await screen.findByTestId('telegraph-closeout')).toBeTruthy();
  });

  it('VERIFIER F2: a COMPLETE plan with an unresolved decision shows the closeout AND the decision', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={complete({
      decisions: [{ decisionId: 'd1', askedBy: FRIEND, question: 'Same place next week?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }], resolutionRule: 'PLURALITY', deadlineAt: null, votes: [], tally: {}, resolved: false, result: null, reason: '' }],
    })} />);
    expect(await screen.findByTestId('telegraph-closeout')).toBeTruthy();
    expect(screen.getByTestId('telegraph-decision-d1')).toBeTruthy();
  });

  it('a COMPLETE plan the server offers no closeout for draws nothing', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={complete({ closeout: null })} />);
    await screen.findByText(/./, {}, { timeout: 50 }).catch(() => null);
    expect(screen.queryByTestId('telegraph-closeout')).toBeNull();
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
  });
});

describe('the conversation screen hands the panel what its controls need', () => {
  // Source-level, because app/messages/[id].tsx cannot be mounted under jest-expo
  // (census §41.7). A control the screen does not wire is not drawn, so a lost
  // prop here would make the recap, location-scope and ride controls silently
  // vanish rather than fail.
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const dm: string = readFileSync(join(__dirname, '../../../../app/messages/[id].tsx'), 'utf8');
  const mount = dm.split('\n').find((l) => l.includes('<CoordinationPanel ')) ?? '';

  it('mounts the panel with the viewer, the recap opener and the location sheet opener', () => {
    expect(mount).toContain('viewerId={userId');
    expect(mount).toMatch(/onOpenRecap=\{threadRecap\.available \? \(\) => setShowRecap\(true\) : undefined\}/);
    expect(mount).toContain("onShareLocation={() => setTypedCompose('LOCATION_SCOPE')}"); // census-telegraph T106: the time-limited SCOPE sheet, not the place sheet
  });
});
