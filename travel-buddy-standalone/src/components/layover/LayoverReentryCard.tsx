/**
 * LayoverReentryCard — §5 `RETURNING → AIRPORT_REENTERED`: "checkpoint confirms
 * re-entry; side effect = stop landside discovery, REFRESH GATE/SECURITY"
 * (census-layover L43), and App B.1 step 9: "gate context replaces exploration".
 *
 * The overview publishes `reentry` only after the traveller's newest check-in is
 * "I'm back at the airport" (or when check-ins could not be read). This card is
 * the gate context: the onward flight's gate, terminal and status as Trips last
 * recorded them, read at that request, with who recorded them and when (and the
 * stale line once the server's `staleAfter` has passed), and the
 * certified answer's own security term. Landside suggestions are already
 * withheld by the recommendations route on the same check-in.
 *
 * Nothing here is computed: every value is the server's, and every "we don't
 * know" is said. A re-entry report never relaxes the deadline — the countdown
 * above stays the certified one. Text colours: `ink` / `mute` / `warn` on
 * `paperRaised`.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Plane } from 'lucide-react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { fmtClock } from './layoverFormat.ts';
import { describeRecordedFlight } from './layoverRecordedFlight.ts';
import type { LayoverReentryContext, LayoverDepartureFlightRead, LayoverReentrySecurity } from '../../services/layover.ts'; import { formatSpan, tr } from '../../i18n/index.ts';

export function reentryFlightLines(flight: LayoverDepartureFlightRead, timezone: string | null, nowMs: number): { lines: string[]; staleLine: string | null } {
  switch (flight.state) {
    case 'observed': {
      const f = flight.flight;
      const copy = describeRecordedFlight(f, { timezone, nowMs, staleAfter: typeof f.staleAfter === 'string' ? f.staleAfter : null });
      return { lines: copy.lines, staleLine: copy.staleLine };
    }
    case 'not_observed':
      return { lines: [tr('layover.noGateStatusHasBeenRecordedFlight')], staleLine: null };
    case 'not_linked':
      return { lines: [tr('layover.thisLayoverNotLinkedFlightTripSo2')], staleLine: null };
    case 'unreadable':
      return { lines: [tr('layover.portavaCouldNotReadFlightJustNow')], staleLine: null };
    case 'off':
    default:
      return { lines: [tr('layover.portavaDoesNotHaveGateCheckDeparture')], staleLine: null };
  }
}

export function reentrySecurityLine(security: LayoverReentrySecurity, timezone: string | null): string {
  if (security.state === 'live') {
    const clock = security.observedAt ? fmtClock(security.observedAt, timezone) : null;
    if (security.extraMinutes <= 0) return clock ? tr('layover.securityNoLongerThanUsualAsOf', { clock }) : tr('layover.securityNoLongerThanUsual');
    const span = formatSpan(security.extraMinutes, 'minute', 'short');
    return clock ? tr('layover.securityLongerThanUsualAsOf', { span, clock }) : tr('layover.securityAboutLongerThanUsualReturnTime', { span });
  }
  return tr('layover.securityNoLiveReadingReturnTimeAlready');
}

export function LayoverReentryCard({ reentry, timezone, nowMs }: {
  reentry: LayoverReentryContext | null | undefined;
  timezone: string | null;
  nowMs: number;
}) {
  if (!reentry) return null;
  if (reentry.state !== 'reentered') {
    return (
      <View style={styles.card} testID="layover-reentry-unknown">
        <Text style={styles.mute}>{tr('layover.portavaCouldNotCheckWhetherBackAirport')}</Text>
      </View>
    );
  }
  const flight = reentryFlightLines(reentry.flight, timezone, nowMs);
  return (
    <View style={styles.card} testID="layover-reentry-card">
      <View style={styles.head}>
        <Plane size={16} color={color.ink} />
        <Text style={styles.title}>{tr('layover.backAirportGate')}</Text>
      </View>
      <Text style={styles.mute} testID="layover-reentry-reported">
        {tr('layover.youCheckedCitySuggestionsPausedRefreshed', { clock: fmtClock(reentry.reportedAt, timezone), clock2: fmtClock(reentry.refreshedAt, timezone) })}
      </Text>
      {flight.lines.map((l, i) => <Text key={i} style={styles.line} testID={`layover-reentry-flight-${i}`}>{l}</Text>)}
      {flight.staleLine ? <Text style={styles.stale} testID="layover-reentry-flight-stale">{flight.staleLine}</Text> : null}
      <Text style={styles.line} testID="layover-reentry-security">{reentrySecurityLine(reentry.security, timezone)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card:  { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  head:  { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { ...t.bodyStrong, color: color.ink, flex: 1 },
  line:  { ...t.small, color: color.ink },
  mute:  { ...t.small, color: color.mute },
  stale: { ...t.small, color: color.warn, fontWeight: '700' },
});
