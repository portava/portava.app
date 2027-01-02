/**
 * LayoverReturnEscalation — the §15 escalation ladder's NOTIFICATION half.
 *
 * ── WHO OWNS THIS, AND WHY IT SITS BESIDE LayoverSafeReturnService ──────────
 * census L18: *"**Safe Return** owns escalation, return-state UX, notification
 * priority; must not recompute core feasibility."* On this surface Safe Return
 * is `LayoverSafeReturnService` — the module that already owns the §15 posture
 * — so the priority is decided in its own directory, one file over, and
 * `safeReturnPosture` ASKS for it rather than deciding it inline.
 *
 * It is deliberately NOT in `services/safeReturn/`. That directory is the Safe
 * Return PRODUCT: check-in timers, a trusted circle, missed-check-in
 * escalation over `safe_return_sessions`. A layover's return ladder is a
 * different object with a different clock, and filing it there would put two
 * unrelated escalation vocabularies in one namespace. What it does share with
 * that product is the vocabulary that matters — the app's own
 * `NotificationPriority`, imported rather than re-spelled.
 *
 * `LayoverSafetyEngine` DERIVES the four states; neither it nor the posture may
 * decide how loud a message is, because that decision is read by the
 * notification pipeline and has to be made in the pipeline's own vocabulary.
 *
 * ── WHAT WAS ACTUALLY MISSING ───────────────────────────────────────────────
 * Nothing in the layover surface carried a notification priority at all. The
 * four rungs were indistinguishable to `NotificationPreferenceService`, which
 * is the code that decides whether a message reaches a traveller: its rule is
 *
 *     const isSafetyCritical = priority === 'urgent' || category === 'admin';
 *     if (prefs.quietHoursEnabled && !safetyOverrideApplies && isQuietHour) drop push
 *
 * — so without a priority, a "you must leave for the airport NOW" alert and a
 * "here are some ideas" nudge were the same message, and a traveller with quiet
 * hours enabled (the default window is 22:00–08:00, i.e. exactly a night
 * layover) would have received NEITHER. The priority below is what makes the
 * top two rungs survive that filter and keeps the bottom two subject to it.
 *
 * ── WHAT THIS FILE DOES NOT DO ──────────────────────────────────────────────
 * IT SENDS NOTHING. The owner decided on 27 December 2026 that the server sends
 * the two timed return reminders and the phone keeps its own alerts as a backup
 * (`LAYOVER_RETURN_REMINDER_DELIVERY`, docs/architecture/blocker-ledger.md);
 * the sender is LayoverReturnReminders.ts, behind a switch that is off. Here no
 * push provider is called, no row is written, no schedule is created. This is
 * the PRIORITY a message carries, published so that the client (which schedules
 * the local alert) and the server's sender read the same ladder instead of each
 * inventing one. census L41's notification half needs a SENDER as well as a
 * priority, and this file is only the priority.
 *
 * IT RECOMPUTES NOTHING. The only input is a `LayoverReturnState` that has
 * already been certified upstream. There is no import of `computeReturnDeadline`,
 * `computeWindow`, `computeBuffer`, `certifySessionFeasibility` or `assess` in
 * this file and `__tests__/layoverReturnEscalation.test.ts` reads the import
 * lines to keep it that way — L18's "must not recompute core feasibility" is a
 * boundary, and a boundary that is only described in a comment is not enforced.
 */
import type {
  NotificationChannel,
  NotificationPriority,
} from "../notifications/NotificationTemplateService.js";
import { RETURN_SOON_LEAD_MIN, type LayoverReturnState } from "./LayoverSafetyEngine.js";

/** The four rung levels, in order. Exported so a caller can bound-check one. */
export const ESCALATION_LEVELS = [0, 1, 2, 3] as const;
export type EscalationLevel = (typeof ESCALATION_LEVELS)[number];

