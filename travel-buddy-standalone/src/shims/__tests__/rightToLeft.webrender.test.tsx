/**
 * The stand-ins that metro.config.js puts in the place of pieces of react-native-web, for right-to-left pages. What only
 * a real browser shows (the side a line stands on, which item of a list is in view) is not tested here.
 */
import React from 'react';

// NOTE: intentionally exhaustive — only what metro.config.js adds is read, and Expo's part of it needs a bundler.
jest.mock('expo/metro-config', () => ({ getDefaultConfig: () => ({ resolver: {}, transformer: {} }) }));

type Standin = { default: React.ComponentType<Record<string, unknown>> };
const NAMES = ['Text', 'TextInput', 'createElement', 'FlatList'] as const;

/** The modules as the web build of the app gets them, in this language. */
function load(locale: 'en' | 'ar') {
  jest.resetModules();
  (require('../../i18n/core.ts') as typeof import('../../i18n/core.ts')).setActiveLocale(locale, {});
  const { resolver } = require('../../../metro.config.js') as { resolver: { resolveRequest: (context: object, name: string, platform: string) => { filePath: string } } };
  const pieces = Object.fromEntries(NAMES.map((name) => [name,
    (require(resolver.resolveRequest({}, `react-native-web/dist/exports/${name}`, 'web').filePath) as Standin).default]));
  return pieces as Record<(typeof NAMES)[number], Standin['default']>;
}

/** Draws them inside a box that runs from right to left, as boot.ts draws the app. */
async function draw(children: React.ReactNode): Promise<(id: string) => HTMLElement> {
  const { createRoot } = require('react-dom/client') as typeof import('react-dom/client');
  const { act } = require('react') as typeof import('react');
  const View = (require('react-native-web/dist/exports/View') as Standin).default;
  const page = document.body.appendChild(document.createElement('div'));
  await act(async () => createRoot(page).render(React.createElement(View, { dir: 'rtl' }, children)));
  return (id) => page.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
}
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { document.body.innerHTML = ''; });

it('are the pieces of react-native-web themselves in English', () => {
  const standins = load('en');
  for (const name of NAMES) expect(standins[name]).toBe((require(`react-native-web/dist/exports/${name}`) as Standin).default);
});

it('a text says which way it runs, reads left and right as a phone does, and keeps its own margins', async () => {
  const { Text } = load('ar');
  const at = await draw([
    <Text key="1" testID="english" style={{ marginStart: 8 }}>Da Nang</Text>,
    <Text key="2" testID="arabic">{'\u2068Nam\u2069 أرسل لك رسالة'}</Text>,
    <Text key="3" testID="end" style={{ textAlign: 'right' }}>18:05 – 19:30</Text>,
  ]);
  const shown = (id: string) => { const { direction, textAlign, marginRight } = at(id).style; return [direction, textAlign.replace('-webkit-', ''), marginRight]; };
  expect(shown('english')).toEqual(['ltr', 'match-parent', '8px']);
  expect(shown('arabic')).toEqual(['rtl', 'match-parent', '']);
  expect(shown('end')).toEqual(['rtl', 'left', '']);
});

it('a field starts at the right, and what is typed into it does not move its room to the other side', async () => {
  const { TextInput } = load('ar');
  const at = await draw([
    <TextInput key="1" testID="empty" placeholder="بحث" style={{ paddingStart: 30 }} />,
    <TextInput key="2" testID="typed" value="Hanoi" style={{ paddingStart: 30 }} />,
  ]);
  const shown = (id: string) => { const { direction, textAlign, paddingRight } = at(id).style; return [direction, textAlign, paddingRight]; };
  expect(shown('empty')).toEqual(['rtl', 'right', '30px']);
  expect(shown('typed')).toEqual(['ltr', 'right', '30px']);
});

it('an icon keeps its margin on the side where the line goes on', async () => {
  const { createElement } = load('ar') as unknown as { createElement: (type: string, props: object) => React.ReactElement };
  const at = await draw(createElement('svg', { testID: 'icon', style: { marginEnd: 5 } }));
  expect([at('icon').style.marginLeft, at('icon').style.marginRight]).toEqual(['5px', '']);
});

it('a sideways list goes to an item by counting from the right', async () => {
  const { FlatList } = load('ar');
  const list = React.createRef<{ scrollToIndex: (to: object) => void; scrollToOffset: (to: object) => void }>();
  const at = await draw(
    <FlatList ref={list} testID="list" horizontal data={['a', 'b', 'c', 'd']} renderItem={() => null}
      getItemLayout={(_: unknown, index: number) => ({ length: 300, offset: 300 * index, index })} />,
  );
  list.current!.scrollToIndex({ index: 2, animated: false });
  expect(at('list').scrollLeft).toBe(-600);
  list.current!.scrollToOffset({ offset: 300, animated: false });
  expect(at('list').scrollLeft).toBe(-300);
});
