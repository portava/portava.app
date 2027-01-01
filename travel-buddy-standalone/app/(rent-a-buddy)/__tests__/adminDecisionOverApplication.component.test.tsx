/**
 * An administrator opens an application, reads it, and decides there. On an iPhone the form for the decision has to
 * come up over the open application, the decision has to be sent, and the page has to take touches afterwards.
 *
 * The page is the real one. Played are the server's answers and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from '../../../src/components/__tests__/iphoneSheets.tsx';
import AdminApplications from '../admin/applications';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../../src/components/__tests__/iphoneSheets.tsx').IphoneModal }));
// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => false }));
// NOTE: intentional stub — the switch has its own tests.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

const APPLICATION = { id: 'ap1', userId: 'someone', status: 'pending', city: 'Testville', country: null, categories: ['food', 'museums'], languages: [], motivation: null, displayName: null, bio: null,
  hourlyRateUsd: null, availability: [], zones: [], socialLinks: {}, policyAccepted: true, reviewNotes: null, reviewedAt: null, createdAt: '2026-09-29T10:00:00Z', updatedAt: '2026-09-29T10:00:00Z' };
const answer = (body: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
let sent: [string, unknown][], decided: () => void;
const pressText = (words: string, which = -1) => act(async () => { fireEvent.press(screen.getAllByText(words).at(which)!); });
const NOTES = 'Review notes (optional)';
/** Only what is drawn in a sheet that is really on the screen is found. */
const form = () => screen.queryByPlaceholderText(NOTES) !== null;
const application = () => screen.queryByText('Application detail') !== null;

beforeEach(async () => {
  jest.useFakeTimers();
  phone.reset();
  sent = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  globalThis.fetch = jest.fn((url: string, init?: { method?: string; body?: string }) => (init?.method === 'PATCH'
    ? new Promise(resolve => { sent.push([url.replace(/^.*\/admin\//, ''), JSON.parse(init.body!)]); decided = () => resolve(answer({ ok: true })); })
    : Promise.resolve(answer({ applications: [APPLICATION], total: 1 })))) as never;
  await render(<AdminApplications />);
  await wait(100);
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const openApplication = async () => {
  await act(async () => { fireEvent.press(screen.getByLabelText('View application')); });
  await wait(MOVE_MS + 50);
};

it.each([['Approve', 'approved', ['food']], ['Reject', 'rejected', undefined]])('%s over the open application: the form comes up, is sent and leaves, and the application can be closed', async (button, status, categories) => {
  await openApplication();
  await pressText(button);
  await wait(MOVE_MS + 50);
  expect([form(), application()]).toEqual([true, true]);
  if (categories) await pressText('Museums');
  await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(NOTES), 'Checked'); });
  await pressText('Confirm');
  expect(sent).toEqual([['applications/ap1', { status, reviewNotes: 'Checked', ...(categories ? { approvedCategories: categories } : {}), seenStatus: 'pending', seenUpdatedAt: APPLICATION.updatedAt }]]);
  await act(async () => { decided(); });
  await wait(MOVE_MS + 50);
  expect([form(), application(), phone.frozen]).toEqual([false, true, false]);
  await pressText('Close');
  await wait(2 * MOVE_MS);
  expect([application(), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, 'none', false]);
});

it('while a helper is being suspended no form comes up, and the page takes touches after the answer', async () => {
  await openApplication();
  await pressText('Suspend');
  expect(sent).toEqual([]); // it asks first
  await act(async () => { jest.mocked(Alert.alert).mock.calls.at(-1)![2]!.find((button) => button.text === 'Suspend')!.onPress!(); });
  expect(sent).toEqual([['applications/ap1', { adminStatus: 'suspended' }]]);
  await pressText('Approve');
  await wait(200);
  await act(async () => { decided(); });
  await wait(3 * MOVE_MS);
  expect([form(), application(), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, false, 'none', false]);
});

it('from the list, with no application open, the form comes up on the page', async () => {
  await pressText('Approve');
  await wait(MOVE_MS + 50);
  expect([form(), application()]).toEqual([true, false]);
  await pressText('Cancel');
  await wait(2 * MOVE_MS);
  expect([form(), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, 'none', false]);
});

describe('what staff see of the age', () => {
  const reopen = async (ageOnRecord?: string) => {
    await cleanup(); await jest.runOnlyPendingTimersAsync(); phone.reset();
    jest.mocked(globalThis.fetch).mockImplementation((async () => answer({ applications: [{ ...APPLICATION, ageOnRecord }], total: 1 })) as never);
    await render(<AdminApplications />); await wait(100);
    await openApplication();
  };
  it.each([['not_known', 'Date of birth not known'], ['under_18', /Under 18 by what is on record/], ['not_checked', /could not be checked/]])('%s stands in the application and again where they approve', async (age, words) => {
    await reopen(age);
    expect(screen.getAllByText(words)).toHaveLength(1);
    await pressText('Approve'); await wait(MOVE_MS + 50);
    expect(form()).toBe(true);
    expect(screen.getAllByText(words)).toHaveLength(2);
  });
  it('not where they reject, and an adult stands in the application alone', async () => {
    await reopen('not_known');
    await pressText('Reject'); await wait(MOVE_MS + 50);
    expect(screen.getAllByText('Date of birth not known')).toHaveLength(1);
    await reopen('adult');
    await pressText('Approve'); await wait(MOVE_MS + 50);
    expect(screen.getAllByText('18 or over')).toHaveLength(1);
  });
  it('an earlier server says nothing about it, and neither does the page', async () => {
    await reopen(undefined);
    expect(screen.queryByText(/^age$/i)).toBeNull();
  });
});
