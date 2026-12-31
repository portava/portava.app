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
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { Check, CloudOff, Luggage } from 'lucide-react-native';
import { PortavaSheet } from '../../components/ui/PortavaSheet.tsx';
import { listMyTrips, type TripRow } from '../../services/trips.ts';
import { tripWindowEnded, tripExpiryTime } from '../../lib/tripCalendar.ts';
import { useNotificationScope } from '../../hooks/useNotificationScope.ts';
import { intentKey } from '../trips/shared/tripApi.ts';
import { completeTripRoster, getTripMembers, type FriendResult, tripInviteOutcome, type TripInviteReceipt, sendTripInvite } from '../../services/friends.ts';
import { brand, voice } from '../../theme/brand.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { formatTripDateRange } from '../../lib/tripDateFormat.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { DANGER } from '../../components/ui/formKit.tsx';
import { SHEET_PAD, SheetButton, SheetHeader, SheetMessage, SheetSkeleton } from '../../components/ui/SheetParts.tsx';
import { sceneFor } from '../../components/trips/TripPass.tsx';
import { trackTripInviteFromPassport } from './passportTelemetry.ts';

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
  const place = [tr.destinationCity, tr.destinationCountry].filter((x): x is string => !!x).join(', ');
  const dates = tr.startDate ? formatTripDateRange(tr.startDate, tr.endDate === tr.startDate ? null : tr.endDate).replace(' – ', ' to ') : null;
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
      setLoadError("Couldn't load your trips.");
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
  const name = subjectName?.trim() || 'this traveler';

  return (
    <PortavaSheet visible={visible} onClose={onClose} accessibilityLabel="Invite to trip" testID="trip-invite-picker">
      <SheetHeader title="Invite to a trip" subtitle={`Pick one of your trips to invite ${name} to.`} onClose={onClose} closeTestID="trip-invite-close" />

      {trips === null ? (
        <View testID="trip-invite-loading"><SheetSkeleton rows={3} round={false} label="Loading your trips" /></View>
      ) : loadError ? (
        <SheetMessage icon={CloudOff} failed title={loadError} action={{ label: 'Retry', onPress: () => void load(), testID: 'trip-invite-retry' }} />
      ) : openTrips.length === 0 ? (
        <SheetMessage
          icon={Luggage} testID="trip-invite-empty" title="No trips you can invite to"
          text={`Only trips you host can send invitations. Create a trip first, then invite ${name}.`}
        />
      ) : (
        <ScrollView style={s.list} contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>
          {openTrips.map((tr) => {
            const state = rows[tr.id] ?? 'idle';
            const done = state === 'invited' || state === 'already' || state === 'pending';
            const label = state === 'already' ? 'Already on trip' : state === 'pending' ? 'Already invited' : 'Invited';
            return (
              <View key={tr.id} style={s.row} testID={`trip-invite-row-${tr.id}`}>
                <CityPhoto {...(cityPhotoUri(tr.destinationCity) ? { city: tr.destinationCity } : { scene: sceneFor(tr.id) })} width={220} height={260} shade="none" style={s.photo} />
                <View style={s.words}>
                  <Text style={s.title}>{tr.title}</Text>
                  {tripMeta(tr) ? <Text style={s.meta}>{tripMeta(tr)}</Text> : null}
                  {state === 'failed' ? <Text style={s.failed}>Couldn't send. Try again.</Text> : null}
                  <SheetButton
                    small tone={done ? 'quiet' : state === 'check' ? 'ink' : 'main'} icon={done ? Check : undefined}
                    label={done ? label : state === 'check' ? 'Check guest list' : state === 'failed' ? 'Retry' : 'Invite'}
                    accessibilityLabel={done ? label : state === 'check' ? 'Check guest list' : `Invite to ${tr.title}`}
                    accessibilityState={{ disabled: state === 'sending' || done, busy: state === 'sending' }}
                    onPress={() => void handleInvite(tr)} disabled={state === 'sending' || done} busy={state === 'sending'}
                    testID={`trip-invite-btn-${tr.id}`} style={done ? s.settled : s.button}
                  />
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
    </PortavaSheet>
  );
}

const s = StyleSheet.create({
  list: { maxHeight: 460 },
  listContent: { paddingHorizontal: SHEET_PAD, paddingBottom: 12, gap: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  photo: { width: 92, height: 118, borderRadius: 22 },
  words: { flex: 1, gap: 2 },
  title: { ...voice.card, color: brand.ink },
  meta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  failed: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: DANGER },
  button: { marginTop: 8, minHeight: 44 },
  /** Done is told, not dimmed. */
  settled: { marginTop: 8, opacity: 1 },
});

export default TripInvitePickerSheet;
