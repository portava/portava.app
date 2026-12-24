/**
 * The place screen's live answers in Vietnamese and Arabic: the server's codes in words, and the same requests as in
 * English. Only `fetch` is faked. West of UTC, because the server names the hour of a usual pattern in UTC and the
 * screen must show it on the phone's clock.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import { shownText } from '../../../i18n/testing/shownText.ts';

process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://sb.test';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const PLACE = '88888888-bbbb-4bbb-8bbb-888888888888';
const SESSION = 'abababab-0000-4000-a000-000000000001';
const LATER = '2099-01-01T12:00:00Z';
const TRUTH = { truthClass: 'corroborated', confidence: 'high', freshness: 'recent', coverage: 'several' };

const load = () => ({
  ...require('../PlaceLivePanel.tsx') as typeof import('../PlaceLivePanel.tsx'),
  ...require('../placeLive.ts') as typeof import('../placeLive.ts'),
  ...require('../liveApi.ts') as typeof import('../liveApi.ts'),
});
/** Without the invisible marks that keep a value in its place in Arabic. */
const plain = (text: string) => text.replace(/[\u2066-\u2069\u200e\u200f]/g, '');

const TEXTS = {
  vi: {
    says: 'Bây giờ là lúc thích hợp.', // the server's own sentence, already in the language of the request
    decision: 'Đi ngay', grounding: 'Dựa trên: nhiều nguồn xác nhận · gần đây · độ phủ vừa',
    claim: /: đông \(nhiều nguồn xác nhận, gần đây\)$/, wait: /: 10–20 phút \(nhiều nguồn xác nhận, gần đây\)$/,
    pulse: 'đông 60% · vắng 40% trên 3 địa điểm', going: 'Tôi sẽ đi', asExpected: 'Đúng như mong đợi', thanks: 'Cảm ơn bạn — đã ghi nhận.',
    failed: 'Không thể tải quy luật thường thấy của địa điểm này — db_error. Đây không phải là câu trả lời trống, mà là không đọc được dữ liệu.',
  },
  ar: {
    says: 'الوقت مناسب الآن.',
    decision: 'الذهاب الآن', grounding: 'استنادًا إلى: أكّدته عدة مصادر · حديث · التغطية: متوسطة',
    claim: /: مزدحم \(أكّدته عدة مصادر، حديث\)$/, wait: /: 10–20 دقيقة \(أكّدته عدة مصادر، حديث\)$/,
    pulse: 'مزدحم 60% · هادئ 40% — في 3 أماكن', going: 'سأذهب', asExpected: 'كما هو متوقع', thanks: 'شكرًا — تم التسجيل.',
    failed: 'تعذّر تحميل النمط المعتاد لهذا المكان — db_error. هذه ليست إجابة فارغة، بل تعذّرت قراءتها.',
  },
};

