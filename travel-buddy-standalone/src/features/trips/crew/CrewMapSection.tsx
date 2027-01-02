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
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { SavingSwitch } from '../../../components/ui/SavingSwitch.tsx';
import {
  Navigation, RefreshCw,
} from 'lucide-react-native';
import { avatar, dot, icon } from '../../../theme/tokens.ts';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { SIDE, tripCard, tripCardInk, switchLook } from '../shared/tripLook.tsx';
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
import { clockTime } from '../../../lib/dateTime/dayTime.ts'; import { primaryIdentityText } from '../../../lib/displayIdentity.ts';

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
          <View style={[dm.clusterDot, { top: '26%', left: '58%' }, dm.near]}>
            <Text style={[dm.clusterText, dm.onDark]}>{active.length}</Text>
          </View>
        )}
        {arrived.length > 0 && (
          <View style={[dm.clusterDot, { top: '52%', left: '47%', backgroundColor: brand.paper }]}>
            <Text style={dm.clusterText}>{arrived.length}</Text>
          </View>
        )}
        {live.length > 0 && (
          <View style={[dm.clusterDot, { top: '34%', left: '28%', backgroundColor: brand.orange }]} testID="crew-density-live">
            <Text style={dm.clusterText}>{live.length}</Text>
          </View>
        )}
        {lastKnown.length > 0 && (
          <View style={[dm.clusterDot, { top: '62%', left: '70%', backgroundColor: brand.secondary }]} testID="crew-density-last-known">
            <Text style={[dm.clusterText, dm.onDark]}>{lastKnown.length}</Text>
          </View>
        )}

        {/* City label */}
        <Text style={dm.cityText}>Approximate area</Text>
      </View>

      {/* Legend */}
      <View style={dm.legend}>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: brand.orange }]} />
          <Text style={dm.legendText}>Live</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: brand.paper }]} />
          <Text style={dm.legendText}>Arrived</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, dm.near]} />
          <Text style={dm.legendText}>Nearby</Text>
        </View>
        <View style={dm.legendItem}>
          <View style={[dm.dot, { backgroundColor: brand.secondary }]} />
          <Text style={dm.legendText}>Last known</Text>
        </View>
      </View>

      <Text style={dm.note}>These bubbles show approximate areas.</Text>
    </View>
  );
}

// ── Main section ──────────────────────────────────────────────────────────────

type VisibilityLevel = 'hidden' | 'city_only' | 'neighborhood' | 'nearby' | 'arrived_only';

const VISIBILITY_OPTIONS: { value: VisibilityLevel; label: string; sub: string }[] = [
  { value: 'hidden',       label: 'Hidden',         sub: 'Hides routine updates. Stop temporary shares separately.' },
  { value: 'city_only',   label: 'City only',       sub: 'Shows city name only' },
  { value: 'neighborhood', label: 'Neighborhood',    sub: 'Shows district or area' },
  { value: 'nearby',       label: 'Nearby',          sub: 'Shows when in the same area' },
  { value: 'arrived_only', label: 'Arrived only',    sub: 'Only shows that you arrived, after you check in' },
];

const PAUSED = 'Location sharing is paused or off in Settings.';
/** What the people of a running share see of its owner, in the words it was chosen by. An answer without a level says nothing. */
const SHARED_AS: Record<string, string> = { city_only: 'City only', neighborhood: 'Neighborhood', nearby: 'Nearby (approx.)' };

