/**
 * TripInvitePickerSheet — the viewer-side "Invite to trip" action (§3 primary
 * viewer actions · TABLE 29 `can_invite_trip` · §32 trip_invite_from_passport).
 *
 * The existing TripInviteSheet answers "who do I invite to THIS trip?" from a
 * trip page. This sheet is the inverse the Passport needs: "which of MY trips
 * do I invite THIS traveler to?". It lists the trips the viewer OWNS (the
 * server's `POST /trips/:tripId/invite` is owner-only, so listing anything else
 * would offer an action that is guaranteed to fail), sends the invite through
 * the same `sendTripInvite` the trip page uses, and reports the outcome inline
 * per row so several trips can be tried in one visit.
 *
 * The sheet is only ever mounted when the projection said `can_invite_trip`
 * (§30 — the server owns eligibility); it does not re-derive that. The
 * `trip_invite_from_passport` event fires once per SUCCESSFUL send (or an
 * idempotent "already invited/member" answer) — an invite that never reached
 * the server is not an initiated invite.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, ScrollView } from 'react-native';
import { CalendarPlus, Check, MapPin, X } from 'lucide-react-native';
import { PortavaSheet } from '../../components/ui/PortavaSheet.tsx';
import { listMyTrips, type TripRow } from '../../services/trips.ts';
import { tripWindowEnded, tripExpiryTime } from '../../lib/tripCalendar.ts';
import { useNotificationScope } from '../../hooks/useNotificationScope.ts';
import { intentKey } from '../trips/shared/tripApi.ts';
import { completeTripRoster, getTripMembers, type FriendResult, tripInviteOutcome, type TripInviteReceipt, sendTripInvite } from '../../services/friends.ts';
import { color, space, radius, type as t, icon } from '../../theme/tokens.ts';
import { trackTripInviteFromPassport } from './passportTelemetry.ts'; import { formatStoredDay, placeWithCountry, tr as trText } from '../../i18n/index.ts';

export interface TripInvitePickerSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The traveler being invited (the viewed Passport's user id). */
  subjectId: string;
  /** Display name for the sheet copy — never leaves the device. */
  subjectName?: string | null;
  /** The signed-in viewer — only trips they own are listed. */
  viewerUserId: string | null;
  /** Test/DI seams — default to the real services. */
  loadTrips?: () => Promise<TripRow[]>;
  invite?: (tripId: string, userId: string) => Promise<FriendResult<TripInviteReceipt>>;
  /** Where the sheet was opened from. Passport (the default) emits §32 trip_invite_from_passport; search (census G135) does not. */
  source?: 'passport' | 'search';
}

type RowState = 'idle' | 'sending' | 'invited' | 'already' | 'pending' | 'check' | 'failed';

const STATUS_CLOSED = new Set(['completed', 'cancelled', 'canceled', 'archived']);

/** Trips the viewer can actually invite to: owned, and not closed out. Pure. */
export function selectInvitableTrips(trips: TripRow[], viewerUserId: string | null): TripRow[] {
  if (!viewerUserId) return [];
  return trips
    .filter((tr) => tr.ownerId === viewerUserId)
    .filter((tr) => !tripWindowEnded(tr) && !STATUS_CLOSED.has(String(tr.status ?? '').toLowerCase()));
}

function tripMeta(tr: TripRow): string {
  const place = placeWithCountry(tr.destinationCity, tr.destinationCountry);
  const dates = tr.startDate ? (tr.endDate && tr.endDate !== tr.startDate ? `${formatStoredDay(tr.startDate)} – ${formatStoredDay(tr.endDate)}` : formatStoredDay(tr.startDate)) : null;
  return [place, dates].filter(Boolean).join(' · ');
}

export function TripInvitePickerSheet(props: TripInvitePickerSheetProps) {
  if (!props.visible || !props.viewerUserId || !props.subjectId || props.viewerUserId === props.subjectId) return null;
  return <InviteForTraveler key={JSON.stringify([props.viewerUserId,props.subjectId,props.source])} {...props} />;
}

