/**
 * PlanCheckInView — check-in UI for accepted members at a geofenced meetup.
 * Shows location label, check-in button, distance/nearby text, and arrival status.
 * Never displays exact GPS coordinates.
 */
import React, { useState } from 'react'; import { showAlert } from '../../lib/showAlert.ts';
import { View, Text, StyleSheet } from 'react-native';
import { CheckCircle2, Clock, Navigation, Info } from 'lucide-react-native';
import { getCurrentGps } from '../../services/location.ts';
import { brand, corner } from '../../theme/brand.ts'; import { color } from '../../theme/tokens.ts';
import { SheetButton } from '../ui/SheetParts.tsx'; import { ArrivalMark, PlaceLines } from './planForm.tsx';
import { checkIn, type GeofenceData, type AttendanceStatus } from '../../services/geofence.ts'; import { errorCopy } from '../../lib/errorCopy.ts';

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
          'Location access needed',
          gps.error === 'permission_denied'
            ? 'Please allow location access so we can verify you are at the meetup.'
            : 'Could not get your location. Please try again.',
        );
        return;
      }

      const result = await checkIn(tripId, gps.lat, gps.lng);

      if (result.ok && result.status) {
        const newStatus = result.status as AttendanceStatus;
        setLocalStatus(newStatus);
        onStatusChange?.(newStatus);
        showAlert('Checked in!', errorCopy(result.message, 'You are checked in.'));
      } else {
        showAlert(
          result.reason === 'outside_radius' ? 'Not close enough' :
          result.reason === 'window_not_open' ? 'Too early' :
          result.reason === 'window_closed'   ? 'Check-in closed' :
          result.reason === 'suspicious_gps'  ? 'Location issue' : 'Check-in failed',
          errorCopy(result.message, 'You are not checked in. Please try again.'),
        );
      }
    } catch (e: any) {
      showAlert('There was a problem', errorCopy(e, 'Check-in failed'));
    } finally {
      setLoading(false);
    }
  };

  // Non-members see only the public preview card
  if (!isAcceptedMember) {
    return <PublicPreviewCard geofence={geofence} />;
  }

  // Window info
  const now = new Date();
  const windowOpen   = !geofence.checkInWindowStart || new Date(geofence.checkInWindowStart) <= now;
  const windowClosed = geofence.checkInWindowEnd   && new Date(geofence.checkInWindowEnd) < now;
  const canCheckIn = geofence.checkInRequired && !hasCheckedIn && windowOpen && !windowClosed;

  return (
    <View style={s.wrap}>
      {/* Location label */}
      {geofence.exactLocationRevealed ? (
        <PlaceLines
          name={geofence.locationLabel ?? geofence.locationName ?? 'Location shared'}
          detail={geofence.city ? `${geofence.neighborhood ? `${geofence.neighborhood}, ` : ''}${geofence.city}` : null}
        />
      ) : (
        <View style={s.line}>
          <Info size={22} strokeWidth={2.1} color={brand.ink} />
          <Text style={s.hidden}>{geofence.locationLabel ?? 'Exact meetup revealed after acceptance'}</Text>
        </View>
      )}

      {/* My arrival status */}
      <View style={s.status}>
        <Text style={s.quiet}>Your status</Text>
        <ArrivalMark status={localStatus} />
      </View>

      {/* Check-in window info */}
      {geofence.checkInRequired && (
        <View style={s.line}>
          <Clock size={18} strokeWidth={2.2} color={brand.secondary} />
          {windowClosed ? (
            <Text style={s.quiet}>Check-in window has closed</Text>
          ) : !windowOpen ? (
            <Text style={s.quiet}>
              Check-in opens {geofence.checkInWindowStart ? new Date(geofence.checkInWindowStart).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'soon'}
            </Text>
          ) : geofence.checkInWindowEnd ? (
            <Text style={s.quiet}>
              Check-in closes at {new Date(geofence.checkInWindowEnd).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </Text>
          ) : (
            <Text style={s.quiet}>Check-in is open</Text>
          )}
        </View>
      )}

      {/* Check-in button */}
      {geofence.checkInRequired && !hasCheckedIn && (
        <SheetButton
          icon={Navigation} label={windowClosed ? 'Check-in closed' : !windowOpen ? 'Check-in not open yet' : 'Check in now'}
          busy={loading} disabled={!canCheckIn || loading} onPress={() => { if (canCheckIn) void handleCheckIn(); }}
        />
      )}

      {hasCheckedIn && (
        <View style={s.line}>
          <CheckCircle2 size={24} strokeWidth={2.3} color={color.success} />
          <Text style={s.arrived}>You're checked in! See you there.</Text>
        </View>
      )}

      {/* Peer arrival status (if host allows it) */}
      {geofence.arrivalStatusVisible && (
        <Text style={s.quiet}>Arrival statuses are visible to all accepted members (no map pins).</Text>
      )}
    </View>
  );
}

// ── Public preview card ───────────────────────────────────────────────────────

function PublicPreviewCard({ geofence }: { geofence: GeofenceData }) {
  const previewText =
    geofence.publicPreviewLevel === 'city_only'   ? geofence.city ?? 'City not disclosed' :
    geofence.publicPreviewLevel === 'venue_tagged' ? (geofence.venueName ?? geofence.neighborhood ?? geofence.city ?? 'General area') :
    geofence.neighborhood ? `${geofence.neighborhood}${geofence.city ? `, ${geofence.city}` : ''}` :
    geofence.city ?? 'General area';

  return (
    <View style={s.wrap}>
      <PlaceLines name={previewText} detail={geofence.exactRevealLabel ?? 'Exact meetup revealed after acceptance'} />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  wrap: { gap: 16, padding: 20, borderRadius: corner.tile, backgroundColor: brand.soft },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  hidden: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, color: brand.ink },
  status: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  quiet: { flexShrink: 1, fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  arrived: { flex: 1, fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
});
