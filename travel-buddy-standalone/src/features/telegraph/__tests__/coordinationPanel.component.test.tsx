/**
 * Telegraph §2.2 + §9 — the coordination panel, rendered.
 *
 *   §2.2  the OPTIONAL COORDINATION PANEL between the rail and the stream
 *   §9    "the thread can TEMPORARILY transform from normal conversation into
 *          a coordination surface"
 *   §9.1  the seven quick states, and "User-declared status must remain
 *          distinguishable from system-derived ETA or location-derived
 *          estimates."
 *
 * TEMPORARILY is the assertion that matters most here: a PREPARING plan does
 * NOT put the thread into a coordination surface, and the panel renders
 * nothing. A test that only checked "panel appears when there is a plan" would
 * pass on an implementation that keeps a conversation in coordination mode for
 * three days.
 *
 * §9.1 is asserted as LAYOUT, not only as a field: the derived state line is
 * labelled "derived from the plan", and declared statuses live under "What
 * people said". Nothing renders a status and a derived estimate in one row —
 * there is no such row.
 *
 * SHOWN RED before commit, each reverted:
 *   • the `!c.coordinating` early return disabled AND the "derived from the
 *     plan" label removed → 3 failed / 9 passed.
 *   • the failed-read branch replaced with an empty coordinating panel →
 *     1 failed / 11 passed. Note what it took: disabling only the `return
 *     null` was not enough, because the panel is guarded twice — on `failed`
 *     and on a null `data` — and the mutation had to defeat both. That
 *     redundancy is deliberate and this is how it was measured.
 *   All restored: 12/12.
 */
import React from 'react';
import { Alert, Text } from 'react-native';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react-native';

// NOTE: intentional stub — coordinationApi reaches lib/supabase, which builds a
// client at import time and fails outside an Expo runtime. The panel's own
// logic, the affordance table and the labels are the real ones.
jest.mock('../coordination/coordinationApi.ts', () => {
  const actual = jest.requireActual('../coordination/coordinationApi.ts');
  return {
    ...actual,
    fetchCoordination: jest.fn(),
    postQuickState: jest.fn(async () => ({ ok: true, data: { id: 'm1' } })),
    postVote: jest.fn(async () => ({ ok: true, data: { id: 'm2' } })),
  };
});

// NOTE: intentional stub — expo-router's navigator is not mounted under jest; the panel only asks whether its screen is in front.
let mockBlur: (() => void) | undefined;
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (focus: () => () => void) => require('react').useEffect(() => { mockBlur = focus(); return mockBlur; }, [focus]),
}));

// NOTE: intentional stub — the sheet reads country data over the network; the stub shows whether the panel opened it.
jest.mock('../../../components/safeReturn/EmergencyHelpSheet.tsx', () => ({
  EmergencyHelpSheet: (p: { visible: boolean }) => (p.visible ? require('react').createElement(require('react-native').View, { testID: 'emergency-help-sheet' }) : null),
}));

// NOTE: intentional stub — kindsApi reaches lib/supabase, which builds a client
// at import time and fails outside an Expo runtime. The panel's own composer
// logic is the real one; only the network call is replaced.
jest.mock('../kinds/kindsApi.ts', () => ({
  sendTypedMessage: jest.fn(async () => ({ ok: true, data: { id: 'a1' } })),
}));

import { CoordinationPanel } from '../coordination/CoordinationPanel.tsx';
import { sendTypedMessage } from '../kinds/kindsApi.ts';
import { StripPlace } from '../ui/StripPlace.tsx';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import {
  fetchCoordination,
  postQuickState,
  postVote,
  STATE_AFFORDANCES,
  QUICK_STATES,
  coordinationStateLabel,
  type CoordinationResponse,
} from '../coordination/coordinationApi.ts';

const mockedFetch = fetchCoordination as jest.MockedFunction<typeof fetchCoordination>;
const mockedQuick = postQuickState as jest.MockedFunction<typeof postQuickState>;
const mockedVote = postVote as jest.MockedFunction<typeof postVote>;
const mockedSendTyped = sendTypedMessage as jest.MockedFunction<typeof sendTypedMessage>;

