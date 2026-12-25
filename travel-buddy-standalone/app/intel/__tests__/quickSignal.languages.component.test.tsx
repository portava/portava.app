/**
 * Quick Signal in Vietnamese and Arabic.
 *
 * The answers are the server's own words ("packed", "10-20", "hip_hop"). The buttons show them in the person's
 * language; the report must still carry them as they are, or the server refuses it (lib/quickSignal.ts there).
 * Only `fetch` is faked, so the bodies below are what really leaves the phone.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';
import { shownText } from '../../../src/i18n/testing/shownText.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';

const PLACE = '11111111-1111-4111-8111-111111111111';

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ subjectId: '11111111-1111-4111-8111-111111111111', subjectName: 'Bar Sông Hàn', venue: 'nightlife' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the native haptics module is absent under jest.
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined),
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Error: 'error', Warning: 'warning' },
}));
// NOTE: intentional stubs — flags, position and consent have tests of their own.
jest.mock('../../../src/hooks/useIntelPrompts', () => ({
  useIntelPrompts: () => ({ captureEnabled: true, safeReturnActive: false, trailEnabled: true }),
}));
jest.mock('../../../src/services/location', () => ({
  getCurrentGps: jest.fn().mockResolvedValue({ granted: false, lat: null, lng: null }),
}));
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: async () => 'token',
}));
jest.mock('../../../src/services/intelConsent', () => ({
  ...jest.requireActual('../../../src/services/intelConsent'),
  readIntelConsent: async () => ({
    status: 'ok',
    state: { enabled: true, consentVersion: 'v1', consentedAt: '2026-09-01T00:00:00Z', withdrawnAt: null, currentDisclosureVersion: 'v1' },
  }),
}));

const TEXTS = {
  vi: {
    title: 'Cuộc sống về đêm · Tín hiệu nhanh', titleEnd: /Tín hiệu nhanh$/, withWhom: 'Chỉ mình tôi', connection: 'Tôi làm việc ở đây', sent: 'Đã gửi',
    answers: ['Chật kín', 'Đang đông nhất', '10–20 phút', 'Bị từ chối', 'Hip-hop'],
    refused: 'Chưa gửi được — chạm để thử lại.',
  },
  ar: {
    title: 'الحياة الليلية · إشارة سريعة', titleEnd: /إشارة سريعة$/, withWhom: 'أنا فقط', connection: 'أعمل هنا', sent: 'تم الإرسال',
    answers: ['مكتظ', 'في ذروته', '10–20 دقيقة', 'لا يُسمح بالدخول', 'هيب هوب'],
    refused: 'تعذّر الإرسال — يُرجى النقر لإعادة المحاولة.',
  },
};
/** What an English phone sends for the same five answers. */
const REPORTS = [
  { context: 'arrival', option: 'packed', zoneId: null },
  { context: 'inside', option: 'peaking', zoneId: null },
  { context: 'entrance', option: '10-20', zoneId: null },
  { claimType: 'access.walk_in', value: { accepted: false } },
  { claimType: 'music.current', value: { genre: 'hip_hop' }, zoneId: null },
];

/** Without the invisible marks that keep a value in its place in Arabic. */
const plain = (text: string) => text.replace(/[\u2066-\u2069\u200e\u200f]/g, '');

describe.each(['vi', 'ar'] as const)('Quick Signal in %s', (locale) => {
  const app = inLanguage(locale, () => ({ Screen: (require('../quick-signal') as typeof import('../quick-signal')).default }));
  const T = TEXTS[locale];
  let sent: { path: string; body: Record<string, unknown> }[];
  let answer: { status: number; body: unknown };
  const realFetch = global.fetch;

  beforeEach(() => {
    sent = [];
    answer = { status: 201, body: { observation: null } };
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      sent.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
    }) as unknown as typeof fetch;
  });
  afterEach(() => { global.fetch = realFetch; });

  it('asks and offers every answer in the language, and reports the same words as in English', async () => {
    const { Screen, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    await render(<Screen />);
    await screen.findByTestId('intel-party-size');
    expect(plain(shownText(screen.getByText(T.titleEnd)))).toBe(T.title);
    expect(englishOnScreen('intel')).toEqual([]);

    await fireEvent.press(screen.getByText(T.withWhom));
    await fireEvent.press(screen.getByText(T.connection));
    for (const [i, word] of T.answers.entries()) {
      await fireEvent.press(screen.getByText(word));
      await waitFor(() => expect(screen.getAllByText(T.sent)).toHaveLength(i + 1));
    }

    expect(sent.map((s) => s.path)).toEqual(REPORTS.map(() => '/api/v1/intel/observations'));
    expect(sent.map((s) => s.body)).toEqual(REPORTS.map((report) => ({
      ...report, subjectId: PLACE, observedAt: expect.any(String), visibility: 'private', partySize: 'just_me', commercialDisclosure: 'employee',
    })));
    expect(englishOnScreen('intel')).toEqual([]);
  });

  it('says in the language that a report did not arrive', async () => {
    const { Screen, render, screen, fireEvent, englishOnScreen } = app();
    answer = { status: 500, body: { error: 'db_error' } };
    await render(<Screen />);
    await fireEvent.press(await screen.findByText(T.answers[0]));
    expect(await screen.findByText(T.refused)).toBeTruthy();
    expect(englishOnScreen('intel')).toEqual([]);
  });
});
