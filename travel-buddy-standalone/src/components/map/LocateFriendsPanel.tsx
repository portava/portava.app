/**
 * LocateFriendsPanel — the §12 "Locate My Friends" panel.
 *
 * WHAT §12 ASKS THIS SCREEN TO SHOW
 * =================================
 *   - the group's members, each at whatever rung of the fallback chain is
 *     actually answering ("Nearby ~40-80m", "Last seen 3m ago",
 *     "Checkpoint: Food Court"),
 *   - that the session is TEMPORARY, by showing the time it has left,
 *   - an explicit way out (Leave, or End for everyone),
 *   - and, per §28, an honest degraded/offline indicator when a lower rung is
 *     answering rather than a live fix.
 *
 * All of the judgement lives in `features/map/presence/locateFriends.ts`. This
 * file renders what that module decided and adds nothing: it never reads a
 * coordinate, never formats a distance, and never decides whether an avatar may
 * be drawn — `MemberPresenceMarker` asks `mayRenderIdentity` for that. A privacy
 * rule that a component could re-derive is a privacy rule with two
 * implementations, and the second one is always the one that leaks.
 *
 * TWO SOURCES, ONE RENDERER
 * =========================
 * The panel renders from props (`session` + `members`, resolved locally through
 * `resolveMember`) OR from the server, by passing `live`. In live mode
 * `services/locateFriends.ts` owns the session: it polls the group, publishes
 * this device's position at whatever §12 rung is answering, and — critically —
 * stops both of those the moment this component unmounts or the session ends.
 * An interval that outlives the screen and keeps publishing somebody's location
 * after they closed it is the worst bug this file can have, so the effect that
 * starts the sync is the same effect that stops it, with nothing else able to
 * keep it alive.
 *
 * The panel does NOT re-derive anything the server already decided (§19): a
 * live member arrives as an already-resolved `LocateMemberState` and goes
 * straight to `describeMember`. `resolveMember` runs only on the props path.
 *
 * LEAVE IS NEVER GATED. In live mode the Leave control renders unconditionally
 * — including when the session reads as unavailable or ended, which is exactly
 * the state someone must be able to get out of. The DELETE route it calls is
 * the one server handler that ignores `locate_friends_enabled`, for the same
 * reason: a capability switch must not be able to strand an opted-in member.
 *
 * Dark-mode first (§4): near-black/navy chrome, translucent rounded card,
 * large touch targets.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TripNearbyCard } from '../../features/trips/crew/TripNearbyCard.tsx';
import { View, Text, Pressable, ScrollView, StyleSheet, AppState } from 'react-native';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { Users, Clock, WifiOff, LogOut, CircleSlash } from 'lucide-react-native';

import { color, radius, avatar } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapInk } from './mapLook.ts';
import { MAP_SHEET_PAD, MapSheetButton, MapSheetGrip, MapSheetHeader, MapSheetMessage, mapSheet } from './MapSheetParts.tsx'; import { SheetEnd } from '../ui/SheetParts.tsx';
import { MemberPresenceMarker } from './CheckpointPin.tsx';
import {
  describeMember,
  describeSessionRemaining,
  isActive,
  resolveMember,
  unsupportedRungs,
  RUNG_POLICY,
  type LocateMemberInput,
  type LocateMemberState,
  type LocateSession,
  type LocateSignal,
  type MemberDisplayState,
} from '../../features/map/presence/locateFriends.ts';
import {
  CURRENT_STACK_CAPABILITIES,
  type PrecisionGrant,
  type PresenceCapabilities,
  type PrivacyClass,
} from '../../features/map/presence/presenceLadder.ts';
import {
  IDLE_LIVE_STATE,
  createLocateFriendsSync,
  memberSnapshotToState,
  toLocateSession,
  type LocateFriendsLiveState,
  type LocateFriendsSync,
  type LocateFriendsTransport,
} from '../../services/locateFriends.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

/** How often the countdown re-renders. A minute-resolution label needs no more. */
const TICK_MS = 15_000;

/**
 * Everything the panel needs to drive a real session.
 *
 * Passing this switches the panel to live mode: `session` and `members` are
 * ignored and the panel owns the read poll, the publish poll and the Leave
 * call for as long as it is mounted.
 */
export interface LocateFriendsLiveConfig {
  /** The server session id. */
  sessionId: string;
  /**
   * The viewer's own member id. REQUIRED, because the server excludes the
   * viewer from `members` — without it a valid solo session would look like a
   * session with nobody in it, which `createLocateSession` rejects.
   */
  viewerMemberId: string;
  /**
   * Sample this device's position for the publish tick. Return `null` to
   * publish nothing this tick. Omit entirely to read without ever publishing.
   */
  sampleSignal?: () => LocateSignal | null | Promise<LocateSignal | null>;
  /** The viewer's grant. Absent ⇒ §23's ungranted `approximate` ceiling. */
  grant?: PrecisionGrant | null;
  /** Screen focus. Backgrounding always pauses independently. */
  active?: boolean;
  /** Test/preview seam. */
  transport?: Partial<LocateFriendsTransport> | null;
}

