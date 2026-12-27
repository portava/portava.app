/**
 * Return alerts — the notification half of census-layover L41 / L18 / L99 /
 * L272, built to the lead's 2026-10-06 ruling on LAYOVER_RETURN_REMINDER_DELIVERY:
 *
 *   "Local notifications are scheduled on the phone at the certified 'return
 *    soon' / 'return now' times and rescheduled when the deadline moves
 *    materially. Nothing goes server-side. Notification permission is the
 *    user's choice, and a denied permission is shown honestly." (The owner changed the third sentence: see the end of this file.)
 *
 * ── WHAT WAS MISSING ─────────────────────────────────────────────────────────
 * The only notification the layover surface ever sent was the traveller's own
 * "Remind me" tap: one alert, 30 minutes before the deadline, scheduled only if
 * they pressed it, with its id held in a `useRef` that a remount forgets — so a
 * moved deadline left it firing at the old time (the server's
 * `reminderDisposition` can only say so in a banner). Nothing fired at
 * RETURN_SOON or RETURN_NOW on its own.
 *
 * ── WHAT THIS DOES ───────────────────────────────────────────────────────────
 * `planReturnAlerts` turns the CERTIFIED hard return time into the two §15
 * instants the server's `computeReturnState` uses — RETURN_SOON at
 * deadline − 30 min, RETURN_NOW at the deadline — and drops any already past.
 * It computes no deadline of its own: the input is the server's.
 *
 * `syncReturnAlerts` makes the phone's scheduled alerts match that plan:
 *   - it NEVER asks for permission. If notifications are not already allowed it
 *     schedules nothing and says why (`permission_denied` when the traveller or
 *     the OS refused, `permission_not_asked` when nobody has asked yet) — the
 *     screen asks only behind the traveller's own tap, with a rationale;
 *   - it keeps what is scheduled when the certified deadline moved by less than
 *     the materiality threshold the SERVER publishes (`returnAlertPolicy`
 *     on the overview), and otherwise cancels and reschedules. Only a server
 *     that publishes none falls back to the old mirrored figure;
 *   - each alert is as loud as the server's §15 ladder says its rung is. Both
 *     rungs ask the traveller to MOVE, so both are actionable and both go out
 *     on the high-importance `layover_return` Android channel, and as
 *     time-sensitive on iOS when the build carries that entitlement: RETURN_NOW
 *     (`urgent`) at max priority, RETURN_SOON (`important`) at high (owner
 *     ruling OD-1012-LAY-1, "prioritize actionable return warnings"; census
 *     L18 / L41 / L99). A rung the ladder calls `normal` or `low` keeps the
 *     platform default;
 *   - a schedule it cannot SEE on the device is not trusted: when the OS no
 *     longer holds an alert this module stored (reinstalled app restored from
 *     a backup, cleared notifications, another caller's cancel-all), or when it
 *     cannot tell, the alerts are scheduled again even though their times are
 *     unchanged (OD-1012-LAY-1, "do not suppress an essential return warning
 *     merely because its scheduled time is unchanged");
 *   - the ids it scheduled are stored per session, so a later mount — or the
 *     end of the layover — can cancel what an earlier mount scheduled;
 *   - a schedule the device refused is `unavailable`, never "on".
 */
import AsyncStorage from '@react-native-async-storage/async-storage'; import type { LayoverOverview, LayoverOverviewRead } from '../../services/layover.ts'; import { airportHourWords } from './layoverFormat.ts';
import {
  cancelScheduledNotification,
  getPermissionsAsync,
  getScheduledNotificationIds,
  iosTimeSensitiveAvailable,
  scheduleLocalNotificationAt,
  setNotificationChannelAsync,
  type LocalNotificationDelivery,
} from '../../lib/safeNotifications.ts';

/** Mirrors the server's `RETURN_SOON_LEAD_MIN` (LayoverSafetyEngine.ts). */
export const RETURN_SOON_LEAD_MIN = 30;
/**
 * FALLBACK ONLY — the server's `REMINDER_MATERIAL_DRIFT_MIN` as it stood when
 * this was written, used when the overview carries no `returnAlertPolicy` (an
 * older server). The figure in force is the one the server publishes.
 */
export const ALERT_MATERIAL_DRIFT_MIN = 5;

export type ReturnAlertRung = 'RETURN_SOON' | 'RETURN_NOW';

