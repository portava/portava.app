/**
 * The buttons of the meeting point card in a browser (real react-native-web). Three things are different
 * there: accessibilityState is not read, what is drawn inside a button is offered on its own, and the
 * button is a real <button>, which loses the focus once it is disabled and is pressed again while Enter is held.
 *
 * The card, its service and the app's own notice are the real ones, only the network is played.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { currentWebAlert, installWebAlert } from '../../../lib/webAlert.ts';
import type { MeetingPoint } from '../../../services/circle.ts';
import { WebAlertHost } from '../../WebAlertHost.tsx';
import { MeetingPointCard } from '../MeetingPointCard.tsx';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'token' }));
// NOTE: intentional stub — the place search has its own tests.
jest.mock('../../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

const POINT: MeetingPoint = {
  id: 'p', venueLabel: 'Old Bar', approximateLabel: 'Makati CBD', description: null, lat: 14.55, lng: 121.02,
  createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z',
};
const ON_CARD = ['Directions to Old Bar', 'Update meeting point'];
const SAVE = 'Save meeting point';
const ROW = 'Change venue, Old Bar';
const IN_SHEET = ['Close meeting point editor', SAVE, ROW];

const buttons = () => Array.from(document.querySelectorAll<HTMLElement>('[role="button"]'));
const name = (of: Element) => of.getAttribute('aria-label') ?? of.textContent;
const button = (called: string) => buttons().find(b => name(b) === called)!;
const click = (called: string) => act(async () => { button(called).click(); });
const states = () => [SAVE, ROW].map(called => ['aria-busy', 'aria-disabled'].map(state => button(called).getAttribute(state) === 'true'));
const READY = [[false, false], [false, false]];

let root: Root;
let sent: number;
let answer: (status: number) => Promise<void>;
const refuse = () => answer(500);
const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

beforeEach(async () => {
  installWebAlert();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  sent = 0;
  globalThis.fetch = jest.fn(() => {
    sent += 1;
    return new Promise(resolve => {
      answer = status => act(async () => { resolve({ status, ok: status < 300, json: async () => (status < 300 ? POINT : { error: 'refused' }) }); });
    });
  }) as unknown as typeof fetch;
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><WebAlertHost /><MeetingPointCard meetingPoint={POINT} contextType="trip" contextId="trip-1" onUpdate={jest.fn()} showUpdateAction /></SafeAreaProvider>); });
});
afterEach(async () => {
  while (currentWebAlert()) await click('OK'); // notices wait in a queue that outlives a test
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

it('every button is on the page as a button with its name', async () => {
  expect(buttons().map(name)).toEqual(ON_CARD);
  await click('Update meeting point');
  expect(buttons().map(name)).toEqual([...ON_CARD, ...IN_SHEET]);
});

it('busy and disabled are on the page while a save runs, and gone once it was refused', async () => {
  await click('Update meeting point');
  expect(states()).toEqual(READY);
  await click(SAVE);
  expect(states()).toEqual([[true, true], [false, true]]);
  await click(SAVE);
  expect(sent).toBe(1);
  await refuse();
  await click('OK');
  expect(states()).toEqual(READY);
  await click(SAVE);
  expect(sent).toBe(2);
});

it('neither an icon nor the spinner is offered on its own', async () => {
  const drawn = () => buttons().map(b => Array.from(b.querySelectorAll('[data-testid^="icon-"], [role="progressbar"]'), n => n.getAttribute('aria-hidden')));
  const ALL_HIDDEN = [...ON_CARD, ...IN_SHEET].map(() => ['true']);
  await click('Update meeting point');
  expect(drawn()).toEqual(ALL_HIDDEN);
  await click(SAVE);
  expect(button(SAVE).querySelector('[role="progressbar"]')).not.toBeNull();
  expect(drawn()).toEqual(ALL_HIDDEN);
});

describe('the focus after a save', () => {
  /** What a browser does and jsdom does not: a button that is disabled loses the focus. */
  const asInABrowser = () => act(async () => {
    const had = document.activeElement as HTMLButtonElement;
    if (!had.disabled) return;
    had.disabled = false;
    had.blur();
    had.disabled = true;
  });
  const focus = (on: HTMLElement) => act(async () => { on.focus(); });
  beforeEach(async () => {
    await click('Update meeting point');
    await focus(button(SAVE));
    await click(SAVE);
    await asInABrowser();
    expect(document.activeElement).toBe(document.body);
  });

  it('is on Save again when it was refused, so that Enter tries once more and does not close the sheet', async () => {
    await refuse();
    await click('OK');
    expect(name(document.activeElement!)).toBe(SAVE);
  });

  it('an Enter that is still held when it is refused does not save again under the notice, and a new one after OK does', async () => {
    await refuse();
    await click(SAVE); // it gets there before the notice has the focus
    expect(sent).toBe(1);
    await click('OK');
    await click(SAVE);
    expect(sent).toBe(2);
  });

  it('stays with somebody who went on typing', async () => {
    const notes = document.querySelector('textarea')!;
    await focus(notes);
    await refuse();
    await click('OK');
    expect(document.activeElement).toBe(notes);
  });

  it.each([['went through', 200], ['is not allowed', 403]])('is never on Save when it %s, and nothing is saved twice while the sheet goes away', async (_what, status) => {
    const got: (string | null)[] = [];
    const note = ({ target }: FocusEvent) => { if (!(target as HTMLButtonElement).disabled) got.push(name(target as Element)); }; // only jsdom gives it to a disabled button
    document.addEventListener('focusin', note);
    await answer(status);
    document.removeEventListener('focusin', note);
    expect(got).not.toContain(SAVE);
    await click(SAVE);
    expect(sent).toBe(1);
  });
});
