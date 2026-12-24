/**
 * The passport in Vietnamese and Arabic: other words on the screen, and the same thing stored, sent and opened. Every
 * case runs in English too, so that "the same" is seen here and not assumed.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
import type { SharedContextProjection } from '../../../services/passportSharedContext.ts';

jest.mock('../../../lib/supabase.ts', () => ({ ...jest.requireActual('../../../lib/supabase.ts'), isSupabaseConfigured: true }));
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const WORDS = {
  en: { tonight: 'Available Tonight · 8 PM – 1 AM', nightlife: 'Nightlife', tuesday: 'Tue Evening', set: 'Set Availability', done: 'Availability set', seen: 'Who sees it: Everyone', trips: 'Trips' },
  vi: { tonight: 'Rảnh tối nay · 20:00 – 1:00', nightlife: 'Cuộc sống về đêm', tuesday: 'Tối Thứ Ba', set: 'Đặt lịch rảnh', done: 'Đã đặt lịch rảnh', seen: 'Ai thấy được: Mọi người', trips: 'Chuyến đi' },
  ar: { tonight: 'متاح الليلة · 8 م – 1 ص', nightlife: 'الحياة الليلية', tuesday: '\u2068الثلاثاء\u2069، \u2068مساءً\u2069', set: 'تحديد أوقات التوفّر', done: 'تم تحديد أوقات التوفّر', seen: 'من يرى ذلك: الجميع', trips: 'الرحلات' },
};
/** What Compass is asked in the person's name. */
const ASKED = {
  en: "Mai and I have some overlap — we're both in Da Nang, we're both free tonight and we both like food, drinks. What are a few things we could do together that would fit both of us?",
  vi: 'Mai và tôi có một số điểm chung — cả hai chúng tôi đều ở Da Nang, tối nay cả hai đều rảnh và cả hai đều thích Ẩm thực, Đồ uống. Chúng tôi có thể cùng làm vài việc gì phù hợp với cả hai?',
  ar: 'بيني وبين Mai بعض القواسم المشتركة — كلانا في Da Nang، كلانا متفرغ الليلة وكلانا يحب الطعام، المشروبات. ما الأشياء التي يمكننا فعلها معًا وتناسب كلينا؟',
};

const at = (hours: number) => { const day = new Date(); day.setHours(hours, 0, 0, 0); return day.toISOString(); };
const WINDOW = {
  id: 'w1', userId: 'me', type: 'one_time', startAt: at(20), endAt: at(25), tripId: null, openToPlans: true, intents: ['Food'],
  groupPreference: null, maxTravelMinutes: 20, visibility: 'public', source: 'explicit', socialAvailability: 'open', expiresAt: null, createdAt: at(0), updatedAt: at(0),
};
const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let writes: Array<[string, string, unknown]>;

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://127.0.0.1:9';
  writes = [];
  global.fetch = (async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input);
    if (init.method && init.method !== 'GET') writes.push([init.method, pathname, JSON.parse(String(init.body))]);
    const body = pathname === '/api/me/availability' ? { weeklyDays: {}, openToMeet: false, strictMode: false, quickStatus: null } : { windows: [WINDOW], window: WINDOW, enabled: true };
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

describe.each(['en', 'vi', 'ar'] as const)('the passport in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    AvailabilityScreen: (require('../AvailabilityScreen.tsx') as typeof import('../AvailabilityScreen.tsx')).default,
    PassportStatsRow: (require('../../../components/passport/PassportIdentityCard.tsx') as typeof import('../../../components/passport/PassportIdentityCard.tsx')).PassportStatsRow,
    buildCompassPrompt: (require('../passportPlanHandoff.ts') as typeof import('../passportPlanHandoff.ts')).buildCompassPrompt,
    withoutMarks: (require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts')).withoutMarks,
  }));

  it('stores the same free time, whatever the choices are called', async () => {
    const { AvailabilityScreen, render, screen, fireEvent, englishOnScreen, withoutMarks } = app();
    await render(<AvailabilityScreen />);
    await fireEvent.press(await screen.findByLabelText(words.nightlife));
    await fireEvent.press(screen.getByLabelText(words.tuesday));
    const shown = screen.getAllByText(/./).map((line) => withoutMarks([line.props.children].flat().join('')));
    expect(shown).toEqual(expect.arrayContaining([words.tonight, words.seen]));
    if (locale !== 'en') expect(englishOnScreen('passport', 'profile')).toEqual([]);

    await fireEvent.press(screen.getByLabelText(words.set));
    await screen.findByText(words.done);
    expect(writes).toEqual([
      ['PATCH', '/api/me/availability', { weeklyDays: { tue: ['evening'] } }],
      ['PATCH', '/api/me/availability-windows/w1', expect.objectContaining({ openToPlans: true, intents: ['Food', 'Nightlife'], maxTravelMinutes: 20, socialAvailability: 'open', visibility: 'public' })],
    ]);
  });

  it('opens the trips from the number above the word', async () => {
    const { PassportStatsRow, render, screen, fireEvent } = app();
    const open = jest.fn();
    await render(<PassportStatsRow profile={{ id: 'me', username: 'me', tripCount: 2 } as never} isOwner onStatPress={open} />);
    await fireEvent.press(await screen.findByText(words.trips));
    expect(open).toHaveBeenCalledWith('Trips');
  });

  it('asks Compass in one whole sentence, without the invisible marks of the screen', () => {
    const shared = {
      viewerId: 'me', ownerId: 'mai', facts: [], summaryLabel: 'Good travel overlap',
      compassHandoff: { eligible: true, city: 'Da Nang', overlapWindow: { status: 'open', expiresAt: null }, sharedIntents: ['food', 'drinks'], reasons: [] },
    } satisfies SharedContextProjection;
    expect(app().buildCompassPrompt(shared, 'Mai')).toBe(ASKED[locale]);
  });
});