/**
 * The wire shape of the server's `returnAlertPolicy`
 * (api-server `LayoverReturnEscalation.ts#returnAlertPolicy`). Structural and
 * every field `unknown`-tolerant: an older server sends none of it, and a value
 * this client cannot read must fall back, not crash or go quiet.
 */
export interface ReturnAlertPolicyWire {
  materialDriftMinutes?: unknown; serverSends?: unknown;
  rungs?: Partial<Record<ReturnAlertRung, { level?: unknown; priority?: unknown } | null>> | null;
}

/**
 * How loud an alert is. `urgent` (leave now) and `actionable` (start heading
 * back) both take the `layover_return` channel; only `default` keeps the
 * platform's own.
 */
export type AlertLoudness = 'urgent' | 'actionable' | 'default';

/** The server's `NotificationPriority` vocabulary (NotificationTemplateService.ts). */
const KNOWN_PRIORITIES: ReadonlySet<string> = new Set(['urgent', 'important', 'normal', 'low']);

/**
 * The loudness of the alert for `rung`, as the server's ladder decides it.
 *
 * Read from the policy when it names a priority this client knows: `urgent` is
 * urgent, `important` is actionable (OD-1012-LAY-1: a warning that asks the
 * traveller to act is prioritized), `normal` and `low` are default. Otherwise —
 * an older server, or a value it cannot read — RETURN_NOW is `urgent` and
 * RETURN_SOON is `actionable`, because both rungs ask the traveller to move:
 * the same direction the server's own `returnEscalationRung` fails in (an
 * over-loud warning a traveller can dismiss, never a silent one they do not
 * hear).
 */
export function alertLoudness(rung: ReturnAlertRung, policy: ReturnAlertPolicyWire | null | undefined): AlertLoudness {
  const priority = policy?.rungs?.[rung]?.priority;
  if (typeof priority === 'string' && KNOWN_PRIORITIES.has(priority)) {
    return priority === 'urgent' ? 'urgent' : priority === 'important' ? 'actionable' : 'default';
  }
  return rung === 'RETURN_NOW' ? 'urgent' : 'actionable';
}

/** The materiality threshold in force: the server's, or the fallback when it sends none. */
export function alertMaterialDriftMin(policy: ReturnAlertPolicyWire | null | undefined): { minutes: number; source: 'server' | 'fallback' } {
  const m = policy?.materialDriftMinutes;
  if (typeof m === 'number' && Number.isFinite(m) && m > 0) return { minutes: m, source: 'server' }; // 0 or less would reschedule on every mount: unreadable, not a rule
  return { minutes: ALERT_MATERIAL_DRIFT_MIN, source: 'fallback' };
}

/**
 * The Android channel an `urgent` return alert is posted on. Without it every
 * alert lands on expo's own fallback channel (HIGH, default sound), so on
 * Android 8+ RETURN_NOW could not differ from RETURN_SOON, and a traveller
 * could not keep "leave now" on while silencing anything else the app posts.
 * `importance: 6` is expo-notifications' OWN `AndroidImportance.HIGH` (DEFAULT=5,
 * HIGH=6, MAX=7 — not Android's 3/4/5), pinned against the installed enum.
 * NO `sound` KEY, deliberately: expo reads `sound` as a string, so a boolean
 * becomes null, and null means a SILENT channel; an absent key is Android's
 * default notification sound (verifier R1 on #681). DND is not bypassed and
 * lock-screen visibility is left to the system: the traveller's settings.
 */
export const LAYOVER_RETURN_CHANNEL_ID = 'layover_return';
export const LAYOVER_RETURN_CHANNEL = {
  name: 'Layover: time to head back',
  importance: 6,
  // (no `sound`: absent = the default sound; see above)
  vibrationPattern: [0, 400, 200, 400],
  enableLights: true,
  bypassDnd: false,
} as const;

/**
 * The delivery request for an alert of this loudness. `default` asks for
 * nothing (the request the app always made). `urgent` and `actionable` name
 * the channel when it exists, ask Android 7 and below for max (urgent) or
 * high (actionable) priority, and ask iOS for time-sensitive only when the
 * build has the entitlement — without it they go at the normal level
 * (OD-1012-LAY-4). iOS applies the traveller's own Time Sensitive and Focus
 * settings to the request; nothing here can override them.
 */
