/**
 * The page of my stamps in the languages of the app: the kinds to choose from, one stamp and who may see it. The words
 * are the reader's, and the server gets the same visibility whatever the language is.
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

// NOTE: intentional stub — Modal's native animation corrupts the act() depth under jest-expo; everything else is real.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop !== 'Modal') return Reflect.get(target, prop, receiver);
      const R = require('react') as typeof import('react');
      return ({ children, visible }: { children: React.ReactNode; visible?: boolean }) => (visible ? R.createElement(target.View, null, children) : null);
    },
  });
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the page reads two things of it, and the real one is a native animation.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller: () => null,
  navBarProgress: { value: 0 },
}));
jest.mock('../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'u1', isCurrent: () => true, invalidate: () => {} }),
}));
jest.mock('../../src/services/passportStamps', () => ({
  ...jest.requireActual('../../src/services/passportStamps'),
  getMyPassportStamps: jest.fn(),
  updateStampVisibility: jest.fn(),
}));

// The name and the description come from the server, which has them in the reader's language already.
const stamp = (id: string, more: object) => ({
  id, stampDefinitionId: null, definition: null, stampType: 'city', country: 'Vietnam', city: null, neighborhood: null,
  titleOverride: null, placeId: null, planId: null, tripId: null, sourceType: 'event', verificationLevel: 'gps',
  visibility: 'public', displayOnPassport: true, isRevoked: false, earnedAt: '2026-03-08T05:00:00Z', createdAt: '2026-03-08T05:00:00Z', ...more,
});
const STAMPS = [
  stamp('s1', { city: 'Hội An', definition: { slug: 'hoi_an', name: 'Hội An', rarity: 'legendary', stampType: 'city', category: 'location', description: null } }),
  stamp('s2', { stampType: 'hidden_gem', city: 'Huế', sourceType: 'hidden_gem_visit' }),
];
const WORDS = {
  en: { city: 'Cities', gem: 'Gems', shown: ['Vietnam · 2026', 'LEGENDARY', 'Hội An, Vietnam', 'Attended an event', 'March 8, 2026'], friends: 'Friends', visit: 'hidden gem visit' },
  vi: { city: 'Thành phố', gem: 'Viên ngọc ẩn', shown: ['Việt Nam · 2026', 'HUYỀN THOẠI', 'Hội An, Việt Nam', 'Tham dự một sự kiện', '8 tháng 3, 2026'], friends: 'Bạn bè', visit: 'ghé thăm một viên ngọc ẩn' },
  ar: { city: 'المدن', gem: 'الجواهر الخفية', shown: ['فيتنام · 2026', 'أسطوري', 'Hội An, فيتنام', 'حضور فعالية', '8 مارس 2026'], friends: 'الأصدقاء', visit: 'زيارة جوهرة خفية' },
};

describe.each(['en', 'vi', 'ar'] as const)('my stamps in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../../src/services/passportStamps') as { getMyPassportStamps: jest.Mock; updateStampVisibility: jest.Mock },
    Page: (require('../stamps.tsx') as typeof import('../stamps.tsx')).default,
  }));
  const words = WORDS[locale];

  it('names a stamp in the reader’s words and sends the same visibility', async () => {
    const { Page, render, screen, fireEvent, waitFor, englishOnScreen, getMyPassportStamps, updateStampVisibility } = app();
    getMyPassportStamps.mockResolvedValue({ ok: true, data: STAMPS });
    updateStampVisibility.mockResolvedValue({ ok: true });
    await render(<Page />);
    await waitFor(() => expect(screen.getAllByText('Hội An').length).toBeGreaterThan(0));

    // Each kind shows its own stamps only: they are chosen by the stored kind, not by the word on the button.
    await fireEvent.press(screen.getByText(words.gem));
    expect(screen.queryByText('Hội An')).toBeNull();
    await fireEvent.press(screen.getByLabelText(/Huế/));
    expect(screen.getByText(words.visit)).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('stamps')).toEqual([]);
    await fireEvent.press(screen.getByText(words.city));

    await fireEvent.press(screen.getByLabelText(/Hội An/));
    for (const text of words.shown) expect(screen.getByText(text)).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('stamps')).toEqual([]);

    await fireEvent.press(screen.getByText(words.friends));
    await waitFor(() => expect(updateStampVisibility).toHaveBeenCalledWith('s1', 'friends_only', expect.anything()));
  });
});