describe.each(['vi', 'ar'] as const)('the live answers of a place in %s', (locale) => {
  const app = inLanguage(locale, load);
  const T = TEXTS[locale];
  let writes: { path: string; body: unknown }[];
  const realFetch = global.fetch;

  beforeEach(() => {
    writes = [];
    app()._setLiveTestToken(async () => 'token');
    const answers: [RegExp, number, unknown][] = [
      [/^\/api\/compass\/decision$/, 200, { ok: true, subjectId: PLACE, decision: 'GO_NOW', reasons: ['interception_unknown'], grounding: TRUTH, summary: T.says, interception: {}, confirmation: null, liveIntelligenceReadable: true }],
      [/\/live-state$/, 200, { state: 'live', valid_until: LATER, truth: TRUTH, live_read_failed: false, claims: [
        { claimType: 'crowd.level', value: { level: 'busy' }, truth: TRUTH }, { claimType: 'queue.wait', value: { minMinutes: 10, maxMinutes: 20 }, truth: TRUTH },
      ] }],
      [/\/typical-patterns$/, 503, { error: 'db_error' }],
      [/\/neighborhoods\/.*\/pulse$/, 200, { pulse: { exposable: true, reason: '', subjectCount: 3, levels: { busy: 0.6, quiet: 0.4 } } }],
      [/\/experience-sessions\/open$/, 200, { ok: true, session: null, refusal: null }],
      [/\/intel\/opportunities$/, 200, { ok: true, liveIntelligenceReadable: true, opportunities: [{ subjectId: PLACE, kind: 'go_now', window: { expiresAt: LATER } }], refusals: [] }],
      [/\/from-opportunity$/, 201, { ok: true, session: { session_id: SESSION, subject_id: PLACE, opportunity_kind: 'go_now', opened_at: LATER, expires_at: LATER } }],
      [/\/close$/, 200, { ok: true, state: 'closed', calibrated: false }],
    ];
    global.fetch = jest.fn(async (raw: string, init: RequestInit = {}) => {
      const path = new URL(raw).pathname;
      if (init.method === 'POST') writes.push({ path, body: JSON.parse(String(init.body)) });
      const [, status, body] = answers.find(([route]) => route.test(path))!;
      return { ok: status < 300, status, json: async () => body };
    }) as unknown as typeof fetch;
  });
  afterEach(() => { global.fetch = realFetch; app()._setLiveTestToken(null); });

  it('says in the language what the server answered in codes, and sends the same as in English', async () => {
    const { PlaceLivePanel, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    await render(<PlaceLivePanel placeId={PLACE} neighborhood="Hải Châu" />);
    expect(shownText(await screen.findByTestId('place-decision-word'))).toBe(T.decision);
    expect(plain(shownText(screen.getByTestId('place-decision-grounding')))).toBe(T.grounding);
    expect(plain(shownText(await screen.findByTestId('place-pulse-levels')))).toBe(T.pulse);
    const lines = screen.getByTestId('place-live-state').queryAll((node) => node.type === 'Text').map((node) => plain(shownText(node)));
    expect(lines.filter((line) => T.claim.test(line))).toHaveLength(1);
    expect(lines.filter((line) => T.wait.test(line))).toHaveLength(1);
    // What could not be read says so, with its own words for what is missing.
    expect(plain(shownText(screen.getByTestId('place-typical-failed').queryAll((node) => node.type === 'Text')[0]!))).toBe(T.failed);
    expect(englishOnScreen('intel')).toEqual([]);

    await fireEvent.press(await screen.findByText(T.going));
    await screen.findByTestId('place-session-open');
    expect(englishOnScreen('intel')).toEqual([]);
    await fireEvent.press(screen.getByText(T.asExpected));
    await waitFor(() => expect(shownText(screen.getByTestId('place-session-note'))).toBe(T.thanks));
    expect(writes).toEqual([
      { path: '/api/intel/experience-sessions/from-opportunity', body: { subjectId: PLACE, surface: 'place' } },
      { path: `/api/intel/experience-sessions/${SESSION}/close`, body: { outcome: 'same', surface: 'place' } },
    ]);
  });
});

describe.each([
  ['en', ['Tue 10:00 — crowd level usually packed (provisional confidence)', 'Mon 19:00 — queue wait usually 10–20 min']],
  ['vi', ['Thứ 3 10:00 — thường chật kín (độ chắc chắn: tạm thời)', 'Thứ 2 19:00 — thường 10–20 phút']],
  ['ar', ['الثلاثاء 10:00 ص — عادةً مكتظ (مستوى التأكد: مبدئي)', 'الاثنين 07:00 م — عادةً 10–20 دقيقة']],
] as const)('a usual pattern in %s', (locale, expected) => {
  const app = inLanguage(locale, load);

  it('names the day and the hour of the phone, eight hours behind the hours of the server', () => {
    const lines = app().typicalLines([
      { claim_family: 'queue.wait', pattern_kind: 'weekly', time_band: 'hour_03', dow: 2, value: { minMinutes: 10, maxMinutes: 20 }, band: '' },
      { claim_family: 'crowd.level', pattern_kind: 'weekly', time_band: 'hour_18', dow: 2, value: { level: 'packed' }, band: 'provisional' },
    ], new Date('2026-12-15T12:30:00Z')); // a Tuesday
    // The name of what is measured ("mức độ đông: ") is a word of the language file `codes`, not checked here.
    expect(lines.map((line) => plain(line).replace(/— [^:]+: /, '— '))).toEqual(expected);
  });
});
