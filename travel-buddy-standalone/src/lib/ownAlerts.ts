/**
 * The single alerts a person asks for: the reminder of an event, and "Remind me" on a layover without return alerts
 * (those are in layoverReturnAlerts.ts). The phone keeps such an alert, with the words it was given, until it rings,
 * and the app may have started again many times by then. So each has a name that every later run can work out, to replace
 * or remove it, and carries what its words are made of, so that a run in another language can make them again.
 *
 * Alerts of the versions before the names have neither, and are in English. They are "loose" here.
 */
import { fmtClock } from '../components/layover/layoverFormat.ts';
import { appLocale, tr } from '../i18n/index.ts';
import { eventWhen } from './eventDateTime.ts'; import { keepEventAlert } from './eventReminderAlerts.ts';
import { ALERT_ACCOUNT, cancelScheduledNotification, getPermissionsAsync, getScheduledNotifications, scheduleLocalNotificationAt, type ScheduledNotification } from './safeNotifications.ts';

/** `reminderId` is empty for a loose alert that was found on the phone: only the server knows which reminder it is. Nor does it tell the start. */
export type EventAlert = { of: 'event'; eventId: string; reminderId: string; at: string; title: string; place: string; startsAt?: string | null; timezone?: string | null };
type LayoverAlert = { of: 'layover'; sessionId: string; at: string; airport: string; hardReturnTime: string; timezone: string | null };
type OwnAlert = EventAlert | LayoverAlert;
/** Which alert, without its words. */
type Which = Pick<EventAlert, 'of' | 'eventId' | 'reminderId'> | Pick<LayoverAlert, 'of' | 'sessionId'>;

export const alertNameOf = (a: Which): string => (a.of === 'event' ? `event-reminder:${a.eventId}:${a.reminderId}` : `layover-reminder:${a.sessionId}`);
const pageOf = (a: Which): string => (a.of === 'event' ? `/event/${a.eventId}` : `/layover/${a.sessionId}`);

/** It names the start when it knows it: "starting soon" is not so a day before. */
function startWords({ startsAt, timezone, place }: EventAlert): string {
  if (!startsAt) return place ? tr('system.eventStartsSoonAt', { place }) : tr('system.eventStartsSoon');
  const when = eventWhen(startsAt, timezone);
  return place ? tr('system.eventStartsWhenAt', { when, place }) : tr('system.eventStartsWhen', { when });
}

/** What to hand to scheduleLocalNotificationAt, in the language of this run. */
export function alertContent(a: OwnAlert): { identifier: string; title: string; body: string; data: Record<string, string> } {
  const url = pageOf(a);
  return {
    identifier: alertNameOf(a),
    ...(a.of === 'event'
      ? { title: a.title, body: startWords(a) }
      : { title: tr('system.headBackTime', { airport: a.airport }), body: tr('system.headBackTimeBody', { time: fmtClock(a.hardReturnTime, a.timezone) }) }),
    data: { actionUrl: url, url, madeOf: JSON.stringify({ ...a, language: appLocale() }) },
  };
}

type Made = OwnAlert & { language: string };

function madeOf({ data }: ScheduledNotification): Made | null {
  try { return JSON.parse(String(data.madeOf ?? null)); } catch { return null; }
}

/** A loose event alert, read from its English words. Only Android tells its time; for an iPhone see claimEventAlerts. */
function readLoose({ title, body, data, at }: ScheduledNotification): Made | null {
  const eventId = /^\/event\/([\w-]+)$/.exec(String(data.url))?.[1];
  const words = /^Starting soon(?: —(.*))?$/.exec(body);
  return eventId && words && at !== null
    ? { of: 'event', eventId, reminderId: '', at: new Date(at).toISOString(), title, place: words[1]?.trim() ?? '', language: 'en' } : null;
}

/** The loose alerts for a page. The return alerts of a layover lead to its page too; they have a rung. */
async function looseFor(page: string): Promise<string[]> {
  let held: ScheduledNotification[] = [];
  try { held = await getScheduledNotifications(); } catch { /* removing by name must not depend on the list */ }
  return held.filter((one) => {
    const made = madeOf(one);
    return one.data.url === page && one.data.rung === undefined && (!made || (made.of === 'event' && !made.reminderId));
  }).map(({ identifier }) => identifier);
}

const cancelAll = async (ids: string[]): Promise<void> => { for (const id of ids) await cancelScheduledNotification(id); };

/** Whichever run of the app has set it. */
export async function removeAlert(a: Which): Promise<void> {
  await cancelAll([alertNameOf(a), ...await looseFor(pageOf(a))]);
}

/** Now that the server has told ALL reminders of this event that are still to come: they take the place of its loose alerts. */
export async function claimEventAlerts(eventId: string, reminders: Omit<EventAlert, 'of' | 'eventId'>[]): Promise<void> {
  const alerts = reminders.filter(({ at }) => Date.parse(at) > Date.now()).map((a): EventAlert => ({ of: 'event', eventId, ...a }));
  const loose = await looseFor(`/event/${eventId}`);
  if (loose.length === 0 || alerts.length === 0 || (await getPermissionsAsync()).granted !== true) return;
  for (const a of alerts) {
    const set = a.startsAt ? keepEventAlert(a.reminderId, new Date(a.at), alertContent(a), a.startsAt) : scheduleLocalNotificationAt(new Date(a.at), alertContent(a));
    if (!await set) return;
  }
  await cancelAll(loose);
}

/** Called at every start of the app, which is what a change of language brings. An alert that the phone refuses stays as it was. */
export async function renewAlerts(): Promise<void> {
  if ((await getPermissionsAsync()).granted !== true) return; // never asks
  for (const held of await getScheduledNotifications()) {
    const made = madeOf(held) ?? readLoose(held);
    if (!made || made.language === appLocale()) continue;
    // Under the name it has: there may be two loose alerts for an event, and only the server knows whether both count.
    // And for whom it was: at the start nobody is signed in yet, and the end of that login takes it back.
    const words = alertContent(made), owner = held.data[ALERT_ACCOUNT];
    await scheduleLocalNotificationAt(new Date(made.at), { ...words, data: { ...words.data, ...(owner ? { [ALERT_ACCOUNT]: owner } : {}) }, identifier: held.identifier });
  }
}
