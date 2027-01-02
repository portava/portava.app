/**
 * Two things the Buddy pages said and could not know.
 *
 * "You earn (estimated)" was the price times 0.9, whatever fee the server had. The page shows the server's number now
 * (earningsEstimateUsd on GET /rent-a-buddy/dashboard/requests), and no sum at all where there is none.
 *
 * "All Buddies complete ID verification, a video call, and a background screening": nothing in the server does that. An
 * administrator approves every Buddy; "verified" is a separate mark, and Buddies without it are listed too.
 */
import React from 'react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BuddyBooking } from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardRequests: jest.fn(),
}));

import BuddyRequests from '../buddy-dashboard/requests.tsx';
import { SafetyPanel } from '../../../src/components/rentBuddy/SafetyPanel.tsx';
import { getDashboardRequests } from '../../../src/services/rentABuddy';

const request = (over: Partial<BuddyBooking> = {}): BuddyBooking => ({
  id: 'bk-1', buddyId: 'buddy-profile-1', travelerId: 'traveler-1', packageId: null, tripId: null,
  bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon', category: 'city_tour',
  notes: null, totalUsd: 60, status: 'requested', cancelledAt: null, confirmedAt: null, completedAt: null,
  createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
  ...over,
});

async function openWith(...requests: BuddyBooking[]) {
  jest.mocked(getDashboardRequests).mockResolvedValue({ ok: true, data: { requests } } as any);
  await render(<BuddyRequests />);
  await act(async () => {});
  return screen.getAllByText(/./).map((line) => [line.props.children].flat().join('')).join('\n');
}
const sums = (page: string) => page.match(/\$\d[\d,.]*\d/g) ?? [];

describe('what a request says the Buddy would earn', () => {
  it("shows the server's sum, what the traveller pays, and what the sum leaves out", async () => {
    const page = await openWith(request({ totalUsd: 60, earningsEstimateUsd: 46.5 })); // a fee of 22.5%
    expect(screen.getByText('You earn (estimated)')).toBeTruthy();
    expect(screen.getByText('$46.50')).toBeTruthy();
    expect(screen.getByText(/The traveler pays \$60\.00\..*Tips, refunds and taxes are not counted\./)).toBeTruthy();
    expect(sums(page)).toEqual(['$46.50', '$60.00']);
  });

  it('shows the whole price where the server takes no fee', async () => {
    expect(sums(await openWith(request({ totalUsd: 60, earningsEstimateUsd: 60 })))).toEqual(['$60.00', '$60.00']);
  });

  it.each([
    ['an older server that does not send it', {}],
    ['the server could not work it out', { earningsEstimateUsd: null }],
    ['a zero', { earningsEstimateUsd: 0 }],
    ['a sum below zero', { earningsEstimateUsd: -5 }],
    ['no number at all', { earningsEstimateUsd: Number.NaN }],
    ['a word', { earningsEstimateUsd: '54' as unknown as number }],
  ])('shows no sum for the Buddy, and says so: %s', async (_name, over) => {
    const page = await openWith(request({ totalUsd: 60, ...over }));
    expect(screen.getByText('We cannot show your share of this booking.')).toBeTruthy();
    expect(screen.getByText('The traveler pays $60.00. Your share is that price less our fee.')).toBeTruthy();
    expect(sums(page)).toEqual(['$60.00']); // the price only: no 54.00, no 0.00
  });

  // A cash booking is handed over whole and is never charged in the app, so nothing is taken off before the Buddy is paid.
  it.each([
    ['a sum', { earningsEstimateUsd: 108 }, ['$108.00', '$120.00']],
    ['no sum', { earningsEstimateUsd: null }, ['$120.00']],
    ['an older server', {}, ['$120.00']],
  ])('does not say that a fee is taken before the Buddy is paid, for a booking in cash with %s', async (_name, over, shown) => {
    const page = await openWith(request({ totalUsd: 120, paymentMode: 'deposit_plus_cash', depositUsd: 0, cashBalanceUsd: 120, ...over }));
    expect(sums(page)).toEqual(shown);
    expect(page).toMatch(/The traveler pays \$120\.00\./);
    expect(page).not.toMatch(/taken off|before you are paid|right now/);
  });

  it.each([['zero', 0], ['nothing', null as unknown as number]])('says that no price is set where there is none, and nothing of a share or a fee: %s', async (_name, totalUsd) => {
    const page = await openWith(request({ totalUsd, earningsEstimateUsd: null }));
    expect(screen.getByText('No price is set for this request.')).toBeTruthy();
    expect(page).not.toMatch(/your share|our fee/i);
    expect(sums(page)).toEqual([]);
  });

  it('keeps every request with its own answer', async () => {
    const page = await openWith(request({ id: 'bk-1', totalUsd: 60, earningsEstimateUsd: 54 }), request({ id: 'bk-2', totalUsd: 80, earningsEstimateUsd: null }));
    expect(sums(page)).toEqual(['$54.00', '$60.00', '$80.00']);
  });
});

