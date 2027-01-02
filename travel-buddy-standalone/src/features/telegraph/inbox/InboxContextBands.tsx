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
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { space, type as t } from '../../../theme/tokens.ts';
import { corner } from '../../../theme/brand.ts';
import { useTelegraphPalette, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { INBOX_BANDS_REFRESH_MS, deriveInboxBands, fetchInboxBandsRaw, fetchPlanZones, type InboxBandsData, type InboxBandsRaw, type PlanZones } from './inboxBandsApi.ts'; import { showMeetupDayTime } from '../../../lib/meetupTime.ts'; import { spokenValue } from '../../../lib/spokenValue.ts'; import { useTelegraphConnection } from '../connection/connectionMonitor.ts'; import { useReconnectCatchUp } from '../hooks/useReconnectCatchUp.ts';

export interface InboxContextBandsProps {
  /** Opens a conversation (NOW, UPCOMING). */
  onOpenThread?: (threadId: string) => void;
  /** Test seam: render this instead of fetching. */
  initialData?: InboxBandsData | null;
  /** Injected clock for time words. */
  nowMs?: number;
}

const STATUS_WORDS: Record<string, string> = {
  free_now: 'Free now',
  free_tonight: 'Free tonight',
  open_to_plans: 'Open to plans',
  busy: 'Busy',
};

function timeWord(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const t0 = Date.parse(iso);
  if (!Number.isFinite(t0)) return null;
  const mins = Math.round((t0 - nowMs) / 60_000);
  if (mins <= 0) return null;
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours} h`;
  return `in ${Math.round(hours / 24)} d`;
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
  return `${word} · until ${hh}:${mm}`;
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

  // Asked again on "Retry", when requests are answered again after an outage, and
  // when the app comes back: otherwise "Couldn't load your status" would stay for
  // up to ten minutes under a banner that has already gone.
  const [ask, setAsk] = useState(0); const again = () => setAsk((n) => n + 1);
  useReconnectCatchUp(again, initialData === null);
  const connection = useTelegraphConnection().state; const before = useRef(connection);
  useEffect(() => { if (before.current === 'OFFLINE' && connection !== 'OFFLINE') again(); before.current = connection; }, [connection]);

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
  }, [initialData, ask]);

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
          <Text style={styles.label}>Your status</Text>
          {statusFailed ? (
            <View style={styles.failedRow}>
              <Text style={styles.failed} testID="telegraph-band-status-failed">
                Couldn't load your status
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Retry loading your status" onPress={again} style={styles.retry}>
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            </View>
          ) : (
            <Text style={styles.line}>{status}</Text>
          )}
        </View>
      ) : null}

      {nearby ? (
        <View testID="telegraph-band-nearby">
          <Text style={styles.label}>Available nearby</Text>
          <Text style={styles.line}>
            {nearby.count === 1 ? '1 person' : `${nearby.count} people`} from your circles and trips
            {nearby.availableNow > 0 ? ` · ${nearby.availableNow} free now` : ''}
          </Text>
        </View>
      ) : null}

      {sessions.length > 0 ? (
        <View testID="telegraph-band-now">
          <Text style={styles.label}>Now</Text>
          {sessions.slice(0, 3).map((s) => (
            <Pressable
              key={s.sessionId}
              testID={`telegraph-band-now-${s.sessionId}`}
              accessibilityRole="button"
              accessibilityLabel={`Open ${s.title}`} accessibilityValue={spokenValue(s.state && s.state.toLowerCase())}
              disabled={!onOpenThread} style={({ pressed }) => [styles.open, pressed && styles.pressed]}
              onPress={() => onOpenThread?.(s.threadId)}
            >
              <Text style={styles.line} numberOfLines={1}>
                {s.title}
                {s.state ? ` · ${s.state.toLowerCase()}` : ''}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {upcoming.length > 0 ? (
        <View testID="telegraph-band-upcoming">
          <Text style={styles.label}>Upcoming</Text>
          {upcoming.slice(0, 3).map((m) => {
            const when = m.startsAt ? timeWord(m.startsAt, now) : showMeetupDayTime(m.chosen); // no moment: the day and hour that were chosen
            return (
              <Pressable
                key={m.id}
                testID={`telegraph-band-upcoming-${m.id}`}
                accessibilityRole="button"
                accessibilityLabel={`Open ${m.title}`} accessibilityValue={spokenValue(when)}
                disabled={!onOpenThread || !m.chatThreadId} style={({ pressed }) => [styles.open, pressed && styles.pressed]}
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
      marginBottom: space.md,
      paddingHorizontal: 18,
      paddingVertical: space.lg,
      borderRadius: corner.tile,
      backgroundColor: p.haze,
      gap: space.md,
    },
    label: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: p.mute, fontWeight: '600' },
    line: { fontSize: 17, lineHeight: 23, letterSpacing: -0.35, fontWeight: '700', color: p.recvText },
    open: { minHeight: 44, justifyContent: 'center' },
    pressed: { opacity: 0.7 },
    failedRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
    failed: { ...t.body, color: p.mute, flexShrink: 1 },
    retry: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
    retryText: { ...t.body, color: p.recvText, fontWeight: '800' },
  });
}

export default InboxContextBands;
