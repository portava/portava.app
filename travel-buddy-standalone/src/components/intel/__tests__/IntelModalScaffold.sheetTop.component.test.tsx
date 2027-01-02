/**
 * The three capture pages come up as a sheet. On an iPhone a sheet begins below the clock, so its header leaves no room
 * for one; on Android, and as the first page of the app, the page fills the screen and its header does.
 */
import React from 'react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Platform, StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { IntelModalScaffold } from '../IntelModalScaffold.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), router: { canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

const PHONE = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const own = Platform.OS;
afterEach(() => { Platform.OS = own; });

async function roomAboveTheTitle(os: typeof Platform.OS, pageBelow: boolean) {
  Platform.OS = os; jest.mocked(router.canGoBack).mockReturnValue(pageBelow);
  const view = await render(<SafeAreaProvider initialMetrics={PHONE}><IntelModalScaffold title="Quick signal">{null}</IntelModalScaffold></SafeAreaProvider>);
  let n: any = screen.getByText('Quick signal'); while (StyleSheet.flatten(n.props.style)?.paddingTop === undefined) n = n.parent;
  const room = StyleSheet.flatten(n.props.style).paddingTop;
  await view.unmount(); return room;
}

it('leaves no empty strip above the title in an iPhone sheet, and room for the clock on a whole page', async () => {
  expect(await roomAboveTheTitle('ios', true)).toBe(24);
  expect(await roomAboveTheTitle('ios', false)).toBe(55);
  expect(await roomAboveTheTitle('android', true)).toBe(55);
});

it('every page drawn in it is presented as a sheet', () => {
  const app = join(__dirname, '..', '..', '..', '..', 'app'), layout = readFileSync(join(app, '_layout.tsx'), 'utf8');
  const pages = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('__tests__') && readFileSync(join(app, f), 'utf8').includes('<IntelModalScaffold'));
  expect(pages.length).toBeGreaterThan(0);
  for (const page of pages) expect(layout).toContain(`<Stack.Screen name="${page.replace('.tsx', '')}" options={{ presentation: 'modal' }} />`);
});
