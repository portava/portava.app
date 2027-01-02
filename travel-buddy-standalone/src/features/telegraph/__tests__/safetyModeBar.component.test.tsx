/**
 * Telegraph §15.2 — census-telegraph T218: while the conversation's safety mode
 * is raised, the affordances §15.2 names are PROMOTED, in the order the server
 * served them, and entertainment is put out of the way.
 *
 * Asserted as what a person sees and what each control does, plus the refusal
 * side: NORMAL draws nothing, an affordance the screen cannot perform is not
 * drawn, an unknown id is not guessed at, a failed status post says so, and a
 * failed REFRESH does not take a raised bar down.
 */
import React from 'react';
import { AccessibilityInfo, Alert, Platform } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — expo-router's navigator is not mounted under jest;
// the test asserts WHERE the bar sends a person.
let mockBlur: (() => void) | undefined;
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: (focus: () => () => void) => require('react').useEffect(() => {
    mockBlur = focus();
    return mockBlur;
  }, [focus]),
}));

// NOTE: intentional stub — kindsApi reaches lib/supabase at import time.
jest.mock('../kinds/kindsApi.ts', () => ({
  sendTypedMessage: jest.fn(async () => ({ ok: true, data: { id: 's1', msgType: 'safety', subtype: null } })),
}));

// NOTE: intentional stub — safetyModeApi reaches lib/supabase at import time.
// The mode predicates are the real ones; only the network read is replaced.
jest.mock('../safety/safetyModeApi.ts', () => {
  const actual = jest.requireActual('../safety/safetyModeApi.ts');
  return { ...actual, fetchSafetyMode: jest.fn() };
});

// NOTE: intentional stub — both sheets reach services that build a Supabase
// client at import time. Each stub renders whether the bar opened it, and can be closed.
// The real Safe Return sheet runs in safeReturnEntryPoints.component.test.tsx.
jest.mock('../../../components/safeReturn/EmergencyHelpSheet.tsx', () => {
  const { Pressable } = require('react-native');
  return { EmergencyHelpSheet: (p: { visible: boolean; onClose: () => void }) => (p.visible ? <Pressable testID="emergency-help-sheet" onPress={p.onClose} /> : null) };
});
jest.mock('../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => {
  const { Pressable } = require('react-native');
  return { SafeReturnSetupSheet: (p: { visible: boolean; onClose: () => void }) => (p.visible ? <Pressable testID="safe-return-sheet" onPress={p.onClose} /> : null) };
});

import { router } from 'expo-router';
import { SafetyModeBar, EMERGENCY_CONTACTS_ROUTE } from '../safety/SafetyModeBar.tsx';
import { fetchSafetyMode, type SafetyModeResponse } from '../safety/safetyModeApi.ts';
import { sendTypedMessage } from '../kinds/kindsApi.ts';

const mockedFetch = fetchSafetyMode as jest.MockedFunction<typeof fetchSafetyMode>;
const mockedSend = sendTypedMessage as jest.MockedFunction<typeof sendTypedMessage>;
const mockedPush = (router as unknown as { push: jest.Mock }).push;

const PROMOTED = ['TRUSTED_CONTACT', 'CURRENT_STATUS', 'OFFICIAL_HELP', 'ROUTE_OR_RETURN', 'CALL', 'BLOCK_OR_REPORT', 'LOCATION_SCOPE'];

function resp(over: Partial<SafetyModeResponse> = {}): SafetyModeResponse {
  return {
    threadId: 't1',
    generatedAt: 'x',
    mode: 'SAFETY_EVENT',
    since: 'x',
    raisedBy: 'u2',
    clearedAt: null,
    reason: 'Someone in this conversation said they need help.',
    affordances: { promoted: PROMOTED, deprioritized: ['ENTERTAINMENT'] },
    derivedFrom: 'THREAD_SAFETY_SIGNALS_ONLY',
    ...over,
  };
}

const handlers = () => ({ onCall: jest.fn(), onBlockOrReport: jest.fn(), onLocationScope: jest.fn() });

