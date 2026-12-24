/**
 * The inbox in Vietnamese and Arabic: the conversations, the bands above them, the requests and the message search.
 * No English of ours is left on it, people's own words stay as they are, and what is asked of the server does not
 * depend on the language.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

const mockAccept = jest.fn(async () => ({ ok: true, data: { status: 'accepted', threadId: 't9' } }));
const mockReport = jest.fn(async () => ({ ok: true }));
const mockSearch = jest.fn(async () => ({ ok: true, result: { query: 'nhà ga', conversationsSearched: 3, conversationsBounded: 2, degraded: false,
  counts: { MESSAGES: 1, PLACES: 0, MEDIA: 0, PLANS: 0, MEMORIES: 0 },
  hits: [{ messageId: 'h1', conversationId: 't1', bucket: 'MESSAGES', senderId: 'u2', createdAt: '2026-01-05T15:00:00Z', snippet: 'Hẹn gặp ở nhà ga', objectTitle: null, subtype: null, msgType: 'text', hasMedia: false }] } }));
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const linh = { id: 'u2', name: 'Linh', handle: 'linh', avatarUrl: null };
const row = (id: string, threadType: string, over: Record<string, unknown>) => ({
  id, threadType, tripId: null, circleOwnerId: null, tripCity: null, title: null, archivedAt: null, mutedAt: null,
  unreadCount: 0, needsActionCount: 0, otherMembers: [], lastMessagePreview: null, ...over,
});
const mockThreads = () => [
  row('t1', 'direct', { otherMembers: [linh], unreadCount: 2, needsActionCount: 1, mutedAt: ago(60),
    lastMessagePreview: { senderId: 'u2', msgType: 'text', subtype: null, body: 'See you at the station', displayBody: 'Hẹn gặp ở nhà ga', translated: true, createdAt: ago(5) } }),
  row('t2', 'trip', { title: 'Đà Nẵng', lastMessagePreview: { senderId: 'viewer', msgType: 'system', subtype: 'post_card', body: '{"postId":"p1"}', createdAt: ago(180) } }),
  row('t3', 'circle', { lastMessagePreview: { senderId: 'u2', msgType: 'safety', subtype: 'need_help', body: '{}', createdAt: ago(2 * 1440) } }),
  row('t4', 'direct', { otherMembers: [{ ...linh, id: 'u5', name: 'Mai', handle: 'mai' }], archivedAt: ago(9000) }),
];
const mockRequests = () => [{ requestId: 'r1', previewText: 'Chào bạn', createdAt: ago(30), origin: { type: 'event', id: 'e1', verified: false },
  sender: { id: 'u9', name: 'An', handle: 'an', avatarUrl: null, city: 'Huế', language: null } }];
// NOTE: intentionally exhaustive — the rows are the fixture; the hooks' transport has its own suites.
jest.mock('../../hooks/useMessaging', () => ({
  useMyThreads: () => ({ data: mockThreads(), loading: false, refreshing: false, error: null, incomplete: true, reload: jest.fn(), refresh: jest.fn() }),
  useIncomingMessageRequests: () => ({ data: mockRequests(), loading: false, error: null, isCurrent: () => true, reload: jest.fn(), accept: mockAccept, decline: jest.fn() }),
}));
// NOTE: intentionally exhaustive — the viewer is all the screen reads.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ configured: true, isAuthed: true, userId: 'viewer', sessionRevision: 1 }) }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (run: () => void | (() => void)) => require('react').useEffect(run, []),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional stub — what a picture is called when it is read aloud belongs to the `ui` language file.
jest.mock('../ui/Avatar.tsx', () => ({ Avatar: () => null }));
jest.mock('../../services/blocks', () => ({ ...jest.requireActual('../../services/blocks'), getBlockList: jest.fn(async () => ({ ok: true, data: [] })) }));
jest.mock('../../services/reports', () => ({ ...jest.requireActual('../../services/reports'), reportContent: mockReport }));
jest.mock('../../features/telegraph/services/telegraphSearch.ts', () => ({ ...jest.requireActual('../../features/telegraph/services/telegraphSearch.ts'), searchTelegraph: mockSearch }));
jest.mock('../../features/telegraph/inbox/inboxBandsApi.ts', () => ({
  ...jest.requireActual('../../features/telegraph/inbox/inboxBandsApi.ts'),
  fetchInboxBandsRaw: jest.fn(async () => ({
    status: { status: 'busy', expiresAt: null },
    nearby: { enabled: true, people: [{ availability: { state: 'available_now' } }, { availability: { state: 'available_now' } }, {}] },
    sessions: { sessions: [{ sessionId: 's1', threadId: 't2', title: 'Hội An', state: 'ACTIVE', endedAt: null, startedAt: ago(5), transitions: [] }] },
    meetups: { meetups: [] },
  })),
}));

const screenIn = (locale: 'en' | 'vi' | 'ar') => inLanguage(locale, () => ({
  ...require('../TelegraphInboxScreen.tsx') as typeof import('../TelegraphInboxScreen.tsx'),
  ...require('../../i18n/index.ts') as typeof import('../../i18n/index.ts'),
}));
type App = ReturnType<ReturnType<typeof screenIn>>;

async function open({ TelegraphInboxScreen, render, screen, act }: App) {
  await render(<TelegraphInboxScreen />);
  await act(async () => {});
  expect(screen.getByText('Linh')).toBeTruthy();
}
/** The person's choice in the dialog that is open. */
async function choose({ act }: App, alert: jest.SpyInstance, label: string) {
  const buttons = alert.mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => void }>;
  await act(async () => { buttons.find((button) => button.text === label)!.onPress!(); });
}

