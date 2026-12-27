/** Whose things may still be on this phone, and when they are cleared. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { LOGINS_KEY, beginLogin, clearEndedLogins, clearForNobody } from '../endedLogins.ts';
import { dropAlertsOfEndedLogin } from '../endedLoginAlerts.ts';
import { clearTelegraphOutboxForOwner } from '../../features/telegraph/outbox/runtime.ts';
import { keepUnsent, readUnsent, unsentCity } from '../../hooks/activeLocation.unsent.ts';
import { forgetShareStarts } from '../../services/safeReturnShareReceipt.ts';

// NOTE: intentionally exhaustive — what is cleared has its own tests; here it matters for whom and whether it worked.
jest.mock('../endedLoginAlerts.ts', () => ({ dropAlertsOfEndedLogin: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../services/safeReturnShareReceipt.ts', () => ({ forgetShareStarts: jest.fn() }));
// NOTE: intentionally exhaustive — see the note above.
jest.mock('../../features/telegraph/outbox/runtime.ts', () => ({ clearTelegraphOutboxForOwner: jest.fn() }));
const drop = jest.mocked(dropAlertsOfEndedLogin);
const forget = jest.mocked(forgetShareStarts);
const messages = jest.mocked(clearTelegraphOutboxForOwner);

const listed = async () => JSON.parse((await AsyncStorage.getItem(LOGINS_KEY)) ?? '[]');
const unnamed = jest.fn(async () => {});
let now: string | null = null;
const signedIn = () => now;

beforeEach(async () => {
  await AsyncStorage.clear();
  now = null;
  unnamed.mockReset().mockResolvedValue(undefined);
  drop.mockReset().mockResolvedValue(true);
  forget.mockReset().mockResolvedValue(true);
  messages.mockReset().mockResolvedValue(true);
});

it('an account stays listed until its unsent messages and offline conversations are gone', async () => {
  await beginLogin('a', null, true, unnamed);
  messages.mockRejectedValueOnce(new Error('storage unavailable'));
  await clearForNobody(signedIn, null, unnamed);
  expect(await listed()).toEqual(['a']);
  await clearForNobody(signedIn, null, unnamed);
  expect(messages.mock.calls).toEqual([['a'], ['a']]);
  expect(await listed()).toEqual([]);
});

describe('with the real clearing of the conversations', () => {
  const copies = ['snap:v1:messages:thread:v2:t1:a', 'snap:v1:messages_v3:a'];
  const left = async () => (await AsyncStorage.getAllKeys()).filter(key => key.startsWith('snap:')).sort();
  beforeEach(async () => {
    messages.mockImplementation(jest.requireActual('../../features/telegraph/outbox/runtime.ts').clearTelegraphOutboxForOwner);
    await AsyncStorage.multiSet([...copies, 'snap:v1:messages_v3:b'].map(key => [key, '{}']));
    await beginLogin('a', null, true, unnamed);
  });

  it.each([
    ['listed', () => jest.mocked(AsyncStorage.getAllKeys)],
    ['erased', () => jest.mocked(AsyncStorage.multiRemove)],
  ])('an account whose offline conversations cannot be %s stays listed until a later try erases them', async (_what, call) => {
    call().mockRejectedValueOnce(new Error('storage unavailable'));
    await clearForNobody(signedIn, null, unnamed);
    expect(await left()).toEqual([...copies, 'snap:v1:messages_v3:b']);
    expect(await listed()).toEqual(['a']);
    await clearForNobody(signedIn, null, unnamed);
    expect(await left()).toEqual(['snap:v1:messages_v3:b']);
    expect(await listed()).toEqual([]);
  });

  it('a sign-out is not held up by a storage that fails', async () => {
    jest.mocked(AsyncStorage.multiRemove).mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(clearTelegraphOutboxForOwner('a')).resolves.toBe(false);
  });
});

it('a city that the server did not hear goes with its login, a withdrawn position waits for its account', async () => {
  const city = unsentCity({ source: 'manual_city', manualCity: 'Porto', manualCountry: 'Portugal' });
  await keepUnsent('a', { withdrawnAt: 5, ...city });
  await keepUnsent('b', city);
  await beginLogin('a', null, true, unnamed);
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('storage unavailable'));
  await clearForNobody(signedIn, null, unnamed);
  expect(await readUnsent('a')).toEqual({ withdrawnAt: 5, ...city });
  expect(await listed()).toEqual(['a']);
  await clearForNobody(signedIn, null, unnamed);
  expect(await readUnsent('a')).toEqual({ withdrawnAt: 5 });
  expect(await readUnsent('b')).toEqual(city);
  expect(await listed()).toEqual([]);
});

it('what names no account is cleared for whoever comes after somebody else, and kept for the same person', async () => {
  expect(await beginLogin('a', null, true, unnamed)).toBe(false); // the first start with this version
  expect(await beginLogin('a', null, true, unnamed)).toBe(false);
  expect(await beginLogin('a', null, false, unnamed)).toBe(false); // the app was ended, the same person signs in
  expect(unnamed).not.toHaveBeenCalled();
  expect(await beginLogin('b', null, false, unnamed)).toBe(true);
  expect(await beginLogin('b', null, true, unnamed)).toBe(false);
  expect(unnamed).toHaveBeenCalledTimes(1);
  // `a` is still listed, but the latest login was that of `b`.
  expect(await beginLogin('a', null, false, unnamed)).toBe(true);
  expect(await listed()).toEqual(['b', 'a']);
});

it.each([['the alerts', drop], ['the share starts', forget]])('an account stays listed until %s are gone', async (_what, part) => {
  await beginLogin('a', null, true, unnamed);
  part.mockResolvedValue(false);
  await clearForNobody(signedIn, null, unnamed);
  expect(await listed()).toEqual(['a']);
  part.mockResolvedValue(true);
  await clearForNobody(signedIn, null, unnamed);
  expect(await listed()).toEqual([]);
});

it('nothing leaves the list while what names no account could not be cleared', async () => {
  await beginLogin('a', null, true, unnamed);
  unnamed.mockRejectedValue(new Error('storage unavailable'));
  await expect(clearForNobody(signedIn, null, unnamed)).rejects.toThrow('storage unavailable');
  expect(await listed()).toEqual(['a']);
});

it('an account that signs in again while it is cleared stays listed', async () => {
  await beginLogin('a', null, true, unnamed);
  let finish!: (done: boolean) => void;
  drop.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const clearing = clearForNobody(signedIn, null, unnamed);
  await new Promise(resolve => setTimeout(resolve, 5));
  now = 'a';
  await beginLogin('a', null, false, unnamed); // does not wait for the clearing
  finish(true);
  await clearing;
  expect(await listed()).toEqual(['a']);
});

it('clears the others while somebody is signed in, without the notices that name no account when they are not theirs', async () => {
  await beginLogin('a', null, true, unnamed);
  now = 'b';
  await beginLogin('b', null, false, unnamed);
  await clearEndedLogins(signedIn, null, false);
  expect(drop.mock.calls).toEqual([['a', false]]);
  expect(await listed()).toEqual(['b']);
});

it('a damaged list and a storage that fails hold nobody up', async () => {
  await AsyncStorage.setItem(LOGINS_KEY, 'not json');
  expect(await beginLogin('a', null, false, unnamed)).toBe(true);
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('storage unavailable'));
  expect(await beginLogin('b', 'a', false, unnamed)).toBe(true);
  expect(unnamed).toHaveBeenCalledTimes(2);
});
