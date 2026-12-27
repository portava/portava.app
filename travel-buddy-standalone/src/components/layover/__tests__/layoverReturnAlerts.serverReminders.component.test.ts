/**
 * The server sends the two layover return reminders; the phone's own alerts are
 * the backup (owner decision of 27 December 2026, roadmap line 342). When the
 * app learns that the server's reminder arrived, it takes its own alert of that
 * rung back and does not set it again for the same return time.
 *
 * The notifier and the store are in memory; what counts is what the phone still
 * holds afterwards.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  arrivedRemindersKey, cancelReturnAlerts, describeReturnAlerts, planReturnAlerts, returnAlertId, returnAlertsKey,
  serverReminderArrived, setReturnAlertsBy, syncReturnAlerts, type ReturnAlertDeps, type ReturnAlertRung,
} from '../layoverReturnAlerts.ts';

const MIN = 60_000;
const NOW = Date.parse('2026-12-27T10:00:00.000Z');
const DEADLINE = NOW + 3 * 60 * MIN;
const SOON = returnAlertId('s1', 'RETURN_SOON'), LEAVE = returnAlertId('s1', 'RETURN_NOW');

function phone(over: Partial<ReturnAlertDeps> = {}) {
  const store = new Map<string, string>(), held = new Map<string, string>();
  const deps: ReturnAlertDeps = {
    getPermissions: async () => ({ granted: true }),
    schedule: async (at, { identifier }) => { held.set(identifier, at.toISOString()); return identifier; },
    cancel: async (id) => { held.delete(id); },
    read: async (k) => store.get(k) ?? null,
    write: async (k, v) => { store.set(k, v); },
    remove: async (k) => { store.delete(k); },
    scheduledIds: async () => new Set(held.keys()),
    ...over,
  };
  return { deps, store, held };
}
const plan = (deadlineMs = DEADLINE, nowMs = NOW) => planReturnAlerts({ sessionId: 's1', hardReturnTime: new Date(deadlineMs).toISOString(), hardReturnLocal: '21:00', airportCode: 'TPE', nowMs });
/** The data of the server's push, as the notification router sends it. */
const push = (rung: ReturnAlertRung, deadlineMs = DEADLINE, layoverId = 's1') => ({
  notificationId: 'n1', eventType: 'layover.return.leave_now', actionUrl: `/airport/sessions/${layoverId}`,
  layoverReminder: { layoverId, rung, deadline: new Date(deadlineMs).toISOString(), replaceId: `layover:${layoverId}:${rung}` },
});

test('each alert has the name that the server\'s push carries', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  expect([...f.held.keys()]).toEqual(['layover:s1:RETURN_SOON', 'layover:s1:RETURN_NOW']);
});

test('the server\'s reminder takes back the phone\'s alert of that rung alone, and the page does not set it again', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  await serverReminderArrived(push('RETURN_SOON'), f.deps);
  expect([...f.held.keys()]).toEqual([LEAVE]);
  // The push comes up to two minutes before the instant: the page still plans it.
  const status = await syncReturnAlerts(plan(DEADLINE, DEADLINE - 32 * MIN), f.deps);
  expect(status).toEqual({ state: 'scheduled', alerts: [{ rung: 'RETURN_NOW', at: new Date(DEADLINE).toISOString() }], rescheduled: false });
  expect([...f.held.keys()]).toEqual([LEAVE]);
  await serverReminderArrived(push('RETURN_NOW'), f.deps);
  expect(f.held.size).toBe(0);
  expect(await syncReturnAlerts(plan(DEADLINE, DEADLINE - 2 * MIN), f.deps)).toEqual({ state: 'nothing_to_schedule' });
  expect(await syncReturnAlerts(plan(DEADLINE, DEADLINE - MIN), f.deps)).toEqual({ state: 'nothing_to_schedule' });
  expect(f.held.size).toBe(0);
});

test('without a connection nothing arrives and both alerts stay', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
});

test('a return time at least five minutes later gets its alert again; a smaller move does not', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  await serverReminderArrived(push('RETURN_SOON'), f.deps);
  await syncReturnAlerts(plan(DEADLINE + 4 * MIN), f.deps);
  expect([...f.held.keys()]).toEqual([LEAVE]);
  await syncReturnAlerts(plan(DEADLINE + 60 * MIN), f.deps);
  expect([...f.held.entries()]).toEqual([[SOON, new Date(DEADLINE + 30 * MIN).toISOString()], [LEAVE, new Date(DEADLINE + 60 * MIN).toISOString()]]);
});

test('an old reminder, still lying among the notifications, does not take back the alert for a later return time', async () => {
  const f = phone();
  await syncReturnAlerts(plan(DEADLINE + 60 * MIN), f.deps);
  await serverReminderArrived(push('RETURN_NOW'), f.deps);
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
  await serverReminderArrived(push('RETURN_NOW', DEADLINE + 60 * MIN), f.deps);
  await serverReminderArrived(push('RETURN_NOW'), f.deps);
  expect(JSON.parse(f.store.get(arrivedRemindersKey('s1'))!)).toEqual({ RETURN_NOW: new Date(DEADLINE + 60 * MIN).toISOString() });
  expect([...f.held.keys()]).toEqual([SOON]);
});

