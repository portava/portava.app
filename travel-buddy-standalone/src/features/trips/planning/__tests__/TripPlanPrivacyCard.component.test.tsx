/**
 * census-trips TR116: TripPlanPrivacyCard — the app reads a plan's §6.3 scope
 * and sets it, and says "Saved" only on the server's answer.
 *
 * RNTL v14: always await render() and fireEvent.
 */
import React from 'react'; import { shownText } from '../../../../i18n/testing/shownText.ts'; import { speaking } from '../../../../i18n/testing/speaking.ts';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

import { TripPlanPrivacyCard } from '../TripPlanPrivacyCard.tsx';
import { TripPlanAttendanceCard } from '../../plans/TripPlanAttendanceCard.tsx';
import { PRIVACY_SCOPE_LABEL, SCOPE_WRITE_LIMIT_MS } from '../tripPlanPrivacy.ts';
import { shareCardRead } from '../shareCardRead.ts';
import { _setTestToken } from '../../shared/auth.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../../services/apiToken.ts';
import { TripPlanReadError } from '../../shared/tripApi.ts';
import type { TripPlanResult } from '../tripPlan.ts';

const own = { state: 'ok' as const, data: [
  { id: 'p1', title: 'Dinner at Ramiro', scope: 'crew' as const },
  { id: 'p2', title: 'Spa', scope: null },
] };

it('reads the viewer\'s own plans with who can see each; an unread scope is "not known", never a default', async () => {
  const load = jest.fn().mockResolvedValue(own);
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(load).toHaveBeenCalledWith('t1', 'me');
  expect(shownText(screen.getByTestId('plan-privacy-scope-p1'))).toBe('Seen by: Trip crew');
  expect(shownText(screen.getByTestId('plan-privacy-scope-p2'))).toBe('Seen by: not known');
  expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityState).toEqual({ selected: true, disabled: false });
  expect(screen.getByLabelText('Dinner at Ramiro: Only me')).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-set-p1-selected_participants')).toBeNull();
});

it('names the row of a layover in the language of the reader', async () => {
  const load = jest.fn().mockResolvedValue({ state: 'ok', data: [{ id: 'p1', title: 'Layover in London (LHR)', scope: 'private' }] });
  await speaking('es', async () => {
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
    expect(await screen.findByText('Escala en London (LHR)')).toBeTruthy();
    expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityLabel).toMatch(/^Escala en London \(LHR\): /);
  });
});

it('says that other travelers find the names of plans while the trip is shown in Discover, and only then', async () => {
  const line = /Other travelers can find the names of plans marked "Trip crew" or "Public" in search/;
  const load = jest.fn().mockResolvedValue(own);
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} foundInSearch />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(screen.getByText(line)).toBeTruthy();
  await view.rerender(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} foundInSearch={false} />);
  expect(screen.queryByText(line)).toBeNull();
});

it('setting a scope sends it for that plan and draws the scope the SERVER answered', async () => {
  const setScope = jest.fn().mockResolvedValue({ state: 'saved', scope: 'private' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={jest.fn().mockResolvedValue(own)} setScope={setScope} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-private'));
  await waitFor(() => screen.getByTestId('plan-privacy-saved-p1'));
  expect(setScope).toHaveBeenCalledWith('t1', 'p1', 'private');
  expect(shownText(screen.getByTestId('plan-privacy-scope-p1'))).toBe('Seen by: Only me');
  expect(screen.getByTestId('plan-privacy-set-p1-private').props.accessibilityState).toEqual({ selected: true, disabled: false });
});

it('a refusal is shown with the server\'s message, and the scope drawn does not move', async () => {
  const setScope = jest.fn().mockResolvedValue({ state: 'refused', status: 403, reason: 'TRIP_PLAN_SCOPE_WIDENING_REFUSED', detail: 'Only the person who added this plan can make it visible to more people.' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={jest.fn().mockResolvedValue(own)} setScope={setScope} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-public'));
  await waitFor(() => screen.getByTestId('plan-privacy-refused-p1'));
  expect(screen.getByText(/Not changed — Only the person who added this plan can make it visible to more people\./)).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  expect(shownText(screen.getByTestId('plan-privacy-scope-p1'))).toBe('Seen by: Trip crew');
});

it('reads back a possibly saved scope without retrying the write or showing a stale audience', async () => {
  let finish!: () => void;
  const load = jest.fn().mockResolvedValueOnce(own).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ state: 'ok', data: [{ ...own.data[0], scope: 'public' }] });
  }));
  const setScope = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'lost response' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Nothing changed/)).toBeNull();
  expect(screen.queryByText(/Seen by: Trip crew/)).toBeNull();
  expect(screen.getByText(/could not confirm/i)).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByTestId('plan-privacy-set-p1-public').props.accessibilityState.selected).toBe(true);
  expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  expect(setScope).toHaveBeenCalledTimes(1);
});

