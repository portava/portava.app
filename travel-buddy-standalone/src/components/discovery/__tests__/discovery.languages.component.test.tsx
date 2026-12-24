/**
 * Discovery in Vietnamese and Arabic: the filters and a place in the list, and sharing a place of one's own. What the
 * filters ask for, what is saved and what is submitted has to be the same as in English.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import type { DiscoveryFilters, DiscoveryPlace } from '../../../services/discovery.ts';

// NOTE: intentionally exhaustive — a Modal's animation outlives the test and breaks the next one (TESTING.md Rule 6).
jest.mock('react-native', () => new Proxy(jest.requireActual('react-native'), {
  get(target, name, receiver) {
    if (name !== 'Modal') return Reflect.get(target, name, receiver);
    const React = require('react');
    return ({ children, visible }: { children: React.ReactNode; visible?: boolean }) => (visible ? React.createElement(target.View, null, children) : null);
  },
}));
// NOTE: intentionally exhaustive — these reach the server; they are what the test looks at.
jest.mock('../../../services/discovery.ts', () => ({
  submitCommunityPlace: jest.fn(async () => ({ ok: true })), getDiscoveryPlaces: jest.fn(), getCachedDiscoveryPlaces: jest.fn(() => null),
  getPlaceLiveStatusCached: jest.fn(async () => null),
}));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../../services/collections.ts', () => ({
  checkSaved: jest.fn(async () => ({ saved: false })), saveItem: jest.fn(async () => true), unsaveItem: jest.fn(async () => true),
}));
// NOTE: as above
jest.mock('../../../services/discoveryBookmarks', () => ({ getSavedListIds: jest.fn(async () => new Set(['trip-1', 'trip-2'])) }));
// NOTE: intentionally exhaustive — sheets, pictures and pickers with native modules, none of them opened here.
jest.mock('../../PlanPickerController', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
jest.mock('../TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: () => null }));
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: () => null }));
// NOTE: as above
jest.mock('../../selectors/GlobalPlacePicker', () => ({ POPULAR: [], GlobalPlacePicker: () => null }));
// NOTE: as above
jest.mock('../../location/GpsLocationCapture.tsx', () => ({ GpsLocationCapture: () => null }));
// NOTE: as above
jest.mock('../../ui/MediaSourceSheet.tsx', () => ({ MediaSourceSheet: () => null }));
// NOTE: as above
jest.mock('../../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: ({ fallback }: { fallback?: React.ReactNode }) => fallback ?? null, MediaFallback: ({ label }: { label: string }) => {
  const React = require('react'); const { Text } = require('react-native'); return React.createElement(Text, null, label);
} }));
// NOTE: as above
jest.mock('../../../hooks/usePopularCities', () => ({ usePopularCities: () => ({ places: [], loading: false }) }));
// NOTE: as above
jest.mock('../../../services/media.ts', () => ({ validateMedia: jest.fn(() => ({ ok: true })), uploadMedia: jest.fn() }));
// NOTE: as above
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn(), MediaTypeOptions: { Images: 'Images' } }));
// NOTE: as above
jest.mock('../../ui/KeyboardSafeView.tsx', () => ({ KeyboardSafeScrollView: ({ children }: { children?: React.ReactNode }) => children ?? null }));
// NOTE: as above
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

jest.setTimeout(60_000); // the first drawing loads every part of a screen
const FILTERS: DiscoveryFilters = { radiusKm: 10, openNow: false, minRating: null };
const PLACE = {
  id: 'place-7', name: 'Bún Chả Cá 109', category: 'food', type: 'street_food', description: null, distanceKm: 0.35, lat: 16.07, lng: 108.22,
  tags: ['seafood'], address: '109 Nguyễn Chí Thanh', website: null, phone: null, openingHours: 'Mo-Fr 06:30-21:00', rating: 4.6, isOpenNow: null, worthItCount: 3,
} as unknown as DiscoveryPlace;
const WORDS = {
  vi: {
    served: { street_food: 'Ẩm thực đường phố', food: 'Ẩm thực', seafood: 'Hải sản' }, rating: 'Từ 4,5 sao trở lên', popular: 'Phổ biến nhất',
    onCard: ['Ẩm thực đường phố', 'Hải sản', '350 m', '4,6', '3 người thấy đáng đi', 'Đã lưu vào 2 chuyến đi', 'Kế hoạch', 'Chỉ đường', 'Giờ mở cửa niêm yết: Thứ 2-Thứ 6 06:30-21:00'],
    save: 'Lưu Bún Chả Cá 109', name: 'Ví dụ: Quán bar sân thượng bí mật', pick: 'Du khách gợi ý', stars: '4 sao', send: 'Gửi địa điểm', thanks: 'Cảm ơn bạn đã chia sẻ!',
  },
  ar: {
    served: { street_food: 'طعام الشارع', food: 'طعام', seafood: 'مأكولات بحرية' }, rating: 'تقييم \u20684.5\u2069 فأعلى', popular: 'الأكثر شيوعًا',
    onCard: ['طعام الشارع', 'مأكولات بحرية', '\u2068350\u2069 م', '4.6', 'يستحق الزيارة (3 أصوات)', 'محفوظ في رحلتين', 'خطة', 'الاتجاهات', 'ساعات العمل المُدرجة: \u2068الاثنين-الجمعة 06:30-21:00\u2069'],
    save: 'حفظ \u2068Bún Chả Cá 109\u2069', name: 'مثال: مقهى سري على سطح مبنى', pick: 'اختيار مسافر', stars: '4 نجوم', send: 'إرسال المكان', thanks: 'شكرًا على المشاركة!',
  },
} as const;

describe.each(['vi', 'ar'] as const)('discovery in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    ...require('../DiscoveryCategoryTab.tsx') as typeof import('../DiscoveryCategoryTab.tsx'),
    ...require('../PlaceCard.tsx') as typeof import('../PlaceCard.tsx'),
    ...require('../SubmitPlaceSheet.tsx') as typeof import('../SubmitPlaceSheet.tsx'),
    ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
    saveItem: (require('../../../services/collections.ts') as { saveItem: jest.Mock }).saveItem,
    submitCommunityPlace: (require('../../../services/discovery.ts') as { submitCommunityPlace: jest.Mock }).submitCommunityPlace,
  }));

  it('a filter and a sort order ask for the same as in English', async () => {
    const { FilterStrip, render, screen, fireEvent, englishOnScreen } = app();
    const change = jest.fn();
    await render(<FilterStrip filters={FILTERS} onChange={change} hasUserLocation />);
    await fireEvent.press(screen.getByLabelText(words.rating));
    expect(change).toHaveBeenLastCalledWith({ ...FILTERS, minRating: 4.5 });
    await fireEvent.press(screen.getByLabelText(words.popular));
    expect(change).toHaveBeenLastCalledWith({ ...FILTERS, sortBy: 'popular' });
    expect(englishOnScreen('discovery')).toEqual([]);
  });

  it('a place says everything in the language of the reader and is saved by its id', async () => {
    const { PlaceCard, render, screen, fireEvent, waitFor, saveItem, englishOnScreen } = app();
    await render(<PlaceCard place={{ ...PLACE, words: words.served }} onPress={jest.fn()} onAddToPlan={jest.fn()} />);
    for (const text of words.onCard) expect(await screen.findByText(text)).toBeTruthy();
    expect(englishOnScreen('discovery')).toEqual([]);
    await fireEvent.press(await screen.findByLabelText(words.save));
    await waitFor(() => expect(saveItem).toHaveBeenCalledWith('place', 'place-7'));
  });

  it('a place of their own is submitted with the same codes as in English', async () => {
    const { SubmitPlaceSheet, render, screen, fireEvent, waitFor, submitCommunityPlace, englishOnScreen, tr, codeText, codeLabel } = app();
    await render(<SubmitPlaceSheet visible city="Đà Nẵng" onClose={jest.fn()} />);
    // The names of the categories are in the shared file for stored values, which has a check of its own.
    const categories = ['hidden_gem', 'food', 'nightlife', 'activities', 'beaches', 'transport', 'events', 'places'].map(codeLabel);
    expect(englishOnScreen('discovery').filter((text) => !categories.includes(text))).toEqual([]);
    await fireEvent.changeText(screen.getByPlaceholderText(words.name), 'Quán Sân Thượng');
    await fireEvent.press(screen.getByLabelText(words.pick));
    await fireEvent.press(screen.getByLabelText(tr('discovery.category2', { cat: codeText('nightlife') })));
    await fireEvent.press(screen.getByLabelText(words.stars));
    await fireEvent.press(screen.getByText(words.send));
    await waitFor(() => expect(submitCommunityPlace).toHaveBeenCalledTimes(1));
    expect(submitCommunityPlace.mock.calls[0]![0]).toEqual({
      city: 'Đà Nẵng', name: 'Quán Sân Thượng', place_type: 'traveler_pick', category: 'nightlife', rating: 4, lat: null, lng: null,
    });
    expect(await screen.findByText(words.thanks)).toBeTruthy();
  });
});
