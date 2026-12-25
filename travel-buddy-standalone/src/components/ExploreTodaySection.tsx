import { EventMenuScrollView } from '../features/eventMenu/EventMenuScrollView.tsx';
/**
 * ExploreTodaySection
 *
 * Renders in place of the "No plans fit your availability" message when the
 * user has no availability blocks set (status === 'not_set').
 *
 * Availability improves personalisation but must not gate Pulse's usefulness.
 * Three inline sections — the outer Pulse FlatList scrolls them all:
 *
 *   1. "Happening Now" horizontal strip — events starting within ±60 min of
 *      the current local time.
 *   2. "Today Around You" time-band picker — Morning / Afternoon / Evening /
 *      Late Night. Default segment = the band the current hour falls in.
 *      Selecting a band swaps the horizontally-scrolling event cards below it.
 *   3. Chronological list — every event today sorted by start time so users
 *      can keep scrolling past the selected band.
 *
 * Privacy rules:
 *   - No traveler precise locations are exposed.
 *   - Uses only city-level CityEvent data from the existing useCityPulse
 *     pipeline. Respects whatever filters the pipeline already applies.
 *   - Degrades gracefully: empty bands show a nudge, not a scolding message.
 *     If the server returns zero events for the whole day, a "Create a plan"
 *     CTA is shown as the absolute last resort.
 */
import React, { useState, useMemo } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { CalendarDays, Radio } from 'lucide-react-native';
import type { CityEvent } from '../types/models.ts';
import { color, space, radius, type as t, dot} from '../theme/tokens.ts';
import { FitsCard } from './PulseFits.tsx';
import { sortEventsByStartTime } from '../hooks/cityPulseUtils.ts';
import { useVisibleEvent } from '../features/eventMenu/useVisibleEvent.ts';
import { eventHref } from '../lib/feedAttribution.ts';
import { eventClock, eventHour, eventOtherDay, splitIso } from '../lib/eventDateTime.ts'; import { atHour, formatHour, formatHours, tr } from '../i18n/index.ts'; import { dotted } from '../lib/inLine.ts';

// ── Types & constants ─────────────────────────────────────────────────────────

type TimeBand = 'morning' | 'afternoon' | 'evening' | 'late';

const BANDS: { key: TimeBand; label: string; sub: string }[] = [
  { key: 'morning',   label: tr('discovery.morning'),    sub: tr('discovery.untilNoon')  },
  { key: 'afternoon', label: tr('discovery.afternoon'),  sub: formatHours('12 – 5 PM', 12, 17)   },
  { key: 'evening',   label: tr('discovery.evening'),    sub: formatHours('5 – 10 PM', 17, 22)   },
  { key: 'late',      label: tr('discovery.lateNight'), sub: tr('discovery.after', { hour: formatHour(...atHour(22)) }) },
];

// ── Pure helpers ──────────────────────────────────────────────────────────────

/** The time-band it is now, on the clock of the place the events are in. */
function currentBand(zone?: string | null): TimeBand {
  const h = parseInt(splitIso(new Date().toISOString(), zone).timeStr, 10);
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  if (h < 22) return 'evening';
  return 'late';
}

/**
 * True when an event is active (started up to 1 h ago) OR starting soon
 * (within the next 60 min). Does NOT require a server-side "live" flag.
 */
function isHappeningNow(ev: CityEvent, nowMs: number): boolean {
  if (!ev.startAt) return false;
  const diff = new Date(ev.startAt).getTime() - nowMs;
  return diff >= -60 * 60 * 1000 && diff <= 60 * 60 * 1000;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function NowChip({ ev, sessionId }: { ev: CityEvent; sessionId?: string | null }) {
  'use no memo'; const visibleRef=useVisibleEvent(ev.id,ev.evidenceResponse);
  return (
    <Pressable ref={visibleRef} collapsable={false}
      style={s.nowChip}
      onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}
    >
      <View style={s.liveDotSm} />
      <View style={s.nowChipBody}>
        <Text style={s.nowChipTitle} numberOfLines={1}>{ev.title}</Text>
        <Text style={s.nowChipMeta}>
          {tr('discovery.going', { time: eventHour(ev.startAt, ev.timezone), count: ev.attendeeCount ?? 0 })}
        </Text>
      </View>
    </Pressable>
  );
}

