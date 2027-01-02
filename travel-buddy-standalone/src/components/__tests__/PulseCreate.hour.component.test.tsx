/** A post that waits for an hour: the hour is asked once, and one that has passed today means tomorrow. */
import './composerDraftTestRuntime.ts';
import React from 'react';
import { Platform } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

let mockDialogs = 0;
let mockChoose: ((event: { type: string }, date?: Date) => void) | undefined;
// NOTE: Android's own dialog, as the library opens it: when it is drawn, and again with every new answer function or value.
jest.mock('@react-native-community/datetimepicker', () => {
  const { useEffect } = require('react');
  function Dialog({ value, onChange }: { value: Date; onChange: typeof mockChoose }) {
    const at = value.getTime();
    useEffect(() => { mockDialogs += 1; mockChoose = onChange; }, [onChange, at]);
    return null;
  }
  return { __esModule: true, default: Dialog };
});
const mockCreate = jest.fn(async (..._args: unknown[]) => ({ ok: true, data: { id: 'post-1' } }));
// NOTE: the request is looked at, not sent.
jest.mock('../../hooks/usePosts.ts', () => ({ usePostActions: () => ({ create: (...args: unknown[]) => mockCreate(...args), submitting: false }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import { UnifiedPostComposer } from '../PulseCreate.tsx';

const PLACE = {
  id: 'p1', type: 'poi', name: 'Bamboo 2', displayName: 'Bamboo 2 Bar', country: 'Vietnam', countryCode: 'VN',
  region: null, city: 'Da Nang', district: null, lat: 16.06, lng: 108.22, timezone: null, source: 'manual',
} as any;
const ownSystem = Platform.OS;
beforeEach(() => { Platform.OS = 'android'; mockDialogs = 0; mockChoose = undefined; mockCreate.mockClear(); });
afterEach(() => { Platform.OS = ownSystem; });

/** An hour as Android's dialog answers it: this field works in UTC. */
const answer = (at: Date) => new Date(Date.UTC(2100, 0, 1, at.getHours(), at.getMinutes()));
const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function open() {
  const view = await render(<UnifiedPostComposer onClose={jest.fn()} initialPlace={PLACE} />);
  if (view.queryByText('Share location') === null) await act(async () => { fireEvent.press(view.getByText('Post Update')); });
  await waitFor(() => expect(view.getByText('Share location')).toBeTruthy());
  return view;
}
const hour = (view: Awaited<ReturnType<typeof open>>) => view.getByLabelText(/^Time: /);
const post = async (view: Awaited<ReturnType<typeof open>>) => {
  await act(async () => { fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!); });
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  return mockCreate.mock.calls[0]![0] as { locationPrivacyMode?: string; publishAfterTime?: string };
};

it('asks for the hour when somebody taps it, and not again with every letter of the text', async () => {
  const view = await open();
  await act(async () => { fireEvent.press(view.getByText('At a time')); });
  expect(mockDialogs).toBe(0);
  await act(async () => { fireEvent.press(hour(view)); });
  expect(mockDialogs).toBe(1);
  await act(async () => { mockChoose!({ type: 'set' }, answer(ahead(120))); });
  const field = view.getByPlaceholderText(/Share a tip/);
  for (const text of ['h', 'he', 'hel']) await act(async () => { fireEvent.changeText(field, text); });
  expect(mockDialogs).toBe(1);
  await act(async () => { fireEvent.press(hour(view)); }); // and it can be changed again
  expect(mockDialogs).toBe(2);
});

it('an hour that has passed today is tomorrow\'s: the post never appears at once', async () => {
  const view = await open();
  await act(async () => { fireEvent.press(view.getByText('At a time')); });
  await act(async () => { fireEvent.press(hour(view)); });
  const passed = ahead(-5);
  await act(async () => { mockChoose!({ type: 'set' }, answer(passed)); });
  await act(async () => { fireEvent.changeText(view.getByPlaceholderText(/Share a tip/), 'Great spot'); });
  const sent = await post(view);
  expect(sent.locationPrivacyMode).toBe('delayed_until_time');
  const at = new Date(sent.publishAfterTime!);
  expect(at.getTime()).toBeGreaterThan(Date.now());
  expect([at.getHours(), at.getMinutes()]).toEqual([passed.getHours(), passed.getMinutes()]);
});

it('a page left open past the hour, until the next morning, does not post at once', async () => {
  const view = await open();
  await act(async () => { fireEvent.press(view.getByText('At a time')); });
  await act(async () => { fireEvent.press(hour(view)); });
  await act(async () => { mockChoose!({ type: 'set' }, answer(ahead(30))); });
  await act(async () => { fireEvent.changeText(view.getByPlaceholderText(/Share a tip/), 'Great spot'); });
  const chosen = ahead(30), later = Date.now() + 11 * 3600_000;
  jest.useFakeTimers({ now: later, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
  try {
    const at = new Date((await post(view)).publishAfterTime!);
    expect(at.getTime()).toBeGreaterThan(later);
    expect([at.getHours(), at.getMinutes()]).toEqual([chosen.getHours(), chosen.getMinutes()]);
  } finally { jest.useRealTimers(); }
});

it('a draft kept from yesterday waits for the next such hour', async () => {
  const yesterday = ahead(-24 * 60 + 90);
  await AsyncStorage.setItem('rumazi.composer-draft.v1:draft-owner:post%3A%3Ap1%3A', JSON.stringify({
    selectedType: 'post_update', selectedCategory: 'activity', text: 'Kept', placeName: '', media: null, vis: 'public', selectedPlace: PLACE,
    addToPassport: false, filterId: 'original', filterIntensity: 100, locationPrivacyMode: 'delayed_until_time', scheduledTime: yesterday.toISOString(),
  }));
  const view = await open();
  await waitFor(() => expect(view.getByDisplayValue('Kept')).toBeTruthy());
  const at = new Date((await post(view)).publishAfterTime!);
  expect(at.getTime()).toBeGreaterThan(Date.now());
  expect([at.getHours(), at.getMinutes()]).toEqual([yesterday.getHours(), yesterday.getMinutes()]);
});
