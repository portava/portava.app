/**
 * Circle "I need help" → host alert — TM-social, MAP-F08.
 *
 * POST /circle/contexts/:type/:id/need-help had no caller: the button only
 * opened Safe Return. It now offers both, and says exactly what the server
 * does — ONE alert to the HOST, no location — never "your circle has been
 * notified". A refusal (429 / 403 / outage) is reported as "Alert not sent".
 * A host pressing it would alert only themselves, so a host is offered Safe
 * Return alone.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert, Platform } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { CheckInActions } from '../CheckInActions.tsx'; import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/circle.ts', () => ({
  ...jest.requireActual('../../../services/circle.ts'),
  postCheckIn: jest.fn(),
  postNeedHelp: jest.fn(),
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'),
  captureMessagingLogin: jest.fn(),
}));
const captureLogin = jest.mocked(require('../../../services/messagingOwnerRequest.ts').captureMessagingLogin);
let current = true;
const login = { ownerId: 'a', sessionId: 's', isCurrent: () => current, invalidate: () => { current = false; } };
const circle = require('../../../services/circle.ts');

type Btn = { text: string; onPress?: () => void };
function lastButtons(spy: jest.SpyInstance): Btn[] {
  const call = spy.mock.calls[spy.mock.calls.length - 1];
  return (call?.[2] ?? []) as Btn[];
}

jest.setTimeout(20000);

describe('CheckInActions — need help', () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => { jest.clearAllMocks(); current = true; captureLogin.mockReturnValue(login); alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
  afterEach(() => { alertSpy.mockRestore(); setDiscoveryViewerFromSession(null); });

  async function mount(isHost = false) {
    const onNeedHelp = jest.fn(); const onHostAlerted = jest.fn();
    const utils = await render(
      <CheckInActions contextType="trip" contextId="trip-1" onCheckInComplete={() => {}} onNeedHelp={onNeedHelp} isHost={isHost} onHostAlerted={onHostAlerted} />,
    );
    await fireEvent.press(utils.getByTestId('circle-need-help'));
    return { ...utils, onNeedHelp, onHostAlerted };
  }

  it('a member is offered "Alert the host" and "Open Safe Return"', async () => {
    await mount();
    expect(lastButtons(alertSpy).map((b) => b.text)).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
  });

  it('alerting the host calls the need-help route and says only what the server did', async () => {
    circle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
    const { onHostAlerted } = await mount();
    await act(async () => {
      lastButtons(alertSpy).find((b) => b.text === 'Alert the host')!.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledWith('trip', 'trip-1', undefined, expect.objectContaining({ ownerId: 'a', sessionId: 's' }));
    expect(onHostAlerted).toHaveBeenCalledTimes(1);
    const [title, body] = alertSpy.mock.calls[alertSpy.mock.calls.length - 1];
    expect([title, body]).toEqual(['Alerting your host', 'We’re alerting your host. If you don’t hear from them soon, contact them directly or open Safe Return.\n\nIf you’re in immediate danger, contact local emergency services.']); // both sentences: owner, 2026-12-19
    expect(`${title} ${body}`).not.toMatch(/has been alerted|alert sent/i);
    expect(body).not.toMatch(/circle has been notified/i);
  });

  // Owner decision K (2026-12-18): reason-specific wording.
  const press = async () => {
    const mounted = await mount();
    await act(async () => {
      lastButtons(alertSpy).find((b) => b.text === 'Alert the host')!.onPress!(); });
    const [title, body] = alertSpy.mock.calls[alertSpy.mock.calls.length - 1];
    return { ...mounted, title: title as string, body: body as string, buttons: lastButtons(alertSpy).map((b) => b.text) };
  };
  const EMERGENCY = 'If you’re in immediate danger, contact local emergency services.';

  it.each([
    ['no_host', 200, 'Alert not sent', 'There’s no host linked to this trip. Open Safe Return or contact someone you trust directly.', false],
    ['requester_is_host', 200, 'Alert not sent', 'You’re the host of this trip. Open Safe Return or contact someone you trust directly.', false],
    ['not_sent', 200, 'Alert not sent', 'We couldn’t send your alert. Check your connection and try again, or open Safe Return.', true],
    ['delivery_uncertain', 200, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['host_unreachable', 200, 'Alert not sent', 'Your host can’t receive alerts right now. Contact them directly or open Safe Return.', false],
    // Review of 923fe290f: a 500 our server writes after the host step began may follow a stored alert.
    // Only the route's two refusals before that step are known "not sent". (This row pinned "not sent".)
    ['internal', 500, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    [undefined, 500, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['internal_error', 503, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['db_error', 500, 'Alert not sent', 'We couldn’t send your alert. Check your connection and try again, or open Safe Return.', true],
    ['server_not_configured', 503, 'Alert not sent', 'We couldn’t send your alert. Check your connection and try again, or open Safe Return.', true],
    ['not_configured', undefined, 'Alert not sent', 'We couldn’t send your alert. Check your connection and try again, or open Safe Return.', true],
    // Review of 352c344f1 (high): the alert may have been stored, so these are never "not sent" and offer no second press.
    ['no_answer', undefined, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['unreadable_answer', 502, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['unreadable_answer', 504, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['unreadable_answer', 200, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['bad_gateway', 502, 'Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.', false],
    ['rate_limited', 429, 'Alert not sent', 'You have sent several alerts in a short time. Wait a moment or contact someone directly.', false],
    ['forbidden', 403, 'Alert not sent', 'You are not a member of this circle, so the host could not be alerted.', false],
  ])('%s (%s): its own wording, the emergency sentence, Safe Return always, Try Again only where it can help', async (error, status, title, text, retry) => {
    circle.postNeedHelp.mockResolvedValue({ ok: false, error, status });
    const r = await press();
    expect([r.title, r.body]).toEqual([title, `${text}\n\n${EMERGENCY}`]);
    expect(r.buttons).toEqual([...(retry ? ['Try Again'] : []), 'Open Safe Return', 'Close']);
    expect(r.onHostAlerted).not.toHaveBeenCalled();
  });

  it('delivery that is uncertain is never worded as "not sent"', async () => {
    circle.postNeedHelp.mockResolvedValue({ ok: false, error: 'delivery_uncertain', status: 200 });
    const r = await press();
    expect(`${r.title} ${r.body}`).not.toMatch(/not sent|couldn’t send/i);
  });

  it('a request that throws has an unknown outcome: "Alert status unknown", and no Try Again', async () => {
    circle.postNeedHelp.mockRejectedValueOnce(new Error('offline'));
    const r = await press();
    expect([r.title, r.buttons]).toEqual(['Alert status unknown', ['Open Safe Return', 'Close']]);
    expect(`${r.title} ${r.body}`).not.toMatch(/not sent|couldn’t send/i);
  });

  it('offers Safe Return without a send or retry when the login is unavailable', async () => {
    captureLogin.mockReturnValueOnce(null);
    await mount();
    expect(lastButtons(alertSpy).map(b => b.text)).toEqual(['Open Safe Return', 'Close']);
    expect(circle.postNeedHelp).not.toHaveBeenCalled();
  });

  it('does not submit a confirmation left open across a change of login', async () => {
    await mount();
    current = false;
    captureLogin.mockReturnValue({ isCurrent: () => true });
    await act(async () => { lastButtons(alertSpy).find(b => b.text === 'Alert the host')!.onPress!(); });
    expect(circle.postNeedHelp).not.toHaveBeenCalled();
  });

  it.each(['early', 'late'])('keeps the help dialog usable after %s token failure', async when => {
    let invalidate!: () => void;
    circle.postNeedHelp.mockImplementationOnce(async (_type: string, _id: string, _note: unknown, request: typeof login) => {
      invalidate = request.invalidate;
      if (when === 'early') invalidate();
      return { ok: false, error: 'sign_in_unchecked' };
    });
    const { onHostAlerted } = await press();
    if (when === 'late') invalidate();
    expect(lastButtons(alertSpy).map(b => b.text)).toEqual(['Try Again', 'Open Safe Return', 'Close']);
    circle.postNeedHelp.mockResolvedValueOnce({ ok: true, data: { acknowledged: true } });
    await act(async () => { lastButtons(alertSpy).find(b => b.text === 'Try Again')!.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(2);
    expect(onHostAlerted).toHaveBeenCalledTimes(1);
  });

  it('does not retry through the next login', async () => {
    circle.postNeedHelp.mockResolvedValueOnce({ ok: false, error: 'sign_in_unchecked' });
    await press();
    const retry = lastButtons(alertSpy).find(b => b.text === 'Try Again')!;
    current = false;
    captureLogin.mockReturnValue({ isCurrent: () => true });
    await act(async () => { retry.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(1);
    expect(lastButtons(alertSpy).map(b => b.text)).toEqual(['Open Safe Return', 'Close']);
    expect(alertSpy.mock.calls.at(-1)?.[1]).toMatch(/emergency services/);
  });

  it.each(['Alert the host', 'Try Again'])('explains an unsent alert after sign-out before pressing %s', async button => {
    setDiscoveryViewerFromSession('me');
    if (button === 'Try Again') circle.postNeedHelp.mockResolvedValueOnce({ ok: false, error: 'not_sent' });
    const { onNeedHelp } = button === 'Try Again' ? await press() : await mount();
    const action = lastButtons(alertSpy).find(b => b.text === button)!;
    current = false;
    setDiscoveryViewerFromSession(null);
    await act(async () => { action.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(button === 'Try Again' ? 1 : 0);
    expect(alertSpy.mock.calls.at(-1)?.[0]).toBe('Alert not sent');
    expect(alertSpy.mock.calls.at(-1)?.[1]).toContain(EMERGENCY);
    expect(lastButtons(alertSpy).map(b => b.text)).toEqual(['Open Safe Return', 'Close']);
    lastButtons(alertSpy)[0]!.onPress!();
    expect(onNeedHelp).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('keeps Safe Return available after sign-out (host %s)', async host => {
    setDiscoveryViewerFromSession('me');
    const { onNeedHelp } = await mount(host);
    current = false;
    setDiscoveryViewerFromSession(null);
    lastButtons(alertSpy).find(b => b.text === 'Open Safe Return')!.onPress!();
    expect(onNeedHelp).toHaveBeenCalledTimes(1);
    expect(circle.postNeedHelp).not.toHaveBeenCalled();
  });

  it.each(['success', 'refusal', 'throw', 'uncertain'])('reports a late %s after sign-out without offering another send', async outcome => {
    setDiscoveryViewerFromSession('me');
    circle.postNeedHelp.mockImplementationOnce(async () => {
      current = false;
      setDiscoveryViewerFromSession(null);
      if (outcome === 'throw') throw new Error('offline');
      return outcome === 'success' ? { ok: true } : { ok: false, error: outcome === 'refusal' ? 'sign_in_unchecked' : 'delivery_uncertain' };
    });
    const { onHostAlerted, title, body, buttons } = await press();
    expect(onHostAlerted).not.toHaveBeenCalled();
    expect(title).toBe(outcome === 'refusal' ? 'Alert not sent' : 'Alert status unknown');
    expect(body).toContain(EMERGENCY);
    expect(buttons).toEqual(['Open Safe Return', 'Close']);
  });

  it.each(['no_answer', 'delivery_uncertain', 'sign_in_unchecked', 'throw'])('tells the same person who signed in again how the alert ended (%s)', async outcome => {
    setDiscoveryViewerFromSession('me');
    circle.postNeedHelp.mockImplementationOnce(async () => {
      current = false;
      setDiscoveryViewerFromSession(null);
      setDiscoveryViewerFromSession('me');
      if (outcome === 'throw') throw new Error('offline');
      return { ok: false, error: outcome };
    });
    const { title, body, buttons } = await press();
    expect(title).toBe(outcome === 'sign_in_unchecked' ? 'Alert not sent' : 'Alert status unknown');
    expect(body).toContain(EMERGENCY);
    expect(buttons).toEqual(['Open Safe Return', 'Close']);
  });

  it('a pause of sharing turns off the check-ins, not the call for help', async () => {
    circle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
    const view = await render(<CheckInActions contextType="trip" contextId="trip-1" disabled onCheckInComplete={() => {}} onNeedHelp={jest.fn()} />);
    for (const label of ['I arrived', "I'm with the group", "I'm leaving", "I'm safe"]) await fireEvent.press(view.getByText(label));
    expect(circle.postCheckIn).not.toHaveBeenCalled();
    const help = view.getByTestId('circle-need-help');
    expect(help.props.accessibilityState).toEqual({ busy: false, disabled: false });
    await fireEvent.press(help);
    expect(lastButtons(alertSpy).map(b => b.text)).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
    await act(async () => { lastButtons(alertSpy)[1]!.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(1);
  });

  it('an alert that somebody else confirms after signing in is not sent', async () => {
    setDiscoveryViewerFromSession('me');
    circle.postNeedHelp.mockResolvedValue({ ok: false, error: 'not_sent', status: 200 });
    await mount();
    const ask = lastButtons(alertSpy).find((b) => b.text === 'Alert the host')!;
    setDiscoveryViewerFromSession('other');
    await act(async () => { await ask.onPress!(); });
    expect(circle.postNeedHelp).not.toHaveBeenCalled();
    setDiscoveryViewerFromSession('me');
    await act(async () => { await ask.onPress!(); });
    const again = lastButtons(alertSpy).find((b) => b.text === 'Try Again')!;
    setDiscoveryViewerFromSession('other');
    await again.onPress!();
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(1);
    setDiscoveryViewerFromSession(null);
  });

  it.each(['refused', 'lost'])('somebody who signs in while the alert is on its way is not asked to send it again (%s)', async (how) => {
    setDiscoveryViewerFromSession('me');
    let finish!: () => void;
    circle.postNeedHelp.mockReturnValue(new Promise((resolve, reject) => { finish = () => (how === 'lost' ? reject(new Error('offline')) : resolve({ ok: false, error: 'not_sent', status: 200 })); }));
    await mount();
    await act(async () => { lastButtons(alertSpy).find((b) => b.text === 'Alert the host')!.onPress!(); });
    alertSpy.mockClear();
    setDiscoveryViewerFromSession('other');
    await act(async () => { finish(); });
    expect(alertSpy).not.toHaveBeenCalled();
    setDiscoveryViewerFromSession(null);
  });

  it('Try Again, where it is offered, sends the alert again', async () => {
    circle.postNeedHelp.mockResolvedValueOnce({ ok: false, error: 'not_sent', status: 200 });
    const r = await press();
    circle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
    await act(async () => {
      lastButtons(alertSpy).find((b) => b.text === 'Try Again')!.onPress!(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(2);
    expect(alertSpy.mock.calls[alertSpy.mock.calls.length - 1][0]).toBe('Alerting your host');
    expect(r.onHostAlerted).toHaveBeenCalledTimes(1);
  });

  it('while the alert is being sent, the button says it is busy and Open Safe Return stays one press away', async () => {
    let answer: (v: unknown) => void = () => {};
    circle.postNeedHelp.mockReturnValue(new Promise((res) => { answer = res; }));
    const m = await mount();
    expect(m.queryByTestId('circle-need-help-safe-return')).toBeNull();
    const sending = act(async () => { lastButtons(alertSpy).find((b) => b.text === 'Alert the host')!.onPress!(); await new Promise((res) => setTimeout(res, 0)); });
    await sending;
    const button = m.getByTestId('circle-need-help');
    expect([button.props.accessibilityLabel, button.props.accessibilityState]).toEqual(['Alerting the host', { busy: true, disabled: true }]);
    await fireEvent.press(m.getByTestId('circle-need-help-safe-return'));
    expect(m.onNeedHelp).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ ok: true, data: { acknowledged: true } }); await new Promise((res) => setTimeout(res, 0)); });
    expect(m.queryByTestId('circle-need-help-safe-return')).toBeNull();
    expect(m.getByTestId('circle-need-help').props.accessibilityLabel).toBe('I need help');
  });

  it('Open Safe Return on a failure screen opens Safe Return', async () => {
    circle.postNeedHelp.mockResolvedValue({ ok: false, error: 'no_host', status: 200 });
    const r = await press();
    lastButtons(alertSpy).find((b) => b.text === 'Open Safe Return')!.onPress!();
    expect(r.onNeedHelp).toHaveBeenCalledTimes(1);
  });

  it('a host is offered Safe Return only (a host alert would reach nobody else)', async () => {
    const { onNeedHelp } = await mount(true);
    const btns = lastButtons(alertSpy);
    expect(btns.map((b) => b.text)).toEqual(['Cancel', 'Open Safe Return']);
    btns[1].onPress!();
    expect(onNeedHelp).toHaveBeenCalledTimes(1);
    expect(circle.postNeedHelp).not.toHaveBeenCalled();
  });
  it('dispatches one alert when the same confirmation fires twice before render', async () => {
    circle.postNeedHelp.mockResolvedValueOnce({ok:true,data:{acknowledged:true}});
    const {onHostAlerted} = await mount();
    const send = lastButtons(alertSpy).find(button => button.text === 'Alert the host')!.onPress!;
    await act(async () => { send(); send(); });
    expect(circle.postNeedHelp).toHaveBeenCalledTimes(1);
    expect(onHostAlerted).toHaveBeenCalledTimes(1);
  });

  describe('on web, where Alert.alert shows nothing', () => {
    const native = Platform.OS;
    const before = { alert: (window as any).alert, confirm: (window as any).confirm };
    const confirm = jest.fn();
    beforeEach(() => {
      confirm.mockReset().mockReturnValue(true);
      Object.assign(window, { alert: jest.fn(), confirm });
      Platform.OS = 'web';
    });
    afterEach(() => {
      expect(alertSpy).not.toHaveBeenCalled();
      Platform.OS = native;
      Object.assign(window, before);
    });

    it.each([[true, 1], [false, 0]])('the browser asks before the host is alerted (OK: %s)', async (agreed, sent) => {
      confirm.mockReturnValue(agreed);
      circle.postNeedHelp.mockResolvedValue({ ok: true, data: { acknowledged: true } });
      const { onNeedHelp } = await mount();
      await act(async () => {});
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0]).toMatch(/host of this trip.*location is not shared[\s\S]*OK: Alert the host\nCancel: Cancel$/);
      expect(circle.postNeedHelp).toHaveBeenCalledTimes(sent);
      expect((window as any).alert).toHaveBeenCalledTimes(sent);
      expect(onNeedHelp).not.toHaveBeenCalled();
    });

    it('Safe Return, the third choice of the phone, has its own button', async () => {
      const onNeedHelp = jest.fn();
      const view = await render(<CheckInActions contextType="trip" contextId="trip-1" onCheckInComplete={() => {}} onNeedHelp={onNeedHelp} />);
      await fireEvent.press(view.getByTestId('circle-need-help-safe-return'));
      expect(onNeedHelp).toHaveBeenCalledTimes(1);
      expect(confirm).not.toHaveBeenCalled();
    });

    it.each([['not_sent', true], ['no_answer', false]])('a failure (%s) is told and offers Safe Return', async (error, open) => {
      circle.postNeedHelp.mockResolvedValue({ ok: false, error });
      confirm.mockReturnValueOnce(true).mockReturnValueOnce(open);
      const { onNeedHelp } = await mount();
      await act(async () => {});
      const text = confirm.mock.calls[1][0];
      expect(text).toContain(error === 'not_sent' ? 'Alert not sent' : 'Alert status unknown');
      expect(text).toContain(EMERGENCY);
      expect(text).toMatch(/OK: Open Safe Return\nCancel: Close$/);
      expect(onNeedHelp).toHaveBeenCalledTimes(open ? 1 : 0);
      expect(circle.postNeedHelp).toHaveBeenCalledTimes(1);
    });

    it.each(['me', 'other', null])('a lost answer after the login ended is told unless somebody else is there (%s)', async viewer => {
      setDiscoveryViewerFromSession('me');
      circle.postNeedHelp.mockImplementationOnce(async () => { current = false; setDiscoveryViewerFromSession(viewer); throw new Error('offline'); });
      await mount();
      await act(async () => {});
      expect(confirm).toHaveBeenCalledTimes(viewer === 'other' ? 1 : 2);
    });

    it('a host is asked about Safe Return', async () => {
      const { onNeedHelp, queryByTestId } = await mount(true);
      expect(confirm.mock.calls[0][0]).toMatch(/OK: Open Safe Return\nCancel: Cancel$/);
      expect(onNeedHelp).toHaveBeenCalledTimes(1);
      expect(queryByTestId('circle-need-help-safe-return')).toBeNull();
    });
  });
});
