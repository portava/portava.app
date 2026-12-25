/**
 * Active Route Screen — app/route/[id].tsx
 *
 * Full-screen route view:
 *  - RouteMinimapView at top (tapping expand opens full-screen RouteFullMapModal)
 *  - Scrollable leg cards (from → to, estimated walk time, distance, mode chip)
 *  - Checkpoint status pills per stop
 *  - "Start route" / "Arrived" / "Skip stop" / "End session" action bar
 *  - Compass explanation (collapsible "Why this order?" card)
 *  - Safe Return integration (pre-fill return time)
 *  - Final-stop distance-to-end-location warning (> 1.5 km)
 *  - GPS auto-checkpoint driven by useActiveLocation coords (reactive, no poll loop)
 *  - Manual fallback if GPS is denied
 *  - Group member progress (trip-linked routes)
 */
import React, { useState, useCallback, useEffect } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet,
  ActivityIndicator, Alert, Linking,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import {
  Route, CheckCircle, StopCircle, ChevronDown, ChevronUp,
  MapPin, Shield, Compass, Maximize2, Users, AlertTriangle,
} from 'lucide-react-native'; import { SkipForward } from '../../src/components/icons/directional';
import { color, space, radius, type as t, avatar, icon } from '../../src/theme/tokens';
import { useSession } from '../../src/context/SessionContext';
import { joinRoutePlan, leaveRoutePlan, requestRoundTripFare, acceptRoutePlan, completeRoutePlan } from '../../src/services/routePlan'; import { forThisAccount } from '../../src/services/forThisAccount.ts';
import { postCompassAsk, type CompassQuickAction } from '../../src/services/compass';
import { useRoutePlan } from '../../src/hooks/useRoutePlan'; import { useAutoArrival } from '../../src/hooks/useAutoArrival.ts'; import { useAccountKey } from '../../src/hooks/useAccountKey';
import { RouteMinimapView } from '../../src/components/RouteMinimapView';
import { RouteFullMapModal } from '../../src/components/RouteFullMapModal';
import { SafeReturnSetupSheet } from '../../src/components/safeReturn/SafeReturnSetupSheet';
import { useSafeReturnSetup } from '../../src/components/safeReturn/useSafeReturnSetup';
import { useLocationContext } from '../../src/context/LocationContext';
import type { RouteStop, RouteLeg } from '../../src/services/routePlan';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useStickyBarInset } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { formatDistance as distanceText, formatHoursMinutes, formatSpan, tr, withoutMarks } from '../../src/i18n/index.ts'; import { trx } from '../../src/i18n/rich.ts'; import { shownName } from '../../src/lib/location/shownPlace.ts'; import { letterOf } from '../../src/lib/signNames.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const FINAL_STOP_WARN_THRESHOLD = 1_500; // metres

/**
 * Static fallback chips shown until the Compass pipeline responds.
 * Matches CompassAskRecommendation['nextActions'] shape so the same
 * renderer handles both Compass-driven and fallback chips.
 */
