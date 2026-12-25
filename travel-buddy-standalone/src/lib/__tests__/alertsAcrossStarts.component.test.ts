/**
 * Alerts the phone holds for later, over several runs of the app: a language change starts the app again, and the alerts
 * set before must ring once, at their time, in the new language, also when the page they belong to is not opened. The
 * modules are loaded anew for every run; only the phone (its alarms and its storage) stays.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import type { Catalog } from '../../i18n/core.ts';

type Alarm = { at: string; title: string; body: string; data: Record<string, unknown>; channelId?: string; priority?: string };
/** As expo-notifications does it on both systems: an alarm with a name the phone already has takes its place. */
const mockPhone = {
  os: 'android' as 'android' | 'ios',
  alarms: new Map<string, Alarm>(), disk: new Map<string, string>(),
  granted: true, asked: 0, refuse: (_title: string) => false, full: false,
  /** The app is killed once so many calls have been carried out: the phone did them, and nobody hears of it. */
  callsLeft: Infinity,
  call<T>(work: () => T, fails = false): Promise<T> {
    if (fails) return Promise.reject(new Error('disk full'));
    if (mockPhone.callsLeft <= 0) return new Promise<T>(() => {});
    mockPhone.callsLeft -= 1;
    const done = work();
    return mockPhone.callsLeft > 0 ? new Promise((resolve) => setTimeout(() => resolve(done), 0)) : new Promise<T>(() => {});
  },
};
// NOTE: intentional stub — the phone's storage, which outlives a run.
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: {
  getItem: (k: string) => mockPhone.call(() => mockPhone.disk.get(k) ?? null), setItem: (k: string, v: string) => mockPhone.call(() => { mockPhone.disk.set(k, v); }, mockPhone.full),
  removeItem: (k: string) => mockPhone.call(() => { mockPhone.disk.delete(k); }), getAllKeys: () => mockPhone.call(() => [...mockPhone.disk.keys()]),
} }));
// NOTE: intentional stub — the phone's own list of alarms, with the rule above.
jest.mock('expo-notifications', () => {
  let n = 0;
  return {
    getPermissionsAsync: async () => ({ granted: mockPhone.granted, status: mockPhone.granted ? 'granted' : 'denied' }),
    requestPermissionsAsync: async () => { mockPhone.asked += 1; return { granted: false }; },
    setNotificationChannelAsync: async () => {},
    scheduleNotificationAsync: ({ identifier, content: { title, body, data, priority }, trigger }: any) => mockPhone.call(() => {
      if (mockPhone.refuse(title)) throw new Error('refused');
      const id = identifier ?? `unnamed-${Date.now()}-${n += 1}`;
      mockPhone.alarms.set(id, { at: trigger.date.toISOString(), title, body, data, channelId: trigger.channelId, priority });
      return id;
    }),
    cancelScheduledNotificationAsync: (id: string) => mockPhone.call(() => { mockPhone.alarms.delete(id); }),
    getAllScheduledNotificationsAsync: () => mockPhone.call(() => [...mockPhone.alarms].map(([identifier, { at, title, body, data }]) => ({
      identifier, content: { title, body, data }, trigger: mockPhone.os === 'android' ? { type: 'date', value: Date.parse(at) } : { type: 'timeInterval', seconds: 60 },
    }))),
  };
});

type Alerts = typeof import('../../components/layover/layoverReturnAlerts.ts');
type Own = typeof import('../ownAlerts.ts');
type Safe = typeof import('../safeNotifications.ts');

/** A run of the app, up to the first thing the person does. `quiet` leaves out what the root layout does with alerts. */
async function start(locale: 'en' | 'vi' | 'ar', { quiet = false } = {}) {
  jest.resetModules();
  // NOTE: intentional stub — safeNotifications.ts reads only these two.
  jest.doMock('react-native', () => ({ Platform: { OS: mockPhone.os } })); jest.doMock('expo-modules-core', () => ({ requireOptionalNativeModule: (name: string) => (name === 'ExpoNotificationPermissionsModule' ? {} : null) }));
  (require('../../i18n/core.ts') as typeof import('../../i18n/core.ts')).setActiveLocale(locale, { en: null, vi, ar }[locale] as Catalog | null);
  const layover = require('../../components/layover/layoverReturnAlerts.ts') as Alerts;
  const own = require('../ownAlerts.ts') as Own;
  const safe = require('../safeNotifications.ts') as Safe;
  if (!quiet) await Promise.all([layover.renewReturnAlertWords(), own.renewAlerts()]);
  return { layover, own, safe };
}

