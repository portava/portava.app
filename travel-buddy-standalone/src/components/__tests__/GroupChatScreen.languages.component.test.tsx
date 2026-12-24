/**
 * The trip chat in Vietnamese and Arabic. No English of ours is left on it, and what leaves the phone is the same in
 * every language: a status is stored in its message and read by everybody in their own language, and the reason of a
 * report is read by the moderators.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

const mockSend = jest.fn(async () => ({ ok: true }));
const mockStatus = jest.fn(async () => ({ ok: true, data: { id: 's1' } }));
const mockReport = jest.fn(async () => ({ ok: true }));
const mockDelete = jest.fn(async () => ({ ok: true }));
const mockMessages = [
  { id: 'theirs', senderId: 'other', senderName: 'Linh', senderHandle: 'linh', body: 'Mai đi biển nhé', createdAt: '2026-01-05T15:00:00Z', msgType: 'text', deleted: false },
  { id: 'gone', senderId: 'other', body: '', createdAt: '2026-01-05T15:01:00Z', msgType: 'text', deleted: true },
  { id: 'mine', senderId: 'viewer', body: 'Đồng ý', createdAt: '2026-01-05T15:02:00Z', msgType: 'text', deleted: false },
  { id: 'late', clientId: 'c1', senderId: 'viewer', body: 'Mấy giờ?', createdAt: '2026-01-05T15:03:00Z', msgType: 'text', deleted: false,
    deliveryStatus: 'failed', sendFailure: { kind: 'rate_limited', retryAfterSeconds: 90 } },
];
// NOTE: intentionally exhaustive — the messages are the fixture; the hook's transport has its own suite.
jest.mock('../../hooks/useGroupChat', () => ({
  useGroupChat: () => ({
    state: 'active', thread: { id: 'thread-1', title: null, memberAccess: 'member' },
    messages: mockMessages, sending: false, errorMessage: null, typingUserIds: ['a', 'b'],
    reload: jest.fn(), send: mockSend, retrySend: jest.fn(), cancelSend: jest.fn(), notifyTyping: jest.fn(), edit: jest.fn(),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the viewer is all the screen reads.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/friends', () => ({
  ...jest.requireActual('../../services/friends'),
  getTripMembers: jest.fn(async () => ({ ok: true, data: { members: [{ id: 'other', name: 'Linh', handle: 'linh' }, { id: 'third', name: 'Mai', handle: 'mai' }] } })),
}));
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), reportMessage: mockReport, deleteMessage: mockDelete }));
jest.mock('../../features/telegraph/kinds/kindsApi.ts', () => ({ ...jest.requireActual('../../features/telegraph/kinds/kindsApi.ts'), sendTypedMessage: mockStatus }));
jest.mock('../../features/telegraph/safety/safetyModeApi.ts', () => ({
  ...jest.requireActual('../../features/telegraph/safety/safetyModeApi.ts'),
  fetchSafetyMode: jest.fn(async () => ({ ok: true, data: { mode: 'SAFETY_EVENT', raisedBy: 'viewer', reason: '', affordances: { promoted: ['CURRENT_STATUS', 'OFFICIAL_HELP', 'ROUTE_OR_RETURN'], deprioritized: [] } } })),
}));

const screenIn = (locale: 'en' | 'vi' | 'ar') => inLanguage(locale, () => ({
  ...require('../GroupChatScreen.tsx') as typeof import('../GroupChatScreen.tsx'),
  ...require('../../i18n/index.ts') as typeof import('../../i18n/index.ts'),
}));
type App = ReturnType<ReturnType<typeof screenIn>>;

async function open({ GroupChatScreen, render, screen, act }: App) {
  await render(<GroupChatScreen type="trip" id="trip-1" />);
  await act(async () => {});
  expect(screen.getByText('Mai đi biển nhé')).toBeTruthy();
}
/** The button with the time under a message opens its menu. */
async function menuOf({ screen, fireEvent, tr }: App, nth: number) {
  const [before] = tr('telegraph.messageActions', { time: '#' }).split('#');
  const buttons = screen.getAllByRole('button').filter((button) => String(button.props.accessibilityLabel ?? '').startsWith(before));
  await fireEvent.press(buttons[nth]);
}

