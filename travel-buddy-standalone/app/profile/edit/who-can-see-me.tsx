/**
 * Who Can See Me — shows which co-travelers can currently view the user's
 * presence, grouped by context (trip / event).
 *
 * Bottom actions: "Pause all sharing" + "Open Circle settings".
 * Per-context: "Turn off for this trip/event" shortcut.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet,
  ActivityIndicator, Alert,
} from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import { Avatar } from '../../../src/components/ui/Avatar';
import { ChevronRight, Users, Settings, PauseCircle, X } from 'lucide-react-native';
import { avatar, space } from '../../../src/theme/tokens';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import {
  PanelMessage, SettingsButton, SettingsDivider, SettingsNote, SettingsScreen, SettingsState,
} from '../../../src/components/settings/SettingsUI.tsx';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../../src/components/ui/ErrorState.tsx';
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

interface ContextGroup {
  contextType: 'trip' | 'event';
  contextId: string;
  label: string;
  /** An event whose page is closed to this person, while others still see them there. */
  closed?: boolean;
  watchers: CircleWatcher[];
  /** Who sees this person there could not be read. It is not an answer, and never drawn or counted as "nobody". */
  error?: string;
  turningOff?: boolean;
}

function WatcherRow({ watcher }: { watcher: CircleWatcher }) {
  const words = (
    <>
      <Avatar uri={watcher.avatarUrl} name={primaryIdentityText(watcher)} size={avatar.s44} />
      <View style={{ flex: 1 }}>
        <Text style={s.watcherName}>{primaryIdentityText(watcher)}</Text>
        {handleUnderName(watcher) ? <Text style={s.watcherHandle}>{handleUnderName(watcher)}</Text> : null}
      </View>
      {watcher.username ? <ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} /> : null}
    </>
  );
  // Without a username there is no profile to open, so the row is no button.
  if (!watcher.username) return <View style={s.watcherRow}>{words}</View>;
  return (
    <Pressable style={({ pressed }) => [s.watcherRow, pressed && s.pressed]} accessibilityRole="button" accessibilityHint="Opens the profile"
      onPress={() => router.push(`/u/${encodeURIComponent(watcher.username!)}` as any)}>
      {words}
    </Pressable>
  );
}