test('an alert that an older version of the app had set under another name is taken back too', async () => {
  const f = phone();
  f.held.set('old-1', 'x'); f.held.set('old-2', 'x');
  f.store.set(returnAlertsKey('s1'), JSON.stringify({ version: 1, sessionId: 's1', hardReturnTime: new Date(DEADLINE).toISOString(), ids: ['old-1', 'old-2'], alerts: [{ rung: 'RETURN_SOON', at: 'x' }, { rung: 'RETURN_NOW', at: 'x' }] }));
  await serverReminderArrived(push('RETURN_NOW'), f.deps);
  expect([...f.held.keys()]).toEqual(['old-1']);
});

test('a reminder that arrives while the page is setting the alerts still takes its one back', async () => {
  const f = phone();
  await Promise.all([syncReturnAlerts(plan(), f.deps), serverReminderArrived(push('RETURN_SOON'), f.deps)]);
  expect([...f.held.keys()]).toEqual([LEAVE]);
  expect(JSON.parse(f.store.get(returnAlertsKey('s1'))!).ids).toEqual([LEAVE]);
});

test('any other notification, another layover and data that cannot be read change nothing', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  for (const data of [
    null, undefined, {}, { layoverReminder: null }, { layoverReminder: 'x' }, { layoverReminder: { onlyPhonesWithout: true } },
    { layoverReminder: { layoverId: 's1', rung: 'CONNECTION_AT_RISK', deadline: new Date(DEADLINE).toISOString() } },
    { layoverReminder: { layoverId: 's1', rung: 'RETURN_NOW', deadline: 'soon' } }, push('RETURN_NOW', DEADLINE, 's2'),
  ]) await serverReminderArrived(data as never, f.deps);
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
});

test('a phone that cannot remember keeps its own alert: twice is better than never', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  f.deps.write = async () => { throw new Error('disk full'); };
  await serverReminderArrived(push('RETURN_NOW'), f.deps);
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
});

test('ending the layover forgets which reminders had arrived', async () => {
  const f = phone();
  await syncReturnAlerts(plan(), f.deps);
  await serverReminderArrived(push('RETURN_SOON'), f.deps);
  await cancelReturnAlerts('s1', f.deps);
  expect([f.held.size, f.store.size]).toEqual([0, 0]);
});

test('a traveler who reported being back at the airport keeps no alert; one whose report could not be read does', async () => {
  const f = phone(), hardReturnTime = new Date(Date.now() + 3 * 60 * MIN).toISOString();
  const overview = (reentry?: { state: string }) => ({ session: { status: 'returning' }, airport: { iataCode: 'TPE' }, offlineBundle: { returnDeadline: { hardReturnTime } }, localTimes: {}, reentry }) as never;
  await setReturnAlertsBy('s1', overview(), f.deps);
  expect((await setReturnAlertsBy('s1', overview({ state: 'unknown' }), f.deps))?.state).toBe('scheduled');
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
  expect(await setReturnAlertsBy('s1', overview({ state: 'reentered' }), f.deps)).toBeNull();
  expect(f.held.size).toBe(0);
  await setReturnAlertsBy('s1', overview(), f.deps); // out once more
  expect([...f.held.keys()]).toEqual([SOON, LEAVE]);
});

/* Where the two alerts could not be set, the page's "Remind me" set one of its own. It stands in no record: only its name finds it. */
test.each([
  ['back at the airport, on the page', (f: ReturnType<typeof phone>) => setReturnAlertsBy('s1', { session: { status: 'active' }, airport: {}, localTimes: {}, reentry: { state: 'reentered' } } as never, f.deps), false],
  ['back at the airport, on the Safe Return page', (f: ReturnType<typeof phone>) => cancelReturnAlerts('s1', f.deps), false],
  ['a layover that is over', (f: ReturnType<typeof phone>) => setReturnAlertsBy('s1', { session: { status: 'completed' } } as never, f.deps), false],
  ['still out, and no return time was read', (f: ReturnType<typeof phone>) => setReturnAlertsBy('s1', { session: { status: 'active' }, airport: {}, localTimes: {} } as never, f.deps), true],
  ['still out, and one of the two was said by the server', (f: ReturnType<typeof phone>) => syncReturnAlerts({ ...plan(), alerts: [] }, f.deps), true],
])('the alert of "Remind me": %s', async (_name, what, stays) => {
  const f = phone();
  f.held.set('layover:s1:remind_me', 'x'); f.held.set('layover:s2:remind_me', 'x');
  await what(f);
  expect([...f.held.keys()]).toEqual(stays ? ['layover:s1:remind_me', 'layover:s2:remind_me'] : ['layover:s2:remind_me']);
});

test('the root layout hands over every notification that comes while the app is open', () => {
  const root = readFileSync(join(__dirname, '../../../../app/_layout.tsx'), 'utf8');
  expect(root).toMatch(/handleNotification: async \(notification\) => \{ void serverReminderArrived\(notification\.request\.content\.data\); return phoneAlertBehavior\(notification\.request\.content\.data\); \}/);
});

test('the page says who warns, and that one may be heard twice; a refusal still says that nothing will', () => {
  const on = { state: 'scheduled' as const, alerts: [{ rung: 'RETURN_NOW' as const, at: '14:50' }], rescheduled: false };
  expect(describeReturnAlerts(on, (x) => x)).toBe('Return alerts on: 14:50 (head back now).');
  expect(describeReturnAlerts(on, (x) => x, true)).toBe('Return alerts on: 14:50 (head back now). Rumazi sends them, and this phone also keeps them for when it is offline, so you may hear one twice.');
  expect(describeReturnAlerts({ state: 'permission_denied' }, (x) => x, true)).toMatch(/notifications are not allowed/);
});