export interface ReturnEscalationRung {
  /** The certified §15 state this rung answers. Never derived here. */
  state: LayoverReturnState;
  /** Position on the ladder. Strictly increasing; a client may compare them. */
  level: EscalationLevel;
  /**
   * The app's own priority vocabulary — imported, never re-spelled, so a rung
   * cannot invent a value `NotificationPreferenceService` does not understand.
   * `urgent` is the ONLY value that survives quiet hours and a push-off
   * setting, which is why it starts at RETURN_NOW and not before.
   */
  priority: NotificationPriority;
  /**
   * The channels this rung ASKS for. The pipeline narrows them against the
   * traveller's preferences; this is the request, not the outcome.
   */
  channels: NotificationChannel[];
  /**
   * §13 L120 / §15: exploration-first affordances are de-emphasised from
   * RETURN_SOON and collapsed from RETURN_NOW. Carried beside the priority
   * because "how loud" and "what does the screen do" are one decision at a
   * rung, and splitting them is how the two drifted apart before.
   */
  deEmphasiseDiscovery: boolean;
  /**
   * TRUE when a message at this rung is allowed to interrupt quiet hours. It is
   * NOT an independent switch — it is `priority === "urgent"`, which is the
   * pipeline's own rule, restated here as a readable field so a client does not
   * have to know that rule to render a warning about it.
   */
  piercesQuietHours: boolean;
  /**
   * One line a surface may show beside the rung. Deliberately contains no
   * time, no place and no number: every figure a traveller acts on comes from
   * the certified record, and a second copy here is a second source of truth.
   */
  label: string;
  /**
   * OD-1012-LAY-1 — what the traveller must DO at this rung. The unit a return
   * warning is about: a warning goes out when this changes, never because a
   * time moved while it held (`returnActionChange`).
   */
  requiredAction: ReturnRequiredAction;
}

/**
 * OD-1012-LAY-1 (owner, 2026-10-12): "prioritize actionable return warnings,
 * notify when the required action changes, and suppress duplicates. Do not
 * suppress an essential return warning merely because its scheduled time is
 * unchanged."
 *
 * The required action is read off the ladder, one per rung, and nowhere else:
 *   explore             NORMAL              nothing to do yet
 *   start_heading_back  RETURN_SOON         ACTIONABLE
 *   leave_now           RETURN_NOW          ACTIONABLE and ESSENTIAL
 *   get_help            CONNECTION_AT_RISK  ACTIONABLE and ESSENTIAL
 * "Actionable" is every rung that asks the traveller to move (level >= 1).
 * "Essential" is a rung whose priority is `urgent` — the rungs the ladder
 * already lets through quiet hours — and an essential warning is never
 * suppressed for a reason that is not "this traveller already has it" (it is ATTEMPTED, never guaranteed; LAY-4a bounds the attempts).
 */
export const RETURN_REQUIRED_ACTIONS = ["explore", "start_heading_back", "leave_now", "get_help"] as const;
export type ReturnRequiredAction = (typeof RETURN_REQUIRED_ACTIONS)[number];

/**
 * The ladder, in order, as data.
 *
 * `notifyCrew` in `safeReturnPosture` turns on one step earlier than the spec
 * attaches it; this ladder keeps the same discipline in the other direction —
 * `urgent` is withheld until the deadline has actually passed. An `urgent`
 * priority overrides a traveller's own push settings, and spending that
 * override on a thirty-minute warning is how the override stops meaning
 * anything by the time it matters.
 */
export const RETURN_ESCALATION_LADDER: readonly ReturnEscalationRung[] = [
  {
    state: "NORMAL",
    level: 0,
    priority: "low",
    channels: ["in_app"],
    deEmphasiseDiscovery: false,
    piercesQuietHours: false,
    label: "You have time — explore.",
    requiredAction: "explore",
  },
  {
    state: "RETURN_SOON",
    level: 1,
    priority: "important",
    channels: ["in_app", "push"],
    deEmphasiseDiscovery: true,
    piercesQuietHours: false,
    label: "Start wrapping up and plan your way back.",
    requiredAction: "start_heading_back",
  },
  {
    state: "RETURN_NOW",
    level: 2,
    priority: "urgent",
    channels: ["in_app", "push"],
    deEmphasiseDiscovery: true,
    piercesQuietHours: true,
    label: "Head back to the airport now.",
    requiredAction: "leave_now",
  },
  {
    state: "CONNECTION_AT_RISK",
    level: 3,
    priority: "urgent",
    channels: ["in_app", "push"],
    deEmphasiseDiscovery: true,
    piercesQuietHours: true,
    label: "Your connection is at risk — get to the airport and find help.",
    requiredAction: "get_help",
  },
] as const;

