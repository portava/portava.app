/**
 * LayoverHero — the clock of the layover, on ink at the top of its page.
 *
 * The time that is left in the largest print, the hour to be back by under it, and the layover as one line from the
 * arrival to the departure with the return marked on it. The airport, its own clock and the kind of layover stand
 * small around that. The answer to "can I leave?" (CanILeaveCard) follows on the same ink.
 */
import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { BadgeCheck, Moon } from 'lucide-react-native';
import { brand, displayText, voice } from '../../theme/brand.ts';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { figureSize } from '../../features/trips/layover/layoverLook.tsx';
import { COLUMN, GUTTER, lay } from './layoverKit.tsx';
import { airportHourWords, fmtClock, fmtDur, remainingMin } from './layoverFormat.ts';
import { describeTier } from './layoverVerdictFacts.ts';
import { countsToReturn, flightFigure } from './layoverReturnFacts.ts'; import { dayAhead } from './layoverNewFlight.ts';
import type {
  LayoverLocalTimes, LayoverSession, LayoverWindow, PublicAirport,
} from '../../services/layover.ts';

interface Props {
  airport: PublicAirport;
  session: LayoverSession;
  window: LayoverWindow;
  localTimes: LayoverLocalTimes;
  nowMs: number;
  /** The server's answer to "can I leave the airport?", as the card below draws it. */
  verdict: unknown; /** The server's return posture is on (RETURN_NOW, CONNECTION_AT_RISK). Past the return hour no usable minute is left, and the clock must not turn to the departure then. */ due?: boolean;
  /** Back at the airport by the traveller's own report: past the return hour nobody is sent back any more. */ back?: boolean; /** What is recorded about the flight (`flightRecord`): cancelled, delayed. */ off?: boolean; late?: boolean | null; /** Under the flight times: the short way to a flight that has changed. */ flightNews?: React.ReactNode;
}

