/**
 * Telegraph §2.1 — the inbox is not a generic notification feed.
 *
 *   TELEGRAPH
 *   YOUR STATUS        Available tonight · until 1:00 AM
 *   AVAILABLE NEARBY   Marcus · 8 min · Food …
 *   NOW                Dinner with Marcus · 42 min
 *   UPCOMING           Hoi An tomorrow · Beach Friday
 *   MESSAGES           …
 *
 * "It contains communication PLUS shared real-world context that materially
 *  affects communication." census-telegraph T8: "There is no status band, no
 * available-nearby band, no NOW and no UPCOMING band — the 'shared real-world
 * context' half of the assertion has no implementation."
 *
 * Each band is a projection somebody else already serves; nothing here derives
 * a fact of its own:
 *   YOUR STATUS        GET /api/me/quick-availability (the person's own, opt-in)
 *   AVAILABLE NEARBY   GET /api/nearby/reachable (§30A.2 — bucketed, flag-gated)
 *   NOW                GET /api/me/coordination-sessions (open §8 sessions)
 *   UPCOMING           GET /api/me/meetups?filter=upcoming
 *
 * WHAT A BAND MAY SAY WHEN ITS READ FAILS: NOTHING. A failed read draws no band
 * and no "nothing here" line — the one thing a band must not do is turn an
 * outage into a statement that you have no plans or that nobody is around. An
 * EMPTY answer draws no band either, so no band ever asserts an absence.
 *
 * YOUR STATUS is the person's own state, so its failure is SAID rather than
 * left blank: `GET /me/quick-availability` now answers a failed read with a 503
 * (it used to answer `status: null`, the same bytes as "no status set"), and
 * this band says "Couldn't load your status" — while an unset status, a real
 * answer, draws nothing.
 *
 * AVAILABLE NEARBY speaks only when the server says the surface is ENABLED.
 * `enabled: false` is the flag answering, not an empty neighbourhood, and the
 * band is absent rather than claiming "nobody nearby". It shows counts and
 * buckets only — the projection carries no name and no distance, by design.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { space, radius, type as t } from '../../../theme/tokens.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { INBOX_BANDS_REFRESH_MS, deriveInboxBands, fetchInboxBandsRaw, fetchPlanZones, type InboxBandsData, type InboxBandsRaw, type PlanZones } from './inboxBandsApi.ts'; import { showMeetupDayTime } from '../../../lib/meetupTime.ts'; import { formatAhead, formatStoredClock, tr } from '../../../i18n/index.ts';

export interface InboxContextBandsProps {
  /** Opens a conversation (NOW, UPCOMING). */
  onOpenThread?: (threadId: string) => void;
  /** Test seam: render this instead of fetching. */
  initialData?: InboxBandsData | null;
  /** Injected clock for time words. */
  nowMs?: number;
}

const STATUS_WORDS: Record<string, string> = {
  free_now: tr('telegraph.freeNow'),
  free_tonight: tr('telegraph.freeTonight'),
  open_to_plans: tr('telegraph.openToPlans'),
  busy: tr('telegraph.busy'),
};

function timeWord(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const t0 = Date.parse(iso);
  if (!Number.isFinite(t0)) return null;
  const mins = Math.round((t0 - nowMs) / 60_000);
  if (mins <= 0) return null;
  if (mins < 60) return formatAhead(mins, 'minute');
  const hours = Math.round(mins / 60);
  if (hours < 24) return formatAhead(hours, 'hour');
  return formatAhead(Math.round(hours / 24), 'day');
}

export function statusLine(status: InboxBandsData['status'], nowMs: number): string | null {
  if (!status) return null;
  if (!status.status) return null;
  const word = STATUS_WORDS[status.status] ?? null;
  if (!word) return null;
  const until = status.expiresAt ? Date.parse(status.expiresAt) : NaN;
  if (Number.isFinite(until) && until <= nowMs) return null; // expired is not a status
  if (!Number.isFinite(until)) return word;
  const d = new Date(until);
  const hh = d.getHours();
  const mm = String(d.getMinutes()).padStart(2, '0');
  return tr('telegraph.until', { word, storedClock: formatStoredClock(`${hh}:${mm}`) });
}

