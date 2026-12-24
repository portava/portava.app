/**
 * My World in Vietnamese and Arabic: countries carry their names in that language and every number its word in the
 * right form ("مدينتان", not "2 cities"), while the page of a country is still opened by the name the server knows.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import type { PassportMapPayload } from '../../../services/passportStamps.ts';

// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional stub — the network behind the screen; the world is handed to it.
jest.mock('../../../services/passportStamps.ts', () => ({ getPassportMap: jest.fn(async () => ({ ok: false })) }));

const trip = (tripId: string, title: string, stampCount: number) =>
  ({ tripId, title, startDate: '2026-08-28', endDate: '2026-08-30', stampCount, places: [], memories: [] });
const PAYLOAD = {
  countries: ['France', 'Vietnam'],
  cities: ['Đà Nẵng', 'Huế', 'Paris'],
  markers: [
    { country: 'Vietnam', city: 'Huế', neighborhood: null, stampCount: 2, verificationLevel: 'gps', displayLabel: 'Huế, Vietnam' },
    { country: 'Vietnam', city: 'Đà Nẵng', neighborhood: null, stampCount: 11, verificationLevel: 'gps', displayLabel: 'Đà Nẵng, Vietnam', trips: [trip('t1', 'Miền Trung', 11)] },
    { country: 'France', city: 'Paris', neighborhood: null, stampCount: 1, verificationLevel: 'unverified', displayLabel: 'Paris, France', trips: [trip('t2', 'Nghỉ hè', 1)] },
  ],
} as unknown as PassportMapPayload;

const WORDS = {
  vi: { vietnam: 'Việt Nam', france: 'Pháp', summary: '2 thành phố · 1 chuyến đi · 13 con dấu', card: 'Việt Nam — 2 thành phố, 13 con dấu', city: 'Paris, Pháp — 1 con dấu' },
  ar: { vietnam: 'فيتنام', france: 'فرنسا', summary: 'مدينتان · رحلة واحدة · 13 ختمًا', card: 'فيتنام — مدينتان، 13 ختمًا', city: 'Paris, فرنسا — ختم واحد' },
};

describe.each(['vi', 'ar'] as const)('My World in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    MyWorldScreen: (require('../MyWorldScreen.tsx') as typeof import('../MyWorldScreen.tsx')).default,
    ...require('../usePassportWorld.ts') as typeof import('../usePassportWorld.ts'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
    ...require('expo-router') as { router: { push: jest.Mock } },
  }));

  it('counts and names in the language of the reader, and opens a country by its stored name', async () => {
    const { MyWorldScreen, buildWorld, withoutMarks, router, render, screen, fireEvent, englishOnScreen } = app();
    await render(<MyWorldScreen worldOverride={buildWorld(PAYLOAD)} />);
    expect(englishOnScreen('map')).toEqual([]);
    expect(screen.getByText(words.france)).toBeTruthy();
    expect(screen.getAllByText(/·.*·/).map((line) => withoutMarks(line.props.children))).toContain(words.summary);
    const spoken = screen.getAllByRole('button').map((button) => withoutMarks(String(button.props.accessibilityLabel ?? '')));
    expect(spoken).toEqual(expect.arrayContaining([words.card, words.city]));

    await fireEvent.press(screen.getByText(words.vietnam));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/passport/country/[country]', params: { country: 'Vietnam' } });
  });
});
