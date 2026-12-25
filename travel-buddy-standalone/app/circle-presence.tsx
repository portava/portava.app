/**
 * circle-presence.tsx — Find Your Circle: Trip & Event Circle screen.
 *
 * Route params:
 *   contextType   'trip' | 'event'
 *   contextId     UUID of the trip or event
 *   contextLabel  display name (trip destination / event title)
 *   contextEndDate? ISO date string — if in the past, show "ended" state
 *   isHost?       'true' if viewer is the host (shows "Update meeting point" action)
 */
import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  ActivityIndicator,
  Pressable,
  RefreshControl,
} from 'react-native';
import { showAlert } from '../src/lib/showAlert.ts';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Settings, Radio, Users, Pause, WifiOff, AlertCircle, MapPin } from 'lucide-react-native';

import { AppHeader } from '../src/components/ui/AppHeader';
import { SafeReturnSetupSheet } from '../src/components/safeReturn/SafeReturnSetupSheet';
import { SafeReturnCheckingSign } from '../src/components/safeReturn/SafeReturnCheckingSign';
import { useSafeReturnSetup } from '../src/components/safeReturn/useSafeReturnSetup';
import { CircleMemberRow } from '../src/components/circle/CircleMemberRow';
import { CheckInActions } from '../src/components/circle/CheckInActions';
import { HostAlertFailure, useHostAlert, type HostAlert } from '../src/components/circle/hostAlert';
import { MeetingPointCard } from '../src/components/circle/MeetingPointCard';
import {
  CircleMapSection,
  type MapMember,
  type MapMeetingPoint,
} from '../src/components/circle/CircleMapSection';

import * as Location from 'expo-location';

import {
  getCircleSettings,
  getCircleContextSettings,
  getCircleMembers,
  getMyPresence,
  getMeetingPoint,
  type CircleMember,
  type MeetingPoint,
} from '../src/services/circle';

import { useSession } from '../src/context/SessionContext';
import { color, radius, type as t } from '../src/theme/tokens';
import { usePlainBottomInset } from '../src/hooks/useBottomInset'; import { formatDate, tr } from '../src/i18n/index.ts';

type ScreenState =
  | 'loading'
  | 'error'
  | 'feature_disabled'
  | 'not_member' | 'not_open'
  | 'sharing_off'
  | 'ended'
  | 'ok';

/**
 * Holds Safe Return and the host alert apart from the screen's states: a result of the
 * alert can arrive, and ask for Safe Return, after the screen changed state, was covered or was left.
 */
export default function CirclePresenceScreen() {
  const bottomInset = usePlainBottomInset();
  const { open, sign, isTelling, sheet } = useSafeReturnSetup();
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => { focused.current = false; };
    }, []),
  );
  const setupOpen = useRef(false);
  const openSafeReturn = useCallback(() => {
    // A dialog over the form asks for it as well: a new check would close it and lose what was entered.
    if (focused.current) { if (!setupOpen.current) open(); }
    else router.push({ pathname: '/safety-history' as any, params: { setup: '1' } });
  }, [open]);
  // The setup form covers the screen, and so it soon will while a check is on its way. So does its dialog about a timer.
  useLayoutEffect(() => { setupOpen.current = sheet.visible; }, [sheet.visible]);
  const hostAlert = useHostAlert(useCallback(() => !focused.current || setupOpen.current || isTelling(), [isTelling]));
  return (
    <View style={g.screen}>
      <View style={g.screen}>
        <CirclePresence onNeedHelp={openSafeReturn} hostAlert={hostAlert} />
        <SafeReturnCheckingSign text={sign} bottom={bottomInset} />
      </View>
      <HostAlertFailure hostAlert={hostAlert} onSafeReturn={openSafeReturn} bottomInset={bottomInset} />
      <SafeReturnSetupSheet {...sheet} />
    </View>
  );
}