export function alertDelivery(
  loudness: AlertLoudness,
  env: { channelReady: boolean; timeSensitive: boolean },
): LocalNotificationDelivery {
  if (loudness === 'default') return {};
  return {
    ...(env.channelReady ? { channelId: LAYOVER_RETURN_CHANNEL_ID } : {}),
    priority: loudness === 'urgent' ? 'max' : 'high',
    ...(env.timeSensitive ? { interruptionLevel: 'timeSensitive' as const } : {}),
  };
}

export interface PlannedAlert {
  rung: ReturnAlertRung;
  /** From the server's ladder (`alertLoudness`). */
  loudness: AlertLoudness;
  /** ISO instant the alert fires. */
  at: string;
  title: string;
  body: string;
}

export interface ReturnAlertPlan {
  sessionId: string;
  /** The certified hard return time the plan was built from, verbatim. */
  hardReturnTime: string;
  alerts: PlannedAlert[];
  /** The threshold a later sync compares a moved deadline against, and whose it is. */
  materialDriftMin: number;
  materialDriftSource: 'server' | 'fallback';
}

export function planReturnAlerts(input: {
  sessionId: string;
  hardReturnTime: string;
  /** The deadline as the AIRPORT's clock shows it, e.g. "14:50". */
  hardReturnLocal: string | null;
  airportCode: string | null;
  nowMs: number;
  /** The overview's `returnAlertPolicy`. Absent on an older server. */
  policy?: ReturnAlertPolicyWire | null;
}): ReturnAlertPlan {
  const deadlineMs = Date.parse(input.hardReturnTime);
  const drift = alertMaterialDriftMin(input.policy);
  const plan: ReturnAlertPlan = {
    sessionId: input.sessionId,
    hardReturnTime: input.hardReturnTime,
    alerts: [],
    materialDriftMin: drift.minutes,
    materialDriftSource: drift.source,
  };
  // An unreadable deadline plans nothing: an alert at a guessed time would put
  // a notification on a traveller's phone that no certified record produced.
  if (!Number.isFinite(deadlineMs)) return plan;
  const where = input.airportCode ? input.airportCode : 'the airport';
  const hour = input.hardReturnLocal && airportHourWords(input.hardReturnLocal);
  const by = hour ? ` by ${hour}` : '';
  const soonMs = deadlineMs - RETURN_SOON_LEAD_MIN * 60_000;
  if (soonMs > input.nowMs) {
    plan.alerts.push({
      rung: 'RETURN_SOON',
      loudness: alertLoudness('RETURN_SOON', input.policy),
      at: new Date(soonMs).toISOString(),
      title: `Head back to ${where} soon`,
      body: `Start back now to be at the airport${by} for your flight.`,
    });
  }
  if (deadlineMs > input.nowMs) {
    plan.alerts.push({
      rung: 'RETURN_NOW',
      loudness: alertLoudness('RETURN_NOW', input.policy),
      at: new Date(deadlineMs).toISOString(),
      title: `Head back to ${where} now`,
      body: `It is your return time${hour ? ` (${hour})` : ''}. Go to the airport now to make your flight.`,
    });
  }
  return plan;
}

export type ReturnAlertStatus =
  | { state: 'scheduled'; alerts: Array<{ rung: ReturnAlertRung; at: string }>; rescheduled: boolean }
  | { state: 'permission_denied' }
  | { state: 'permission_not_asked' }
  | { state: 'unavailable' }
  | { state: 'nothing_to_schedule' };

interface StoredAlerts {
  version: 1;
  sessionId: string;
  hardReturnTime: string;
  ids: string[];
  /** `loudness` is absent on a record written before wave W: such a record is rescheduled once. */
  alerts: Array<{ rung: ReturnAlertRung; at: string; loudness?: AlertLoudness }>;
}

