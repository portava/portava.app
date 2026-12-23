/**
 * Need Help: can a push reach the host at all? Asked after the host's notice is stored and
 * before the asker is answered, so "your host is being alerted" is said only when a push can
 * go out. The in-app notice is stored either way.
 *
 * `unreachable` covers every reason with ONE answer, so the asker learns nothing private
 * about the host: push switched off for everyone, the host's account not active, the host's
 * own choices switching this push off (safety override off), or no usable push address.
 * Whether the host blocked the asker is deliberately NOT looked at: the host is alerted as
 * before, and the asker is told nothing about it.
 *
 * `uncertain` is every case where this could not be read: the push switch, the account, or
 * the addresses. The router holds such a safety push for its retry worker, so it may still
 * arrive; nobody may be told that it did, or that it did not.
 *
 * NOT checked: the Compass gate (asking it writes a decision record), and what the provider
 * answers afterwards. "stored" therefore means "a push can be sent", not "a push arrived".
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { endedSessionAddressesOf } from "./pushSessionGate.js";
import { readFlagState } from "./featureFlags.js";
import { isExpoPushAddress } from "./push.js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";

export type NeedHelpReach = "stored" | "unreachable" | "uncertain";

/** The alert's own category and priority (NotificationTemplateService, `circle.need_help_host_alert`). */
const ALERT = { category: "safe_return", priority: "urgent" } as const;

export async function needHelpReach(sc: SupabaseClient, hostId: string): Promise<NeedHelpReach> {
  try {
    const pushSwitch = await readFlagState(sc, "push_notifications_enabled");
    if (pushSwitch === "off") return "unreachable";

    const { data: profile, error: profileErr } = await sc.from("profiles").select("account_status, expo_push_token").eq("id", hostId).maybeSingle();
    const status = (profile as { account_status?: unknown } | null)?.account_status;
    if (!profileErr && profile && status != null && status !== "active") return "unreachable";

    const prefService = new NotificationPreferenceService(sc);
    const { prefs } = await prefService.getPreferencesResult(hostId);
    const { categoryPrefs } = await prefService.getCategoryPreferencesResult(hostId);
    // Unreadable choices give the defaults, as in the router: an urgent push goes out regardless.
    const wanted = prefService.filterChannels(["push"], prefs, categoryPrefs.find((c) => c.category === ALERT.category), ALERT.priority, ALERT.category);
    if (!wanted.includes("push")) return "unreachable";

    const { data: devices, error: devicesErr } = await sc.from("notification_devices").select("push_token").eq("user_id", hostId); const ended = await endedSessionAddressesOf(sc, hostId); // D38-1: a phone whose sign-in has ended does not make the host reachable
    const addresses = [
      ...((devices ?? []) as Array<{ push_token?: unknown }>).map((d) => d.push_token),
      (profile as { expo_push_token?: unknown } | null)?.expo_push_token,
    ].filter((t) => typeof t !== "string" || !ended.has(t));
    if (addresses.some(isExpoPushAddress)) return pushSwitch === "on" && !profileErr ? "stored" : "uncertain";
    return devicesErr || profileErr || pushSwitch !== "on" ? "uncertain" : "unreachable";
  } catch {
    return "uncertain";
  }
}

/**
 * One time limit for the whole host step of a Need Help request. A read that is not back by
 * `endsAt` rejects; the caller then answers that the alert was not sent (nothing was stored
 * by a step that only reads).
 */
export function needHelpWithin<T>(endsAt: number, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("need-help host step: a read did not answer within the time limit")), Math.max(endsAt - Date.now(), 0));
  });
  return Promise.race([Promise.resolve(work), late]).finally(() => clearTimeout(timer));
}

/** When the host step that starts now has to be over. */
export function needHelpDeadline(limitMs: number): number { return Date.now() + limitMs; }
/** What is left of the host step, at least one millisecond. */
export function needHelpLeft(endsAt: number): number { return Math.max(endsAt - Date.now(), 1); }
