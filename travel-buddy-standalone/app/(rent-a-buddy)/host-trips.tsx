import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { useSession } from '../../src/context/SessionContext';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import { color, radius, space, type as typography } from '../../src/theme/tokens';
import { getDashboardPackages, type BuddyPackage } from '../../src/services/rentABuddy';
import { cancelJoinRequest } from '../../src/features/trips/joinRequests/tripJoinRequests.ts';
import { loadHostTrips, periods, requestHostTrip, shareHostTrip, tripSubtitle, type HostTrip, type ShareMode } from '../../src/features/rent-a-buddy/trips/hostTrips.ts';
import type { ApiWrite } from '../../src/features/trips/shared/tripApi.ts';

const shareLabels: Record<ShareMode, string> = {
  private: 'Off host profile', shared: 'Shared', request_to_join: 'Requests open',
};

function Action({ label, onPress, disabled = false, selected = false }: {
  label: string; onPress: () => void; disabled?: boolean; selected?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }}
    disabled={disabled} onPress={onPress} style={[styles.action, selected && styles.selected, disabled && !selected && styles.disabled]}>
    <Text style={[styles.actionText, selected && styles.selectedText]}>{label}</Text>
  </Pressable>;
}

function PackageLink({ trip, busy, save }: { trip: HostTrip; busy: boolean; save: (id: string | null) => void }) {
  const [options, setOptions] = useState<BuddyPackage[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    setError('');
    const res = await getDashboardPackages();
    if (res.ok) setOptions(res.data.packages.filter(pkg => pkg.isActive && pkg.adminReviewStatus === 'approved'));
    else setError('Could not load your packages. Try again.');
    setLoading(false);
  };
  if (!options) return <View>
    <Action label={trip.packageId ? 'Change linked package' : 'Link a paid package'} disabled={loading || busy} onPress={() => void load()} />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
  return <View style={styles.group}>
    <Text style={styles.body}>{options.length ? 'Travelers book the linked package separately through checkout.' : 'You can link a package once it is active and approved.'}</Text>
    <View style={styles.actions}>
      {options.map(pkg => <Action key={pkg.id} label={pkg.title + ' · $' + pkg.priceUsd} selected={pkg.id === trip.packageId}
        disabled={busy || pkg.id === trip.packageId} onPress={() => save(pkg.id)} />)}
      {!!trip.packageId && <Action label="Remove package link" disabled={busy} onPress={() => save(null)} />}
      <Action label="Manage packages" onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard/packages')} />
      <Action label="Close package options" onPress={() => setOptions(null)} />
    </View>
  </View>;
}