describe('what the safety panel says about verified Buddies', () => {
  it('claims the approval of every Buddy, and says that not every one is verified and where to see it', async () => {
    await render(<SafetyPanel />);
    fireEvent.press(screen.getByText('How are Buddies verified?'));
    const answer = await screen.findByText(/approves every Buddy/);
    const words = String(answer.props.children);
    expect(words).toMatch(/not every Buddy is verified/);
    expect(words).toMatch(/profile says Verified or Unverified/); // the words of buddy/[id].tsx
    expect(words).toMatch(/our team has marked/); // an administrator's switch, that asks for no proof
    // Two marks with a check can stand beside a name: the team's, and the shield of the identity provider (VerifiedBadge.tsx).
    expect(words).not.toMatch(/check mark/);
    expect(words).not.toMatch(/background|screening|video|6 months|six months|[—–]/i);
    expect(words.split(/\.(?:\s|$)/).filter(Boolean).length).toBeLessThanOrEqual(3);
  });

  it('is not contradicted by the profile it points to', () => {
    expect(source('app/(rent-a-buddy)/buddy/[id].tsx')).toContain("{buddy.verified ? 'Verified' : 'Unverified'}");
  });

  it('says of the Trust Score what goes into it (lib/trustScore.ts on the server), and that it is no check of an ID', async () => {
    await render(<SafetyPanel />);
    fireEvent.press(screen.getByText('What is the Trust Score?'));
    const words = String((await screen.findByText(/sums up how somebody behaves/)).props.children);
    expect(words).toMatch(/does not say that their ID was checked/);
    expect(words).not.toMatch(/verified identity|response time/i);
  });

  it('says of the meeting place what the server does: a private one is turned down, and nobody approves places beforehand', async () => {
    await render(<SafetyPanel />);
    fireEvent.press(screen.getByText('Are meetups always in public?'));
    expect(await screen.findByText(/has to start in a public place\..*private home or a private room.*turned down/)).toBeTruthy();
    expect(BUDDY_PAGES.filter((path) => /pre-approved/i.test(source(path)))).toEqual([]);
  });
});

describe('the Trust Score on the Buddy pages', () => {
  it('is the one of the server: no page works one out from the mark, the stars and the reviews', () => {
    expect(source('app/(rent-a-buddy)/buddy/[id].tsx')).toContain('const trust = buddy.trustScore ?? null;');
    expect(BUDDY_PAGES.filter((path) => /trust\w* (?:=|\?\?) [^;\n]*Math\.min/i.test(source(path)))).toEqual([]);
  });

  it("is not promised for a traveller, because no page shows a Buddy the traveller's score", async () => {
    expect(await openWith(request())).not.toMatch(/Trust Score/);
    expect(BUDDY_PAGES.filter((path) => /every traveller has a Trust Score|Trust Scores are visible|Trust Score visible/i.test(source(path)))).toEqual([]);
  });
});

