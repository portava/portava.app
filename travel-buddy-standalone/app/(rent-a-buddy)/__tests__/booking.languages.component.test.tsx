/** Booking a Buddy and joining the waitlist in other languages: the words change, what is sent does not. */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';
import { shownText } from '../../../src/i18n/testing/shownText.ts';

const mockParams: { of: Record<string, string> } = { of: {} };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams.of,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true, default: jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), useBottomInset: () => 100,
}));
// NOTE: intentional stub — the real pickers are full modals; this one confirms one fixed day.
jest.mock('../../../src/components/selectors/GlobalCalendarPicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalCalendarPicker'),
  GlobalCalendarPicker: ({ visible, onConfirm }: { visible: boolean; onConfirm: (v: string) => void }) => {
    const { createElement } = require('react'), { Pressable } = require('react-native');
    return visible ? createElement(Pressable, { testID: 'pick-date', onPress: () => onConfirm('2099-06-01') }) : null;
  },
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBuddyProfile: jest.fn(), getBuddyBlockedDates: jest.fn(), createBooking: jest.fn(), findSentBooking: jest.fn(), joinWaitlist: jest.fn(),
}));

const load = () => ({
  Checkout: (require('../checkout') as typeof import('../checkout')).default,
  Waitlist: (require('../waitlist') as typeof import('../waitlist')).default,
  api: require('../../../src/services/rentABuddy') as jest.Mocked<typeof import('../../../src/services/rentABuddy')>,
  storage: (require('@react-native-async-storage/async-storage') as typeof import('@react-native-async-storage/async-storage')).default,
  Alert: (require('react-native') as typeof import('react-native')).Alert,
  ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
});
const buddy = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Mai', city: 'Da Nang', country: 'Vietnam', categories: ['city', 'nightlife'], languages: ['English'], verified: true,
  averageRating: 4.8, reviewCount: 18, hourlyRateUsd: 22.5, status: 'active',
};
const lost = { ok: false, error: 'Network request failed', transportFailed: true } as const;

/** A few words of each screen, as a person of the language should read them. */
const WORDS = {
  en: { screen: ['Book a Buddy', 'Da Nang, Vietnam', '2 persons', 'Main train / central station entrance', 'USD 45.00 for your group'], earlier: 'Airport arrivals hall', sent: 'Your booking request was sent. You do not need to send it again.', alert: 'No reply yet', queue: "You're in the queue for Da Nang — Nightlife Guide." },
  vi: { screen: ['Đặt bạn đồng hành', 'Da Nang, Việt Nam', '2 người', 'Lối vào chính của ga tàu / ga trung tâm', '45,00 USD cho nhóm của bạn'], earlier: 'Sảnh đến của sân bay', sent: 'Đã gửi yêu cầu đặt của bạn. Bạn không cần gửi lại.', alert: 'Chưa có phản hồi', queue: 'Bạn đang trong hàng chờ ở Da Nang — Hướng dẫn giải trí về đêm.' },
  ar: { screen: ['حجز رفيق', 'Da Nang, فيتنام', 'شخصان', 'مدخل محطة القطار الرئيسية / المركزية', '45.00 USD لمجموعتك'], earlier: 'صالة الوصول في المطار', sent: 'تم إرسال طلب الحجز. لا حاجة إلى إرساله مرة أخرى.', alert: 'لم يصل رد بعد', queue: 'اسمك في قائمة الانتظار في Da Nang — دليل الحياة الليلية.' },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('in %s', (locale) => {
  const app = inLanguage(locale, load);
  /** The lines as a person reads them: the marks that keep a name in its direction are not to be seen. */
  const lines = () => app().screen.getAllByText(/\S/).map((element) => ({ element, text: app().withoutMarks(shownText(element)) }));
  const read = () => lines().map(({ text }) => text);
  const pressLine = (text: string) => app().fireEvent.press(lines().find((line) => line.text === text)!.element);

  beforeEach(async () => {
    const { api, storage, Alert } = app();
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await storage.setItem('rab_safety_tutorial_shown', '1');
    api.getBuddyProfile.mockResolvedValue({ ok: true, data: { buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false } } as never);
    api.getBuddyBlockedDates.mockResolvedValue({ ok: true, data: { blocked: [] } } as never);
  });

  it('books the same visit as in English, and says what became of a request without a reply', async () => {
    const { Checkout, Alert, api, tr, render, screen, within, fireEvent, waitFor, englishOnScreen } = app();
    mockParams.of = { buddyId: buddy.id, publicPlace: 'Airport arrivals hall' };
    api.createBooking.mockResolvedValue(lost as never);
    api.findSentBooking.mockResolvedValue('bk-9' as never);
    await render(<Checkout />);
    await fireEvent.press(await screen.findByText(tr('buddyBooking.selectDate')));
    await fireEvent.press(screen.getByTestId('pick-date'));
    expect(screen.getByDisplayValue(WORDS[locale].earlier)).toBeTruthy();
    await fireEvent.press(screen.getByText(tr('buddyBooking.nightlifeGuide')));
    await fireEvent.press(screen.getByText('+'));
    await pressLine(WORDS[locale].screen[3]);
    await fireEvent.press(screen.getByText(tr('buddyBooking.iConfirmBookingCulturalSocialPractical')));
    expect(read()).toEqual(expect.arrayContaining([...WORDS[locale].screen]));
    expect(within(screen.getByRole('button', { name: tr('common.back') })).getByTestId(locale === 'ar' ? 'icon-ArrowRight' : 'icon-ArrowLeft')).toBeTruthy(); // back is where one came from
    if (locale !== 'en') expect(englishOnScreen('buddyBooking')).toEqual([]);

    await fireEvent.press(screen.getByTestId('checkout-confirm-btn'));
    await waitFor(() => expect(read()).toContain(WORDS[locale].sent));
    expect(api.createBooking.mock.calls).toEqual([[{
      buddyId: 'buddy-77', bookingDate: '2099-06-01', durationH: 2, groupSize: 2, reviewedTotalMinor: 4500, city: 'Da Nang', countryCode: 'Vietnam',
      meetupLocation: 'Main train / central station entrance', category: 'nightlife', acceptSafety: false, safeReturnEnabled: true,
    }]]);
    expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual([WORDS[locale].alert]);
    if (locale !== 'en') expect(englishOnScreen('buddyBooking')).toEqual([]);
  });

  it('puts the person on the waitlist with the budget they chose', async () => {
    const { Waitlist, api, tr, formatUsd, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    mockParams.of = { city: 'Da Nang' };
    api.joinWaitlist.mockResolvedValue({ ok: true, data: { ok: true } });
    await render(<Waitlist />);
    if (locale !== 'en') expect(englishOnScreen('buddyBooking')).toEqual([]);
    await fireEvent.press(screen.getByText(tr('buddyBooking.nightlifeGuide')));
    await fireEvent.press(screen.getByText(tr('buddyBooking.fromToPerHour', { from: formatUsd(20), to: formatUsd(40) })));
    await fireEvent.press(screen.getByText(tr('buddyBooking.notifyMeWhenBuddyMatched')));
    await waitFor(() => expect(read()).toContain(WORDS[locale].queue));
    expect(api.joinWaitlist.mock.calls).toEqual([['Da Nang', 'nightlife', undefined, { budgetUsd: 40 }]]);
    if (locale !== 'en') expect(englishOnScreen('buddyBooking')).toEqual([]);
  });
});