const HOUR = 3_600_000;
const RETURN = new Date(Date.now() + 3 * HOUR).toISOString();
const SOON = new Date(Date.parse(RETURN) - 30 * 60_000).toISOString();
const plan = ({ planReturnAlerts }: Alerts, nowMs = Date.now()) => planReturnAlerts({ sessionId: 's1', hardReturnTime: RETURN, hardReturnLocal: '21:00', airportCode: 'TPE', nowMs });
const planReturnAlertsAt = ({ planReturnAlerts }: Alerts, hardReturnTime: string) => planReturnAlerts({ sessionId: 's1', hardReturnTime, hardReturnLocal: '20:40', airportCode: 'TPE', nowMs: Date.now() });
const openLayover = async ({ layover }: { layover: Alerts }) => layover.syncReturnAlerts(plan(layover));
const rings = () => [...mockPhone.alarms.values()].sort((a, b) => a.at.localeCompare(b.at)).map(({ at, title }) => [at, title]);
const RECORD = 'layover.returnAlerts.v1:s1';

/** As if a version that gave alerts no names had set them. */
function withoutNames() {
  mockPhone.alarms = new Map([...mockPhone.alarms.values()].map((alarm, i) => [`old-${i + 1}`, alarm]));
  mockPhone.disk.set(RECORD, JSON.stringify({ ...JSON.parse(mockPhone.disk.get(RECORD)!), ids: [...mockPhone.alarms.keys()] }));
}

const EN = [[SOON, 'Head back to TPE soon'], [RETURN, 'Head back to TPE now']];
const VI = [[SOON, 'Cần sớm quay lại TPE'], [RETURN, 'Quay lại TPE ngay']];
const AR = [[SOON, 'يجب العودة إلى \u2068TPE\u2069 قريبًا'], [RETURN, 'يجب العودة إلى \u2068TPE\u2069 الآن']];

beforeEach(() => {
  Object.assign(mockPhone, { os: 'android', granted: true, asked: 0, refuse: () => false, full: false, callsLeft: Infinity });
  mockPhone.alarms.clear();
  mockPhone.disk.clear();
});