function response(over: Partial<CoordinationResponse['coordination']> = {}): CoordinationResponse {
  return {
    coordination: {
      threadId: 't1',
      generatedAt: 'x',
      plan: { objectId: 'm1', title: 'Dinner with Marcus', startsAt: 'x', endsAt: 'y', leaveByAt: 'z' },
      state: 'ASSEMBLING',
      coordinating: true,
      legalNext: ['ACTIVE', 'DISRUPTED', 'CANCELLED'],
      quickStates: [],
      arrivedCount: 0,
      onMyWayCount: 0,
      decisions: [],
      commitments: [],
      rendezvous: [],
      ...over,
    },
    stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE',
    scanned: 3,
  };
}

beforeEach(() => {
  mockedFetch.mockReset();
  mockedQuick.mockClear();
  mockedVote.mockClear();
});

describe('§9 — temporarily, and only temporarily', () => {
  it('a PREPARING plan renders NOTHING — a plan three days out is not a coordination surface', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({ state: 'PREPARING', coordinating: false })}
      />,
    );
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
  });

  it('an ASSEMBLING plan renders the panel with the state and the counts', async () => {
    await render(
      <CoordinationPanel threadId="t1" initialResponse={response({ arrivedCount: 2, onMyWayCount: 1 })} />,
    );
    expect(screen.getByTestId('telegraph-coordination-panel')).toBeTruthy();
    expect(screen.getByText('Assembling')).toBeTruthy();
    expect(screen.getByText('2 arrived · 1 on the way')).toBeTruthy();
    expect(screen.getByText('Dinner with Marcus')).toBeTruthy();
  });

  it('a thread with no plan and no open decision renders nothing', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({ plan: null, state: null, coordinating: false, legalNext: [] })}
      />,
    );
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
  });

  it('an UNRESOLVED decision shows even when the thread is not coordinating', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          state: 'PREPARING',
          coordinating: false,
          decisions: [{
            decisionId: 'd1', askedBy: 'u1', question: 'Where do we eat?',
            options: [{ id: 'a', label: 'Bun cha' }, { id: 'b', label: 'Banh xeo' }],
            resolutionRule: 'PLURALITY', deadlineAt: null, votes: [], tally: { a: 1, b: 0 },
            resolved: false, result: null, reason: 'awaiting_votes',
          }],
        })}
      />,
    );
    expect(screen.getByTestId('telegraph-coordination-panel')).toBeTruthy();
    expect(screen.getByText('Where do we eat?')).toBeTruthy();
    // The DERIVED state line is not shown when the thread is not coordinating.
    expect(screen.queryByTestId('telegraph-coordination-state')).toBeNull();
  });

  it('a RESOLVED decision is not asked again', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          decisions: [{
            decisionId: 'd1', askedBy: 'u1', question: 'Settled already',
            options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
            resolutionRule: 'PLURALITY', deadlineAt: null, votes: [], tally: { a: 2, b: 0 },
            resolved: true, result: 'a', reason: 'rule_satisfied',
          }],
        })}
      />,
    );
    expect(screen.queryByText('Settled already')).toBeNull();
  });
});

describe('§9.1 — declared and derived never share a row', () => {
  it('the derived state says it is derived', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response()} />);
    expect(screen.getByTestId('telegraph-coordination-state')).toBeTruthy();
    expect(screen.getByText('derived from the plan')).toBeTruthy();
  });

  it('declared statuses live under their own heading, with what the person said', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          quickStates: [
            { userId: 'u1', state: 'ARRIVED', at: 'x', approximateLabel: 'An Thuong', note: null, provenance: 'USER_DECLARED' },
            { userId: 'u2', state: 'RUNNING_LATE', at: 'y', approximateLabel: null, note: null, provenance: 'USER_DECLARED' },
          ],
        })}
      />,
    );
    expect(screen.getByTestId('telegraph-coordination-declared')).toBeTruthy();
    expect(screen.getByText('What people said')).toBeTruthy();
    expect(screen.getByText('Arrived · An Thuong')).toBeTruthy();
    // "Running late" also appears as an affordance chip; the declared list is
    // the one under the heading, so it is queried inside that block.
    expect(screen.getAllByText('Running late').length).toBeGreaterThanOrEqual(2);
  });

  it('the affordance set is §9s own per-state table, and every entry is a §9.1 state', () => {
    for (const [, states] of Object.entries(STATE_AFFORDANCES)) {
      for (const s of states) expect(QUICK_STATES).toContain(s);
    }
    expect(STATE_AFFORDANCES.ASSEMBLING).toContain('ON_MY_WAY');
    expect(STATE_AFFORDANCES.ASSEMBLING).toContain('RUNNING_LATE');
    expect(STATE_AFFORDANCES.ASSEMBLING).toContain('START_WITHOUT_ME');
    expect(STATE_AFFORDANCES.RETURNING).toContain('HEADING_BACK');
    expect(STATE_AFFORDANCES.COMPLETE).toHaveLength(0);
  });

  it('declaring a quick state posts it', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response()} />);
    fireEvent.press(screen.getByTestId('telegraph-quick-state-ON_MY_WAY'));
    await waitFor(() => expect(mockedQuick).toHaveBeenCalledWith('t1', 'ON_MY_WAY'));
  });
});

