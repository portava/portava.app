/**
 * Who Can See Me — shows which co-travelers can currently view the user's
 * presence, grouped by context (trip / event).
 *
 * Bottom actions: "Pause all sharing" + "Open Circle settings".
 * Per-context: "Turn off for this trip/event" shortcut.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { Avatar } from '../../../src/components/ui/Avatar';
import { ArrowLeft, Users, Settings, PauseCircle, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { listMyTrips } from '../../../src/services/trips'; import { forThisAccount } from '../../../src/services/forThisAccount.ts';
import { listAllJoinedEvents } from '../../../src/services/events';
import {
  getCircleSettings,
  getWhoCanSeeMe,
  pauseAllCircleSharing,
  patchCircleContextSettings,
  type CircleWatcher,
} from '../../../src/services/circle';
import { useSession } from '../../../src/context/SessionContext'; import { handleUnderName, primaryIdentityText } from '../../../src/lib/displayIdentity';
import { useNavBarScrollHandler } from '../../../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../../../src/hooks/useBottomInset';

interface ContextGroup {
  contextType: 'trip' | 'event';
  contextId: string;
  label: string;
  /** An event whose page is closed to this person, while others still see them there. */
  closed?: boolean;
  watchers: CircleWatcher[];
  error?: string;
  turningOff?: boolean;
}


function WatcherRow({ watcher }: { watcher: CircleWatcher }) {
  return (
    <Pressable style={s.watcherRow} disabled={!watcher.username} accessibilityRole="button" accessibilityHint="Opens the profile"
      onPress={() => router.push(`/u/${encodeURIComponent(watcher.username!)}` as any)}>
      <Avatar uri={watcher.avatarUrl} name={primaryIdentityText(watcher)} size={36} />
      <View style={{ flex: 1 }}>
        <Text style={s.watcherName}>{primaryIdentityText(watcher)}</Text>
        {handleUnderName(watcher) ? <Text style={s.watcherHandle}>{handleUnderName(watcher)}</Text> : null}
      </View>
    </Pressable>
  );
}

