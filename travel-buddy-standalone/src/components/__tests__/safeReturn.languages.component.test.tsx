/**
 * Safe Return in Vietnamese and Arabic: the card of the running timer and the page of a trusted contact.
 *
 * What must not change with the language: a time that is over says so, a refused press names the server's reason, and
 * the last known area stays on the contact's screen when a refresh runs out of time. Only `fetch` is faked.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';
import { shownText } from '../../i18n/testing/shownText.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';

let mockToken = '';
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
}));

const load = () => ({
  ...require('../safeReturn/ActiveSafeReturnCard.tsx') as typeof import('../safeReturn/ActiveSafeReturnCard.tsx'),
  ...require('../safeReturn/LiveShareRecipientView.tsx') as typeof import('../safeReturn/LiveShareRecipientView.tsx'),
  ...require('../../services/discoveryViewerScope.ts') as typeof import('../../services/discoveryViewerScope.ts'),
  ...require('../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../services/__tests__/observedOwnerSessionFixture.ts'),
  Alert: (require('react-native') as typeof import('react-native')).Alert,
});
/** Without the invisible marks that keep a value in its place in Arabic. */
const plain = (text: string) => text.replace(/[\u2066-\u2069\u200e\u200f]/g, '');

const timer: SafeReturnSession = {
  id: 'timer-a', status: 'active', escalationLevel: 2, timerStartAt: null, timerEndAt: '2026-01-01T00:00:00Z',
  trustedCircleEnabled: true, liveShareEnabled: false, notifyHostEnabled: true, notifyTripCrewEnabled: true,
  planItemId: null, tripId: 'trip-1', triggerReason: null, emergencyNote: null, closedAt: null,
  createdAt: '2025-12-31T20:00:00Z', updatedAt: '2025-12-31T20:00:00Z',
};
const share = { shareId: 'share-1', status: 'active', sharingUserName: 'Marta', approximateArea: 'Hội An', expiresAt: null, secondsRemaining: null };

const TEXTS = {
  vi: {
    over: 'Đã hết giờ', open: 'Mở Về an toàn, Đang hoạt động', extend: 'Gia hạn thêm 15 phút',
    alerts: 'Cảnh báo khi bỏ lỡ check-in đang bật cho người liên hệ tin cậy, người tổ chức chuyến đi và nhóm chuyến đi.',
    refused: ['Chưa gia hạn bộ hẹn giờ', 'Bộ hẹn giờ này thuộc về một chặng quá cảnh. Bộ hẹn giờ kết thúc vào lúc bạn phải có mặt lại ở sân bay nên không thể gia hạn. '
      + 'Khi đã ở đó, hãy nhấn “Tôi đã quay lại sân bay” để đóng bộ hẹn giờ. Cho đến lúc đó, người liên hệ của bạn có thể nhận được cảnh báo.'],
    refresh: 'Làm mới', old: /^Không thể làm mới · đang hiển thị khu vực lúc /,
  },
  ar: {
    over: 'انتهى الوقت', open: 'فتح العودة الآمنة، نشط', extend: 'تمديد 15 دقيقة',
    alerts: 'تنبيهات فوات تسجيل الوصول مفعّلة لكل من: جهات الاتصال الموثوقة، مضيف الرحلة وطاقم الرحلة.',
    refused: ['لم يتم تمديد المؤقّت', 'هذا المؤقّت تابع لفترة ترانزيت. وينتهي عند الوقت الذي يلزم فيه وجودك في المطار مجددًا، لذا لا يمكن تمديده. '
      + 'عند وصولك إلى هناك، يُرجى الضغط على «عدت إلى المطار» لإغلاقه. حتى ذلك الحين، قد يتم تنبيه جهات اتصالك.'],
    refresh: 'تحديث', old: /^تعذّر التحديث · تظهر المنطقة كما كانت في /,
  },
};

describe.each(['vi', 'ar'] as const)('Safe Return in %s', (locale) => {
  const app = inLanguage(locale, load);
  const T = TEXTS[locale];
  let calls: { method: string; path: string; body: unknown }[];
  let answer: (path: string) => { status: number; body: unknown } | 'never';
  const realFetch = global.fetch;
  const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;

  beforeEach(() => {
    const { setDiscoveryViewerFromSession, seedObservedOwnerSession, observedOwnerAccessToken } = app();
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://safe.test';
    mockToken = observedOwnerAccessToken('person', 'session-person');
    setDiscoveryViewerFromSession('person');
    seedObservedOwnerSession('person', 'session-person');
    calls = [];
    global.fetch = jest.fn((url: unknown, init: RequestInit = {}) => {
      const path = new URL(String(url), 'https://safe.test').pathname;
      calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const a = answer(path);
      return a === 'never' ? new Promise(() => {}) : Promise.resolve({ status: a.status, ok: a.status < 300, json: async () => a.body });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    app().disposeObservedOwnerSession();
    app().setDiscoveryViewerFromSession(null);
    global.fetch = realFetch;
    if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
    jest.restoreAllMocks(); jest.useRealTimers();
  });

  it('a timer that ran out says so, names who is alerted, and a refused extension gives the reason of the server', async () => {
    const { ActiveSafeReturnCard, Alert, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    const ask = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    answer = (path) => path.endsWith('/extend')
      ? { status: 403, body: { error: 'forbidden', reason: 'layover_deadline_cannot_extend' } }
      : { status: 200, body: { session: { ...timer, layover: { id: 'layover-1', live: true } }, featureEnabled: true } };
    await render(<ActiveSafeReturnCard session={timer} compact />);
    expect(screen.getByText(T.over)).toBeTruthy();
    expect(englishOnScreen('safety')).toEqual([]);

    await fireEvent.press(screen.getByLabelText(new RegExp(T.open.slice(0, 8))));
    expect(plain(shownText(screen.getByText(new RegExp(T.alerts.slice(0, 20)))))).toBe(T.alerts);
    expect(englishOnScreen('safety')).toEqual([]);

    await fireEvent.press(screen.getByText(T.extend));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0]!.slice(0, 2).map((text) => plain(String(text)))).toEqual(T.refused);
    expect(calls).toEqual([
      { method: 'POST', path: '/api/me/safe-return/sessions/timer-a/extend', body: { minutes: 15 } },
      { method: 'GET', path: '/api/me/safe-return/sessions/active', body: undefined },
    ]);
  });

  it('the last known area stays, marked as old, when a refresh runs out of time', async () => {
    jest.useFakeTimers();
    const { LiveShareRecipientView, render, screen, fireEvent, act, englishOnScreen } = app();
    answer = () => ({ status: 200, body: { ok: true, share } });
    await render(<LiveShareRecipientView shareId="share-1" />);
    expect(await screen.findByText('Hội An')).toBeTruthy();
    expect(englishOnScreen('safety')).toEqual([]);

    answer = () => 'never';
    await fireEvent.press(screen.getByLabelText(T.refresh));
    await act(async () => { jest.advanceTimersByTime(10_000); });
    expect(screen.getByText('Hội An')).toBeTruthy();
    expect(screen.getByText(T.old)).toBeTruthy();
    expect(englishOnScreen('safety')).toEqual([]);
  });
});
