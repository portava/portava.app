/**
 * Starting a layover in each language, with the real service: whatever the choices are called, the server gets the same
 * request, and the dashboard gets the same word about the bag answer in its address.
 */
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const mockPush = jest.fn();
let mockTimes: string[] = [];
// NOTE: intentional stub — the sheet only needs `push`.
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }) }));
// NOTE: intentional stub — requireActual pulls native-module internals.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }), SafeAreaProvider: ({ children }: any) => children }));
// NOTE: intentionally exhaustive — the real client needs SecureStore.
jest.mock('../../../lib/supabase.ts', () => ({ supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: null } })) } }, isSupabaseConfigured: true }));
// NOTE: intentionally exhaustive — it imports the client replaced above.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: jest.fn(async () => 'test-token') }));
// NOTE: intentional stubs — a button per picker that sets a fixed value; the pickers have tests of their own.
jest.mock('../../selectors/GlobalCalendarPicker.tsx', () => {
  const { Pressable } = require('react-native');
  return { GlobalCalendarPicker: ({ visible, onConfirm }: any) => (visible ? <Pressable testID="calendar" onPress={() => onConfirm('2026-10-04')} /> : null) };
});
jest.mock('../../selectors/GlobalTimePicker.tsx', () => {
  const { Pressable } = require('react-native');
  return { GlobalTimePicker: ({ visible, onChange, onClose }: any) => (visible ? <Pressable testID="clock" onPress={() => { onChange(mockTimes.shift()); onClose(); }} /> : null) };
});

const TPE = {
  id: 'ap-tpe', iataCode: 'TPE', name: 'Taoyuan', city: 'Taoyuan', country: 'Taiwan', countryCode: 'TW', timezone: 'Asia/Taipei',
  lat: 25.08, lng: 121.23, domesticBufferMin: 60, internationalBufferMin: 120, verified: true,
};
const WORDS = {
  en: { search: 'Airport, city or IATA code (TPE, Tokyo…)', date: 'Date', time: 'Time', place: 'Taoyuan, Taiwan', ground: '6h on the ground', lounge: 'I have lounge access', comfort: 'Adventurous', food: '🍜 Food', start: 'Start layover' },
  vi: { search: 'Sân bay, thành phố hoặc mã IATA (TPE, Tokyo…)', date: 'Ngày', time: 'Giờ', place: 'Taoyuan, Đài Loan', ground: '6 giờ trên mặt đất', lounge: 'Tôi được vào phòng chờ', comfort: 'Phiêu lưu', food: '🍜 Ẩm thực', start: 'Bắt đầu quá cảnh' },
  ar: { search: 'المطار أو المدينة أو رمز IATA (مثل TPE أو طوكيو…)', date: 'التاريخ', time: 'الوقت', place: 'Taoyuan, تايوان', ground: '6 س على الأرض', lounge: 'يمكنني دخول صالات المطار', comfort: 'مغامر', food: '🍜 طعام', start: 'بدء الترانزيت' },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('starting a layover in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../LayoverModeSheet.tsx') as typeof import('../LayoverModeSheet.tsx'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));
  const words = WORDS[locale];
  afterEach(() => { jest.restoreAllMocks(); });

  it('sends the same request as in English and shows no English', async () => {
    const { LayoverModeSheet, render, screen, fireEvent, waitFor, englishOnScreen, withoutMarks } = app();
    const asRead = { normalizer: withoutMarks };
    let created: unknown;
    mockPush.mockClear(); mockTimes = ['10:00', '16:00'];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const search = String(input).includes('/api/airport/search?q=TPE');
      if (init?.method === 'POST') created = JSON.parse(String(init.body));
      const body = search ? { airports: [TPE], featureEnabled: true }
        : { session: { id: 'sess-9' }, constraints: { stored: 'not_stored', reason: 'write_failed', message: '…', retryable: true } };
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    });
    await render(<LayoverModeSheet visible onClose={() => {}} />);

    await fireEvent.changeText(screen.getByPlaceholderText(words.search), 'TPE');
    await waitFor(() => expect(screen.getByText(words.place, asRead)).toBeTruthy());
    await fireEvent.press(screen.getByText('Taoyuan'));
    await fireEvent.press(screen.getAllByText(words.date)[0]);
    await fireEvent.press(screen.getByTestId('calendar'));
    await fireEvent.press(screen.getAllByText(words.time)[0]);
    await fireEvent.press(screen.getByTestId('clock'));
    await fireEvent.press(screen.getAllByText(words.time)[0]);
    await fireEvent.press(screen.getByTestId('clock'));
    expect(screen.getByText(words.ground, asRead)).toBeTruthy();

    await fireEvent(screen.getByRole('switch', { name: words.lounge }), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('layover-start-baggage-COLLECT_RECHECK'));
    await fireEvent.press(screen.getByText(words.comfort));
    await fireEvent.press(screen.getByText(words.food));
    if (locale !== 'en') expect(englishOnScreen('layover')).toEqual([]);

    await fireEvent.press(screen.getByText(words.start));
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    expect(created).toEqual({
      arrivalLocal: '2026-10-04T10:00', departureLocal: '2026-10-04T16:00', flightType: 'international', immigrationRequired: false,
      baggageMode: 'COLLECT_RECHECK', checkedBags: true, loungeAccess: true, wantsToLeave: true, comfortLevel: 'adventurous', vibeChips: ['food'],
      tripId: null, airportId: 'ap-tpe', iata: 'TPE',
    });
    expect(mockPush).toHaveBeenCalledWith('/layover/sess-9?constraints=not_stored');
  });
});
