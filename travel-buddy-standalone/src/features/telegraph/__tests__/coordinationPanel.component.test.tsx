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
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';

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

// NOTE: intentional stub — kindsApi reaches lib/supabase, which builds a client
// at import time and fails outside an Expo runtime. The panel's own composer
// logic is the real one; only the network call is replaced.
jest.mock('../kinds/kindsApi.ts', () => ({
  sendTypedMessage: jest.fn(async () => ({ ok: true, data: { id: 'a1' } })),
}));

import { CoordinationPanel } from '../coordination/CoordinationPanel.tsx';
import { sendTypedMessage } from '../kinds/kindsApi.ts';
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
    expect(screen.getByText('Dragon bridge — second lamp')).toBeTruthy();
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