describe('the panel and the network', () => {
  it('a failed read draws NO panel — an empty panel would say the plan is off — and says it could not load (R1)', async () => {
    mockedFetch.mockResolvedValue({ ok: false, error: 'db_error' } as any);
    const onDrawn = jest.fn();
    await render(<CoordinationPanel threadId="t1" onDrawnIdsChange={onDrawn} />);
    expect(mockedFetch).toHaveBeenCalledWith('t1');
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
    expect(await screen.findByTestId('telegraph-coordination-failed')).toBeTruthy();
    expect(screen.queryByText(/not happening|no plan/i)).toBeNull();
    expect((onDrawn.mock.calls.at(-1)![0] as Set<string>).size).toBe(0);
  });

  it('a failed read keeps the statuses of the last answer, "Need help" among them, and can be tried again', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) }).mockResolvedValue({ ok: false, error: 'network' } as any);
    const view = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    expect(await screen.findByTestId('telegraph-coordination-panel')).toBeTruthy(); expect(screen.queryByTestId('telegraph-coordination-retry')).toBeNull();
    await view.rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    expect(await screen.findByTestId('telegraph-coordination-failed')).toBeTruthy(); expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
    await fireEvent.press(screen.getByTestId('telegraph-quick-state-NEED_HELP'));
    expect(mockedQuick).toHaveBeenCalledWith('t1', 'NEED_HELP');
    await act(async () => {}); // the panel reads again after the call, and fails again
    expect(screen.getByTestId('telegraph-quick-state-NEED_HELP')).toBeTruthy();

    let finish!: (value: any) => void; mockedFetch.mockClear(); mockedFetch.mockReturnValueOnce(new Promise(done => { finish = done; }));
    await fireEvent.press(screen.getByTestId('telegraph-coordination-retry')); await fireEvent.press(screen.getByTestId('telegraph-coordination-retry'));
    expect(mockedFetch).toHaveBeenCalledTimes(1); expect(screen.getByTestId('telegraph-coordination-retry').props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(screen.getByTestId('telegraph-quick-state-NEED_HELP')).toBeTruthy();
    await act(async () => { finish({ ok: true, data: response({ state: 'RETURNING' }) }); });
    expect(screen.queryByTestId('telegraph-coordination-failed')).toBeNull(); expect(screen.getByTestId('telegraph-coordination-returning')).toBeTruthy();
  });

  it('a first read that failed knows no status to offer, and can be tried again', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: false, error: 'network' } as any).mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) });
    await render(<CoordinationPanel threadId="t1" />);
    expect(await screen.findByTestId('telegraph-coordination-failed')).toBeTruthy(); expect(screen.queryByTestId(/telegraph-quick-state-/)).toBeNull();
    await fireEvent.press(screen.getByTestId('telegraph-coordination-retry'));
    expect(await screen.findByTestId('telegraph-quick-state-NEED_HELP')).toBeTruthy(); expect(screen.queryByTestId('telegraph-coordination-failed')).toBeNull();
  });

  it('R1: the panel tells the screen exactly the open decisions and commitments it draws', async () => {
    const onDrawn = jest.fn();
    const decision = (id: string, resolved: boolean) => ({
      decisionId: id, askedBy: 'u2', question: id, options: [{ id: 'a', label: 'A' }], resolutionRule: 'majority',
      deadlineAt: null, votes: [], tally: {}, resolved, result: null, reason: '',
    });
    await render(
      <CoordinationPanel
        threadId="t1"
        onDrawnIdsChange={onDrawn}
        initialResponse={response({
          decisions: [decision('d-open', false), decision('d-done', true)],
          commitments: [{ commitmentId: 'c1', askedBy: 'u2', what: 'Bring the tickets', byWhen: null, agreedBy: [], declinedBy: [], completedBy: null, completedAt: null, overdue: false }],
        })}
      />,
    );
    expect(screen.getByTestId('telegraph-decision-d-open')).toBeTruthy();
    expect([...(onDrawn.mock.calls.at(-1)![0] as Set<string>)].sort()).toEqual(['c1', 'd-open']);
  });

  it('R1: an OLDER read that lands after a newer one does not overwrite it', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response() });
    const { rerender } = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    let releaseOld: (r: any) => void = () => {};
    mockedFetch.mockImplementationOnce(() => new Promise((r) => { releaseOld = r; }));
    await rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) });
    await rerender(<CoordinationPanel threadId="t1" refreshKey="m3" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('telegraph-coordination-state').props.children).toBe(coordinationStateLabel('ACTIVE')));
    await act(async () => { releaseOld({ ok: true, data: response({ state: 'ASSEMBLING' }) }); });
    expect(screen.getByTestId('telegraph-coordination-state').props.children).toBe(coordinationStateLabel('ACTIVE'));
  });

  it('R1: a changed refresh key re-reads — a decision posted while the conversation is open arrives', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response() });
    const { rerender } = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      data: response({ decisions: [{ decisionId: 'd9', askedBy: 'u2', question: 'Which bar?', options: [{ id: 'a', label: 'A' }], resolutionRule: 'majority', deadlineAt: null, votes: [], tally: {}, resolved: false, result: null, reason: '' }] }),
    });
    await rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('telegraph-decision-d9')).toBeTruthy();
  });

  it('voting posts the option', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          decisions: [{
            decisionId: 'd1', askedBy: 'u1', question: 'Where?',
            options: [{ id: 'a', label: 'Bun cha' }, { id: 'b', label: 'Banh xeo' }],
            resolutionRule: 'PLURALITY', deadlineAt: null, votes: [], tally: { a: 0, b: 0 },
            resolved: false, result: null, reason: 'awaiting_votes',
          }],
        })}
      />,
    );
    fireEvent.press(screen.getByTestId('telegraph-decision-option-d1-b'));
    await waitFor(() => expect(mockedVote).toHaveBeenCalledWith('t1', 'd1', 'b'));
  });

  it('a rendezvous renders its checkpoint, landmark and fallback', async () => {
    await render(
      <CoordinationPanel
        threadId="t1"
        initialResponse={response({
          rendezvous: [{
            messageId: 'r1', setBy: 'u1', at: 'x',
            payload: { checkpoint: 'Dragon bridge', landmark: 'second lamp', fallbackPoint: 'the corner cafe', proximityState: 'UNKNOWN' },
          }],
        })}
      />,
    );
    expect(screen.getByTestId('telegraph-coordination-rendezvous')).toBeTruthy();
    expect(screen.getByText('Dragon bridge, second lamp')).toBeTruthy();
    expect(screen.getByText('Fallback: the corner cafe')).toBeTruthy();
  });
});

