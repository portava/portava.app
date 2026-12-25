/** A weekday without opening hours is closed all day. Many languages have another word for that than for "closed now". */
import React from 'react';
import { inLanguage } from '../../../i18n/testing/inLanguage.ts';

const MONDAY_ONLY = [{ dayOfWeek: 1, open: '09:00', close: '18:00' }] as never;

describe.each([['en', 'Closed'], ['vi', 'Nghỉ'], ['ko', '휴무'], ['zh', '休息']] as const)('the hours of a place in %s', (locale, dayOff) => {
  const app = inLanguage(locale, () => ({
    ...require('../PlaceInfoSection.tsx') as typeof import('../PlaceInfoSection.tsx'), ...require('../../../i18n/index.ts') as typeof import('../../../i18n/index.ts'),
  }));

  it('say which days it does not open', async () => {
    const { PlaceInfoSection, tr, render, screen, fireEvent } = app();
    await render(<PlaceInfoSection openingHours={MONDAY_ONLY} />);
    await fireEvent.press(screen.getByRole('button', { name: tr('discovery.expandOpeningHours') }));
    expect(screen.getAllByText(dayOff)).toHaveLength(6);
  });
});
