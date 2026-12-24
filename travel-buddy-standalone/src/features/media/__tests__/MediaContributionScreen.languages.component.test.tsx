/**
 * Somebody adds a photo of a place, in Vietnamese and in Arabic: every word of the sheet is in their language, and the
 * post that is saved is the one an English phone saves, because what they choose travels as codes and not as words.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const mockCreatePost = jest.fn();
// NOTE: intentionally exhaustive — the sheet asks for its two optional questions here, and both are offered.
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }));
// NOTE: intentionally exhaustive — the three services are not under test; the real ones need the Supabase client.
jest.mock('../../../services/places.ts', () => ({
  getCanonicalPlace: async (id: string) => ({ id, name: 'Vertigo Rooftop', city: 'Bangkok', countryCode: 'TH', coordinates: { lat: 13.7236, lng: 100.5437 } }),
}));
jest.mock('../../../services/media.ts', () => ({ uploadMedia: async () => ({ ok: true, url: 'https://cdn.example.test/v.jpg', mediaType: 'image' }) }));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../../services/posts.ts', () => ({ createPost: (...a: unknown[]) => mockCreatePost(...a) }));
// NOTE: intentionally exhaustive — imagery is not under test.
jest.mock('../../../components/CachedImage.tsx', () => ({ CachedImage: () => null }));

const WORDS = {
  vi: { title: 'Thêm góc nhìn của bạn về Vertigo Rooftop', nightlife: 'Cuộc sống về đêm', entrance: 'Lối vào', area: 'Chỉ khu vực', me: 'Chỉ mình tôi', send: 'Chia sẻ góc nhìn này', thanks: 'Cảm ơn bạn — góc nhìn của bạn giờ là một phần của địa điểm này.' },
  ar: { title: 'إضافة لقطتك من \u2068Vertigo Rooftop\u2069', nightlife: 'حياة ليلية', entrance: 'المدخل', area: 'الحي فقط', me: 'أنا فقط', send: 'مشاركة هذه اللقطة', thanks: 'شكرًا لك. أصبحت لقطتك الآن جزءًا من هذا المكان.' },
};

describe.each(['vi', 'ar'] as const)('adding a perspective in %s', (locale) => {
  const app = inLanguage(locale, () => require('../screens/MediaContributionScreen.tsx') as typeof import('../screens/MediaContributionScreen.tsx'));

  it('shows no English, and saves what an English phone saves', async () => {
    const { MediaContributionScreen, render, screen, fireEvent, englishOnScreen } = app();
    const words = WORDS[locale];
    mockCreatePost.mockResolvedValue({ ok: true, data: { id: 'p1', postStatus: 'published' } });
    await render(<MediaContributionScreen placeId="place-1" pickMedia={async () => ({ uri: 'file:///v.jpg', mimeType: 'image/jpeg', type: 'image' })} />);
    await screen.findByText(words.title);
    expect(englishOnScreen('media')).toEqual([]);

    await fireEvent.press(screen.getByTestId('media-contribution-pick'));
    for (const choice of [words.nightlife, words.entrance, words.me, words.area]) await fireEvent.press(screen.getByText(choice));
    await fireEvent.changeText(screen.getByTestId('media-contribution-note'), 'Đông dần');
    expect(englishOnScreen('media')).toEqual([]);
    await fireEvent.press(screen.getByText(words.send));

    await screen.findByText(words.thanks);
    expect(mockCreatePost).toHaveBeenCalledWith({
      content: 'Đông dần', mediaUrls: ['https://cdn.example.test/v.jpg'], mediaType: 'image', visibility: 'private', addToPassport: false,
      locationName: 'Vertigo Rooftop', locationCity: 'Bangkok', locationCountry: 'TH', locationLat: 13.7236, locationLng: 100.5437,
      userGpsLat: null, userGpsLng: null, locationSource: 'manual', locationPrivacyMode: 'neighborhood_only',
      category: 'nightlife', perspectiveVantage: 'entrance',
    });
  });
});
