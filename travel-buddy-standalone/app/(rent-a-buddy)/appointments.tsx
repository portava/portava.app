import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appointmentCivilTime } from '../../src/lib/rentBuddyAppointmentTime';
import { color, space, radius, type as typography } from '../../src/theme/tokens';
import {
  appointmentCriteria,
  findExactBuddies,
  getPublishedAppointments,
  type PublishedAppointment,
  type ExactBuddyMatch,
  type AppointmentSort,
} from '../../src/services/rentABuddy';

const factorLabels = {
  expertise: 'Expertise fit',
  language: 'Language fit',
  other: 'Other preference fit',
  arrival: 'Arrival margin',
  reliability: 'Service reliability estimate',
} as const;

function MatchExplanation({ match }: { match: ExactBuddyMatch }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={styles.button}
      >
        <Text style={styles.label}>{expanded ? 'Hide match details' : 'Why this match?'}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.card}>
          {Object.entries(factorLabels).map(([key, label]) => {
            const points = match.features[key];
            if (points === undefined) return null;
            if (key === 'arrival' && !match.arrivalKnown)
              return <Text key={key}>Arrival margin unknown · scored at {(points / 100).toFixed(2)}%.</Text>;
            return (
              <Text key={key}>
                {label} · {(points / 100).toFixed(2)}%
              </Text>
            );
          })}
          <Text>Price does not affect the match score.</Text>
        </View>
      )}
    </View>
  );
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.button}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}
export default function BuddyAppointments() {
  const {
    market = '',
    requested,
    tripId,
    bookingDate,
    service,
    party,
  } = useLocalSearchParams<{
    market?: string;
    requested?: string;
    tripId?: string;
    bookingDate?: string;
    service?: string;
    party?: string;
  }>();
  const insets = useSafeAreaInsets();
  const [requests, setRequests] = useState<PublishedAppointment[]>([]);
  const [current, setCurrent] = useState<PublishedAppointment | null>(null);
  const [matches, setMatches] = useState<ExactBuddyMatch[]>([]);
  const [total, setTotal] = useState(0);
  const [order, setOrder] = useState<AppointmentSort>('compatibility');
  const [priority, setPriority] = useState<string>();
  const [snapshot, setSnapshot] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const [criterionLabels, setCriterionLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    let mounted = true;
    void appointmentCriteria()
      .then((r) => {
        if (mounted && r.ok)
          setCriterionLabels(Object.fromEntries(r.data.criteria.map((c) => [c.key, c.label])));
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
  const loadRequests = useCallback(async () => {
    const seq = ++sequence.current;
    setCurrent(null);
    setLoading(true);
    setError('');
    const rows: PublishedAppointment[] = [];
    let after: string | null = '';
    do {
      const r = await getPublishedAppointments(market, after);
      if (sequence.current !== seq) return;
      if (!r.ok) {
        setLoading(false);
        setError('Your appointment requests could not be loaded.');
        return;
      }
      rows.push(...r.data.appointments);
      after = r.data.next;
    } while (after);
    setRequests(rows.sort((a, b) => a.appointment.start - b.appointment.start));
    setLoading(false);
  }, [market]);
  useEffect(() => {
    void loadRequests();
    return () => {
      sequence.current++;
    };
  }, [loadRequests]);
  async function rank(request: PublishedAppointment, sort: AppointmentSort, key?: string, more = false) {
    const seq = ++sequence.current;
    setCurrent(request);
    setOrder(sort);
    setPriority(key);
    setError('');
    setLoading(true);
    if (!more) {
      setMatches([]);
      setTotal(0);
    }
    const r = await findExactBuddies(
      request,
      sort,
      key,
      more ? matches.length : 0,
      more ? snapshot : undefined,
    );
    if (sequence.current !== seq) return;
    setLoading(false);
    if (!r.ok) {
      setMatches([]);
      setTotal(0);
      setError('Availability changed or could not be read. Refresh the appointments.');
      return;
    }
    setSnapshot(r.data.snapshot);
    setTotal(r.data.total);
    setMatches((prev) => (more ? [...prev, ...r.data.results] : r.data.results));
  }
  return (
    <ScrollView
      style={{ backgroundColor: color.paper }}
      contentContainerStyle={{ padding: space.lg, paddingTop: insets.top + space.md, gap: space.sm }}
    >
      <Button label="Back" onPress={() => (current ? void loadRequests() : router.back())} />
      <Text style={styles.heading}>Fixed appointments</Text>
      {!current && (
        <Button
          label="Request matching offers"
          onPress={() =>
            router.push({
              pathname: '/(rent-a-buddy)/request-appointment' as any,
              params: { market, tripId, bookingDate, service, party },
            })
          }
        />
      )}
      {requested === '1' && !current && (
        <Text>Request recorded. Verified offers will appear here when available.</Text>
      )}
      {error ? (
        <>
          <Text accessibilityRole="alert">{error}</Text>
          <Button label="Refresh appointments" onPress={loadRequests} />
        </>
      ) : null}
      {loading && <Text>Checking availability…</Text>}
      {!current && !loading && <Button label="Refresh offers" onPress={loadRequests} />}
      {!current &&
        requests.map((r) => (
          <Button
            key={r.termsDigest}
            label={`${r.appointment.market} · ${r.appointment.service} · ${new Date(r.appointment.start * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC · Party of ${r.appointment.party}`}
            onPress={() => void rank(r, 'compatibility')}
          />
        ))}
      {!current && !loading && !error && !requests.length && (
        <Text>No verified appointment requests are available for this market.</Text>
      )}
      {current && (
        <>
          <Text style={styles.label}>
            {current.appointment.market} · {current.appointment.service} · Party of{' '}
            {current.appointment.party}
          </Text>
          <View style={styles.sorts}>
            {(['compatibility', 'price_asc', 'price_desc'] as const).map((s, i) => (
              <Button
                key={s}
                label={['Best match', 'Price low to high', 'Price high to low'][i]}
                onPress={() => void rank(current, s)}
              />
            ))}
            {Object.entries(current.appointment.preferred)
              .filter(
                ([k, v]) =>
                  v > (current.appointment.required[k] ?? 0) &&
                  !(k.startsWith('transport:') && current.appointment.required[k]),
              )
              .map(([k]) => (
                <Button
                  key={k}
                  label={`Prioritize ${criterionLabels[k] ?? k}`}
                  onPress={() => void rank(current, 'priority', k)}
                />
              ))}
          </View>
          {!loading && !error && !matches.length && <Text>No eligible Buddies at this time.</Text>}
          {matches.map((m) => {
            const a = current.appointment;
            const civil = appointmentCivilTime(a.start, m.timeZone);
            return (
              <View key={m.buddyId} style={styles.card}>
                <Text style={styles.label}>
                  {m.displayName ?? 'Buddy'} · {(m.scoreBp / 100).toFixed(2)}% match
                </Text>
                <Text>
                  {m.meetingPlace} · {civil.date} {civil.time} ({m.timeZone})
                </Text>
                <Text>{m.arrivalKnown ? 'Arrival estimate verified' : 'Arrival estimate unavailable'}</Text>
                <Text>
                  {m.quoteMinor === null
                    ? 'Price unavailable'
                    : m.currency === 'USD'
                      ? `USD ${(m.quoteMinor / 100).toFixed(2)}`
                      : `${m.quoteMinor} minor units (${m.currency ?? 'currency unknown'})`}
                </Text>
                <MatchExplanation match={m} />
                {a.currency === 'USD' && m.currency === a.currency && m.quoteMinor !== null && (
                  <Button
                    label="Review offer"
                    onPress={() =>
                      router.push({
                        pathname: '/(rent-a-buddy)/checkout' as any,
                        params: {
                          buddyId: m.buddyId,
                          tripId,
                          exactDigest: current.termsDigest,
                          publicPlace: m.meetingPlace,
                          timezone: m.timeZone,
                          exactDate: civil.date,
                          exactTime: civil.time,
                          exactFold: civil.fold === undefined ? undefined : String(civil.fold),
                          exactDuration: String(a.end - a.start),
                          exactParty: String(a.party),
                          exactService: a.service,
                        },
                      })
                    }
                  />
                )}
              </View>
            );
          })}
          {!loading && !error && matches.length < total && (
            <Button label="More Buddies" onPress={() => void rank(current, order, priority, true)} />
          )}
        </>
      )}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  heading: { ...typography.heading, color: color.ink },
  label: { ...typography.bodyStrong, color: color.ink },
  button: {
    padding: space.sm,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    alignSelf: 'flex-start',
  },
  sorts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  card: { gap: space.xs, paddingVertical: space.md },
});
