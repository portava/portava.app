/**
 * What a person can read and press on the Buddy pages: every quiet text and every hint in a field stands out from its
 * ground, a button that is not ready keeps its words, and strips and tiles have the room of the page.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
// The form reads the module's `default`, which the shared mock does not have.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('../../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../../src/context/LocationContext'), useLocationContext: () => ({ resolvedLocation: { place: { city: 'Lisbon' }, coords: null } }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getReviewRight: jest.fn(), getRequest: jest.fn(), getMyBuddyProfile: jest.fn(), getTrainingChecklist: jest.fn(), getMyApplication: jest.fn(), getPricingSuggestion: jest.fn(), searchBuddies: jest.fn(), getLaunchStatus: jest.fn(),
  getBuddyDashboard: jest.fn(), getDashboardRequests: jest.fn(), getProfileChecklist: jest.fn(), getDashboardAvailability: jest.fn(),
}));

import * as service from '../../../src/services/rentABuddy';
import { color, space } from '../../../src/theme/tokens';
import Waitlist from '../waitlist';
import Review from '../review';
import Apply from '../become/apply';
import Offer from '../buddy-dashboard/offer';
import Search from '../search';
import Dashboard from '../buddy-dashboard/index';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const show = async (Page: React.ComponentType) => { await render(<Page />); await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(async () => {
  mockParams = { requestId: 'req-1', bookingId: 'bk-1' };
  for (const f of Object.values(service)) if (jest.isMockFunction(f)) (f as unknown as jest.Mock).mockReset().mockResolvedValue({ ok: false, error: 'network_error' });
  await AsyncStorage.clear();
});

const channel = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const light = (hex: string) => [1, 3, 5].reduce((sum, i, n) => sum + channel(parseInt(hex.slice(i, i + 2), 16)) * [0.2126, 0.7152, 0.0722][n]!, 0);
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
/** Vermilion and what stands on it is the brand's choice, and not measured here. */
const quiet = (c: unknown): c is string => typeof c === 'string' && /^#\w{6}$/.test(c) && c !== color.signal;
const words = (n: any): string => (typeof n === 'string' ? n : (n?.children ?? []).map(words).join(''));
const style = (n: any) => (StyleSheet.flatten(n.props.style) ?? {}) as Record<string, any>;
/** Every text and hint that cannot be read; 4.4 because color.mute reads 4.41 on a haze fill (see tokens.ts). */
function tooPale() {
  const bad: string[] = []; let read = 0;
  (function visit(n: any, ground: unknown, ink: unknown) {
    if (!n?.props) return;
    const s = style(n), fill = s.backgroundColor ?? ground, own = s.color ?? ink;
    const judge = (c: unknown, least: number, what: string) => { if (quiet(c) && quiet(fill)) { read += 1; if (contrast(c, fill) < least) bad.push(`${what}: ${c} on ${fill}`); } };
    if (n.type === 'Text' && n.children.some((x: unknown) => typeof x === 'string')) judge(own, 4.4, words(n));
    if (n.type === 'TextInput' && n.props.placeholder) judge(n.props.placeholderTextColor ?? '#C4C4C6', 3, n.props.placeholder);
    for (const c of n.children) visit(c, fill, own);
  })(screen.container, color.paper, '#000000');
  expect(read).toBeGreaterThan(5);
  return bad;
}
const boxAround = (text: string, has: (s: Record<string, any>) => boolean) => { let n: any = screen.getByText(text); while (n && !has(style(n))) n = n.parent; return style(n); };

it('the waiting list: its hints, and its button before a city is chosen', async () => {
  await show(Waitlist);
  expect(screen.getByText('Notify me when a Buddy is matched')).toBeTruthy();
  expect(tooPale()).toEqual([]);
});
it('the review: its hints, and its button before a rating is given', async () => {
  await show(Review);
  expect(screen.getByText('Select a rating to continue')).toBeTruthy();
  expect(tooPale()).toEqual([]);
});
it('the offer: its hints and "(optional)"', async () => {
  on('getRequest').mockResolvedValue({ ok: true, data: { request: { id: 'req-1', city: 'Lisbon', categories: ['city'], requestDate: '2099-06-01', groupSize: 1, durationH: 2 } } });
  await show(Offer);
  expect(screen.getAllByText('(optional)').length).toBeGreaterThan(0);
  expect(tooPale()).toEqual([]);
});
it('the application, step 1: its hints, and a button below that says its word', async () => {
  on('getMyApplication').mockResolvedValue({ ok: true, data: { application: null } });
  on('getMyBuddyProfile').mockResolvedValue({ ok: true, data: { profile: null } });
  on('getTrainingChecklist').mockResolvedValue({ ok: true, data: { items: [], allCompleted: true, allComplete: true } });
  await show(Apply);
  expect(screen.getByText('Fill in your name to continue.')).toBeTruthy();
  // `flex: 1` would leave a phone no height for the word; Node lays nothing out, so its absence is what is checked.
  const button = boxAround('Continue', (s) => s.width === '100%');
  expect(button.flex).toBeUndefined();
  expect(tooPale()).toEqual([]);
});
it('the application, step 3: the button that removes a language names that language', async () => {
  on('getMyApplication').mockResolvedValue({ ok: true, data: { application: null } });
  on('getMyBuddyProfile').mockResolvedValue({ ok: true, data: { profile: null } });
  on('getTrainingChecklist').mockResolvedValue({ ok: true, data: { items: [], allCompleted: true, allComplete: true } });
  await show(Apply);
  for (const [field, value] of [['Display name', 'Ana'], ['City you guide in', 'Lisbon']]) {
    await fireEvent.changeText(screen.getByLabelText(field!), value!);
    await fireEvent.press(screen.getByText('Continue'));
  }
  await fireEvent.press(screen.getByText('Add another language'));
  await fireEvent.changeText(screen.getByLabelText('Language 1'), 'Thai');
  expect(screen.getAllByLabelText(/^Remove /).map((button) => button.props.accessibilityLabel)).toEqual(['Remove Thai', 'Remove this language']);
});
it('the strip for a fixed appointment keeps the margin of the page', async () => {
  mockParams = {};
  await show(Search);
  expect(boxAround('Match a fixed appointment', (s) => s.borderRadius !== undefined).marginHorizontal).toBe(space.lg);
});
it('the earnings of the dashboard have a line of their own, so that an amount stays in one piece', async () => {
  on('getBuddyDashboard').mockResolvedValue({ ok: true, data: { profile: { id: 'b', status: 'active', displayName: 'Ana', categories: [] }, upcomingBookings: 0, pendingRequests: 0, averageRating: 4.5, reviewCount: 3, totalEarningsUsd: 21.6, recentBookings: [] } });
  await show(Dashboard);
  // A share of a row would leave too little room for "$21.60"; Node lays nothing out, so what is checked is that
  // nothing between the amount and its panel is a row, or a part of one.
  const panel = boxAround('$21.60', (s) => {
    expect(s.flexDirection).not.toBe('row');
    expect(s.flexBasis ?? s.flex).toBeUndefined();
    return s.borderRadius !== undefined;
  });
  expect(panel.padding).toBeLessThanOrEqual(space.xl);
});
