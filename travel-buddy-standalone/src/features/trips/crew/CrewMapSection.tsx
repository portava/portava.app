/**
 * CrewMapSection
 *
 * Trip Crew location tab rendered inside the Trip detail screen.
 * Shows:
 *  - Approximate density map (View-based bubbles — no external map SDK)
 *  - Scrollable list of CrewMemberCards
 *  - "Share location temporarily" button → LiveShareSheet
 *  - Ghost Mode toggle
 */
import React, { useRef, useState } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, ActivityIndicator, Switch,
} from 'react-native';
import {
  Navigation, EyeOff, RefreshCw, Users, Info, MapPin,
} from 'lucide-react-native';
import { color, space, radius, type as t, shadow, icon, dot} from '../../../theme/tokens.ts';
import { useBlockedIds } from '../../../context/BlockedIdsContext.tsx';
import { CrewMemberCard } from './CrewMemberCard.tsx'; import { MenuFocusList, MenuFocusHost } from '../../../components/interaction/MenuFocusScope.tsx';
import { CrewCallCard } from './CrewCallCard.tsx';
import { LiveShareSheet } from './LiveShareSheet.tsx';
import { ArrivalBoard } from './ArrivalBoard.tsx';
import { useTripCrewMap } from '../../../hooks/useTripCrewMap.ts';
import { useCrewSharing } from './useCrewSharing.ts';
import type { CrewMemberCard as CrewMemberCardType } from './tripCrewLocation.ts';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { crewPresenceBuckets } from './presence.ts';
import { TripNearbyCard } from './TripNearbyCard.tsx';
import { clockTime } from '../../../lib/dateTime/dayTime.ts'; import { tr } from '../../../i18n/index.ts'; import { commaList } from '../../../lib/inLine.ts';

interface Props {
  tripId: string;
  /** Increment to trigger an immediate crew re-fetch (e.g. after sending an invite). */
  refreshKey?: number;
}

// ── Approximate density map (no SDK) ─────────────────────────────────────────

function DensityMap({ members }: { members: CrewMemberCardType[] }) {
  // §10.2: "Live" is the server's verdict on the position, not the grant. A
  // share over a stale fix is its own bubble — "Last known" — never the live one.
  const { active, arrived, live, lastKnown } = crewPresenceBuckets(members);

  return (
    <View style={dm.wrap}>
      {/* Stylised map rings */}
      <View style={dm.map}>
        {/* Outer area ring */}
        <View style={dm.ringOuter} />
        {/* Inner area ring */}
        <View style={dm.ringInner} />
        {/* Center dot (venue/plan) */}
        <View style={dm.center} />

        {/* Density dot: active members */}
        {active.length > 0 && (
          <View style={[dm.clusterDot, { top: '28%', start: '55%', backgroundColor: color.deep }]}>
            <Text style={dm.clusterText}>{active.length}</Text>
          </View>
        )}
        {arrived.length > 0 && (
          <View style={[dm.clusterDot, { top: '47%', start: '46%', backgroundColor: color.success }]}>
            <Text style={dm.clusterText}>{arrived.length}</Text>
          </View>
        )}
        {live.length > 0 && (
          <View style={[dm.clusterDot, { top: '35%', start: '30%', backgroundColor: color.signalStrong }]} testID="crew-density-live">
            <Text style={dm.clusterText}>{live.length}</Text>
          </View>
        )}
        {lastKnown.length > 0 && (
          <View style={[dm.clusterDot, { top: '60%', start: '62%', backgroundColor: color.mute }]} testID="crew-density-last-known">
            <Text style={dm.clusterText}>{lastKnown.length}</Text>
          </View>
        )}

        {/* City label */}
        <View style={dm.cityLabel}>
          <Text style={dm.cityText}>{tr('tripLive.approximateArea')}</Text>
        </View>
      </View>

      {/* Legend */}
      <View style={dm.legend}>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: color.signalStrong }]} />
          <Text style={dm.legendText}>{tr('tripLive.live')}</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: color.success }]} />
          <Text style={dm.legendText}>{tr('tripLive.arrived')}</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: color.deep }]} />
          <Text style={dm.legendText}>{tr('tripLive.nearby')}</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: color.mute }]} />
          <Text style={dm.legendText}>{tr('tripLive.lastKnown')}</Text>
        </View>
      </View>

      <View style={dm.noteRow}>
        <Info size={11} color={color.mute} />
        <Text style={dm.note}>{tr('tripLive.theseBubblesShowApproximateAreas')}</Text>
      </View>
    </View>
  );
}