function renderedAffordanceOrder(): string[] {
  return screen
    .queryAllByTestId(/^telegraph-safety-affordance-/)
    .map((n: any) => String(n.props.testID).replace('telegraph-safety-affordance-', ''));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('NORMAL promotes nothing', () => {
  it('a calm conversation draws no bar, and the screen is told nothing is raised', async () => {
    const onModeChange = jest.fn();
    await render(<SafetyModeBar threadId="t1" initialResponse={resp({ mode: 'NORMAL', affordances: { promoted: [], deprioritized: [] } })} onModeChange={onModeChange} />);
    expect(screen.queryByTestId('telegraph-safety-mode-bar')).toBeNull();
    expect(onModeChange).toHaveBeenLastCalledWith({ raised: false, deprioritizeEntertainment: false });
  });
});

describe('a raised mode promotes §15.2’s affordances in the SERVED order', () => {
  it('all seven are drawn, top to bottom, exactly as the server listed them', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} {...handlers()} />);
    expect(screen.getByTestId('telegraph-safety-mode-bar')).toBeTruthy();
    expect(screen.getByText('Someone asked for help')).toBeTruthy();
    expect(renderedAffordanceOrder()).toEqual([
      'TRUSTED_CONTACT', 'CURRENT_STATUS-ok', 'CURRENT_STATUS-help', 'OFFICIAL_HELP', 'ROUTE_OR_RETURN', 'CALL', 'BLOCK_OR_REPORT', 'LOCATION_SCOPE',
    ]);
  });

  it('the order is the server’s, not a hard-coded one: a reversed list renders reversed', async () => {
    await render(
      <SafetyModeBar threadId="t1" initialResponse={resp({ affordances: { promoted: [...PROMOTED].reverse(), deprioritized: [] } })} {...handlers()} />,
    );
    expect(renderedAffordanceOrder()[0]).toBe('LOCATION_SCOPE');
    expect(renderedAffordanceOrder().slice(-1)[0]).toBe('TRUSTED_CONTACT');
  });

  it('an affordance id this build does not know is skipped, not guessed at', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp({ affordances: { promoted: ['TELEPORT', 'CALL'], deprioritized: [] } })} {...handlers()} />);
    expect(renderedAffordanceOrder()).toEqual(['CALL']);
  });

  it('a heads-up (SAFETY_ATTENTION) is worded as one, not as a call for help', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp({ mode: 'SAFETY_ATTENTION' })} />);
    expect(screen.getByText('Safety heads-up')).toBeTruthy();
  });
});

describe('each promoted control does what it says', () => {
  it('Call, Block or report and Share location call the screen; with no callback they are not drawn', async () => {
    const h = handlers();
    const { rerender } = await render(<SafetyModeBar threadId="t1" initialResponse={resp()} {...h} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CALL'));
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-BLOCK_OR_REPORT'));
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-LOCATION_SCOPE'));
    expect(h.onCall).toHaveBeenCalledTimes(1);
    expect(h.onBlockOrReport).toHaveBeenCalledTimes(1);
    expect(h.onLocationScope).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Share where you are')).toBeTruthy(); // T106: it opens the time-limited scope sheet, and says so

    await rerender(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    expect(screen.queryByTestId('telegraph-safety-affordance-CALL')).toBeNull();
    expect(screen.queryByTestId('telegraph-safety-affordance-BLOCK_OR_REPORT')).toBeNull();
    expect(screen.queryByTestId('telegraph-safety-affordance-LOCATION_SCOPE')).toBeNull();
  });

  it('Trusted contacts opens the emergency-contacts screen', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-TRUSTED_CONTACT'));
    expect(mockedPush).toHaveBeenCalledWith(EMERGENCY_CONTACTS_ROUTE);
  });

  it('Emergency help opens the emergency sheet; Safe Return opens the setup sheet', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    expect(screen.queryByTestId('emergency-help-sheet')).toBeNull();
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-OFFICIAL_HELP'));
    expect(screen.getByTestId('emergency-help-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-ROUTE_OR_RETURN'));
    expect(screen.getByTestId('safe-return-sheet')).toBeTruthy();
  });

  it('“I’m OK” posts a SAFETY check-in; “I need help” posts need_help', async () => {
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-ok'));
    expect(mockedSend).toHaveBeenLastCalledWith('t1', 'SAFETY', { kind: 'check_in', label: "I'm OK" });
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
    expect(mockedSend).toHaveBeenLastCalledWith('t1', 'SAFETY', { kind: 'need_help', label: 'I need help' });
  });

  it('a status that could not be sent SAYS so', async () => {
    mockedSend.mockResolvedValueOnce({ ok: false, error: 'forbidden', message: 'Messaging is paused.' } as any);
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-ok'));
    expect(screen.getByTestId('telegraph-safety-status-error')).toBeTruthy();
    expect(screen.getByText('Messaging is paused.')).toBeTruthy();
  });
});