const ROOT = join(__dirname, '../../..');
/** A file without its comments. */
function source(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}
function filesOf(folder: string): string[] {
  return readdirSync(join(ROOT, folder)).flatMap((name) => {
    const path = `${folder}/${name}`;
    if (name === '__tests__') return [];
    return statSync(join(ROOT, path)).isDirectory() ? filesOf(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}
/** Whether this code takes a share or a fee of a price: a price times or by a part of one, on either side. Cents (100) and hours are none. */
function ownFee(code: string): boolean {
  const PRICE = String.raw`\w*(?:total|price|gross|amount|usd|minor)\w*(?:\s*\?\?\s*\d+)?\s*\)*`;
  const PART = String.raw`(?:0?\.\d|1(?:00)?\s*-|(?!100\b)\d+\s*\/|\w*(?:share|fee|commission|percent|pct|bps)\w*)`;
  return [
    `${PRICE}\\s*\\*\\s*\\(*\\s*${PART}`,
    `(?:\\b0?\\.\\d+|\\b1(?:00)?\\s*-\\s*[\\w.]+\\s*\\)|(?:share|fee|commission|percent|pct|bps)\\w*\\)?)\\s*\\*\\s*\\(*\\s*[\\w.?!]*${PRICE}`,
    `${PRICE}\\s*\\/\\s*(?!100\\b|10\\s*\\*\\*)\\d`,
  ].some((pattern) => new RegExp(pattern, 'i').test(code));
}
const BUDDY_PAGES = ['app/(rent-a-buddy)', 'src/components/rentBuddy', 'src/components/rentabuddy', 'src/components/buddyWork'].flatMap(filesOf);

describe('what the page of the meeting point promises', () => {
  it('says that the rounded point is on the map too, and not that it only serves distances', () => {
    const page = source('app/(rent-a-buddy)/buddy-dashboard/meetup-pin.tsx').replace(/\s+/g, ' ');
    expect(page).toContain("It's rounded to about 100 m. That rounded point is what others see on the map, and what distances in the app are measured from. Travelers never see the exact point.");
  });
});

describe('the same two things in other words', () => {
  it('no Buddy page says of all Buddies that they are verified or checked', () => {
    const CLAIMS = /background (check|screening)|video call|\bvetted\b|\bscreened\b|\bhand-?picked\b|trusted local|(all|every|each) Budd(y|ies)[^.'"]{0,40}\b(is|are|gets?|receives?|meets?|completes?|passe[sd]?) (?!not)[^.'"]{0,40}(verif|check|standard|screen)|Approved Buddies receive|(a|as a|show|No) verified (local )?Budd(y|ies)\b/i;
    const found = BUDDY_PAGES.flatMap((path) => source(path).split('\n').filter((line) => CLAIMS.test(line) && !/not every Buddy is verified/.test(line)).map((line) => `${path}: ${line.trim().slice(0, 120)}`));
    expect(found).toEqual([]);
  });

  it('no Buddy page works out a share or a fee of a price by itself', () => {
    const files = [...BUDDY_PAGES, ...filesOf('src/services').filter((path) => /buddy/i.test(path)), ...filesOf('src/lib').filter((path) => /buddy|rab/i.test(path))];
    // Est. this week on the earnings page is a quarter of the server's own sum for the month: a mean, and no fee.
    const code = (path: string) => source(path).replace('(earnings?.thisMonthUsd ?? 0) / 4', '');
    expect(files.filter((path) => ownFee(code(path)))).toEqual([]);
  });

  it.each([
    'booking.totalUsd * 0.9', 'booking.totalUsd*.9', 'booking.totalUsd * (1 - fee)', '0.9 * booking.totalUsd', '(1 - fee) * booking.totalUsd',
    'booking.totalUsd * 90 / 100', 'booking.totalUsd * (90 / 100)', 'booking.totalUsd - booking.totalUsd / 10', 'booking.totalUsd * SHARE', 'price * feeRate',
    'booking.totalUsd * (100 - pct) / 100', 'commission * booking.totalUsd', '(b.totalMinor ?? 0) * 0.9', 'Math.floor(b.totalMinor * bps / 10000)', 'Number(b.totalUsd) * 0.9',
  ])('and would be noticed in this spelling: %s', (code) => expect(ownFee(code)).toBe(true));

  it.each([
    '(o.totalMinor / 100).toFixed(2)', 'Math.round(b.totalUsd * 100)', 'Math.round((price ?? 0) * 100) - Math.round((deposit ?? 0) * 100)', 'hourlyRate * durationH', 'Number(params.marketPrice)/100', '(minor / 10 ** digits).toFixed(digits)',
  ])('while cents and hours are no fee: %s', (code) => expect(ownFee(code)).toBe(false));
});
