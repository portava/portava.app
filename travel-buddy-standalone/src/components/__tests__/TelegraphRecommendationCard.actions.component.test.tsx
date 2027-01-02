/**
 * TelegraphRecommendationCard — every action, mounted.
 *
 *   A*  each action is a separate, named button, and passes ITS recommendation.
 *   B*  a burst of taps submits once; a later, deliberate tap still works.
 *   C*  while a handler's promise runs, only that action is disabled and busy.
 *   D*  a throw or a rejection is said on the card and the action can be retried.
 *   E*  state belongs to the recommendation, not to the mounted card.
 */
import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import type { TelegraphActivityRecommendation } from '../../types/models.ts';
import { TelegraphRecommendationCard } from '../TelegraphRecommendationCard.tsx';

const market: TelegraphActivityRecommendation = {
  id: 'rec-market', title: 'Night market', category: 'question', reason: 'Close by',
  locationContext: 'Hai Chau', estimatedTime: '1h', priceLevel: '$',
};
const beach: TelegraphActivityRecommendation = { ...market, id: 'rec-beach', title: 'My Khe beach' };

type Handler = 'onAddToTrip' | 'onSave' | 'onShare' | 'onNotInterested' | 'onDismiss';
interface Action { prop: Handler; name: (title: string) => string; arg: (r: TelegraphActivityRecommendation) => unknown; failure: string }
const ACTIONS: Action[] = [
  { prop: 'onAddToTrip', name: () => 'Add to Trip', arg: (r) => r, failure: 'Couldn’t add this to a trip. Try again.' },
  { prop: 'onSave', name: (title) => `Save ${title}`, arg: (r) => r, failure: 'Couldn’t save this. Try again.' },
  { prop: 'onShare', name: () => 'Share this recommendation', arg: (r) => r, failure: 'Couldn’t share this. Try again.' },
  { prop: 'onNotInterested', name: (title) => `Not interested in ${title}`, arg: (r) => r, failure: 'Couldn’t record that you’re not interested. Try again.' },
  { prop: 'onDismiss', name: (title) => `Dismiss ${title}`, arg: (r) => r.id, failure: 'Couldn’t dismiss this. Try again.' },
];
const EACH = ACTIONS.map((a) => [a.prop, a] as const);

function handlers() {
  return { onAddToTrip: jest.fn(), onSave: jest.fn(), onShare: jest.fn(), onNotInterested: jest.fn(), onDismiss: jest.fn() };
}
function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const button = (a: Action, title = market.title) => screen.getByRole('button', { name: a.name(title) });

let now = 1_000_000;
let announce: jest.SpyInstance;
beforeEach(() => {
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  announce.mockClear(); // the preset's own mock carries its calls across tests
});
afterEach(() => { jest.restoreAllMocks(); });

