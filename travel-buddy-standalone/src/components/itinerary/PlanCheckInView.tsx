/**
 * PlanCheckInView — check-in UI for accepted members at a geofenced meetup.
 * Shows location label, check-in button, distance/nearby text, and arrival status.
 * Never displays exact GPS coordinates.
 */
import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { MapPin, CheckCircle2, Clock, Navigation, Info } from 'lucide-react-native';
import { getCurrentGps } from '../../services/location.ts';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { checkIn, type GeofenceData, type AttendanceStatus } from '../../services/geofence.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import { formatTime, tr } from '../../i18n/index.ts';

// ── Status display ─────────────────────────────────────────────────────────────

const STATUS_CONFIG: Record<AttendanceStatus, { label: string; color: string; bg: string }> = {
  not_checked_in: { label: tr('itinerary.notCheckedIn'),      color: color.mute,    bg: color.haze },
  on_the_way:     { label: tr('itinerary.onTheWay'),           color: '#B07000',     bg: '#FFF8E7' },
  nearby:         { label: tr('itinerary.nearby'),               color: color.deep,    bg: '#E2EDF0' },
  arrived:        { label: tr('itinerary.arrived2'),            color: color.success, bg: '#E3F1EA' },
  late:           { label: tr('itinerary.arrivedLate'),        color: '#B07000',     bg: '#FFF8E7' },
  no_show:        { label: tr('itinerary.noShow'),              color: color.signal,  bg: '#FDEAEA' },
  left:           { label: tr('itinerary.left'),                 color: color.mute,    bg: color.haze },
};

// ── Props ─────────────────────────────────────────────────────────────────────

export interface PlanCheckInViewProps {
  tripId: string;
  geofence: GeofenceData;
  /** Whether this component is rendered for an accepted member. */
  isAcceptedMember: boolean;
  onStatusChange?: (newStatus: AttendanceStatus) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function PlanCheckInView({
  tripId, geofence, isAcceptedMember, onStatusChange,
}: PlanCheckInViewProps) {
  const [loading, setLoading] = useState(false);
  const [localStatus, setLocalStatus] = useState<AttendanceStatus>(
    (geofence.myCheckInStatus as AttendanceStatus) ?? 'not_checked_in',
  );

  const hasCheckedIn = localStatus === 'arrived' || localStatus === 'late';

  const handleCheckIn = async () => {
    setLoading(true);
    try {
      const gps = await getCurrentGps();
      if (!gps.granted || gps.lat == null || gps.lng == null) {
        showAlert(
          tr('itinerary.locationAccessNeeded'),
          gps.error === 'permission_denied'
            ? tr('itinerary.pleaseAllowLocationAccessSoWeCan')
            : tr('itinerary.couldNotGetLocationPleaseTryAgain'),
        );
        return;
      }

      const result = await checkIn(tripId, gps.lat, gps.lng);

      if (result.ok && result.status) {
        const newStatus = result.status as AttendanceStatus;
        setLocalStatus(newStatus);
        onStatusChange?.(newStatus);
        showAlert(tr('itinerary.checkedIn'), errorCopy(result.message, tr('itinerary.youAreCheckedIn')));
      } else {
        showAlert(
          result.reason === 'outside_radius' ? tr('itinerary.notCloseEnough') :
          result.reason === 'window_not_open' ? tr('itinerary.tooEarly') :
          result.reason === 'window_closed'   ? tr('itinerary.checkInClosed') :
          result.reason === 'suspicious_gps'  ? tr('itinerary.locationIssue') : tr('itinerary.checkInFailed'),
          errorCopy(result.message, tr('itinerary.youAreNotCheckedIn')),
        );
      }
    } catch (e: any) {
      showAlert(tr('common.error'), errorCopy(e, tr('itinerary.checkInFailed')));
    } finally {
      setLoading(false);
    }
  };

  // Non-members see only the public preview card
  if (!isAcceptedMember) {
    return <PublicPreviewCard geofence={geofence} />;
  }

  const cfg = STATUS_CONFIG[localStatus] ?? STATUS_CONFIG.not_checked_in;

  // Window info
  const now = new Date();
  const windowOpen   = !geofence.checkInWindowStart || new Date(geofence.checkInWindowStart) <= now;
  const windowClosed = geofence.checkInWindowEnd   && new Date(geofence.checkInWindowEnd) < now;
  const canCheckIn = geofence.checkInRequired && !hasCheckedIn && windowOpen && !windowClosed;

  return (
    <View style={s.wrap}>
      {/* Location label */}
      {geofence.exactLocationRevealed ? (
        <View style={s.locationCard}>
          <MapPin size={16} color={color.deep} />
          <View style={{ flex: 1 }}>
            <Text style={s.locationLabel}>{tr('itinerary.meetupLocation')}</Text>
            <Text style={s.locationValue}>{geofence.locationLabel ?? geofence.locationName ?? tr('itinerary.locationShared')}</Text>
            {geofence.city && <Text style={s.locationSub}>{geofence.neighborhood ? `${geofence.neighborhood}, ` : ''}{geofence.city}</Text>}
          </View>
        </View>
      ) : (
        <View style={s.hiddenCard}>
          <Info size={15} color={color.mute} />
          <Text style={s.hiddenText}>{geofence.locationLabel ?? tr('itinerary.exactMeetupRevealedAfterAcceptance')}</Text>
        </View>
      )}

      {/* My arrival status */}
      <View style={s.statusRow}>
        <Text style={s.statusHeading}>{tr('itinerary.yourStatus')}</Text>
        <View style={[s.statusChip, { backgroundColor: cfg.bg }]}>
          <Text style={[s.statusText, { color: cfg.color }]}>{cfg.label}</Text>
        </View>
      </View>

      {/* Check-in window info */}
      {geofence.checkInRequired && (
        <View style={s.windowRow}>
          <Clock size={13} color={color.mute} />
          {windowClosed ? (
            <Text style={s.windowText}>{tr('itinerary.checkWindowHasClosed')}</Text>
          ) : !windowOpen ? (
            <Text style={s.windowText}>
              {geofence.checkInWindowStart ? tr('itinerary.checkInOpens', { time: formatTime(geofence.checkInWindowStart, { hour: '2-digit', minute: '2-digit' }) }) : tr('itinerary.checkInOpensSoon')}
            </Text>
          ) : geofence.checkInWindowEnd ? (
            <Text style={s.windowText}>
              {tr('itinerary.checkInClosesAt', { time: formatTime(geofence.checkInWindowEnd, { hour: '2-digit', minute: '2-digit' }) })}
            </Text>
          ) : (
            <Text style={s.windowText}>{tr('itinerary.checkInIsOpen')}</Text>
          )}
        </View>
      )}

      {/* Check-in button */}
      {geofence.checkInRequired && !hasCheckedIn && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={windowClosed ? tr('itinerary.checkInClosed') : !windowOpen ? tr('itinerary.checkNotOpenYet') : tr('itinerary.checkInNow')}
          accessibilityState={{ busy: Boolean(loading) }}
          style={[s.checkInBtn, (!canCheckIn || loading) && s.checkInBtnDim]}
          onPress={canCheckIn ? handleCheckIn : undefined}
          disabled={!canCheckIn || loading}
        >
          {loading ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <>
              <Navigation size={16} color="#fff" />
              <Text style={s.checkInBtnText}>
                {windowClosed ? tr('itinerary.checkInClosed') : !windowOpen ? tr('itinerary.checkNotOpenYet') : tr('itinerary.checkInNow')}
              </Text>
            </>
          )}
        </Pressable>
      )}