export default function WhoCanSeeMeScreen() {
  const insets = useSafeAreaInsets();
  const { isAuthed, configured, userId } = useSession();
  const live = configured && isAuthed && Boolean(userId);

  const [loading, setLoading] = useState(true);
  const [globalOff, setGlobalOff] = useState(false);
  const [groups, setGroups] = useState<ContextGroup[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [pausingAll, setPausingAll] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async (silent = false) => {
    if (!live || !userId) { setLoading(false); return; }
    if (!silent) setLoading(true);
    setLoadError(false);

    try {
      const settingsRes = await getCircleSettings();
      if (settingsRes.ok && !settingsRes.data.globalEnabled) {
        setGlobalOff(true);
        setLoading(false);
        return;
      }
      setGlobalOff(false);

      // Through the API: the app has no right to read events or RSVPs in the database. Both throw or say
      // that they failed, so a list that could not be read never looks like "no one can see you".
      const [trips, joined] = await Promise.all([listMyTrips(), listAllJoinedEvents()]);
      if (!joined.ok) { setLoadError(true); setLoading(false); return; }

      const now = new Date();
      const tripContexts = trips
        .filter((trip) => !trip.endDate || new Date(trip.endDate + 'T23:59:59') >= now)
        .map((trip) => ({
          contextType: 'trip' as const,
          contextId: trip.id,
          label: trip.title || trip.destinationCity || 'Trip',
        }));

      const eventContexts = joined.data!.events
        .filter((event) => !event.endsAt || new Date(event.endsAt) >= now)
        .map((event) => ({
          contextType: 'event' as const,
          contextId: event.id,
          label: event.title || 'Event',
          closed: event.state === undefined, // the server names nothing but the id and a neutral title
        }));

      const allContexts = [...tripContexts, ...eventContexts];

      const results = await Promise.all(
        allContexts.map(async (ctx) => {
          const res = await getWhoCanSeeMe(ctx.contextType, ctx.contextId);
          if (res.ok) {
            return { ...ctx, watchers: res.data.members, error: undefined as string | undefined };
          }
          if (res.status === 403) {
            return { ...ctx, watchers: [] as CircleWatcher[], error: 'not_sharing' as string | undefined };
          }
          return { ...ctx, watchers: [] as CircleWatcher[], error: res.error as string | undefined };
        }),
      );

      setGroups(results.filter((g) => g.error !== 'not_sharing' && g.error !== 'feature_disabled'));
    } catch {
      setLoadError(true);
    }

    setLoading(false);
  }, [live, userId]);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  async function handlePauseAll() {
    Alert.alert(
      'Pause all sharing?',
      'No co-traveler will be able to see your status in any circle until you resume.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Pause sharing',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            setPausingAll(true);
            const res = await pauseAllCircleSharing();
            setPausingAll(false);
            if (res.ok) {
              Alert.alert('Paused', 'Sharing is paused. Go to Circle settings to resume.');
            } else {
              Alert.alert('Error', 'Could not pause sharing. Try again.');
            }
          }),
        },
      ],
    );
  }

  async function handleTurnOff(group: ContextGroup) {
    Alert.alert(
      `Turn off for this ${group.contextType}?`,
      group.closed
        ? 'You will stop appearing to the others in this event. You cannot turn it back on while the event is not open to you.'
        : `You will stop appearing in the ${group.label} circle. You can turn it back on from the ${group.contextType} detail screen.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Turn off',
          style: 'destructive',
          onPress: forThisAccount(async () => {
            setGroups((prev) =>
              prev.map((g) =>
                g.contextId === group.contextId ? { ...g, turningOff: true } : g,
              ),
            );
            const res = await patchCircleContextSettings(group.contextType, group.contextId, { enabled: false });
            if (res.ok) {
              setGroups((prev) => prev.filter((g) => g.contextId !== group.contextId));
            } else {
              setGroups((prev) =>
                prev.map((g) =>
                  g.contextId === group.contextId ? { ...g, turningOff: false } : g,
                ),
              );
              Alert.alert('Error', 'Could not update settings. Try again.');
            }
          }),
        },
      ],
    );
  }

  const totalWatchers = groups.reduce((sum, g) => sum + g.watchers.length, 0);

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable hitSlop={7}
          onPress={() => returnToPreviousScreen('/profile/edit/location')}
          style={s.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>Who can see me?</Text>
      </View>

      {loading ? (
        <View style={s.center}><ActivityIndicator color={color.deep} /></View>
      ) : loadError ? (
        <View style={s.center}>
          <Text style={s.errorText}>Failed to load. Check your connection.</Text>
          <Pressable accessibilityRole="button" style={s.retryBtn} onPress={() => { void load(); }}>
            <Text style={s.retryText}>Try again</Text>
          </Pressable>
        </View>
      ) : globalOff ? (
        <View style={s.center}>
          <View style={s.emptyIcon}><Users size={32} color={color.faint} /></View>
          <Text style={s.emptyTitle}>Find Your Circle is off</Text>
          <Text style={s.emptyBody}>
            No one can see you right now. Turn on Find Your Circle in settings to start sharing.
          </Text>
          <Pressable accessibilityRole="button"
            style={s.deepBtn}
            onPress={() => router.push('/profile/edit/location' as any)}
          >
            <Settings size={16} color={color.onInk} />
            <Text style={s.deepBtnText}>Open Circle settings</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + space.xl }} onScroll={navBarScrollHandler} scrollEventThrottle={16}>
          {groups.length === 0 ? (
            <View style={[s.center, { marginTop: space.xxxl }]}>
              <View style={s.emptyIcon}><Users size={32} color={color.faint} /></View>
              <Text style={s.emptyTitle}>No one can see you right now</Text>
              <Text style={s.emptyBody}>
                You're not actively sharing in any trip or event circle, or no co-travelers have Circle enabled.
              </Text>
            </View>
          ) : (
            <>
              <View style={s.summaryBanner}>
                <Text style={s.summaryText}>
                  {totalWatchers === 0
                    ? 'No co-travelers can see your status right now.'
                    : totalWatchers === 1
                    ? '1 co-traveler can currently see your status.'
                    : `${totalWatchers} co-travelers can currently see your status.`}
                </Text>
              </View>

              {groups.map((group) => (
                <View key={`${group.contextType}:${group.contextId}`} style={s.group}>
                  <View style={s.groupHeader}>
                    <Text style={s.groupType}>
                      {group.contextType === 'trip' ? 'TRIP' : 'EVENT'}
                    </Text>
                    <View style={s.groupTitleRow}>
                      <Text style={s.groupLabel}>{group.label}</Text>
                      <Pressable
                        style={({ pressed }) => [s.turnOffBtn, pressed && { opacity: 0.7 }, group.turningOff && { opacity: 0.4 }]}
                        onPress={() => handleTurnOff(group)}
                        disabled={group.turningOff}
                        accessibilityRole="button"
                        accessibilityLabel={`Turn off sharing for ${group.label}`}
                      >
                        <X size={13} color={color.signal} />
                        <Text style={s.turnOffText}>Turn off</Text>
                      </Pressable>
                    </View>
                  </View>

                  {group.watchers.length === 0 ? (
                    <View style={s.groupEmpty}>
                      <Text style={s.groupEmptyText}>
                        No co-travelers can see you in this {group.contextType} yet.
                      </Text>
                    </View>
                  ) : (
                    <View style={s.watcherList}>
                      {group.watchers.map((w) => (
                        <WatcherRow key={w.userId} watcher={w} />
                      ))}
                    </View>
                  )}
                </View>
              ))}
            </>
          )}

          {/* Bottom actions */}
          <View style={s.bottomActions}>
            <Pressable
              style={({ pressed }) => [s.pauseAllBtn, pressed && { opacity: 0.8 }, pausingAll && { opacity: 0.5 }]}
              onPress={handlePauseAll}
              disabled={pausingAll}
              accessibilityRole="button"
              accessibilityLabel={pausingAll ? 'Pausing sharing…' : 'Pause all sharing'}
            >
              <PauseCircle size={16} color={color.onInk} />
              <Text style={s.pauseAllBtnText}>
                {pausingAll ? 'Pausing…' : 'Pause all sharing'}
              </Text>
            </Pressable>

            <Pressable
              style={s.circleSettingsBtn}
              onPress={() => router.push('/profile/edit/location' as any)}
              accessibilityRole="button"
              accessibilityLabel="Open Circle settings"
            >
              <Settings size={16} color={color.deep} />
              <Text style={s.circleSettingsBtnText}>Circle settings</Text>
            </Pressable>
          </View>

          <PlainBottomFiller />
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze, gap: space.md,
  },
  backBtn: { padding: space.xs, marginLeft: -space.xs },
  headerTitle: { ...t.heading, color: color.ink, fontSize: 18 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  errorText: { ...t.body, color: color.mute, textAlign: 'center' },
  retryBtn: { paddingHorizontal: space.xl, paddingVertical: space.sm, backgroundColor: color.deep, borderRadius: radius.md },
  retryText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
  emptyIcon: {
    width: 64, height: 64, borderRadius: radius.lg,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center',
  },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptyBody: { ...t.small, color: color.mute, textAlign: 'center', lineHeight: 18 },
  deepBtn: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: color.deep, borderRadius: radius.md,
    paddingHorizontal: space.lg, paddingVertical: space.sm + 2, marginTop: space.sm,
  },
  deepBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
  summaryBanner: {
    backgroundColor: '#EAF2F4', marginHorizontal: space.lg, marginTop: space.lg,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  summaryText: { ...t.small, color: color.deep, textAlign: 'center', fontWeight: '600' },
  group: { marginTop: space.xl, marginHorizontal: space.lg },
  groupHeader: { marginBottom: space.sm },
  groupType: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2, color: color.faint, marginBottom: 2 },
  groupTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  groupLabel: { ...t.bodyStrong, color: color.ink, flex: 1 },
  turnOffBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingVertical: 2, paddingHorizontal: space.sm },
  turnOffText: { ...t.small, color: color.signal, fontWeight: '600' },
  groupEmpty: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  groupEmptyText: { ...t.small, color: color.mute },
  watcherList: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, overflow: 'hidden',
  },
  watcherRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  watcherName: { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  watcherHandle: { ...t.small, color: color.mute, marginTop: 1 },
  bottomActions: { marginHorizontal: space.lg, marginTop: space.xl, gap: space.sm },
  pauseAllBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, backgroundColor: color.warn, borderRadius: radius.md, paddingVertical: space.md,
  },
  pauseAllBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },
  circleSettingsBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, borderWidth: 1, borderColor: color.deep,
    borderRadius: radius.md, paddingVertical: space.md,
  },
  circleSettingsBtnText: { ...t.bodyStrong, color: color.deep, fontSize: 14 },
});