describe('A — names and targets', () => {
  it.each(EACH)('A1 %s is a separate, named, enabled button', async (_p, a) => {
    await render(<TelegraphRecommendationCard rec={market} {...handlers()} />);
    expectSeparateAction(button(a));
    expect(button(a).props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  });

  it('A2 no button on the card is unnamed', async () => {
    await render(<TelegraphRecommendationCard rec={market} {...handlers()} />);
    const all = screen.getAllByRole('button');
    expect(all).toHaveLength(ACTIONS.length);
    expect(all.map((b) => b.props.accessibilityLabel).sort()).toEqual(ACTIONS.map((a) => a.name(market.title)).sort());
  });

  it.each(EACH)('A3 %s on the second of two cards acts on the second, and on nothing else', async (_p, a) => {
    const first = handlers();
    const second = handlers();
    await render(<><TelegraphRecommendationCard rec={market} {...first} /><TelegraphRecommendationCard rec={beach} {...second} /></>);
    await fireEvent.press(screen.getAllByRole('button', { name: a.name(beach.title) }).at(-1)!);
    expect(second[a.prop].mock.calls).toEqual([[a.arg(beach)]]);
    for (const other of ACTIONS) {
      expect(first[other.prop]).not.toHaveBeenCalled();
      if (other.prop !== a.prop) expect(second[other.prop]).not.toHaveBeenCalled();
    }
  });

  it('A4 an action the host does not wire is not drawn', async () => {
    await render(<TelegraphRecommendationCard rec={market} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('B — rapid taps', () => {
  it.each(EACH)('B1 %s submits once for a burst, and again for a later tap', async (_p, a) => {
    const h = handlers();
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(button(a));
    now += 200;
    await fireEvent.press(button(a));
    now += 200;
    await fireEvent.press(button(a));
    expect(h[a.prop]).toHaveBeenCalledTimes(1);
    now += 600;
    await fireEvent.press(button(a));
    expect(h[a.prop]).toHaveBeenCalledTimes(2);
  });

  it.each(EACH)('B2 two %s taps before any re-render submit once', async (_p, a) => {
    const h = handlers();
    h[a.prop].mockReturnValue(new Promise(() => {}));
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    const { onClick } = button(a).props; // the same rendered handler, twice
    await act(async () => { onClick({ stopPropagation() {} }); onClick({ stopPropagation() {} }); });
    expect(h[a.prop]).toHaveBeenCalledTimes(1);
    now += 10_000; // a stale press long after the burst: the request is still running
    await act(async () => { onClick({ stopPropagation() {} }); });
    expect(h[a.prop]).toHaveBeenCalledTimes(1);
  });

  it('B3 one action does not swallow a different one tapped straight after', async () => {
    const h = handlers();
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    for (const a of ACTIONS) await fireEvent.press(button(a));
    for (const a of ACTIONS) expect(h[a.prop]).toHaveBeenCalledTimes(1);
  });

  it('B4 a device clock set backwards does not hold an action shut', async () => {
    const h = handlers();
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(screen.getByLabelText('Save Night market'));
    now -= 3_600_000;
    await fireEvent.press(screen.getByLabelText('Save Night market'));
    expect(h.onSave).toHaveBeenCalledTimes(2);
  });
});

describe('C — disabled while running', () => {
  it.each(EACH)('C1 %s is disabled and busy until its promise settles; the others stay available', async (_p, a) => {
    const h = handlers();
    const d = deferred();
    h[a.prop].mockReturnValue(d.promise);
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(button(a));
    expect(button(a).props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    for (const other of ACTIONS.filter((o) => o !== a)) {
      expect(button(other).props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    }
    now += 10_000; // long past the burst window: the running request still holds it
    await fireEvent.press(button(a));
    expect(h[a.prop]).toHaveBeenCalledTimes(1);

    await act(async () => { d.resolve(); });
    expect(button(a).props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('D — failure and retry', () => {
  it.each(EACH)('D1 a rejected %s is said, and the retry submits the same recommendation', async (_p, a) => {
    const h = handlers();
    const d = deferred();
    h[a.prop].mockReturnValueOnce(d.promise);
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(button(a));
    now += 2_000;
    await act(async () => { d.reject(new Error('offline')); });

    const alert = screen.getByText(a.failure);
    expect(alert.props).toMatchObject({ accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' });
    expect(announce.mock.calls).toEqual([[a.failure]]);
    expect(button(a).props.accessibilityState).toMatchObject({ disabled: false, busy: false });

    await fireEvent.press(button(a));
    expect(h[a.prop].mock.calls).toEqual([[a.arg(market)], [a.arg(market)]]);
    expect(screen.queryByText(a.failure)).toBeNull();
  });

  it.each(EACH)('D2 a %s handler that throws does not crash the card, and can be retried', async (_p, a) => {
    const h = handlers();
    h[a.prop].mockImplementationOnce(() => { throw new Error('boom'); });
    await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(button(a));
    expect(screen.getByText(a.failure)).toBeTruthy();
    await fireEvent.press(button(a)); // the rest of the burst that failed is not a retry
    expect(h[a.prop]).toHaveBeenCalledTimes(1);
    now += 1_000;
    await fireEvent.press(button(a));
    expect(h[a.prop]).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(a.failure)).toBeNull();
  });
});

describe('E — a card re-used for another recommendation', () => {
  it('E1 a save still running for the first neither disables, blocks nor fails the second', async () => {
    const h = handlers();
    const d = deferred();
    h.onSave.mockReturnValueOnce(d.promise);
    const view = await render(<TelegraphRecommendationCard rec={market} {...h} />);
    await fireEvent.press(screen.getByLabelText('Save Night market'));

    await view.rerender(<TelegraphRecommendationCard rec={beach} {...h} />);
    const save = screen.getByLabelText('Save My Khe beach');
    expect(save.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    await fireEvent.press(save);
    expect(h.onSave.mock.calls).toEqual([[market], [beach]]);

    await act(async () => { d.reject(new Error('offline')); });
    expect(screen.queryByRole('alert')).toBeNull();
    await view.rerender(<TelegraphRecommendationCard rec={market} {...h} />);
    expect(screen.getByText('Couldn’t save this. Try again.')).toBeTruthy();
  });

  it('E2 two recommendations without an id are told apart by title', async () => {
    const h = handlers();
    const noId = (r: TelegraphActivityRecommendation) => ({ ...r, id: undefined }) as unknown as TelegraphActivityRecommendation;
    const view = await render(<TelegraphRecommendationCard rec={noId(market)} {...h} />);
    await fireEvent.press(screen.getByLabelText('Save Night market'));
    await view.rerender(<TelegraphRecommendationCard rec={noId(beach)} {...h} />);
    await fireEvent.press(screen.getByLabelText('Save My Khe beach'));
    expect(h.onSave).toHaveBeenCalledTimes(2);
  });
});
