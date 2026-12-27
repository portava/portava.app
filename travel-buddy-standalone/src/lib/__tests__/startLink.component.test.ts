import { Linking } from 'react-native';
import * as ExpoLinking from 'expo-linking';
import { startLink } from '../startLink.ts';

const mockKept = jest.fn<string | null, []>();
// NOTE: intentionally exhaustive — the only call this file makes to the native module.
jest.mock('expo-linking', () => ({ getLinkingURL: () => mockKept() }));
const LINK = 'travelbuddy://update-password#type=recovery&access_token=a&refresh_token=b';
const launched = (value: Promise<string | null>) => jest.spyOn(Linking, 'getInitialURL').mockReturnValue(value);
afterEach(() => { jest.restoreAllMocks(); mockKept.mockReset(); });

it('takes the link that came right after the launch when the launch options have none', async () => {
  launched(Promise.resolve(null)); mockKept.mockReturnValue(LINK);
  expect(await startLink()).toBe(LINK);
  expect(typeof ExpoLinking.getLinkingURL).toBe('function');
});
it('takes the link of the launch options where there is one', async () => {
  launched(Promise.resolve(LINK)); mockKept.mockReturnValue('travelbuddy://map');
  expect(await startLink()).toBe(LINK);
});
it('also when the launch options cannot be read', async () => {
  launched(Promise.reject(new Error('no module'))); mockKept.mockReturnValue(LINK);
  expect(await startLink()).toBe(LINK);
});
it('is null when no link started the app', async () => {
  launched(Promise.resolve(null)); mockKept.mockReturnValue(null);
  expect(await startLink()).toBeNull();
});
