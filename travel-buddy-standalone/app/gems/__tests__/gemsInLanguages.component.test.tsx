/**
 * The hidden gem pages in the languages of the app: a gem with its check-in and its report, and the form that adds one.
 * They speak the reader's language all the way, and the server gets the same words whatever that language is.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), dismissTo: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'gem-1' }),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    ...jest.requireActual('react-native-safe-area-context'),
    SafeAreaView: ({ children }: any) => <View>{children}</View>,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
// NOTE: intentionally exhaustive — requireActual pulls native-module internals that are not safe under jest.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  ...jest.requireActual('../../../src/hooks/useNavBarCollapse'),
  useNavBarScrollHandler: () => () => {},
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, loading: false }),
}));
jest.mock('../../../src/services/hiddenGems', () => ({
  ...jest.requireActual('../../../src/services/hiddenGems'),
  getGem: jest.fn(),
  verifyGemVisit: jest.fn(),
  reportGem: jest.fn(),
  submitGem: jest.fn(),
}));
// NOTE: intentionally exhaustive — the page reads one function of it, and the real one asks the device.
jest.mock('../../../src/services/location', () => ({ getCurrentGps: async () => ({ granted: true, lat: 20.2, lng: 105.9 }) }));
// NOTE: intentionally exhaustive stubs — sheets and previews of other areas, with native code or requests of their own.
jest.mock('../../../src/components/RouteBuilderSheet', () => ({ RouteBuilderSheet: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/ReviewsSection', () => ({ ReviewsSection: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/discovery/GemMapPreview', () => ({ GemMapPreview: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/place/PlaceInfoSection', () => ({ PlaceInfoSection: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/SaveButton', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive stub, for the same reason.
jest.mock('../../../src/components/location/GpsLocationCapture', () => ({ GpsLocationCapture: () => null }));
// NOTE: intentionally exhaustive stub — services/inputAssistance.ts reaches the Supabase-backed token helper at load.
jest.mock('../../../src/platform/input-assistance/services/inputAssistance.ts', () => ({
  requestSuggestions: jest.fn(async () => ({ ok: true, requestId: 'r', policyVersion: 'input-2026-08', suggestions: [] })),
  requestMapSearchPage: jest.fn(),
  SUGGEST_TIMEOUT_MS: 5000,
}));

const GEM = {
  id: 'gem-1', name: 'Hang Múa', category: 'nature', neighborhood: 'Hoa Lư', city: 'Ninh Bình', country: 'Vietnam',
  coordsPrecision: 'exact', lat: 20.22, lng: 105.93, sensitivityLevel: 'public', verificationLevel: 'unverified',
  vibeTags: ['sunrise'], saveCount: 5, description: null, priceRange: 'free', bestTimeToGo: null, layoverSafe: true,
  minimumLayoverMinutes: 90, safetyNotes: null, localEtiquette: null,
};
const GUIDE = { guideLevel: 2, contributionCount: 2, cityExpertise: ['Huế', 'Hội An'], bio: null };

const ON_THE_PAGE = {
  en: ['Nature', 'Hoa Lư, Ninh Bình, Vietnam', 'Unverified', 'Free', '1 h 30 min or more', '#sunrise', '2 contributions · Huế, Hội An'],
  vi: ['Thiên nhiên', 'Hoa Lư, Ninh Bình, Việt Nam', 'Chưa xác minh', 'Miễn phí', 'Từ 1 giờ 30 phút', '#sunrise', '2 đóng góp · Huế, Hội An'],
  ar: ['الطبيعة', 'Hoa Lư, Ninh Bình, فيتنام', 'غير موثّقة', 'مجاني', 'ساعة واحدة و30 دقيقة فأكثر', '#sunrise', 'مساهمتان · Huế، Hội An'],
};
const VISITED = {
  en: 'You were 50 m away. This gem has been upgraded to Community Verified! 🎉',
  vi: 'Bạn ở cách đó 50 m. Viên ngọc ẩn này đã được nâng lên mức “Cộng đồng đã xác minh”! 🎉',
  ar: 'كنت على بُعد 50 م. تمت ترقية هذه الجوهرة الخفية إلى «موثّقة من المجتمع»! 🎉',
};
// What people type in their language, on their keyboard.
const TYPED = {
  en: { country: 'Japan', tags: 'quiet, sunrise', minutes: '90' },
  vi: { country: 'Nhật Bản', tags: 'quiet, sunrise', minutes: '90' },
  ar: { country: 'اليابان', tags: 'quiet، sunrise', minutes: '٩٠' },
};
const REVIEW = {
  en: ['Adventure', 'Kyoto, Japan', 'Free', 'Yes, from 1 h 30 min', 'Approximate'],
  vi: ['Phiêu lưu', 'Kyoto, Nhật Bản', 'Miễn phí', 'Có, từ 1 giờ 30 phút', 'Gần đúng'],
  ar: ['مغامرة', 'Kyoto, اليابان', 'مجاني', 'نعم، ساعة واحدة و30 دقيقة على الأقل', 'تقريبي'],
};

jest.setTimeout(30000);
describe.each(['en', 'vi', 'ar'] as const)('hidden gems in %s', (locale) => {
  const app = inLanguage(locale, () => {
    const { INPUT_CONTEXTS } = require('../../../src/platform/input-assistance/types/inputContext.ts') as typeof import('../../../src/platform/input-assistance/types/inputContext.ts');
    const { _seedPolicyForTests } = require('../../../src/platform/input-assistance/services/policyStore.ts') as typeof import('../../../src/platform/input-assistance/services/policyStore.ts');
    _seedPolicyForTests(INPUT_CONTEXTS, { hidden_gem_name: { debounceMs: 0 } });
    return {
      Detail: (require('../[id].tsx') as typeof import('../[id].tsx')).default,
      Submit: (require('../submit.tsx') as typeof import('../submit.tsx')).default,
      service: require('../../../src/services/hiddenGems') as jest.Mocked<typeof import('../../../src/services/hiddenGems')>,
      assist: (require('../../../src/platform/input-assistance/services/inputAssistance.ts') as { requestSuggestions: jest.Mock }).requestSuggestions,
      alert: jest.spyOn((require('react-native') as typeof import('react-native')).Alert, 'alert').mockImplementation(() => {}),
      ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
    };
  });
  const read = (text: string) => app().screen.getAllByText(text, { normalizer: app().withoutMarks });
  const press = async (text: string) => { const { act, fireEvent } = app(); await act(async () => { fireEvent.press(read(text).at(-1)!); }); };
  const type = async (hint: string, text: string) => {
    const { act, fireEvent, screen } = app();
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText(hint), text); });
  };
  const noEnglish = () => { if (locale !== 'en') expect(app().englishOnScreen('gems')).toEqual([]); };

  it('shows a gem, and sends the visit and the report', async () => {
    const { Detail, service, render, screen, waitFor, tr } = app();
    service.getGem.mockResolvedValue({ gem: GEM, savedByMe: false, guideProfile: GUIDE } as never);
    service.verifyGemVisit.mockResolvedValue({ withinRange: true, isSuspicious: false, distanceM: 50, verificationUpgraded: true } as never);
    service.reportGem.mockResolvedValue(undefined as never);
    await render(<Detail />);
    await waitFor(() => expect(screen.getByText('Hang Múa')).toBeTruthy());
    for (const text of ON_THE_PAGE[locale]) expect(read(text)).toHaveLength(1);
    noEnglish();

    await press(tr('gems.checkIn'));
    noEnglish();
    await press(tr('gems.checkIn'));
    expect(read(VISITED[locale])).toHaveLength(1);
    expect(service.verifyGemVisit).toHaveBeenCalledWith('gem-1', 20.2, 105.9, undefined);
    noEnglish();
    await press(tr('common.done'));

    await press(tr('common.report'));
    noEnglish();
    await press({ en: 'Other', vi: 'Lý do khác', ar: 'سبب آخر' }[locale]);
    await type(tr('gems.additionalNotesOptional'), 'Đường đã đóng');
    await press(tr('gems.submitReport'));
    expect(service.reportGem).toHaveBeenCalledWith('gem-1', 'other', 'Đường đã đóng');
    noEnglish();
  });

  it('adds the same gem in every language', async () => {
    const { Submit, service, assist, alert, render, screen, act, fireEvent, waitFor, tr } = app();
    service.submitGem.mockResolvedValue({ id: 'gem-2' } as never);
    await render(<Submit />);
    noEnglish();
    await type(tr('gems.eGTokyo'), 'Kyoto');
    await type(tr('gems.eGJapan'), TYPED[locale].country);
    await press(tr('common.next'));
    noEnglish();
    await type(tr('gems.whatLocalsCallIt'), 'Moss Steps');
    // The server compares the country with the city, by the name it knows.
    await waitFor(() => expect(assist).toHaveBeenCalledWith(expect.objectContaining({ text: 'Moss Steps', draft: { city: 'Kyoto', country: 'Japan' } }), expect.anything()));
    await press(tr('gems.adventureName'));
    await type(tr('gems.eGChillInstagramHiddenLocalsOnly'), TYPED[locale].tags);
    await press(REVIEW[locale][2]);
    await act(async () => { fireEvent(screen.getByLabelText(tr('gems.goodForAirportLayovers')), 'valueChange', true); });
    await type(tr('gems.minLayoverTimeMinutes'), TYPED[locale].minutes);
    noEnglish();
    await press(tr('common.next'));
    noEnglish();
    await press(tr('common.next'));
    noEnglish();
    await press(REVIEW[locale][4]);
    await press(tr('common.next'));
    for (const text of REVIEW[locale]) expect(read(text)).toHaveLength(1);
    noEnglish();

    await press(tr('gems.submitGem'));
    expect(service.submitGem).toHaveBeenCalledTimes(1);
    expect(service.submitGem.mock.calls[0]![0]).toEqual({
      name: 'Moss Steps', category: 'adventure', city: 'Kyoto', country: 'Japan', vibeTags: ['quiet', 'sunrise'],
      priceRange: 'free', layoverSafe: true, minimumLayoverMinutes: 90, sensitivityLevel: 'approximate',
    });
    expect(alert).toHaveBeenLastCalledWith(tr('gems.gemSubmitted'), tr('gems.thanksSharingGemWillAppearOnceReviewed'), expect.anything());
  });
});