export function InboxContextBands({ onOpenThread, initialData = null, nowMs }: InboxContextBandsProps) {
  'use no memo'; const palette = useTelegraphPalette();
  const styles = useMemo(() => makeStyles(palette), [palette]);
  // What the server answered, kept so every render can re-decide the bands
  // against its own clock (re-verification R4).
  const [raw, setRaw] = useState<InboxBandsRaw | null>(null); const [zones, setZones] = useState<PlanZones>(new Map());
  // The inbox is a tab and stays mounted: re-read the clock on every render and
  // tick once a minute, so an expired "Free now · until …", a session that is no
  // longer NOW and a plan that has started do not stay on screen (verifier F5,
  // re-verification R4). A tick re-derives; it does not re-ask.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nowMs !== undefined) return;
    const h = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(h);
  }, [nowMs]);

  useEffect(() => {
    if (initialData !== null) return;
    let cancelled = false;
    const read = async () => {
      const r = await fetchInboxBandsRaw();
      if (cancelled) return; setRaw(r); /* the bands do not wait for the zones of the trips */ const z = await fetchPlanZones(r, Date.now()); if (!cancelled && z.size > 0) setZones((known) => new Map([...known, ...z]));
    };
    void read();
    // Re-ask on a bounded interval, so what began after mount reaches the tab.
    const h = setInterval(() => void read(), INBOX_BANDS_REFRESH_MS);
    return () => { cancelled = true; clearInterval(h); };
  }, [initialData]);

  const now = nowMs ?? Date.now();
  const data = initialData ?? (raw ? deriveInboxBands(raw, now, zones) : null);
  if (!data) return null;
  const status = statusLine(data.status, now);
  const nearby = data.nearby && data.nearby.enabled && data.nearby.count > 0 ? data.nearby : null;
  const sessions = data.now ?? [];
  const upcoming = data.upcoming ?? [];

  const statusFailed = data.status === null; // the read failed — distinct from a status that is not set
  const anything = status !== null || statusFailed || nearby || sessions.length > 0 || upcoming.length > 0;
  if (!anything) return null;

  return (
    <View style={styles.wrap} testID="telegraph-inbox-bands">
      {status !== null || statusFailed ? (
        <View testID="telegraph-band-status">
          <Text style={styles.label}>{tr('telegraph.yourStatus2')}</Text>
          {statusFailed ? (
            <Text style={styles.failed} testID="telegraph-band-status-failed">
              {tr('telegraph.couldntLoadYourStatus')}
            </Text>
          ) : (
            <Text style={styles.line}>{status}</Text>
          )}
        </View>
      ) : null}

      {nearby ? (
        <View testID="telegraph-band-nearby">
          <Text style={styles.label}>{tr('telegraph.availableNearby')}</Text>
          <Text style={styles.line}>
            {tr('telegraph.peopleFromCirclesTrips', { count: nearby.count })
              + (nearby.availableNow > 0 ? ` · ${tr('telegraph.areFreeNow', { count: nearby.availableNow })}` : '')}
          </Text>
        </View>
      ) : null}

      {sessions.length > 0 ? (
        <View testID="telegraph-band-now">
          <Text style={styles.label}>{tr('telegraph.now')}</Text>
          {sessions.slice(0, 3).map((s) => (
            <Pressable
              key={s.sessionId}
              testID={`telegraph-band-now-${s.sessionId}`}
              accessibilityRole="button"
              accessibilityLabel={tr('telegraph.open2', { title: s.title })}
              disabled={!onOpenThread}
              onPress={() => onOpenThread?.(s.threadId)}
            >
              <Text style={styles.line} numberOfLines={1}>
                {s.title}
                {s.state ? ` · ${SESSION_WORDS[s.state.toUpperCase()] ?? s.state.toLowerCase()}` : ''}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {upcoming.length > 0 ? (
        <View testID="telegraph-band-upcoming">
          <Text style={styles.label}>{tr('telegraph.upcoming')}</Text>
          {upcoming.slice(0, 3).map((m) => {
            const when = m.startsAt ? timeWord(m.startsAt, now) : showMeetupDayTime(m.chosen); // no moment: the day and hour that were chosen
            return (
              <Pressable
                key={m.id}
                testID={`telegraph-band-upcoming-${m.id}`}
                accessibilityRole="button"
                accessibilityLabel={tr('telegraph.open2', { title: m.title })}
                disabled={!onOpenThread || !m.chatThreadId}
                onPress={() => (m.chatThreadId ? onOpenThread?.(m.chatThreadId) : undefined)}
              >
                <Text style={styles.line} numberOfLines={1}>
                  {m.title}
                  {when ? ` · ${when}` : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function makeStyles(p: TelegraphPalette) {
  return StyleSheet.create({
    wrap: {
      marginHorizontal: space.lg,
      marginBottom: space.sm,
      padding: space.md,
      borderRadius: radius.md,
      backgroundColor: p.surfaceRaised,
      gap: space.sm,
    },
    label: { ...t.small, color: p.mute, letterSpacing: 0.6, fontWeight: '700' },
    line: { ...t.body, color: p.recvText },
    failed: { ...t.body, color: p.mute },
  });
}

export default InboxContextBands;

/** The state of an open session, as it stands behind its title. One that a newer server adds is shown as it is. */
const SESSION_WORDS: Record<string, string> = {
  PREPARING: tr('telegraph.sessionPreparing'), ASSEMBLING: tr('telegraph.sessionAssembling'), ACTIVE: tr('telegraph.sessionActive'),
  RETURNING: tr('telegraph.sessionReturning'), COMPLETE: tr('telegraph.sessionComplete'), DISRUPTED: tr('telegraph.sessionDisrupted'),
  CANCELLED: tr('telegraph.sessionCancelled'),
};