it('never shows "Saved" beside the audience of a read that left before the save', async () => {
  const scoped = (p1: string, p2: string) => ({ state: 'ok' as const, data: [{ id: 'p1', title: 'Dinner', scope: p1 }, { id: 'p2', title: 'Spa', scope: p2 }] });
  let finishRead!: (value: unknown) => void;
  let finishSave!: (value: unknown) => void;
  const load = jest.fn().mockResolvedValueOnce(scoped('private', 'private'))
    .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }))
    .mockResolvedValue(scoped('private', 'public'));
  const setScope = jest.fn((_trip: string, item: string) => (item === 'p2'
    ? new Promise(resolve => { finishSave = resolve; })
    : Promise.resolve({ state: 'unavailable', detail: 'lost response' })));
  await render(<TripPlanPrivacyCard tripId="t-early" currentUserId="me" load={load} setScope={setScope as never} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p2-public'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-private'));
  await act(async () => finishSave({ state: 'saved', scope: 'public' }));
  await act(async () => finishRead(scoped('private', 'private')));
  expect(load).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId('plan-privacy-saved-p2')).toBeTruthy();
  expect(shownText(screen.getByTestId('plan-privacy-scope-p2'))).toBe(`Seen by: ${PRIVACY_SCOPE_LABEL.public}`);
});

it.each(['public', 'crew'])('does not call an audience current while an unconfirmed change may still arrive (then %s)', async later => {
  jest.useFakeTimers();
  try {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce(own)
      .mockResolvedValue({ state: 'ok', data: [{ ...own.data[0], scope: later }] });
    const setScope = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'lost response' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/current settings/)).toBeNull();
    expect(screen.getByText(/may still take effect/)).toBeTruthy();
    expect(shownText(screen.getByTestId('plan-privacy-scope-p1'))).toBe('Seen by: not known');
    expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityState.selected).toBe(false);
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/current settings/)).toBeTruthy();
    expect(shownText(screen.getByTestId('plan-privacy-scope-p1'))).toBe(`Seen by: ${PRIVACY_SCOPE_LABEL[later as 'public' | 'crew']}`);
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(setScope).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});

