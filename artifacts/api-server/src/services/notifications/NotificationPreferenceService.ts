/**
 * NotificationPreferenceService
 *
 * Reads and writes notification_preferences and notification_category_preferences.
 * Enforces:
 *   - Quiet hours: skip push during window UNLESS urgent or admin priority
 *   - Safety override: urgent + admin priority always deliver even when push is off
 *   - Per-category in-app/push/email/digest toggles
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import type { NotificationCategory, NotificationChannel, NotificationPriority } from "./NotificationTemplateService.js";

const logger = rootLogger.child({ service: "NotificationPreferenceService" });

export interface NotificationPreferences {
  userId: string;
  pushEnabled: boolean;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  digestsEnabled: boolean;
  safetyOverride: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;   // "HH:MM"
  quietEnd: string;     // "HH:MM"
  /** IANA timezone (e.g. "Europe/Lisbon") quiet hours are evaluated in; null → server time. */
  timezone: string | null;
  messagePreviews: boolean;
  locationPreviews: boolean;
}

export interface CategoryPreferences {
  category: NotificationCategory;
  inAppEnabled: boolean;
  pushEnabled: boolean;
  emailEnabled: boolean;
  digestEnabled: boolean;
}

/** The categories that a daily digest is made for. */
export const DIGEST_CATEGORIES = ['trips', 'pulse', 'passport', 'hidden_gems', 'compass'] as const;

const DEFAULTS: Omit<NotificationPreferences, 'userId'> = {
  pushEnabled: true,
  emailEnabled: false,
  inAppEnabled: true,
  digestsEnabled: false,
  safetyOverride: true,
  quietHoursEnabled: false,
  quietStart: '22:00',
  quietEnd: '08:00',
  timezone: null,
  messagePreviews: true,
  locationPreviews: false,
};

function rowToPrefs(userId: string, row: Record<string, any> | null): NotificationPreferences {
  if (!row) return { userId, ...DEFAULTS };
  return {
    userId,
    pushEnabled:       Boolean(row.push_enabled ?? DEFAULTS.pushEnabled),
    emailEnabled:      Boolean(row.email_enabled ?? DEFAULTS.emailEnabled),
    inAppEnabled:      Boolean(row.in_app_enabled ?? DEFAULTS.inAppEnabled),
    digestsEnabled:    Boolean(row.digests_enabled ?? DEFAULTS.digestsEnabled),
    safetyOverride:    Boolean(row.safety_override ?? DEFAULTS.safetyOverride),
    quietHoursEnabled: Boolean(row.quiet_hours_enabled ?? DEFAULTS.quietHoursEnabled),
    quietStart:        (row.quiet_start as string) ?? DEFAULTS.quietStart,
    quietEnd:          (row.quiet_end as string) ?? DEFAULTS.quietEnd,
    timezone:          (row.timezone as string | null) ?? null,
    messagePreviews:   Boolean(row.message_previews ?? DEFAULTS.messagePreviews),
    locationPreviews:  Boolean(row.location_previews ?? DEFAULTS.locationPreviews),
  };
}

function prefsToRow(p: Partial<Omit<NotificationPreferences, 'userId'>>) {
  const patch: Record<string, unknown> = {};
  if (p.pushEnabled       !== undefined) patch.push_enabled        = p.pushEnabled;
  if (p.emailEnabled      !== undefined) patch.email_enabled       = p.emailEnabled;
  if (p.inAppEnabled      !== undefined) patch.in_app_enabled      = p.inAppEnabled;
  if (p.digestsEnabled    !== undefined) patch.digests_enabled     = p.digestsEnabled;
  if (p.safetyOverride    !== undefined) patch.safety_override     = p.safetyOverride;
  if (p.quietHoursEnabled !== undefined) patch.quiet_hours_enabled = p.quietHoursEnabled;
  if (p.quietStart        !== undefined) patch.quiet_start         = p.quietStart;
  if (p.quietEnd          !== undefined) patch.quiet_end           = p.quietEnd;
  if (p.timezone          !== undefined) patch.timezone            = p.timezone;
  if (p.messagePreviews   !== undefined) patch.message_previews    = p.messagePreviews;
  if (p.locationPreviews  !== undefined) patch.location_previews   = p.locationPreviews;
  return patch;
}