export interface LocateFriendsPanelProps {
  /**
   * The validated session. `null` renders the "no session" state.
   * Ignored when `live` is set — the server's summary is used instead.
   */
  session?: LocateSession | null;
  /** Ignored when `live` is set. */
  members?: readonly LocateMemberInput[];
  /** Drive the panel from the real §12 endpoints. See `LocateFriendsLiveConfig`. */
  live?: LocateFriendsLiveConfig | null;
  /** The viewer, so the panel can offer Leave rather than End for everyone. */
  viewerMemberId?: string | null;
  /** Device capabilities; drives the §28/§66 "what is unavailable" line. */
  capabilities?: PresenceCapabilities;
  /** Any further ceiling in force (viewer preference, §24 suppression). */
  additionalBounds?: readonly PrivacyClass[];
  /** Injectable clock, for tests and for previews. */
  now?: number;
  onSelectMember?: (memberId: string) => void;
  /** The viewer leaves; the session continues for everyone else. */
  onLeave?: () => void;
  /** The session ends for the whole group. */
  onEndSession?: () => void;
  onStartSession?: () => void;
  testID?: string;
}

/**
 * Own the sync for exactly as long as the panel is mounted.
 *
 * The effect that starts it is the effect that stops it, and `stop()` is
 * idempotent, so there is no path — re-render, prop change, session end,
 * unmount — that leaves an interval publishing a location behind a closed
 * screen. The sync itself also stops on `unavailable` and on an expired
 * session; the cleanup here is the backstop, not the only stop.
 */
function useLocateFriendsLive(
  live: LocateFriendsLiveConfig | null | undefined,
  capabilities: PresenceCapabilities,
): { state: LocateFriendsLiveState; sync: LocateFriendsSync | null } {
  const [state, setState] = useState<LocateFriendsLiveState>(IDLE_LIVE_STATE);
  const syncRef = useRef<LocateFriendsSync | null>(null);
  const [, force] = useState(0);

  // The sampler, the grant and the capabilities are read through refs and
  // getters so a caller passing an inline arrow function or an inline
  // capabilities object does not tear the sync down and rebuild it — and
  // therefore does not restart the publish clock — on every render. Only the
  // session id (and whether a sampler exists at all) can rebuild it.
  const configRef = useRef(live);
  configRef.current = live;
  const capsRef = useRef(capabilities);
  capsRef.current = capabilities;

  const sessionId = live?.sessionId ?? null;
  const publishes = Boolean(live?.sampleSignal);
  const active = live?.active !== false;
  const viewerMemberId = live?.viewerMemberId;

  useEffect(() => {
    const owner = currentDiscoveryScope();
    if (!sessionId || owner.viewer !== `u:${viewerMemberId}`) {
      syncRef.current = null;
      setState(IDLE_LIVE_STATE);
      return undefined;
    }
    let alive = true;
    let foreground = AppState.currentState === 'active';
    const sync = createLocateFriendsSync({
      sessionId,
      onChange: next => { if (alive && active && foreground && isCurrentDiscoveryScope(owner)) setState(next); },
      sampleSignal: publishes
        ? () => configRef.current?.sampleSignal?.() ?? null
        : undefined,
      get grant() {
        return configRef.current?.grant ?? null;
      },
      get capabilities() {
        return capsRef.current;
      },
      get transport() {
        return configRef.current?.transport ?? null;
      },
    });
    syncRef.current = sync;
    force((n) => n + 1);
    const reconcile = () => {
      if (alive && active && foreground && isCurrentDiscoveryScope(owner)) sync.start();
      else { sync.stop(); setState(IDLE_LIVE_STATE); }
    };
    const appState = AppState.addEventListener('change', state => {
      foreground = state === 'active';
      if (foreground) reconcile();
      else { sync.stop(); setState(IDLE_LIVE_STATE); }
    });
    const unsubscribeOwner = onDiscoveryScopeChange(reconcile);
    reconcile();
    // The one cleanup that matters: an interval must never outlive the screen.
    return () => {
      alive = false; appState.remove(); unsubscribeOwner();
      sync.stop();
      syncRef.current = null;
    };
  }, [sessionId, publishes, active, viewerMemberId]);

  return { state, sync: syncRef.current };
}

const NO_MEMBERS: readonly LocateMemberInput[] = Object.freeze([]);

