import React from 'react';
import { inLanguage } from '../testing/inLanguage.ts';

const TRY_AGAIN = { vi: 'Thử lại', ar: 'إعادة المحاولة', ko: '다시 시도', zh: '重试', es: 'Reintentar', pt: 'Tentar novamente', fr: 'Réessayer', ja: '再試行', th: 'ลองอีกครั้ง' };

// Several languages in one file: parts that load only when they are first used must belong to the run of their own describe.
describe.each(Object.keys(TRY_AGAIN) as (keyof typeof TRY_AGAIN)[])('a screen in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../../components/ui/ErrorState.tsx') as typeof import('../../components/ui/ErrorState.tsx'),
    ...require('../index.ts') as typeof import('../index.ts'),
  }));

  it('speaks its language, also in what is read aloud, and can be used', async () => {
    const { ErrorState, render, screen, fireEvent, englishOnScreen } = app();
    const retry = jest.fn();
    await render(<ErrorState message="Đà Nẵng" onRetry={retry} />);
    expect(englishOnScreen('ui')).toEqual([]);
    await fireEvent.press(screen.getByText(TRY_AGAIN[locale]));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('finds the English that is left, and nothing of what people wrote themselves', async () => {
    const { render, tr, englishOnScreen } = app();
    const { Pressable, Text } = require('react-native') as typeof import('react-native');
    await render(<Pressable accessibilityLabel="Cancel"><Text>Save</Text><Text>Something of their own</Text><Text>{tr('common.done')}</Text></Pressable>);
    expect(englishOnScreen()).toEqual(['Cancel', 'Save']);
  });

  it('refuses to call an empty screen or an unknown language file clean', async () => {
    const { render, tr, englishOnScreen } = app();
    const { Text } = require('react-native') as typeof import('react-native');
    await render(<Text />);
    expect(() => englishOnScreen()).toThrow('Nothing is on the screen');
    await render(<Text>{tr('common.save')}</Text>);
    expect(() => englishOnScreen('noSuchArea')).toThrow('no language file');
  });
});