function ChronRow({ ev, sessionId }: { ev: CityEvent; sessionId?: string | null }) {
  'use no memo'; const visibleRef=useVisibleEvent(ev.id,ev.evidenceResponse), otherDay = eventOtherDay(ev.startAt, ev.timezone);
  return (
    <Pressable ref={visibleRef} collapsable={false}
      style={s.chronRow}
      onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}
    >
      <Text style={s.chronTime}>{eventClock(ev.startAt, ev.timezone, false)}</Text>
      <View style={s.chronDivider} />
      <View style={s.chronBody}>
        <Text style={s.chronTitle} numberOfLines={2}>{ev.title}</Text>
        <Text style={s.chronMeta}>
          {dotted(otherDay, ev.capacity ? tr('discovery.goingMax', { count: ev.attendeeCount ?? 0, capacity: ev.capacity }) : tr('discovery.going2', { count: ev.attendeeCount ?? 0 }))
}
        </Text>
      </View>
    </Pressable>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ExploreTodaySection({
  events,
  city,
  sessionId,
}: {
  events: CityEvent[];
  city: string;
  /**
   * Feed session that served these impressions, from useCityPulse. Threaded
   * onto the event route so an RSVP on the destination screen can be
   * attributed back to the impression that produced it (signal-audit §3a).
   * Undefined when the caller has no session — the outcome then records
   * unattributed rather than wrongly attributed.
   */
  sessionId?: string | null;
}) {
  'use no memo'; const [chosen, setBand] = useState<TimeBand | null>(null);
  const band = chosen ?? currentBand(events[0]?.timezone);

  const happeningNow = useMemo(() => {
    const nowMs = Date.now();
    return sortEventsByStartTime(events.filter((e) => isHappeningNow(e, nowMs)));
  }, [events]);

  const bandEvents = useMemo(
    () => sortEventsByStartTime(events.filter((e) => e.block === band)),
    [events, band],
  );

  // Chronological "Full Day" list. Uses sortEventsByStartTime (not a raw
  // getTime()-diff comparator) so an event with a missing/unparseable
  // startAt is deterministically pushed to the end instead of a NaN
  // comparator result stranding it near its original fetch-order position.
  const chronEvents = useMemo(() => sortEventsByStartTime(events), [events]);

  // ── Absolute fallback — server returned zero events ────────────────────────
  if (events.length === 0) {
    return (
      <View style={s.fallback}>
        <CalendarDays size={28} color={color.mute} />
        <Text style={s.fallbackTitle}>
          {city ? tr('discovery.nothingCalendarYet', { city }) : tr('discovery.nothingCalendarYet2')}
        </Text>
        <Text style={s.fallbackSub}>{tr('discovery.beFirstCreatePlanToday')}</Text>
        <Pressable
          style={s.fallbackBtn}
          onPress={() => router.push('/trip/new' as any)}
        >
          <Text style={s.fallbackBtnText}>{tr('discovery.createAPlan')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={s.root}>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <View style={s.header}>
        <Radio size={15} color={color.signal} />
        <Text style={s.headerTitle}>{tr('discovery.exploreToday')}</Text>
        {city ? <Text style={s.headerCity}>{tr('discovery.in', { city })}</Text> : null}
      </View>

      {/* ── 1. Happening Now ─────────────────────────────────────────────
           Auto-refreshes on each events re-fetch (useCityPulse TTL timer).
           Hidden when no events fall in the ±60-min window.             */}
      {happeningNow.length > 0 && (
        <View style={s.nowSection}>
          <View style={s.nowLabelRow}>
            <View style={s.liveDot} />
            <Text style={s.nowLabel}>{tr('discovery.happeningNow')}</Text>
          </View>
          <EventMenuScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.nowStrip}
          >
            {happeningNow.map((ev) => <NowChip key={ev.id} ev={ev} sessionId={sessionId} />)}
          </EventMenuScrollView>
        </View>
      )}

      {/* ── 2. Today Around You — time-band picker ───────────────────────
           Defaults to the band containing the current local hour.
           Selecting a different band swaps the card row below.          */}
      <View style={s.bandSection}>
        <Text style={s.bandSectionTitle}>{tr('discovery.todayAroundYou')}</Text>

        <EventMenuScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.bandRow}
        >
          {BANDS.map((b) => {
            const active = band === b.key;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(active) }}
                key={b.key}
                style={[s.bandTab, active && s.bandTabActive]}
                onPress={() => setBand(b.key)}
              >
                <Text style={[s.bandTabLabel, active && s.bandTabLabelActive]}>
                  {b.label}
                </Text>
                <Text style={[s.bandTabSub, active && s.bandTabSubActive]}>
                  {b.sub}
                </Text>
              </Pressable>
            );
          })}
        </EventMenuScrollView>

        {/* Cards for the selected band — reuse the same FitsCard used in the
            availability section so layout and interactions are consistent.  */}
        {bandEvents.length > 0 ? (
          <EventMenuScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.bandCards}
          >
            {bandEvents.map((ev) => <FitsCard key={ev.id} ev={ev} sessionId={sessionId} />)}
          </EventMenuScrollView>
        ) : (
          <View style={s.bandEmpty}>
            <Text style={s.bandEmptyText}>
              {tr('discovery.nothingWindowTryAnotherBandScrollDown')}
            </Text>
          </View>
        )}
      </View>

      {/* ── 3. Chronological feed ────────────────────────────────────────
           All events today, sorted by start time. Lets users scan the whole
           day without being locked to the selected band.                 */}
      <View style={s.chronSection}>
        <Text style={s.chronSectionTitle}>
          {city ? tr('discovery.fullDayInCity', { city }) : tr('discovery.fullDay')}
        </Text>
        {chronEvents.map((ev) => <ChronRow key={ev.id} ev={ev} sessionId={sessionId} />)}
      </View>

    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {},

  // Header
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.lg, marginTop: space.lg, marginBottom: space.md,
  },
  headerTitle: { ...t.title, color: color.ink, fontSize: 20, flex: 1 },
  headerCity: { ...t.small, color: color.mute },

  // ── Happening Now ──────────────────────────────────────────────────────────
  nowSection: { gap: space.sm, marginBottom: space.md },
  nowLabelRow: {
    flexDirection: 'row', alignItems: 'center',
    gap: 6, paddingHorizontal: space.lg,
  },
  liveDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: '#EF4444' },
  liveDotSm: {
    width: dot.s7, height: dot.s7, borderRadius: dot.s7 / 2,
    backgroundColor: '#EF4444', flexShrink: 0, marginTop: 3,
  },
  nowLabel: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  nowStrip: { gap: space.sm, paddingHorizontal: space.lg },
  nowChip: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 8,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze,
    padding: space.sm, width: 200,
  },
  nowChipBody: { flex: 1, gap: 3 },
  nowChipTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  nowChipMeta: { ...t.small, color: color.mute, fontSize: 11 },

  // ── Band picker ────────────────────────────────────────────────────────────
  bandSection: { gap: space.sm, marginBottom: space.md },
  bandSectionTitle: {
    ...t.bodyStrong, color: color.ink,
    paddingHorizontal: space.lg, fontSize: 15,
  },
  bandRow: { gap: space.sm, paddingHorizontal: space.lg },
  bandTab: {
    alignItems: 'center', gap: 2, minWidth: 88,
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.sm,
    backgroundColor: color.paperRaised,
  },
  bandTabActive: { borderColor: color.signal, backgroundColor: color.signal + '12' },
  bandTabLabel: { ...t.bodyStrong, color: color.mute, fontSize: 13 },
  bandTabLabelActive: { color: color.signal },
  bandTabSub: { ...t.small, color: color.faint, fontSize: 10 },
  bandTabSubActive: { color: color.signal + 'bb' },
  bandCards: { gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm },
  bandEmpty: {
    marginHorizontal: space.lg, padding: space.md,
    borderRadius: radius.md, backgroundColor: color.paperRaised,
    borderWidth: 1, borderColor: color.haze,
  },
  bandEmptyText: { ...t.small, color: color.mute, lineHeight: 18 },

  // ── Chronological feed ─────────────────────────────────────────────────────
  chronSection: {
    paddingHorizontal: space.lg, marginBottom: space.lg,
  },
  chronSectionTitle: {
    ...t.bodyStrong, color: color.ink, fontSize: 15, marginBottom: space.sm,
  },
  chronRow: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  chronTime: {
    ...t.small, color: color.signal, fontWeight: '700',
    fontSize: 12, width: 58, paddingTop: 2,
  },
  chronDivider: { width: 1, alignSelf: 'stretch', backgroundColor: color.haze },
  chronBody: { flex: 1, gap: 3 },
  chronTitle: { ...t.body, color: color.ink, fontSize: 14, lineHeight: 20 },
  chronMeta: { ...t.small, color: color.mute, fontSize: 11 },

  // ── Fallback (zero events from server) ────────────────────────────────────
  fallback: {
    marginHorizontal: space.lg, marginTop: space.lg, padding: space.xl,
    borderRadius: 16, borderWidth: 1, borderColor: color.haze,
    backgroundColor: color.paperRaised, alignItems: 'center', gap: space.md,
  },
  fallbackTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  fallbackSub: { ...t.small, color: color.mute, textAlign: 'center' },
  fallbackBtn: {
    backgroundColor: color.signal, paddingHorizontal: space.lg,
    paddingVertical: 10, borderRadius: 10, marginTop: 4,
  },
  fallbackBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 14 },
});