const BY_STATE = new Map<LayoverReturnState, ReturnEscalationRung>(
  RETURN_ESCALATION_LADDER.map((r) => [r.state, r]),
);

/**
 * The rung for a certified state.
 *
 * TOTAL over `LayoverReturnState` by construction, and the fallback is the
 * TOP rung rather than the bottom one: if a state is ever added upstream and
 * this table is not updated, the failure should be an over-loud alert a
 * traveller can dismiss, not a silent one they never receive.
 */
export function returnEscalationRung(state: LayoverReturnState): ReturnEscalationRung {
  return BY_STATE.get(state) ?? RETURN_ESCALATION_LADDER[RETURN_ESCALATION_LADDER.length - 1]!;
}

/**
 * The rung, shaped for the wire.
 *
 * A separate type from `ReturnEscalationRung` so that adding an internal field
 * to the ladder is not automatically a published API change.
 */
export interface ReturnNotificationPosture {
  level: EscalationLevel;
  priority: NotificationPriority;
  channels: NotificationChannel[];
  piercesQuietHours: boolean;
  deEmphasiseDiscovery: boolean;
  label: string;
  /** OD-1012-LAY-1: what the traveller must do at this rung (additive). */
  requiredAction: ReturnRequiredAction;
  /** OD-1012-LAY-1: the rung asks the traveller to move (level >= 1). */
  actionable: boolean;
  /**
   * Stated on every response so no reader mistakes a published priority for a
   * message that was sent. See the owner boundary in this file's header.
   */
  delivery: "not_sent_here";
}

