/**
 * /memory/new starts with the "Default memory visibility" of the privacy page.
 *
 * It always started with "Only me", so a saved default was never used. Only
 * `fetch` is faked: the setting is read and the Memory is sent by the real services.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import NewMemoryScreen from '../new.tsx';
import { _resetMemoryOperationIds } from '../../../src/services/memories.ts';

// NOTE: intentional stub, the native navigation runtime is not available under Jest.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() } }));
// NOTE: intentional stub, the real module needs native measurement.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive, apiToken reaches the sign-in session.
jest.mock('../../../src/services/apiToken.ts', () => ({ freshToken: async () => 'test-token' }));
// NOTE: intentional stub, the real hook opens the native image library.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: async () => [] }) }));
// NOTE: intentional stub, the real picker needs native location modules.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));

const PREFS = 'https://api.test/api/me/passport/visibility-preferences';
type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };
const reply = (status: number, body: unknown): Reply => ({ ok: status < 400, status, json: async () => body });
const saved = (defaultMemoryVisibility: string) => reply(200, { defaultMemoryVisibility });
let sent: any[] = [];
function network(prefs: () => Promise<Reply>, creates = [201]) {
  sent = [];
  global.fetch = jest.fn(async (url: string, init: any = {}) => {
    if (url === PREFS) return prefs();
    if (url === 'https://api.test/api/memories' && init.method === 'POST') {
      sent.push(JSON.parse(init.body));
      const status = creates.shift() ?? 201;
      return reply(status, status === 201 ? { memory: { id: 'm1', visibility: 'x' } } : { error: 'degraded_unavailable' });
    }
    return reply(404, {});
  }) as unknown as typeof fetch;
}
const chosen = () => ['only_me', 'friends_only', 'circle_only', 'public']
  .filter((v) => screen.queryByTestId(`memory-create-visibility-${v}`)?.props.accessibilityState.selected);
async function open() { await render(<NewMemoryScreen />); await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); }
async function create() {
  await fireEvent.changeText(screen.getByTestId('memory-create-title'), 'Lanterns');
  await fireEvent.press(screen.getByTestId('memory-create-submit'));
  await waitFor(() => expect(sent.length).toBeGreaterThan(0));
}

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; _resetMemoryOperationIds(); });
afterEach(() => { global.fetch = realFetch; process.env.EXPO_PUBLIC_API_BASE_URL = realBase; });

it.each([['public', 'public'], ['circle_only', 'circle_only'], ['private', 'only_me']])('a saved default of %s starts the form with it and is sent', async (word, value) => {
  network(async () => saved(word));
  await open();
  expect(chosen()).toEqual([value]);
  await create();
  expect(sent[0].visibility).toBe(value);
});

it('trip crew needs a trip, which this form does not have, so it starts with only me', async () => {
  network(async () => saved('trip_crew'));
  await open();
  expect(chosen()).toEqual(['only_me']);
});

it('stays with only me when the setting cannot be read, or is a word this app does not know', async () => {
  for (const prefs of [async () => reply(500, { error: 'db_error' }), async () => { throw new Error('offline'); }, async () => saved('everybody')]) {
    network(prefs as () => Promise<Reply>);
    const ui = await render(<NewMemoryScreen />);
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(chosen()).toEqual(['only_me']);
    await ui.unmount();
  }
});

it('a setting that arrives late does not replace what the person chose', async () => {
  let arrive!: (r: Reply) => void;
  network(() => new Promise((done) => { arrive = done; }));
  await open();
  await fireEvent.press(screen.getByTestId('memory-create-visibility-only_me'));
  await act(async () => { arrive(saved('public')); });
  expect(chosen()).toEqual(['only_me']);
  await create();
  expect(sent[0].visibility).toBe('only_me');
});

it('nor what was sent: trying again after a failure sends the same visibility', async () => {
  let arrive!: (r: Reply) => void;
  network(() => new Promise((done) => { arrive = done; }), [503, 201]);
  await open();
  await create();
  await act(async () => { arrive(saved('public')); });
  await waitFor(() => screen.getByText('Try again'));
  await fireEvent.press(screen.getByTestId('memory-create-submit'));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent.map((m) => m.visibility)).toEqual(['only_me', 'only_me']);
});
