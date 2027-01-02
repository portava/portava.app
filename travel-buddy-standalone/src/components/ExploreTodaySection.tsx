import { EventMenuScrollView } from '../features/eventMenu/EventMenuScrollView.tsx';
/**
 * ExploreTodaySection
 *
 * Renders in place of the "No plans fit your availability" message when the
 * user has no availability blocks set (status === 'not_set').
 *
 * Availability improves personalisation but must not gate Pulse's usefulness.
 * Three inline sections — the outer Pulse FlatList scrolls them all, in the order of time:
 *
 *   1. "Happening Now" horizontal strip — events starting within ±60 min of
 *      the current local time. Without those that already move at the top of
 *      the page (`above`): they would stand twice in the same form.
 *   2. Chronological list — every event today sorted by start time, from what
 *      is on now to the end of the day. What is over, or began more than an
 *      hour ago, follows after it, under "Earlier today".
 *   3. "Today Around You" time-band picker — Morning / Afternoon / Evening /
 *      Late Night. Default segment = the band the current hour falls in.
 *      Selecting a band swaps the horizontally-scrolling event cards below it.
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
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { ArrowUpRight, ChevronDown, Plus } from 'lucide-react-native';
import type { CityEvent } from '../types/models.ts';
import { brand, corner, sizeThatFits, voice } from '../theme/brand.ts';
import { EventClock } from './events/EventClock.tsx';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { TicketTear } from './ui/Ticket.tsx';
import { TiltHeading } from './ui/TiltHeading.tsx';
import { FitsCard } from './PulseFits.tsx';
import { safeStartMs, sortEventsByStartTime } from '../hooks/cityPulseUtils.ts';
import { useVisibleEventOnce } from './pulse/serveOnce.tsx';
import { duration, phaseOf, SOON, spanOf } from './pulse/cityBeat.ts';
import { eventHref } from '../lib/feedAttribution.ts';
import { eventOtherDay, splitIso } from '../lib/eventDateTime.ts';
import { webState } from '../lib/spokenOnWeb.ts';

// ── Types & constants ─────────────────────────────────────────────────────────

type TimeBand = 'morning' | 'afternoon' | 'evening' | 'late';

/** Each part of the day with the hour at which it ends or begins, on the clock of the place. */
const BANDS: { key: TimeBand; label: string; word: string; hour: string }[] = [
  { key: 'morning',   label: 'Morning',    word: 'until', hour: '12' },
  { key: 'afternoon', label: 'Afternoon',  word: 'from',  hour: '12' },
  { key: 'evening',   label: 'Evening',    word: 'from',  hour: '5'  },
  { key: 'late',      label: 'Late Night', word: 'from',  hour: '10' },
];

/** Rows of the day before "Show more". */
const FIRST_ROWS = 5;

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
 * True when an event is on (until its end, or for 1 h when it names none) OR
 * starts within the next 60 min. Does NOT require a server-side "live" flag.
 */
function isHappeningNow(ev: CityEvent, nowMs: number): boolean {
  const span = spanOf(ev);
  const phase = span && phaseOf(span, nowMs);
  return phase === 'running' || phase === 'soon';
}

// ── Sub-components ────────────────────────────────────────────────────────────

const pressable = (base: object) => ({ pressed }: { pressed: boolean }) => [base, pressed && s.pressed];

/** On now, or within the hour: the orange ticket, because it does not wait. */
function NowChip({ ev, sessionId }: { ev: CityEvent; sessionId?: string | null }) {
  'use no memo'; const visibleRef=useVisibleEventOnce(ev.id,ev.evidenceResponse);
  return (
    <Pressable accessibilityRole="button" ref={visibleRef} collapsable={false}
      style={pressable(s.nowChip)}
      onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}
    >
      <View style={s.nowBody}>
        <EventClock iso={ev.startAt} zone={ev.timezone} size={52} />
        <Text style={s.nowTitle} numberOfLines={2}>{ev.title}</Text>
      </View>
      <TicketTear ground={brand.paper} line="#7E2414" />
      <View style={s.nowStub}>
        <Text style={s.nowGoing}>{ev.attendeeCount ?? 0} going</Text>
        <ArrowUpRight size={24} strokeWidth={2.4} color={brand.ink} />
      </View>
    </Pressable>
  );
}

/** "On now" or "In 15 min", for the rows that cannot wait. Nothing for the rest of the day: the hour says it. */
function rowState(ev: CityEvent, now: number, runs: boolean): string | null {
  const until = safeStartMs(ev.startAt) - now;
  if (until > SOON || (until <= 0 && !runs)) return null;
  return until > 0 ? `In ${duration(until)}` : 'On now';
}

