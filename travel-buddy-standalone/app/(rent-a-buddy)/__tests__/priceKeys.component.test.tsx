/**
 * A price typed key by key, as a phone sends it: after each key the field holds what the page puts back into it. The
 * keypad has a point or a comma, depending on the region of the phone.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() }, useLocalSearchParams: () => ({ requestId: 'req-1' }), useFocusEffect: (run: () => void) => { const { useEffect } = jest.requireActual('react'); useEffect(run, []); } }));
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: function Wheel({ onChange }: { onChange: (event: object, date: Date) => void }) {
  const { useEffect } = jest.requireActual('react'); useEffect(() => { onChange({ type: 'set' }, new Date('2099-06-01T12:00:00')); }, []); return null;
} }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardPackages: jest.fn(async () => ({ ok: true, data: { packages: [] } })), createPackage: jest.fn(async (pkg) => ({ ok: true, data: { pkg: { id: 'p', ...pkg } } })),
  getDashboardAddons: jest.fn(async () => ({ ok: true, data: { addons: [] } })), createAddon: jest.fn(async (addon) => ({ ok: true, data: { addon: { id: 'a', ...addon } } })),
  createBuddyOffer: jest.fn(async () => ({ ok: true, data: {} })), submitOffer: jest.fn(async () => ({ ok: true, data: {} })), submitApplication: jest.fn(async () => ({ ok: true, data: {} })),
  suggestChanges: jest.fn(async () => ({ ok: true, data: {} })),
  getRequest: jest.fn(async () => ({ ok: true, data: { request: { id: 'req-1', city: 'Hanoi', category: 'food', durationMinutes: 60, groupSize: 1, status: 'open', expiresAt: '2099-01-01T00:00:00Z' } } })),
  getPricingSuggestion: jest.fn(async () => ({ ok: false, error: 'not_found' })), getLaunchStatus: jest.fn(async () => ({ ok: false, error: 'not_found' })),
  getMyBuddyProfile: jest.fn(async () => ({ ok: true, data: { profile: null } })), getProfileChecklist: jest.fn(async () => ({ ok: true, data: { items: [], allComplete: true } })),
  getTrainingChecklist: jest.fn(async () => ({ ok: true, data: { items: [], allCompleted: true, allComplete: true } })),
  getMyApplication: jest.fn(async () => ({ ok: true, data: { application: { displayName: 'Ana', city: 'Hanoi', categories: ['food'], languages: ['English'], motivation: 'x', bio: 'I know every market hall and noodle shop here.' } } })),
  getBuddyBlockedDates: jest.fn(async () => ({ ok: true, data: { blocked: [] } })),
  getDashboardRequests: jest.fn(async () => ({ ok: true, data: { requests: [{ id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Hanoi',
    category: 'city', notes: null, totalUsd: 60, status: 'pending', createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null }] } })),
}));

import * as service from '../../../src/services/rentABuddy';
import Packages from '../buddy-dashboard/packages';
import Addons from '../buddy-dashboard/addons';
import Offer from '../buddy-dashboard/offer';
import OfferCreate from '../buddy-dashboard/offer-create';
import Requests from '../buddy-dashboard/requests';
import Apply from '../become/apply';

const calls = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!.mock.calls;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (text: string | RegExp) => { await fireEvent.press(screen.getAllByText(text).at(-1)!); await settle(); };
async function type(placeholder: string, text: string) {
  for (const key of text) {
    const field = screen.getByPlaceholderText(placeholder);
    await fireEvent.changeText(field, `${field.props.value}${key}`);
  }
  return screen.getByPlaceholderText(placeholder).props.value as string;
}
beforeEach(() => { jest.clearAllMocks(); jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });

const KEYS = [['12.50'], ['12,50']];

describe.each([
  ['a package', Packages, 'createPackage', /(Create|Add|New).*package/i, 'e.g. Bangkok Night Market Tour', 'e.g. 60', 'Save package'],
  ['an add-on', Addons, 'createAddon', /(Create|Add|New).*add-on/i, 'e.g. VIP Club Access', 'e.g. 20', 'Save add-on'],
] as const)('the price of %s', (_, Page, create, add, title, price, save) => {
  it.each(KEYS)('typed as %s is 12.50 dollars', async (typed) => {
    await render(<Page />); await settle();
    await press(add);
    await fireEvent.changeText(screen.getByPlaceholderText(title), 'Night market');
    const shown = await type(price, typed);
    await press(save);
    expect({ shown, sent: calls(create)[0]?.[0]?.priceUsd }).toEqual({ shown: typed, sent: 12.5 });
    expect(screen.getByText('$12.50')).toBeTruthy(); // in the list
  });
});

it.each(KEYS)('an offer for %s asks for 12.50 dollars', async (typed) => {
  await render(<Offer />); await settle();
  await press('City Tour');
  await press('Select date'); await press('Done');
  await type('e.g. 75', typed);
  await press('Send offer');
  expect(calls('createBuddyOffer')).toEqual([['req-1', expect.objectContaining({ priceUsd: 12.5 })]]);
});

it.each([['80.30'], ['80,30']])('an offer for %s is paid whole, in cash or in the app: no deposit is asked for or sent', async (price) => {
  await render(<OfferCreate />); await settle();
  expect(screen.queryByText(/deposit/i)).toBeNull();
  await press('All in cash');
  expect(screen.getByText('Your traveler pays you the whole price in cash at the end of the session. Never ask for it upfront.')).toBeTruthy();
  await type('e.g. 80', price);
  expect(screen.getByText('Your traveler pays you $80.30 in cash at the end of the session. Never ask for it upfront.')).toBeTruthy();
  expect(screen.queryByText(/deposit/i)).toBeNull(); expect(screen.queryByPlaceholderText('e.g. 20')).toBeNull();
  await press(/Send Offer/);
  await press('Full in-app');
  expect(screen.queryByText(/in cash at the end/)).toBeNull();
  await press(/Send Offer/);
  const sent = calls('submitOffer').map((c) => c[1]);
  expect(sent.map((o) => [o.paymentMode, o.proposedPriceUsd, o.cashBalanceDue])).toEqual([['deposit_plus_cash', 80.3, 80.3], ['full_in_app', 80.3, 0]]);
  for (const offer of sent) expect(offer).not.toHaveProperty('depositAmountUsd');
});

it.each(KEYS)('an hourly rate of %s is 12.50 dollars, and one that is no amount cannot be passed', async (typed) => {
  await render(<Apply />); await settle();
  for (let question = 1; question < 7; question += 1) await press('Continue');
  await type('e.g. 35', `${typed}5`);
  await press('Continue');
  expect(screen.getByText('Enter your rate as an amount, for example 35 or 35.50.')).toBeTruthy();
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. 35'), typed);
  for (let question = 7; question < 11; question += 1) await press('Continue');
  // Each policy has a page of its own now, and neither can be passed without its tick.
  await press('Continue');
  expect(screen.queryByText('Submit application')).toBeNull();
  await fireEvent.press(screen.getByRole('checkbox'));
  await press('Continue');
  await press('Submit application');
  expect(calls('submitApplication')).toEqual([]);
  await fireEvent.press(screen.getByRole('checkbox'));
  await press('Submit application');
  expect(calls('submitApplication')).toEqual([[expect.objectContaining({ hourlyRateUsd: 12.5 })]]);
});

it.each([['2.5'], ['2,5']])('a suggested duration of %s is two hours and a half', async (typed) => {
  await render(<Requests />); await settle();
  await press('Suggest changes');
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. 3'), typed);
  await press('Send suggestion');
  expect(calls('suggestChanges')).toEqual([['bk-1', expect.objectContaining({ proposedDurationH: 2.5 })]]);
});

/** What stops a Buddy is said in plain words, and what they typed is still there. */
describe('a refusal keeps the form', () => {
  const refuse = (name: string, error: string, httpStatus: number) => (service as unknown as Record<string, jest.Mock>)[name]!.mockResolvedValueOnce({ ok: false, error, httpStatus });
  const said = () => (Alert.alert as unknown as jest.Mock).mock.calls.map((c) => c.slice(0, 2).join(': '));
  const NO_PAYOUTS = /: Travellers can't book you yet, because your payouts aren't set up and verified\. .* there is nothing for you to do here at the moment\.$/;

  it.each([
    ['an offer', 'createBuddyOffer', 'Send offer', '75', async () => {
      await render(<Offer />); await settle();
      await press('City Tour'); await press('Select date'); await press('Done');
      await type('e.g. 75', '75');
    }],
    ['an offer on the long form', 'submitOffer', /Send Offer/, '80', async () => { await render(<OfferCreate />); await settle(); await type('e.g. 80', '80'); }],
    ['a package', 'createPackage', 'Save package', '60', async () => {
      await render(<Packages />); await settle(); await press(/(Create|Add|New).*package/i);
      await fireEvent.changeText(screen.getByPlaceholderText('e.g. Bangkok Night Market Tour'), 'Night market'); await type('e.g. 60', '60');
    }],
  ] as const)('%s without payouts', async (_, send, button, typed, fill) => {
    refuse(send, 'payout_setup_required', 403);
    await fill();
    await press(button);
    expect(said()).toEqual([expect.stringMatching(NO_PAYOUTS)]);
    expect(said()[0]).not.toMatch(/^Error/);
    expect(screen.getByDisplayValue(typed)).toBeTruthy();
    await press(button); // the next answer of the server is yes
    expect(calls(send)).toHaveLength(2);
  });

  it.each([
    ['age_requirement', 403, 'Only from 18: Only people aged 18 and over can become a Buddy, so this was not sent. If you think this is wrong, contact support.'],
    ['age_verification_unavailable', 503, "Could not submit: We couldn't check your age just now, so this was not sent. Please try again in a moment."],
  ])('an application that is refused for %s', async (error, httpStatus, words) => {
    refuse('submitApplication', error, httpStatus);
    await render(<Apply />); await settle();
    for (let step = 1; step < 7; step += 1) await press('Continue');
    await type('e.g. 35', '35');
    for (let step = 7; step < 11; step += 1) await press('Continue');
    await fireEvent.press(screen.getByRole('checkbox'));
    await press('Continue');
    await fireEvent.press(screen.getByRole('checkbox'));
    await press('Submit application');
    expect(said()).toEqual([words]);
    await press('Submit application'); // still on the last page, with everything filled in
    expect(calls('submitApplication')).toHaveLength(2);
    expect(calls('submitApplication')[1]).toEqual(calls('submitApplication')[0]);
  });
});
