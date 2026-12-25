/** Where the lines of a Korean and of a Japanese text end on an iPhone (readingAlignment.ts). */
import React from 'react';
import { inLanguage } from '../testing/inLanguage.ts';

describe.each([['ko', 'hangul-word'], ['ja', 'standard']] as const)('a line of %s', (locale, how) => {
  const app = inLanguage(locale, () => { require('../readingAlignment.ts'); return {}; });

  it('ends where the labels of the phone end theirs, unless a text says otherwise', async () => {
    const { render, screen } = app();
    const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
    await render(<><Text testID="plain" style={{ color: 'red' }}>내 여권</Text><Text testID="own" lineBreakStrategyIOS="none">내 여권</Text></>);
    expect(['plain', 'own'].map((id) => screen.getByTestId(id).props.lineBreakStrategyIOS)).toEqual([how, 'none']);
    expect(StyleSheet.flatten(screen.getByTestId('plain').props.style)).toMatchObject({ color: 'red' });
  });
});
