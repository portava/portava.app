/**
 * BookingMilestoneMessage
 *
 * Rendered in place of TelegraphSystemNotice for system messages with
 * subtype starting with 'rent_buddy_'. Shows a centred milestone banner
 * with icon and label.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {
  CheckCircle, Clock, DollarSign, Navigation, MapPin,
  Star, AlertCircle, UserCheck, PlusCircle,
} from 'lucide-react-native';
import { say } from '../../features/telegraph/ui/look.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../../features/telegraph/theme/telegraphTheme.ts';

type MilestoneSubtype =
  | 'rent_buddy_confirmed'
  | 'rent_buddy_accepted'
  | 'rent_buddy_deposit_paid'
  | 'rent_buddy_started'
  | 'rent_buddy_route_approved'
  | 'rent_buddy_extra_time'
  | 'rent_buddy_completed'
  | 'rent_buddy_review_requested'
  | 'rent_buddy_cancelled'
  | 'rent_buddy_disputed';

interface MilestoneConfig {
  label: string;
  icon: React.ComponentType<{ size: number; color: string; strokeWidth?: number }>;
  /** It needs a look: the booking is off, or somebody disagrees about it. */
  look?: true;
}

const MILESTONE_MAP: Record<string, MilestoneConfig> = {
  rent_buddy_confirmed: { label: 'Booking confirmed', icon: CheckCircle },
  rent_buddy_accepted: { label: 'Buddy accepted', icon: UserCheck },
  rent_buddy_deposit_paid: { label: 'Deposit paid', icon: DollarSign },
  rent_buddy_started: { label: 'Meetup started', icon: MapPin },
  rent_buddy_route_approved: { label: 'Route approved', icon: Navigation },
  rent_buddy_extra_time: { label: 'Extra time added', icon: PlusCircle },
  rent_buddy_completed: { label: 'Booking completed', icon: CheckCircle },
  rent_buddy_review_requested: { label: 'Leave a review', icon: Star },
  rent_buddy_cancelled: { label: 'Booking cancelled', icon: AlertCircle, look: true },
  rent_buddy_disputed: { label: 'Booking disputed', icon: AlertCircle, look: true },
};

interface Props {
  subtype: string;
  body?: string;
}

export function BookingMilestoneMessage({ subtype, body }: Props) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const config = MILESTONE_MAP[subtype];
  const Icon = config?.icon ?? Clock;
  const label = body || config?.label || subtype.replace(/_/g, ' ');
  const ink = config?.look ? palette.danger : config ? palette.recvText : palette.mute;

  return (
    <View style={styles.wrap}>
      <View style={styles.milestone}>
        <Icon size={16} strokeWidth={2.3} color={ink} />
        <Text style={[styles.milestoneText, { color: ink }]}>{label}</Text>
      </View>
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { alignItems: 'center', paddingVertical: 10 },
  milestone: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '88%', backgroundColor: p.soft, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10 },
  milestoneText: { ...say.button, fontSize: 14, lineHeight: 18, flexShrink: 1 },
});
