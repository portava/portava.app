/**
 * What a Buddy does in other languages: apply, decline a request, offer an add-on. The words change. What the server
 * compares and what others will read stays what it is in English.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — the city is typed here, not looked up.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getMyApplication: jest.fn(), getTrainingChecklist: jest.fn(), getProfileChecklist: jest.fn(), getMyBuddyProfile: jest.fn(), getLaunchStatus: jest.fn(),
  submitApplication: jest.fn(), getDashboardRequests: jest.fn(), declineBooking: jest.fn(), getDashboardAddons: jest.fn(), createAddon: jest.fn(),
}));

const load = () => ({
  Apply: (require('../become/apply') as typeof import('../become/apply')).default,
  Requests: (require('../buddy-dashboard/requests') as typeof import('../buddy-dashboard/requests')).default,
  Addons: (require('../buddy-dashboard/addons') as typeof import('../buddy-dashboard/addons')).default,
  Alert: (require('react-native') as typeof import('react-native')).Alert,
  api: require('../../../src/services/rentABuddy') as jest.Mocked<typeof import('../../../src/services/rentABuddy')>,
  ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
});

const applied = {
  id: 'ap-1', userId: 'u', status: 'rejected', city: 'Hanoi', country: 'Vietnam', categories: ['food'], languages: ['Vietnamese'], motivation: null, displayName: 'Mai',
  bio: 'Tám năm dẫn khách đi ăn ở phố cổ.', hourlyRateUsd: 22.5, availability: [{ day: 'Mon', block: 'Morning\n6am–12pm' }], zones: ['Hồ Gươm'],
};
const request = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't-1', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 3, city: 'Da Nang',
  category: 'nightlife', notes: null, totalUsd: 60, status: 'requested', createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [],
};

/** `city` and `language` are typed; the rest is read on the screen. */
const WORDS = {
  en: {
    city: 'Da Nang', language: 'Korean', country: 'Vietnam', spoken: 'Vietnamese', rate: '22.5', culture: 'Culture & Arts', morning: /^Morning\n6am–12pm$/,
    request: ['NIGHTLIFE', '3 people', '2h', '$54.00'], reason: 'Category not a match', addon: ['Extra Hour', 'Extend the booking by one additional hour'],
  },
  vi: {
    city: 'Đà Nẵng', language: 'tiếng Hàn', country: 'Việt Nam', spoken: 'Tiếng Việt', rate: '22,5', culture: 'Văn hóa & nghệ thuật', morning: /^Buổi sáng\n/,
    request: ['CUỘC SỐNG VỀ ĐÊM', '3 người', '2 giờ', '54,00 US$'], reason: 'Danh mục không phù hợp', addon: ['Thêm một giờ', 'Kéo dài lượt đặt thêm một giờ'],
  },
  ar: {
    city: 'دا نانغ', language: 'الكورية', country: 'فيتنام', spoken: 'الفيتنامية', rate: '22.5', culture: 'الثقافة والفنون', morning: /^الصباح\n/,
    request: ['الحياة الليلية', '3 أشخاص', '2 س', '54.00 US$'], reason: 'الفئة غير مناسبة', addon: ['ساعة إضافية', 'تمديد الحجز ساعة إضافية واحدة'],
  },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('in %s', (locale) => {
  const app = inLanguage(locale, load);
  const words = WORDS[locale];
  /** What a person reads: the marks that keep a name in its direction are not to be seen, and a space is a space. */
  const read = (text: string | RegExp) => app().screen.getByText(text, { normalizer: (shown) => app().withoutMarks(shown).replace(/\u00a0/g, ' ') });
  const noEnglish = () => { if (locale !== 'en') expect(app().englishOnScreen('buddyHost', 'buddy')).toEqual([]); };
  beforeEach(() => { jest.clearAllMocks(); });

  it('applies with names in the own language, and the names the server compares are sent', async () => {
    const { Alert, Apply, api, render, screen, fireEvent, tr } = app();
    api.getMyApplication.mockResolvedValue({ ok: true, data: { application: applied } } as never);
    api.getTrainingChecklist.mockResolvedValue({ ok: true, data: { checklist: [], allComplete: true } } as never);
    api.getProfileChecklist.mockResolvedValue({ ok: false, error: 'not_found', httpStatus: 404 } as never);
    api.getMyBuddyProfile.mockResolvedValue({ ok: true, data: { profile: null } } as never);
    api.getLaunchStatus.mockResolvedValue({ ok: true, data: { status: 'enabled', applicationsOpen: true } } as never);
    api.submitApplication.mockResolvedValue({ ok: true, data: {} } as never);
    const next = async () => { noEnglish(); await fireEvent.press(screen.getByText(tr('common.continue'))); };
    await render(<Apply />);

    // What was sent the last time is there in the words of the language.
    await screen.findByDisplayValue(words.country);
    expect(screen.getByDisplayValue(words.spoken)).toBeTruthy();
    await fireEvent.changeText(screen.getByDisplayValue('Hanoi'), words.city);
    await fireEvent.press(screen.getByText(tr('buddyHost.addAnotherLanguage')));
    await fireEvent.changeText(screen.getAllByPlaceholderText(tr('buddyHost.language'))[1]!, words.language);
    expect(screen.getByRole('button', { name: tr('circle.remove', { name: words.language }) })).toBeTruthy();
    await next();
    await fireEvent.press(read(words.culture));
    await next();
    await next();
    // A rate that is no number is not left out: the person is told, and stays on the step.
    const told = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await fireEvent.changeText(screen.getByDisplayValue(words.rate), '22 USD');
    await next();
    expect(told.mock.calls[0]?.[1]).toBe(tr('common.enterNumberSuchAs', { field: tr('buddyHost.hourlyRateUsd'), example: locale === 'vi' ? '12,50' : '12.50' }));
    await fireEvent.changeText(screen.getByDisplayValue('22 USD'), words.rate);
    await next();
    expect(read(words.morning)).toBeTruthy();
    await next();
    await next();
    await fireEvent.press(screen.getByText(tr('buddyHost.iAgreeNonDatingNonAdultService')));
    await fireEvent.press(screen.getByText(tr('buddyHost.iAgreeSafetyCommunityGuidelines')));
    noEnglish();
    await fireEvent.press(screen.getByText(tr('buddyHost.submitApplication')));

    await screen.findByText(tr('buddyHost.applicationSubmitted'));
    expect(api.getLaunchStatus.mock.calls).toEqual([['Da Nang']]);
    expect(api.submitApplication.mock.calls).toEqual([[{
      city: 'Da Nang', country: 'Vietnam', categories: ['food', 'culture'], languages: ['Vietnamese', 'Korean'], motivation: undefined, displayName: 'Mai', bio: applied.bio,
      hourlyRateUsd: 22.5, availability: applied.availability, zones: ['Hồ Gươm'], photos: undefined,
    }]]);
  });

  it('declines a request with the reason in English', async () => {
    const { Requests, api, render, screen, fireEvent, tr } = app();
    api.getDashboardRequests.mockResolvedValue({ ok: true, data: { requests: [request] } } as never);
    api.declineBooking.mockResolvedValue({ ok: true, data: { ok: true } } as never);
    await render(<Requests />);
    await screen.findByText(tr('common.decline'));
    for (const text of words.request) expect(read(text)).toBeTruthy();
    noEnglish();
    await fireEvent.press(screen.getByText(tr('common.decline')));
    await fireEvent.press(read(words.reason));
    noEnglish();
    await fireEvent.press(screen.getByText(tr('buddyHost.declineRequest')));
    expect(api.declineBooking.mock.calls).toEqual([['bk-1', 'Category not a match']]);
  });

  it('saves a ready-made add-on in English and shows it in the language', async () => {
    const { Addons, api, render, screen, fireEvent, tr } = app();
    const extraHour = { title: 'Extra Hour', description: 'Extend the booking by one additional hour', priceUsd: 25 };
    api.getDashboardAddons.mockResolvedValue({ ok: true, data: { addons: [] } } as never);
    api.createAddon.mockResolvedValue({ ok: true, data: { addon: { ...extraHour, id: 'ad-1', isActive: true } } } as never);
    await render(<Addons />);
    await fireEvent.press(await screen.findByText(tr('buddyHost.addFirstAddOn')));
    await fireEvent.press(read(words.addon[0]));
    for (const text of words.addon) expect(screen.getByDisplayValue(text)).toBeTruthy();
    noEnglish();
    await fireEvent.press(screen.getByText(tr('buddyHost.saveAddOn')));
    expect(api.createAddon.mock.calls).toEqual([[extraHour]]);
    await screen.findByText(words.addon[1]);
    expect(read(words.addon[0])).toBeTruthy();
    noEnglish();
  });
});