function InviteForTraveler({
  visible,
  onClose,
  subjectId,
  subjectName,
  viewerUserId,
  loadTrips,
  invite,
  source = 'passport',
}: TripInvitePickerSheetProps) {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});

  const scope = useNotificationScope();
  const origin = useRef(scope).current;
  const allowed = origin === scope && scope.owner?.ownerId === viewerUserId && scope.isCurrent();
  const sequence = useRef(0);
  const busy = useRef(new Set<string>());
  const settled = useRef(new Set<string>());
  const uncertain = useRef(new Set<string>());
  const keys = useRef(new Map<string,string>());
  const [now, setNow] = useState(Date.now);

  useEffect(() => { if (!allowed) onClose(); }, [allowed, onClose]);
  const load = useCallback(async () => {
    if (!allowed || !origin.isCurrent()) return;
    const ticket = ++sequence.current;
    const current = () => ticket === sequence.current && origin.isCurrent();
    setLoadError(null);
    setTrips(null);
    try {
      const all = await (loadTrips ? loadTrips() : listMyTrips({isCurrent: current}));
      if (current()) setTrips(selectInvitableTrips(all, viewerUserId));
    } catch {
      if (!current()) return;
      setLoadError(trText('trips.couldntLoadYourTrips'));
      setTrips([]);
    }
  }, [allowed, origin, loadTrips, viewerUserId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const next = (trips ?? []).reduce((t, trip) => {
      const end = tripExpiryTime(trip);
      return end && end > now ? Math.min(end,t) : t;
    }, Infinity);
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1, next - Date.now())));
    return () => clearTimeout(timer);
  }, [trips, now]);

  async function handleInvite(trip: TripRow) {
    const tripId = trip.id;
    const ticket = sequence.current;
    const current = () => ticket === sequence.current && origin.isCurrent() && !tripWindowEnded(trip);
    if (!current() || busy.current.has(tripId) || settled.current.has(tripId)) return;
    busy.current.add(tripId);
    setRows(r => ({ ...r, [tripId]: 'sending' }));
    let next: RowState = 'check';
    try {
      if (uncertain.current.has(tripId)) {
        const result = await getTripMembers(tripId, {isCurrent: current});
        if (!current()) return;
        if (result.ok && completeTripRoster(result.data)) {
          next = result.data.members.some(m => m.id === subjectId) ? 'already'
            : result.data.invited.some(m => m.id === subjectId) ? 'pending' : 'idle';
        }
      } else {
        const key = keys.current.get(tripId) ?? intentKey('invite');
        keys.current.set(tripId, key);
        const res = await (invite ? invite(tripId, subjectId) : sendTripInvite(tripId, subjectId, current, key));
        if (!current()) return;
        const outcome = res.ok ? tripInviteOutcome(res.data,tripId,subjectId) : 'unknown';
        if (outcome !== 'unknown') {
          next = outcome === 'created' ? 'invited' : outcome === 'member' ? 'already' : 'pending';
          if (source === 'passport') trackTripInviteFromPassport(subjectId);
        } else if (!res.ok && (res.errorKind === 'invalid_payload' || res.errorKind === 'not_found'
          || res.errorKind === 'forbidden' || res.errorKind === 'unauthenticated')) {
          next = 'failed';
        }
      }
    } catch { /* Reconcile an uncertain outcome before offering another send. */ }
    finally { busy.current.delete(tripId); }
    if (!current()) return;
    if (next === 'check') uncertain.current.add(tripId);
    else uncertain.current.delete(tripId);
    if (next === 'invited' || next === 'already' || next === 'pending') settled.current.add(tripId);
    setRows(r => ({ ...r, [tripId]: next }));
  }

  if (!allowed) return null;
  const openTrips = trips?.filter(trip => !tripWindowEnded(trip, now)) ?? [];
  const name = subjectName?.trim() || trText('trips.thisTraveler');

  return (
    <PortavaSheet visible={visible} onClose={onClose} accessibilityLabel={trText('trips.inviteToTrip')} testID="trip-invite-picker">
      <View style={s.header}>
        <View style={s.titleRow}>
          <CalendarPlus size={icon.s18} color={color.ink} />
          <Text style={s.title}>{trText('trips.inviteToATrip')}</Text>
        </View>
        <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={trText('common.close')} testID="trip-invite-close">
          <X size={icon.s20} color={color.ink} />
        </Pressable>
      </View>
      <Text style={s.sub}>{trText('trips.pickOneTripsInvite', { name })}</Text>

      {trips === null ? (
        <View style={s.center} testID="trip-invite-loading"><ActivityIndicator color={color.signal} /></View>
      ) : loadError ? (
        <View style={s.center}>
          <Text style={s.emptyText}>{loadError}</Text>
          <Pressable style={s.retryBtn} onPress={() => void load()} accessibilityRole="button" testID="trip-invite-retry">
            <Text style={s.retryText}>{trText('common.retry')}</Text>
          </Pressable>
        </View>
      ) : openTrips.length === 0 ? (
        <View style={s.center} testID="trip-invite-empty">
          <Text style={s.emptyTitle}>{trText('trips.noTripsCanInvite')}</Text>
          <Text style={s.emptyText}>{trText('trips.onlyTripsHostCanSendInvitationsCreate', { name })}</Text>
        </View>
      ) : (
        <ScrollView style={s.list} contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
          {openTrips.map((tr) => {
            const state = rows[tr.id] ?? 'idle';
            const done = state === 'invited' || state === 'already' || state === 'pending';
            const label = state === 'already' ? trText('trips.alreadyOnTrip') : state === 'pending' ? trText('trips.alreadyInvited') : trText('trips.invited');
            return (
              <View key={tr.id} style={s.row} testID={`trip-invite-row-${tr.id}`}>
                <View style={s.rowIcon}><MapPin size={icon.s16} color={color.ink} /></View>
                <View style={s.rowText}>
                  <Text style={s.rowTitle} numberOfLines={1}>{tr.title}</Text>
                  {tripMeta(tr) ? <Text style={s.rowMeta} numberOfLines={1}>{tripMeta(tr)}</Text> : null}
                  {state === 'failed' ? <Text style={s.rowError}>{trText('trips.couldntSendTryAgain')}</Text> : null}
                </View>
                <Pressable
                  style={[s.inviteBtn, done && s.inviteBtnDone]}
                  onPress={() => void handleInvite(tr)}
                  disabled={state === 'sending' || done}
                  accessibilityRole="button"
                  accessibilityLabel={done ? label : state === 'check' ? trText('trips.checkGuestList') : trText('trips.inviteTo', { title: tr.title })}
                  testID={`trip-invite-btn-${tr.id}`}
                >
                  {state === 'sending' ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : done ? (
                    <>
                      <Check size={icon.s14} color={color.ink} />
                      <Text style={s.inviteBtnDoneText}>{label}</Text>
                    </>
                  ) : (
                    <Text style={s.inviteBtnText}>{state === 'check' ? trText('trips.checkGuestList') : state === 'failed' ? trText('common.retry') : trText('common.invite')}</Text>
                  )}
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
      )}
    </PortavaSheet>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.xs,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexShrink: 1 },
  title: { ...t.title, color: color.ink, fontWeight: '800', flexShrink: 1 },
  sub: { ...t.small, color: color.mute, paddingHorizontal: space.lg, paddingBottom: space.sm },
  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: space.xl, paddingHorizontal: space.lg, gap: space.sm },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptyText: { ...t.small, color: color.mute, textAlign: 'center' },
  retryBtn: { marginTop: space.xs, paddingVertical: 8, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: color.ink },
  retryText: { ...t.small, color: '#fff', fontWeight: '700' },
  list: { maxHeight: 420 },
  listContent: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.sm },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    padding: space.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paper,
  },
  rowIcon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: color.haze },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { ...t.bodyStrong, color: color.ink },
  rowMeta: { ...t.small, color: color.mute },
  rowError: { ...t.small, color: '#B91C1C' },
  inviteBtn: {
    minWidth: 76, minHeight: 36, paddingHorizontal: 12,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
    borderRadius: radius.pill, backgroundColor: color.ink,
  },
  inviteBtnDone: { backgroundColor: color.haze },
  inviteBtnText: { ...t.small, color: '#fff', fontWeight: '700', flexShrink: 1 },
  inviteBtnDoneText: { ...t.small, color: color.ink, fontWeight: '700', flexShrink: 1 },
});

export default TripInvitePickerSheet;
