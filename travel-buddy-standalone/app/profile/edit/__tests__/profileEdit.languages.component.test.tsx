/**
 * The profile pages in Vietnamese and Arabic: choices are read and searched in the reader's words, and what is stored is
 * the same English word or code as before. Every case runs in English too, so that "the same" is seen here.
 */
import React from 'react';
import { inLanguage } from '../../../../src/i18n/testing/inLanguage.ts';

const mockUpdateProfile = jest.fn();
const mockPatchPreferences = jest.fn();
const mockAddPassport = jest.fn();
jest.mock('../../../../src/services/profile', () => ({
  ...jest.requireActual('../../../../src/services/profile'),
  getMyProfile: async () => ({ ok: true, data: { id: 'me', spokenLanguages: ['Thai'], lookingFor: [], travelGroupStyle: [], availabilityTags: [] } }),
  updateMyProfile: (patch: unknown) => mockUpdateProfile(patch),
}));
jest.mock('../../../../src/services/intelligence', () => ({
  ...jest.requireActual('../../../../src/services/intelligence'),
  fetchPreferences: async () => ({ ok: true, data: { explicit: null } }),
  patchPreferences: (patch: unknown) => mockPatchPreferences(patch),
}));
jest.mock('../../../../src/services/entryRequirements', () => ({
  ...jest.requireActual('../../../../src/services/entryRequirements'),
  readMyPassports: async () => ({ ok: true, data: [] }),
  addPassport: (passport: unknown) => mockAddPassport(passport),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true },
  useNavigation: () => ({ addListener: () => () => {} }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const WORDS = {
  en: { save: 'Save changes', activities: 'Activities', streetFood: 'street food', liveMusic: 'live music', midRange: 'Mid-range', lateNight: 'Late night', korean: 'Korean' },
  vi: { save: 'Lưu thay đổi', activities: 'Hoạt động', streetFood: 'Món ăn đường phố', liveMusic: 'Nhạc sống', midRange: 'Tầm trung', lateNight: 'Đêm khuya', korean: 'Tiếng Hàn' },
  ar: { save: 'حفظ التغييرات', activities: 'الأنشطة', streetFood: 'طعام الشارع', liveMusic: 'الموسيقى الحية', midRange: 'متوسط', lateNight: 'آخر الليل', korean: 'الكورية' },
};
/** Typed without the marks of the name, as most people do. */
const COUNTRY = {
  en: { typed: 'viet', code: 'VN', name: 'Vietnam' },
  vi: { typed: 'han quoc', code: 'KR', name: 'Hàn Quốc' },
  ar: { typed: 'الاردن', code: 'JO', name: 'الأردن' },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdateProfile.mockResolvedValue({ ok: true });
  mockPatchPreferences.mockResolvedValue({ ok: true });
  mockAddPassport.mockResolvedValue({ id: 'new' });
});

describe.each(['en', 'vi', 'ar'] as const)('the profile pages in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    TravelProfile: (require('../travel-profile.tsx') as typeof import('../travel-profile.tsx')).default,
    Languages: (require('../languages.tsx') as typeof import('../languages.tsx')).default,
    Passports: (require('../passports.tsx') as typeof import('../passports.tsx')).default,
  }));

  it('stores the same travel profile', async () => {
    const { TravelProfile, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    await render(<TravelProfile />);
    for (const word of [words.midRange, words.activities, words.streetFood, words.liveMusic]) await fireEvent.press(await screen.findByText(word));
    await fireEvent.press(screen.getAllByText(words.lateNight)[0]!);
    if (locale !== 'en') expect(englishOnScreen('profile', 'passport', 'settings')).toEqual([]);
    await fireEvent.press(screen.getByText(words.save));
    await waitFor(() => expect(mockPatchPreferences).toHaveBeenCalled());
    expect(mockUpdateProfile.mock.calls).toEqual([[{ budgetStyle: 'mid-range', lookingFor: ['activities'], availabilityTags: ['Late night'] }]]);
    expect(mockPatchPreferences.mock.calls).toEqual([[{ foodPreferences: ['street food'], nightlifePreferences: ['live music'] }]]);
  });

  it('stores a language by its English name', async () => {
    const { Languages, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    await render(<Languages />);
    await fireEvent.press(await screen.findByText(words.korean));
    if (locale !== 'en') expect(englishOnScreen('profile', 'settings')).toEqual([]);
    await fireEvent.press(screen.getByText(words.save));
    await waitFor(() => expect(mockUpdateProfile).toHaveBeenCalledWith({ spokenLanguages: ['Thai', 'Korean'] }));
  });

  it('finds the country of a passport by the name that is shown, and stores its code', async () => {
    const { Passports, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    const { typed, code, name } = COUNTRY[locale];
    await render(<Passports />);
    await fireEvent.press(await screen.findByTestId('add-passport-btn'));
    await fireEvent.press(screen.getByTestId('country-picker-btn'));
    await fireEvent.changeText(screen.getByTestId('country-search-input'), typed);
    expect(screen.getAllByTestId(/^country-option-/)).toHaveLength(1);
    await fireEvent.press(screen.getByTestId(`country-option-${code}`));
    expect(screen.getByTestId('country-picker-btn').props.accessibilityLabel).toBe(name);
    if (locale !== 'en') expect(englishOnScreen('passport', 'profile', 'settings')).toEqual([]);
    await fireEvent.press(screen.getByTestId('passport-form-save-btn'));
    await waitFor(() => expect(mockAddPassport).toHaveBeenCalledWith(expect.objectContaining({ issuingCountry: code })));
  });
});