export function returnNotificationPosture(state: LayoverReturnState): ReturnNotificationPosture {
  const rung = returnEscalationRung(state);
  return {
    level: rung.level,
    priority: rung.priority,
    channels: [...rung.channels],
    piercesQuietHours: rung.piercesQuietHours,
    deEmphasiseDiscovery: rung.deEmphasiseDiscovery,
    label: rung.label,
    requiredAction: rung.requiredAction,
    actionable: rung.level >= 1,
    delivery: "not_sent_here",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// §24 L265 / §11.1 L99 — the material-change threshold for a reminder already
// scheduled
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How far the certified deadline must move before an already-scheduled reminder
 * is worth replacing, in minutes.
 *
 * ── WHY A THRESHOLD AT ALL, AND WHY FIVE ────────────────────────────────────
 * census L265 asks for "material-change threshold + suppression/debounce". The
 * debounce half was already real — the client cancels the previous local
 * notification before scheduling a new one and never stacks them — and the
 * threshold half did not exist, because nothing compared a scheduled reminder
 * against the deadline it was scheduled for.
 *
 * Without a threshold, the correct-on-every-change rule is a storm: every
 * `+15m` press, every re-certification that shifts a buffer by a minute, would
 * cancel and re-raise a notification. With too large a threshold the reminder
 * is quietly wrong. Five minutes is the smallest movement that changes what a
 * traveller DOES — it is under the smallest shift the flight-change card offers
 * (15 minutes), so every real edit crosses it, and above the sub-minute jitter
 * that a re-certification at a different instant produces on its own.
 */
export const REMINDER_MATERIAL_DRIFT_MIN = 5;

/**
 * What should happen to a reminder the traveller already asked for.
 *
 * `none`       nothing is scheduled, or what is stored cannot be read
 * `keep`       scheduled, still aligned — or drifted below the threshold
 * `fired`      its moment has passed and the deadline has not materially moved
 * `reschedule` the deadline moved materially; this is the instant to move it to
 * `cancel`     it can no longer warn anybody, and moving it would be a lie
 */
export type ReminderAction = "none" | "keep" | "fired" | "reschedule" | "cancel";

export interface ReminderDisposition {
  action: ReminderAction;
  /** A stable token, never a sentence — clients render their own words. */
  reason:
    | "no_reminder_scheduled"
    | "reminder_unreadable"
    | "aligned"
    | "below_material_threshold"
    | "already_fired"
    | "deadline_moved"
    | "deadline_moved_after_fire"
    | "rung_already_passed"
    | "deadline_passed";
  /**
   * Minutes the certified deadline has moved relative to the moment this
   * reminder was scheduled against. POSITIVE means the flight went later, so
   * the reminder now fires too early; NEGATIVE means it was brought forward and
   * the reminder fires too late — the direction that costs a traveller warning
   * time rather than giving them extra.
   */
  driftMinutes: number;
  /** Whether that drift crossed `REMINDER_MATERIAL_DRIFT_MIN`. */
  materialChange: boolean;
  /** The instant to schedule at, or null when there is nothing to schedule. */
  firesAt: string | null;
  /** The instant currently stored, so a surface can say what it is replacing. */
  staleFiresAt: string | null;
  /** The §15 rung now in force. Read from the ladder; never derived here. */
  rung: ReturnNotificationPosture;
}

/**
 * Decide, without sending anything.
 *
 * THE LEAD IS NOT A PARAMETER, AND THAT IS THE POINT. The one reminder this
 * product schedules is set 30 minutes before the certified hard return, which
 * is `RETURN_SOON_LEAD_MIN` — the same constant that puts the §15 ladder onto
 * its RETURN_SOON rung. The reminder IS the RETURN_SOON warning, delivered by
 * the only path this tree has, so the drift below is measured against the rung
 * rather than against a number the caller passes in and could disagree about.
 *
 * `reminderAt` is what the SERVER stored (`layover_sessions.return_reminder_at`),
 * not what the device holds. Those can disagree — a device that was offline
 * when the schedule failed is a separate gap, named in this lane's report — and
 * this function answers about the stored one, which is what every surface
 * reads when it renders "Reminder set".
 */
export function reminderDisposition(input: {
  reminderAt: string | null;
  hardReturnTime: Date;
  returnState: LayoverReturnState;
  nowMs: number;
}): ReminderDisposition {
  const { reminderAt, hardReturnTime, returnState, nowMs } = input;
  const rung = returnNotificationPosture(returnState);
  const base = { driftMinutes: 0, materialChange: false, firesAt: null, staleFiresAt: null, rung };

  if (!reminderAt) return { ...base, action: "none", reason: "no_reminder_scheduled" };
  const storedMs = Date.parse(reminderAt);
  if (!Number.isFinite(storedMs)) {
    // A stored value nobody can read is not a reminder at a default time. It is
    // an unknown, and guessing one here would put a notification on a
    // traveller's phone at an instant no certified record produced.
    return { ...base, action: "none", reason: "reminder_unreadable" };
  }

  const deadlineMs = hardReturnTime.getTime();
  const correctMs = deadlineMs - RETURN_SOON_LEAD_MIN * 60_000;
  const driftMinutes = Math.round((correctMs - storedMs) / 60_000);
  const materialChange = Math.abs(driftMinutes) >= REMINDER_MATERIAL_DRIFT_MIN;
  const staleFiresAt = new Date(storedMs).toISOString();

  // A deadline that has already passed cannot be warned about. This is checked
  // before the threshold: a reminder for a flight that has gone is wrong by
  // more than a number of minutes.
  if (deadlineMs <= nowMs) {
    return { ...base, action: "cancel", reason: "deadline_passed", driftMinutes, materialChange, staleFiresAt };
  }

  if (!materialChange) {
    if (storedMs <= nowMs) {
      return { ...base, action: "fired", reason: "already_fired", driftMinutes, staleFiresAt };
    }
    return {
      ...base,
      action: "keep",
      reason: driftMinutes === 0 ? "aligned" : "below_material_threshold",
      driftMinutes,
      staleFiresAt,
    };
  }

  // Material, but the warning it would carry is already spent: "start heading
  // back in thirty minutes" is not something to say to somebody who should have
  // left. The ladder's own rung is what speaks at that point, and it is on the
  // answer above.
  if (correctMs <= nowMs) {
    return { ...base, action: "cancel", reason: "rung_already_passed", driftMinutes, materialChange: true, staleFiresAt };
  }

  return {
    ...base,
    action: "reschedule",
    reason: storedMs <= nowMs ? "deadline_moved_after_fire" : "deadline_moved",
    driftMinutes,
    materialChange: true,
    firesAt: new Date(correctMs).toISOString(),
    staleFiresAt,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// census L18 / L99 / L41 — the ladder and the threshold, published for the
// device that does the scheduling (LAYOVER_RETURN_REMINDER_DELIVERY: by the
// lead's ruling of 2026-10-06 the phone alone; since the owner's decision of
// 2026-12-27 the phone's alerts are the backup of the server's reminders)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a device needs to schedule the two §15 alerts the way THIS file decides,
 * without keeping its own copy of either decision.
 *
 * Before this, the client scheduled RETURN_SOON and RETURN_NOW with no priority
 * at all — `safeReturn.notification` and `reminder.rung` only ever carry the
 * rung in force NOW, and an alert is scheduled hours before its rung arrives —
 * and it rescheduled on a hard-coded copy of `REMINDER_MATERIAL_DRIFT_MIN`. So
 * "head back now" and "start wrapping up" went out alike, and a change to the threshold here
 * would have silently disagreed with the phone.
 *
 * The device's own schedule never comes back to the server (the ruling keeps it
 * on the phone), so the server cannot answer "is THIS device's alert stale" for
 * it. What it can do — and does here — is publish its rule as data: the
 * threshold and the rung each alert will fire at. Additive on the overview; a
 * client that predates it ignores it, and a client that reads it falls back to
 * its old behaviour when an older server sends none.
 *
 * Still SENDS NOTHING: `delivery: "not_sent_here"` on each rung, as before.
 */
export interface ReturnAlertPolicy {
  /** `REMINDER_MATERIAL_DRIFT_MIN`, verbatim: a smaller move keeps what is scheduled. */
  materialDriftMinutes: number; /** The server sends the two timed reminders itself (LayoverReturnReminders.ts); the phone's alerts are then the backup. Absent: it does not. */ serverSends?: true;
  /** The rung each locally scheduled alert fires at, from the ladder above. */
  rungs: { RETURN_SOON: ReturnNotificationPosture; RETURN_NOW: ReturnNotificationPosture };
}

export function returnAlertPolicy(serverSends = false): ReturnAlertPolicy {
  return {
    ...(serverSends ? { serverSends: true as const } : {}), materialDriftMinutes: REMINDER_MATERIAL_DRIFT_MIN,
    rungs: {
      RETURN_SOON: returnNotificationPosture("RETURN_SOON"),
      RETURN_NOW: returnNotificationPosture("RETURN_NOW"),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// OD-1012-LAY-1 / LAY-4 — the return WARNING: when one is due, how it is
// delivered, and what makes two of them duplicates
// ─────────────────────────────────────────────────────────────────────────────

/** The required action at a certified state. Total, through the ladder's own fallback. */
export function returnRequiredAction(state: LayoverReturnState): ReturnRequiredAction {
  return returnEscalationRung(state).requiredAction;
}

export interface ReturnActionChange {
  from: ReturnRequiredAction;
  to: ReturnRequiredAction;
  fromLevel: EscalationLevel;
  toLevel: EscalationLevel;
  /** The new action asks MORE of the traveller than the old one. */
  escalated: boolean;
  /** The new action asks the traveller to move at all. */
  actionable: boolean;
  /** The new rung is `urgent`: must be ATTEMPTED (never guaranteed); suppressed only as a duplicate on record or by the bounded-attempt cap. */
  essential: boolean;
}

/**
 * Did the required action change between two certified states?
 *
 * NULL when it did not, whatever else moved: a deadline that slid while the
 * action held is a fact for the screen, not a reason to interrupt anybody
 * (OD-1012-LAY-1, "not when only times move"). Two different states always
 * carry two different actions (one per rung), so this is the ladder's own
 * boundary and not a second threshold.
 */
export function returnActionChange(before: LayoverReturnState, after: LayoverReturnState): ReturnActionChange | null {
  const a = returnEscalationRung(before);
  const b = returnEscalationRung(after);
  if (a.requiredAction === b.requiredAction) return null;
  return {
    from: a.requiredAction,
    to: b.requiredAction,
    fromLevel: a.level,
    toLevel: b.level,
    escalated: b.level > a.level,
    actionable: b.level >= 1,
    essential: b.priority === "urgent",
  };
}

/**
 * The notification event type of a return warning for `action`. One type per
 * action, so "the same warning" — same action, same session — is a question
 * the notification ledger can answer (`returnWarningSourceId`).
 */
export const LAYOVER_RETURN_WARNING_EVENT_PREFIX = "layover.return.";
export function returnWarningEventType(action: ReturnRequiredAction): string {
  return `${LAYOVER_RETURN_WARNING_EVENT_PREFIX}${action}`;
}

/**
 * The identity of a return warning: the session (the leg) and the action.
 * NOT the deadline: a warning that was already sent for this action is a
 * duplicate however far the certified time has since moved.
 */
export function returnWarningSourceId(sessionId: string, action: ReturnRequiredAction): string {
  return `${sessionId}:${action}`;
}

/** Read a return warning's action back off a notification event type; null when it is not one. */
export function returnWarningActionOf(eventType: string | null | undefined): ReturnRequiredAction | null {
  if (typeof eventType !== "string" || !eventType.startsWith(LAYOVER_RETURN_WARNING_EVENT_PREFIX)) return null;
  const a = eventType.slice(LAYOVER_RETURN_WARNING_EVENT_PREFIX.length);
  return (RETURN_REQUIRED_ACTIONS as readonly string[]).includes(a) ? (a as ReturnRequiredAction) : null;
}

/** Whether a return warning for this action is essential (its rung is `urgent`). */
export function returnActionIsEssential(action: ReturnRequiredAction): boolean {
  return RETURN_ESCALATION_LADDER.some((r) => r.requiredAction === action && r.priority === "urgent");
}

/** Whether this action asks the traveller to move at all. */
export function returnActionIsActionable(action: ReturnRequiredAction): boolean {
  return RETURN_ESCALATION_LADDER.some((r) => r.requiredAction === action && r.level >= 1);
}

/**
 * The Android channel an actionable return warning is posted on: the app's
 * `layover_return` channel (travel-buddy-standalone layoverReturnAlerts.ts,
 * `LAYOVER_RETURN_CHANNEL_ID`). A device that has not created it yet gets the
 * push on expo's fallback channel (HIGH, default sound), never nothing.
 */
export const LAYOVER_RETURN_PUSH_CHANNEL_ID = "layover_return";

/**
 * OD-1012-LAY-4a (owner, 2026-10-12): `PUSH_IOS_TIME_SENSITIVE_ENTITLED` is a
 * SERVER ROLLOUT SWITCH, "not proof of an installed app's entitlement".
 * Default off, configured separately for beta and production; this code does
 * not turn it on anywhere. Only the exact string "true" is on; unset, empty,
 * "1", "yes", "TRUE" are all OFF.
 *
 * On, it only lets the router ASK each device: a push is time-sensitive for a
 * device that has itself reported the capability
 * (`notification_devices.ios_time_sensitive_capable = true`, written from the
 * app's own entitlement gate at push-token registration). Every other device —
 * an older build that reports nothing, a build that reports false, a row the
 * server cannot read — gets the ordinary level (`timeSensitivePushTokens`).
 */
export function iosTimeSensitiveRolloutEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PUSH_IOS_TIME_SENSITIVE_ENTITLED === "true";
}

export interface ReturnWarningPushDelivery {
  /** Expo `priority`: FCM high / APNs 10. */
  priority?: "high";
  /** Expo `channelId` (Android 8+). */
  channelId?: string;
  /**
   * The rollout switch is on AND this is an actionable warning: the router may
   * request iOS `time-sensitive` for the devices that reported the capability,
   * and for no other device. Absent = ordinary level for every device.
   */
  timeSensitiveEligible?: true;
}

/**
 * OD-1012-LAY-4 / LAY-4a — how a return-warning push is delivered, beyond its words.
 *
 *   - Not a return warning, or an action that asks nothing of the traveller:
 *     nothing extra — the push is delivered exactly as before.
 *   - An ACTIONABLE warning (start heading back, leave now, get help): FCM high
 *     priority / APNs 10 and the `layover_return` Android channel. It is
 *     `timeSensitiveEligible` only when the rollout switch is on; even then the
 *     level is requested per device (`timeSensitivePushTokens`).
 *
 * Never `critical` (Apple's Critical Alerts level): it overrides the ringer and
 * Do Not Disturb, needs a separate Apple grant, and LAY-4a forbids it. A
 * traveller who turned off Time Sensitive Notifications for the app, or whose
 * Focus does not allow them, gets the push at the normal level — iOS applies
 * that setting. Whether the push may go at all is decided earlier, by the
 * traveller's notification preferences and safety override
 * (NotificationPreferenceService.filterChannels); this is only the "how".
 * A push is an ATTEMPT: it is recorded `sent` to Expo at best, never delivered.
 */
export function returnWarningPushDelivery(
  eventType: string | null | undefined,
  env: { timeSensitiveRolloutEnabled: boolean },
): ReturnWarningPushDelivery {
  const action = returnWarningActionOf(eventType);
  if (!action || !returnActionIsActionable(action)) return {};
  return {
    priority: "high",
    channelId: LAYOVER_RETURN_PUSH_CHANNEL_ID,
    ...(env.timeSensitiveRolloutEnabled ? { timeSensitiveEligible: true as const } : {}),
  };
}

/**
 * OD-1012-LAY-4a — the push tokens that may be sent at iOS `time-sensitive`:
 * exactly those whose device row says `ios_time_sensitive_capable === true`.
 * NULL (an older or unknown build that never reported), false, a missing
 * column, and a token that is not among the rows (the legacy profile token)
 * are all ordinary. Unknown is never upgraded.
 */
export function timeSensitivePushTokens(
  devices: ReadonlyArray<{ push_token?: unknown; ios_time_sensitive_capable?: unknown }> | null | undefined,
): string[] {
  if (!Array.isArray(devices)) return [];
  const out = new Set<string>();
  for (const d of devices) {
    if (d && d.ios_time_sensitive_capable === true && typeof d.push_token === "string" && d.push_token) out.add(d.push_token);
  }
  return [...out];
}

// ─────────────────────────────────────────────────────────────────────────────
// The server's timed reminders (LayoverReturnReminders.ts): what their notices
// are called, and who gets which push. Appended at the foot; no cited line moves.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A notice of the server's own timed reminder. Not `layover_return`, which is a
 * warning after a change of the flight: that one goes to every phone, the timed
 * one only to phones whose app knows it, so neither may stand for the other.
 */
export const TIMED_REMINDER_SOURCE_TYPE = "layover_return_timed";

/**
 * The name one alert has on the phone, whoever sent it: the app sets its own
 * backup under it (layoverReturnAlerts.ts `returnAlertId`) and the push carries
 * it, so the phone's system shows the later of the two in place of the earlier.
 * Apple allows 64 bytes; this is at most 56.
 */
export function returnReminderReplaceId(layoverId: string, rung: "RETURN_SOON" | "RETURN_NOW"): string {
  return `layover:${layoverId}:${rung}`;
}

/**
 * Which phones a return notice is pushed to, from its metadata.
 *   timed    only phones whose app reported that it knows the server's timed reminders
 *   others   only the phones that such a timed reminder left out (a warning after a change, already said to the rest)
 *   all      every phone: everything else, as before
 */
export function returnReminderAudience(metadata: Record<string, unknown> | null | undefined): { to: "all" } | { to: "others" } | { to: "timed"; replaceId: string | null } {
  const mark = (metadata as { layoverReminder?: { replaceId?: unknown; onlyPhonesWithout?: unknown } } | null | undefined)?.layoverReminder;
  if (!mark || typeof mark !== "object") return { to: "all" };
  return mark.onlyPhonesWithout === true ? { to: "others" } : { to: "timed", replaceId: typeof mark.replaceId === "string" ? mark.replaceId : null };
}
