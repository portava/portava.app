/**
 * Writing a post in Vietnamese and in Arabic: the composer speaks the language, and what it sends is the same request
 * as in English. The kind, the category and who may see it are chosen by their words and must leave as their codes.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

const mockCreate = jest.fn();
// NOTE: intentionally exhaustive — create/submitting are the only hook fields the composer reads.
jest.mock('../../hooks/usePosts.ts', () => ({ usePostActions: () => ({ create: (...a: unknown[]) => mockCreate(...a), submitting: false }) }));
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (one: unknown) => { listeners.add(one); return { data: { subscription: { unsubscribe: () => listeners.delete(one) } } }; } } } };
});
// NOTE: intentionally exhaustive — userId and signOut are the only session fields the composer reads.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'writer', signOut: jest.fn() }) }));
// NOTE: intentionally exhaustive — a native provider that is not there under jest.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — a pass-through scroll wrapper.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({ KeyboardSafeScrollView: ({ children }: any) => children, KeyboardSafeView: ({ children }: any) => children }));
// NOTE: intentionally exhaustive — flows of their own, closed here.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
jest.mock('../HighlightComposer.tsx', () => ({ HighlightComposer: () => null }));
jest.mock('../MediaFilterEditor.tsx', () => ({ MediaFilterEditor: () => null }));
jest.mock('../../hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn(async () => null) }) }));
jest.mock('@react-native-community/datetimepicker', () => () => null);

const WORDS = {
  en: { kinds: ['Post Update', 'Ask Question', 'Hidden Gem'], kind: 'Food Spot', category: 'Category, Nightlife', chosen: 'Category, Food', place: 'e.g. Larsian BBQ', text: 'What makes it worth trying?', open: 'Public', closed: 'Private', send: 'Share Food Spot' },
  vi: { kinds: ['Đăng cập nhật', 'Đặt câu hỏi', 'Viên ngọc ẩn'], kind: 'Quán ăn', category: 'Danh mục, Giải trí về đêm', chosen: 'Danh mục, Ẩm thực', place: 'VD: Bún chả đầu ngõ', text: 'Điều gì khiến nơi này đáng thử?', open: 'Công khai', closed: 'Riêng tư', send: 'Chia sẻ quán ăn' },
  ar: { kinds: ['نشر تحديث', 'طرح سؤال', 'جوهرة خفية'], kind: 'مكان للأكل', category: 'الفئة، \u2068حياة ليلية\u2069', chosen: 'الفئة، \u2068طعام\u2069', place: 'مثال: مشاوي السوق القديم', text: 'ما الذي يجعله يستحق التجربة؟', open: 'عام', closed: 'خاص', send: 'مشاركة مكان للأكل' },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('writing a post in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../PulseCreate.tsx') as typeof import('../PulseCreate.tsx'),
    ...require('../../services/discoveryViewerScope.ts') as typeof import('../../services/discoveryViewerScope.ts'),
    ...require('../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../services/__tests__/observedOwnerSessionFixture.ts'),
  }));
  const words = WORDS[locale];
  const inOwnWords = () => { if (locale !== 'en') expect(app().englishOnScreen('posts')).toEqual([]); };

  it('sends the codes of what was chosen by its words', async () => {
    const { UnifiedPostComposer, seedObservedOwnerSession, setDiscoveryViewerFromSession, render, screen, fireEvent, waitFor } = app();
    setDiscoveryViewerFromSession('writer');
    seedObservedOwnerSession('writer', 'session');
    mockCreate.mockReset().mockResolvedValue({ ok: true, data: { id: 'post-1' } });

    await render(<UnifiedPostComposer onClose={() => {}} />);
    for (const kind of words.kinds) expect(screen.getByText(kind)).toBeTruthy();
    inOwnWords();

    await fireEvent.press(screen.getByText(words.kind));
    await waitFor(() => expect(screen.getByRole('button', { name: words.chosen, selected: true })).toBeTruthy());
    inOwnWords();
    await fireEvent.press(screen.getByRole('button', { name: words.category }));
    await fireEvent.changeText(screen.getByPlaceholderText(words.place), 'Quán Mậu Dịch');
    await fireEvent.changeText(screen.getByPlaceholderText(words.text), 'Mở đến 02:00');
    expect(screen.getByText(words.open)).toBeTruthy();
    await fireEvent.press(screen.getByText(words.closed));
    inOwnWords();
    await fireEvent.press(screen.getByRole('button', { name: words.send }));

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).toEqual({
      composerUploadOperationId: undefined, composerPublicationOperationId: expect.any(String),
      content: '📍 Quán Mậu Dịch\nMở đến 02:00', category: 'nightlife', visibility: 'private',
      mediaUrls: [], addToPassport: false, locationSource: 'none', locationPrivacyMode: undefined, publishAfterTime: null, filterId: 'original', filterIntensity: 100,
    });
  });
});
