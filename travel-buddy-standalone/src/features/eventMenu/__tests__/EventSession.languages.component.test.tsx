/**
 * A time that cannot be read is refused with the sentence of its field, not with the general "choose a valid …" around
 * the name of a field: the word for a field changes inside a sentence.
 */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const NOW = Math.floor(Date.now() / 1000);
const SAVED = {
  id: id(1), session_id: id(2), origin: id(3), origin_name: 'Han Market', starts_s: NOW + 3600, ends_s: NOW + 7200, until_s: NOW + 7200,
  party: 2, budget_minor: 5000, currency: 'USD', menu_size: 4, interests: {}, requirements: [], share_access: false, hidden_ids: [],
};
const mockFetch = jest.fn(async (_path: string, _options: { method?: string }) => ({ ok: true, status: 200, json: async () => ({ nextCommand: id(4), current: SAVED, origins: [] }) }));
// NOTE: the one door of this form to the network.
jest.mock('../../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: (path: string, options: { method?: string }) => mockFetch(path, options) }));
// NOTE: who is signed in; nothing else of it is used here.
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }) }));

const SAID = {
  vi: { start: 'Hãy chọn giờ bắt đầu hợp lệ.', back: 'Hãy chọn hạn quay về hợp lệ.' },
  ko: { start: '올바른 시작 시간을 선택하세요.', back: '돌아올 시각을 올바르게 선택하세요.' },
  ar: { start: 'يُرجى اختيار وقت بداية صحيح.', back: 'يُرجى اختيار آخر موعد صحيح للعودة.' },
};

describe.each(['vi', 'ko', 'ar'] as const)('event preferences in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../EventSession.tsx') as typeof import('../EventSession.tsx'), ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));

  it('names the time that is wrong, and saves nothing', async () => {
    const { EventSession, tr, render, screen, fireEvent, englishOnScreen } = app();
    await render(<EventSession scope={{ surface: 'pulse', city: 'Da Nang' }} zone="Asia/Ho_Chi_Minh" onPublished={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: tr('events.eventPreferences') }));
    const [startTime, returnTime] = await screen.findAllByPlaceholderText('HH:MM');
    const save = () => fireEvent.press(screen.getByRole('button', { name: tr('events.saveEventPreferences') }));

    await fireEvent.changeText(returnTime!, '99:99');
    await save();
    expect(screen.getByText(SAID[locale].back)).toBeTruthy();

    await fireEvent.changeText(startTime!, '99:99');
    await save();
    expect(screen.getByText(SAID[locale].start)).toBeTruthy();
    expect(englishOnScreen('events', 'itinerary')).toEqual([]);
    expect(mockFetch.mock.calls.some(([, options]) => options.method === 'POST')).toBe(false);
  });
});