      {hasCheckedIn && (
        <View style={s.arrivedRow}>
          <CheckCircle2 size={18} color={color.success} />
          <Text style={s.arrivedText}>{tr('itinerary.youreCheckedSeeThere')}</Text>
        </View>
      )}

      {/* Peer arrival status (if host allows it) */}
      {geofence.arrivalStatusVisible && (
        <Text style={s.peerNote}>{tr('itinerary.arrivalStatusesVisibleAllAcceptedMembers')}</Text>
      )}
    </View>
  );
}

// ── Public preview card ───────────────────────────────────────────────────────

function PublicPreviewCard({ geofence }: { geofence: GeofenceData }) {
  const previewText =
    geofence.publicPreviewLevel === 'city_only'   ? geofence.city ?? tr('itinerary.cityNotDisclosed') :
    geofence.publicPreviewLevel === 'venue_tagged' ? (geofence.venueName ?? geofence.neighborhood ?? geofence.city ?? tr('itinerary.generalArea')) :
    geofence.neighborhood ? `${geofence.neighborhood}${geofence.city ? `, ${geofence.city}` : ''}` :
    geofence.city ?? tr('itinerary.generalArea');

  return (
    <View style={s.publicCard}>
      <MapPin size={16} color={color.mute} />
      <View style={{ flex: 1 }}>
        <Text style={s.publicLabel}>{previewText}</Text>
        <Text style={s.publicSub}>{geofence.exactRevealLabel ?? tr('itinerary.exactMeetupRevealedAfterAcceptance')}</Text>
      </View>
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap:          { gap: 10, padding: space.md, backgroundColor: '#F8F7F4', borderRadius: radius.md },
  locationCard:  { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: '#E2EDF0', borderRadius: radius.sm, padding: 12 },
  locationLabel: { ...t.small, color: color.deep, fontWeight: '700' },
  locationValue: { ...t.body, color: color.ink, fontWeight: '600', marginTop: 2 },
  locationSub:   { ...t.small, color: color.mute, marginTop: 1 },
  hiddenCard:    { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: color.haze, borderRadius: radius.sm, padding: 12 },
  hiddenText:    { ...t.small, color: color.mute, flex: 1, lineHeight: 18 },
  statusRow:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  statusHeading: { ...t.small, color: color.mute, fontWeight: '600' },
  statusChip:    { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  statusText:    { ...t.small, fontWeight: '700' },
  windowRow:     { flexDirection: 'row', alignItems: 'center', gap: 6 },
  windowText:    { ...t.small, color: color.mute, flexShrink: 1 },
  checkInBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: color.deep, borderRadius: radius.md, padding: 13 },
  checkInBtnDim: { opacity: 0.5 },
  checkInBtnText:{ ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
  arrivedRow:    { flexDirection: 'row', alignItems: 'center', gap: 8 },
  arrivedText:   { ...t.body, color: color.success, fontWeight: '600', flexShrink: 1 },
  peerNote:      { ...t.small, color: color.faint, lineHeight: 16 },
  publicCard:    { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: color.haze, borderRadius: radius.sm, padding: 12 },
  publicLabel:   { ...t.body, color: color.ink, fontWeight: '600' },
  publicSub:     { ...t.small, color: color.mute, marginTop: 2 },
});