const STATIC_COMPASS_FALLBACK: Array<{ label: string; kind: string }> = [
  { label: tr('itinerary.skipStop'),           kind: 'skip'      },
  { label: tr('itinerary.longLegRideshare'), kind: 'rideshare' },
  { label: tr('itinerary.aboutStopOrder'),     kind: 'reorder'   },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

const MODE_LABEL: Record<string, string> = {
  walk:      tr('itinerary.modeWalk'),
  rideshare: tr('itinerary.modeRideshare'),
  transit:   tr('itinerary.modeTransit'),
  bike:      tr('itinerary.modeBike'),
  drive:     tr('itinerary.modeDrive'),
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `~${formatSpan(m, 'minute', 'short')}`;
  const h   = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `~${formatHoursMinutes(h, rem)}` : `~${formatSpan(h, 'hour')}`;
}

function formatDistance(meters: number): string {
  if (meters < 1000) return distanceText(meters, 'm');
  return distanceText((meters / 1000).toFixed(1), 'km');
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R     = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat  = toRad(lat2 - lat1);
  const dLng  = toRad(lng2 - lng1);
  const a     =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ── Component ─────────────────────────────────────────────────────────────────

function ActiveRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router  = useRouter();
  const {
    plan: fullPlan, loading, error, refreshFailed,
    markArrived, skipStop,
    completedCount, totalCount, progressFraction, nextStop,
    memberProgress, refreshMembers,
  } = useRoutePlan({ planId: id ?? null });

  // Arrived / skip: a failed save used to be an unhandled rejection, so the
  // stop just stayed as it was with no word why.
  const setStopStatus = useCallback(async (stopId: string, status: 'arrived' | 'skipped') => {
    try {
      if (status === 'arrived') await markArrived(stopId);
      else await skipStop(stopId);
    } catch (e) {
      Alert.alert(
        status === 'arrived' ? tr('itinerary.couldNotMarkArrived') : tr('itinerary.couldNotSkipStop'),
        errorCopy(e, tr('common.pleaseTryAgain')),
      );
    }
  }, [markArrived, skipStop]);

  const { userId: currentUserId } = useSession();
  const navBarScrollHandler = useNavBarScrollHandler();
  const { inset: barInset, onBarLayout } = useStickyBarInset();

  const { locationState, requestLocation, resolvedLocation } = useLocationContext();
  const [compassExpanded, setCompassExpanded]   = useState(false);
  // The setup form is scoped to the reviewed plan end. Recalculating from
  // Date.now() while checking for an open timer would discard the review.
  const [safeReturnOpenedAt, setSafeReturnOpenedAt] = useState<number | null>(null);
  const { open: openSafeReturn, checking: safeReturnChecking, sheet: safeReturnSheet } = useSafeReturnSetup();
  const [routeStarted, setRouteStarted]         = useState(false);
  const [fullMapVisible, setFullMapVisible]     = useState(false);
  const [membersExpanded, setMembersExpanded]   = useState(false);
  const [membershipLoading, setMembershipLoading] = useState(false);
  const [compassActions, setCompassActions]     = useState<Array<{ label: string; kind: string }> | null>(null);

  const userLat = resolvedLocation.coords?.lat ?? null;
  const userLng = resolvedLocation.coords?.lng ?? null;

  // Background geofence + foreground fallback checkpoint monitor.
  // Fires CHECKPOINT_ARRIVAL_TASK on enter, drains queue on foreground resume.
  // Flatten structuredLocation → lat/lng to satisfy CheckpointStopInput.
  const checkpointStops = React.useMemo(
    () =>
      (fullPlan?.stops ?? [])
        .filter((s) => s.structuredLocation?.lat != null && s.structuredLocation?.lng != null)
        .map((s) => ({
          id:  s.id,
          lat: s.structuredLocation!.lat as number,
          lng: s.structuredLocation!.lng as number,
        })),
    [fullPlan?.stops],
  );

  // Checkpoint proximity — reuses the existing useActiveLocation stream rather
  // than a separate geofence/background monitor.  When the user's GPS coords
  // update and a stop is within 80 m, it is marked once, but not while the person
  // hides their location in Settings (the hook asks right before it marks).
  const { heldBack } = useAutoArrival({
    started: routeStarted, lat: userLat, lng: userLng, stops: checkpointStops, markArrived, distance: haversineMeters,
  });

  // Final-stop distance warning: prefer trip accommodation (hotel/stay) over
  // plain endLocation so the warning reflects where the user is actually sleeping.
  const lastStopDistanceToHome = React.useMemo(() => {
    if (!fullPlan) return null;
    const homeLoc =
      fullPlan.plan.tripAccommodationLocation ??
      fullPlan.plan.endLocation;
    if (homeLoc?.lat == null || homeLoc?.lng == null) return null;
    const lastStop = fullPlan.stops[fullPlan.stops.length - 1];
    if (lastStop?.structuredLocation?.lat == null || lastStop?.structuredLocation?.lng == null) return null;
    return haversineMeters(
      lastStop.structuredLocation.lat, lastStop.structuredLocation.lng,
      homeLoc.lat, homeLoc.lng,
    );
  }, [fullPlan]);

  const showFinalStopWarning = lastStopDistanceToHome != null
    && lastStopDistanceToHome > FINAL_STOP_WARN_THRESHOLD;

  // ── Compass pipeline — fetch route suggestions when plan first loads ──────────
  useEffect(() => {
    if (!fullPlan || fullPlan.stops.length < 2) return;
    const stopTitles = fullPlan.stops.map((s) => s.title).join(', ');
    const city = fullPlan.plan.startLocation?.label ?? '';
    postCompassAsk(
      withoutMarks(tr('itinerary.suggestRouteAdjustmentsTheseStopsOrder', { stopTitles })), // in the person's language: Compass answers in the language of the question
      { city: city || undefined },
    )
      .then((res) => {
        if (res.ok && res.data?.quickActions && res.data.quickActions.length > 0) {
          setCompassActions(res.data.quickActions.map((a: CompassQuickAction) => ({ label: a.label, kind: a.actionType })));
        }
      })
      .catch(() => { /* non-fatal — chips fall back to static */ });
    // Only run once per plan load (plan id stable after fetch)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullPlan?.plan.id]);

  // ── Compass chip action dispatcher ───────────────────────────────────────────
  const handleCompassAction = useCallback((kind: string, label: string) => {
    switch (kind) {
      case 'skip':
        if (nextStop && nextStop.checkpointStatus !== 'arrived') {
          Alert.alert(
            tr('itinerary.skipStop2'),
            tr('itinerary.skip', { title: nextStop.title }),
            [
              { text: tr('common.cancel'), style: 'cancel' },
              { text: tr('common.skip'), style: 'destructive', onPress: () => { void setStopStatus(nextStop.id, 'skipped'); } },
            ],
          );
        }
        break;
      case 'rideshare':
        Alert.alert(tr('itinerary.rideshareTip'), tr('itinerary.oneMoreLegsOver20MinWalk'));
        break;
      case 'reorder':
        Alert.alert(
          tr('itinerary.stopOrder'),
          tr('itinerary.stopsOrderedMinimiseTotalWalkingDistance'),
        );
        break;
      default:
        Alert.alert(tr('itinerary.routeTip'), label);
    }
  }, [nextStop, setStopStatus]);

  // Join/leave for trip members who are not the plan owner
  const handleJoinRoute = useCallback(async () => {
    if (!id) return;
    setMembershipLoading(true);
    try {
      await joinRoutePlan(id);
      // The button reads membership from the member list; re-read it so the
      // button turns into "Leave Route" now, not at the next poll.
      await refreshMembers();
    } catch (e) {
      Alert.alert(tr('itinerary.couldNotJoinRoute'), errorCopy(e, tr('common.pleaseTryAgain')));
    } finally {
      setMembershipLoading(false);
    }
  }, [id, refreshMembers]);

  const handleLeaveRoute = useCallback(async () => {
    if (!id) return;
    Alert.alert(tr('itinerary.leaveRoute'), tr('itinerary.removeYourselfFromRoute'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.leave'),
        style: 'destructive',
        onPress: forThisAccount(async () => {
          setMembershipLoading(true);
          try {
            await leaveRoutePlan(id);
            await refreshMembers();
          } catch (e) {
            Alert.alert(tr('itinerary.couldNotLeaveRoute'), errorCopy(e, tr('common.pleaseTryAgain')));
          } finally {
            setMembershipLoading(false);
          }
        }),
      },
    ]);
  }, [id, refreshMembers]);

  const [startingRoute, setStartingRoute] = useState(false);

  // STARTING A ROUTE IS THE ACCEPTANCE ACT, and acceptance is authoritative only
  // on the server. This used to be `setRouteStarted(true)` and nothing else: the
  // canonical endpoint (POST /api/route-plans/:id/accept) had zero callers, so
  // no plan ever reached status='active' and both Map layers that read only
  // active plans were starved by the missing call.
  //
  // The server mutation is AWAITED and its failure is surfaced. A route must
  // never render as started when the server refused — a client-only "started"
  // is precisely the defect being fixed here.
  const handleStartRoute = useCallback(async () => {
    if (startingRoute) return; // double-tap guard; the endpoint is idempotent anyway
    setStartingRoute(true);
    try {
      await acceptRoutePlan(id);
      if (locationState.permissionStatus !== 'denied') {
        requestLocation().catch(() => {});
      }
      setRouteStarted(true);
    } catch (e) {
      Alert.alert(
        tr('itinerary.couldntStartThisRoute'),
        errorCopy(e, tr('common.pleaseTryAgain')),
      );
    } finally {
      setStartingRoute(false);
    }
  }, [id, startingRoute, locationState.permissionStatus, requestLocation]);

  // ENDING A ROUTE IS TERMINAL, and it must reach the server. routeHopSignal
  // counts only status='active' plans, so a walk that ended without this call
  // kept contributing route-flow intelligence for the whole freshness window
  // after the traveller went home.
  //
  // Navigating back is deliberately NOT gated on the mutation: the traveller has
  // finished, and trapping them on the screen because a request failed would be
  // worse than a retry. The failure is surfaced instead, and the endpoint is
  // idempotent so retrying is safe.
  const handleEndSession = useCallback(() => {
    Alert.alert(
      tr('itinerary.endRoute'),
      tr('itinerary.thisWillCloseActiveSession'),
      [
        { text: tr('itinerary.keepGoing'), style: 'cancel' },
        {
          text: tr('itinerary.endRoute2'),
          style: 'destructive',
          onPress: () => {
            completeRoutePlan(id)
              .catch((e) => {
                Alert.alert(
                  tr('itinerary.couldntEndThisRoute'),
                  errorCopy(e, tr('itinerary.itMayStillShowActive')),
                );
              })
              .finally(() => router.back());
          },
        },
      ],
    );
  }, [id, router]);

  const estimatedReturnMinutes = fullPlan
    ? Math.ceil((fullPlan.legs?.reduce((sum, l) => sum + l.durationSeconds, 0) ?? 0) / 60) + 15
    : 30;

  if (loading) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: tr('itinerary.route'), headerShown: true }} />
        <ActivityIndicator size="large" color={color.deep} />
        <Text style={styles.loadingText}>{tr('itinerary.loadingRoute')}</Text>
      </View>
    );
  }

  if (!fullPlan) {
    return (
      <View style={styles.centered}>
        <Stack.Screen options={{ title: tr('itinerary.route'), headerShown: true }} />
        <Text style={styles.errorText}>{error ?? tr('itinerary.routeNotFound')}</Text>
        <Pressable onPress={() => router.back()} style={styles.backBtn}>
          <Text style={styles.backBtnText}>{tr('common.goBack')}</Text>
        </Pressable>
      </View>
    );
  }

  const { plan, stops, legs } = fullPlan;
  const legByFromStop = new Map(legs.map((l) => [l.fromStopId, l]));

  return (
    <>
      <Stack.Screen options={{ title: shownName(plan.title), headerShown: true }} />

      <View style={styles.root}>
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: barInset }]} showsVerticalScrollIndicator={false} onScroll={navBarScrollHandler} scrollEventThrottle={16}>
          {/* Mini-map — expand opens full-screen modal */}
          <View style={styles.mapWrapper}>
            <RouteMinimapView
              routePlan={fullPlan}
              userLat={userLat}
              userLng={userLng}
              // A Safe Return check on its way would open its form over the map, where iOS loses it.
              onExpand={() => { safeReturnSheet.onClose(); setFullMapVisible(true); }}
              height={220}
            />
          </View>

          {/* Progress bar */}
          <View style={styles.progressRow}>
            <View style={styles.progressBg}>
              <View style={[styles.progressFill, { width: `${progressFraction * 100}%` }]} />
            </View>
            <Text style={styles.progressLabel}>{tr('itinerary.stops3', { completedCount, totalCount })}</Text>
          </View>{refreshFailed && <Text style={styles.refreshFailed} accessibilityLiveRegion="polite">{tr('itinerary.couldNotRefreshLastVersionLoaded')}</Text>}

          {/* Approximation notice */}
          <View style={styles.approxBanner}>
            <Text style={styles.approxText}>
              {tr('itinerary.distancesTimesApproximateStraightLine')}
            </Text>
          </View>

          {/* Final-stop distance-to-end warning */}
          {showFinalStopWarning && (
            <View style={styles.finalStopWarning}>
              <AlertTriangle size={13} color="#C62828" />
              <Text style={styles.finalStopWarningText}>
                {trx('itinerary.yourLastStopFromAccommodationConsider', { distance: <Text style={{ fontWeight: '700' }}>{formatDistance(Math.round(lastStopDistanceToHome!))}</Text> })

}
              </Text>
            </View>
          )}

          {/* GPS status when route is active */}
          {routeStarted && locationState.permissionStatus === 'denied' && (
            <View style={styles.gpsWarning}>
              <Text style={styles.gpsWarningText}>
                {tr('itinerary.gpsOffMarkStopsManuallyUsingArrived')}
              </Text>
            </View>
          )}

          {/* Compass explanation + actionable chips */}
          {plan.compassExplanation ? (
            <View style={styles.compassCard}>
              <Pressable style={styles.compassHeader} onPress={() => setCompassExpanded((v) => !v)}>
                <Compass size={15} color={color.deep} />
                <Text style={styles.compassTitle}>{tr('itinerary.whyThisOrder')}</Text>
                {compassExpanded ? <ChevronUp size={14} color={color.mute} /> : <ChevronDown size={14} color={color.mute} />}
              </Pressable>
              {compassExpanded ? (
                <Text style={styles.compassBody}>{plan.compassExplanation}</Text>
              ) : null}
              {/* Actionable Compass chips — driven by Compass pipeline response */}
              <View style={styles.compassChips}>
                {(compassActions ?? STATIC_COMPASS_FALLBACK).map((action) => (
                  <Pressable
                    key={action.kind + action.label}
                    style={styles.compassChip}
                    onPress={() => handleCompassAction(action.kind, action.label)}
                  >
                    <Text style={styles.compassChipText}>{action.label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* Group member progress (trip-linked) */}
          {/* Show group card whenever the plan is trip-linked, even with 0 members,
              so the Join button is always visible to trip members on a fresh route. */}
          {plan.tripId != null && memberProgress != null && (() => {
            const selfMember = memberProgress.members.find((m) => m.userId === currentUserId);
            const isOwner    = selfMember?.isOwner ?? false;
            const isJoined   = selfMember != null;
            return (
              <View style={styles.membersCard}>
                <Pressable style={styles.membersHeader} onPress={() => setMembersExpanded((v) => !v)}>
                  <Users size={14} color={color.deep} />
                  <Text style={styles.membersTitle}>
                    {memberProgress.members.length > 0
                      ? tr('itinerary.tripMembers', { count: memberProgress.members.length })
                      : tr('itinerary.tripRoute')}
                  </Text>
                  {membersExpanded ? <ChevronUp size={13} color={color.mute} /> : <ChevronDown size={13} color={color.mute} />}
                </Pressable>
                {membersExpanded && (
                  <View style={styles.membersList}>
                    {memberProgress.members.map((m) => (
                      <View key={m.userId} style={styles.memberRow}>
                        <View style={styles.memberAvatar}>
                          <Text style={styles.memberAvatarText}>
                            {letterOf(m.displayName ?? 'T')}
                          </Text>
                        </View>
                        <Text style={styles.memberName} numberOfLines={1}>{m.displayName}</Text>
                        {m.isOwner && <View style={styles.ownerBadge}><Text style={styles.ownerBadgeText}>{tr('itinerary.owner')}</Text></View>}
                      </View>
                    ))}
                    <Text style={styles.memberProgressNote}>
                      {tr('itinerary.checkpointsCompleted', { arrivedCount: memberProgress.arrivedCount, totalStops: memberProgress.totalStops })}
                    </Text>
                  </View>
                )}
                {/* Join / Leave toggle for non-owner trip members */}
                {!isOwner && currentUserId && (
                  <Pressable
                    style={[styles.memberToggleBtn, isJoined && styles.memberToggleBtnLeave]}
                    onPress={isJoined ? handleLeaveRoute : handleJoinRoute}
                    disabled={membershipLoading}
                  >
                    {membershipLoading
                      ? <ActivityIndicator size="small" color={isJoined ? color.signal : color.deep} />
                      : <Text style={[styles.memberToggleBtnText, isJoined && styles.memberToggleBtnTextLeave]}>
                          {isJoined ? tr('itinerary.leaveRoute') : tr('itinerary.joinRoute')}
                        </Text>
                    }
                  </Pressable>
                )}
              </View>
            );
          })()}

          {/* Stop + leg cards */}
          {stops.map((stop: RouteStop, idx: number) => {
            const nextLeg  = legByFromStop.get(stop.id);
            const isNext   = nextStop?.id === stop.id;
            const isDone   = stop.checkpointStatus === 'arrived';
            const isSkipped = stop.checkpointStatus === 'skipped';
            const loc      = stop.structuredLocation;

            return (
              <View key={stop.id}>
                <View style={[
                  styles.stopCard,
                  isNext && styles.stopCardNext,
                  isDone && styles.stopCardDone,
                ]}>
                  <View style={styles.stopCardLeft}>
                    <View style={[
                      styles.stopBadge,
                      isDone && styles.stopBadgeDone,
                      isSkipped && styles.stopBadgeSkipped,
                      isNext && styles.stopBadgeNext,
                    ]}>
                      {isDone ? (
                        <CheckCircle size={14} color="#fff" />
                      ) : (
                        <Text style={styles.stopBadgeText}>{idx + 1}</Text>
                      )}
                    </View>
                  </View>
                  <View style={styles.stopCardBody}>
                    <Text style={[styles.stopTitle, isDone && styles.stopTitleDone]}>{shownName(stop.title)}</Text>
                    {isSkipped ? <Text style={styles.skippedLabel}>{tr('itinerary.skipped')}</Text> : null}
                    {heldBack === stop.id && !isDone && !isSkipped ? (
                      <Text style={styles.skippedLabel} accessibilityRole="alert">
                        {tr('itinerary.notMarkedItselfLocationSharingPaused')}
                      </Text>
                    ) : null}
                    {loc?.lat != null && loc?.lng != null ? (
                      <Pressable
                        onPress={() => Linking.openURL(`https://maps.google.com/?q=${loc.lat},${loc.lng}`)}
                        style={styles.openMapsBtn}
                      >
                        <MapPin size={11} color={color.deep} />
                        <Text style={styles.openMapsBtnText}>{tr('itinerary.openInMaps')}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {!isDone && !isSkipped && routeStarted ? (
                    <View style={styles.stopCardActions}>
                      <Pressable style={styles.arrivedBtn} onPress={() => setStopStatus(stop.id, 'arrived')}>
                        <Text style={styles.arrivedBtnText}>{tr('itinerary.arrived')}</Text>
                      </Pressable>
                      <Pressable style={styles.skipBtn} onPress={() => setStopStatus(stop.id, 'skipped')} hitSlop={8} accessibilityLabel={tr('itinerary.skipStop3')}>
                        <SkipForward size={13} color={color.mute} />
                      </Pressable>
                    </View>
                  ) : null}
                </View>

                {idx > 0 && fullPlan.quoteRequestsAvailable && plan.ownerUserId === currentUserId &&
                  [stops[0], stop].every(s => s.sourceType === 'place' || s.sourceType === 'plan_item') && (
                  <Pressable accessibilityRole="button" style={styles.skipBtn}
                    onPress={async () => {
                      try {
                        await requestRoundTripFare(plan.id, stops[0].id, stop.id);
                        Alert.alert(tr('itinerary.quoteRequestRecorded'), tr('itinerary.roundTripFromTo', { title: stops[0].title, title2: stop.title }));
                      } catch (error) {
                        Alert.alert(tr('itinerary.quoteUnavailable'), errorCopy(error, tr('common.pleaseTryAgain')));
                      }
                    }}>
                    <Text style={styles.legModeText}>{tr('itinerary.requestRoundTripFareFrom', { title: stops[0].title })}</Text>
                  </Pressable>
                )}
                {nextLeg ? (
                  <View style={styles.legRow}>
                    <View style={styles.legLine} />
                    <View style={styles.legInfo}>
                      <Text style={styles.legModeText}>{MODE_LABEL[nextLeg.mode] ?? nextLeg.mode}</Text>
                      <Text style={styles.legMetaText}>
                        {formatDistance(nextLeg.distanceMeters)} · {formatDuration(nextLeg.durationSeconds)}
                      </Text>
                      {nextLeg.isApproximated ? (
                        <Text style={styles.legApproxText}>{tr('itinerary.approx')}</Text>
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })}
        </ScrollView>

        {/* Action bar */}
        <View style={styles.actionBar} onLayout={onBarLayout}>
          {!routeStarted ? (
            <Pressable style={styles.startBtn} onPress={handleStartRoute}>
              <Route size={16} color="#fff" />
              <Text style={styles.startBtnText}>{tr('itinerary.startRoute')}</Text>
            </Pressable>
          ) : (
            <View style={styles.activeActions}>
              <Pressable
                style={[styles.safeReturnBtn, safeReturnChecking && { opacity: 0.7 }]}
                accessibilityRole="button" accessibilityLabel={tr('itinerary.safeReturn2')}
                accessibilityState={{busy:safeReturnChecking,disabled:safeReturnChecking}}
                onPress={() => { setSafeReturnOpenedAt(Date.now()); openSafeReturn(); }}
                disabled={safeReturnChecking}
              >
                {safeReturnChecking
                  ? <ActivityIndicator size="small" color={color.deep} />
                  : <Shield size={15} color={color.deep} />}
                <Text style={styles.safeReturnBtnText}>
                  {safeReturnChecking ? tr('itinerary.checking') : tr('itinerary.safeReturn2')}
                </Text>
              </Pressable>
              <Pressable style={styles.endBtn} onPress={handleEndSession}>
                <StopCircle size={15} color={color.signal} />
                <Text style={styles.endBtnText}>{tr('itinerary.end')}</Text>
              </Pressable>
            </View>
          )}
        </View>
      </View>

      {/* While it checks for an open timer, the button above says so. A Modal must not: iOS would
          take the word about that timer down together with it. */}
      <SafeReturnSetupSheet
        {...safeReturnSheet}
        tripId={plan.tripId ?? undefined}
        planEndsAt={
          safeReturnOpenedAt !== null && estimatedReturnMinutes > 0
            ? new Date(safeReturnOpenedAt + estimatedReturnMinutes * 60_000).toISOString()
            : null
        }
        suggestionReason={tr('itinerary.yourRouteHasStopsEstimatedTotal', { count: totalCount, span: formatSpan(estimatedReturnMinutes, 'minute', 'short') })}
      />

      <RouteFullMapModal
        visible={fullMapVisible}
        onClose={() => setFullMapVisible(false)}
        stops={stops}
        legs={legs}
        userLat={userLat}
        userLng={userLng}
      />
    </>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  loadingText: { ...t.small, color: color.mute, marginTop: space.md },
  errorText: { ...t.body, color: color.signal, textAlign: 'center' },
  backBtn: { marginTop: space.lg },
  backBtnText: { ...t.bodyStrong, color: color.deep },
  content: {},
  mapWrapper: { margin: space.md },
  progressRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.lg, marginBottom: space.sm,
  },
  progressBg: { flex: 1, height: 6, backgroundColor: color.haze, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: 6, backgroundColor: color.deep },
  progressLabel: { ...t.small, color: color.mute, fontSize: 12 },
  approxBanner: {
    marginHorizontal: space.lg, marginBottom: space.sm,
    backgroundColor: '#FFF8E1', borderRadius: radius.sm, padding: space.sm,
  },
  approxText: { ...t.small, color: '#7B5E00', fontSize: 11 },
  finalStopWarning: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.xs,
    marginHorizontal: space.lg, marginBottom: space.sm,
    backgroundColor: '#FFEBEE', borderRadius: radius.sm, padding: space.sm,
  },
  finalStopWarningText: { ...t.small, color: '#C62828', fontSize: 11, flex: 1, lineHeight: 16 },
  gpsWarning: {
    marginHorizontal: space.lg, marginBottom: space.sm,
    backgroundColor: '#FFF3E0', borderRadius: radius.sm, padding: space.sm,
  },
  gpsWarningText: { ...t.small, color: '#E65100', fontSize: 11 }, refreshFailed: { ...t.small, color: color.mute, marginHorizontal: space.lg, marginBottom: space.sm },
  compassCard: {
    marginHorizontal: space.lg, marginBottom: space.md,
    backgroundColor: '#EAF2F4', borderRadius: radius.md, padding: space.md,
  },
  compassHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  compassTitle: { ...t.bodyStrong, color: color.deep, fontSize: 13, flex: 1 },
  compassBody: { ...t.small, color: color.ink, fontSize: 12, lineHeight: 18, marginTop: space.sm },
  compassChips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.sm },
  compassChip: {
    borderRadius: radius.sm, borderWidth: 1, borderColor: color.deep,
    paddingHorizontal: space.sm, paddingVertical: 4,
  },
  compassChipText: { ...t.small, color: color.deep, fontSize: 11 },
  membersCard: {
    marginHorizontal: space.lg, marginBottom: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  membersHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  membersTitle: { ...t.bodyStrong, color: color.ink, fontSize: 13, flex: 1 },
  membersList: { marginTop: space.sm, gap: space.xs },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  memberAvatar: {
    width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  memberAvatarText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  memberName: { ...t.small, color: color.ink, fontSize: 12, flex: 1 },
  ownerBadge: { backgroundColor: '#EAF2F4', borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2 },
  ownerBadgeText: { ...t.small, color: color.deep, fontSize: 10, fontWeight: '600' },
  memberProgressNote: { ...t.small, color: color.mute, fontSize: 11, marginTop: 4 },
  memberToggleBtn: {
    marginTop: space.md, paddingVertical: space.sm, borderRadius: radius.sm,
    backgroundColor: '#EAF2F4', alignItems: 'center',
  },
  memberToggleBtnLeave: { backgroundColor: '#FEF2F2' },
  memberToggleBtnText: { ...t.bodyStrong, color: color.deep, fontSize: 13 },
  memberToggleBtnTextLeave: { color: color.signal },
  stopCard: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    marginHorizontal: space.lg, marginBottom: 2,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, padding: space.md,
  },
  stopCardNext: { borderColor: color.deep, backgroundColor: '#EAF2F4' },
  stopCardDone: { opacity: 0.6 },
  stopCardLeft: {},
  stopBadge: {
    width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2,
    backgroundColor: '#E76F51', alignItems: 'center', justifyContent: 'center',
  },
  stopBadgeDone:    { backgroundColor: '#999' },
  stopBadgeSkipped: { backgroundColor: '#ccc' },
  stopBadgeNext:    { backgroundColor: color.deep },
  stopBadgeText: { ...t.small, color: '#fff', fontSize: 12, fontWeight: '700' },
  stopCardBody: { flex: 1 },
  stopTitle: { ...t.body, color: color.ink, fontSize: 14 },
  stopTitleDone: { textDecorationLine: 'line-through', color: color.mute },
  skippedLabel: { ...t.small, color: color.mute, fontSize: 11 },
  openMapsBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 },
  openMapsBtnText: { ...t.small, color: color.deep, fontSize: 11, flexShrink: 1 },
  stopCardActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  arrivedBtn: {
    backgroundColor: color.deep, borderRadius: radius.sm,
    paddingHorizontal: space.sm, paddingVertical: 5,
  },
  arrivedBtnText: { ...t.small, color: '#fff', fontSize: 12, fontWeight: '600' },
  skipBtn: { padding: 4 },
  legRow: {
    flexDirection: 'row', alignItems: 'center',
    marginStart: space.lg + 14, marginEnd: space.lg, marginVertical: 2,
  },
  legLine: { width: 2, height: 24, backgroundColor: color.haze, marginHorizontal: 12 },
  legInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  legModeText: { ...t.small, color: color.ink, fontSize: 12, fontWeight: '500' },
  legMetaText: { ...t.small, color: color.mute, fontSize: 12 },
  legApproxText: { ...t.small, color: color.mute, fontSize: 10, fontStyle: 'italic' },
  actionBar: {
    position: 'absolute', bottom: 0, left: 0, right: 0,
    backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze,
    padding: space.lg, paddingBottom: 32,
  },
  startBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, backgroundColor: color.deep, borderRadius: radius.md, padding: space.lg,
  },
  startBtnText: { ...t.bodyStrong, color: '#fff', fontSize: 15, flexShrink: 1 },
  activeActions: { flexDirection: 'row', gap: space.sm },
  safeReturnBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.deep,
    backgroundColor: '#EAF2F4', padding: space.md,
  },
  safeReturnBtnText: { ...t.bodyStrong, color: color.deep, fontSize: 14, flexShrink: 1 },
  endBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: color.signal,
    backgroundColor: '#FFF0EE', padding: space.md, paddingHorizontal: space.lg,
  },
  endBtnText: { ...t.bodyStrong, color: color.signal, fontSize: 14 },
});

/** Another account starts afresh: nothing the previous person had open or started carries over. */
export default function ActiveRouteScreen() {
  useSession(); // renders again on signing out, when the account key is read anew
  return <ActiveRoute key={useAccountKey() ?? 'none'} />;
}
