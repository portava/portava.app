/**
 * Compass, the questions the map offers, and "Ask Telegraph" on a trip, in Vietnamese and in Arabic. A question for the
 * assistant is asked in the person's own words; the server and the geocoder read the other two, so what these send is the
 * same as in English.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() }, useLocalSearchParams: () => ({}) }));
const mockHome = jest.fn();
const mockRecommend = jest.fn();
jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'),
  fetchCompassHome: (...args: unknown[]) => mockHome(...args),
  fetchCompassRecommendations: (...args: unknown[]) => mockRecommend(...args),
}));
const mockCommand = jest.fn();
jest.mock('../../../services/intelligence.ts', () => ({
  ...jest.requireActual('../../../services/intelligence.ts'),
  sendConciergeCommand: (...args: unknown[]) => mockCommand(...args),
}));

const HOME = {
  compassEnabled: true, fallback: false, timeOfDay: 'evening', city: 'Hoi An',
  bestNextMove: { id: 'x-1', type: 'suggestion', title: 'Cafe Sao', category: 'street_food', city: 'Hoi An' },
  circleActivity: { people: [{ label: '@mai', handle: 'mai', statusLabel: null, venue: 'Cafe Sao', approximateArea: null }] },
  startingSoon: [{ id: 'ev-2', title: 'Chèo Sup', city: 'Hoi An', startsAt: null, category: 'Food' }], tonightVibe: null,
  weatherWindow: { city: 'Hoi An', date: '2026-07-21', summary: 'Mưa', maxTempC: 31, minTempC: 25, precipMm: 9, headline: 'Mưa' },
};
/** Without the invisible marks that keep a name in its own direction. */
const plain = (text: string) => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '');

const SAYS = {
  vi: {
    greeting: 'Chào buổi tối ở Hoi An', tonight: 'Tối nay', askTonight: 'Tối nay tôi nên làm gì?', move: 'Ẩm thực đường phố · Hoi An', friend: '@mai · Cafe Sao', event: 'Hoi An · Ẩm thực',
    more: 'Hãy cho tôi biết thêm về Cafe Sao.', food: 'Tìm món ăn', missing: 'Còn thiếu gì?', buddy: 'Tìm bạn đồng hành',
  },
  ar: {
    greeting: 'مساء الخير في Hoi An', tonight: 'الليلة', askTonight: 'ماذا أفعل الليلة؟', move: 'طعام الشارع · Hoi An', friend: '@mai · Cafe Sao', event: 'Hoi An · الطعام',
    more: 'أخبرني المزيد عن Cafe Sao.', food: 'البحث عن طعام', missing: 'ما الناقص؟', buddy: 'البحث عن رفيق',
  },
};

beforeEach(() => jest.clearAllMocks());

describe.each(['vi', 'ar'] as const)('Compass in %s', (locale) => {
  const says = SAYS[locale];
  const app = inLanguage(locale, () => ({
    ...require('../CompassHome.tsx') as typeof import('../CompassHome.tsx'),
    ...require('../../map/AskCompassBar.tsx') as typeof import('../../map/AskCompassBar.tsx'),
    ...require('../../ConciergeCommandBar.tsx') as typeof import('../../ConciergeCommandBar.tsx'),
    ...require('../../../services/mapCompassCommands.ts') as typeof import('../../../services/mapCompassCommands.ts'),
  }));

  it('greets, shows what is around and asks in the words of the person', async () => {
    const { CompassHome, render, screen, fireEvent, act, englishOnScreen } = app();
    mockHome.mockResolvedValue({ ok: true, data: HOME });
    const onAsk = jest.fn();
    await render(<CompassHome onAsk={onAsk} />);
    await act(async () => {});
    const shown = (text: string) => screen.getByText(text, { normalizer: plain });
    [says.greeting, says.move, says.friend, says.event].forEach((text) => expect(shown(text)).toBeTruthy());
    expect(englishOnScreen('compass')).toEqual([]);

    await fireEvent.press(screen.getByLabelText(says.tonight));
    await fireEvent.press(shown('Cafe Sao'));
    expect(onAsk.mock.calls).toEqual([[says.askTonight], [says.more]]); // what is sent has no marks
  });

  it('sends Telegraph the command that its server reads', async () => {
    const { ConciergeCommandBar, render, screen, fireEvent, englishOnScreen } = app();
    mockCommand.mockResolvedValue({ ok: false, error: 'Network request failed' });
    await render(<ConciergeCommandBar tripId="trip-1" />);
    expect(englishOnScreen('compass')).toEqual([]);
    await fireEvent.press(screen.getByText(says.food));
    await fireEvent.press(await screen.findByText(says.missing));
    expect(mockCommand.mock.calls.map(([command]) => command)).toEqual(['Find food', "What's missing?"]);
    expect(screen.queryByText('Network request failed')).toBeNull();
    expect(englishOnScreen('compass')).toEqual([]);
  });

  it('asks the map in English for a suggestion and keeps its words on the screen', async () => {
    const { AskCompassBar, flyToCompassQuery, render, screen, fireEvent, act, englishOnScreen } = app();
    mockRecommend.mockResolvedValue({ ok: true, data: { recommendations: [] } });
    const onResults = jest.fn();
    await render(<AskCompassBar onResults={onResults} onClear={() => {}} city="Hoi An" />);
    expect(englishOnScreen('compass')).toEqual([]);
    await fireEvent.press(screen.getByText(says.buddy));
    await act(async () => {});
    expect(mockRecommend).toHaveBeenCalledWith(expect.objectContaining({ q: 'Find a Buddy' }));
    const [, query] = onResults.mock.calls[0] as [unknown, string];
    expect(query).toBe(says.buddy);
    // The map screen hands these words on to find the place.
    const request = jest.fn(async () => ({ ok: true as const, data: { enabled: false as const } }));
    const legacy = jest.fn();
    await flyToCompassQuery(query, { current: null }, legacy, { request });
    expect(request).toHaveBeenCalledWith({ kind: 'go_to', query: 'Find a Buddy' });
    expect(legacy).toHaveBeenCalledWith('Find a Buddy');
  });
});
