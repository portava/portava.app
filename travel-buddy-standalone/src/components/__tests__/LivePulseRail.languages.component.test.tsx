/**
 * The live plans on the home screen in Vietnamese and in Arabic. The server's state words stay English on the wire: the
 * filters, the colours and the counts are chosen by them, and none of them may stand on the screen.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';
import type { UseLivePulseResult } from '../../hooks/useLivePulse.ts';

jest.mock('../../context/LocationContext.tsx', () => ({ ...jest.requireActual('../../context/LocationContext.tsx'), useLocationContext: () => ({ openCityPicker: jest.fn() }) }));

const plan = (id: string, item_type: string, status_label: string, title: string, status_text?: string) =>
  ({ id, item_id: id, item_type, status_label, status_text, title, subtitle: null, people_count: null, reason_labels: [], primary_action: null, secondary_action: null });

const WORDS = {
  vi: { heading: 'Nhịp sống trực tiếp', tonight: 'Tối nay', all: 'Hiện tất cả', event: 'SỰ KIỆN', trip: 'CHUYẾN ĐI', summary: '1 sắp bắt đầu · 1 tối nay', filters: ['Tất cả', 'Bây giờ', 'Sắp bắt đầu', 'Tối nay', 'Chuyến đi của tôi', 'Gần tôi', 'Yêu cầu', 'Bạn đồng hành'] },
  ar: { heading: 'النبض المباشر', tonight: 'الليلة', all: 'عرض الكل', event: 'فعالية', trip: 'رحلة', summary: 'خطة واحدة تبدأ قريبًا · خطة واحدة الليلة', filters: ['الكل', 'الآن', 'يبدأ قريبًا', 'الليلة', 'رحلتي', 'بالقرب مني', 'الطلبات', 'الرفقاء'] },
} as const;

describe.each(['vi', 'ar'] as const)('live plans in %s', (locale) => {
  const app = inLanguage(locale, () => require('../LivePulseRail.tsx') as typeof import('../LivePulseRail.tsx'));
  const words = WORDS[locale];

  it('filters by what the server says and shows it in the language', async () => {
    const { LivePulseRail, render, screen, fireEvent, englishOnScreen } = app();
    const pulse = {
      items: [plan('e1', 'event', 'Tonight', 'Đêm nhạc Trịnh', words.tonight), plan('t1', 'trip', 'Starting Soon', 'Hội An', words.filters[2])],
      loading: false, error: null, sessionId: null, refresh: jest.fn(), dismiss: jest.fn(), changeContext: jest.fn(),
    } as unknown as UseLivePulseResult;
    await render(<LivePulseRail pulse={pulse} />);
    for (const filter of words.filters) expect(screen.getByRole('button', { name: filter })).toBeTruthy();
    for (const kind of [words.event, words.trip]) expect(screen.getByText(kind)).toBeTruthy();
    expect(englishOnScreen('posts')).toEqual([]);

    await fireEvent.press(screen.getByRole('button', { name: words.tonight }));
    expect(screen.getByText('Đêm nhạc Trịnh')).toBeTruthy();
    expect(screen.queryByText('Hội An')).toBeNull();

    // No request is waiting: the filter is empty, and "Show all" brings both plans back.
    await fireEvent.press(screen.getByRole('button', { name: words.filters[6] }));
    expect(screen.queryByText('Đêm nhạc Trịnh')).toBeNull();
    expect(englishOnScreen('posts')).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: words.all }));
    expect(screen.getByText('Hội An')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: words.heading }));
    expect(screen.getByText(words.summary)).toBeTruthy();
    expect(englishOnScreen('posts')).toEqual([]);
  });
});
