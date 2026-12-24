/**
 * Stories, the archive and the privacy sheet of a highlight, in Vietnamese and in Arabic. The words are the person's;
 * the choices that are stored, and what the story route gets, are the same as in English.
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';
import type { PrivacySheetIO } from '../../src/features/highlights/HighlightPrivacySheet.tsx';

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() }, useFocusEffect: () => {} }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the real SessionContext starts auth work, and the viewer and the composer reach
// native players and pickers and have suites of their own.
jest.mock('../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
jest.mock('../../src/components/StoryViewer.tsx', () => ({ StoryViewer: () => null }));
jest.mock('../../src/components/StoryComposer.tsx', () => ({ StoryComposer: () => null }));
// NOTE: intentionally exhaustive — avatars resolve through the media cache.
jest.mock('../../src/components/ui/DisplayMediaImage.tsx', () => ({ AvatarImage: () => null, DisplayMediaImage: () => null }));

const mockFeed = jest.fn();
const mockMine = jest.fn();
const mockGate = jest.fn();
jest.mock('../../src/services/stories.ts', () => ({
  ...jest.requireActual('../../src/services/stories.ts'),
  getStoriesFeed: (...args: unknown[]) => mockFeed(...args),
  getMyStories: (...args: unknown[]) => mockMine(...args),
  replyToStory: (...args: unknown[]) => mockGate(...args),
}));
const mockLogin = { ownerId: 'me', isCurrent: () => true };
jest.mock('../../src/services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../src/services/messagingOwnerRequest.ts'), captureMessagingLogin: () => mockLogin }));
jest.mock('../../src/services/messaging.ts', () => ({ ...jest.requireActual('../../src/services/messaging.ts'), openDirectThread: async () => ({ ok: true, data: { threadId: 'chat-1' } }) }));
const mockSend = jest.fn();
jest.mock('../../src/features/telegraph/sharing/sendSharedCard.ts', () => ({ ...jest.requireActual('../../src/features/telegraph/sharing/sendSharedCard.ts'), sendSharedCard: (...args: unknown[]) => mockSend(...args) }));

const story = (id: string, owner_id: string) => ({ id, owner_id, media_url: 'u', media_type: 'image/jpeg', caption: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', created_at: '2026-09-29T00:00:00Z' });
const person = (userId: string, name: string, count: number, hasUnviewed: boolean) => (
  { userId, handle: userId, name, avatarUrl: null, hasUnviewed, stories: Array.from({ length: count }, (_, i) => story(`${userId}-${i}`, userId)) });
const plain = (text: string) => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '');

const SAYS = {
  vi: {
    label: 'Mai, 2 tin, chưa xem hết', deleted: 'Sẽ bị xóa sau 2 ngày', kept: 'Đối tượng xem của bạn thấy tin này trong 24 giờ, sau đó tin được giữ trong kho lưu trữ riêng tư của bạn trong 1 năm.',
    reply: 'Đã trả lời tin của bạn: Đẹp quá!', note: 'Portava sẽ không tự nhắc lại nội dung này. Bạn vẫn có thể tự tìm lại.', surfaces: 'Áp dụng cho: kỷ niệm được nhắc lại và bản công khai của khoảnh khắc nổi bật này.', area: 'Khu phố',
  },
  ar: {
    label: 'Mai، قصتان لم تُشاهدا بالكامل', deleted: 'المتبقي على الحذف: يومان', kept: 'تظهر لجمهورك (المدة: 24 ساعة)، ثم تُحفظ في أرشيفك الخاص (المدة: سنة).',
    reply: 'رد على قصتك: Đẹp quá!', note: 'لن يُعاد إظهارها لك تلقائيًا. يمكنك دائمًا العثور عليها بنفسك.', surfaces: 'ينطبق على: الذكريات التي يُعاد إظهارها والنسخة العامة من هذه اللحظة البارزة.', area: 'الحي',
  },
};

beforeEach(() => jest.clearAllMocks());

describe.each(['vi', 'ar'] as const)('stories and highlights in %s', (locale) => {
  const says = SAYS[locale];
  const app = inLanguage(locale, () => ({
    Stories: (require('../stories.tsx') as typeof import('../stories.tsx')).default,
    ...require('../../src/services/storyArchive.ts') as typeof import('../../src/services/storyArchive.ts'),
    ...require('../../src/services/storyRetentionPolicy.ts') as typeof import('../../src/services/storyRetentionPolicy.ts'),
    ...require('../../src/services/storyReply.ts') as typeof import('../../src/services/storyReply.ts'), ...require('../../src/features/telegraph/kinds/ownWords.ts') as typeof import('../../src/features/telegraph/kinds/ownWords.ts'),
    ...require('../../src/features/highlights/HighlightPrivacySheet.tsx') as typeof import('../../src/features/highlights/HighlightPrivacySheet.tsx'),
  }));

  it('lists the stories and says aloud how many there are', async () => {
    const { Stories, render, screen, act, englishOnScreen } = app();
    mockMine.mockResolvedValue({ ok: true, user: person('me', 'Me', 1, false) });
    mockFeed.mockResolvedValue({ ok: true, users: [person('mai', 'Mai', 2, true), person('bo', 'Bo', 1, false)] });
    await render(<Stories />);
    await act(async () => {});
    expect(plain(screen.getByTestId('stories-user-mai').props.accessibilityLabel)).toBe(says.label);
    expect(englishOnScreen('stories')).toEqual([]);
  });

  it('says how long a story is kept', () => {
    const { archiveRowRetentionLabel, composerRetentionLine } = app();
    const now = Date.parse('2026-12-24T12:00:00Z');
    expect(plain(archiveRowRetentionLabel({ purgeAt: '2026-12-26T12:00:00Z' } as Parameters<typeof archiveRowRetentionLabel>[0], now)!)).toBe(says.deleted);
    expect(plain(composerRetentionLine({ audienceWindowHours: 24, archiveRetentionDays: 365, deletedRecoveryDays: 30, engagementRetentionDays: 30 }))).toBe(says.kept);
  });

  it('gives the story route and the chat the same words as in English, and the reader their own', async () => {
    const { sendStoryReply, sentLine } = app();
    mockGate.mockResolvedValue({ ok: true });
    mockSend.mockResolvedValue({ state: 'sent' });
    expect(await sendStoryReply({ storyId: 's-1', ownerId: 'mai', text: ' Đẹp quá! ' })).toEqual({ ok: true, threadId: 'chat-1' });
    expect(mockGate).toHaveBeenCalledWith('s-1', 'Private reply', mockLogin);
    expect(mockSend).toHaveBeenCalledWith('chat-1', 'Replied to your story: Đẹp quá!', {});
    expect(plain(sentLine('Replied to your story: Đẹp quá!'))).toBe(says.reply);
  });

  it('explains the privacy choices and stores their codes', async () => {
    const { HighlightPrivacySheet, render, screen, fireEvent, act, englishOnScreen } = app();
    const controls = { controls: [], unenforceableOnFeed: [], catalogue: [{ control: 'DO_NOT_RESURFACE', scope: 'highlight', suppresses: ['proactive_resurfacing'], note: 'Words of the server.' }] };
    const policy = {
      highlightId: 'h-1', locationPrecision: null, personVisibility: null, consent: {}, locationPrecisionLadder: ['NEIGHBORHOOD', 'CITY'], personVisibilityLadder: [], consentDimensions: ['SHARE'],
      consentEnforcement: { enforced: ['SHARE'], unenforced: [], bySurface: { proactive_resurfacing: ['SHARE'], public_projection: ['SHARE'] }, note: '' },
    };
    const io = {
      loadControls: jest.fn(async () => ({ ok: true, data: controls })), loadPolicy: jest.fn(async () => ({ ok: true, data: policy })),
      setControl: jest.fn(async () => ({ ok: true, data: null })), savePolicy: jest.fn(async () => ({ ok: true, data: policy })),
    };
    await render(<HighlightPrivacySheet visible highlightId="h-1" onClose={() => {}} io={io as unknown as Partial<PrivacySheetIO>} />);
    await act(async () => {});
    [says.note, says.surfaces, says.area].forEach((text) => expect(screen.getByText(text, { normalizer: plain })).toBeTruthy());
    expect(englishOnScreen('stories', 'gems')).toEqual([]);
    await fireEvent.press(screen.getByTestId('highlight-privacy-control-DO_NOT_RESURFACE'));
    await fireEvent.press(await screen.findByText(says.area));
    expect(io.setControl).toHaveBeenCalledWith('DO_NOT_RESURFACE', 'h-1');
    expect(io.savePolicy).toHaveBeenCalledWith('h-1', { locationPrecision: 'NEIGHBORHOOD' });
  });
});
