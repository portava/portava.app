/**
 * "Report an issue" with a booking sends a report to the safety team. Its button and its answer have words of their own:
 * the general "Report" means reporting a person in most languages.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'bk-1', bookingId: 'bk-1' }), useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'), useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), useBottomInset: () => 100,
}));
jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ isCurrent: () => true }),
}));

const BOOKING = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2026-10-10', startTime: '10:00', durationH: 2,
  groupSize: 1, city: 'Da Nang', category: 'city', notes: null, totalUsd: 60, status: 'in_progress', cancelledAt: null, confirmedAt: null,
  completedAt: null, startedAt: new Date(Date.now() - 600_000).toISOString(), travelerName: 'Tess', createdAt: '', updatedAt: '', routePlan: [], telegraphThreadId: null,
};
const SAID = {
  en: ['Report an issue', 'Report', 'Report submitted'], vi: ['Báo cáo vấn đề', 'Gửi báo cáo', 'Đã gửi báo cáo'],
  ko: ['문제 신고', '신고 보내기', '신고를 보냈어요'], zh: ['报告问题', '提交报告', '报告已提交'],
};
const original = global.fetch;
let reported: unknown[];
beforeEach(() => {
  reported = [];
  global.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.endsWith('/report')) reported.push(JSON.parse(String(init.body)));
    return { ok: true, status: 200, json: async () => ({ booking: BOOKING, requests: [BOOKING], ok: true }) };
  }) as never;
});
afterEach(() => { global.fetch = original; jest.restoreAllMocks(); });

describe.each(['en', 'vi', 'ko', 'zh'] as const)('a report about a booking, in %s', (locale) => {
  const app = inLanguage(locale, () => ({ Active: (require('../active') as typeof import('../active')).default }));

  it('is sent with its own button and answered in its own words', async () => {
    const { Active, render, screen, fireEvent, act } = app();
    const { Alert } = require('react-native') as typeof import('react-native');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const [open, send, sent] = SAID[locale];
    await render(<Active />);
    await fireEvent.press(await screen.findByText(open!));
    const [title, , buttons] = alert.mock.calls.at(-1)!;
    expect([title, buttons!.at(-1)!.text]).toEqual([open, send]);
    await act(async () => { await buttons!.at(-1)!.onPress!(); });
    expect(alert.mock.calls.at(-1)![0]).toBe(sent);
    expect(reported).toEqual([expect.objectContaining({ reason: 'safety_concern' })]);
  });
});