export function LayoverHero({ airport, session, window: win, localTimes, nowMs, verdict, due = false, back = false, off = false, late = false, flightNews }: Props) {
  const { width, fontScale } = useWindowDimensions();
  const tier = describeTier(win.tier, { label: win.tierLabel, blurb: win.tierBlurb }, verdict);
  const tz = airport.timezone;
  const returning = session.status === 'returning', active = session.status === 'active' || returning; // on the way back the clock matters most

  // Countdown target: hard return when leaving is on the table, else departure. It is the moment to BE BACK, not to set off, and the label says so.
  const leaving = countsToReturn({ due, returning, back, wantsToLeave: session.wantsToLeave, usableMinutes: win.usableMinutes, hardReturnTime: win.hardReturnTime, departureTime: session.departureTime, nowMs, late, off }), flight = flightFigure({ departureTime: session.departureTime, nowMs, off, late });
  const targetIso = leaving ? win.hardReturnTime : session.departureTime;
  const remainMin = remainingMin(targetIso, nowMs);
  const urgent = leaving && remainMin <= 30;

  // Timeline geometry
  const startMs = new Date(session.arrivalTime).getTime();
  const endMs   = new Date(session.departureTime).getTime();
  const span    = Math.max(1, endMs - startMs);
  const nowPct  = Math.min(100, Math.max(0, ((nowMs - startMs) / span) * 100));
  const hardPct = Math.min(100, Math.max(0, ((new Date(win.hardReturnTime).getTime() - startMs) / span) * 100));

  const words = leaving ? (remainMin > 0 ? fmtDur(remainMin) : 'Head back now') : flight.word ?? fmtDur(remainMin), counting = remainMin > 0 && (leaving || !flight.word);
  const room = Math.min(width, COLUMN) - 2 * GUTTER, backDay = dayAhead(win.hardReturnTime, tz, nowMs);

  return (
    <View style={[lay.column, styles.hero]}>
      <View style={styles.topRow}>
        <View style={styles.place}>
          <View style={styles.iataRow}>
            <Text style={styles.iata}>{airport.iataCode}</Text>
            {airport.verified && <BadgeCheck size={20} strokeWidth={2.2} color={brand.onInk} />}
          </View>
          <Text style={styles.airportName} numberOfLines={2}>{airport.name}</Text>
          <Text style={styles.quiet}>{airport.city}{airport.country ? `, ${airport.country}` : ''}</Text>
        </View>
        <View style={styles.clockBox}>
          <Text style={styles.quiet}>Local time</Text>
          <Text style={styles.clock}>{fmtClock(new Date(nowMs), tz)}</Text>
          <View style={styles.tierChip}>
            {win.overnight && <Moon size={15} strokeWidth={2.4} color={brand.paper} />}
            <Text style={styles.tierText}>{tier.label.replace(' — ', ', ')}</Text>
          </View>
        </View>
      </View>

      {/* Countdown */}
      {active && (
        <View style={styles.count}>
          {leaving && remainMin <= 0 ? null : <Text style={styles.countLabel}>
            {!leaving ? flight.label : back ? 'If you go out again, you have' : 'Time until you must be back'}
          </Text>}
          <Text style={[displayText(figureSize(words, room, fontScale, 112)), styles.left, urgent && styles.urgent]}>{words}</Text>
          {/* With time in hand the last word hangs, as on every page. Close to the deadline nothing plays: the number alone, in orange. */}
          <View style={styles.under}>
            {counting && !urgent && <TiltHeading accent="left" size={Math.min(84, figureSize(words, room, fontScale, 112))} label={`${words} left`} />}
            {leaving && (
              <View style={styles.hardBox}>
                <Text style={styles.countLabel}>{remainMin > 0 ? `Back ${backDay ? `${backDay} ` : ''}by` : 'You had to be back by'}</Text>
                <Text style={styles.hardValue}>{fmtClock(win.hardReturnTime, tz)}</Text>
              </View>
            )}
          </View>
        </View>
      )}

      {/* Timeline */}
      <View style={styles.timeline}>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${nowPct}%` }]} />
          <View style={[styles.hardMarker, { left: `${hardPct}%` }]} />
        </View>
        <View style={styles.timelineLabels}>
          <Mark name="Arrival" at={airportHourWords(localTimes.arrivalLocal)} />
          <Mark name="Return" at={fmtClock(win.hardReturnTime, tz)} marked />
          <Mark name={off ? 'Cancelled' : 'Departure'} at={airportHourWords(localTimes.departureLocal)} />
        </View>
      </View>{flightNews}

      {!active || returning || back || remainMin <= 0 ? null /* no trip out once it has ended, on the way back, back at the airport, nor under "Head back now" or "Departed" */ : <Text style={styles.tierBlurb}>{tier.blurb.replace(' — ', ': ')}</Text>}
    </View>
  );
}

/** One of the three moments under the line. */
function Mark({ name, at, marked }: { name: string; at: string; marked?: boolean }) {
  return (
    <View accessible accessibilityLabel={`${name} ${at}`}>
      <Text style={styles.markName}>{name}</Text>
      <Text style={[styles.markAt, marked && styles.markReturn]}>{at}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hero:      { backgroundColor: brand.ink, paddingHorizontal: GUTTER, paddingTop: 14, paddingBottom: 20, gap: 18 },
  topRow:    { flexDirection: 'row', gap: 14 },
  place:     { flex: 1 },
  iataRow:   { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iata:      { ...voice.code, color: brand.paper },
  airportName: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, marginTop: 4 },
  quiet:     { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.onInk },
  clockBox:  { alignItems: 'flex-end', gap: 1, paddingTop: 4 },
  clock:     { ...voice.section, color: brand.paper, fontVariant: ['tabular-nums'] },

  count:     { gap: 2 },
  countLabel:{ fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.onInk },
  left:      { color: brand.paper },
  urgent:    { color: brand.accent },
  under:     { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 22, rowGap: 6 },
  hardBox:   { paddingTop: 4 },
  hardValue: { ...voice.code, color: brand.accent, fontVariant: ['tabular-nums'] },

  timeline:  { gap: 12 },
  track:     { height: 8, borderRadius: 4, backgroundColor: '#3C3C43', overflow: 'visible' },
  fill:      { height: 8, borderRadius: 4, backgroundColor: brand.paper },
  hardMarker:{ position: 'absolute', top: -6, width: 5, height: 20, marginLeft: -2, backgroundColor: brand.orange, borderRadius: 3 },
  timelineLabels: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  markName:  { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.onInk },
  markAt:    { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: brand.paper, fontVariant: ['tabular-nums'] },
  markReturn:{ color: brand.accent },

  tierChip:  { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: brand.inkLine, borderRadius: 15, paddingHorizontal: 11, paddingVertical: 5, marginTop: 4 },
  tierText:  { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.paper },
  tierBlurb: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.onInk },
});