export interface ReturnAlertDeps {
  getPermissions(): Promise<{ granted?: boolean; status?: string; canAskAgain?: boolean }>;
  schedule(
    at: Date,
    content: { /** The name the alert gets on the phone (`returnAlertId`). */ identifier: string; title: string; body: string; data: Record<string, unknown> },
    delivery?: LocalNotificationDelivery,
  ): Promise<string | null>;
  /** Create the `layover_return` channel; TRUE when an alert may name it. Absent = not available. */
  ensureUrgentChannel?(): Promise<boolean>;
  /** Whether iOS time-sensitive delivery may be requested. Absent = no. */
  timeSensitiveAvailable?(): boolean;
  /**
   * The ids of the notifications the OS still holds for later. NULL (or an
   * absent dependency, or a throw) = this device cannot say, and a stored
   * schedule it cannot see is scheduled again (OD-1012-LAY-1).
   */
  scheduledIds?(): Promise<ReadonlySet<string> | null>;
  cancel(id: string): Promise<void>;
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const defaultReturnAlertDeps: ReturnAlertDeps = {
  getPermissions: () => getPermissionsAsync(),
  schedule: (at, content, delivery) => (delivery ? scheduleLocalNotificationAt(at, content, delivery) : scheduleLocalNotificationAt(at, content)),
  ensureUrgentChannel: () => ensureReturnAlertChannel(),
  timeSensitiveAvailable: () => iosTimeSensitiveAvailable(),
  scheduledIds: () => getScheduledNotificationIds(),
  cancel: (id) => cancelScheduledNotification(id),
  read: (key) => AsyncStorage.getItem(key),
  write: (key, value) => AsyncStorage.setItem(key, value),
  remove: (key) => AsyncStorage.removeItem(key),
};

export function returnAlertsKey(sessionId: string): string {
  return `layover.returnAlerts.v1:${sessionId}`;
}

async function readStored(deps: ReturnAlertDeps, sessionId: string): Promise<StoredAlerts | null> {
  try {
    const raw = await deps.read(returnAlertsKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAlerts>;
    if (parsed.version !== 1 || parsed.sessionId !== sessionId || !Array.isArray(parsed.ids)) return null;
    return parsed as StoredAlerts;
  } catch {
    return null;
  }
}

/**
 * The session states a return alert may be armed for — the server's
 * LAYOVER_LIVE_SESSION_STATUSES (services/airport/LayoverSessionService.ts).
 * A completed, cancelled or expired layover cancels its alerts.
 */
export const RETURN_ALERT_LIVE_STATUSES: ReadonlySet<string> = new Set(['active', 'returning']);

async function cancelNow(sessionId: string, deps: ReturnAlertDeps): Promise<void> {
  const stored = await readStored(deps, sessionId);
  if (stored) for (const id of stored.ids) await deps.cancel(id);
  try { await deps.remove(returnAlertsKey(sessionId)); } catch { /* nothing stored */ }
}

/** `syncReturnAlerts` (at the end of this file) in its turn, with what the server has not said yet. */
async function syncNow(
  plan: ReturnAlertPlan,
  deps: ReturnAlertDeps,
): Promise<ReturnAlertStatus> {
  let perms: { granted?: boolean; status?: string };
  try { perms = await deps.getPermissions(); } catch { perms = {}; }
  // Nothing could be read: this phone has no way to warn, and a control that asks for permission would do nothing.
  if (perms.granted === undefined && perms.status === undefined) return { state: 'unavailable' };
  if (perms.granted !== true) {
    // Never prompt from here. "denied" is the traveller's (or the OS's) answer;
    // anything else means nobody has asked, and the screen asks behind a tap.
    return perms.status === 'denied' ? { state: 'permission_denied' } : { state: 'permission_not_asked' };
  }

  const stored = await readStored(deps, plan.sessionId);
  if (plan.alerts.length === 0) {
    await cancelNow(plan.sessionId, deps);
    return { state: 'nothing_to_schedule' };
  }

  if (stored && stored.ids.length === stored.alerts.length && stored.alerts.length > 0) {
    // The server's rule, applied the way the server applies it
    // (`reminderDisposition`: whole minutes, material at >= the threshold).
    const driftMin = Math.abs(Math.round((Date.parse(plan.hardReturnTime) - Date.parse(stored.hardReturnTime)) / 60_000));
    const sameRungs = stored.alerts.map((a) => a.rung).join() === plan.alerts.map((a) => a.rung).join();
    // An alert scheduled quieter (or louder) than the ladder now says is wrong
    // whatever the deadline did — including every alert stored before alerts
    // carried a loudness at all.
    const sameLoudness = stored.alerts.map((a) => a.loudness ?? '?').join() === plan.alerts.map((a) => a.loudness).join();
    if (Number.isFinite(driftMin) && driftMin < plan.materialDriftMin && sameRungs && sameLoudness && await stillHeldByOs(deps, stored)) {
      return { state: 'scheduled', alerts: stored.alerts.map((a) => ({ rung: a.rung, at: a.at })), rescheduled: false };
    }
  }

  if (stored) for (const id of stored.ids) await deps.cancel(id);
  // The channel is created before the first alert that names it — and only
  // when one does. A channel the OS refused is not named: the alert still goes
  // out at max priority on the default channel rather than not at all.
  let channelReady = false;
  if (plan.alerts.some((a) => a.loudness !== 'default') && deps.ensureUrgentChannel) {
    try { channelReady = (await deps.ensureUrgentChannel()) === true; } catch { channelReady = false; }
  }
  let timeSensitive = false;
  try { timeSensitive = deps.timeSensitiveAvailable?.() === true; } catch { timeSensitive = false; }
  const ids: string[] = [];
  for (const a of plan.alerts) {
    const content = {
      identifier: returnAlertId(plan.sessionId, a.rung), title: a.title,
      body: a.body,
      data: { actionUrl: `/layover/${plan.sessionId}`, url: `/layover/${plan.sessionId}`, rung: a.rung },
    };
    const delivery = alertDelivery(a.loudness, { channelReady, timeSensitive });
    const id = Object.keys(delivery).length > 0
      ? await deps.schedule(new Date(a.at), content, delivery)
      : await deps.schedule(new Date(a.at), content);
    if (!id) {
      // Half a set of alerts is not "alerts on". Undo what did schedule and say so.
      for (const done of ids) await deps.cancel(done);
      try { await deps.remove(returnAlertsKey(plan.sessionId)); } catch { /* nothing stored */ }
      return { state: 'unavailable' };
    }
    ids.push(id);
  }
  const record: StoredAlerts = {
    version: 1,
    sessionId: plan.sessionId,
    hardReturnTime: plan.hardReturnTime,
    ids,
    alerts: plan.alerts.map((a) => ({ rung: a.rung, at: a.at, loudness: a.loudness })),
  };
  try {
    await deps.write(returnAlertsKey(plan.sessionId), JSON.stringify(record));
  } catch {
    // Alerts this device cannot record are alerts it cannot cancel or move: the
    // next mount would schedule a SECOND pair beside them (verifier minor 10).
    // Undo them and say so, as a half-scheduled set is undone above.
    for (const done of ids) await deps.cancel(done);
    return { state: 'unavailable' };
  }
  return { state: 'scheduled', alerts: plan.alerts.map((a) => ({ rung: a.rung, at: a.at })), rescheduled: stored !== null };
}

/**
 * OD-1012-LAY-1 — is every alert this module stored still waiting in the OS?
 *
 * Keeping a stored schedule is how duplicates are suppressed (same rung, same
 * session, the time has not moved materially). It is only a duplicate if the
 * phone still HOLDS it: an alert the OS has dropped would otherwise be
 * "kept" forever and never fire. Unknown is not "held" — scheduling again
 * cancels first, so the cost of being wrong that way is one replaced entry,
 * never a second notification.
 */
async function stillHeldByOs(deps: ReturnAlertDeps, stored: StoredAlerts): Promise<boolean> {
  if (!deps.scheduledIds) return false;
  let held: ReadonlySet<string> | null;
  try { held = await deps.scheduledIds(); } catch { return false; }
  if (!held) return false;
  return stored.ids.every((id) => held!.has(id));
}

/** The sentence the dashboard shows for a status. Never claims "on" without a schedule. `serverToo`: the server sends them and has this phone's address. */
export function describeReturnAlerts(status: ReturnAlertStatus | null, fmt: (iso: string) => string, serverToo = false): string | null {
  if (!status) return null;
  switch (status.state) {
    case 'scheduled': {
      const soon = status.alerts.find((a) => a.rung === 'RETURN_SOON');
      const now = status.alerts.find((a) => a.rung === 'RETURN_NOW');
      const parts = [soon ? `${fmt(soon.at)} (head back soon)` : null, now ? `${fmt(now.at)} (head back now)` : null].filter(Boolean);
      return `Return alerts on: ${parts.join(' and ')}.${serverToo ? ' Rumazi sends them, and this phone also keeps them for when it is offline, so you may hear one twice.' : ''}`;
    }
    case 'permission_denied':
      return 'Return alerts are off: notifications are not allowed for Rumazi. Turn them on in Settings to be warned when it is time to head back.';
    case 'permission_not_asked':
      return 'Return alerts are off. Turn them on to be warned when it is time to head back.';
    case 'unavailable':
      return 'Return alerts could not be set on this device. Keep an eye on the countdown.';
    case 'nothing_to_schedule':
      return null;
  }
}

/** True when it is known that this phone will not warn. The page must then not say that a reminder is set. */
export function phoneCannotWarn(status: ReturnAlertStatus | null): boolean {
  return status !== null && (status.state === 'permission_denied' || status.state === 'permission_not_asked' || status.state === 'unavailable');
}

// ── By what the alerts are set ───────────────────────────────────────────────

/**
 * What this phone should hold for a layover, by the server's overview of it: the one rule, for the layover's own page and
 * for whoever changes the layover from somewhere else. Null: it is over or the traveler is back at the airport, and its alerts are cancelled. Undefined: the
 * overview has no return time, so nothing was decided and nothing was touched. It never asks for permission.
 */
export async function setReturnAlertsBy(
  sessionId: string, overview: Pick<LayoverOverview, 'session' | 'airport' | 'offlineBundle' | 'localTimes' | 'returnAlertPolicy' | 'reentry'>, deps: ReturnAlertDeps = defaultReturnAlertDeps,
): Promise<ReturnAlertStatus | null | undefined> {
  // An ended layover has no deadline to warn about, though its overview still serves the old bundle.
  if (!RETURN_ALERT_LIVE_STATUSES.has(String(overview.session.status))) {
    await cancelReturnAlerts(sessionId, deps);
    return null;
  } if (overview.reentry?.state === 'reentered') { await cancelReturnAlerts(sessionId, deps); return null; } // back at the airport by their own report: nobody to call back
  const hardReturnTime = overview.offlineBundle?.returnDeadline?.hardReturnTime ?? null;
  if (!hardReturnTime) return undefined;
  return syncReturnAlerts(planReturnAlerts({
    sessionId, hardReturnTime,
    hardReturnLocal: overview.localTimes?.hardReturnLocal ?? null,
    airportCode: overview.airport.iataCode ?? null,
    nowMs: Date.now(), policy: overview.returnAlertPolicy ?? null,
  }), deps);
}

/**
 * These layovers may have other times than when their page was last open. Where this phone holds alerts for one, they are
 * set again by what `read`, the overview's own read, says of it now. False: that could not be done for one of them, and it may still hold the old ones.
 */
export async function renewReturnAlerts(sessionIds: readonly string[], read: (sessionId: string) => Promise<LayoverOverviewRead>, deps: ReturnAlertDeps = defaultReturnAlertDeps): Promise<boolean> {
  let all = true;
  for (const id of new Set(sessionIds)) {
    if (!await readStored(deps, id)) continue;
    const status = await read(id).then((r) => (r.ok ? setReturnAlertsBy(id, r.overview, deps) : undefined)).catch(() => undefined);
    if (status === undefined || status?.state === 'unavailable') all = false;
  }
  return all;
}

// ── The server sends them too (owner decision of 27 December 2026, roadmap line 342) ──
//
// When the overview's `returnAlertPolicy` says `serverSends`, the server pushes the same two reminders, with the same
// words, up to two minutes before their instant. The alerts here stay as the backup for a phone without a connection.
// When this app learns that the server's reminder has arrived, it takes its own alert of that rung back and does not set
// it again unless the return time moves later by the materiality threshold.
// A person hears BOTH when the push comes while the app is not open: then nothing here runs. They are a minute or two
// apart. Both have one name (`returnAlertId`), by which the phone shows the later in place of the earlier.

/** Which of the server's reminders this phone has had: rung → the return time it was for. */
export function arrivedRemindersKey(sessionId: string): string {
  return `layover.returnRemindersArrived.v1:${sessionId}`;
}

/** The name of an alert on the phone. The server's push carries the same one (LayoverReturnEscalation.ts `returnReminderReplaceId`). */
export function returnAlertId(sessionId: string, rung: ReturnAlertRung): string {
  return `layover:${sessionId}:${rung}`;
}
/** The name of the page's own "Remind me" alert, which stands only where the two above could not be set. */ export const remindMeAlertId = (sessionId: string): string => `layover:${sessionId}:remind_me`;
/** Android: the channel that the return alerts and the server's return pushes name. It must be there before the first push. */
export function ensureReturnAlertChannel(): Promise<boolean> {
  return setNotificationChannelAsync(LAYOVER_RETURN_CHANNEL_ID, { ...LAYOVER_RETURN_CHANNEL, vibrationPattern: [...LAYOVER_RETURN_CHANNEL.vibrationPattern] });
}

/** A reminder can arrive while the page is setting the alerts. One after the other, or each would undo what the other wrote. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work);
  last = mine.catch(() => {});
  return mine;
}

/** Hold these alerts and no others. What the server has said already is not set again. */
export function syncReturnAlerts(plan: ReturnAlertPlan, deps: ReturnAlertDeps = defaultReturnAlertDeps): Promise<ReturnAlertStatus> {
  return inTurn(async () => {
    const arrived = await readArrived(deps, plan.sessionId);
    return syncNow({ ...plan, alerts: plan.alerts.filter((a) => !saidAlready(arrived[a.rung], plan.hardReturnTime, plan.materialDriftMin)) }, deps);
  });
}

/** Nobody has to head back any more: cancel every alert this module stored for the session, and forget them, and the page's "Remind me". */
export function cancelReturnAlerts(sessionId: string, deps: ReturnAlertDeps = defaultReturnAlertDeps): Promise<void> {
  return inTurn(async () => {
    await cancelNow(sessionId, deps); await deps.cancel(remindMeAlertId(sessionId));
    try { await deps.remove(arrivedRemindersKey(sessionId)); } catch { /* nothing stored */ }
  });
}

async function readArrived(deps: ReturnAlertDeps, sessionId: string): Promise<Partial<Record<ReturnAlertRung, string>>> {
  try {
    const kept: unknown = JSON.parse((await deps.read(arrivedRemindersKey(sessionId))) ?? '{}');
    return kept && typeof kept === 'object' ? kept as Partial<Record<ReturnAlertRung, string>> : {};
  } catch { return {}; } // unreadable: the phone's own alert stays
}

/** The server's rule for its own reminders: said again only for a return time later by at least the threshold. */
const saidAlready = (saidFor: unknown, hardReturnTime: string, driftMin: number): boolean =>
  typeof saidFor === 'string' && Date.parse(hardReturnTime) - Date.parse(saidFor) < driftMin * 60_000;

/**
 * A notification has reached this phone. If it is the server's timed return reminder, the phone's own alert of the same
 * rung is taken back, and it is remembered, so that the layover's page does not set it again. Anything else is left
 * alone. An alert for a later return time than the reminder's stays.
 */
export async function serverReminderArrived(data: Record<string, unknown> | null | undefined, deps: ReturnAlertDeps = defaultReturnAlertDeps): Promise<void> {
  const said = data?.layoverReminder as { layoverId?: unknown; rung?: unknown; deadline?: unknown } | null | undefined;
  if (!said || typeof said !== 'object' || typeof said.layoverId !== 'string' || typeof said.deadline !== 'string' || !Number.isFinite(Date.parse(said.deadline))) return;
  if (said.rung !== 'RETURN_SOON' && said.rung !== 'RETURN_NOW') return;
  const { layoverId, rung, deadline } = said as { layoverId: string; rung: ReturnAlertRung; deadline: string };
  await inTurn(async () => {
    try {
      const arrived = await readArrived(deps, layoverId);
      // One that lies among the phone's notifications is seen again and again, also after a newer one.
      if (saidAlready(arrived[rung], deadline, 0) || arrived[rung] === deadline) return;
      await deps.write(arrivedRemindersKey(layoverId), JSON.stringify({ ...arrived, [rung]: deadline }));
      const stored = await readStored(deps, layoverId);
      if (!stored || stored.ids.length !== stored.alerts.length || !saidAlready(deadline, stored.hardReturnTime, ALERT_MATERIAL_DRIFT_MIN)) return;
      const mine = stored.alerts.findIndex((a) => a.rung === rung);
      if (mine < 0) return;
      await deps.cancel(stored.ids[mine]!);
      const without = <T,>(list: T[]) => list.filter((_, i) => i !== mine);
      await deps.write(returnAlertsKey(layoverId), JSON.stringify({ ...stored, ids: without(stored.ids), alerts: without(stored.alerts) }));
    } catch { /* the phone's own alert then rings too */ }
  });
}