describe('entertainment is put away — from the served list, not assumed', () => {
  it('the screen is told to de-prioritize entertainment when the server says so', async () => {
    const onModeChange = jest.fn();
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} onModeChange={onModeChange} />);
    expect(onModeChange).toHaveBeenLastCalledWith({ raised: true, deprioritizeEntertainment: true });
  });

  it('a raised mode whose list de-prioritizes nothing does not ask for it', async () => {
    const onModeChange = jest.fn();
    await render(<SafetyModeBar threadId="t1" initialResponse={resp({ affordances: { promoted: PROMOTED, deprioritized: [] } })} onModeChange={onModeChange} />);
    expect(onModeChange).toHaveBeenLastCalledWith({ raised: true, deprioritizeEntertainment: false });
  });
});

describe('a failed read is not a calm conversation', () => {
  it('a first read that fails draws nothing — nothing was measured', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: false, error: 'network' });
    await render(<SafetyModeBar threadId="t1" refreshKey="m1" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('telegraph-safety-mode-bar')).toBeNull();
  });

  it('a REFRESH that fails keeps the raised bar; only a successful NORMAL takes it down', async () => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: resp() });
    const { rerender } = await render(<SafetyModeBar threadId="t1" refreshKey="m1" />);
    expect(await screen.findByTestId('telegraph-safety-mode-bar')).toBeTruthy();

    mockedFetch.mockResolvedValueOnce({ ok: false, error: 'network' });
    await rerender(<SafetyModeBar threadId="t1" refreshKey="m2" />);
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('telegraph-safety-mode-bar')).toBeTruthy();

    mockedFetch.mockResolvedValueOnce({ ok: true, data: resp({ mode: 'NORMAL', affordances: { promoted: [], deprioritized: [] } }) });
    await rerender(<SafetyModeBar threadId="t1" refreshKey="m3" />);
    await waitFor(() => expect(screen.queryByTestId('telegraph-safety-mode-bar')).toBeNull());
  });
});

describe('a sheet opened from the bar belongs to the person, not to the mode', () => {
  it.each([['OFFICIAL_HELP', 'emergency-help-sheet'], ['ROUTE_OR_RETURN', 'safe-return-sheet']])(
    '%s stays open when the conversation returns to NORMAL, and does not open by itself later', async (id, sheet) => {
      mockedFetch.mockResolvedValueOnce({ ok: true, data: resp() });
      const view = await render(<SafetyModeBar threadId="t1" refreshKey="m1" />);
      const answer = async (key: string, mode: SafetyModeResponse['mode']) => {
        mockedFetch.mockResolvedValueOnce({ ok: true, data: resp({ mode }) });
        await view.rerender(<SafetyModeBar threadId="t1" refreshKey={key} />);
        await waitFor(() => expect(screen.queryByTestId('telegraph-safety-mode-bar') === null).toBe(mode === 'NORMAL'));
      };
      await fireEvent.press(await screen.findByTestId(`telegraph-safety-affordance-${id}`));
      expect(screen.getByTestId(sheet)).toBeTruthy();
      await answer('m2', 'NORMAL');
      expect(screen.getByTestId(sheet)).toBeTruthy();
      await fireEvent.press(screen.getByTestId(sheet));
      expect(screen.queryByTestId(sheet)).toBeNull();
      await answer('m3', 'SAFETY_EVENT');
      expect(screen.queryByTestId(sheet)).toBeNull();
    });
});

it.each(['emergency-help-sheet', 'safe-return-sheet'])('a call for help that fails under the open %s is told by a dialog, and stays in the bar', async sheet => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let finish!: () => void;
  mockedSend.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: false, error: 'not_sent', message: 'Your status was not sent.' });
  }));
  await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
  await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
  await fireEvent.press(screen.getByLabelText(sheet === 'safe-return-sheet' ? 'Safe Return' : 'Emergency help'));
  await act(async () => { finish(); });
  expect(alert.mock.calls).toEqual([['Request for help', 'Your request for help was not sent.']]);
  await fireEvent.press(screen.getByTestId(sheet));
  expect(screen.getByRole('alert')).toHaveTextContent('Your status was not sent.');
  alert.mockRestore();
});

