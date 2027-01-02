/**
 * The Safe Return setup sheet in a browser: a refusal, and that nobody will be alerted, are really
 * seen. Both are told with Alert.alert, which react-native-web leaves empty; the app draws them
 * (lib/webAlert.ts). The sheet and its service are the real ones, only the network is played.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
let mockToken = '';

import { installWebAlert } from '../../lib/webAlert.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { SafeReturnSetupSheet } from '../safeReturn/SafeReturnSetupSheet.tsx';
import { WebAlertHost } from '../WebAlertHost.tsx';

let root: Root;
let created: { status: number; body: unknown };
const started: string[] = [];
const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

beforeEach(() => {
  installWebAlert();
  mockToken = observedOwnerAccessToken('me', 'session');
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'session');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
  started.length = 0;
  global.fetch = jest.fn(async (url: unknown, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname;
    const answer = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body });
    if (path.endsWith('/sessions/active')) return answer({ session: null });
    if (path.endsWith('/trusted-contacts')) return answer({ contacts: [{ userId: 'bea', displayName: 'Bea' }] });
    if (path.endsWith('/sessions') && init.method === 'POST') return answer(created.body, created.status);
    if (path.endsWith('/start')) return answer({ ok: true, session: { id: 'timer', status: 'active' } });
    return answer({ error: 'not_played' }, 404);
  }) as unknown as typeof fetch;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const question = () => document.querySelector<HTMLElement>('[data-testid="web-alert"]');
// A choice says after its name what it does, so its label only begins with the name.
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label^="${label}"]`)!;
const press = (label: string) => act(async () => { named(label).click(); });
const ok = () => act(async () => { question()!.querySelector<HTMLElement>('[role="button"]')!.click(); });
const settle = (ms = 0) => act(async () => { await new Promise((done) => { setTimeout(done, ms); }); });
function Page() {
  const [open, setOpen] = React.useState(true);
  return <><WebAlertHost /><SafeReturnSetupSheet visible={open} onClose={() => setOpen(false)} onStarted={(id) => { started.push(id); }} /></>;
}
async function start(contact = false) {
  await act(async () => { root.render(<Page />); });
  await settle();
  if (contact) { await press('Alert Trusted Circle'); await press('Bea'); }
  await press('Start Safe Return');
  await settle();
}

it.each([
  ['a running session', 409, 'conflict', 'Session already activeYou already have an active Safe Return session. Cancel or confirm that one before starting a new one.OK'],
  ['a refusal', 500, 'db_error', 'There was a problemCould not confirm setup. Check Safe Return before trying again.OK'],
])('%s is told over the sheet, which stays', async (_what, status, error, said) => {
  created = { status, body: { error } };
  await start();
  expect(question()!.textContent).toBe(said);
  await ok();
  expect(question()).toBeNull();
  expect(document.querySelector('[aria-label="Start Safe Return"]')).not.toBeNull();
  expect(started).toEqual([]);
});

it('nobody chosen to alert: that is asked for', async () => {
  await act(async () => { root.render(<Page />); });
  await settle();
  await press('Alert Trusted Circle');
  await press('Start Safe Return');
  expect(question()!.textContent).toContain('Choose who to alert');
  await ok();
});

it('a choice says in a browser what it does and whether it is made', async () => {
  await act(async () => { root.render(<Page />); });
  await settle();
  expect(named('Notify me only').getAttribute('aria-checked')).toBe('true');
  const circle = named('Alert Trusted Circle');
  expect(circle.getAttribute('aria-checked')).toBe('false');
  expect(circle.getAttribute('aria-label')).toBe('Alert Trusted Circle, Your selected contacts are notified if you miss the check-in.');
  await press('Alert Trusted Circle');
  expect(named('Alert Trusted Circle').getAttribute('aria-checked')).toBe('true');
  expect(named('Notify me only').getAttribute('aria-checked')).toBe('false');
  expect(named('Bea').getAttribute('aria-checked')).toBe('false');
  await press('Bea');
  expect(named('Bea').getAttribute('aria-checked')).toBe('true');
});

it.each([
  ['were not saved', ['trusted_contacts_not_saved'], true],
  ['CONTROL: were saved', [], false],
])('the timer runs and the contacts %s', async (_what, warnings, told) => {
  created = { status: 201, body: { ok: true, session: { id: 'timer', status: 'pending' }, warnings } };
  await start(true);
  await settle(450); // told after the sheet has closed
  expect(started).toEqual(['timer']);
  expect(document.querySelector('[aria-label="Start Safe Return"]')).toBeNull();
  if (!told) { expect(question()).toBeNull(); return; }
  expect(question()!.textContent).toBe('Your contacts were NOT savedYour Safe Return timer is running, but we could not save your trusted contacts. They will not be alerted if you miss your check-in. Please add them again.OK');
  await ok();
});