function VisibilitySelector({ value, onChange, paused }: {
  value: VisibilityLevel; onChange: (v: VisibilityLevel) => void; /** Settings hide this person, so the choice waits. */ paused: boolean;
}) {
  return (
    <View style={vs.wrap}>
      <Text style={vs.label}>Default visibility</Text>
      <View style={vs.row}>
        {VISIBILITY_OPTIONS.map((opt) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(value === opt.value) }}
            key={opt.value}
            style={({ pressed }) => [vs.chip, value === opt.value && vs.chipActive, pressed && s.pressed]}
            onPress={() => onChange(opt.value)}
          >
            <Text style={[vs.chipLabel, value === opt.value && vs.chipLabelActive]}>{opt.label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={vs.sub}>
        {paused ? `${PAUSED} The crew does not see your area, and your choice here counts when you turn sharing on again.` : VISIBILITY_OPTIONS.find((o) => o.value === value)?.sub ?? ''}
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
  const stopButton = <Pressable accessibilityRole="button" disabled={stopping} style={({ pressed }) => [s.shareBtn, pressed && s.pressed]} onPress={() => { void sharing.stop(); }}>
    <Text style={s.shareBtnText}>{stopping ? 'Stopping…' : 'Stop sharing'}</Text>
  </Pressable>;
  const until = notMember?.until && clockTime(notMember.until);
  // Everybody may stop their own share. An older server lets only members do it, and does not say whether it still runs;
  // a removal normally stops it. Nothing about who sees what: somebody removed can be invited again while the share runs.
  const stopControls = notMember ? (<>
    <Text style={s.controlSub}>{notMember.running ? `You are not a member of this trip, but your location share is still running. It ends at ${until} at the latest.`
      : notMember.unsure ? 'You are not a member of this trip. Could not check whether your location share is still running.'
      : until ? `You are no longer a member of this trip. Your share should have been stopped. It ends at ${until} at the latest.`
      : 'Location sharing is for people who have joined this trip.'}</Text>
    {[sharesNotice, startWarning, stopWarning].map(text => text ? <Text key={text} accessibilityRole="alert" style={s.alert}>{text}</Text> : null)}
    {notMember.stopRefused && !notMember.running ? (until || notMember.unsure ? <Text style={s.controlSub}>It cannot be stopped here.</Text> : null)
      : until || notMember.unsure || startWarning || stopWarning || stopping ? stopButton : null}
  </>) : (
    <>
      {own?.map(share => {
        const names = share.allowedMemberIds?.map(id => primaryIdentityText(visibleMembers.find(m => m.userId === id), 'Crew member')), alone = names?.length === 0;
        return (
          <View key={share.sessionId}>
            <Text style={s.controlLabel}>Temporary location sharing</Text>
            {alone ? <Text style={s.controlSub}>Nobody you chose is on this trip any more, so nobody can see you through this share.</Text> : paused ? <Text style={s.controlSub}>{PAUSED} Nobody sees this share now. If you turn sharing on again before it ends, {names?.join(', ') || 'the crew members you chose'} can see it again.</Text>
              : <Text style={s.controlSub}>Audience · {names?.join(', ') || 'Selected crew members'}</Text>}
            {SHARED_AS[share.visibilityLevel] ? <Text style={s.controlSub}>How exact · {SHARED_AS[share.visibilityLevel]}</Text> : null}
            <Text style={s.controlSub}>Ends at {clockTime(share.expiresAt)}</Text>
            {paused === null && <Text style={s.controlSub}>Could not check whether location sharing is paused in Settings.</Text>}
            {sharing.ghostSure && !paused && <Text style={s.controlSub}>Ghost Mode hides this share until you turn it off.</Text>}
          </View>
        );
      })}
      {stopWarning ? <Text accessibilityRole="alert" style={s.alert}>{stopWarning}</Text>
        : !own && unknown ? <Text accessibilityRole="alert" style={s.alert}>Could not check your active shares. Sharing may still be on.</Text>
        : null}
      {!!startWarning && <Text accessibilityRole="alert" style={s.alert}>{own?.length ? 'An earlier request to share may still arrive and change who sees you.' : startWarning}</Text>}
      {!!sharesNotice && <Text accessibilityRole="alert" style={s.alert}>{sharesNotice}</Text>}
      {(!own || own.length > 0 || startWarning || stopWarning || stopping) && stopButton}
      {!!warning && <Text accessibilityRole="alert" style={s.alert}>{warning}</Text>}
      {settingsWarnings?.map(text => <Text key={text} accessibilityRole="alert" style={s.alert}>{text}</Text>)}
    </>
  );
  if (stopOnly) return !(own?.length || notMember?.until || notMember?.unsure || unknown === 'unanswered' || startWarning || stopWarning || sharesNotice || stopping) ? null
    : <View style={s.wrap}><View style={s.controlsCard}>{stopControls}</View></View>;
  if (!featureEnabled) {
    return (
      <View style={s.disabled}>
        <Text style={s.disabledText}>Crew location coordination is not available for this trip.</Text>
        {stopControls}
        <TripNearbyCard tripId={tripId} hidden={ghostMode} unread={!prefs} joined={!notMember} />
      </View>
    );
  }

  return (
    <View style={s.wrap}>
      {/* Crew voice room — Start / Join affordance (members only) */}
      <CrewCallCard tripId={tripId} />
      <TripNearbyCard tripId={tripId} hidden={ghostMode} unread={!prefs} joined={!notMember} />

      {/* Ghost mode + share controls */}
      <View style={s.controlsCard}>
        {stopControls}
        {notMember ? null : !prefs ? (sharing.loading ? <ActivityIndicator accessible accessibilityLabel="Loading location settings" color={brand.ink} style={s.waiting} /> :
          <Pressable accessibilityRole="button" onPress={sharing.reload} style={s.again}>
            <Text style={s.controlLabel}>Could not load location settings. Try again.</Text>
          </Pressable>) : <>

        <View style={s.controlRow}>
          <View style={s.controlInfo}>
            <View style={{ flex: 1 }}>
              <Text style={s.controlLabel}>Ghost Mode</Text>
              <Text style={s.controlSub}>Hide your location from the crew map</Text>
            </View>
          </View>
          {saving && (
            <ActivityIndicator size="small" color={brand.ink} />
          )}
          <SavingSwitch
            accessibilityLabel="Ghost Mode"
            value={ghostMode}
            disabled={saving} busy={saving}
            onValueChange={value => { void sharing.save({ ghostModeEnabled: value }); }}
            {...switchLook}
          />
        </View>

        <VisibilitySelector
          value={prefs.defaultVisibility} paused={paused === true}
          onChange={value => { void sharing.save({ defaultVisibility: value }); }}
        />

        {sharing.idle && <Pressable accessibilityRole="button" style={({ pressed }) => [s.shareBtn, pressed && s.pressed]} onPress={() => { setLiveShareOpen(true); }}>
          <Navigation size={19} strokeWidth={2.3} color={brand.paper} />
          <Text style={s.shareBtnText}>Share location temporarily</Text>
        </Pressable>}
        </>}
      </View>

      {/* Density map — blocked members excluded so their location can't be inferred from dot counts */}
      {visibleMembers.length > 0 && !notMember && <DensityMap members={visibleMembers} />}

      {/* Members list */}
      <View style={s.listCard}>
        <View style={s.listHead}>
          <Text ref={listTitle} accessibilityRole="header" testID="crew-list-title" style={s.listTitle}>
            {/* Nobody was counted yet, so no number: a crew that is still being read is not an empty one. */}
            {(loading || error) && members.length === 0 ? 'Crew members' : `${totalCount} crew member${totalCount !== 1 ? 's' : ''}`}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh crew map" onPress={() => { sharing.reload(); void refresh(); }} style={({ pressed }) => [s.round, pressed && s.pressed]}>
            <RefreshCw size={20} strokeWidth={2.3} color={brand.ink} />
          </Pressable>
        </View>

        <MenuFocusList order={members.map(m => m.userId)} fallback={listTitle}>
          {(loading || error) && members.length === 0 ? (
            <View style={s.center}>
              {error ? <Text style={s.errorText}>{error}</Text> : null}{loading ? <ActivityIndicator accessible accessibilityLabel="Loading crew" color={brand.ink} /> : null}
            </View>
          ) : members.length === 0 ? (
            <View style={s.emptyWrap}>
              <Text style={s.emptyTitle}>No crew members yet</Text>
              <Text style={s.emptySub}>Invite friends to your trip to see their approximate location here.</Text>
            </View>
          ) : (
            <View>{notMember ? <Text style={s.controlSub}>Join the trip to see the areas that they share.</Text> : null}{error ? <Text style={s.controlSub} accessibilityLiveRegion="polite">{error}</Text> : null}{arrivalsUnknown ? <Text style={s.controlSub} accessibilityLiveRegion="polite">Could not check who has arrived. Somebody may be there already.</Text> : null}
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
  wrap: { gap: 14, paddingHorizontal: SIDE, paddingTop: 18 },
  disabled: { ...tripCard.wrap, paddingVertical: 20, paddingHorizontal: 20 },
  disabledText: tripCard.body,
  controlsCard: { padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  controlRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  controlInfo: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  controlLabel: tripCard.title,
  controlSub: { ...tripCard.detail, marginTop: 2 },
  alert: { ...tripCard.body, color: brand.strong, marginVertical: 8 },
  waiting: { alignSelf: 'flex-start' },
  again: { minHeight: 44, justifyContent: 'center' },
  shareBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54, marginVertical: 14,
    paddingHorizontal: 20, paddingVertical: 14, borderRadius: 27, backgroundColor: brand.ink,
  },
  shareBtnText: { ...voice.button, color: brand.paper, flexShrink: 1, textAlign: 'center' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  listCard: { marginTop: 10 },
  listHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4 },
  listTitle: { ...voice.section, color: brand.ink, flex: 1 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  center: { paddingVertical: 20, alignItems: 'flex-start' },
  errorText: { ...tripCard.body, color: brand.strong },
  emptyWrap: { paddingVertical: 10 },
  emptyTitle: { ...voice.card, color: brand.ink },
  emptySub: { ...tripCard.body, marginTop: 2 },
});

const vs = StyleSheet.create({
  wrap: { marginTop: 22 },
  label: tripCard.title,
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: { ...tripCard.button, paddingHorizontal: 15 },
  chipActive: { backgroundColor: brand.ink },
  chipLabel: tripCard.buttonText,
  chipLabelActive: { color: brand.paper },
  sub: { ...tripCard.detail, marginTop: 10 },
});

/** The rings around the middle of the crew. They grow with the page, so they are drawn and not sized like a face. */
const CREW_MAP_RING_OUTER = 230;
const CREW_MAP_RING_INNER = 130;

const dm = StyleSheet.create({
  wrap: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  map: { height: 220, overflow: 'hidden' },
  ringOuter: {
    position: 'absolute', top: '50%', left: '50%', marginTop: -CREW_MAP_RING_OUTER / 2, marginLeft: -CREW_MAP_RING_OUTER / 2,
    width: CREW_MAP_RING_OUTER, height: CREW_MAP_RING_OUTER, borderRadius: CREW_MAP_RING_OUTER / 2,
    borderWidth: 1.5, borderColor: brand.inkLine,
  },
  ringInner: {
    position: 'absolute', top: '50%', left: '50%', marginTop: -CREW_MAP_RING_INNER / 2, marginLeft: -CREW_MAP_RING_INNER / 2,
    width: CREW_MAP_RING_INNER, height: CREW_MAP_RING_INNER, borderRadius: CREW_MAP_RING_INNER / 2,
    borderWidth: 1.5, borderColor: brand.inkLine, backgroundColor: brand.dark,
  },
  center: {
    position: 'absolute', top: '50%', left: '50%', marginTop: -dot.s10 / 2, marginLeft: -dot.s10 / 2,
    width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.accent,
  },
  clusterDot: {
    position: 'absolute', width: avatar.s42, height: avatar.s42, borderRadius: avatar.s42 / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  near: { backgroundColor: brand.ink, borderWidth: 2, borderColor: brand.paper },
  clusterText: { fontSize: 18, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  onDark: { color: brand.paper },
  cityText: { ...tripCardInk.title, position: 'absolute', top: 18, left: 20 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 8, paddingHorizontal: 20, paddingTop: 14 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: icon.s14, height: icon.s14, borderRadius: icon.s14 / 2 },
  legendText: { ...tripCardInk.body, fontSize: 15, lineHeight: 20 },
  note: { ...tripCardInk.detail, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },
});

/** For the trip screen when it cannot show the trip: this person's own share, as long as one may run, and Stop. */
export function OwnCrewShare({ tripId }: Pick<Props, 'tripId'>) {
  const viewer = usePrivateSurfaceKey();
  return <CurrentCrew key={JSON.stringify([viewer, tripId])} tripId={tripId} stopOnly />;
}