it('the root layout does this at every start', () => {
  expect(readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8')).toContain('void renewReturnAlertWords(); void renewAlerts();');
});

describe('return alerts of a layover', () => {
  it('speak the new language after the start, without the layover being opened', async () => {
    await openLayover(await start('en'));
    expect(rings()).toEqual(EN);
    const [, before] = [...mockPhone.alarms.values()];
    await start('ar');
    expect(rings()).toEqual(AR);
    const [soon, now] = [...mockPhone.alarms.values()];
    expect(soon!.body).toContain('\u20689:00 م\u2069'); // the airport's clock, in the form of this language
    expect({ ...now, title: '', body: '' }).toEqual({ ...before, title: '', body: '' }); // as loud as before, and it leads to the same place
    const app = await start('vi');
    expect(rings()).toEqual(VI);
    expect(await openLayover(app)).toMatchObject({ state: 'scheduled', rescheduled: false });
    await app.layover.cancelReturnAlerts('s1');
    expect([rings(), mockPhone.disk.size, mockPhone.asked]).toEqual([[], 0, 0]);
  });

  it('still belong to the account that set them, so that the end of its login takes them back', async () => {
    await openLayover(await start('en'));
    for (const [id, alarm] of mockPhone.alarms) mockPhone.alarms.set(id, { ...alarm, data: { ...alarm.data, forAccount: 'me' } }); // as with a login
    const { safe } = await start('vi'); // before it is known who is signed in
    expect(rings()).toEqual(VI);
    expect((await safe.cancelAlertsOf('me')).size).toBe(2);
    expect(rings()).toEqual([]);
  });

  it('that an older version has set are found by their record, and name the airport once the layover is opened', async () => {
    await openLayover(await start('en'));
    withoutNames();
    const { alerts } = JSON.parse(mockPhone.disk.get(RECORD)!);
    mockPhone.disk.set(RECORD, JSON.stringify({ version: 1, sessionId: 's1', hardReturnTime: RETURN, ids: ['old-1', 'old-2'], alerts }));
    const app = await start('vi');
    expect(rings()).toEqual([[SOON, 'Cần sớm quay lại sân bay'], [RETURN, 'Quay lại sân bay ngay']]);
    await openLayover(app);
    expect(rings()).toEqual(VI);
  });

  it('are not brought back when the phone no longer holds them, and stay as they are without permission', async () => {
    await openLayover(await start('en'));
    mockPhone.granted = false;
    await start('vi');
    expect([rings(), mockPhone.asked]).toEqual([EN, 0]);
    mockPhone.granted = true;
    mockPhone.alarms.delete([...mockPhone.alarms.keys()][0]!); // the first has rung
    await start('vi');
    expect(rings()).toEqual([VI[1]]);
    mockPhone.alarms.clear();
    await start('ar');
    expect(rings()).toEqual([]);
  });

  it.each([['the start', true], ['the start', false], ['the layover', true], ['the layover', false]] as const)('ring at both times wherever the app is killed while %s renews them (names: %s), and once each after the next start', async (place, named) => {
    const begin = async () => {
      mockPhone.alarms.clear(); mockPhone.disk.clear();
      await openLayover(await start('en'));
      if (!named) withoutNames();
      const app = await start('vi', { quiet: true });
      return () => (place === 'the start' ? app.layover.renewReturnAlertWords() : openLayover(app));
    };
    const renew = await begin();
    mockPhone.callsLeft = 1000;
    await renew();
    const total = 1000 - mockPhone.callsLeft;
    expect(total).toBeGreaterThan(4);
    for (let calls = 1; calls <= total; calls++) {
      mockPhone.callsLeft = Infinity;
      const killed = await begin();
      mockPhone.callsLeft = calls;
      void killed();
      while (mockPhone.callsLeft > 0) await new Promise((resolve) => setTimeout(resolve, 1));
      mockPhone.callsLeft = Infinity;
      expect(new Set(rings().map(([at]) => at))).toEqual(new Set([SOON, RETURN]));
      const next = await start('vi');
      expect(rings()).toEqual(VI);
      await openLayover(next);
      expect(rings()).toEqual(VI);
      await next.layover.cancelReturnAlerts('s1');
      expect(rings()).toEqual([]);
    }
  });

  it('stay when the phone refuses the new ones, and the screen does not say they are off', async () => {
    const first = await start('en');
    await openLayover(first);
    withoutNames();
    mockPhone.refuse = (title) => title === VI[1]![1];
    const app = await start('vi');
    expect(rings()).toEqual(EN);
    expect(await openLayover(app)).toEqual({ state: 'scheduled', rescheduled: false, alerts: [{ rung: 'RETURN_SOON', at: SOON }, { rung: 'RETURN_NOW', at: RETURN }] });
    expect(rings()).toEqual(EN);
    mockPhone.refuse = () => false;
    await start('vi');
    expect(rings()).toEqual(VI);
  });

  it('ring in the new language also when the phone cannot write down that it did so', async () => {
    await openLayover(await start('en'));
    mockPhone.full = true;
    const app = await start('vi');
    expect(rings()).toEqual(VI);
    expect(await openLayover(app)).toMatchObject({ state: 'scheduled' });
    expect(rings()).toEqual(VI);
    mockPhone.full = false;
    await app.layover.cancelReturnAlerts('s1');
    expect(rings()).toEqual([]);
  });

  /** `minutes` after the first alert was due. The deadline is the same; the clock of the phone has moved on. */
  const at = async (minutes: number, work: () => Promise<unknown>) => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(SOON) + minutes * 60_000);
    try { await work(); } finally { now.mockRestore(); }
  };

  it.each([[0.01], [3], [8]])('ring both when the app starts in another language %s minutes after the first was due and the phone is late with it', async (minutes) => {
    await openLayover(await start('en'));
    await at(minutes, () => start('vi'));
    expect(rings()).toEqual([EN[0], VI[1]]);
    await at(minutes, async () => openLayover(await start('ar'))); // opening the layover does not lose it either
    expect(rings()).toEqual([EN[0], AR[1]]);
    const app = await start('ar');
    await app.layover.cancelReturnAlerts('s1');
    expect(rings()).toEqual([]);
  });

  it('do not name an old deadline: when it moved, a late one goes', async () => {
    await openLayover(await start('en'));
    await at(3, async () => {
      const { layover } = await start('en');
      const earlier = new Date(Date.parse(RETURN) - 20 * 60_000).toISOString();
      await layover.syncReturnAlerts(planReturnAlertsAt(layover, earlier));
      expect(rings()).toEqual([[earlier, 'Head back to TPE now']]);
    });
  });

  it('keep "head back now" when the first rings in the middle of the renewal', async () => {
    await openLayover(await start('en'));
    mockPhone.refuse = (title) => {
      if (title !== VI[0]![1]) return false;
      for (const [id, alarm] of mockPhone.alarms) if (alarm.at === SOON) mockPhone.alarms.delete(id); // it rang
      return true;
    };
    await start('vi');
    expect(rings()).toEqual([VI[1]]);
    mockPhone.refuse = () => false;
    const app = await start('vi');
    await app.layover.cancelReturnAlerts('s1');
    expect(rings()).toEqual([]);
  });

  it('are two, and none after the end, when the screen, the start and the end of the layover come together', async () => {
    await openLayover(await start('en'));
    const app = await start('ar', { quiet: true });
    await Promise.all([app.layover.renewReturnAlertWords(), openLayover(app), openLayover(app)]);
    expect(rings()).toEqual(AR);
    const last = await start('vi', { quiet: true });
    await Promise.all([openLayover(last), last.layover.renewReturnAlertWords(), last.layover.cancelReturnAlerts('s1')]);
    expect([rings(), mockPhone.disk.size]).toEqual([[], 0]);
  });
});