function ChronRow({ ev, sessionId, now, runs }: { ev: CityEvent; sessionId?: string | null; now: number; runs: boolean }) {
  'use no memo'; const visibleRef=useVisibleEventOnce(ev.id,ev.evidenceResponse), otherDay = eventOtherDay(ev.startAt, ev.timezone);
  const state = rowState(ev, now, runs);
  return (
    <Pressable accessibilityRole="button" ref={visibleRef} collapsable={false}
      style={pressable(s.chronRow)}
      onPress={() => router.push(eventHref(ev.id, sessionId, ev.evidenceResponse) as any)}
    >
      <View style={s.chronTime}><EventClock iso={ev.startAt} zone={ev.timezone} size={32} named={false} /></View>
      <View style={s.chronBody}>
        <Text style={s.chronTitle} numberOfLines={2}>{ev.title}</Text>
        {state ? <Text style={[s.chronMeta, s.chronState]}>{state}</Text> : null}
        <Text style={s.chronMeta}>
          {otherDay ? `${otherDay} · ` : ''}{ev.attendeeCount ?? 0} going
          {ev.capacity ? ` · ${ev.capacity} max` : ''}
        </Text>
      </View>
    </Pressable>
  );
}

function DayStrip({ events, sessionId, now, over = false }: { events: CityEvent[]; sessionId?: string | null; now: number; over?: boolean }) {
  return (
    <View style={s.chronStrip}>
      {events.map((ev, at) => (
        <React.Fragment key={ev.id}>
          {at > 0 && <TicketTear ground={brand.paper} line="#A9A9B1" size={18} />}
          <ChronRow ev={ev} sessionId={sessionId} now={now} runs={!over} />
        </React.Fragment>
      ))}
    </View>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ExploreTodaySection({
  events,
  city,
  sessionId,
  above,
  now: at,
}: {
  events: CityEvent[];
  city: string;
  /** The ids of the events that move at the top of the page. */
  above?: ReadonlySet<string>;
  /** The minute the page is in. Without it, that of the last drawing. */
  now?: number;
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
  const { width, fontScale } = useWindowDimensions();

  const [whole, setWhole] = useState(false);
  const now = at ?? Date.now();

  const happeningNow = useMemo(
    () => sortEventsByStartTime(events.filter((e) => isHappeningNow(e, now) && !above?.has(e.id))),
    [events, above, now],
  );

  const bandEvents = useMemo(
    () => sortEventsByStartTime(events.filter((e) => e.block === band)),
    [events, band],
  );

  // Chronological "Full Day" list. Uses sortEventsByStartTime (not a raw
  // getTime()-diff comparator) so an event with a missing/unparseable
  // startAt is deterministically pushed to the end instead of a NaN
  // comparator result stranding it near its original fetch-order position.
  const [dayEvents, earlier] = useMemo(() => {
    // The top of the page can know that one is still on when this list names no end.
    const over = (e: CityEvent) => { const span = spanOf(e); return span !== null && phaseOf(span, now) === 'gone' && !above?.has(e.id); };
    const day = sortEventsByStartTime(events);
    return [day.filter((e) => !over(e)), day.filter(over)];
  }, [events, above, now]);
  // A long day opens with its next hours. The rest of it is one tap away, so that people and Buddies are not a mile down.
  const shownDay = whole ? dayEvents : dayEvents.slice(0, dayEvents.length <= FIRST_ROWS + 1 ? FIRST_ROWS + 1 : FIRST_ROWS);
  const more = dayEvents.length - shownDay.length + (dayEvents.length && !whole ? earlier.length : 0);

  // ── Absolute fallback — server returned zero events ────────────────────────
  if (events.length === 0) {
    return (
      <CityPhoto city={city} width={900} height={760} shade="hero" style={s.fallback}>
        <Text accessibilityRole="header" style={s.fallbackTitle}>
          Nothing on the calendar{city ? ` in ${city}` : ''} today
        </Text>
        <Text style={s.fallbackSub}>Be the first. Create a plan for today.</Text>
        <Pressable accessibilityRole="button"
          style={pressable(s.fallbackBtn)}
          onPress={() => router.push('/trip/new' as any)}
        >
          <Plus size={20} strokeWidth={2.4} color={brand.ink} />
          <Text style={s.fallbackBtnText}>Create a plan</Text>
        </Pressable>
      </CityPhoto>
    );
  }

  return (
    <View style={s.root}>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <TiltHeading lead="Explore" accent="Today" inline label={city ? `Explore Today in ${city}` : 'Explore Today'}
        size={sizeThatFits('Explore Today', Math.min(width, 720) - 40, Math.max(1, fontScale), 48, 24)} accentColor={brand.orange} style={s.header} />

      {/* ── 1. Happening Now ─────────────────────────────────────────────
           Auto-refreshes on each events re-fetch (useCityPulse TTL timer).
           Hidden when no events fall in the ±60-min window.             */}
      {happeningNow.length > 0 && (
        <View style={s.nowSection}>
          <Text accessibilityRole="header" style={s.sectionTitle}>Happening Now</Text>
          <EventMenuScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.rail}
          >
            {happeningNow.map((ev) => <NowChip key={ev.id} ev={ev} sessionId={sessionId} />)}
          </EventMenuScrollView>
        </View>
      )}

      {/* ── 2. Chronological feed ────────────────────────────────────────
           All events today, sorted by start time. Lets users scan the whole
           day without being locked to the selected band.
           One long strip of tickets, with a tear line between two events. */}
      <View style={s.chronSection}>
        <Text accessibilityRole="header" style={s.sectionTitle}>Full Day{city ? ` in ${city}` : ''}</Text>
        {shownDay.length > 0 && <DayStrip events={shownDay} sessionId={sessionId} now={now} />}
        {more > 0 && (
          <Pressable accessibilityRole="button" style={pressable(s.more)} onPress={() => setWhole(true)}>
            <Text style={s.moreText}>Show {more} more</Text>
            <ChevronDown size={18} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        )}
        {earlier.length > 0 && (whole || !dayEvents.length) && (
          <>
            <Text accessibilityRole="header" style={s.earlier}>Earlier today</Text>
            <DayStrip events={earlier} sessionId={sessionId} now={now} over />
          </>
        )}
      </View>

      {/* ── 3. Today Around You — time-band picker ───────────────────────
           Defaults to the band containing the current local hour.
           Selecting a different band swaps the card row below.          */}
      <View style={s.bandSection}>
        <Text accessibilityRole="header" style={s.sectionTitle}>Today Around You</Text>

        <EventMenuScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.bandRow}
        >
          {BANDS.map((b) => {
            const active = band === b.key;
            const words = active && s.bandWordsActive;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
                key={b.key}
                style={({ pressed }) => [s.bandTab, active && s.bandTabActive, pressed && s.pressed]}
                onPress={() => setBand(b.key)}
              >
                <Text style={[s.bandTabLabel, words]}>{b.label}</Text>
                <Text style={[s.bandTabSub, active && s.bandTabSubActive]}>
                  {b.word} <Text style={[s.bandHour, words]}>{b.hour}</Text> PM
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
            contentContainerStyle={s.rail}
          >
            {bandEvents.map((ev) => <FitsCard key={ev.id} ev={ev} sessionId={sessionId} />)}
          </EventMenuScrollView>
        ) : (
          <Text style={s.bandEmptyText}>
            Nothing in this window. Try another part of the day, or scroll down to see the full day.
          </Text>
        )}
      </View>

    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { paddingTop: 34, gap: 30 },
  header: { marginHorizontal: 20 },
  sectionTitle: { ...voice.section, color: brand.ink, paddingHorizontal: 20 },
  rail: { gap: 12, paddingHorizontal: 20, paddingBottom: 4 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },

  // ── Happening Now ──────────────────────────────────────────────────────────
  nowSection: { gap: 14 },
  nowChip: { width: 238, borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  nowBody: { flexGrow: 1, gap: 4, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 4 },
  nowTitle: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink },
  nowStub: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 18, paddingBottom: 14 },
  nowGoing: { ...voice.button, color: brand.ink },

  // ── Band picker ────────────────────────────────────────────────────────────
  bandSection: { gap: 14 },
  bandRow: { gap: 8, paddingHorizontal: 20 },
  bandTab: { minWidth: 124, minHeight: 92, justifyContent: 'space-between', gap: 6, borderRadius: corner.ticket, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: brand.soft },
  bandTabActive: { backgroundColor: brand.ink },
  bandTabLabel: { ...voice.button, color: brand.ink },
  bandWordsActive: { color: brand.paper },
  bandTabSub: { fontSize: 14, lineHeight: 38, fontWeight: '600', letterSpacing: -0.2, color: '#5D5D64' },
  bandTabSubActive: { color: brand.onInk },
  bandHour: { ...voice.code, lineHeight: 38, fontSize: 34, color: brand.ink },
  bandEmptyText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: 20 },

  // ── Chronological feed ─────────────────────────────────────────────────────
  chronSection: { gap: 14 },
  chronStrip: { marginHorizontal: 16, paddingVertical: 8, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  chronRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, paddingHorizontal: 20, paddingVertical: 10 },
  // Wide enough for "12:45 PM", so the titles start at one line. It grows with the size of the words.
  chronTime: { minWidth: 120 },
  chronBody: { flex: 1, minWidth: 130, gap: 2 },
  chronTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  chronState: { fontWeight: '800', color: brand.strong },
  earlier: { ...voice.card, color: brand.ink, paddingHorizontal: 20, marginTop: 10 },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 50, marginHorizontal: 16, borderRadius: 25, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: brand.soft },
  moreText: { ...voice.button, color: brand.ink },
  chronMeta: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: '#5D5D64' },

  // ── Fallback (zero events from server) ────────────────────────────────────
  fallback: { marginHorizontal: 16, marginTop: 34, minHeight: 380, justifyContent: 'flex-end', alignItems: 'flex-start', gap: 10, padding: 24, paddingTop: 90, borderRadius: corner.card },
  fallbackTitle: { ...voice.section, fontSize: 34, lineHeight: 37, letterSpacing: -1.3, color: brand.paper },
  fallbackSub: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.paper },
  fallbackBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, alignSelf: 'stretch', minHeight: 54, borderRadius: 27, paddingHorizontal: 20, paddingVertical: 14, marginTop: 10, backgroundColor: brand.orange },
  fallbackBtnText: { ...voice.button, color: brand.ink, flexShrink: 1 },
});
