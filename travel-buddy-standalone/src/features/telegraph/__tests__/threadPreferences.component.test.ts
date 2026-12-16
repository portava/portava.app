import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useThreadPreferences } from '../translation/useThreadPreferences.ts';

let mockUser: string | null = 'one';
let mockRevision = 1;
// NOTE: the provider starts the native session. Only its current user and revision are needed here.
jest.mock('../../../context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: mockUser, sessionRevision: mockRevision }),
}));

beforeEach(async () => {
  mockUser = 'one';
  mockRevision = 1;
  await AsyncStorage.clear();
});
afterEach(() => { jest.restoreAllMocks(); });

it('isolates the same thread across accounts, sessions and other conversations', async () => {
  await AsyncStorage.setItem('thread_translation:chat', JSON.stringify({ showOriginal: true }));
  let thread = 'chat';
  const hook = await renderHook(() => useThreadPreferences(thread));
  expect(hook.result.current.showOriginal).toBeUndefined();
  const prior = hook.result.current.save;
  await act(async () => {
    prior('showOriginal', true);
    prior('autoTranslate', false);
    prior('hideAiSuggestions', true);
  });
  mockUser = 'two';
  await hook.rerender({});
  expect(hook.result.current.showOriginal).toBeUndefined();
  expect(hook.result.current.autoTranslate).toBeUndefined();
  expect(hook.result.current.hideAiSuggestions).toBe(false);
  await act(async () => { prior('autoTranslate', true); });
  mockUser = 'one';
  mockRevision++;
  await hook.rerender({});
  expect(hook.result.current).toMatchObject({ showOriginal: true, autoTranslate: false, hideAiSuggestions: true });
  thread = 'other';
  await hook.rerender({});
  expect(hook.result.current.showOriginal).toBeUndefined();
  mockUser = null;
  await hook.rerender({});
  expect(hook.result.current.hideAiSuggestions).toBe(true);
  expect(await AsyncStorage.getItem('thread_translation:chat')).toBe(JSON.stringify({ showOriginal: true }));
});

it('ignores late reads from an earlier session and keeps newer edits during hydration', async () => {
  type Rows = Awaited<ReturnType<typeof AsyncStorage.multiGet>>;
  const reads: Array<() => void> = [];
  jest.spyOn(AsyncStorage, 'multiGet').mockImplementation(keys => new Promise<Rows>(resolve => {
    reads.push(() => resolve(keys.map(key => [key, '1'] as const)));
  }));
  const view = await renderHook(() => useThreadPreferences('chat'));
  mockRevision++;
  await view.rerender({});
  await act(async () => { reads[0](); });
  expect(view.result.current.showOriginal).toBeUndefined();
  await act(async () => { view.result.current.save('showOriginal', false); reads[1](); });
  expect(view.result.current).toMatchObject({ autoTranslate: true, showOriginal: false });
});

it('discloses device write failures and clears the warning on successful retry', async () => {
  const view = await renderHook(() => useThreadPreferences('chat'));
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('storage unavailable'));
  await act(async () => { view.result.current.save('autoTranslate', false); });
  expect(view.result.current).toMatchObject({ autoTranslate: false, saveFailed: true });
  await act(async () => { view.result.current.save('autoTranslate', true); });
  expect(view.result.current.saveFailed).toBe(false);
});
