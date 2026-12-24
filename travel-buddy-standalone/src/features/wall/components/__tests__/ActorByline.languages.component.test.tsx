/** The two times under a name, in the seconds between "just now" and the first full minute: nobody reads "0 minutes ago". */
import React from 'react';
import { inLanguage } from '../../../../i18n/testing/inLanguage.ts';

const NOW = Date.parse('2026-03-04T12:00:00.000Z');
const secondsAgo = (s: number) => new Date(NOW - s * 1000).toISOString();
beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { jest.restoreAllMocks(); });

const LINES = {
  en: ['Posted 0m', 'Posted 1m'], // English counts from 0
  vi: ['Vừa đăng', 'Đăng 1 phút trước'],
  ar: ['نُشر الآن', 'نُشر \u2068قبل دقيقة واحدة\u2069'],
} as const;

describe.each(['en', 'vi', 'ar'] as const)('the time of a post in %s', (locale) => {
  const app = inLanguage(locale, () => require('../objects/wallItemShared.tsx') as typeof import('../objects/wallItemShared.tsx'));

  it.each([[50, 0], [60, 1]])('%i seconds after posting', async (seconds, line) => {
    const { ActorByline, render, screen } = app();
    await render(<ActorByline publishedAt={secondsAgo(seconds)} />);
    expect(screen.getByText(LINES[locale][line])).toBeTruthy();
  });
});
