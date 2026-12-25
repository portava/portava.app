/** The start of the app in a browser, drawn by react-native-web. */
import React from 'react';

// Expo's web build puts this in the place of react-native-web's own container, which has more around the app.
jest.mock('react-native-web/dist/exports/AppRegistry/AppContainer', () => ({
  __esModule: true,
  default: jest.requireActual('@expo/cli/static/shims/react-native-web/dist/cjs/exports/AppRegistry/AppContainer'),
}));

const entry = `../../../${(require('../../../package.json') as { main: string }).main}`;
const KEY = 'portava-language.json';

/** Opens the page with this in localStorage and draws one box, whose room is written as "start". */
async function openPage(choice: string | null) {
  localStorage.clear();
  if (choice) localStorage.setItem(KEY, JSON.stringify({ choice, restartedInto: null }));
  jest.resetModules();
  require(entry);
  // Written this way the web preset turns it into react-native-web, as it does with an import.
  const { AppRegistry, I18nManager, View }: typeof import('react-native') = require('react-native');
  const { act }: typeof import('react') = require('react');
  AppRegistry.registerComponent('main', () => () => <View testID="box" style={{ paddingStart: 12 }} />);
  const rootTag = document.body.appendChild(document.createElement('div'));
  await act(async () => { AppRegistry.runApplication('main', { rootTag }); });
  const { style } = rootTag.querySelector<HTMLElement>('[data-testid="box"]')!;
  const { lang, dir, style: { wordBreak } } = document.documentElement; document.documentElement.removeAttribute('style');
  return { lang, dir, ...(wordBreak && { wordBreak }), room: { left: style.paddingLeft, right: style.paddingRight }, navigation: I18nManager.getConstants().isRTL ? 'rtl' : 'ltr' };
}

const fetchBefore = globalThis.fetch;
afterEach(() => { globalThis.fetch = fetchBefore; document.body.innerHTML = ''; localStorage.clear(); jest.restoreAllMocks(); });

it('tells the page, the styles and the navigation which way the language runs', async () => {
  expect(await openPage('ar')).toEqual({ lang: 'ar', dir: 'rtl', room: { left: '', right: '12px' }, navigation: 'rtl' });
  expect(await openPage('vi')).toEqual({ lang: 'vi', dir: 'ltr', room: { left: '12px', right: '' }, navigation: 'ltr' });
});

it('says Simplified Chinese by its script, whose signs some browsers would else draw the Traditional way, and lets Korean lines end between words', async () => {
  expect(await openPage('zh')).toMatchObject({ lang: 'zh-Hans', dir: 'ltr' });
  expect(await openPage('ko')).toMatchObject({ lang: 'ko', dir: 'ltr', wordBreak: 'keep-all' });
  expect(await openPage('pt')).toMatchObject({ lang: 'pt-BR', dir: 'ltr' });
  jest.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW', 'zh', 'vi']);
  expect(await openPage(null)).toMatchObject({ lang: 'vi' });
});

it('takes the language of the browser when none was chosen, and when the browser keeps nothing', async () => {
  jest.spyOn(navigator, 'languages', 'get').mockReturnValue(['ar-EG', 'en']);
  expect(await openPage(null)).toMatchObject({ lang: 'ar', dir: 'rtl' });
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
  expect(await openPage('vi')).toMatchObject({ lang: 'ar', dir: 'rtl' });
});