/** Returns true if `tz` is a valid IANA timezone name usable by Intl. */
export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Minutes since midnight for `now` in the given IANA timezone.
 * Falls back to server-local time when tz is null/empty/invalid.
 */
export function localMinutesOfDay(now: Date, tz: string | null): number {
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const h = Number(parts.find((p) => p.type === 'hour')?.value);
      const m = Number(parts.find((p) => p.type === 'minute')?.value);
      if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
    } catch {
      // Invalid timezone name — fall through to server-local time.
    }
  }
  return now.getHours() * 60 + now.getMinutes();
}

export class NotificationPreferenceService {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * Read a user's global preferences, reporting whether the read SUCCEEDED.
   *
   * ── "NO ROW" AND "COULD NOT LOOK" ARE NOT THE SAME ANSWER ─────────────────
   * supabase-js RESOLVES on a database error, so `data` is null both when the
   * user has never saved preferences and when notification_preferences could
   * not be read at all. `getPreferences` collapsed the two into DEFAULTS — and
   * the defaults say pushEnabled: true. So an unreadable preferences table was
   * read as EVERY USER CONSENTED TO PUSH, silently, for as long as the table
   * stayed unreadable. That is the one direction a consent lookup must never
   * fail in.
   *
   * This variant hands the caller the fact instead of hiding it.
   * `readFailed: true` means "these are placeholder defaults, not this user's
   * choices" — see NotificationRouter.route for what is done with that.
   */
  async getPreferencesResult(
    userId: string,
  ): Promise<{ prefs: NotificationPreferences; readFailed: boolean }> {
    const { data, error } = await this.db
      .from('notification_preferences')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) {
      logger.error({ err: error, userId }, 'NotificationPreferenceService: preferences read failed — consent is UNKNOWN, not granted');
      return { prefs: rowToPrefs(userId, null), readFailed: true };
    }
    return { prefs: rowToPrefs(userId, data as Record<string, any> | null), readFailed: false };
  }

  /**
   * Convenience wrapper that returns defaults for an unreadable row.
   *
   * Safe ONLY where the answer is displayed back to its owner (the settings
   * screen). Anything that decides whether to DELIVER must use
   * `getPreferencesResult` and handle `readFailed` — defaults grant push.
   */
  async getPreferences(userId: string): Promise<NotificationPreferences> {
    const { prefs } = await this.getPreferencesResult(userId);
    return prefs;
  }

  async upsertPreferences(
    userId: string,
    patch: Partial<Omit<NotificationPreferences, 'userId'>>,
  ): Promise<NotificationPreferences> {
    const row = { user_id: userId, ...prefsToRow(patch), updated_at: new Date().toISOString() };
    const { data, error } = await this.db
      .from('notification_preferences')
      .upsert(row, { onConflict: 'user_id' })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return rowToPrefs(userId, data as Record<string, any>);
  }

  /**
   * Batch variant of getPreferences for fan-out sends (e.g. notifying many
   * buddies about one request). Users without a stored row get the defaults.
   */
  async getPreferencesForUsers(userIds: string[], requireComplete = false): Promise<Map<string, NotificationPreferences>> {
    const map = new Map<string, NotificationPreferences>();
    for (const id of userIds) map.set(id, rowToPrefs(id, null));
    if (userIds.length === 0) return map;
    const { data, error, count } = await this.db
      .from('notification_preferences')
      .select('*', requireComplete ? { count: 'exact' } : {})
      .in('user_id', userIds);
    if (requireComplete && (error || !Array.isArray(data) || count !== data.length)) {
      throw new Error('Incomplete notification preferences');
    }
    if (error) {
      // Same assume-consent hazard as the single-user read, multiplied by the
      // size of the fan-out: every candidate falls back to DEFAULTS, which
      // grant push. The one caller (routes/rentABuddyMarketplace.ts) is owned
      // elsewhere, so this logs rather than changes the answer — no silent
      // consent assumption, but the outage is at least visible.
      logger.error({ err: error, userCount: userIds.length }, 'NotificationPreferenceService: batch preferences read failed — every user fell back to DEFAULTS (push ON)');
    }
    for (const row of (data ?? []) as Record<string, any>[]) {
      map.set(row.user_id, rowToPrefs(row.user_id, row));
    }
    return map;
  }

  /**
   * Batch variant of getCategoryPreferences scoped to a single category.
   * Users without a stored row are absent from the map (meaning: no
   * category-level override — treat the category as enabled).
   */
  async getCategoryPreferenceForUsers(
    userIds: string[],
    category: NotificationCategory,
    requireComplete = false,
  ): Promise<Map<string, CategoryPreferences>> {
    const map = new Map<string, CategoryPreferences>();
    if (userIds.length === 0) return map;
    const { data, error, count } = await this.db
      .from('notification_category_preferences')
      .select('*', requireComplete ? { count: 'exact' } : {})
      .in('user_id', userIds)
      .eq('category', category);
    if (requireComplete && (error || !Array.isArray(data) || count !== data.length)) {
      throw new Error('Incomplete notification preferences');
    }
    if (error) {
      logger.error({ err: error, userCount: userIds.length, category }, 'NotificationPreferenceService: batch category preferences read failed — every mute in this batch read as absent');
    }
    for (const r of (data ?? []) as Record<string, any>[]) {
      map.set(r.user_id, {
        category:       r.category as NotificationCategory,
        inAppEnabled:   Boolean(r.in_app_enabled),
        pushEnabled:    Boolean(r.push_enabled),
        emailEnabled:   Boolean(r.email_enabled),
        digestEnabled:  Boolean(r.digest_enabled),
      });
    }
    return map;
  }

  /**
   * Per-category overrides, reporting whether the read SUCCEEDED.
   *
   * An empty array means "this user has set no category overrides", i.e. every
   * category is on. An unreadable table produced exactly that same empty array,
   * so a muted category read as an UNMUTED one — the same assume-consent
   * failure as the global row, one level down.
   */
  async getCategoryPreferencesResult(
    userId: string,
  ): Promise<{ categoryPrefs: CategoryPreferences[]; readFailed: boolean }> {
    const { data, error } = await this.db
      .from('notification_category_preferences')
      .select('*')
      .eq('user_id', userId);
    if (error) {
      logger.error({ err: error, userId }, 'NotificationPreferenceService: category preferences read failed — mutes are UNKNOWN, not absent');
      return { categoryPrefs: [], readFailed: true };
    }
    return {
      categoryPrefs: (data ?? []).map((r: any) => ({
        category:       r.category as NotificationCategory,
        inAppEnabled:   Boolean(r.in_app_enabled),
        pushEnabled:    Boolean(r.push_enabled),
        emailEnabled:   Boolean(r.email_enabled),
        digestEnabled:  Boolean(r.digest_enabled),
      })),
      readFailed: false,
    };
  }

  /** Display-only wrapper — see the warning on `getPreferences`. */
  async getCategoryPreferences(userId: string): Promise<CategoryPreferences[]> {
    const { categoryPrefs } = await this.getCategoryPreferencesResult(userId);
    return categoryPrefs;
  }

  /**
   * Saves the switches of one category, and changes no other.
   *
   * Without a row a category is on in every way, the daily digest included if
   * there is one (NotificationDigestService). The column defaults of a new row say that the
   * digest is off. So the first switch that somebody moved ended their digest.
   * A new row therefore starts with what applied without it.
   *
   * Older apps show the digest as off while there is no row, and send all four
   * switches with every change. Next to a switch that is turned off, their
   * "digest off" is what the page showed and not a choice, so a new row does not
   * take it. Alone it is a choice. A row that is there takes everything.
   */
  async upsertCategoryPreferences(
    userId: string,
    category: NotificationCategory,
    patch: Partial<Omit<CategoryPreferences, 'category'>>,
  ): Promise<void> {
    const row: Record<string, unknown> = { user_id: userId, category, updated_at: new Date().toISOString() };
    if (patch.inAppEnabled  !== undefined) row.in_app_enabled = patch.inAppEnabled;
    if (patch.pushEnabled   !== undefined) row.push_enabled   = patch.pushEnabled;
    if (patch.emailEnabled  !== undefined) row.email_enabled  = patch.emailEnabled;
    if (patch.digestEnabled !== undefined) row.digest_enabled = patch.digestEnabled;
    // The write was issued (it is awaited, so the thenable runs) but its error
    // was discarded and the method returned void — so PUT
    // /me/notification-preferences answered `ok: true` to a user muting a
    // category while the row was never written, and the notifications they
    // just opted out of kept arriving. Failing loudly is the only way the
    // caller can tell the difference.
    const onlyShown = patch.digestEnabled === false && (patch.inAppEnabled === false || patch.pushEnabled === false);
    const first = { ...row, email_enabled: true, digest_enabled: (DIGEST_CATEGORIES as readonly string[]).includes(category) };
    if (!onlyShown) Object.assign(first, row);
    const made = await this.db
      .from('notification_category_preferences')
      .upsert(first, { onConflict: 'user_id,category', ignoreDuplicates: true })
      .select('category');
    if (made.data?.length) return; // there was no row: this is it
    const { error } = made.error ? made : await this.db
      .from('notification_category_preferences')
      .upsert(row, { onConflict: 'user_id,category' });
    if (error) {
      logger.error({ err: error, userId, category }, 'NotificationPreferenceService: category preference upsert failed');
      throw new Error(`category preference upsert failed for '${category}': ${error.message}`);
    }
  }

  /**
   * Given a priority, category and user prefs, decide which channels should be used.
   *
   * Safety override applies when:
   *   - priority === 'urgent'  (true safety-critical, e.g. safe_return alerts), OR
   *   - category === 'admin'   (platform notices must reach the user regardless of push state)
   *
   * `important` priority alone does NOT bypass user preferences — it is high-priority
   * but still respects push-off / quiet-hours settings.
   */
  filterChannels(
    channels: NotificationChannel[],
    prefs: NotificationPreferences,
    catPrefs: CategoryPreferences | undefined,
    priority: NotificationPriority,
    category?: string,
  ): NotificationChannel[] {
    const isSafetyCritical = priority === 'urgent' || category === 'admin';
    const safetyOverrideApplies = prefs.safetyOverride && isSafetyCritical;

    return channels.filter((ch) => {
      switch (ch) {
        case 'in_app':
          if (!prefs.inAppEnabled) return false;
          if (catPrefs && !catPrefs.inAppEnabled) return false;
          return true;
        case 'push': {
          if (!prefs.pushEnabled && !safetyOverrideApplies) return false;
          if (catPrefs && !catPrefs.pushEnabled && !safetyOverrideApplies) return false;
          if (prefs.quietHoursEnabled && !safetyOverrideApplies && this.isQuietHour(prefs)) return false;
          return true;
        }
        case 'email':
          if (!prefs.emailEnabled) return false;
          if (catPrefs && !catPrefs.emailEnabled) return false;
          return true;
        case 'telegraph':
          // Respect per-category in_app toggle as the opt-out proxy for Telegraph delivery
          if (catPrefs && !catPrefs.inAppEnabled) return false;
          return true;
        default:
          return false;
      }
    });
  }

  /**
   * Returns true if the current time is inside the quiet window.
   *
   * The window is evaluated in the user's own timezone (prefs.timezone, IANA
   * name). When the timezone is unset or invalid we fall back to server-local
   * time, matching the previous behaviour.
   */
  isQuietHour(prefs: NotificationPreferences, now: Date = new Date()): boolean {
    if (!prefs.quietHoursEnabled) return false;
    const [sh, sm] = prefs.quietStart.split(':').map(Number);
    const [eh, em] = prefs.quietEnd.split(':').map(Number);
    const nowMins = localMinutesOfDay(now, prefs.timezone);
    const startMins = sh * 60 + sm;
    const endMins   = eh * 60 + em;
    if (startMins < endMins) {
      // Same-day window (e.g. 09:00–17:00)
      return nowMins >= startMins && nowMins < endMins;
    }
    // Overnight window (e.g. 22:00–08:00)
    return nowMins >= startMins || nowMins < endMins;
  }
}