describe('while a choice whose reply was lost may still take effect', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(async () => {
    // Every wait ends here, so no test hands an open choice to the next one.
    await act(async () => { await jest.advanceTimersByTimeAsync(70_000); });
    jest.useRealTimers();
  });
  const lost = { state: 'unavailable' as const, detail: 'lost response' };
  const reads = (scope: string | null) => ({ state: 'ok' as const, data: [{ id: 'p1', title: 'Dinner', scope }] });
  const seenBy = () => shownText(screen.getByTestId('plan-privacy-scope-p1')).replace('Seen by: ', '');
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const press = async (scope: string) => fireEvent.press(await screen.findByTestId(`plan-privacy-set-p1-${scope}`));
  const expectOpen = () => {
    expect(seenBy()).toBe('not known');
    expect(screen.queryByText(/current settings/)).toBeNull();
    expect(screen.getByText(/may still take effect/)).toBeTruthy();
    expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  };

  it.each(['public', 'crew'] as const)('retries only the read after both the write reply and the immediate check fail (then %s)', async later => {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' })
      .mockResolvedValueOnce(own).mockResolvedValue(reads(later));
    const setScope = jest.fn().mockRejectedValue(new Error('lost reply'));
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    await wait(1_000);
    await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
    expect(load).toHaveBeenCalledTimes(3);
    expectOpen();
    expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityState.selected).toBe(false);
    await wait(5_000);
    expect(load).toHaveBeenCalledTimes(4);
    expect(screen.getByTestId(`plan-privacy-set-p1-${later}`).props.accessibilityState.selected).toBe(true);
    expect(screen.getByText(/current settings/)).toBeTruthy();
    expect(setScope).toHaveBeenCalledTimes(1);
  });

  it('believes a retry made after the wait, when the check at its end failed too', async () => {
    const offline = { state: 'unavailable', detail: 'offline' };
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce(own).mockResolvedValueOnce(offline).mockResolvedValue(own);
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={jest.fn().mockResolvedValue(lost)} />);
    await press('public');
    await wait(5_000);
    await fireEvent.press(screen.getByTestId('plan-privacy-reread'));
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.crew);
    await wait(60_000);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it.each(['public', 'private'] as const)('says "Saved" for a second choice only when the read after the wait agrees (then %s)', async later => {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce(own).mockResolvedValue(reads(later));
    const setScope = jest.fn().mockResolvedValueOnce(lost).mockResolvedValueOnce({ state: 'saved', scope: 'private' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    await press('private');
    expectOpen();
    await wait(5_000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL[later]);
    expect(Boolean(screen.queryByTestId('plan-privacy-saved-p1'))).toBe(later === 'private');
    expect(Boolean(screen.queryByTestId('plan-privacy-replaced-p1'))).toBe(later === 'public');
    expect(screen.queryByText(/may still take effect/)).toBeNull();
    expect(setScope).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['refused', { state: 'refused', status: 403, reason: 'NO', detail: 'No.' }, 'crew'],
    ['lost too', lost, 'private'],
  ])('keeps the first choice open when the second is %s', async (_name, second, readback) => {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValue(own);
    const setScope = jest.fn().mockResolvedValueOnce(lost).mockImplementationOnce(async () => { load.mockResolvedValue(reads(readback)); return second; });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    await press('private');
    expectOpen();
    load.mockResolvedValue(reads('public'));
    await wait(5_000);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    expect(setScope).toHaveBeenCalledTimes(2);
  });

  it('does not doubt a later choice once the lost one was seen to have taken effect', async () => {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValue(reads('public'));
    const setScope = jest.fn().mockResolvedValueOnce(lost).mockResolvedValueOnce({ state: 'saved', scope: 'private' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    await press('private');
    expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.private);
    await wait(60_000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(['public', 'private'] as const)('a lost choice of the audience the plan already had is not taken as stored (then %s)', async later => {
    const load = jest.fn().mockResolvedValue(reads('public'));
    const setScope = jest.fn().mockResolvedValueOnce(lost).mockResolvedValueOnce({ state: 'saved', scope: 'private' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    await press('private');
    expectOpen();
    load.mockResolvedValue(reads(later));
    await wait(5_000);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL[later]);
    expect(Boolean(screen.queryByTestId('plan-privacy-saved-p1'))).toBe(later === 'private');
    expect(setScope).toHaveBeenCalledTimes(2);
  });

  it('one read of an audience asked for twice does not prove that both choices were stored', async () => {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce(own).mockResolvedValue(reads('public'));
    const setScope = jest.fn().mockResolvedValueOnce(lost).mockResolvedValueOnce(lost).mockResolvedValueOnce({ state: 'saved', scope: 'private' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await press('public');
    await press('public');
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    await press('private');
    expectOpen();
    await wait(5_000);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  });

  it.each(['screen', 'account'])('a card opened again after the %s changed does not call an early read current', async kind => {
    const load = jest.fn().mockResolvedValue(own);
    const setScope = jest.fn().mockResolvedValue(lost);
    const card = (viewer: string) => <TripPlanPrivacyCard tripId="t1" currentUserId={viewer} load={load} setScope={setScope} />;
    const view = await render(card('me'));
    await press('public');
    if (kind === 'account') {
      await view.rerender(card('other'));
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.crew);
      expect(screen.queryByText(/could not confirm/i)).toBeNull();
      await view.rerender(card('me'));
    } else {
      await view.unmount();
      await render(card('me'));
    }
    await wait(1_000);
    expectOpen();
    load.mockResolvedValue(reads('public'));
    await wait(4_000);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    expect(screen.queryByText(/could not confirm/i)).toBeNull();
    expect(setScope).toHaveBeenCalledTimes(1);
  });

  it.each([['saved', { state: 'saved', scope: 'public' }], ['lost', lost]])('a card opened again before the reply reads again once it is %s', async (name, reply) => {
    let answer!: (value: unknown) => void;
    const load = jest.fn().mockResolvedValue(own);
    const setScope = jest.fn(() => new Promise(resolve => { answer = resolve; }));
    const card = <TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope as never} />;
    const view = await render(card);
    await press('public');
    await view.unmount();
    await render(card);
    await wait(20_000);
    expectOpen();
    load.mockResolvedValue(reads('public'));
    await act(async () => answer(reply));
    if (name === 'lost') { expectOpen(); await wait(5_000); }
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
    expect(load).toHaveBeenCalledTimes(3);
    expect(setScope).toHaveBeenCalledTimes(1);
  });

  describe('with the real write', () => {
    const env = { ...process.env };
    const realFetch = global.fetch;
    const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
    let http: jest.Mock;
    beforeEach(() => {
      Object.assign(process.env, { EXPO_PUBLIC_SUPABASE_URL: 'https://example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon', EXPO_PUBLIC_API_BASE_URL: 'https://api.test' });
      _setTestToken(async () => 'tok');
      http = jest.fn();
      global.fetch = http as never;
    });
    afterEach(() => { process.env = env; global.fetch = realFetch; _setTestToken(null); });

    it('a 500 does not say "Not changed": the plan may have become public', async () => {
      http.mockResolvedValue(answer(500, { error: 'db_error', message: 'fetch failed' }));
      const load = jest.fn().mockResolvedValueOnce(reads('private')).mockResolvedValueOnce(reads('private')).mockResolvedValue(reads('public'));
      await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
      await press('public');
      expect(screen.queryByText(/Not changed/)).toBeNull();
      expectOpen();
      expect(load).toHaveBeenCalledTimes(2);
      await wait(5_000);
      expect(load).toHaveBeenCalledTimes(3);
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
      expect(screen.queryByText(/Not changed/)).toBeNull();
      expect(http).toHaveBeenCalledTimes(1);
    });

    it('a 403 still says "Not changed" and starts no read', async () => {
      http.mockResolvedValue(answer(403, { error: 'forbidden', message: 'Only the person who added this plan can do that.' }));
      const load = jest.fn().mockResolvedValue(own);
      await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
      await press('public');
      expect(screen.getByText(/Not changed — Only the person/)).toBeTruthy();
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.crew);
      await wait(60_000);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('a request that never ends is given up, and only then does a card opened again say that it checks', async () => {
      http.mockReturnValue(new Promise(() => {}));
      const load = jest.fn().mockResolvedValue(reads('public'));
      const card = <TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />;
      const view = await render(card);
      await press('private');
      await view.unmount();
      await render(card);
      await wait(1_000);
      expectOpen();
      expect(screen.queryByText(/checking again/)).toBeNull();
      await wait(SCOPE_WRITE_LIMIT_MS - 1_000);
      expectOpen();
      expect(screen.getByText(/We are checking again/)).toBeTruthy();
      expect(load).toHaveBeenCalledTimes(2);
      await wait(5_000);
      expect(load).toHaveBeenCalledTimes(3);
      // A slow server can still store it.
      expectOpen();
      await wait(40_000);
      expect(load).toHaveBeenCalledTimes(5);
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
      expect(screen.queryByText(/may still take effect/)).toBeNull();
      await wait(60_000);
      expect(load).toHaveBeenCalledTimes(5);
      expect(http).toHaveBeenCalledTimes(1);
    });

    it('a slow server that stores the change after we stopped waiting is noticed, and the old audience is never called current', async () => {
      http.mockReturnValue(new Promise(() => {}));
      let stored = 'private';
      const load = jest.fn(async () => reads(stored));
      await render(<TripPlanPrivacyCard tripId="t-slow" currentUserId="me" load={load as never} />);
      await press('public');
      await wait(20_000);
      expectOpen();
      await wait(2_000);
      stored = 'public';
      await wait(13_000);
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
      expect(screen.queryByText(/may still take effect/)).toBeNull();
    });

    it('a write that was never sent says "Not changed" at once and looks for nothing', async () => {
      _setTestToken(async () => null);
      const load = jest.fn().mockResolvedValue(own);
      await render(<TripPlanPrivacyCard tripId="t-unsent" currentUserId="me" load={load} />);
      await press('public');
      expect(screen.getByText(/Not changed — nothing was sent \(not signed in\)/)).toBeTruthy();
      expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.crew);
      expect(screen.queryByText(/may still take effect|could not confirm/)).toBeNull();
      expect(http).not.toHaveBeenCalled();
      await wait(60_000);
      expect(load).toHaveBeenCalledTimes(1);
    });

    describe('when an older choice arrives after a later one', () => {
      /** A plan on a server. `slow` holds a write for that long before it is done; a write that names a changed state is refused. */
      function planServer(scope: string, looksAtOrder: boolean) {
        const plan = { scope, at: 0 };
        const at = () => `2026-01-01T00:00:0${plan.at}.000+00:00`;
        const slow: number[] = [];
        const landed: string[] = [];
        http.mockImplementation(async (_url: string, init: { body: string }) => {
          const asked = JSON.parse(init.body) as { privacyScope: string; expectedUpdatedAt?: string };
          const ms = slow.shift();
          if (ms) await new Promise((resolve) => { setTimeout(resolve, ms); });
          if (looksAtOrder && asked.expectedUpdatedAt && asked.expectedUpdatedAt !== at()) {
            return answer(409, { error: 'conflict', reason: 'TRIP_PLAN_VERSION_CONFLICT', message: 'This plan was changed after you last saw it. Check it and choose again.' });
          }
          plan.scope = asked.privacyScope;
          plan.at += 1;
          landed.push(asked.privacyScope);
          return answer(200, { id: 'p1', privacyScope: plan.scope, updatedAt: at(), ...(looksAtOrder && asked.expectedUpdatedAt ? { expectedUpdatedAtChecked: true } : {}) });
        });
        const load = jest.fn(async () => ({ state: 'ok' as const, data: [{ id: 'p1', title: 'Dinner', scope: plan.scope, updatedAt: at() }] }));
        return { plan, slow, landed, load: load as never };
      }

      it('the later "Only me" is shown as saved, and stays so: the server refuses the older "Public"', async () => {
        const server = planServer('private', true);
        server.slow.push(22_000);
        await render(<TripPlanPrivacyCard tripId="t-order" currentUserId="me" load={server.load} />);
        await press('public');
        await wait(16_000);
        expectOpen();
        await press('private');
        expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
        expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.private);
        await wait(60_000);
        expect(server.landed).toEqual(['private']);
        expect(server.plan.scope).toBe('private');
        expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.private);
      });

      it('a server that does not look at the order: nothing is called saved until the older choice had its time', async () => {
        const server = planServer('private', false);
        server.slow.push(22_000);
        await render(<TripPlanPrivacyCard tripId="t-no-order" currentUserId="me" load={server.load} />);
        await press('public');
        await wait(16_000);
        await press('private');
        expectOpen();
        await wait(4_000);
        expectOpen();
        await wait(15_000);
        expect(server.landed).toEqual(['private', 'public']);
        expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
        expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
        expect(screen.getByTestId('plan-privacy-replaced-p1')).toBeTruthy();
      });

      it('the older "Public" landed first: "Only me" is sent once more on the new state, and wins', async () => {
        const server = planServer('private', true);
        server.slow.push(16_500);
        await render(<TripPlanPrivacyCard tripId="t-first" currentUserId="me" load={server.load} />);
        await press('public');
        await wait(16_000);
        server.slow.push(1_000);
        await press('private');
        await wait(1_000);
        expect(server.landed).toEqual(['public', 'private']);
        expect(http).toHaveBeenCalledTimes(3);
        expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.private);
        expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
      });

      it.each([
        ['is sent once more by the same person', 'private', 'me', ['private']],
        ['is not sent again under another account', 'private', 'someone else', []],
        ['is not sent again when it shows the plan to more people', 'public', 'me', []],
      ] as const)('a choice that was overtaken while its card was closed %s', async (_name, scope, signedInAs, landed) => {
        const session = { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3_600, user: { id: signedInAs } };
        _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }), refreshSession: async () => ({ data: { session: null } }) } });
        try {
          const server = planServer('crew', true);
          server.slow.push(2_000);
          const view = await render(<TripPlanPrivacyCard tripId="t-closed" currentUserId="me" load={server.load} />);
          await screen.findByTestId('plan-privacy-p1');
          server.plan.at = 5;
          await press(scope);
          await view.unmount();
          await wait(3_000);
          expect(server.landed).toEqual(landed);
          expect(server.plan.scope).toBe(landed[0] ?? 'crew');
          // Nothing stays open for the next card.
          await render(<TripPlanPrivacyCard tripId="t-closed" currentUserId="me" load={server.load} />);
          await wait(0);
          expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL[server.plan.scope as 'crew']);
        } finally { _resetTestSupabase(); }
      });

      it('a choice that was overtaken by a later one of the same person is not sent again', async () => {
        const session = { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3_600, user: { id: 'me' } };
        _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }), refreshSession: async () => ({ data: { session: null } }) } });
        try {
          const server = planServer('crew', true);
          server.slow.push(10_000);
          const view = await render(<TripPlanPrivacyCard tripId="t-later" currentUserId="me" load={server.load} />);
          await press('private');
          await view.unmount();
          await render(<TripPlanPrivacyCard tripId="t-later" currentUserId="me" load={server.load} />);
          await press('public');
          await wait(20_000);
          expect(server.landed).toEqual(['public']);
          expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.public);
          expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
        } finally { _resetTestSupabase(); }
      });

      it('a wider choice on a plan that was changed meanwhile is not sent again: it says "Not changed" and shows what is stored', async () => {
        const server = planServer('crew', true);
        await render(<TripPlanPrivacyCard tripId="t-wider" currentUserId="me" load={server.load} />);
        await screen.findByTestId('plan-privacy-p1');
        Object.assign(server.plan, { scope: 'private', at: 5 });
        await press('public');
        expect(http).toHaveBeenCalledTimes(1);
        expect(screen.getByText(/Not changed — This plan was changed after you last saw it/)).toBeTruthy();
        expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.private);
        await press('public');
        expect(server.plan.scope).toBe('public');
        expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
      });

      it('a second choice after a saved one is made on the state that the first one left', async () => {
        const server = planServer('crew', true);
        await render(<TripPlanPrivacyCard tripId="t-twice" currentUserId="me" load={server.load} />);
        await press('private');
        await press('public');
        expect(server.landed).toEqual(['private', 'public']);
        expect(http).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('plan-privacy-saved-p1')).toBeTruthy();
      });

      it('a refused choice is said also when the plan cannot be read again', async () => {
        const server = planServer('crew', true);
        const load = jest.fn(server.load as () => Promise<unknown>);
        await render(<TripPlanPrivacyCard tripId="t-unread" currentUserId="me" load={load as never} />);
        await screen.findByTestId('plan-privacy-p1');
        server.plan.at = 5;
        load.mockResolvedValue({ state: 'unavailable', detail: 'offline' });
        await press('private');
        expect(screen.getByTestId('plan-privacy-not-saved')).toBeTruthy();
        expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
      });
    });
  });

  it('two open cards for one trip both wait, and both end on the later read', async () => {
    const setScope = jest.fn().mockResolvedValue(lost);
    const first = jest.fn().mockResolvedValue(own);
    const second = jest.fn().mockResolvedValue(own);
    await render(<>
      <TripPlanPrivacyCard tripId="t1" currentUserId="me" load={first} setScope={setScope} />
      <TripPlanPrivacyCard tripId="t1" currentUserId="me" load={second} setScope={setScope} />
    </>);
    const both = () => screen.getAllByTestId('plan-privacy-scope-p1').map(line => shownText(line).replace('Seen by: ', ''));
    await fireEvent.press(screen.getAllByTestId('plan-privacy-set-p1-public')[0]);
    expect(both()).toEqual(['not known', 'not known']);
    first.mockResolvedValue(reads('public'));
    second.mockResolvedValue(reads('public'));
    await wait(5_000);
    expect(both()).toEqual([PRIVACY_SCOPE_LABEL.public, PRIVACY_SCOPE_LABEL.public]);
    const calls = [first.mock.calls.length, second.mock.calls.length];
    await wait(60_000);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual(calls);
    expect(setScope).toHaveBeenCalledTimes(1);
  });

  it('a card opened again after the wait has no choice left to check', async () => {
    const load = jest.fn().mockResolvedValue(own);
    const card = <TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={jest.fn().mockResolvedValue(lost)} />;
    const view = await render(card);
    await press('public');
    await view.unmount();
    await wait(5_000);
    await render(card);
    await wait(60_000);
    expect(seenBy()).toBe(PRIVACY_SCOPE_LABEL.crew);
    expect(screen.queryByText(/could not confirm/i)).toBeNull();
    expect(load).toHaveBeenCalledTimes(3);
  });
});

