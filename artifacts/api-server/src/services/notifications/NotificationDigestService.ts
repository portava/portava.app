/**
 * NotificationDigestService
 *
 * Builds daily digests per type (travel, trip, Pulse, Passport, Hidden Gems, Compass).
 * Groups notifications created since the last digest, formats a summary, and routes it.
 *
 * Safety-critical (urgent/important) notifications are NEVER digest-only — they
 * must have already been delivered immediately when created. That is enforced
 * by a PRIORITY filter, which Telegraph §19's attention bands are not: an
 * event may be `normal` and still be something a person has to act on today.
 * `isDigestible` (domain/telegraph/policies/attentionLadder.ts) is consulted
 * per event type alongside the priority filter, and answers `undefined` for
 * every event it does not claim.
 *
 * ── THE DELIVERY CLAIM THIS FILE MAKES, AND NOW IMPLEMENTS ───────────────────
 * AT MOST ONCE per (user, category, digest day). A digest is named after the
 * day it summarises (`sourceId = "<category>_<YYYY-MM-DD>"`), so running the
 * job twice for that day must produce ONE digest.
 *
 * It did not. The only thing standing between two runs was
 * NotificationDeduplicationService's general dedupe, whose window is
 * DEFAULT_DEDUP_WINDOW_MS = 30 minutes. Two runs 31 minutes apart — a retried
 * cron, an operator re-poking POST /internal/notifications/digest, a second
 * instance picking up the schedule — each wrote their own digest for the same
 * day, because a 30-minute window cannot enforce a per-day claim. The
 * `alreadyDigestedForDay` check below is scoped to the day, like the claim.
 *
 * The window was also wrong in the other direction: it ran from the start of
 * YESTERDAY to NOW, so everything created today was summarised in today's
 * digest and then again in tomorrow's. It is now the closed day
 * [start of yesterday, start of today), which is the day the sourceId names.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { NotificationService, type CreateNotificationInput } from "./NotificationService.js";
import { NotificationRouter } from "./NotificationRouter.js";
import { NotificationPreferenceService } from "./NotificationPreferenceService.js";
import { isDigestible } from "../../domain/telegraph/policies/attentionLadder.js";
import { readAcceptedTripIds } from "../../lib/http.js";
import { readBlockExclusions, isExcluded } from "../../lib/exclusionSet.js"; import { noticeTripId } from "./noticeAudience.js"; import { isNewCompassNotice, noticeKindOf, noticeSwitch } from "../../lib/compassNoticeSwitches.js"; import { tr, type MessageKey, type ServerLocale } from "../../i18n/index.js"; import { noticeList, noticeLocales } from "./noticeLanguage.js";

interface DigestSource {
  title: string;
  body: string;
  event_type: string | null;
  actor_id: string | null;
  source_type: string | null;
  source_id: string | null;
  expires_at: string | null;
}

const logger = rootLogger.child({ service: "NotificationDigestService" });

const DIGEST_CATEGORIES = ['trips', 'pulse', 'passport', 'hidden_gems', 'compass'] as const;
type DigestCategory = typeof DIGEST_CATEGORIES[number];

const DIGEST_TITLES: Record<DigestCategory, MessageKey> = {
  trips:       'notifications.digestTripsTitle',
  pulse:       'notifications.digestPulseTitle',
  passport:    'notifications.digestPassportTitle',
  hidden_gems: 'notifications.digestGemsTitle',
  compass:     'notifications.digestCompassAiTitle',
};

export class NotificationDigestService {
  private readonly notifService: NotificationService;
  private readonly router: NotificationRouter;
  private readonly prefService: NotificationPreferenceService;

  constructor(private readonly db: SupabaseClient) {
    this.notifService = new NotificationService(db);
    this.router = new NotificationRouter(db);
    this.prefService = new NotificationPreferenceService(db);
  }

  /**
   * Build and send a daily digest for a single user.
   * Should be called once per day per user who has digests_enabled.
   */
  async sendDailyDigest(userId: string, locale?: ServerLocale): Promise<void> {
    const since = this.getStartOfYesterday();

    for (const category of DIGEST_CATEGORIES) {
      await this.sendCategoryDigest(userId, category, since, locale);
    }
  }

  /**
   * Run digests for all users who have digest preferences enabled.
   * Called by the scheduled cleanup/job infrastructure.
   *
   * ── "NOBODY TO NOTIFY" vs "THE RECIPIENT LIST IS UNREADABLE" ──────────────
   * `const { data: prefs } = await …` discarded the error. supabase-js resolves
   * on a database failure, so an unreadable notification_preferences table gave
   * `prefs === null`, `users === []`, a cheerful
   * `DigestService: processing daily digests { count: 0 }` in the log, and
   * `{ usersProcessed: 0 }` back to POST /internal/notifications/digest, which
   * answered HTTP 200 `ok: true`. A day on which every digest was skipped
   * because the database was unreachable was indistinguishable — in the logs,
   * in the response, and in the metrics — from a day on which no user had
   * digests enabled.
   *
   * `recipientsUnreadable` carries that distinction out to the caller; the
   * route turns it into a 503 so a failed run cannot be counted as a clean one.
   */
  async runForAllUsers(): Promise<{ usersProcessed: number; recipientsUnreadable: boolean }> {
    try {
      const { data: prefs, error } = await this.db
        .from('notification_preferences')
        .select('user_id')
        .eq('digests_enabled', true);

      if (error) {
        logger.error({ err: error }, 'DigestService.runForAllUsers: recipient list unreadable — this is NOT "no users have digests enabled"');
        return { usersProcessed: 0, recipientsUnreadable: true };
      }

      const users = (prefs ?? []).map((r: any) => r.user_id as string);
      logger.info({ count: users.length }, 'DigestService: processing daily digests');

      const locales = await noticeLocales(this.db, users); await Promise.allSettled(users.map((uid) => this.sendDailyDigest(uid, locales.get(uid))));
      return { usersProcessed: users.length, recipientsUnreadable: false };
    } catch (err) {
      logger.error({ err }, 'DigestService.runForAllUsers: failed');
      return { usersProcessed: 0, recipientsUnreadable: true };
    }
  }

  private async sendCategoryDigest(
    userId: string,
    category: DigestCategory,
    since: string, locale?: ServerLocale,
  ): Promise<void> {
    try {
      // Enforce per-category digest preference before generating the digest.
      // A user may have global digests_enabled=true but turned off a specific category.
      //
      // An unreadable overrides table used to come back as an EMPTY LIST, i.e.
      // "this user muted nothing" — so a user who had switched this digest off
      // received it anyway, for as long as the table stayed unreadable. A
      // digest is the least urgent thing this pipeline sends and the day guard
      // above writes no row when we bail, so the next run still produces it:
      // declining is free, and guessing at consent is not.
      const { categoryPrefs, readFailed } = await this.prefService.getCategoryPreferencesResult(userId);
      if (readFailed) {
        logger.error({ userId, category }, 'DigestService: category preferences unreadable — declining the digest rather than assuming it was not muted');
        return;
      }
      const catPref = categoryPrefs.find((c) => c.category === category);
      if (catPref && !catPref.digestEnabled) {
        logger.debug({ userId, category }, 'DigestService: digest suppressed by category preference');
        return;
      }

      // AT MOST ONCE per day: refuse if this day's digest already exists.
      // The 30-minute dedupe window inside NotificationService cannot enforce a
      // per-day claim, so the claim is enforced here, at its own scale.
      const digestSourceId = `${category}_${since.slice(0, 10)}`;
      const already = await this.alreadyDigestedForDay(userId, category, digestSourceId);
      if (already) {
        logger.debug({ userId, category, digestSourceId }, 'DigestService: digest for this day already exists — skipping');
        return;
      }

      // Fetch the notifications for the CLOSED day this digest is named after.
      // `.gt(since)` alone ran to NOW, so anything created today was summarised
      // in today's digest and again in tomorrow's.
      const { data: rows, error: rowsErr } = await this.db
        .from('notifications')
        .select('title, body, event_type, actor_id, source_type, source_id, expires_at')
        .eq('user_id', userId)
        .eq('category', category)
        .gt('created_at', since)
        .lt('created_at', this.getStartOfToday())
        .is('dismissed_at', null)
        .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
        .in('priority', ['normal', 'low']);

      // An unreadable source table is not an empty day. Returning here without
      // saying so would file "the database was down" under "nothing happened",
      // and — because no digest row is written — the next run for this day is
      // still free to produce it once the table is readable again.
      if (rowsErr) {
        logger.error({ err: rowsErr, userId, category }, 'DigestService: digest source read failed — NOT an empty day; no digest written for this run');
        return;
      }

      // ── TELEGRAPH §19: A BAND MAY FORBID DIGEST-ONLY DELIVERY ────────────
      // The `.in('priority', ['normal','low'])` above is a PRIORITY filter, and
      // §19's bands are not priorities: `safe_return.cleared` ("they are back")
      // is `normal`, and P1 coordination means a person acts on it today, not
      // in tomorrow morning's summary. `isDigestible` answers per EVENT TYPE,
      // and `undefined` — the ladder does not claim this event — keeps the row,
      // so nothing that used to be digested stops being digested by accident.
      const all = (rows ?? []) as DigestSource[];
      // A reminder that a saved event starts within two hours is over by the next day, and it names an event that may be closed to the person since.
      const notifications = all.filter((n) => isDigestible(n.event_type) !== false && !/\.saved_event_starting$/.test(n.event_type ?? ""));
      const deliverable = await this.stillDeliverable(userId, notifications);
      if (deliverable === null) {
        logger.error({ userId, category }, 'DigestService: audience unreadable — declining the digest; no row written, so the next run may produce it');
        return;
      }
      if (deliverable.length === 0) return;

      // The titles in the list stay in the language they were written in; the sentence around them is in today's.
      const title = (l: ServerLocale) => tr(l, DIGEST_TITLES[category]);
      const body  = deliverable.length === 1
        ? deliverable[0].body
        : (l: ServerLocale) => tr(l, deliverable.length > 3 ? 'notifications.digestBodyMore' : 'notifications.digestBody', { count: deliverable.length, titles: noticeList(l, deliverable.map((n) => n.title).slice(0, 3)) });

      const input: CreateNotificationInput = {
        userId, locale,
        eventType:  `digest.${category}` as any,
        title,
        body,
        category,  // preserve per-category semantics; routes through NotificationRouter
        priority:  'low',
        channels:  ['in_app'],
        sourceType: 'digest',
        sourceId:   digestSourceId,
        metadata:   { digestCategory: category, count: deliverable.length },
      };

      const row = await this.notifService.create(input);
      if (row) {
        // Route via NotificationRouter so delivery attempts are logged and
        // category/global digest preferences are enforced (push, email, etc.).
        await this.router.route(row).catch((err) => {
          logger.warn({ err, userId, category }, 'DigestService: router delivery failed');
        });
      }
      logger.info({ userId, category, count: deliverable.length }, 'DigestService: digest created');
    } catch (err) {
      logger.warn({ err, userId, category }, 'DigestService: category digest failed');
    }
  }

  /** Build the digest from the current audience. Unreadable facts defer the
   * entire category so the once-a-day receipt cannot consume a partial result. */
  private async stillDeliverable(userId: string, rows: DigestSource[]): Promise<DigestSource[] | null> {
    if (!rows.length) return [];
    const actors = rows.flatMap(row => row.actor_id ? [row.actor_id] : []);
    const tripIds = rows.flatMap(row => noticeTripId(row.source_type, row.source_id) ?? []);
    const [blocked, trips] = await Promise.all([
      readBlockExclusions(this.db, userId, { among: [...new Set(actors)] }),
      readAcceptedTripIds(this.db, tripIds, userId, { liveAudience: true }),
    ]);
    if (!blocked.ok || trips.unread.size) return null;
    const now = Date.now(), off = new Set<unknown>(); for (const type of new Set(rows.map(row => row.event_type))) if (noticeKindOf(type)) { const allowed = isNewCompassNotice(type) ? "off" : await noticeSwitch(this.db, userId, type); if (allowed === "unreadable") return null; if (allowed === "off") off.add(type); } // a kind that was switched off since is not told again; the daily Compass suggestions are told once and never summed up
    return rows.filter(row => !off.has(row.event_type) &&
      (!row.actor_id || !isExcluded(blocked, row.actor_id))
      && [noticeTripId(row.source_type, row.source_id)].every(trip => trip === undefined || (trip !== null && trips.accepted.has(trip)))
      && (row.expires_at == null || Date.parse(row.expires_at) > now)
    );
  }

  /**
   * Has the digest for this exact day already been written?
   *
   * Fails CLOSED (answers "yes, skip") when the table cannot be read, matching
   * NotificationDeduplicationService: an unreadable ledger is treated as
   * already-sent, because a digest that is delayed to the next run costs
   * nothing, while a second digest for a day is delivered and cannot be
   * recalled.
   */
  private async alreadyDigestedForDay(
    userId: string,
    category: DigestCategory,
    digestSourceId: string,
  ): Promise<boolean> {
    const { data, error } = await this.db
      .from('notifications')
      .select('id')
      .eq('user_id', userId)
      .eq('category', category)
      .eq('event_type', `digest.${category}`)
      .eq('source_type', 'digest')
      .eq('source_id', digestSourceId)
      .limit(1);
    if (error) {
      logger.warn({ err: error, userId, category, digestSourceId }, 'DigestService: could not check for an existing digest — skipping rather than risk a duplicate');
      return true;
    }
    return Array.isArray(data) && data.length > 0;
  }

  private getStartOfYesterday(): string {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  private getStartOfToday(): string {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }
}
