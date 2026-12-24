/** What the root of the app holds against a restart that nobody asked for. */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react-native';
import * as calls from '../../context/CallContext.tsx';
import { forgetRecording, keepRecording, keptRecording } from '../../features/telegraph/voice/keptRecordings.ts';
import { somethingWouldBeCutOff } from '../../i18n/ownRestart.ts';
import { AppLanguageSetup } from '../AppLanguageSetup.tsx';

const mockFiles = new Map<string, number>(); // the phone's cache folder: address -> second of the last change
jest.mock('expo-file-system/legacy', () => ({
  ...jest.requireActual('expo-file-system/legacy'),
  cacheDirectory: 'file:///cache/',
  readDirectoryAsync: async (folder: string) => {
    const names = [...mockFiles.keys()].filter((file) => file.startsWith(folder)).map((file) => file.slice(folder.length));
    if (names.length === 0) throw new Error('no such folder');
    return names;
  },
  getInfoAsync: async (uri: string) => ({ exists: mockFiles.has(uri), modificationTime: mockFiles.get(uri) }),
  deleteAsync: async (uri: string) => { mockFiles.delete(uri); },
}));

beforeEach(() => { mockFiles.clear(); });
afterEach(() => { jest.restoreAllMocks(); });

it('a voice message that waits to be sent again, until it is sent or discarded', async () => {
  await render(<AppLanguageSetup />);
  mockFiles.set('file:///cache/AV/recording-left-by-a-stopped-app.m4a', Date.now() / 1000 - 3600);
  expect(await somethingWouldBeCutOff()).toBe(false);
  const localUri = 'file:///cache/AV/recording-1234-abcd.m4a';
  mockFiles.set(localUri, Date.now() / 1000);
  keepRecording('chat-1', { clientId: 'c', replyToId: null, localUri, seconds: 42, waveform: [] });
  expect(await somethingWouldBeCutOff()).toBe(true);
  forgetRecording('chat-1', keptRecording('chat-1'));
  await Promise.resolve();
  expect(await somethingWouldBeCutOff()).toBe(false);
});

it('a call', async () => {
  const state = jest.spyOn(calls, 'useCallState').mockReturnValue({ phase: 'idle' } as calls.CallState);
  const { rerender, unmount } = await render(<AppLanguageSetup />);
  expect(await somethingWouldBeCutOff()).toBe(false);
  state.mockReturnValue({ phase: 'connected' } as calls.CallState);
  await rerender(<AppLanguageSetup />);
  expect(await somethingWouldBeCutOff()).toBe(true);
  await unmount();
  expect(await somethingWouldBeCutOff()).toBe(false);
});

/** The parts are tested by themselves, here and in ownRestart.sdk.component.test.ts. Only the root of the app joins them. */
describe('the root of the app', () => {
  const layout = readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8').replace(/\{?\/\*[\s\S]*?\*\/\}?|\/\/ .*$/gm, '');
  it('mounts it inside the calls: without it nobody gets notices in their language', () => {
    expect(layout).toMatch(/<CallProvider\b[^>]*>(?:(?!<\/CallProvider>)[\s\S])*<AppLanguageSetup \/>/);
  });
  it('asks of every link whether the run before a restart has opened it', () => {
    expect(layout).toMatch(/addEventListener\('url', \(\{ url \}\) => \{\s*warmLink = true; firstOpened\(url\);/);
    expect(layout).toMatch(/getInitialURL\(\)\.then\(url => \{\s*if \(url && firstOpened\(url\) && !warmLink\) void recovery\.handleLink\(url\);/);
  });
});
