import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { LayoverPhraseOptions } from '../LayoverPhraseOptions.tsx'; import { inLanguage } from '../../../i18n/testing/inLanguage.ts';
test('the traveller can choose another cached language and see the named stop in that language', async () => {
  const english = { key: 'please_help', english: 'Please help me.', local: 'Please help me.' };
  await render(<LayoverPhraseOptions set={{ language: 'en', languageName: 'English', phrases: [english], languageOptions: [
    { language: 'en', languageName: 'English', phrases: [english], stops: [] },
    { language: 'fr', languageName: 'French', phrases: [{ ...english, local: "Aidez-moi, s'il vous plaît." }], stops: [{ stopTitle: 'Garden', phrases: [{ key: 'where_is_stop', english: 'Where is Garden?', local: 'Où se trouve Garden ?' }] }] },
  ] }} />);
  await fireEvent.press(screen.getByTestId('layover-phrase-language-fr'));
  expect(screen.getByText('Où se trouve Garden ?')).toBeTruthy();
  expect(screen.getByText('Where is Garden?')).toBeTruthy();
  expect(screen.getByText('Place names are unchanged. Native-speaker review is pending.')).toBeTruthy();
});
describe('in Vietnamese', () => {
  const app = inLanguage('vi', () => require('../LayoverPhraseOptions.tsx') as typeof import('../LayoverPhraseOptions.tsx'));
  test('a phrase is explained in the language of the app, by the server when this version does not know the sentence', async () => {
    const { LayoverPhraseOptions: Options, render: draw, screen: view } = app();
    const help = { key: 'please_help', english: 'Please help me.', local: '助けてください。' };
    const newer = { key: 'a_newer_sentence', english: 'I am late.', local: '遅れています。', meaning: 'Tôi bị trễ.' };
    await draw(<Options set={{ language: 'ja', languageName: 'Japanese', phrases: [help, newer], languageOptions: [{ language: 'ja', languageName: 'Japanese', phrases: [help, newer], stops: [] }] }} />);
    for (const text of [help.local, 'Xin hãy giúp tôi.', newer.local, newer.meaning]) expect(view.getByText(text)).toBeTruthy();
    for (const text of [help.english, newer.english]) expect(view.queryByText(text)).toBeNull();
  });
});