function TripCard({ trip, buddyId, reload }: { trip: HostTrip; buddyId?: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  async function write(operation: () => Promise<ApiWrite<unknown>>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await operation();
      if (result.state === 'done') reload();
      else setError(result.detail || 'Could not save. Please try again.');
    } catch { setError('Could not reach the trip service. Please try again.'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const edit = () => router.push({ pathname: '/trip/edit', params: { id: trip.tripId } });
  const open = () => router.push({ pathname: '/trip/[id]', params: { id: trip.tripId } });
  const publicTrip = trip.visibility === 'public' && trip.showOnProfile;
  const canRequest = trip.period === 'current' || trip.period === 'upcoming';
  const subtitle = tripSubtitle(trip);
  return <View style={styles.card}>
    <Text style={styles.cardTitle}>{trip.title}</Text>
    {!!subtitle && <Text style={styles.body}>{subtitle}</Text>}
    {buddyId ? <>
      <View style={styles.actions}>
        <Action label="View trip" onPress={open} />
        {!!trip.packageId && <Action label="Book the host’s package" onPress={() => router.push({
          pathname: '/(rent-a-buddy)/checkout', params: { buddyId, packageId: trip.packageId! },
        })} />}
        {trip.shareMode === 'request_to_join' && canRequest && !trip.requestStatus &&
          <Action label="Request to join" disabled={busy} onPress={() => void write(() => requestHostTrip(buddyId, trip.tripId))} />}
        {trip.requestStatus === 'pending' && !!trip.requestId &&
          <Action label="Withdraw request" disabled={busy} onPress={() => void write(() => cancelJoinRequest(trip.tripId, trip.requestId!))} />}
      </View>
      {trip.requestStatus === 'pending' && <Text style={styles.body}>Awaiting the host’s decision.</Text>}
      {(trip.requestStatus === 'approved' || trip.requestStatus === 'member') && <Text style={styles.body}>You’re on this trip.</Text>}
      {trip.requestStatus === 'declined' && <Text style={styles.body}>The host declined your request.</Text>}
    </> : <>
      <Text style={styles.meta}>{trip.visibility === 'private' ? 'Private trip' : 'Trip visibility: ' + (trip.visibility ?? 'unknown')} · {shareLabels[trip.shareMode]}</Text>
      <View style={styles.actions}>
        <Action label="Edit trip & privacy" onPress={edit}/>
        <Action label="View trip" onPress={open}/>
      </View>
      {publicTrip ? <>
        <Text style={styles.label}>On your host profile</Text>
        <View style={styles.actions}>
          {(['private', 'shared', 'request_to_join'] as const).filter(mode =>
            mode !== 'request_to_join' || (canRequest && trip.allowJoinRequests) || trip.shareMode === mode
          ).map(mode => <Action key={mode} label={shareLabels[mode]} selected={mode === trip.shareMode}
            disabled={busy || mode === trip.shareMode} onPress={() => void write(() => shareHostTrip(trip.tripId, mode))} />)}
        </View>
        {trip.shareMode !== 'private' && <PackageLink trip={trip} busy={busy}
          save={id => void write(() => shareHostTrip(trip.tripId, trip.shareMode, id))} />}
        {canRequest && !trip.allowJoinRequests && <Text style={styles.body}>To accept requests, turn on “Let people ask to join” in trip privacy.</Text>}
      </> : <Text style={styles.body}>To feature this trip, choose Public in trip privacy and turn on “Show on my profile”.</Text>}
    </>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function TripList({ buddyId }: { buddyId?: string }) {
  const inset = usePlainBottomInset();
  const [trips, setTrips] = useState<HostTrip[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [moreError, setMoreError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const pageVersion = useRef(0);
  const loadingCursor = useRef<string | null>(null);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useFocusEffect(useCallback(() => {
    let active = true;
    pageVersion.current++;
    loadingCursor.current = null;
    setLoadingMore(false);
    setMoreError('');
    setNextCursor(null);
    setError('');
    setTrips(null);
    void loadHostTrips(buddyId).then(result => {
      if (!active) return;
      if (result.state === 'ok') {
        setTrips(result.data.trips);
        setNextCursor(result.data.nextCursor ?? null);
      }
      else setError(result.state === 'off' ? 'Sign in to view host trips.' : result.detail);
    }).catch(() => { if (active) setError('Could not load these trips.'); });
    return () => { active = false; pageVersion.current++; };
  }, [buddyId, revision]));
  async function loadMore() {
    if (!nextCursor || loadingCursor.current) return;
    const version = pageVersion.current;
    loadingCursor.current = nextCursor;
    setLoadingMore(true);
    setMoreError('');
    try {
      const result = await loadHostTrips(buddyId, nextCursor);
      if (version !== pageVersion.current) return;
      if (result.state !== 'ok') { setMoreError('Could not load more trips.'); return; }
      setTrips(previous => {
        const merged = new Map((previous ?? []).map(trip => [trip.tripId, trip]));
        for (const trip of result.data.trips) merged.set(trip.tripId, trip);
        return Array.from(merged.values());
      });
      setNextCursor(result.data.nextCursor ?? null);
    } catch { if (version === pageVersion.current) setMoreError('Could not load more trips.'); }
    finally {
      if (version === pageVersion.current) { loadingCursor.current = null; setLoadingMore(false); }
    }
  }
  return <View style={styles.root}>
    <AppHeader variant="detail" title={buddyId ? 'Trips with this host' : 'My host trips'} onBack={router.back} />
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: inset + space.xl }]}>
      {!buddyId && <View style={styles.actions}>
        <Action label="Create a private trip" onPress={() => router.push('/trip/new')} />
        <Action label="Review join requests" onPress={() => router.push('/trip/join-requests')} />
      </View>}
      {error ? <View><Text accessibilityRole="alert" style={styles.error}>{error}</Text><Action label="Try again" onPress={reload} /></View>
        : trips === null ? <ActivityIndicator accessibilityLabel="Loading trips"/>
        : trips.length === 0 && !nextCursor ? <Text style={styles.body}>{buddyId ? 'This host hasn’t shared any trips yet.' : 'Create your first trip to start a travel history or plan an upcoming trip.'}</Text>
        : periods.map(([period, heading]) => {
          const group = trips.filter(trip => trip.period === period).sort((a, b) => {
            const dates = (a.startDate || '').localeCompare(b.startDate || '');
            return (period === 'past' ? -dates : dates) || a.title.localeCompare(b.title);
          });
          return group.length ? <View key={period} style={styles.group}>
            <Text accessibilityRole="header" style={styles.heading}>{heading}</Text>
            {group.map(trip => <TripCard key={trip.tripId} trip={trip} buddyId={buddyId} reload={reload} />)}
          </View> : null;
        })}
      {!!moreError && <Text accessibilityRole="alert" style={styles.error}>{moreError}</Text>}
      {!!nextCursor && <Action label="Load more trips" disabled={loadingMore} onPress={() => void loadMore()} />}
    </ScrollView>
  </View>;
}

export default function HostTripsScreen() {
  const { buddyId } = useLocalSearchParams<{ buddyId?: string }>();
  const { userId } = useSession();
  return <TripList key={JSON.stringify([userId, buddyId])} buddyId={buddyId} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  content: { padding: space.lg, gap: space.lg },
  heading: { ...typography.heading, color: color.ink },
  group: { gap: space.sm },
  card: { padding: space.md, gap: space.sm, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, backgroundColor: color.paperRaised },
  cardTitle: { ...typography.bodyStrong, color: color.ink },
  body: { ...typography.small, color: color.mute },
  meta: { ...typography.small, color: color.ink },
  label: { ...typography.bodyStrong, color: color.ink, marginTop: space.xs },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  action: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze },
  actionText: { ...typography.small, color: color.ink, fontWeight: '600' },
  selected: { backgroundColor: color.ink, borderColor: color.ink },
  selectedText: { color: color.onInk },
  disabled: { opacity: 0.55 },
  error: { ...typography.small, color: color.signalStrong },
});