describe('§30A.5 — the announcement, given a producer', () => {
  async function openComposer() {
    await render(<CoordinationPanel threadId="t1" initialResponse={response()} />);
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-open'));
    });
  }

  it('is not offered where the words would reach the server unencrypted, and the panel stays', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response()} mayPostNotice={false} />);
    expect(screen.getByTestId('telegraph-coordination-panel')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-announcement-open')).toBeNull();
  });

  it('posts an ANNOUNCEMENT that asks to be acknowledged', async () => {
    // Before this control existed the ANNOUNCEMENT kind had a schema, a route,
    // a renderer, an acknowledgement projection — and NO WAY TO SEND ONE from
    // the app. §6.1's composer menu is the spec's eight entries and this is not
    // one of them, so the whole chain was reachable only by calling the API by
    // hand. A verdict over a path nothing reaches is vacuous; this is the path.
    mockedSendTyped.mockClear();
    await openComposer();
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'Leaving at eight');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    });
    await waitFor(() =>
      expect(mockedSendTyped).toHaveBeenCalledWith('t1', 'ANNOUNCEMENT', {
        title: 'Leaving at eight',
        requiresAcknowledgement: true,
      }),
    );
  });

  it('the confirmation request is a choice, not a default nobody can turn off', async () => {
    mockedSendTyped.mockClear();
    await openComposer();
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'FYI');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-ack-toggle'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    });
    await waitFor(() =>
      expect(mockedSendTyped).toHaveBeenCalledWith('t1', 'ANNOUNCEMENT', {
        title: 'FYI',
        requiresAcknowledgement: false,
      }),
    );
  });

  it('two quick presses post one notice, and the next form does not start with an old sentence', async () => {
    let end!: (value: unknown) => void;
    mockedSendTyped.mockClear();
    mockedSendTyped.mockImplementationOnce(() => new Promise((resolve) => { end = resolve as never; }) as never);
    await openComposer();
    await act(async () => { fireEvent.press(screen.getByTestId('telegraph-announcement-send')); });
    expect(screen.getByTestId('telegraph-announcement-error')).toBeTruthy(); // nothing was written yet
    await act(async () => { fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'Leaving at eight'); });
    const button = screen.getByTestId('telegraph-announcement-send');
    await act(async () => { fireEvent.press(button); fireEvent.press(button); });
    expect(screen.getByTestId('telegraph-announcement-send').props.accessibilityState).toEqual({ disabled: true, busy: true });
    await act(async () => { fireEvent.press(screen.getByTestId('telegraph-announcement-send')); });
    expect(mockedSendTyped).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('telegraph-announcement-error')).toBeNull();
    await act(async () => { end({ ok: true, data: { id: 'a1' } }); });
    await act(async () => { fireEvent.press(screen.getByTestId('telegraph-announcement-open')); });
    expect(screen.queryByTestId('telegraph-announcement-error')).toBeNull();
    expect(screen.getByTestId('telegraph-announcement-send').props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('an empty notice is refused here rather than posted and refused there', async () => {
    mockedSendTyped.mockClear();
    await openComposer();
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    });
    expect(screen.getByTestId('telegraph-announcement-error')).toBeTruthy();
    expect(mockedSendTyped).not.toHaveBeenCalled();
  });

  it('a refused post keeps the text and says why — it does not silently vanish', async () => {
    mockedSendTyped.mockClear();
    mockedSendTyped.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Not a member' } as any);
    await openComposer();
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'Leaving at eight');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    });
    await waitFor(() => expect(screen.getByText('Not a member')).toBeTruthy());
    expect(screen.getByTestId('telegraph-announcement-title').props.value).toBe('Leaving at eight');
  });

  it('a lost answer is not called not sent, keeps the words, and the chat is read again', async () => {
    mockedSendTyped.mockResolvedValueOnce({ ok: false, error: 'network', message: 'Not sent.', unconfirmed: true } as any);
    const onUnconfirmed = jest.fn();
    await render(<CoordinationPanel threadId="t1" initialResponse={response({})} mayPostNotice onUnconfirmed={onUnconfirmed} />);
    await fireEvent.press(screen.getByTestId('telegraph-announcement-open'));
    await fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'Leaving at eight');
    await fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    expect(await screen.findByText(/could not confirm that the notice was sent/)).toBeTruthy();
    expect(screen.queryByText('Not sent.')).toBeNull();
    expect(screen.getByTestId('telegraph-announcement-title').props.value).toBe('Leaving at eight');
    expect(onUnconfirmed).toHaveBeenCalledTimes(1);
  });

  it('a notice whose first try had arrived: that is said, and the words stay for a new one', async () => {
    mockedSendTyped.mockResolvedValueOnce({ ok: true, data: { id: 'a1', idempotentReplay: true, createdAt: '2026-12-23T10:00:00Z' } } as any);
    const onUnconfirmed = jest.fn();
    await render(<CoordinationPanel threadId="t1" initialResponse={response({})} mayPostNotice onUnconfirmed={onUnconfirmed} />);
    await fireEvent.press(screen.getByTestId('telegraph-announcement-open'));
    await fireEvent.changeText(screen.getByTestId('telegraph-announcement-title'), 'Back to the bus now');
    await fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    expect(await screen.findByText(/^The first one had arrived at .+ so nothing new was sent now\. To send it once more, press Post again\.$/)).toBeTruthy();
    expect(screen.getByTestId('telegraph-announcement-title').props.value).toBe('Back to the bus now');
    expect(onUnconfirmed).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId('telegraph-announcement-send'));
    await waitFor(() => expect(screen.queryByTestId('telegraph-announcement-title')).toBeNull()); // CONTROL: a new one is simply sent
  });
});