it('does not launch a read for a previous viewer after a late write failure', async () => {
  let finish!: () => void;
  const load = jest.fn().mockResolvedValue(own);
  const setScope = jest.fn().mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ state: 'unavailable', detail: 'offline' });
  }));
  const view = await render(<TripPlanPrivacyCard tripId="t-late" currentUserId="me" load={load} setScope={setScope} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
  await view.rerender(<TripPlanPrivacyCard tripId="t-late" currentUserId="other" load={load} setScope={setScope} />);
  await act(async () => finish());
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/could not confirm/i)).toBeNull();
});

it('a plan read that failed is said, not drawn as no plans; Try again re-reads; an empty read says so', async () => {
  const load = jest.fn()
    .mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 500' })
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await waitFor(() => screen.getByTestId('plan-privacy-read-failed'));
  expect(screen.getByText(/Couldn.t read this trip.s plan — the server gave no usable answer/)).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-empty')).toBeNull();
  await fireEvent.press(screen.getByTestId('plan-privacy-reread'));
  await waitFor(() => screen.getByTestId('plan-privacy-empty'));
});

const planAnswer = { canEdit: true, items: [
  { id: 'p1', creatorId: 'me', title: 'Dinner at Ramiro', privacyScope: 'crew', status: 'planned' },
  { id: 'p2', creatorId: 'someone', title: 'Their hike', privacyScope: 'crew', status: 'planned' },
] } as unknown as TripPlanResult;