export function LocateFriendsPanel({
  session = null,
  members = NO_MEMBERS,
  live = null,
  viewerMemberId = null,
  capabilities = CURRENT_STACK_CAPABILITIES,
  additionalBounds,
  now: nowProp,
  onSelectMember,
  onLeave,
  onEndSession,
  onStartSession,
  testID,
}: LocateFriendsPanelProps) {
  const [tick, setTick] = useState(() => nowProp ?? Date.now());
  const now = nowProp ?? tick;

  useEffect(() => {
    if (nowProp != null) return undefined;
    const id = setInterval(() => setTick(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [nowProp]);

  const { state: liveState, sync } = useLocateFriendsLive(live, capabilities);
  const viewerId = live?.viewerMemberId ?? viewerMemberId;

  // In live mode the session model is rebuilt from the server summary through
  // `createLocateSession`, so §12's "temporary and auto-expiring" is enforced on
  // this path too rather than assumed because the server said so.
  const liveSession = useMemo(() => {
    if (!live || liveState.status !== 'ok') return null;
    const built = toLocateSession(liveState, live.viewerMemberId, now);
    return built.ok ? built.session : null;
  }, [live, liveState, now]);

  const effectiveSession = live ? liveSession : session;
  const active = isActive(effectiveSession, now);

  const rows = useMemo(() => {
    const empty = [] as Array<{ state: LocateMemberState; display: MemberDisplayState }>;
    if (live) {
      // §19: the server already resolved these. Re-running `resolveMember` here
      // would be a second implementation of the same privacy rule.
      return liveState.members.map((snapshot) => {
        const state = memberSnapshotToState(snapshot);
        return { state, display: describeMember(state) };
      });
    }
    if (!session) return empty;
    return members.map((m) => {
      const state = resolveMember(session, m, now, { capabilities, additionalBounds });
      return { state, display: describeMember(state) };
    });
  }, [live, liveState, session, members, now, capabilities, additionalBounds]);

  const missingRungs = useMemo(() => unsupportedRungs(capabilities), [capabilities]);
  const anyDegraded = rows.some((r) => r.display.degraded);
  const anyOffline = rows.some((r) => r.state.resolved.offline);
  const isStale = live ? liveState.stale : false;

  // LEAVE IS NOT GATED. In live mode it is always offered, whatever the session
  // reads as — including `unavailable`, which is precisely the state someone
  // could otherwise be stranded in.
  const leaveHandler = useCallback(() => {
    if (sync) void sync.leave();
    onLeave?.();
  }, [sync, onLeave]);
  const showLeave = Boolean(live) || Boolean(onLeave);

  if (!effectiveSession || !active) {
    const endedCopy = live
      ? liveState.status === 'unavailable'
        ? // ONE honest line for every cause. The server refuses to say which,
          // and reconstructing the difference here would rebuild the oracle.
          'This session is not available. If you were sharing, you have stopped.'
        : liveState.status === 'ok'
          ? 'This session has ended. Locations are no longer shared.'
          : 'Finding your group…'
      : session
        ? 'This session has ended. Locations are no longer shared.'
        : 'Start a temporary, group-only session to find each other. It expires on its own.';
    return (
      <View style={s.card} testID={testID}>
        <MapSheetGrip />
        <MapSheetHeader title="Locate My Friends" />
        <MapSheetMessage style={s.pad} icon={Users} failed={live ? liveState.status === 'unavailable' : false} title={endedCopy} />
        <View style={s.footer}>
          {onStartSession && !live ? (
            <MapSheetButton style={s.footerBtn} label="Start a session" onPress={onStartSession} accessibilityLabel="Start a Locate My Friends session" />
          ) : null}
          {/* Always reachable — see the file header. */}
          {showLeave ? (
            <MapSheetButton style={s.footerBtn} tone="quiet" icon={LogOut} label="Leave" onPress={leaveHandler} accessibilityLabel="Leave this session" />
          ) : null}
        </View>
        <SheetEnd />
      </View>
    );
  }

  const remaining = describeSessionRemaining(effectiveSession, now);

  return (
    <View style={s.card} testID={testID}>
      {/* Header — who, and for how much longer. */}
      <MapSheetGrip />
      <MapSheetHeader
        title={effectiveSession.label ?? 'Locate My Friends'}
        subtitle={`${effectiveSession.optedInMemberIds.length} sharing · group only`}
        right={(
          <View style={s.timerChip} accessibilityLabel={remaining}>
            <Clock size={16} color={brand.ink} strokeWidth={2.5} />
            <Text style={s.timerLabel}>{remaining}</Text>
          </View>
        )}
      />

      {/*
        §28 degraded / offline indicator. Shown whenever a lower rung answers —
        and, in live mode, whenever the last poll failed. A stale list that
        looks current is the failure §37 calls out ("do not let stale claims
        remain visually live"), so the staleness is said out loud rather than
        being handled by silently emptying the list.
      */}
      {(isStale || anyDegraded || anyOffline || missingRungs.length > 0) && (
        <View style={s.degradedBanner} accessibilityRole="alert">
          <WifiOff size={19} color={color.warn} strokeWidth={2.3} />
          <Text style={s.degradedText}>
            {isStale
              ? 'Cannot reach the group right now. Showing the last update received.'
              : anyOffline
                ? 'Some people are not reachable right now. Showing their last known state.'
                : anyDegraded
                  ? 'Reduced accuracy: showing approximate positions and checkpoints.'
                  : `Unavailable on this device: ${missingRungs
                      .map((r) => RUNG_POLICY[r].estimateState)
                      .join(', ')}.`}
          </Text>
        </View>
      )}

      {/* Members. */}
      <ScrollView keyboardShouldPersistTaps="handled"
        style={s.list}
        contentContainerStyle={s.listContent}
        showsVerticalScrollIndicator={false}
      >
        {rows.length === 0 ? (
          <Text style={mapSheet.lead}>
            {isStale
              ? 'No update yet. Trying again.'
              : 'Nobody else has joined this session yet.'}
          </Text>
        ) : (
          rows.map(({ state, display }) => (
            <MemberRow
              key={state.memberId}
              state={state}
              display={display}
              isViewer={state.memberId === viewerId}
              onPress={onSelectMember ? () => onSelectMember(state.memberId) : undefined}
            />
          ))
        )}
        {live?.active !== false && liveState.status === 'ok' && liveState.session?.groupScopeKind === 'trip' ? <TripNearbyCard tripId={liveState.session.groupScopeId} /> : null}
      </ScrollView>

      {/*
        The way out. §12: temporary, and endable at any moment. In live mode
        Leave renders unconditionally — no flag, no capability, no status check
        stands between an opted-in member and revocation.
      */}
      <View style={s.footer}>
        {showLeave ? (
          <MapSheetButton style={s.footerBtn} tone="quiet" icon={LogOut} label="Leave" onPress={leaveHandler} accessibilityLabel="Leave this session" />
        ) : null}
        {onEndSession ? (
          <MapSheetButton style={s.footerBtn} tone="danger" icon={CircleSlash} label="End for everyone" onPress={onEndSession} accessibilityLabel="End this session for everyone" />
        ) : null}
      </View>
      <SheetEnd />
    </View>
  );
}

function MemberRow({
  state,
  display,
  isViewer,
  onPress,
}: {
  state: LocateMemberState;
  display: MemberDisplayState;
  isViewer: boolean;
  onPress?: () => void;
}) {
  const name = state.displayName ?? 'Group member';
  const body = (
    <View style={s.row}>
      <MemberPresenceMarker member={state} size={avatar.s46} />
      <View style={s.rowText}>
        <Text style={s.rowName}>
          {name}
          {isViewer ? ' (you)' : ''}
        </Text>
        <Text
          style={[s.rowState, display.kind === 'not_sharing' && s.rowStateMuted]}
        >
          {display.text}
        </Text>
      </View>
      {display.degraded && display.kind !== 'not_sharing' ? (
        <View style={s.rowBadge} accessibilityLabel="Reduced accuracy">
          <Text style={s.rowBadgeLabel}>Approx.</Text>
        </View>
      ) : null}
    </View>
  );

  if (!onPress) return body;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}${isViewer ? ' (you)' : ''}: ${display.text}`} accessibilityValue={spokenValue(display.degraded && display.kind !== 'not_sharing' && 'Reduced accuracy')}
    >
      {body}
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: { ...mapSheet.page, zIndex: 25 }, // in front of the map's card of nearby places (10) and its zoom buttons (20)
  pad: { paddingHorizontal: MAP_SHEET_PAD },
  timerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: avatar.s36,
    marginTop: 4,
    paddingHorizontal: 13,
    borderRadius: radius.pill,
    backgroundColor: mapInk.words,
  },
  timerLabel: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },

  degradedBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
    marginHorizontal: MAP_SHEET_PAD,
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(200,133,26,0.18)',
  },
  degradedText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.15, color: mapInk.words, flex: 1 },

  list: { maxHeight: 320 },
  listContent: { gap: 4, paddingHorizontal: MAP_SHEET_PAD },

  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 8 },
  rowText: { flex: 1, minWidth: 0 },
  rowName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: mapInk.words },
  rowState: { ...mapSheet.text, marginTop: 1 },
  /** Not sharing: quieter than a state, and still 4.5:1. */
  rowStateMuted: { color: '#8D959F' },
  rowBadge: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: radius.pill, borderWidth: 1.5, borderStyle: 'dashed', borderColor: mapInk.quiet },
  rowBadgeLabel: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: mapInk.words },

  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: MAP_SHEET_PAD, paddingTop: 16 },
  footerBtn: { flexGrow: 1, flexBasis: 130 },
});

export default LocateFriendsPanel;