beforeEach(() => { for (const mock of [mockAccept, mockReport, mockSearch]) mock.mockClear(); });

const SHOWN = {
  vi: ['Tất cả', 'Chuyến đi', 'Yêu cầu', 'Đang bận', '3 người từ các vòng kết nối và chuyến đi của bạn · 2 người đang rảnh', 'Hội An · đang diễn ra', 'Bạn: Đã chia sẻ một bài viết', 'Đã nhờ giúp đỡ', 'Đã lưu trữ'],
  ar: ['الكل', 'الرحلات', 'الطلبات', 'مشغول', '3 أشخاص من دوائرك ورحلاتك · شخصان متاحان الآن', 'Hội An · جارٍ الآن', 'طلب مساعدة', 'المؤرشفة'],
};
const FOUND = { vi: 'TIN NHẮN', ar: 'الرسائل' };
const SOMETHING_ELSE = { en: 'Something else', vi: 'Lý do khác', ar: 'سبب آخر' };

// One run of the app for each language: a run has one language from its first module on.
describe.each(['en', 'vi', 'ar'] as const)('the inbox in %s', (locale) => {
  const app = screenIn(locale);

  if (locale !== 'en') it('shows no English of ours: conversations, bands, requests, the message search', async () => {
    const { screen, fireEvent, act, tr, englishOnScreen } = app();
    await open(app());
    for (const text of SHOWN[locale]) expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    expect(englishOnScreen('telegraph')).toEqual([]);

    await fireEvent.press(screen.getByTestId('telegraph-filter-requests'));
    expect(screen.getByText('Chào bạn')).toBeTruthy();
    expect(englishOnScreen('telegraph')).toEqual([]);

    await fireEvent.changeText(screen.getByPlaceholderText(tr('telegraph.searchTelegraph')), 'nhà ga');
    await fireEvent.press(screen.getByTestId('telegraph-open-message-search'));
    await act(async () => {});
    expect(screen.getAllByText(FOUND[locale])).toHaveLength(2); // the count above and the row that was found
    expect(englishOnScreen('telegraph')).toEqual([]);
  });

  it('asks the same of the server in every language: the words searched for, a report, an accepted request', async () => {
    const { screen, fireEvent, act, tr } = app();
    const alert = jest.spyOn((require('react-native') as typeof import('react-native')).Alert, 'alert').mockImplementation(() => {});
    await open(app());
    await fireEvent.changeText(screen.getByPlaceholderText(tr('telegraph.searchTelegraph')), 'nhà ga');
    await fireEvent.press(screen.getByTestId('telegraph-open-message-search'));
    await act(async () => {});
    expect(mockSearch).toHaveBeenCalledWith('nhà ga', expect.anything());

    await fireEvent.press(screen.getByTestId('telegraph-filter-requests'));
    await fireEvent.press(screen.getByText(tr('common.report')));
    await choose(app(), alert, SOMETHING_ELSE[locale]);
    await fireEvent.changeText(screen.getByPlaceholderText(tr('telegraph.tellUsMoreOptional')), 'Nhắn liên tục');
    await fireEvent.press(screen.getByRole('button', { name: tr('telegraph.submitReport') }));
    expect(mockReport).toHaveBeenCalledWith({ target_type: 'user', target_id: 'u9', reason_code: 'other', reason_detail: 'Nhắn liên tục' });

    await fireEvent.press(screen.getByText(tr('common.accept')));
    await act(async () => {});
    expect(mockAccept).toHaveBeenCalledWith('r1');
    alert.mockRestore();
  });
});
