/**
 * safeNotifications carries a return alert's delivery to expo-notifications —
 * wave W, census-layover L18 / L41 (recon cluster A1).
 *
 * `scheduleLocalNotificationAt` used to send `{ content, trigger: {type, date} }`
 * and nothing else, so no caller could name a channel or a priority. These
 * cases assert the exact request that reaches the native module, and that a
 * caller who passes no delivery adds nothing but the sound: an iPhone shows an
 * alert that names no sound in silence.
 */

type Mod = {
  getPermissionsAsync: jest.Mock;
  requestPermissionsAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock;
  setNotificationChannelAsync: jest.Mock;
};

function load(os: 'ios' | 'android', opts: { entitlements?: Record<string, unknown>; channelThrows?: boolean; noModule?: boolean } = {}) {
  const mod: Mod = {
    getPermissionsAsync: jest.fn(async () => ({ granted: true })),
    requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
    scheduleNotificationAsync: jest.fn(async () => 'id-1'),
    setNotificationChannelAsync: jest.fn(async () => {
      if (opts.channelThrows) throw new Error('refused');
      return {};
    }),
  };
  // A fresh registry per load, NOT isolateModules: the wrapper requires
  // expo-notifications and expo-constants lazily, at call time, so the mocks
  // must still be the registered ones when the case calls it. Each case uses a
  // load before taking the next one.
  jest.resetModules();
  {
    // NOTE: intentional stub — the real react-native module needs a native
    // runtime; the wrapper reads only Platform.OS.
    jest.doMock('react-native', () => ({
      Platform: { OS: os },
    }));
    // NOTE: intentional stub — Expo's own registry of native modules, which needs a native runtime.
    jest.doMock('expo-modules-core', () => ({ requireOptionalNativeModule: (name: string) => (!opts.noModule && name === 'ExpoNotificationPermissionsModule' ? {} : null) }));
    // NOTE: intentional stub — the native module itself, recorded.
    jest.doMock('expo-notifications', () => mod);
    // NOTE: intentional stub — the build's app config, as expo-constants exposes it.
    jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { ios: { entitlements: opts.entitlements } } } }));
  }
  const lib = require('../safeNotifications.ts') as typeof import('../safeNotifications.ts');
  return { lib, mod };
}

const AT = new Date(Date.now() + 60 * 60_000);
const CONTENT = { title: 'Head back to TPE now', body: 'Go', data: { rung: 'RETURN_NOW' } };

describe('scheduleLocalNotificationAt — delivery reaches the native request', () => {
  it('with no delivery, the request is what the caller gave, and it can be heard', async () => {
    const { lib, mod } = load('android');
    expect(await lib.scheduleLocalNotificationAt(AT, CONTENT)).toBe('id-1');
    expect(mod.scheduleNotificationAsync).toHaveBeenCalledWith({ content: { ...CONTENT, sound: true }, trigger: { type: 'date', date: AT } });
  });

  it('the channel goes on the TRIGGER, priority and interruption level on the CONTENT', async () => {
    const { lib, mod } = load('android');
    await lib.scheduleLocalNotificationAt(AT, CONTENT, { channelId: 'layover_return', priority: 'max', interruptionLevel: 'timeSensitive' });
    expect(mod.scheduleNotificationAsync).toHaveBeenCalledWith({
      content: { ...CONTENT, sound: true, priority: 'max', interruptionLevel: 'timeSensitive' },
      trigger: { type: 'date', date: AT, channelId: 'layover_return' },
    });
  });
});

