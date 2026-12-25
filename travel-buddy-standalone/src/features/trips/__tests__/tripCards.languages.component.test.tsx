/**
 * Two cards of a running trip in Vietnamese and in Arabic: they speak the language, also in what is read aloud, and
 * what a press sends and does is what it sends and does in English.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import { shownText } from '../../../i18n/testing/shownText.ts';
import type { DecisionRead } from '../planning/tripDecisions.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://sb.test';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const TRIP = '11111111-2222-4333-8444-555555555555';
const MARKS = /[\u200e\u200f\u2066-\u2069]/g;
const plain = (element: Parameters<typeof shownText>[0]) => shownText(element).replace(MARKS, '');

const OPTION = 'w1:saved:3';
const FREE = {
  projectionSchemaVersion: 1, sourceTripVersion: 7, freshness: 'live', conflicts: [], reading: '', tripBounds: { timezone: 'Asia/Ho_Chi_Minh' },
  windows: [{ id: 'w1', beginsAt: '2026-09-29T06:00:00Z', endsAt: '2026-09-29T10:00:00Z', durationMinutes: 240, certified: false, confidence: 'LOW', requiredDestination: { commitmentId: 'c1', arriveBy: '2026-09-29T10:30:00Z' } }],
};
const OPTIONS = {
  projectionSchemaVersion: 1, sourceTripVersion: 7, freshness: 'live', reading: '', attention: { mode: 'NORMAL' },
  windows: [{ windowId: 'w1', executable: [{ id: OPTION, windowId: 'w1', name: 'Ngũ Hành Sơn', verdict: 'EXECUTABLE', arriveAt: '2026-09-29T06:30:00Z', leaveBy: '2026-09-29T09:00:00Z', stayMinutes: 150, explanation: [] }], uncertain: [], notExecutable: [] }],
};

const VOTES: DecisionRead = {
  state: 'ok',
  board: {
    tripId: TRIP, asOf: 'x', goals: [], decisionTasks: [], risks: [], tallyFailures: 0, recommendations: [], elementRisks: [],
    proposals: [{
      id: 'p1', type: 'stage_change', status: 'pending', decisionRule: 'majority', proposedBy: 'u2', expiresAt: null, payload: { title: 'Bún chả 19:00' }, myVote: null,
      tally: { found: true, decision_rule: 'majority', electorate: 3, yes: 1, no: 0, abstain: 0, cast: 1, majority_met: false },
    }],
  } as unknown as Extract<DecisionRead, { state: 'ok' }>['board'],
};

const SAYS = {
  vi: {
    window: 'Thứ 3, 29 thg 9, 13:00–17:00 · 4 giờ (ước tính)', next: 'Sau đó có mặt ở việc có giờ cố định tiếp theo chậm nhất 17:30',
    add: 'Thêm vào kế hoạch', added: 'Đã thêm vào kế hoạch của bạn (dự kiến).',
    tally: '1 có · 0 không · 0 phiếu trắng – 1/3 người đã bỏ phiếu', yes: 'Có', voted: 'Đã ghi nhận phiếu', typed: 'Đi Hội An sớm hơn',
  },
  ar: {
    window: 'الثلاثاء، 29 سبتمبر، 1:00 م–5:00 م · 4 ساعات (تقديري)', next: 'ثم يجب الحضور إلى موعدك الثابت التالي بحلول 5:30 م',
    add: 'إضافة إلى الخطة', added: 'تمت الإضافة إلى خطتك (بشكل مبدئي).',
    tally: 'نعم: 1 · لا: 0 · امتناع: 0 — صوّت 1 من أصل 3', yes: 'نعم', voted: 'تم تسجيل الصوت', typed: 'الذهاب إلى هوي آن مبكرًا',
  },
};

describe.each(['vi', 'ar'] as const)('the cards of a trip in %s', (locale) => {
  const says = SAYS[locale];
  const app = inLanguage(locale, () => ({
    ...require('../opportunities/TripFreeTimeCard.tsx') as typeof import('../opportunities/TripFreeTimeCard.tsx'),
    ...require('../planning/TripBallotsCard.tsx') as typeof import('../planning/TripBallotsCard.tsx'),
    ...require('../../live/liveApi.ts') as typeof import('../../live/liveApi.ts'),
  }));

  it('free time: an option is added once, and its button goes away', async () => {
    const { TripFreeTimeCard, _setLiveTestToken, render, screen, fireEvent, englishOnScreen } = app();
    const sent: { path: string; body: unknown }[] = [];
    _setLiveTestToken(async () => 'tok');
    (global as { fetch: unknown }).fetch = jest.fn(async (raw: string, init: RequestInit = {}) => {
      const { pathname: path } = new URL(raw);
      if (init.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) });
      const body = init.method === 'POST' ? { ok: true, duplicate: false } : path.includes('/gaps') ? { data: { windows: [] } } : { ...(path.endsWith('/opportunities') ? OPTIONS : FREE), generatedAt: new Date().toISOString() };
      return { ok: true, status: 200, json: async () => body };
    });
    await render(<TripFreeTimeCard tripId={TRIP} />);
    const window = await screen.findByTestId('trip-window-w1');
    const lines = window.children.map((line) => (typeof line === 'string' ? line : plain(line)));
    expect(lines).toEqual(expect.arrayContaining([says.window, says.next]));
    const zone = plain(screen.getByTestId('trip-free-zone'));
    expect(zone).toMatch(/Ho Chi Minh/); expect(zone).not.toMatch(/\/|بتوقيت.*بتوقيت/); // the city, not the name of the zone, and "time of" only once
    expect(englishOnScreen('tripLive')).toEqual([]);

    await fireEvent.press(screen.getByText(says.add));
    expect(plain(await screen.findByTestId(`trip-window-option-${OPTION}-result`))).toBe(says.added);
    expect(screen.queryByTestId(`trip-window-option-${OPTION}-add`)).toBeNull();
    expect(sent).toEqual([{ path: `/api/trips/${TRIP}/opportunities/${encodeURIComponent(OPTION)}/accept`, body: {} }]);
    expect(englishOnScreen('tripLive')).toEqual([]);
    _setLiveTestToken(null);
  });

  it('votes: a ballot and a new proposal carry codes and the typed words, not the words on the buttons', async () => {
    const { TripBallotsCard, render, screen, fireEvent, englishOnScreen } = app();
    const recorded = { state: 'recorded' as const, duplicate: false };
    const cast = jest.fn(async (..._: unknown[]) => recorded);
    const propose = jest.fn(async (..._: unknown[]) => ({ ...recorded, id: 'p2' }));
    await render(<TripBallotsCard tripId={TRIP} isOwner={false} load={async () => VOTES} cast={cast} propose={propose} />);
    expect(plain(await screen.findByTestId('ballot-tally-p1'))).toBe(says.tally);
    await fireEvent.press(screen.getByText(says.yes));
    expect(await screen.findByText(says.voted)).toBeTruthy();
    expect(cast.mock.calls).toEqual([[TRIP, 'p1', 'yes', expect.stringMatching(/^ballot:p1:yes:/)]]);

    await fireEvent.press(screen.getByTestId('proposal-compose-open'));
    await fireEvent.changeText(screen.getByTestId('proposal-title'), says.typed);
    await fireEvent.press(screen.getByTestId('proposal-type-stage_change'));
    await fireEvent.press(screen.getByTestId('proposal-rule-majority'));
    expect(englishOnScreen('tripPayments')).toEqual([]);
    await fireEvent.press(screen.getByTestId('proposal-compose-submit'));
    await screen.findByTestId('proposal-compose-recorded');
    expect(propose.mock.calls[0]).toEqual([TRIP, { proposalType: 'stage_change', decisionRule: 'majority', title: says.typed, rationale: '', impactSummary: '' }, expect.any(String)]);
    expect(englishOnScreen('tripPayments')).toEqual([]);
  });
});
