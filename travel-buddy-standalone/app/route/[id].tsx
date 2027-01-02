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
  ActivityIndicator, Alert, Linking, useWindowDimensions,
} from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import {
  Route, SkipForward, StopCircle, ChevronDown, ChevronUp, ArrowUpRight, Bike, Bus, Car, CarFront, Check, Footprints, MapPinOff,
  Shield, TriangleAlert, type LucideIcon,
} from 'lucide-react-native';
import { avatar } from '../../src/theme/tokens';
import { brand, corner, displayText, displayWidth, voice } from '../../src/theme/brand';
import { RoundButton } from '../../src/components/auth/RoundButton.tsx';
import { RouteStopMark } from '../../src/components/RouteStopMark.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { TripNotice } from '../../src/components/trip/TripStates.tsx';
import { titleParts } from '../../src/components/trip/TripFront.tsx';
import { tripCard } from '../../src/features/trips/shared/tripLook.tsx';
import { useSession } from '../../src/context/SessionContext';
import { joinRoutePlan, leaveRoutePlan, requestRoundTripFare, acceptRoutePlan, completeRoutePlan } from '../../src/services/routePlan'; import { forThisAccount } from '../../src/services/forThisAccount.ts';
import { postCompassAsk, type CompassQuickAction } from '../../src/services/compass';
import { useRoutePlan } from '../../src/hooks/useRoutePlan'; import { useAutoArrival } from '../../src/hooks/useAutoArrival.ts'; import { useAccountKey } from '../../src/hooks/useAccountKey';
import { RouteMinimapView } from '../../src/components/RouteMinimapView';
import { RouteFullMapModal } from '../../src/components/RouteFullMapModal';
import { SafeReturnSetupSheet } from '../../src/components/safeReturn/SafeReturnSetupSheet';
import { useSafeReturnSetup } from '../../src/components/safeReturn/useSafeReturnSetup';
import { useLocationContext } from '../../src/context/LocationContext';
import type { RouteStop } from '../../src/services/routePlan';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { useStickyBarInset } from '../../src/hooks/useBottomInset'; import { errorCopy } from '../../src/lib/errorCopy.ts';

// ── Constants ─────────────────────────────────────────────────────────────────

const FINAL_STOP_WARN_THRESHOLD = 1_500; // metres

/**
 * Static fallback chips shown until the Compass pipeline responds.
 * Matches CompassAskRecommendation['nextActions'] shape so the same
 * renderer handles both Compass-driven and fallback chips.
 */