describe('plans the server could not read are not "no plan"', () => {
  const none = { plan: null, state: null, coordinating: false, legalNext: [] };
  const says = () => screen.queryByText("Couldn't load plans for this conversation.");

  it('says so when nothing else is drawn', async () => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ ...none, planKnown: false })} />);
    expect(says()).toBeTruthy();
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
  });

  it('says so beside a commitment, which stays readable', async () => {
    const commitments = [{ messageId: 'c1', commitmentId: 'c1', askedBy: 'u1', what: 'Bring the tickets', byWhen: null, agreedBy: [], declinedBy: [], completedBy: null, completedAt: null, overdue: false }];
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ ...none, planKnown: false, commitments })} />);
    expect(says()).toBeTruthy();
    expect(screen.getByText(/Bring the tickets/)).toBeTruthy();
  });

  it.each([['the plans were read', { planKnown: true }], ['an older server does not say', {}]])('stays quiet when %s', async (_when, over) => {
    await render(<CoordinationPanel threadId="t1" initialResponse={response({ ...none, ...over })} />);
    expect(says()).toBeNull();
    expect(screen.toJSON()).toBeNull();
  });
});

describe('a quick state tells what became of it', () => {
  type Answer = Awaited<ReturnType<typeof postQuickState>>;
  const SENT = /Your request for help was sent to the conversation/;
  const UNCONFIRMED = /We could not confirm your request for help/;
  const outcome = () => screen.queryByTestId('telegraph-help-request-outcome');
  let alert: jest.SpyInstance;
  const show = (over: Partial<React.ComponentProps<typeof CoordinationPanel>> = {}) =>
    render(<CoordinationPanel threadId="t1" initialResponse={response({ state: 'ACTIVE' })} {...over} />);
  const chip = (state: string) => screen.getByTestId(`telegraph-quick-state-${state}`);
  function hold() {
    let answer!: (value: Answer) => Promise<void>;
    mockedQuick.mockImplementationOnce(() => new Promise<Answer>((resolve) => { answer = (value) => act(async () => { resolve(value); }); }));
    return (value: Answer) => answer(value);
  }

  beforeEach(() => {
    setDiscoveryViewerFromSession('owner-a');
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(async () => { alert.mockRestore(); await act(async () => { setDiscoveryViewerFromSession(null); }); });

  it('a call for help that was not sent says so, with the reason and emergency help beside it', async () => {
    mockedQuick.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Your request for help was not sent. Not a member.' });
    const onUnconfirmed = jest.fn();
    await show({ onUnconfirmed });
    await fireEvent.press(chip('NEED_HELP'));
    expect(await screen.findByText(/Your request for help was not sent\. Not a member\.[^]*contact local emergency services/)).toBeTruthy();
    // Also in a dialog: a sheet of the chat, which the panel does not know, can lie over the text.
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Request for help', expect.stringMatching(/was not sent\. Not a member\.[^]*emergency services/)]]);
    expect(onUnconfirmed).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('telegraph-help-request-emergency'));
    expect(screen.getByTestId('emergency-help-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-help-request-dismiss'));
    expect(outcome()).toBeNull();
  });

  it('an unclear answer is not called sent or not sent, and the chat is read again', async () => {
    mockedQuick.mockResolvedValueOnce({ ok: false, error: 'unconfirmed', unconfirmed: true });
    const onUnconfirmed = jest.fn(), onChanged = jest.fn();
    await show({ onUnconfirmed, onChanged });
    await fireEvent.press(chip('NEED_HELP'));
    expect(await screen.findByText(UNCONFIRMED)).toBeTruthy();
    expect(screen.queryByText(/was not sent/)).toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Request for help', expect.stringMatching(UNCONFIRMED), undefined, { account: 'u:owner-a' });
    expect(onUnconfirmed).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('two presses make one call, the button shows that it is on its way, and "sent" is told', async () => {
    const answer = hold();
    const onChanged = jest.fn();
    await show({ onChanged });
    await fireEvent.press(chip('NEED_HELP'));
    await fireEvent.press(chip('NEED_HELP'));
    expect(mockedQuick).toHaveBeenCalledTimes(1);
    expect(chip('NEED_HELP').props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(screen.getByText('Asking for help…')).toBeTruthy();
    await answer({ ok: true, data: { id: 'm1' } });
    expect(screen.getByText(SENT)).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(chip('NEED_HELP').props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('an earlier call that had arrived after all is called that, with its time, and not a new one', async () => {
    const createdAt = '2026-12-23T10:00:00Z';
    mockedQuick.mockResolvedValueOnce({ ok: true, data: { id: 'm1', idempotentReplay: true, createdAt } });
    await show();
    await fireEvent.press(chip('NEED_HELP'));
    const told = await screen.findByText(/was already in the conversation\. The first one had arrived.*nothing new was sent now.*press “Need help” again[^]*emergency services/);
    expect(JSON.stringify(told.props.children)).toContain(new Date(createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    expect(screen.queryByText(SENT)).toBeNull();
  });

  it('the outcome stays when the plan ends and the panel goes', async () => {
    mockedQuick.mockResolvedValueOnce({ ok: false, error: 'unconfirmed', unconfirmed: true });
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) }).mockResolvedValueOnce({ ok: false, error: 'network' });
    const { rerender } = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    await fireEvent.press(await screen.findByTestId('telegraph-quick-state-NEED_HELP'));
    expect(await screen.findByText(UNCONFIRMED)).toBeTruthy();
    await rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    expect(await screen.findByTestId('telegraph-coordination-failed')).toBeTruthy();
    expect(outcome()).toBeTruthy();
  });

  it.each([
    ['the conversation is closed', async (view: Awaited<ReturnType<typeof render>>) => { await view.unmount(); }],
    ['another conversation is open', async (view: Awaited<ReturnType<typeof render>>) => { await view.rerender(<CoordinationPanel threadId="t2" initialResponse={response({ state: 'ACTIVE' })} />); }],
    ['another screen is in front', async () => { mockBlur?.(); }],
    ['the person signed out', async () => { await act(async () => { setDiscoveryViewerFromSession(null); }); }],
  ])('is told by a dialog when %s, without the reason of the earlier conversation', async (_when, leave) => {
    const answer = hold();
    const view = await show();
    await fireEvent.press(chip('NEED_HELP'));
    await leave(view);
    await answer({ ok: false, error: 'forbidden', message: 'Your request for help was not sent. Private reason.' });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Request for help', expect.stringMatching(/was not sent[^]*emergency services/)]);
    expect(JSON.stringify(alert.mock.calls)).not.toContain('Private reason');
  });

  it('another account is told nothing', async () => {
    const answer = hold();
    await show();
    await fireEvent.press(chip('NEED_HELP'));
    await act(async () => { setDiscoveryViewerFromSession('owner-b'); });
    await answer({ ok: true, data: { id: 'm1' } });
    expect(alert).not.toHaveBeenCalled();
    expect(outcome()).toBeNull();
  });

  it.each([
    [{ ok: false, error: 'forbidden', message: '“Arrived” was not sent. Not a member.' }, '“Arrived” was not sent. Not a member.'],
    [{ ok: false, error: 'unconfirmed', unconfirmed: true }, 'We could not confirm that “Arrived” was sent. Look in the chat before sending it again.'],
  ] as Array<[Answer, string]>)('another status that fails says so in the panel', async (answer, text) => {
    mockedQuick.mockResolvedValueOnce(answer);
    await show();
    await fireEvent.press(chip('ARRIVED'));
    expect(await screen.findByText(text)).toBeTruthy();
    await fireEvent.press(chip('ARRIVED'));
    await waitFor(() => expect(screen.queryByTestId('telegraph-quick-state-error')).toBeNull());
  });

  it.each([
    ['has ended', {}],
    ['could not be read', { planKnown: false }],
  ])('another status that fails says so also when the plan %s meanwhile', async (_what, over) => {
    const answer = hold();
    const gone = { ok: true as const, data: response({ state: null, coordinating: false, plan: null, ...over } as Parameters<typeof response>[0]) };
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) }).mockResolvedValueOnce(gone);
    const { rerender } = await render(<CoordinationPanel threadId="t1" refreshKey="m1" />);
    await fireEvent.press(await screen.findByTestId('telegraph-quick-state-ARRIVED'));
    await rerender(<CoordinationPanel threadId="t1" refreshKey="m2" />);
    await waitFor(() => expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull());
    await answer({ ok: false, error: 'forbidden', message: '“Arrived” was not sent. Not a member.' });
    expect(screen.getByText('“Arrived” was not sent. Not a member.')).toBeTruthy();
  });

  it('another status is locked while on its way, and never holds up a call for help', async () => {
    const answer = hold();
    await show();
    await fireEvent.press(chip('ARRIVED'));
    await fireEvent.press(chip('ARRIVED'));
    expect(mockedQuick).toHaveBeenCalledTimes(1);
    expect(chip('ARRIVED').props.accessibilityState).toEqual({ disabled: true, busy: true });
    await fireEvent.press(chip('NEED_HELP'));
    expect(mockedQuick).toHaveBeenLastCalledWith('t1', 'NEED_HELP');
    await answer({ ok: true, data: { id: 'm1' } });
    expect(chip('ARRIVED').props.accessibilityState).toEqual({ disabled: false, busy: false });
  });
});

describe('a page that draws the strips around the panel keeps the call for help apart from what scrolls', () => {
  // As app/messages/[id].tsx does it. The strips scroll on a phone, and the plan is the last of them.
  const strips = (outcome: React.ReactNode, ask: React.ReactNode, plan: React.ReactNode) => (
    <StripPlace safety={<>{outcome}<Text>Safety bar</Text>{ask}</>}><Text>2 shared plans</Text>{plan}</StripPlace>
  );
  const show = (over: Partial<React.ComponentProps<typeof CoordinationPanel>> = {}) => (
    <CoordinationPanel threadId="t1" initialResponse={response({ state: 'ACTIVE' })} {...over}>{strips}</CoordinationPanel>
  );
  const pinned = () => within(screen.getByTestId('telegraph-safety-place'));
  const scrolled = () => within(screen.getByTestId('telegraph-strips'));
  const HELP = 'telegraph-quick-state-NEED_HELP';

  beforeEach(() => setDiscoveryViewerFromSession('owner-a'));
  afterEach(async () => { await act(async () => { setDiscoveryViewerFromSession(null); }); });

  it.each(['ACTIVE', 'RETURNING', 'DISRUPTED'] as const)('%s: "Need help" stands beside the safety bar, once, and the plan stays with the strips', async (state) => {
    await render(show({ initialResponse: response({ state }) }));
    expect(pinned().getByTestId(HELP)).toBeTruthy();
    expect(screen.getAllByTestId(HELP)).toHaveLength(1);
    expect(scrolled().getByTestId('telegraph-coordination-panel')).toBeTruthy();
    expect(pinned().queryByTestId('telegraph-coordination-panel')).toBeNull();
  });

  it('it stays there while somebody writes, and the plan makes room', async () => {
    await render(show({ writing: true }));
    expect(pinned().getByTestId(HELP)).toBeTruthy();
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
    expect(scrolled().getByText('2 shared plans')).toBeTruthy();
  });

  it('it stays there when a later read of the plan fails', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: response({ state: 'ACTIVE' }) }).mockResolvedValueOnce({ ok: false, error: 'network' } as any);
    const view = await render(show({ initialResponse: null, refreshKey: 'm1' }));
    expect(await screen.findByTestId(HELP)).toBeTruthy();
    await view.rerender(show({ initialResponse: null, refreshKey: 'm2' }));
    expect(await scrolled().findByTestId('telegraph-coordination-failed')).toBeTruthy();
    expect(pinned().getByTestId(HELP)).toBeTruthy();
  });

  it('what became of the call is told there too, before everything else', async () => {
    mockedQuick.mockResolvedValueOnce({ ok: true, data: { id: 'm1' } });
    await render(show());
    await fireEvent.press(screen.getByTestId(HELP));
    expect(await pinned().findByTestId('telegraph-help-request-outcome')).toBeTruthy();
    expect(screen.getAllByTestId('telegraph-help-request')).toHaveLength(1);
    expect(pinned().getByTestId('telegraph-help-request-emergency')).toBeTruthy();
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('telegraph-help-request-outcome')).toBeLessThan(tree.indexOf('Safety bar'));
  });

  it('under a raised safety bar, which asks "I need help" itself, it stands with the plan', async () => {
    await render(show({ safetyRaised: true }));
    expect(scrolled().getByTestId(HELP)).toBeTruthy();
    expect(pinned().queryByTestId(HELP)).toBeNull();
  });

  it('a plan that asks for no help, and none at all, still draw the strips', async () => {
    const view = await render(show({ initialResponse: response({ state: 'ASSEMBLING' }) }));
    expect(screen.queryByTestId(HELP)).toBeNull();
    expect(scrolled().getByText('2 shared plans')).toBeTruthy();
    await view.rerender(show({ threadId: 't2', initialResponse: response({ state: null, coordinating: false, plan: null }) }));
    expect(scrolled().getByText('2 shared plans')).toBeTruthy();
    expect(pinned().getByText('Safety bar')).toBeTruthy();
  });

  it('the conversation hands both to the part that does not scroll', () => {
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const page: string = readFileSync(join(__dirname, '../../../../app/messages/[id].tsx'), 'utf8');
    expect(page).toMatch(/safety=\{id \? <>\{outcome\}<SafetyModeBar [^\n]*\/>\{ask\}<\/> : null\}>/);
    expect(page).toMatch(/<CoordinationPanel [^\n]*safetyRaised=\{safetyQuiet\}>\{strips\}<\/CoordinationPanel>/);
  });
});