export default function WhoCanSeeMeScreen() {
  const { isAuthed, configured, userId } = useSession();
  const live = configured && isAuthed && Boolean(userId);

  const [loading, setLoading] = useState(true);
  const [globalOff, setGlobalOff] = useState(false);
  const [paused, setPaused] = useState(false);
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
      setPaused(settingsRes.ok && settingsRes.data.isPaused === true);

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
              // The page still names the people who could see the person a moment ago: read it again.
              setPaused(true);
              void load(true);
              Alert.alert('Paused', 'Sharing is paused. Go to Circle settings to resume.');
            } else {
              Alert.alert('There was a problem', 'Could not pause sharing. Try again.');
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
              Alert.alert('There was a problem', 'Could not update settings. Try again.');
            }
          }),
        },
      ],
    );
  }

  // One person in three trips is one person.
  const totalWatchers = paused ? 0 : new Set(groups.flatMap((g) => g.watchers.map((w) => w.userId))).size;
  const unread = !paused && groups.some((g) => g.error);

  return (
    <SettingsScreen
      title="Who can see me?"
      onBack={() => returnToPreviousScreen('/profile/edit/location')}
      onScroll={navBarScrollHandler}
    >
      {loading ? (
        <View style={s.loading}><ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" /></View>
      ) : loadError ? (
        <SettingsState>
          <ErrorState message="Failed to load. Check your connection." onRetry={() => { void load(); }} />
        </SettingsState>
      ) : globalOff ? (
        <SettingsState>
          <EmptyState
            icon={Users}
            title="Find Your Circle is off"
            description="No one can see you right now. Turn on Find Your Circle in settings to start sharing."
            primaryAction={{ label: 'Open Circle settings', onPress: () => router.push('/profile/edit/location' as any) }}
          />
        </SettingsState>
      ) : (
        <>
          {paused ? (
            <SettingsNote tone="on" icon={PauseCircle}>
              All sharing paused. No co-traveler can see you right now.
            </SettingsNote>
          ) : null}
          {groups.length === 0 ? paused ? null : (
            <SettingsState>
              <EmptyState
                icon={Users}
                title="No one can see you right now"
                description="You're not actively sharing in any trip or event circle, or no co-travelers have Circle enabled."
              />
            </SettingsState>
          ) : (
            <>
              {/* The answer to the question in the title, so it is the largest line after it. */}
              {paused ? null : (
                <Text style={s.summary}>
                  {unread
                    ? 'We could not check everyone who can see your status.'
                    : totalWatchers === 0
                    ? 'No co-travelers can see your status right now.'
                    : totalWatchers === 1
                    ? '1 co-traveler can currently see your status.'
                    : `${totalWatchers} co-travelers can currently see your status.`}
                </Text>
              )}

              {groups.map((group) => (
                <View key={`${group.contextType}:${group.contextId}`} style={s.group}>
                  <View style={s.groupHeader}>
                    <View style={s.groupWords}>
                      <Text accessibilityRole="header" style={s.groupLabel}>{group.label}</Text>
                      <Text style={s.groupType}>
                        {group.contextType === 'trip' ? 'Trip' : 'Event'}
                      </Text>
                    </View>
                    <SettingsButton
                      small
                      icon={X}
                      label="Turn off"
                      onPress={() => handleTurnOff(group)}
                      disabled={group.turningOff}
                      accessibilityLabel={`Turn off sharing for ${group.label}`}
                    />
                  </View>

                  <View style={s.panel}>
                    {paused ? (
                      <Text style={s.groupEmpty}>
                        No co-traveler can see you in this {group.contextType} while sharing is paused.
                      </Text>
                    ) : group.error ? (
                      <PanelMessage onRetry={() => { void load(true); }}>
                        Could not check who can see you in this {group.contextType}.
                      </PanelMessage>
                    ) : group.watchers.length === 0 ? (
                      <Text style={s.groupEmpty}>
                        No co-travelers can see you in this {group.contextType} yet.
                      </Text>
                    ) : group.watchers.map((w, i) => (
                      <React.Fragment key={w.userId}>
                        {i > 0 ? <SettingsDivider /> : null}
                        <WatcherRow watcher={w} />
                      </React.Fragment>
                    ))}
                  </View>
                </View>
              ))}
            </>
          )}

          {/* Bottom actions */}
          <View style={s.bottomActions}>
            {/* Already paused: it is resumed in the Circle settings, below. */}
            {paused ? null : (
              <SettingsButton
                tone="main"
                icon={PauseCircle}
                label={pausingAll ? 'Pausing…' : 'Pause all sharing'}
                onPress={handlePauseAll}
                disabled={pausingAll}
                busy={pausingAll}
                accessibilityLabel={pausingAll ? 'Pausing sharing…' : 'Pause all sharing'}
              />
            )}
            <SettingsButton
              icon={Settings}
              label="Circle settings"
              onPress={() => router.push('/profile/edit/location' as any)}
              accessibilityLabel="Open Circle settings"
            />
          </View>
        </>
      )}
    </SettingsScreen>
  );
}

const s = StyleSheet.create({
  loading: { paddingVertical: 80, alignItems: 'center' },
  pressed: { opacity: 0.6 },

  summary: { ...voice.card, color: brand.ink },

  group: { gap: space.md },
  groupHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  groupWords: { flexGrow: 1, flexShrink: 1, flexBasis: 160 },
  groupLabel: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink },
  groupType: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  panel: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
  groupEmpty: { fontSize: 15, lineHeight: 21, color: brand.secondary, padding: space.lg },

  watcherRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  watcherName: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  watcherHandle: { fontSize: 14, lineHeight: 19, color: brand.secondary },

  bottomActions: { gap: space.md },
});