const STATIC_COMPASS_FALLBACK: Array<{ label: string; kind: string }> = [
  { label: 'Skip stop',           kind: 'skip'      },
  { label: 'Long leg: rideshare?', kind: 'rideshare' },
  { label: 'About stop order',     kind: 'reorder'   },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

const MODES: Record<string, { label: string; Icon: LucideIcon }> = {
  walk:      { label: 'Walk',      Icon: Footprints },
  rideshare: { label: 'Rideshare', Icon: CarFront },
  transit:   { label: 'Transit',   Icon: Bus },
  bike:      { label: 'Bike',      Icon: Bike },
  drive:     { label: 'Drive',     Icon: Car },
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `~${m} min`;
  const h   = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `~${h}h ${rem}m` : `~${h}h`;
}

function formatDistance(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  return `${(meters / 1000).toFixed(1)} km`;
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
  const {
    plan: fullPlan, loading, error, refreshFailed,
    markArrived, skipStop,
    completedCount, totalCount, nextStop,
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
        status === 'arrived' ? 'Could not mark arrived' : 'Could not skip stop',
        errorCopy(e, 'Please try again.'),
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
      `Suggest route adjustments for these stops in order: ${stopTitles}`,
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
            'Skip stop?',
            `Skip "${nextStop.title}"?`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Skip', style: 'destructive', onPress: () => { void setStopStatus(nextStop.id, 'skipped'); } },
            ],
          );
        }
        break;
      case 'rideshare':
        Alert.alert('Rideshare tip', 'One or more legs are over 20 min walk. Consider a rideshare for those segments.');
        break;
      case 'reorder':
        Alert.alert(
          'Stop order',
          'Stops are ordered to minimise total walking distance. To rearrange, edit the route and rebuild.',
        );
        break;
      default:
        Alert.alert('Route tip', label);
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
      Alert.alert('Could not join route', errorCopy(e, 'Please try again.'));
    } finally {
      setMembershipLoading(false);
    }
  }, [id, refreshMembers]);

  const handleLeaveRoute = useCallback(async () => {
    if (!id) return;
    Alert.alert('Leave Route', 'Remove yourself from this route?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: forThisAccount(async () => {
          setMembershipLoading(true);
          try {
            await leaveRoutePlan(id);
            await refreshMembers();
          } catch (e) {
            Alert.alert('Could not leave route', errorCopy(e, 'Please try again.'));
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
        "Couldn't start this route",
        errorCopy(e, 'Please try again.'),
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
      'End route?',
      'This will close the active session.',
      [
        { text: 'Keep going', style: 'cancel' },
        {
          text: 'End route',
          style: 'destructive',
          onPress: () => {
            completeRoutePlan(id)
              .catch((e) => {
                Alert.alert(
                  "Couldn't end this route",
                  errorCopy(e, 'It may still show as active.'),
                );
              })
              .finally(() => returnToPreviousScreen('/'));
          },
        },
      ],
    );
  }, [id]);

  const estimatedReturnMinutes = fullPlan
    ? Math.ceil((fullPlan.legs?.reduce((sum, l) => sum + l.durationSeconds, 0) ?? 0) / 60) + 15
    : 30;

  const { width, height, fontScale } = useWindowDimensions();

  if (loading) {
    return (
      <View style={styles.root}>
        <Stack.Screen options={{ title: 'Route', headerShown: true }} />
        <View style={styles.page} accessible accessibilityRole="progressbar" accessibilityLabel="Loading route…">
          <View style={[styles.front, { minHeight: 300 }]}>
            <View style={[styles.waitingBar, { width: '74%' }]} />
            <View style={[styles.waitingBar, { width: '48%' }]} />
            <Text style={styles.frontFact}>Loading route…</Text>
          </View>
        </View>
      </View>
    );
  }

  if (!fullPlan) {
    return (
      <View style={styles.root}>
        <Stack.Screen options={{ title: 'Route', headerShown: true }} />
        <TripNotice underBar scene="road" lead="No route to" accent="show" text={error ?? 'Route not found'}
          action={{ label: 'Go back', onPress: () => returnToPreviousScreen('/') }} />
      </View>
    );
  }

  const { plan, stops, legs } = fullPlan;
  const legByFromStop = new Map(legs.map((l) => [l.fromStopId, l]));
  const { lead, accent } = titleParts(plan.title || 'Route');
  const widest = Math.max(displayWidth(accent), ...lead.split(' ').map(displayWidth));
  const size = Math.round(Math.max(32, Math.min(72, (Math.min(width, 720) - 72) / widest)) / Math.max(1, Math.min(fontScale, 1.35)));
  const metres = legs.reduce((sum, l) => sum + l.distanceMeters, 0);
  const seconds = legs.reduce((sum, l) => sum + l.durationSeconds, 0);
  const members = memberProgress?.members ?? [];

  return (
    <>
      <Stack.Screen options={{ title: 'Route', headerShown: true }} />

      <View style={styles.root}>
        <ScrollView contentContainerStyle={[styles.page, { paddingBottom: barInset + 20 }]} showsVerticalScrollIndicator={false} onScroll={navBarScrollHandler} scrollEventThrottle={16}>
          {/* What the route is, how long it is, and how far one is along it */}
          <View style={styles.front}>
            <TiltHeading key={accent} lead={lead || undefined} accent={accent} size={size} color={brand.paper} label={plan.title} />
            {legs.length > 0 ? <Text style={styles.frontFact}>{`About ${formatDistance(Math.round(metres))}, ${formatDuration(seconds).replace('~', '')}`}</Text> : null}
            <View style={styles.steps} aria-hidden>
              {stops.map((stop) => (
                <View key={stop.id} style={[styles.step, stop.checkpointStatus === 'arrived' && styles.stepDone, stop.checkpointStatus === 'skipped' && styles.stepSkipped]} />
              ))}
            </View>
            <Text style={styles.frontCount} accessibilityLabel={`${completedCount} of ${totalCount} stops done`}>{completedCount}/{totalCount} stops</Text>
          </View>

          {/* Mini-map — expand opens full-screen modal */}
          <View style={styles.mapWrapper}>
            <RouteMinimapView
              routePlan={fullPlan}
              userLat={userLat}
              userLng={userLng}
              // A Safe Return check on its way would open its form over the map, where iOS loses it.
              onExpand={() => { safeReturnSheet.onClose(); setFullMapVisible(true); }}
              height={Math.max(240, Math.min(340, height * 0.36))}
            />
          </View>

          {refreshFailed && <Text style={styles.refreshFailed} accessibilityLiveRegion="polite">Could not refresh. This is the last version that loaded.</Text>}

          {/* Final-stop distance-to-end warning */}
          {showFinalStopWarning && (
            <View style={styles.warning}>
              <TriangleAlert size={24} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.warningText}>
                Your last stop is{' '}
                <Text style={styles.strong}>{formatDistance(Math.round(lastStopDistanceToHome!))}</Text>
                {' '}from your accommodation. Consider arranging a rideshare back.
              </Text>
            </View>
          )}

          {/* GPS status when route is active */}
          {routeStarted && locationState.permissionStatus === 'denied' && (
            <View style={styles.warning}>
              <MapPinOff size={24} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.warningText}>
                GPS is off. Mark stops manually using the "Arrived" button.
              </Text>
            </View>
          )}

          {/* Stop + leg cards */}
          <Text accessibilityRole="header" style={styles.heading}>Stops</Text>
          <View style={styles.stops}>
            {stops.map((stop: RouteStop, idx: number) => {
              const nextLeg  = legByFromStop.get(stop.id);
              const isNext   = nextStop?.id === stop.id;
              const isDone   = stop.checkpointStatus === 'arrived';
              const isSkipped = stop.checkpointStatus === 'skipped';
              const loc      = stop.structuredLocation;
              const last     = idx === stops.length - 1;
              const mode     = nextLeg ? MODES[nextLeg.mode] : undefined;
              const ModeIcon = mode?.Icon ?? Route;

              return (
                <View key={stop.id} style={styles.stop}>
                  <View style={styles.rail}>
                    <RouteStopMark number={idx + 1} status={stop.checkpointStatus} next={isNext} size="large" />
                    {last ? null : <View style={[styles.line, isDone && styles.lineDone]} />}
                  </View>
                  <View style={[styles.stopBody, last && styles.stopLast]}>
                    {isNext ? <Text style={styles.nextLabel}>Next stop</Text> : null}
                    <Text style={[isNext ? styles.stopTitleNext : styles.stopTitle, (isDone || isSkipped) && styles.stopTitleDone]}>{stop.title}</Text>
                    {isDone ? <Text style={styles.quiet}>Arrived</Text> : null}
                    {isSkipped ? <Text style={styles.quiet}>Skipped</Text> : null}
                    {heldBack === stop.id && !isDone && !isSkipped ? (
                      <Text style={styles.held} accessibilityRole="alert">
                        Not marked by itself: your location sharing is paused or off, or could not be checked. Press Arrived to mark it.
                      </Text>
                    ) : null}
                    {!isDone && !isSkipped && routeStarted ? (
                      <View style={styles.stopActions}>
                        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.arrived, isNext && styles.arrivedNext, pressed && styles.pressed]} onPress={() => setStopStatus(stop.id, 'arrived')}>
                          <Check size={20} strokeWidth={2.6} color={brand.ink} />
                          <Text style={styles.pillText}>Arrived</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.skip, pressed && styles.pressed]} onPress={() => setStopStatus(stop.id, 'skipped')} hitSlop={4} accessibilityLabel="Skip stop">
                          <SkipForward size={20} strokeWidth={2.2} color={brand.ink} />
                        </Pressable>
                      </View>
                    ) : null}
                    {loc?.lat != null && loc?.lng != null ? (
                      <Pressable accessibilityRole="link"
                        onPress={() => Linking.openURL(`https://maps.google.com/?q=${loc.lat},${loc.lng}`)}
                        style={({ pressed }) => [styles.maps, pressed && styles.pressed]} hitSlop={4}
                      >
                        <Text style={styles.mapsText}>Open in Maps</Text>
                        <ArrowUpRight size={18} strokeWidth={2.4} color={brand.ink} />
                      </Pressable>
                    ) : null}
                    {idx > 0 && fullPlan.quoteRequestsAvailable && plan.ownerUserId === currentUserId &&
                      [stops[0], stop].every(s => s.sourceType === 'place' || s.sourceType === 'plan_item') && (
                      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.maps, pressed && styles.pressed]} hitSlop={4}
                        onPress={async () => {
                          try {
                            await requestRoundTripFare(plan.id, stops[0].id, stop.id);
                            Alert.alert('Quote request recorded', `Round trip from ${stops[0].title} to ${stop.title}.`);
                          } catch (error) {
                            Alert.alert('Quote unavailable', errorCopy(error, 'Please try again.'));
                          }
                        }}>
                        <Text style={styles.mapsText}>Request round-trip fare from {stops[0].title}</Text>
                      </Pressable>
                    )}
                    {nextLeg ? (
                      <View style={styles.leg}>
                        <ModeIcon size={20} strokeWidth={2.2} color={brand.secondary} />
                        <Text style={styles.legText}>
                          <Text style={styles.strong}>{mode?.label ?? nextLeg.mode}</Text>
                          {`, ${formatDistance(nextLeg.distanceMeters)}, ${formatDuration(nextLeg.durationSeconds)}${nextLeg.isApproximated ? ' approx.' : ''}`}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>

          {/* Approximation notice */}
          <Text style={styles.approx}>Distances and times are approximate (straight-line). No live routing provider.</Text>

          {/* Compass explanation + actionable chips */}
          {plan.compassExplanation ? (
            <View style={styles.panel}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: compassExpanded }} aria-expanded={compassExpanded} style={styles.panelHead} onPress={() => setCompassExpanded((v) => !v)}>
                <Text style={styles.panelTitle}>Why this order?</Text>
                {compassExpanded ? <ChevronUp size={24} strokeWidth={2.2} color={brand.ink} /> : <ChevronDown size={24} strokeWidth={2.2} color={brand.ink} />}
              </Pressable>
              {compassExpanded ? (
                <Text style={styles.panelText}>{plan.compassExplanation}</Text>
              ) : null}
              {/* Actionable Compass chips — driven by Compass pipeline response */}
              <View style={styles.chips}>
                {(compassActions ?? STATIC_COMPASS_FALLBACK).map((action) => (
                  <Pressable accessibilityRole="button"
                    key={action.kind + action.label}
                    style={({ pressed }) => [tripCard.button, pressed && styles.pressed]}
                    onPress={() => handleCompassAction(action.kind, action.label)}
                  >
                    <Text style={tripCard.buttonText}>{action.label}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* Group member progress (trip-linked) */}
          {/* Show group card whenever the plan is trip-linked, even with 0 members,
              so the Join button is always visible to trip members on a fresh route. */}
          {plan.tripId != null && memberProgress != null && (() => {
            const selfMember = members.find((m) => m.userId === currentUserId);
            const isOwner    = selfMember?.isOwner ?? false;
            const isJoined   = selfMember != null;
            return (
              <View style={styles.crew}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: membersExpanded }} aria-expanded={membersExpanded} style={styles.panelHead} onPress={() => setMembersExpanded((v) => !v)}>
                  <Text style={[styles.panelTitle, styles.onInk]}>
                    {members.length > 0
                      ? `${members.length} trip member${members.length !== 1 ? 's' : ''}`
                      : 'Trip route'}
                  </Text>
                  {membersExpanded ? <ChevronUp size={24} strokeWidth={2.2} color={brand.paper} /> : <ChevronDown size={24} strokeWidth={2.2} color={brand.paper} />}
                </Pressable>
                {membersExpanded && (
                  <View style={styles.members}>
                    {members.map((m) => (
                      <View key={m.userId} style={styles.member}>
                        <View style={styles.face}>
                          <Text style={styles.faceText} maxFontSizeMultiplier={1.2}>
                            {(m.displayName ?? 'T').replace(/^@/, '')[0]?.toUpperCase()}
                          </Text>
                        </View>
                        <Text style={styles.memberName} numberOfLines={1}>{m.displayName}</Text>
                        {m.isOwner && <Text style={styles.owner}>owner</Text>}
                      </View>
                    ))}
                    <Text style={styles.memberNote}>
                      {memberProgress.arrivedCount}/{memberProgress.totalStops} checkpoints completed
                    </Text>
                  </View>
                )}
                {/* Join / Leave toggle for non-owner trip members */}
                {!isOwner && currentUserId && (
                  <Pressable accessibilityRole="button" accessibilityLabel={isJoined ? 'Leave Route' : 'Join Route'} accessibilityState={{ busy: membershipLoading }}
                    style={({ pressed }) => [styles.join, isJoined && styles.leave, pressed && styles.pressed]}
                    onPress={isJoined ? handleLeaveRoute : handleJoinRoute}
                    disabled={membershipLoading}
                  >
                    {membershipLoading
                      ? <ActivityIndicator size="small" color={isJoined ? brand.paper : brand.ink} />
                      : <Text style={[styles.pillText, isJoined && styles.onInk]}>
                          {isJoined ? 'Leave Route' : 'Join Route'}
                        </Text>
                    }
                  </Pressable>
                )}
              </View>
            );
          })()}
        </ScrollView>

        {/* Action bar */}
        <View style={styles.actionBar} onLayout={onBarLayout}>
          <View style={styles.actionIn}>
            {!routeStarted ? (
              <RoundButton title="Start Route" icon={Route} iconFirst onPress={handleStartRoute} style={styles.grow} />
            ) : (
              <>
                <Pressable
                  style={({ pressed }) => [styles.safeReturn, safeReturnChecking && { opacity: 0.7 }, pressed && styles.pressed]}
                  accessibilityRole="button" accessibilityLabel="Safe Return"
                  accessibilityState={{busy:safeReturnChecking,disabled:safeReturnChecking}}
                  onPress={() => { setSafeReturnOpenedAt(Date.now()); openSafeReturn(); }}
                  disabled={safeReturnChecking}
                >
                  {safeReturnChecking
                    ? <ActivityIndicator size="small" color={brand.paper} />
                    : <Shield size={21} strokeWidth={2.3} color={brand.paper} />}
                  <Text style={styles.safeReturnText}>
                    {safeReturnChecking ? 'Checking…' : 'Safe Return'}
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.end, pressed && styles.pressed]} onPress={handleEndSession}>
                  <StopCircle size={21} strokeWidth={2.3} color={brand.ink} />
                  <Text style={styles.endText}>End</Text>
                </Pressable>
              </>
            )}
          </View>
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
        suggestionReason={`Your route has ${totalCount} stops, estimated ~${estimatedReturnMinutes} min total.`}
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
  root: { flex: 1, backgroundColor: brand.paper },
  page: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  strong: { fontWeight: '800', color: brand.ink },
  onInk: { color: brand.paper },

  front: { marginHorizontal: 12, marginTop: 4, paddingHorizontal: 22, paddingTop: 34, paddingBottom: 74, justifyContent: 'flex-end', borderRadius: corner.card + 4, backgroundColor: brand.ink },
  frontFact: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.4, color: brand.paper, marginTop: 14 },
  steps: { flexDirection: 'row', gap: 5, marginTop: 24 },
  step: { flex: 1, height: 8, borderRadius: 4, backgroundColor: '#55555E' },
  stepDone: { backgroundColor: brand.orange },
  stepSkipped: { backgroundColor: brand.inkLine },
  frontCount: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.onInk, marginTop: 10 },
  waitingBar: { height: 44, borderRadius: 14, backgroundColor: brand.inkLine, marginBottom: 12 },
  mapWrapper: { marginHorizontal: 24, marginTop: -48 },

  refreshFailed: { fontSize: 15, lineHeight: 21, color: brand.secondary, marginHorizontal: 20, marginTop: 16 },
  warning: { flexDirection: 'row', gap: 14, marginHorizontal: 12, marginTop: 12, padding: 20, borderRadius: corner.card, backgroundColor: brand.tint },
  warningText: { flex: 1, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  heading: { ...displayText(40), color: brand.ink, marginHorizontal: 20, marginTop: 44, marginBottom: 20 },

  stops: { marginHorizontal: 20 },
  stop: { flexDirection: 'row', gap: 16 },
  rail: { width: avatar.s44, alignItems: 'center' },
  line: { flex: 1, width: 4, borderRadius: 2, marginVertical: 6, backgroundColor: brand.line },
  lineDone: { backgroundColor: brand.ink },
  stopBody: { flex: 1, paddingTop: 9, paddingBottom: 30 },
  stopLast: { paddingBottom: 8 },
  nextLabel: { fontSize: 15, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.strong, marginBottom: 2 },
  stopTitle: { fontSize: 20, lineHeight: 25, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
  stopTitleNext: { ...displayText(30), color: brand.ink },
  stopTitleDone: { fontWeight: '700', color: brand.secondary },
  quiet: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 2 },
  held: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.ink, marginTop: 8 },
  stopActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  arrived: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, borderRadius: 24, paddingHorizontal: 20, backgroundColor: brand.soft },
  arrivedNext: { minHeight: 56, borderRadius: 28, paddingHorizontal: 28, backgroundColor: brand.orange },
  pillText: { ...voice.button, color: brand.ink },
  skip: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  maps: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44 },
  mapsText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline', flexShrink: 1 },
  leg: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  legText: { flex: 1, fontSize: 15.5, lineHeight: 21, letterSpacing: -0.2, color: brand.secondary },
  approx: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, marginHorizontal: 20, marginTop: 18 },

  panel: { marginHorizontal: 12, marginTop: 34, padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  panelTitle: { ...voice.section, flex: 1, color: brand.ink },
  panelText: { fontSize: 17, lineHeight: 25, letterSpacing: -0.2, color: brand.ink, marginTop: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  crew: { marginHorizontal: 12, marginTop: 12, padding: 20, borderRadius: corner.card, backgroundColor: brand.ink },
  members: { marginTop: 8 },
  member: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60 },
  face: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.accent },
  faceText: { fontSize: 19, lineHeight: 24, fontWeight: '800', color: brand.ink },
  memberName: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },
  owner: { fontSize: 15, lineHeight: 20, color: brand.onInk },
  memberNote: { fontSize: 15, lineHeight: 21, color: brand.onInk, marginTop: 6 },
  join: { minHeight: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22, marginTop: 14, backgroundColor: brand.orange },
  leave: { backgroundColor: brand.inkLine },

  actionBar: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, boxShadow: '0px -6px 24px rgba(20,20,22,0.08)' },
  actionIn: { flexDirection: 'row', gap: 10, width: '100%', maxWidth: 688, alignSelf: 'center' },
  grow: { flex: 1 },
  safeReturn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 58, borderRadius: 29, paddingHorizontal: 18, backgroundColor: brand.ink },
  safeReturnText: { ...voice.button, fontWeight: '800', color: brand.paper, flexShrink: 1 },
  end: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 58, borderRadius: 29, paddingHorizontal: 24, backgroundColor: brand.soft },
  endText: { ...voice.button, fontWeight: '800', color: brand.ink },
});

/** Another account starts afresh: nothing the previous person had open or started carries over. */
export default function ActiveRouteScreen() {
  useSession(); // renders again on signing out, when the account key is read anew
  return <ActiveRoute key={useAccountKey() ?? 'none'} />;
}
