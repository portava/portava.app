/** Where the lines of a Korean text end on an iPhone (readingAlignment.ts). */
import React from 'react';
import { inLanguage } from '../testing/inLanguage.ts';

const { render, screen } = inLanguage('ko');

it('is between two words, unless a text says otherwise', async () => {
  require('../readingAlignment.ts');
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  await render(<><Text testID="plain" style={{ color: 'red' }}>내 여권</Text><Text testID="own" lineBreakStrategyIOS="none">내 여권</Text></>);
  expect(['plain', 'own'].map((id) => screen.getByTestId(id).props.lineBreakStrategyIOS)).toEqual(['hangul-word', 'none']);
  expect(StyleSheet.flatten(screen.getByTestId('plain').props.style)).toMatchObject({ color: 'red' });
});