function CirclePresence({ onNeedHelp, hostAlert }: { onNeedHelp: () => void; hostAlert: HostAlert }) {
  const bottomInset = usePlainBottomInset();
  const { userId } = useSession();
  const params = useLocalSearchParams<{
    contextType?: string;
    contextId?: string;
    contextLabel?: string;
    contextEndDate?: string;
    isHost?: string;
  }>();

  const contextType = params.contextType === 'event' ? ('event' as const) : ('trip' as const);
  const contextId = params.contextId ?? '';
  const contextLabel = params.contextLabel ?? (contextType === 'trip' ? tr('circle.tripCircle') : tr('circle.eventCircle'));
  const contextEndDate = params.contextEndDate ?? null;
  const isHostParam = params.isHost === 'true';

  const [screenState, setScreenState] = useState<ScreenState>('loading');
  const [members, setMembers] = useState<CircleMember[]>([]);
  const [viewerPresence, setViewerPresence] = useState<CircleMember | null>(null);
  const [meetingPoint, setMeetingPoint] = useState<MeetingPoint | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [globalPaused, setGlobalPaused] = useState(false);
  const [contextPaused, setContextPaused] = useState(false);
  const [locationPermBanner, setLocationPermBanner] = useState(false);

  const loadingRef = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (!contextId || loadingRef.current) return;
      loadingRef.current = true;
      if (!silent) setScreenState('loading');

      if (contextEndDate) {
        const end = new Date(contextEndDate);
        if (!Number.isNaN(end.getTime()) && end < new Date()) {
          setScreenState('ended');
          loadingRef.current = false;
          return;
        }
      }

      try {
        const [settingsRes, ctxSettingsRes, membersRes, myPresenceRes, mpRes, locPerm] =
          await Promise.all([
            getCircleSettings(),
            getCircleContextSettings(contextType, contextId),
            getCircleMembers(contextType, contextId, { limit: 100 }),
            getMyPresence(contextType, contextId),
            getMeetingPoint(contextType, contextId),
            Location.getForegroundPermissionsAsync().catch(() => ({ status: 'granted' as const })),
          ]);

        // Only the server's own word: a busy server (503) is an error with "Try again".
        if (!membersRes.ok && membersRes.error === 'feature_disabled') {
          setScreenState('feature_disabled');
          loadingRef.current = false;
          return;
        }

        if (!membersRes.ok && membersRes.status === 403) {
          setScreenState(myPresenceRes.ok ? 'not_open' : myPresenceRes.status === 403 ? 'not_member' : 'error'); // their own row answers whoever is on the trip or going to the event, also when its circle is closed to them; unread it says neither
          loadingRef.current = false;
          return;
        }

        if (!membersRes.ok) {
          if (!silent) setScreenState('error');
          loadingRef.current = false;
          return;
        }

        if (settingsRes.ok && !settingsRes.data.globalEnabled) {
          setScreenState('sharing_off');
          loadingRef.current = false;
          return;
        }

        const isPaused = settingsRes.ok ? settingsRes.data.isPaused : false;
        const isCtxPaused = ctxSettingsRes.ok ? ctxSettingsRes.data.paused : false;

        setGlobalPaused(isPaused);
        setContextPaused(isCtxPaused);
        setMembers(membersRes.data.members ?? []);
        setViewerPresence(myPresenceRes.ok ? myPresenceRes.data : null);
        setMeetingPoint(mpRes.ok ? (mpRes.data.meetingPoint ?? null) : null);

        // Show banner when OS location permission is not granted
        setLocationPermBanner(locPerm.status !== 'granted');

        setScreenState('ok');
      } catch {
        if (!silent) setScreenState('error');
      } finally {
        loadingRef.current = false;
      }
    },
    [contextType, contextId, contextEndDate],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
    }, [load]),
  );

  async function handleRefresh() {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }

  function handleCheckInComplete() {
    void load(true);
  }

  function handleMeetingPointUpdate(mp: MeetingPoint) {
    setMeetingPoint(mp);
  }

  function goToSettings() {
    // The sharing_off state is gated on the GLOBAL Find Your Circle toggle
    // being disabled. Only in that case does the user need /profile/edit/location
    // to turn the global switch on. All other actions — paused banners ("Resume"),
    // the "Who's sharing" settings icon, and the "Settings" link — operate at the
    // context level (per-trip or per-event overrides) and belong in
    // /circle-context-settings, which requires contextType + contextId + contextLabel
    // as route params to load the correct per-context settings.
    //
    // Guarded: a bad/missing contextId (e.g. a Circles-tab thread whose id is a
    // circleOwnerId rather than a trip/event id) must never hard-crash the app —
    // surface a recoverable alert instead of letting router.push throw.
    try {
      if (screenState === 'sharing_off') {
        router.push('/profile/edit/location' as any);
      } else if (!contextId) {
        showAlert(tr('circle.unavailable'), tr('circle.thisCirclesSettingsCantOpenedRightNow'));
      } else {
        router.push({
          pathname: '/circle-context-settings' as any,
          params: { contextType, contextId, contextLabel },
        });
      }
    } catch (err) {
      console.error('[circle-presence] goToSettings navigation failed', err);
      showAlert(tr('common.somethingWentWrong'), tr('circle.couldNotOpenSettingsPleaseTryAgain'));
    }
  }

  // ── State screens ────────────────────────────────────────────────────────────

  if (screenState === 'loading') {
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <ActivityIndicator size="large" color={color.signal} />
        </View>
      </View>
    );
  }

  if (screenState === 'error') {
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <AlertCircle size={40} color={color.faint} />
          <Text style={g.stateTitle}>{tr('circle.couldntLoadCircle')}</Text>
          <Text style={g.stateBody}>{tr('common.checkConnectionTryAgain')}</Text>
          <Pressable style={g.actionBtn} onPress={() => load()}>
            <Text style={g.actionText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (screenState === 'feature_disabled') {
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <Radio size={40} color={color.faint} />
          <Text style={g.stateTitle}>{tr('circle.findYourCircleDisabled')}</Text>
          <Text style={g.stateBody}>
            {tr('circle.thisFeatureIsntAvailableYetCheckBack')}
          </Text>
        </View>
      </View>
    );
  }

  if (screenState === 'not_member') {
    const msg =
      contextType === 'trip'
        ? tr('circle.youNotTrip')
        : tr('circle.yourRsvpMustConfirmedViewEventCircle');
    const body =
      contextType === 'trip'
        ? tr('circle.youNeedAcceptedTripMemberSeeWhos')
        : tr('circle.acceptInvitationRsvpGoingJoinEventCircle');
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <Users size={40} color={color.faint} />
          <Text style={g.stateTitle}>{msg}</Text>
          <Text style={g.stateBody}>{body}</Text>
        </View>
      </View>
    );
  }
  if (screenState === 'not_open') return <NotOpen title={contextLabel} onSafeReturn={onNeedHelp} goToSettings={goToSettings} />;
  if (screenState === 'ended') {
    const msg =
      contextType === 'trip' ? tr('circle.thisTripHasEnded') : tr('circle.thisEventHasEnded');
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <Radio size={40} color={color.faint} />
          <Text style={g.stateTitle}>{msg}</Text>
          <Text style={g.stateBody}>{tr('circle.circleSharingNoLongerActive')}</Text>
        </View>
      </View>
    );
  }

  if (screenState === 'sharing_off') {
    return (
      <View style={g.screen}>
        <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
        <View style={g.center}>
          <WifiOff size={40} color={color.faint} />
          <Text style={g.stateTitle}>{tr('circle.findCircleOff')}</Text>
          <Text style={g.stateBody}>
            {tr('circle.turnCircleSharingSettingsSeeWhosAround')}
          </Text>
          <Pressable style={g.actionBtn} onPress={goToSettings}>
            <Text style={g.actionText}>{tr('common.openSettings2')}</Text>
          </Pressable>{/* the server takes a call for help whatever the sharing is set to, and sends no place with it */}<CheckInActions helpOnly contextType={contextType} contextId={contextId} onNeedHelp={onNeedHelp} isHost={isHostParam} onHostAlerted={() => { void load(true); }} hostAlert={hostAlert} />
        </View>
      </View>
    );
  }

  // ── Main screen ──────────────────────────────────────────────────────────────

  // Viewer's own presence comes from a dedicated endpoint (self is excluded from /members)
  const viewerMember = viewerPresence;
  const otherMembers = members;
  const meetingPointLabel =
    meetingPoint?.venueLabel ?? meetingPoint?.approximateLabel ?? null;

  // Derive map pins from members/meeting-point that have coordinates.
  // V1: publicLat/publicLng are always null (no DB columns yet), so mapMembers
  // stays empty and the map banner renders. V2 will populate coordinates.
  const mapMembers: MapMember[] = members
    .filter((m): m is typeof m & { publicLat: number; publicLng: number } =>
      m.publicLat !== null && m.publicLng !== null,
    )
    .map((m) => ({
      userId: m.userId,
      lat: m.publicLat,
      lng: m.publicLng,
      isStale: m.isStale,
    }));

  const mapMeetingPoint: MapMeetingPoint | null =
    meetingPoint?.lat !== null && meetingPoint?.lng !== null && meetingPoint !== null
      ? {
          lat: meetingPoint.lat!,
          lng: meetingPoint.lng!,
          label:
            meetingPoint.venueLabel ?? meetingPoint.approximateLabel ?? tr('circle.meetingPoint'),
        }
      : null;

  // Event timing: show end time if known
  const eventEndDisplay =
    contextType === 'event' && contextEndDate
      ? (() => {
          const d = new Date(contextEndDate);
          if (Number.isNaN(d.getTime())) return null;
          return formatDate(d, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
        })()
      : null;

  const listHeader = (
    <View style={g.headerArea}>
      <AppHeader variant="detail" title={contextLabel} onBack={() => router.back()} />
      {globalPaused && (
        <View style={g.pauseBanner}>
          <Pause size={14} color={color.mute} />
          <Text style={g.pauseText}>
            {tr('circle.sharingPausedOthersCantSeeStatus')}
          </Text>
          <Pressable onPress={goToSettings}>
            <Text style={g.pauseLink}>{tr('circle.resume')}</Text>
          </Pressable>
        </View>
      )}
      {contextPaused && !globalPaused && (
        <View style={g.pauseBanner}>
          <Pause size={14} color={color.mute} />
          <Text style={g.pauseText}>
            {contextType === 'trip' ? tr('circle.sharingPausedForTrip') : tr('circle.sharingPausedForEvent')}
          </Text>
          <Pressable onPress={goToSettings}>
            <Text style={g.pauseLink}>{tr('circle.resume')}</Text>
          </Pressable>
        </View>
      )}

      {locationPermBanner && (
        <View style={g.locBanner}>
          <MapPin size={14} color={color.mute} />
          <Text style={g.locBannerText}>
            {tr('circle.locationPermissionOffShowingStatusOnly')}
          </Text>
        </View>
      )}

      {(meetingPoint || isHostParam) && (
        <MeetingPointCard
          meetingPoint={meetingPoint}
          contextType={contextType}
          contextId={contextId}
          onUpdate={handleMeetingPointUpdate}
          showUpdateAction={isHostParam}
        />
      )}

      {eventEndDisplay && (
        <View style={g.eventTimingRow}>
          <MapPin size={13} color={color.mute} />
          <Text style={g.eventTimingText}>{tr('circle.eventEnds', { eventEndDisplay })}</Text>
        </View>
      )}

      {!locationPermBanner && (
        <CircleMapSection
          members={mapMembers}
          meetingPoint={mapMeetingPoint}
          meetingPointLabel={meetingPointLabel}
        />
      )}

      <View style={g.viewerSection}>
        {viewerMember ? (
          <CircleMemberRow member={viewerMember} isViewerRow />
        ) : (
          <View style={g.notSharingRow}>
            <Radio size={16} color={color.mute} />
            <Text style={g.notSharingText}>{tr('circle.youArentSharingYet')}</Text>
            <Pressable onPress={goToSettings}>
              <Text style={g.pauseLink}>{tr('common.settings')}</Text>
            </Pressable>
          </View>
        )}
        <CheckInActions
          contextType={contextType}
          contextId={contextId}
          disabled={globalPaused || contextPaused}
          onCheckInComplete={handleCheckInComplete}
          onNeedHelp={onNeedHelp}
          isHost={isHostParam}
          onHostAlerted={() => { void load(true); }}
          hostAlert={hostAlert}
        />
      </View>

      <View style={g.sectionHeader}>
        <Text style={g.sectionTitle}>{tr('circle.whosSharing')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.settings')} onPress={goToSettings} hitSlop={8}>
          <Settings size={16} color={color.mute} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <View style={g.screen}>
      <FlatList keyboardShouldPersistTaps="handled"
        data={otherMembers}
        keyExtractor={(m) => m.userId}
        renderItem={({ item }) => <CircleMemberRow member={item} />}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          <View style={g.emptySection}>
            <Users size={32} color={color.faint} />
            <Text style={g.emptyTitle}>{tr('circle.noOneSharingRightNow')}</Text>
            <Text style={g.emptyBody}>
              {tr('circle.circleMembersWhoHaveSharingWillAppear')}
            </Text>
          </View>
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
        }
        contentContainerStyle={{ paddingBottom: bottomInset }}
        ItemSeparatorComponent={() => <View style={g.separator} />}
      />
    </View>
  );
}