describe('the reminder of an event', () => {
  const AT = new Date(Date.now() + 5 * HOUR).toISOString();
  const event = { of: 'event', eventId: 'e1', reminderId: 'r1', at: AT, title: 'Rooftop supper club', place: 'Harbour, Da Nang' } as const;
  const bodies = () => [...mockPhone.alarms.values()].map(({ at, title, body }) => [at, title, body]);
  const set = async ({ own, safe }: { own: Own; safe: Safe }) => safe.scheduleLocalNotificationAt(new Date(AT), own.alertContent(event));
  /** As the versions before the names have set it. */
  const setLoose = (body: string, eventId = 'e1') => mockPhone.alarms.set(`loose-${eventId}`, { at: AT, title: event.title, body, data: { actionUrl: `/event/${eventId}`, url: `/event/${eventId}` } });
  const others = () => {
    mockPhone.alarms.set('trip', { at: AT, title: 'Pack', body: '', data: { tripId: 't1', tripReminderId: 'x', actionUrl: '/trip/t1' } });
    mockPhone.alarms.set('personal', { at: AT, title: 'Reminder', body: '', data: { reminderId: 'rem_a_b', actionUrl: '/reminders/rem_a_b' } });
    return [...mockPhone.alarms].filter(([id]) => id === 'trip' || id === 'personal');
  };

  it('speaks the language of the last start, and any later run can remove it', async () => {
    await set(await start('en'));
    const rest = others();
    await start('vi');
    expect(bodies()[0]).toEqual([AT, 'Rooftop supper club', 'Sắp bắt đầu — Harbour, Da Nang']);
    const app = await start('ar');
    expect(bodies()[0]).toEqual([AT, 'Rooftop supper club', 'تبدأ الفعالية قريبًا — \u2068Harbour, Da Nang\u2069']);
    expect(mockPhone.alarms.size).toBe(3);
    await set(app); // set again: it takes the place of the first
    expect(mockPhone.alarms.size).toBe(3);
    await app.own.removeAlert({ of: 'event', eventId: 'e1', reminderId: 'r1' });
    expect([...mockPhone.alarms]).toEqual(rest);
  });

  it.each([
    ['Starting soon — Harbour, Da Nang', 'Sắp bắt đầu — Harbour, Da Nang'],
    ['Starting soon —', 'Sắp bắt đầu'],
  ])('of an older version is read from its words on Android: %s', async (old, now) => {
    setLoose(old);
    setLoose(old, 'e2');
    const rest = others();
    const app = await start('vi');
    expect(bodies()).toEqual(expect.arrayContaining([[AT, event.title, now], [AT, event.title, now]]));
    expect(mockPhone.alarms.size).toBe(4);
    await app.own.removeAlert({ of: 'event', eventId: 'e1', reminderId: 'r1' });
    await app.own.removeAlert({ of: 'event', eventId: 'e2', reminderId: 'r2' });
    expect([...mockPhone.alarms]).toEqual(rest);
  });

  it('of an older version gets the new words on an iPhone when the event is opened', async () => {
    mockPhone.os = 'ios';
    setLoose('Starting soon — Harbour, Da Nang');
    const app = await start('vi');
    expect(bodies()).toEqual([[AT, event.title, 'Starting soon — Harbour, Da Nang']]); // an iPhone does not tell the time of an alert
    await app.own.claimEventAlerts('e2', [{ ...event, reminderId: 'r2' }]); // another event
    expect(mockPhone.alarms.size).toBe(1);
    await app.own.claimEventAlerts('e1', [event]);
    expect(bodies()).toEqual([[AT, event.title, 'Sắp bắt đầu — Harbour, Da Nang']]);
  });

  it.each(['android', 'ios'] as const)('is not lost when an older version has set two for one event (%s)', async (os) => {
    mockPhone.os = os;
    const LATER = new Date(Date.parse(AT) + 6 * HOUR).toISOString();
    for (const [id, at] of [['b', AT], ['a', LATER]] as const) mockPhone.alarms.set(id, { at, title: event.title, body: 'Starting soon', data: { url: '/event/e1' } });
    const times = () => bodies().map(([at]) => at).sort();
    const app = await start('vi');
    expect(times()).toEqual([AT, LATER]);
    await app.own.claimEventAlerts('e1', [{ ...event, reminderId: 'r0', at: new Date(Date.now() - HOUR).toISOString() }, event, { ...event, reminderId: 'r2', at: LATER }]);
    expect(times()).toEqual([AT, LATER]);
    expect(new Set(bodies().map(([, , body]) => body))).toEqual(new Set(['Sắp bắt đầu — Harbour, Da Nang']));
    await app.own.removeAlert({ of: 'event', eventId: 'e1', reminderId: 'r1' });
    expect(times()).toEqual([LATER]);
  });

  const starting = { ...event, startsAt: '2099-01-10T10:00:00.000Z', timezone: 'Asia/Tokyo' } as const;

  it('names the start on the clock of the event, in the language of the last start, and stays the alert of the account that set it', async () => {
    const { own, safe } = await start('en');
    (require('../../services/accountId.ts') as typeof import('../../services/accountId.ts'))._setTestAccountId('me');
    await safe.scheduleLocalNotificationAt(new Date(AT), own.alertContent(starting));
    expect(bodies()[0]![2]).toMatch(/^Starts Sat, Jan 10 · 7:00.PM \(Tokyo time\) — Harbour, Da Nang$/);
    const next = await start('vi'); // nobody is signed in yet
    expect(bodies()[0]![2]).toContain('19:00');
    expect([...mockPhone.alarms.values()][0]!.data).toMatchObject({ url: '/event/e1', forAccount: 'me' });
    expect([...await next.safe.cancelAlertsOf('me')]).toEqual(['event-reminder:e1:r1']);
    expect(mockPhone.alarms.size).toBe(0);
  });

  it('of an older version counts as one that rings here, once the event is opened', async () => {
    setLoose('Starting soon — Harbour, Da Nang');
    const app = await start('en');
    await app.own.claimEventAlerts('e1', [starting]);
    expect(bodies()[0]![2]).toMatch(/^Starts Sat, Jan 10/);
    const kept = require('../eventReminderAlerts.ts') as typeof import('../eventReminderAlerts.ts');
    expect([await kept.eventAlertHere('r1'), await kept.startInAlert('r1')]).toEqual([true, starting.startsAt]);
    await kept.dropEventAlert('r1');
    expect(mockPhone.alarms.size).toBe(0);
  });

  it('is not set on a phone that holds none for this event, and stays when the phone refuses the new one or all of them', async () => {
    const app = await start('vi');
    await app.own.claimEventAlerts('e1', [event]);
    expect(mockPhone.alarms.size).toBe(0);
    await set(await start('en'));
    mockPhone.refuse = () => true;
    await start('vi');
    mockPhone.refuse = () => false;
    mockPhone.granted = false;
    await start('vi');
    expect([bodies(), mockPhone.asked]).toEqual([[[AT, event.title, 'Starting soon — Harbour, Da Nang']], 0]); // nor does a start ask for permission
  });
});

it('"Remind me" of a layover speaks the new language, and goes with the layover in any later run', async () => {
  const first = await start('en');
  await first.safe.scheduleLocalNotificationAt(new Date(SOON), first.own.alertContent({ of: 'layover', sessionId: 's1', at: SOON, airport: 'TPE', hardReturnTime: RETURN, timezone: 'Asia/Taipei' }));
  await openLayover(first);
  mockPhone.alarms.set('loose', { at: SOON, title: 'Time to head back to TPE', body: '', data: { actionUrl: '/layover/s1', url: '/layover/s1' } });
  const app = await start('vi');
  expect(rings()).toEqual(expect.arrayContaining([[SOON, 'Đã đến giờ quay lại TPE'], ...VI]));
  await app.own.removeAlert({ of: 'layover', sessionId: 's1' });
  expect(rings()).toEqual(VI); // the return alerts lead to the same page, and are not its business
});