beforeEach(() => { for (const mock of [mockSend, mockStatus, mockReport, mockDelete]) mock.mockClear(); });

const SHOWN = {
  vi: ['3 thành viên', 'Bạn đã nhờ giúp đỡ', 'Tôi ổn', 'Tin nhắn này đã bị xóa.', '2 người đang nhập…'],
  ar: ['3 أعضاء', 'طلبت المساعدة', 'أنا بخير', 'تم حذف هذه الرسالة.', 'شخصان يكتبان الآن…'],
};
const MENU = { vi: ['Trả lời', 'Sao chép văn bản', 'Lưu tin nhắn', 'Báo cáo'], ar: ['رد', 'نسخ النص', 'حفظ الرسالة', 'إبلاغ'] };
const DELETE = { vi: 'Xóa với mọi người', ar: 'الحذف لدى الجميع' };

// One run of the app for each language: a run has one language from its first module on.
describe.each(['en', 'vi', 'ar'] as const)('the trip chat in %s', (locale) => {
  const app = screenIn(locale);

  if (locale !== 'en') it('shows no English of ours: the chat, the menu of a message, the reasons of a report', async () => {
    const { screen, fireEvent, tr, englishOnScreen } = app();
    await open(app());
    for (const text of SHOWN[locale]) expect(screen.getByText(text)).toBeTruthy();
    expect(englishOnScreen('telegraph')).toEqual([]);

    await menuOf(app(), 0);
    for (const text of MENU[locale]) expect(screen.getByRole('button', { name: text })).toBeTruthy();
    expect(englishOnScreen('telegraph')).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: tr('common.report') }));
    expect(screen.getByText(tr('telegraph.whatsWrongMessage'))).toBeTruthy();
    expect(englishOnScreen('telegraph')).toEqual([]);
  });

  if (locale !== 'en') it('says that a message is deleted for everyone, as the server does it', async () => {
    const { screen, fireEvent } = app();
    const alert = jest.spyOn((require('react-native') as typeof import('react-native')).Alert, 'alert').mockImplementation(() => {});
    await open(app());
    await menuOf(app(), 1);
    await fireEvent.press(screen.getByRole('button', { name: DELETE[locale] }));
    const [title, , buttons] = alert.mock.calls[0];
    expect([title, buttons?.[1].text]).toEqual([DELETE[locale], DELETE[locale]]);
    buttons?.[1].onPress?.();
    expect(mockDelete).toHaveBeenCalledWith('mine');
    alert.mockRestore();
  });

  it('lets the same leave the phone in every language: a message, a status, a report', async () => {
    const { screen, fireEvent, act, tr } = app();
    await open(app());
    await fireEvent.changeText(screen.getByPlaceholderText(tr('telegraph.writeATelegraph')), 'Xin chào');
    await fireEvent.press(screen.getByRole('button', { name: tr('telegraph.sendMessage') }));
    expect(mockSend).toHaveBeenCalledWith('Xin chào', undefined);

    await fireEvent.press(screen.getByRole('button', { name: tr('telegraph.iNeedHelp') }));
    await act(async () => {});
    expect(mockStatus).toHaveBeenCalledWith('thread-1', 'SAFETY', { kind: 'need_help', label: 'I need help' });

    await menuOf(app(), 0);
    await fireEvent.press(screen.getByRole('button', { name: tr('common.report') }));
    await fireEvent.press(screen.getByRole('radio', { name: tr('telegraph.harassmentOrBullying') }));
    await fireEvent.changeText(screen.getByPlaceholderText(tr('telegraph.tellUsMoreOptional')), 'Nhắn liên tục');
    await fireEvent.press(screen.getByRole('button', { name: tr('telegraph.submitReport') }));
    expect(mockReport).toHaveBeenCalledWith('theirs', 'Harassment or bullying: Nhắn liên tục', 'harassment');
  });
});