const g = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32 },
  stateTitle: { ...t.title, fontSize: 18, color: color.ink, textAlign: 'center' },
  stateBody: { ...t.body, color: color.mute, textAlign: 'center', maxWidth: 280 },
  actionBtn: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: color.signal,
    borderRadius: radius.md,
  },
  actionText: { ...t.body, color: '#fff', fontWeight: '600' },
  headerArea: { gap: 12, paddingTop: 12, paddingBottom: 4 },

  pauseBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: color.haze,
    marginHorizontal: 16,
    borderRadius: radius.md,
    padding: 10,
  },
  pauseText: { ...t.small, color: color.mute, flex: 1 },
  pauseLink: { ...t.small, color: color.signal, fontWeight: '600' },

  locBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFF8E1',
    marginHorizontal: 16,
    borderRadius: radius.md,
    padding: 10,
  },
  locBannerText: { ...t.small, color: '#F57F17', flex: 1 },

  viewerSection: {
    gap: 0,
    borderTopWidth: 1,
    borderTopColor: color.haze,
    paddingTop: 8,
    marginTop: 4,
  },

  notSharingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: color.haze,
    marginHorizontal: 16,
    borderRadius: radius.md,
    marginBottom: 8,
  },
  notSharingText: { ...t.small, color: color.mute, flex: 1 },

  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: color.haze,
    marginTop: 4,
  },
  sectionTitle: {
    ...t.small,
    color: color.mute,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },

  emptySection: {
    alignItems: 'center',
    paddingVertical: 40,
    paddingHorizontal: 32,
    gap: 10,
  },
  emptyTitle: { ...t.body, fontWeight: '600', color: color.ink, textAlign: 'center' },
  emptyBody: { ...t.small, color: color.mute, textAlign: 'center', maxWidth: 260 },

  eventTimingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
  eventTimingText: { ...t.small, color: color.mute },

  listContent: { paddingBottom: 40 },
  separator: { height: 1, backgroundColor: color.haze, marginHorizontal: 16 },
});

/** For somebody who is on the trip or going to the event while its circle is closed to them. */
function NotOpen({ title, onSafeReturn, goToSettings }: {
  title: string; onSafeReturn: () => void; goToSettings: () => void;
}) {
  return (
    <View style={g.screen}>
      <AppHeader variant="detail" title={title} onBack={() => router.back()} />
      <View style={g.center}>
        <Users size={40} color={color.faint} />
        <Text style={g.stateTitle}>{tr('circle.thisCircleIsntOpen')}</Text>
        <Text style={g.stateBody}>{tr('circle.youCanStillSetUpSafeReturn')}</Text>
        <Pressable style={g.actionBtn} accessibilityRole="button" onPress={onSafeReturn}>
          <Text style={g.actionText}>{tr('circle.safeReturn')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={goToSettings} hitSlop={8}>
          <Text style={g.pauseLink}>{tr('circle.sharingSettings')}</Text>
        </Pressable>
      </View>
    </View>
  );
}