describe('the conversation screen mounts the bar above the rail and wires it', () => {
  // Source-level: app/messages/[id].tsx cannot be mounted under jest-expo (§41.7).
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const dm: string = readFileSync(join(__dirname, '../../../../app/messages/[id].tsx'), 'utf8');
  const line = dm.split('\n').find((l) => l.includes('<SafetyModeBar ')) ?? '';

  it('passes call, block/report, location and the rail collapse, and sits before the rail', () => {
    expect(line).toContain("onCall={canShowCallButtons ? () => { void startThreadCall('voice'); } : undefined}");
    expect(line).toContain('onBlockOrReport={() => setShowSafetySheet(true)}');
    expect(line).toContain("onLocationScope={() => setTypedCompose('LOCATION_SCOPE')}"); // census-telegraph T106: the SCOPE sheet (expiry + purpose), not the place sheet
    // Verifier F3: the rail is coordination context, not entertainment — it is never
    // collapsed for safety. What is held away, for the whole of the raised mode, is
    // the unsolicited AI suggestion tray.
    expect(line).toContain('onModeChange={(s) => setSafetyQuiet(s.deprioritizeEntertainment)}');
    expect(line).not.toContain('setRailCollapsed');
    expect(dm).toContain("const canSuggest = isAcceptedMember && !treatAsE2eeForEdit(conversationProjection)");
    expect(dm).toContain("&& !hideAiSuggestions && !safetyQuiet && dataSaver.mayLoad('ai')");
    expect(dm).toContain("&& !isDmBlocked && !checkingBlocks && !loadFailed;");
    expect(dm).toMatch(/\{id && canSuggest && \(\s*<TelegraphSuggestionTray/);
    expect(dm).toContain("messageId={suggestionMessageId}");
    expect(dm).not.toContain("lastSentMessage={lastSentMessage}");
    expect(dm).toMatch(/res\?\.ok && res\.data\?\.threadId === id && res\.data\.senderId === userId && !res\.data\.deleted\s*&& activeRoute\.current && canSuggest && telegraphHeader\.isCurrent\(\)\) \{\s*setSuggestionMessageId\(res\.data\.id\)/);
    expect(line.indexOf('<SafetyModeBar ')).toBeLessThan(line.indexOf('<SharedContextRail '));
  });
});

describe('a status belongs to one conversation', () => {
  it('does not carry a pending post or its late refusal into another thread', async () => {
    let finish!: () => void;
    mockedSend.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ok: false, error: 'forbidden', message: 'Earlier conversation' } as Awaited<ReturnType<typeof sendTypedMessage>>);
    }));
    const view = await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
    const button = () => screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-ok');
    await fireEvent.press(button());
    expect(button()).toBeDisabled();
    await view.rerender(<SafetyModeBar threadId="second" initialResponse={resp()} />);
    expect(button()).toBeEnabled();
    await act(async () => { finish(); });
    expect(screen.queryByText('Earlier conversation')).toBeNull();
  });
  it('releases the status controls and announces an uncertain reply on a thrown send', async () => {
    mockedSend.mockRejectedValueOnce(new Error('transport lost'));
    await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
    const button = () => screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help');
    await fireEvent.press(button());
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('We could not confirm your status. Check the conversation before sending it again.');
  });
});

// NOTE: intentional stub — model the initiating login outliving a screen but not a sign-out.
let mockSameLogin = true;
let mockAccount: string | undefined = 'u:me';
jest.mock('../../../services/observedOwnerSnapshot.ts', () => ({
  captureObservedOwnerSnapshot: () => ({ isCurrent: () => mockSameLogin }),
  currentAccountKey: () => mockAccount,
}));
/** The login that pressed the button is over. Who is there now? */
const LOGIN_ENDED = { 'signed out': 'anon', 'same person again': 'u:me', 'somebody else signed in': 'u:other' } as const;
type LoginEnd = keyof typeof LOGIN_ENDED;
const LOGIN_ENDS = Object.keys(LOGIN_ENDED) as LoginEnd[];
function endLogin(how: LoginEnd) { mockSameLogin = false; mockAccount = LOGIN_ENDED[how]; }
const EMERGENCY = 'If you’re in immediate danger, contact local emergency services.';

/** `marked`: the way every other typed message says that it may be in the chat. */
const failedAs = (outcome: string): Awaited<ReturnType<typeof sendTypedMessage>> => (outcome === 'marked'
  ? { ok: false, error: 'network', unconfirmed: true, message: 'Private server detail' }
  : { ok: false, error: outcome, message: 'Private server detail' });