it('takes the plan read its neighbour already started, and lists only the viewer\'s own plans', async () => {
  const fetchPlan = jest.fn().mockResolvedValue(planAnswer);
  const shared = shareCardRead<TripPlanResult>(fetchPlan);
  await render(<>
    <TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={shared} />
    <TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={shared} loadStructure={jest.fn().mockResolvedValue({ state: 'off' })} />
  </>);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(screen.queryByTestId('plan-privacy-p2')).toBeNull();
  expect(fetchPlan).toHaveBeenCalledTimes(1);
});

it('a shared read that failed keeps the server\'s words, and Try again asks the server again', async () => {
  const fetchPlan = jest.fn()
    .mockRejectedValueOnce(new TripPlanReadError(503, { message: 'The plan is busy' }))
    .mockResolvedValue(planAnswer);
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={shareCardRead<TripPlanResult>(fetchPlan)} />);
  await waitFor(() => screen.getByText(/Couldn.t read this trip.s plan — The plan is busy/));
  await fireEvent.press(screen.getByTestId('plan-privacy-reread'));
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(fetchPlan).toHaveBeenCalledTimes(2);
});

it('a shared answer without the plan list is a failed read, never "no plans"', async () => {
  const loadPlans = jest.fn().mockResolvedValue({ canEdit: false, items: undefined });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={loadPlans} />);
  await waitFor(() => screen.getByTestId('plan-privacy-read-failed'));
  expect(screen.queryByTestId('plan-privacy-empty')).toBeNull();
});

it.each(['viewer', 'trip'])('retires a pending manual retry when the %s changes', async kind => {
  let finish!: (value: typeof own) => void;
  const load = jest.fn()
    .mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
  await view.rerender(<TripPlanPrivacyCard tripId={kind === 'trip' ? 't2' : 't1'}
    currentUserId={kind === 'viewer' ? 'next' : 'me'} load={load} />);
  await screen.findByTestId('plan-privacy-empty');
  await act(async () => finish(own));
  expect(screen.queryByTestId('plan-privacy-p1')).toBeNull();
  expect(screen.getByTestId('plan-privacy-empty')).toBeTruthy();
});

it('does not let an older manual retry overwrite a refreshed plan for the same viewer', async () => {
  let finish!: (value: typeof own) => void;
  const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} loadPlans={jest.fn()} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
  await view.rerender(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} loadPlans={jest.fn()} />);
  await screen.findByTestId('plan-privacy-empty');
  await act(async () => finish(own));
  expect(screen.queryByTestId('plan-privacy-p1')).toBeNull();
  expect(screen.getByTestId('plan-privacy-empty')).toBeTruthy();
});