describe('alertNow — an alert at once', () => {
  it('goes out without a date, with a sound, and says whose it is', async () => {
    const { lib, mod } = load('ios');
    const { _setTestAccountId } = require('../../services/accountId.ts') as typeof import('../../services/accountId.ts');
    _setTestAccountId('me');
    expect(await lib.alertNow(CONTENT)).toBe(true);
    expect(mod.scheduleNotificationAsync.mock.calls).toEqual([[{ content: { ...CONTENT, sound: true, data: { rung: 'RETURN_NOW', forAccount: 'me' } }, trigger: null }]]);
    _setTestAccountId(undefined);
  });

  it('says so when the phone allows none, has no native half or fails, and never asks for the permission', async () => {
    const refused = load('ios');
    refused.mod.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    expect(await refused.lib.alertNow(CONTENT)).toBe(false);
    expect(refused.mod.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(refused.mod.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(await load('android', { noModule: true }).lib.alertNow(CONTENT)).toBe(false);
    const failing = load('android');
    failing.mod.scheduleNotificationAsync.mockRejectedValue(new Error('native'));
    expect(await failing.lib.alertNow(CONTENT)).toBe(false);
  });
});

describe('setNotificationChannelAsync — says whether the channel may be named', () => {
  it('Android: true once created, false when the OS refuses or there is no module', async () => {
    const ok = load('android');
    expect(await ok.lib.setNotificationChannelAsync('layover_return', { name: 'x', importance: 6 })).toBe(true);
    expect(ok.mod.setNotificationChannelAsync).toHaveBeenCalledWith('layover_return', { name: 'x', importance: 6 });
    expect(await load('android', { channelThrows: true }).lib.setNotificationChannelAsync('layover_return', { name: 'x', importance: 6 })).toBe(false);
    expect(await load('android', { noModule: true }).lib.setNotificationChannelAsync('layover_return', { name: 'x', importance: 6 })).toBe(false);
  });

  it('iOS has no channels: nothing is created and nothing is in the way', async () => {
    const { lib, mod } = load('ios');
    expect(await lib.setNotificationChannelAsync('layover_return', { name: 'x', importance: 6 })).toBe(true);
    expect(mod.setNotificationChannelAsync).not.toHaveBeenCalled();
  });
});

describe('alerts by name (roadmap line 342)', () => {
  it('an alert that has a name is set under it, so that it replaces one waiting under the same name', async () => {
    const { lib, mod } = load('ios');
    await lib.scheduleLocalNotificationAt(AT, { identifier: 'layover:s1:RETURN_NOW', ...CONTENT });
    expect(mod.scheduleNotificationAsync).toHaveBeenCalledWith({ identifier: 'layover:s1:RETURN_NOW', content: { ...CONTENT, sound: true }, trigger: { type: 'date', date: AT } });
  });

  it('what the shown notifications carry can be read, and a phone that cannot say answers none', async () => {
    const { lib, mod } = load('android');
    expect(await lib.shownAlertData()).toEqual([]);
    const native = mod as unknown as { getPresentedNotificationsAsync: jest.Mock };
    native.getPresentedNotificationsAsync = jest.fn(async () => [{ request: { content: { data: { a: 1 } } } }, { request: { content: { data: null } } }, {}]);
    expect(await lib.shownAlertData()).toEqual([{ a: 1 }]);
    native.getPresentedNotificationsAsync.mockRejectedValueOnce(new Error('native'));
    expect(await lib.shownAlertData()).toEqual([]);
  });
});

describe('iosTimeSensitiveAvailable — only a build that carries the Apple entitlement', () => {
  it('false today (no entitlement in the app config), on Android, and for anything but a literal true', () => {
    expect(load('ios').lib.iosTimeSensitiveAvailable()).toBe(false);
    expect(load('ios', { entitlements: { 'com.apple.developer.usernotifications.time-sensitive': 'true' } }).lib.iosTimeSensitiveAvailable()).toBe(false);
    expect(load('android', { entitlements: { 'com.apple.developer.usernotifications.time-sensitive': true } }).lib.iosTimeSensitiveAvailable()).toBe(false);
  });
  it('true once the build is signed with it', () => {
    expect(load('ios', { entitlements: { 'com.apple.developer.usernotifications.time-sensitive': true } }).lib.iosTimeSensitiveAvailable()).toBe(true);
  });
});

describe('getScheduledNotificationIds — what the OS still holds, or "cannot say" (OD-1012-LAY-1)', () => {
  it('answers the identifiers the native module lists', async () => {
    const { lib, mod } = load('ios');
    (mod as any).getAllScheduledNotificationsAsync = jest.fn(async () => [{ identifier: 'a' }, { identifier: 'b' }, { identifier: 7 }]);
    expect(await lib.getScheduledNotificationIds()).toEqual(new Set(['a', 'b']));
  });

  it('answers NULL — unknown, never "none" — with no module, no listing API, a throw, or a non-list', async () => {
    expect(await load('ios', { noModule: true }).lib.getScheduledNotificationIds()).toBeNull();
    expect(await load('android').lib.getScheduledNotificationIds()).toBeNull();
    const t = load('android');
    (t.mod as any).getAllScheduledNotificationsAsync = jest.fn(async () => { throw new Error('native'); });
    expect(await t.lib.getScheduledNotificationIds()).toBeNull();
    const n = load('android');
    (n.mod as any).getAllScheduledNotificationsAsync = jest.fn(async () => null);
    expect(await n.lib.getScheduledNotificationIds()).toBeNull();
  });
});

describe('notificationPromptWouldAppear', () => {
  it('only where the phone would really ask: not once it was allowed, not after a final no, not without the native half', async () => {
    const { lib, mod } = load('ios');
    const asks = async (perms: unknown) => { mod.getPermissionsAsync.mockResolvedValue(perms); return lib.notificationPromptWouldAppear(); };
    expect(await asks({ granted: false, status: 'undetermined', canAskAgain: true })).toBe(true);
    expect(await asks({ granted: false, status: 'denied', canAskAgain: true })).toBe(true); // Android asks a second time
    expect(await asks({ granted: false, status: 'denied', canAskAgain: false })).toBe(false);
    expect(await asks({ granted: true, status: 'granted' })).toBe(false);
    expect(await load('ios', { noModule: true }).lib.notificationPromptWouldAppear()).toBe(false);
  });
});

describe('whose alert it is', () => {
  it('an alert carries the account that set it, beside its own data; one is taken back, those of others stay', async () => {
    const { lib, mod } = load('ios');
    const { _setTestAccountId } = require('../../services/accountId.ts') as typeof import('../../services/accountId.ts');
    _setTestAccountId('me');
    await lib.scheduleLocalNotificationAt(AT, CONTENT);
    expect(mod.scheduleNotificationAsync.mock.calls[0][0].content).toEqual({ ...CONTENT, sound: true, data: { rung: 'RETURN_NOW', forAccount: 'me' } });
    const cancel = jest.fn(async () => undefined);
    Object.assign(mod, { cancelScheduledNotificationAsync: cancel, getAllScheduledNotificationsAsync: async () => [
      { identifier: 'mine', content: { data: { forAccount: 'me' } } }, { identifier: 'theirs', content: { data: { forAccount: 'you' } } }, { identifier: 'nobody', content: { data: {} } },
    ] });
    expect(await lib.cancelAlertsOf('me')).toEqual(new Set(['mine']));
    expect(cancel.mock.calls).toEqual([['mine']]);
    _setTestAccountId(undefined);
  });

  it('names the account also while a token refresh has failed: that login goes on', async () => {
    const { lib, mod } = load('ios');
    const observed = require('../../services/observedOwnerSnapshot.ts') as typeof import('../../services/observedOwnerSnapshot.ts');
    const spy = jest.spyOn(observed, 'captureObservedOwnerSnapshot').mockImplementation((options) => (options?.loginOnly ? { ownerId: 'me' } as never : null));
    await lib.scheduleLocalNotificationAt(AT, CONTENT);
    expect(mod.scheduleNotificationAsync.mock.calls[0][0].content.data).toEqual({ rung: 'RETURN_NOW', forAccount: 'me' });
    spy.mockRestore();
  });

  it('what is already on the lock screen goes with its account, also a notice that names none', async () => {
    const { lib, mod } = load('ios');
    const dismiss = jest.fn(async () => undefined);
    const shown = (identifier: string, data: unknown) => ({ request: { identifier, content: { data } } });
    Object.assign(mod, { dismissNotificationAsync: dismiss, getPresentedNotificationsAsync: async () => [
      shown('mine', { forAccount: 'me' }), shown('theirs', { forAccount: 'you' }), shown('message', { eventType: 'direct_message' }), shown('bare', null),
    ] });
    await lib.clearShownAlertsOf('me');
    expect(dismiss.mock.calls).toEqual([['mine'], ['message'], ['bare']]);
  });

  it('a phone that cannot tell what it holds takes nothing back and does not fail', async () => {
    const { lib, mod } = load('ios');
    await expect(lib.clearShownAlertsOf('me')).resolves.toBeUndefined();
    Object.assign(mod, { getPresentedNotificationsAsync: async () => { throw new Error('native'); } });
    await expect(lib.clearShownAlertsOf('me')).resolves.toBeUndefined();
    expect(await lib.cancelAlertsOf('me')).toEqual(new Set());
    Object.assign(mod, { getAllScheduledNotificationsAsync: async () => { throw new Error('native'); } });
    expect(await lib.cancelAlertsOf('me')).toEqual(new Set());
  });
});

describe('personal reminder recovery', () => {
  it('separates old and current reminder payloads from unrelated device alerts', async () => {
    const { lib, mod } = load('ios');
    const reminderId = 'rem_abc_123';
    Object.assign(mod, { getAllScheduledNotificationsAsync: async () => [
      { identifier: 'old', content: { data: { reminderId } } },
      { identifier: 'new', content: { data: { reminderId, actionUrl: '/reminders/' + reminderId } } },
      { identifier: 'owned', content: { data: { reminderId, actionUrl: '/reminders/' + reminderId, forAccount: 'me' } } },
      { identifier: 'trip', content: { data: { reminderId, tripId: 'trip-a' } } },
      { identifier: 'layover', content: { data: { reminderId, actionUrl: '/layover/one' } } },
      { identifier: 'event', content: { data: { reminderId: 'event-reminder' } } },
    ] });
    expect(await lib.pendingPersonalReminders()).toEqual(new Map([['old', reminderId], ['new', reminderId], ['owned', reminderId]]));
    Object.assign(mod, { getAllScheduledNotificationsAsync: async () => { throw Error('unavailable'); } });
    expect(await lib.pendingPersonalReminders()).toBeNull();
  });

  it('never asks for permissions during reconciliation', async () => {
    const { lib, mod } = load('android');
    mod.getPermissionsAsync.mockResolvedValue({ granted: false });
    expect(await lib.scheduleLocalNotificationAt(AT, CONTENT, {}, false)).toBeNull();
    expect(mod.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(mod.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});