describe('help results outlive a conversation, but never reach another account', () => {
  afterEach(() => { mockSameLogin = true; mockAccount = 'u:me'; jest.restoreAllMocks(); });

  for (const change of ['unmount', 'switch', 'normal', 'covered'] as const) {
    it.each(['not_sent', 'unconfirmed', 'marked', 'throw', 'success'])('%s after ' + change, async (outcome) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
      let finish!: () => void;
      mockedSend.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => {
          if (outcome === 'throw') return reject(new Error('lost reply'));
          if (outcome === 'success') return resolve({ ok: true, data: { id: 's1', msgType: 'safety', subtype: null } });
          resolve(failedAs(outcome));
        };
      }));
      mockedFetch.mockResolvedValueOnce({ ok: true, data: resp() });
      const view = await render(<SafetyModeBar threadId="first" />);
      await fireEvent.press(await screen.findByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
      if (change === 'normal') {
        mockedFetch.mockResolvedValueOnce({ ok: true, data: resp({ mode: 'NORMAL' }) });
        await view.rerender(<SafetyModeBar threadId="first" refreshKey="next" />);
        await waitFor(() => expect(screen.queryByTestId('telegraph-safety-mode-bar')).toBeNull());
      } else if (change === 'switch') {
        await view.rerender(<SafetyModeBar threadId="second" initialResponse={resp()} />);
      } else if (change === 'covered') await act(async () => { mockBlur?.(); });
      else await view.unmount();
      mockedFetch.mockResolvedValue({ ok: true, data: resp({ mode: 'NORMAL' }) });
      await act(async () => { finish(); });
      expect(mockedSend).toHaveBeenCalledTimes(1);
      expect(announce).not.toHaveBeenCalled();
      // Where the bar has gone, the failure stays on the screen as well, named and with a way to help.
      if (change === 'normal' && outcome !== 'success') {
        expect(screen.getByRole('alert')).toHaveTextContent(outcome === 'not_sent' ? /request for help was not sent/ : /could not confirm your request for help/);
        expect(renderedAffordanceOrder()).toEqual(['OFFICIAL_HELP', 'ROUTE_OR_RETURN']);
        expect(screen.queryByText(/Private server detail/)).toBeNull();
      } else if (change === 'covered' && outcome !== 'success') {
        // The person comes back to this conversation. A later dialog may have replaced the one below unread.
        expect(screen.getByTestId('telegraph-safety-status-error')).toBeTruthy();
      } else if (change !== 'unmount') expect(screen.queryByTestId('telegraph-safety-status-error')).toBeNull();
      if (outcome === 'success') expect(alert).not.toHaveBeenCalled();
      else {
        expect(alert).toHaveBeenCalledTimes(1);
        const text = alert.mock.calls[0]!.join(' ');
        // Where the person is still in the conversation, the dialog says what the notice there says.
        if (change === 'normal') expect(alert.mock.calls[0]![1]).toBe(screen.getByRole('alert').props.children);
        expect(/earlier conversation/i.test(text)).toBe(change !== 'normal');
        expect(text).toMatch(outcome === 'not_sent' ? /was not sent/i : /could not confirm/i);
        expect(text).not.toContain('Private server detail');
      }
    });
  }

  for (const how of LOGIN_ENDS) for (const bar of ['still there', 'mounted again'] as const) {
    it.each(['not_sent', 'forbidden', 'unconfirmed', 'marked', 'throw', 'success'])(`%s after the login ended (${how}), with the bar ${bar}`, async outcome => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      let finish!: () => void;
      mockedSend.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => {
          if (outcome === 'throw') return reject(new Error('lost reply'));
          if (outcome === 'success') return resolve({ ok: true, data: { id: 's1', msgType: 'safety', subtype: null } });
          resolve(failedAs(outcome));
        };
      }));
      const view = await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
      await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
      endLogin(how);
      if (bar === 'mounted again') {
        await view.unmount();
        await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
      }
      await act(async () => { finish(); });
      expect(mockedSend).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('telegraph-safety-status-error')).toBeNull();
      if (how === 'somebody else signed in') { expect(alert).not.toHaveBeenCalled(); return; }
      expect(alert).toHaveBeenCalledTimes(1);
      const [title, body, buttons] = alert.mock.calls[0]!;
      expect(title).toBe('Request for help');
      // Only a refusal is known not to have gone out. An answer that came after the login cannot be checked by it.
      expect(body).toMatch(['not_sent', 'forbidden'].includes(outcome) ? /was not sent/ : /could not confirm/);
      expect(body).toContain(EMERGENCY);
      expect(body).not.toMatch(/again|Private server detail/);
      expect(buttons).toBeUndefined();
    });
  }

  it.each([['is still there', 1], ['has gone', 0]] as const)('the chat is read again after an uncertain call for help only while the bar %s', async (where, reads) => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const onUnconfirmed = jest.fn();
    let finish!: () => void;
    mockedSend.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(failedAs('marked')); }));
    const view = await render(<SafetyModeBar threadId="first" initialResponse={resp()} onUnconfirmed={onUnconfirmed} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
    if (where === 'has gone') await view.rerender(<SafetyModeBar threadId="second" initialResponse={resp()} onUnconfirmed={onUnconfirmed} />);
    await act(async () => { finish(); });
    expect(onUnconfirmed).toHaveBeenCalledTimes(reads);
  });

  it.each(LOGIN_ENDS)('a late "I\'m OK" stays quiet after the login ended (%s)', async how => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockedSend.mockImplementationOnce(async () => { endLogin(how); return { ok: false, error: 'not_sent', message: 'Your status was not sent.' }; });
    await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-ok'));
    expect(alert).not.toHaveBeenCalled();
    expect(screen.queryByTestId('telegraph-safety-status-error')).toBeNull();
  });

  it.each([['forbidden', 'was not sent'], ['rate_limited', 'was not sent'], ['429', 'was not sent'], ['unconfirmed', 'could not confirm']])(
    'a %s answer after leaving says that the request %s', async (error, words) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      let finish!: () => void;
      mockedSend.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ ok: false, error, message: 'Private server detail' });
      }));
      const view = await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
      await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
      await view.unmount();
      await act(async () => { finish(); });
      expect(alert).toHaveBeenCalledTimes(1);
      const text = alert.mock.calls[0]!.join(' ');
      expect(text).toContain(words);
      expect(text).not.toContain('Private server detail');
      if (error !== 'unconfirmed') expect(text).not.toMatch(/could not confirm/i);
    });

  it.each(['not_sent', 'unconfirmed', 'success', ...LOGIN_ENDS])('on web, where Alert.alert shows nothing, a late %s is told by the browser', async outcome => {
    const platform = Platform.OS;
    const shown = jest.fn();
    const before = (window as { alert?: unknown }).alert;
    Object.assign(window, { alert: shown });
    Platform.OS = 'web';
    try {
      let finish!: () => void;
      mockedSend.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve(outcome === 'success' ? { ok: true, data: { id: 's1', msgType: 'safety', subtype: null } }
          : { ok: false, error: outcome === 'unconfirmed' ? outcome : 'not_sent' });
      }));
      const view = await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
      await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
      await view.unmount();
      if (outcome in LOGIN_ENDED) endLogin(outcome as LoginEnd);
      await act(async () => { finish(); });
      expect(shown.mock.calls.flat().join(' ')).toMatch(outcome === 'unconfirmed' ? /could not confirm/
        : ['success', 'somebody else signed in'].includes(outcome) ? /^$/ : /was not sent/);
      expect(shown.mock.calls.flat().join(' ').includes(EMERGENCY)).toBe(outcome === 'signed out' || outcome === 'same person again');
    } finally {
      Platform.OS = platform;
      Object.assign(window, { alert: before });
    }
  });

  it.each([
    ['need_help', 'not_sent', /^Your request for help was not sent\.$/],
    ['need_help', 'forbidden', /^Your request for help was not sent\.$/],
    ['need_help', 'unconfirmed', /^We could not confirm your request for help\./],
    ['check_in', 'not_sent', null],
  ] as const)('a failed %s (%s) when the conversation returns to NORMAL', async (kind, error, named) => {
    mockedFetch.mockResolvedValueOnce({ ok: true, data: resp() });
    mockedSend.mockResolvedValueOnce({ ok: false, error, message: 'Your status was not sent.' });
    const view = await render(<SafetyModeBar threadId="first" refreshKey="m1" />);
    await fireEvent.press(await screen.findByTestId(`telegraph-safety-affordance-CURRENT_STATUS-${kind === 'need_help' ? 'help' : 'ok'}`));
    expect(screen.getByText(error === 'unconfirmed' ? /^We could not confirm your status\./ : 'Your status was not sent.')).toBeTruthy();
    mockedFetch.mockResolvedValueOnce({ ok: true, data: resp({ mode: 'NORMAL', affordances: { promoted: [], deprioritized: [] } }) });
    await view.rerender(<SafetyModeBar threadId="first" refreshKey="m2" />);
    await waitFor(() => expect(screen.queryByTestId('telegraph-safety-mode-bar')).toBeNull());
    if (!named) {
      expect(renderedAffordanceOrder()).toEqual([]);
      expect(screen.queryByRole('alert')).toBeNull();
      return;
    }
    expect(screen.getByRole('alert')).toHaveTextContent(named);
    // The bar is gone, not the ways to get help. Nothing here sends the request a second time.
    expect(renderedAffordanceOrder()).toEqual(['OFFICIAL_HELP', 'ROUTE_OR_RETURN']);
    await fireEvent.press(screen.getByLabelText('Emergency help'));
    expect(screen.getByTestId('emergency-help-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('emergency-help-sheet'));
    await fireEvent.press(screen.getByLabelText('Safe Return'));
    expect(screen.getByTestId('safe-return-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Dismiss'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(renderedAffordanceOrder()).toEqual([]);
    expect(screen.getByTestId('safe-return-sheet')).toBeTruthy();
    expect(mockedSend).toHaveBeenCalledTimes(1);
  });

  it('announces a visible failure once on iOS', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    mockedSend.mockRejectedValueOnce(new Error('transport lost'));
    await render(<SafetyModeBar threadId="first" initialResponse={resp()} />);
    await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help'));
    expect(announce).toHaveBeenCalledTimes(Platform.OS === 'ios' ? 1 : 0);
    if (Platform.OS === 'ios') expect(screen.getByRole('alert')).toHaveTextContent(announce.mock.calls[0]![0]);
  });
});

// a status whose answer was lost may be in the chat. It was called not sent, and nobody looked.
it.each([[true, 1], [undefined, 0]] as const)('a lost answer is not called not sent, and the chat is read again (unconfirmed: %s)', async (unconfirmed, reads) => {
  mockedSend.mockResolvedValueOnce({ ok: false, error: 'network', message: 'Not sent.', unconfirmed } as never);
  const onUnconfirmed = jest.fn();
  await render(<SafetyModeBar threadId="t1" initialResponse={resp()} onUnconfirmed={onUnconfirmed} />);
  await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-ok'));
  expect(await screen.findByText(unconfirmed ? /could not confirm your status/ : 'Not sent.')).toBeTruthy();
  if (unconfirmed) expect(screen.queryByText(/not sent/i)).toBeNull();
  expect(onUnconfirmed).toHaveBeenCalledTimes(reads);
});

describe('a repeated status whose first try had arrived', () => {
  const at = '2026-12-23T10:00:00Z';
  const clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const replayed = { ok: true, data: { id: 's1', msgType: 'safety', subtype: null, idempotentReplay: true, createdAt: at } } as const;

  it('"I need help" says that the first one had arrived, and when, and the next press sends again', async () => {
    mockedSend.mockResolvedValueOnce(replayed as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
    await act(async () => { await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help')); });
    const told = String(screen.getByTestId('telegraph-safety-status-error').props.children);
    expect(told).toMatch(/first one had arrived.*nothing new was sent now.*press "I need help" again/);
    expect(told).toContain(clock);
    expect(alert).not.toHaveBeenCalled();
    await act(async () => { await fireEvent.press(screen.getByTestId('telegraph-safety-affordance-CURRENT_STATUS-help')); });
    expect(mockedSend).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('telegraph-safety-status-error')).toBeNull();
    alert.mockRestore();
  });

  it('is told in a dialog when the conversation is closed, and "I\'m OK" only in its bar', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    for (const which of ['help', 'ok']) {
      let answer!: (value: never) => void;
      mockedSend.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
      const view = await render(<SafetyModeBar threadId="t1" initialResponse={resp()} />);
      await act(async () => { await fireEvent.press(screen.getByTestId(`telegraph-safety-affordance-CURRENT_STATUS-${which}`)); });
      await view.unmount();
      await act(async () => { answer(replayed as never); });
    }
    expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Request for help', expect.stringMatching(/already arrived.*nothing new was sent/)]]);
    alert.mockRestore();
  });
});
