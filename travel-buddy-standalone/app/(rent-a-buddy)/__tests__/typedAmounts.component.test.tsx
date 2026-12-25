/**
 * Prices that a Buddy or an operator types: what is sent is what was meant, on every phone, and a text that is no amount
 * is never sent as 0. A Buddy whose thumb hit the decimal key twice gave the extra away for free.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }), useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../../src/components/DatePickerField', () => ({
  ...jest.requireActual('../../../src/components/DatePickerField'),
  DatePickerField: ({ onChange }: { onChange: (day: string) => void }) => { const { createElement } = require('react'); const { Pressable } = require('react-native'); return createElement(Pressable, { testID: 'pick-date', onPress: () => onChange('2099-06-01') }); },
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ ...jest.requireActual('../../../src/hooks/useRequireAdmin'), useRequireAdmin: () => {} }));
let mockRules: object[] = [];
// NOTE: intentionally exhaustive — the real module makes a Supabase client, whose timer outlives the test.
jest.mock('../../../src/lib/supabase', () => {
  const query = { select: () => query, order: () => query, abortSignal: async () => ({ data: mockRules, error: null }) };
  return { supabase: { from: () => query, auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } }, isSupabaseConfigured: true };
});
jest.mock('../../../src/services/adminApi', () => ({ ...jest.requireActual('../../../src/services/adminApi'), adminPatch: jest.fn(async () => ({ ok: true, data: {} })) }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardAddons: jest.fn(), updateAddon: jest.fn(), getDashboardPackages: jest.fn(), updatePackage: jest.fn(), createBuddyOffer: jest.fn(),
  submitOffer: jest.fn(), getRequest: jest.fn(), getPricingSuggestion: jest.fn(), getMyBuddyProfile: jest.fn(), rabProduct: jest.fn(), cashRescueAlerts: jest.fn(),
}));

import * as service from '../../../src/services/rentABuddy';
import { adminPatch } from '../../../src/services/adminApi';
import { setActiveLocale } from '../../../src/i18n/core.ts';
import FeeRules from '../admin/fee-rules';
import Addons from '../buddy-dashboard/addons';
import Offer from '../buddy-dashboard/offer';
import OfferCreate from '../buddy-dashboard/offer-create';
import Packages from '../buddy-dashboard/packages';
import MarketplaceTools from '../marketplace-tools';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const ok = (data: unknown) => ({ ok: true, data });
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (text: string | RegExp) => { await fireEvent.press(screen.getAllByText(text).at(-1)!); await settle(); };
const told = () => (Alert.alert as jest.Mock).mock.calls.map((call) => call[1]);
const onPhone = (tag: string) => setActiveLocale('en', null, tag);

beforeEach(() => {
  mockParams = { requestId: 'req-1' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const name of ['updateAddon', 'updatePackage', 'createBuddyOffer', 'submitOffer']) on(name).mockResolvedValue(ok({ ok: true }));
  on('getRequest').mockResolvedValue(ok({ request: { id: 'req-1', city: 'Da Nang', category: 'city', durationMinutes: 120, groupSize: 2 } }));
  for (const name of ['getMyBuddyProfile', 'getPricingSuggestion']) on(name).mockResolvedValue({ ok: false, error: 'x' });
  on('cashRescueAlerts').mockResolvedValue(ok({ alerts: [] }));
});
afterEach(async () => { await cleanup(); jest.clearAllMocks(); setActiveLocale('en', null); });

describe.each([
  ['an add-on', Addons, 'getDashboardAddons', 'updateAddon', 'Save add-on', 'e.g. 20', { addons: [{ id: 'a1', buddyId: 'b', title: 'Pickup', description: null, priceUsd: 20, isActive: true, createdAt: '' }] }],
  ['a package', Packages, 'getDashboardPackages', 'updatePackage', 'Save package', 'e.g. 60', { packages: [{ id: 'p1', buddyId: 'b', title: 'Night market', description: null, category: 'food', durationH: 2, maxGroup: 4, priceUsd: 20, isActive: true, stops: [], createdAt: '', updatedAt: '' }] }],
] as const)('the price of %s', (_what, Screen, read, save, button, field, stored) => {
  const change = async (keys: string) => {
    on(read).mockResolvedValue(ok(stored));
    await render(<Screen />); await settle();
    await fireEvent.press(screen.getByTestId('icon-Edit2')); await settle();
    await fireEvent.changeText(screen.getByPlaceholderText(field), '');
    for (const key of keys) { const input = screen.getByPlaceholderText(field); await fireEvent.changeText(input, input.props.value + key); }
    expect(screen.getByPlaceholderText(field).props.value).toBe(keys);
  };

  it.each([['en-US', '1.500', 1500], ['vi-VN', '1,500', 1500], ['de-DE', '1.500', 1500], ['vi-VN', '12,50', 12.5], ['en-US', '0', 0]])('on a phone in %s: %s is %d', async (phone, keys, amount) => {
    onPhone(phone);
    await change(keys);
    await press(button);
    expect(on(save).mock.calls[0]![1]).toMatchObject({ priceUsd: amount });
  });

  it.each(['20..', '12..50', ''])('typed as "%s" is not saved, the field says so, and the form stays open', async (keys) => {
    onPhone('en-US');
    await change(keys);
    expect(screen.getByText('Price (USD): enter a number such as 12.50.')).toBeOnTheScreen();
    await press(button);
    expect(on(save)).not.toHaveBeenCalled();
    expect(told()).toEqual(['Price (USD): enter a number such as 12.50.']);
    expect(screen.getByText(button)).toBeOnTheScreen();
  });
});

describe('an offer', () => {
  it.each([['en-US', '1.500', 1500], ['vi-VN', '1,500', 1500], ['vi-VN', '75,5', 75.5]])('on a phone in %s for %s asks for %d dollars', async (phone, typed, amount) => {
    onPhone(phone);
    await render(<Offer />); await settle();
    await press(/City Tour/i);
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 75'), typed);
    await fireEvent.press(screen.getByTestId('pick-date'));
    await press('Send offer');
    expect(on('createBuddyOffer').mock.calls[0]![1]).toMatchObject({ priceUsd: amount });
  });

  it('with a deposit that is no amount is not sent, and does not become all cash', async () => {
    onPhone('en-US');
    await render(<OfferCreate />); await settle();
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 80'), '80');
    await press(/Deposit \+ Cash/i);
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 20'), '20 $');
    expect(screen.queryByText(/Cash balance due/)).toBeNull();
    await press('Send Offer');
    expect(on('submitOffer')).not.toHaveBeenCalled();
    expect(told()).toEqual(['Enter it as an amount, for example 20 or 12.50.']);
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 20'), '1,250');
    await press('Send Offer');
    expect(on('submitOffer')).not.toHaveBeenCalled();
    expect(told().at(-1)).toBe('It cannot be more than the price.');
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 20'), '20');
    await press('Send Offer');
    expect(on('submitOffer').mock.calls[0]![1]).toMatchObject({ proposedPriceUsd: 80, depositAmountUsd: 20, cashBalanceDue: 60 });
  });
});

describe('the fee rules', () => {
  it('are saved only when every rate is a number', async () => {
    onPhone('en-US');
    mockRules = [{ buddy_level: 'new', platform_fee_basis_points: 1000, traveler_service_fee_usd: 5, traveler_service_fee_pct: 0 }];
    await render(<FeeRules />); await settle();
    for (const [stored, typed, problem] of [['5', '5..', 'New Buddy, traveler fee $'], ['10', '10..', 'New Buddy, platform fee %'], ['10', '150', 'New Buddy, platform fee %']] as const) {
      await fireEvent.changeText(screen.getByDisplayValue(stored), typed);
      await press('Save Fee Rules');
      expect(adminPatch).not.toHaveBeenCalled();
      expect(told().at(-1)).toBe(`${problem}: enter a number such as 12.50.`);
      await fireEvent.changeText(screen.getByDisplayValue(typed), stored);
    }
    await fireEvent.changeText(screen.getByDisplayValue('5'), '7.5');
    await press('Save Fee Rules');
    expect((adminPatch as jest.Mock).mock.calls[0]![1]).toMatchObject({ updates: [{ platformFeeBasisPoints: 1000, travelerServiceFeeUsd: 7.5 }] });
  });
});

describe('the marketplace tools', () => {
  it('take fifty dollars and a half as that, and show no preview of an amount that cannot be read', async () => {
    mockParams = { mode: 'studio' };
    onPhone('vi-VN');
    on('rabProduct').mockImplementation(async (_path: string, body: unknown) => ok({ data: body ? { edition: 1, state: 'draft', series: 's' } : [] }));
    await render(<MarketplaceTools />); await settle();
    const fee = screen.getByLabelText('Fixed fee (USD)');
    await fireEvent.changeText(fee, '50 USD');
    await press('Preview traveler edition');
    expect(screen.getByText('Fixed fee (USD): enter a number such as 12,50.')).toBeOnTheScreen();
    expect(screen.queryByText('Save new draft')).toBeNull();
    await fireEvent.changeText(fee, '50,5');
    await press('Preview traveler edition');
    await press('Save new draft');
    expect(on('rabProduct').mock.calls.find((call) => call[1])![1]).toMatchObject({ content: { feeMinor: 5050, capacity: 1, hours: 1 } });
  });

  it('fill the form of a cancelled outing with its stored place, which is a number', async () => {
    mockParams = { mode: 'gaps', recovery: 'bk-1' };
    const brief = { city: 'Da Nang', service: 'culture', startArea: 'Station', finishArea: 'Station', areaLat: 16.1, areaLng: 108.2, zone: 'Asia/Ho_Chi_Minh', party: 1, minutes: 60, budgetMinor: 5000, language: 'en', goal: 'walk', transport: 'walk', accessibility: 'step-free' };
    on('rabProduct').mockImplementation(async (path: string) => ok({ data: path === 'trip-options' ? [{ id: 'trip', title: 'My trip' }]
      : path.startsWith('gap-outcome') ? { eligible: true, trip: 'trip', receipt: { brief } } : { windows: [] } }));
    await render(<MarketplaceTools />); await settle();
    expect(screen.getByText(/public brief/i)).toBeOnTheScreen();
  });
});