// ── Main section ──────────────────────────────────────────────────────────────

type VisibilityLevel = 'hidden' | 'city_only' | 'neighborhood' | 'nearby' | 'arrived_only';

const VISIBILITY_OPTIONS: { value: VisibilityLevel; label: string; sub: string }[] = [
  { value: 'hidden',       label: tr('tripLive.hidden'),         sub: tr('tripLive.hidesRoutineUpdatesStopTemporaryShares') },
  { value: 'city_only',   label: tr('tripLive.cityOnly'),       sub: tr('tripLive.showsCityNameOnly') },
  { value: 'neighborhood', label: tr('tripLive.neighborhood'),    sub: tr('tripLive.showsDistrictOrArea') },
  { value: 'nearby',       label: tr('tripLive.nearby'),          sub: tr('tripLive.showsWhenSameArea') },
  { value: 'arrived_only', label: tr('tripLive.arrivedOnly'),    sub: tr('tripLive.onlyShowsArrivedAfterCheck') },
];

const PAUSED = tr('tripLive.locationSharingPausedOffSettings');

function VisibilitySelector({ value, onChange, paused }: {
  value: VisibilityLevel; onChange: (v: VisibilityLevel) => void; /** Settings hide this person, so the choice waits. */ paused: boolean;
}) {
  return (
    <View style={vs.wrap}>
      <Text style={vs.label}>{tr('tripLive.defaultVisibility')}</Text>
      <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={vs.row}>
        {VISIBILITY_OPTIONS.map((opt) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(value === opt.value) }}
            key={opt.value}
            style={[vs.chip, value === opt.value && vs.chipActive]}
            onPress={() => onChange(opt.value)}
          >
            <Text style={[vs.chipLabel, value === opt.value && vs.chipLabelActive]}>{opt.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <Text style={vs.sub}>
        {paused ? tr('tripLive.theCrewDoesNotSeeAreaChoice', { paused: PAUSED }) : VISIBILITY_OPTIONS.find((o) => o.value === value)?.sub ?? ''}
      </Text>
    </View>
  );
}

export function CrewMapSection(props: Props) {
  const viewer = usePrivateSurfaceKey();
  // TripDetail already keys this subtree by viewer and session revision.
  return (
    <MenuFocusHost key={props.tripId}>
      <CurrentCrew key={JSON.stringify([viewer, props.tripId])} {...props} />
    </MenuFocusHost>
  );
}

function CurrentCrew({ tripId, refreshKey = 0, stopOnly = false }: Props & { stopOnly?: boolean }) {
  const sharing = useCrewSharing(tripId);
  const { prefs, own, unknown, saving, stopping, warning, settingsWarnings, startWarning, stopWarning, sharesNotice, paused } = sharing;
  const { members, totalCount, featureEnabled, arrivalsUnknown, loading, error, refresh } = useTripCrewMap(tripId, refreshKey, sharing.poll);
  const { blockedIds, blockerIds } = useBlockedIds();

  function isBlockedMember(userId: string): boolean {
    return blockedIds.has(userId) || blockerIds.has(userId);
  }

  const visibleMembers = members.filter((m) => !isBlockedMember(m.userId));
  const [liveShareOpen, setLiveShareOpen] = useState(false); const listTitle = useRef<Text>(null);
  const ghostMode = prefs?.ghostModeEnabled ?? true;
  const notMember = typeof unknown === 'object' ? unknown : null;
  const stopButton = <Pressable accessibilityRole="button" disabled={stopping} style={s.shareBtn} onPress={() => { void sharing.stop(); }}>
    <Text style={s.shareBtnText}>{stopping ? tr('tripLive.stopping') : tr('tripLive.stopSharing')}</Text>
  </Pressable>;
  const until = notMember?.until && clockTime(notMember.until);
  // Everybody may stop their own share. An older server lets only members do it, and does not say whether it still runs;
  // a removal normally stops it. Nothing about who sees what: somebody removed can be invited again while the share runs.
  const stopControls = notMember ? (<>
    <Text style={s.controlSub}>{notMember.running ? tr('tripLive.youNotMemberTripButLocationShare', { until: until ?? '' })
      : notMember.unsure ? tr('tripLive.youNotMemberTripCouldNotCheck')
      : until ? tr('tripLive.youNoLongerMemberTripShareShould', { until })
      : tr('tripLive.locationSharingPeopleWhoHaveJoinedTrip')}</Text>
    {[sharesNotice, startWarning, stopWarning].map(text => text ? <Text key={text} accessibilityRole="alert">{text}</Text> : null)}
    {notMember.stopRefused && !notMember.running ? (until || notMember.unsure ? <Text style={s.controlSub}>{tr('tripLive.itCannotStoppedHere')}</Text> : null)
      : until || notMember.unsure || startWarning || stopWarning || stopping ? stopButton : null}
  </>) : (
    <>
      {own?.map(share => {
        const names = share.allowedMemberIds?.map(id => visibleMembers.find(m => m.userId === id)?.name ?? tr('tripLive.crewMember')), alone = names?.length === 0;
        return (
          <View key={share.sessionId}>
            <Text style={s.controlLabel}>{tr('tripLive.temporaryLocationSharing')}</Text>
            {alone ? <Text style={s.controlSub}>{tr('tripLive.nobodyChoseTripAnyMoreSoNobody')}</Text> : paused ? <Text style={s.controlSub}>{tr('tripLive.nobodySeesShareNowIfTurnSharing', { paused: PAUSED, names: commaList(names ?? []) || tr('tripLive.theCrewMembersChose') })}</Text>
              : <Text style={s.controlSub}>{tr('tripLive.audience', { names: commaList(names ?? []) || tr('tripLive.selectedCrewMembers') })}</Text>}
            <Text style={s.controlSub}>{tr('tripLive.endsAt', { time: clockTime(share.expiresAt) })}</Text>
            {paused === null && <Text style={s.controlSub}>{tr('tripLive.couldNotCheckWhetherLocationSharing')}</Text>}
            {sharing.ghostSure && !paused && <Text style={s.controlSub}>{tr('tripLive.ghostModeHidesShareUntilTurnOff')}</Text>}
          </View>
        );
      })}
      {stopWarning ? <Text accessibilityRole="alert">{stopWarning}</Text>
        : !own && unknown ? <Text accessibilityRole="alert">{tr('tripLive.couldNotCheckActiveSharesSharingMay')}</Text>
        : null}
      {!!startWarning && <Text accessibilityRole="alert">{own?.length ? tr('tripLive.anEarlierRequestShareMayStillArrive') : startWarning}</Text>}
      {!!sharesNotice && <Text accessibilityRole="alert">{sharesNotice}</Text>}
      {(!own || own.length > 0 || startWarning || stopWarning || stopping) && stopButton}
      {!!warning && <Text accessibilityRole="alert">{warning}</Text>}
      {settingsWarnings?.map(text => <Text key={text} accessibilityRole="alert">{text}</Text>)}
    </>
  );
  if (stopOnly) return !(own?.length || notMember?.until || notMember?.unsure || unknown === 'unanswered' || startWarning || stopWarning || sharesNotice || stopping) ? null
    : <View style={s.wrap}><View style={s.controlsCard}>{stopControls}</View></View>;
  if (!featureEnabled) {
    return (
      <View style={s.disabled}>
        <Text style={s.disabledText}>{tr('tripLive.crewLocationCoordinationNotAvailable')}</Text>
        {stopControls}
        <TripNearbyCard tripId={tripId} hidden={ghostMode} />
      </View>
    );
  }

  return (
    <View style={s.wrap}>
      {/* Crew voice room — Start / Join affordance (members only) */}
      <CrewCallCard tripId={tripId} />
      <TripNearbyCard tripId={tripId} hidden={ghostMode} />

      {/* Ghost mode + share controls */}
      <View style={s.controlsCard}>
        {stopControls}
        {notMember ? null : !prefs ? (sharing.loading ? <ActivityIndicator accessibilityLabel={tr('tripLive.loadingLocationSettings')} /> :
          <Pressable accessibilityRole="button" onPress={sharing.reload}>
            <Text style={s.controlLabel}>{tr('tripLive.couldNotLoadLocationSettingsTryAgain')}</Text>
          </Pressable>) : <>

        <View style={s.controlRow}>
          <View style={s.controlInfo}>
            <EyeOff size={16} color={color.mute} />
            <View style={{ flexShrink: 1 }}>
              <Text style={s.controlLabel}>{tr('tripLive.ghostMode')}</Text>
              <Text style={s.controlSub}>{tr('tripLive.hideLocationFromCrewMap')}</Text>
            </View>
          </View>
          {saving ? (
            <ActivityIndicator size="small" color={color.signal} />
          ) : (
            <Switch
              accessibilityLabel={tr('tripLive.ghostMode')}
              value={ghostMode}
              onValueChange={value => { void sharing.save({ ghostModeEnabled: value }); }}
              trackColor={{ true: color.signal }}
            />
          )}
        </View>

        <View style={s.divider} />

        <VisibilitySelector
          value={prefs.defaultVisibility} paused={paused === true}
          onChange={value => { void sharing.save({ defaultVisibility: value }); }}
        />

        <View style={s.divider} />

        {sharing.idle && <Pressable accessibilityRole="button" style={s.shareBtn} onPress={() => { setLiveShareOpen(true); }}>
          <Navigation size={15} color={color.signal} />
          <Text style={s.shareBtnText}>{tr('tripLive.shareLocationTemporarily')}</Text>
        </Pressable>}
        </>}
      </View>

      {/* Density map — blocked members excluded so their location can't be inferred from dot counts */}
      {visibleMembers.length > 0 && !notMember && <DensityMap members={visibleMembers} />}

      {/* Members list */}
      <View style={s.listCard}>
        <View style={s.listHead}>
          <Users size={15} color={color.ink} />
          <Text ref={listTitle} testID="crew-list-title" style={s.listTitle}>
            {tr('tripLive.crewMembers', { count: totalCount })}
          </Text>
          <View style={{ flex: 1 }} />
          <Pressable accessibilityRole="button" accessibilityLabel={tr('tripLive.refreshCrewMap')} onPress={() => { sharing.reload(); void refresh(); }} hitSlop={8}>
            <RefreshCw size={15} color={color.mute} />
          </Pressable>
        </View>

        <MenuFocusList order={members.map(m => m.userId)} fallback={listTitle}>
          {(loading || error) && members.length === 0 ? (
            <View style={s.center}>
              {error ? <Text style={s.errorText}>{error}</Text> : null}{loading ? <ActivityIndicator accessibilityLabel={tr('tripLive.loadingCrew')} color={color.signal} /> : null}
            </View>
          ) : members.length === 0 ? (
            <View style={s.emptyWrap}>
              <MapPin size={28} color={color.faint} />
              <Text style={s.emptyTitle}>{tr('tripLive.noCrewMembersYet')}</Text>
              <Text style={s.emptySub}>{tr('tripLive.inviteFriendsTripSeeTheirApproximate')}</Text>
            </View>
          ) : (
            <View>{notMember ? <Text style={s.controlSub}>{tr('tripLive.joinToSeeAreas')}</Text> : null}{error ? <Text style={s.controlSub} accessibilityLiveRegion="polite">{error}</Text> : null}{arrivalsUnknown ? <Text style={s.controlSub} accessibilityLiveRegion="polite">{tr('tripLive.couldNotCheckWhoHasArrivedSomebody')}</Text> : null}
              {members.map((m) => (
                <CrewMemberCard
                  key={m.userId}
                  member={m}
                  isBlockedByViewer={isBlockedMember(m.userId)} afterJoining={!!notMember}
                />
              ))}
            </View>
          )}
        </MenuFocusList>
      </View>

      {/* Arrival board — degrades by content; hidden when null or no data */}
      <ArrivalBoard tripId={tripId} members={members} />

      <LiveShareSheet
        visible={liveShareOpen}
        members={visibleMembers}
        onDismiss={() => setLiveShareOpen(false)}
        onStart={async (options, durationMs) => { const problem = await sharing.start(options, durationMs); if (!problem) void refresh(); return problem; }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: space.md, padding: space.lg },
  disabled: { padding: space.lg, alignItems: 'center' },
  disabledText: { ...t.body, color: color.mute, textAlign: 'center' },
  controlsCard: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, padding: space.md, ...shadow.card,
  },
  controlRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  controlInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  controlLabel: { ...t.small, fontWeight: '700', color: color.ink },
  controlSub: { ...t.small, color: color.mute, fontSize: 11 },
  divider: { height: 1, backgroundColor: color.haze, marginVertical: space.md },
  shareBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    borderWidth: 1.5, borderColor: color.signal, borderRadius: radius.md, paddingVertical: 10,
  },
  shareBtnText: { ...t.small, fontWeight: '800', color: color.signalStrong, flexShrink: 1 },
  listCard: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, padding: space.md, ...shadow.card,
  },
  listHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.md },
  listTitle: { ...t.bodyStrong, color: color.ink, fontSize: 15 },
  center: { paddingVertical: space.xl, alignItems: 'center' },
  errorText: { ...t.small, color: '#DC2626' },
  emptyWrap: { alignItems: 'center', paddingVertical: space.xl, gap: space.sm },
  emptyTitle: { ...t.bodyStrong, color: color.ink },
  emptySub: { ...t.small, color: color.mute, textAlign: 'center' },
});

