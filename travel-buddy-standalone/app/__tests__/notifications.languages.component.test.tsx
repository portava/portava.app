/**
 * The Activity Center in every language: what it shows and reads aloud, that a tab still asks for its own category and
 * knows when it is the first one, and that an answer to a request leaves the phone exactly as it does in English.
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the nav-bar collapse makes a shared value outside React, which jest has not.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
const mockNotifications = jest.fn();
jest.mock('../../src/hooks/useNotifications', () => ({
  ...jest.requireActual('../../src/hooks/useNotifications'), useNotifications: (asked: unknown) => mockNotifications(asked),
}));
const mockRequests = jest.fn();
jest.mock('../../src/hooks/useRequests', () => ({ ...jest.requireActual('../../src/hooks/useRequests'), useRequests: () => mockRequests() }));
const mockSend = jest.fn();
jest.mock('../../src/services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../src/services/ownedApiRequest.ts'), fetchOwnedApi: (...sent: unknown[]) => mockSend(...sent),
}));

const NOW = Date.parse('2026-10-14T03:00:00.000Z');
const ITEM = {
  id: 'n-1', userId: 'me', category: 'trips', priority: 'normal', title: 'Đà Nẵng', body: '12 Bạch Đằng', imageUrl: null,
  actionUrl: '/trip/t-1', readAt: null, dismissedAt: null, expiresAt: null, createdAt: '2026-10-14T02:55:00.000Z',
};
const INVITE = {
  id: 'inv-1', type: 'circle_invite', direction: 'incoming', status: 'pending', createdAt: '2026-10-14T02:00:00.000Z',
  actor: { id: 'owner-1', handle: 'linh', name: 'Linh', avatarUrl: null }, targetName: null,
};

const WORDS = {
  en: {
    title: 'Activity Center', age: '5m ago', view: 'View', dismiss: 'Dismiss notification: Đà Nẵng', all: 'All', none: 'No notifications yet.',
    trips: 'Trips', noTrips: 'No trips notifications yet.', requests: 'Requests', invite: 'Circle invite', accept: 'Accept', decline: 'Decline',
  },
  vi: {
    title: 'Hoạt động', age: '5 phút trước', view: 'Xem', dismiss: 'Bỏ qua thông báo: Đà Nẵng', all: 'Tất cả', none: 'Chưa có thông báo nào.',
    trips: 'Chuyến đi', noTrips: 'Chưa có thông báo nào về chuyến đi.', requests: 'Yêu cầu', invite: 'Lời mời vòng kết nối', accept: 'Chấp nhận', decline: 'Từ chối',
  },
  ar: {
    title: 'مركز النشاط', age: 'قبل 5 دقائق', view: 'عرض', dismiss: 'تجاهل الإشعار: \u2068Đà Nẵng\u2069', all: 'الكل', none: 'لا توجد إشعارات بعد.',
    trips: 'الرحلات', noTrips: 'لا توجد إشعارات عن الرحلات بعد.', requests: 'الطلبات', invite: 'دعوة إلى دائرة', accept: 'قبول', decline: 'رفض',
  },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('the Activity Center in %s', (locale) => {
  const app = inLanguage(locale, () => ({ ActivityCenter: (require('../notifications.tsx') as typeof import('../notifications.tsx')).default }));
  const words = WORDS[locale];
  // English is what the others are measured against, so there is nothing to look for in it.
  const noEnglish = () => { if (locale !== 'en') expect(app().englishOnScreen('ui')).toEqual([]); };
  const lists = (rows: unknown[]) => ({
    notifications: rows, loading: false, loadingMore: false, moreFailed: false, unreadCount: 0, error: null, pending: null, isCurrent: () => true,
    reload: jest.fn(), loadMore: jest.fn(), markRead: jest.fn(), markAllRead: jest.fn(), dismiss: jest.fn(),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    mockRequests.mockReturnValue({ incoming: [INVITE], outgoing: [], loading: false, error: null, scope: null, reload: jest.fn(), isCurrent: () => true });
    mockSend.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  afterEach(() => jest.restoreAllMocks());

  it('names what it shows, and a tab that has nothing says what is missing', async () => {
    const { ActivityCenter, render, screen, fireEvent } = app();
    mockNotifications.mockImplementation((asked: { category?: string }) => lists(asked.category === 'trips' ? [] : [ITEM]));
    await render(<ActivityCenter />);
    for (const text of [words.title, words.age, words.view, words.all]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByLabelText(words.dismiss)).toBeTruthy();
    noEnglish();

    await fireEvent.press(screen.getByText(words.trips));
    expect(mockNotifications).toHaveBeenLastCalledWith({ category: 'trips' });
    expect(screen.getByText(words.noTrips)).toBeTruthy();
    noEnglish();
  });

  it('knows the tab "All" by more than its English name', async () => {
    const { ActivityCenter, render, screen } = app();
    mockNotifications.mockReturnValue(lists([]));
    await render(<ActivityCenter />);
    expect(screen.getByText(words.none)).toBeTruthy();
    noEnglish();
  });

  it.each(['accept', 'decline'] as const)('sends the answer "%s" as English does', async (answer) => {
    const { ActivityCenter, render, screen, fireEvent, waitFor } = app();
    mockNotifications.mockReturnValue(lists([]));
    await render(<ActivityCenter />);
    await fireEvent.press(screen.getByText(words.requests));
    expect(screen.getByText(words.invite)).toBeTruthy();
    noEnglish();

    await fireEvent.press(screen.getByText(words[answer]));
    await waitFor(() => expect(mockSend.mock.calls).toEqual([[`/api/me/requests/circle_invite/inv-1/${answer}`, { method: 'POST', body: undefined }]]));
  });
});