const vs = StyleSheet.create({
  wrap: { gap: 6 },
  label: { ...t.small, fontWeight: '700', color: color.ink, fontSize: 12 },
  row: { gap: space.sm, paddingVertical: 4 },
  chip: {
    paddingHorizontal: space.md, paddingVertical: 6,
    borderRadius: radius.pill, borderWidth: 1,
    borderColor: color.haze, backgroundColor: color.paper,
  },
  chipActive: { borderColor: color.signal, backgroundColor: '#FFF5F5' },
  chipLabel: { ...t.small, color: color.ink, fontWeight: '600', fontSize: 12 },
  chipLabelActive: { color: color.signalStrong, fontWeight: '800' },
  sub: { ...t.small, color: color.mute, fontSize: 11 },
});

/** Concentric visualization rings for the crew density map. Ratio is deliberate — not avatar sizes. */
const CREW_MAP_RING_OUTER = 110;
const CREW_MAP_RING_INNER = 70;

const dm = StyleSheet.create({
  wrap: {
    backgroundColor: color.paperRaised, borderRadius: radius.lg,
    borderWidth: 1, borderColor: color.haze, overflow: 'hidden', ...shadow.card,
  },
  map: { height: 140, backgroundColor: '#DDE6E8', position: 'relative' },
  ringOuter: {
    position: 'absolute', top: '15%', start: '20%',
    width: CREW_MAP_RING_OUTER, height: CREW_MAP_RING_OUTER, borderRadius: CREW_MAP_RING_OUTER / 2,
    borderWidth: 1.5, borderColor: color.deep + '33',
    backgroundColor: color.deep + '08',
  },
  ringInner: {
    position: 'absolute', top: '30%', start: '32%',
    width: CREW_MAP_RING_INNER, height: CREW_MAP_RING_INNER, borderRadius: CREW_MAP_RING_INNER / 2,
    borderWidth: 1.5, borderColor: color.deep + '55',
    backgroundColor: color.deep + '14',
  },
  center: {
    position: 'absolute', top: '45%', start: '47%',
    width: icon.s14, height: icon.s14, borderRadius: icon.s14 / 2,
    backgroundColor: color.signal, borderWidth: 2, borderColor: color.paper,
  },
  clusterDot: {
    position: 'absolute', width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderColor: color.paper,
  },
  clusterText: { color: color.onInk, fontWeight: '800', fontSize: 10 },
  cityLabel: {
    position: 'absolute', bottom: '10%', start: '5%',
    backgroundColor: 'rgba(255,255,255,0.75)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4,
  },
  cityText: { ...t.small, color: color.ink, fontWeight: '700', fontSize: 10 },
  legend: { flexDirection: 'row', gap: space.lg, padding: space.md },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2 },
  legendText: { ...t.small, color: color.mute, fontSize: 12 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingBottom: space.md },
  note: { ...t.small, color: color.mute, fontSize: 11, flexShrink: 1 },
});

/** For the trip screen when it cannot show the trip: this person's own share, as long as one may run, and Stop. */
export function OwnCrewShare({ tripId }: Pick<Props, 'tripId'>) {
  const viewer = usePrivateSurfaceKey();
  return <CurrentCrew key={JSON.stringify([viewer, tripId])} tripId={tripId} stopOnly />;
}
