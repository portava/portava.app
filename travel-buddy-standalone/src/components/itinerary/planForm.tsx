/** What the sheets about a plan share: the row of a choice, the row of a switch, the kind of a plan, and how somebody's arrival reads. */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  Car, CheckCircle2, ChevronDown, ChevronUp, Circle, Clock, LogOut, MapPin, Navigation, XCircle, type LucideIcon,
} from 'lucide-react-native';
import type { AttendanceStatus } from '../../services/geofence.ts';
import type { TripPlanCategory } from '../../types/models.ts';
import { brand } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { RadioMark, SettingsSwitch } from '../settings/SettingsUI.tsx';
import { choice, field } from '../ui/formKit.tsx';

export const PLAN_KINDS: { value: TripPlanCategory; label: string }[] = [
  { value: 'activity',      label: 'Activity' },
  { value: 'dining',        label: 'Dining' },
  { value: 'accommodation', label: 'Stay / Accommodation' },
  { value: 'transport',     label: 'Transport' },
  { value: 'meeting_point', label: 'Meetup / Meeting point' },
  { value: 'free_time',     label: 'Free time' },
  { value: 'other',         label: 'Other' },
];

export function FormLabel({ children, optional }: { children: string; optional?: boolean }) {
  return <Text style={[field.label, s.label]}>{children}{optional ? <Text style={s.optional}> (optional)</Text> : null}</Text>;
}

/** The kind of a plan: one box that opens into every kind. `shown` is its name where it is none of these. */
export function KindField({ value, shown, onChange, role = 'button', spoken }: {
  value: TripPlanCategory; shown: string; onChange: (kind: TripPlanCategory) => void; role?: 'button' | 'radio'; spoken?: string;
}) {
  const [open, setOpen] = useState(false);
  const Arrow = open ? ChevronUp : ChevronDown;
  return (
    <>
      <Pressable
        accessibilityRole="button" accessibilityLabel={spoken ?? shown} accessibilityState={{ expanded: open }} aria-expanded={open}
        style={({ pressed }) => [field.box, field.row, open && field.on, pressed && s.pressed]} onPress={() => setOpen(!open)}
      >
        <Text style={[field.text, s.grow]}>{shown}</Text>
        <Arrow size={21} strokeWidth={2.4} color={brand.ink} />
      </Pressable>
      {open ? (
        <View style={[choice.row, s.kinds]}>
          {PLAN_KINDS.map((kind) => {
            const on = kind.value === value;
            return (
              <Pressable
                key={kind.value} accessibilityRole={role} accessibilityState={role === 'radio' ? { checked: on } : { selected: on }}
                aria-checked={role === 'radio' ? on : undefined} aria-pressed={role === 'radio' ? undefined : on}
                style={({ pressed }) => [choice.chip, on && choice.on, pressed && choice.pressed]}
                onPress={() => { onChange(kind.value); setOpen(false); }}
              >
                <Text style={[choice.text, on && choice.textOn]}>{kind.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </>
  );
}

/** One of several answers that each need a sentence. */
export function OptionRow({ label, detail, on, onPress, icon: Icon }: { label: string; detail: string; on: boolean; onPress: () => void; icon?: LucideIcon }) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ selected: on }} aria-pressed={on} onPress={onPress}
      style={({ pressed }) => [s.option, on && s.optionOn, pressed && s.pressed]}
    >
      {Icon ? <Icon size={24} strokeWidth={2.1} color={on ? brand.paper : brand.ink} /> : null}
      <View style={s.grow}>
        <Text style={[s.name, on && s.nameOn]}>{label}</Text>
        <Text style={[s.detail, on && s.detailOn]}>{detail}</Text>
      </View>
      <RadioMark on={on} />
    </Pressable>
  );
}

/** `spoken`: the name of the switch, where it differs from what is written. */
export function SwitchRow({ label, detail, spoken, value, onChange }: { label: string; detail?: string; spoken?: string; value: boolean; onChange: (on: boolean) => void }) {
  return (
    <View style={s.switchRow}>
      <View style={s.grow}>
        <Text style={s.name}>{label}</Text>
        {detail ? <Text style={s.detail}>{detail}</Text> : null}
      </View>
      <SettingsSwitch accessibilityLabel={spoken ?? label} value={value} onValueChange={onChange} />
    </View>
  );
}

/** Red words and marks on white and on the soft panel. */
const MISSED = '#B3261E';
export const ARRIVAL: Record<AttendanceStatus, { label: string; icon: LucideIcon; ink: string }> = {
  not_checked_in: { label: 'Not checked in', icon: Circle, ink: brand.secondary },
  on_the_way: { label: 'On the way', icon: Car, ink: brand.ink },
  nearby: { label: 'Nearby', icon: Navigation, ink: brand.ink },
  arrived: { label: 'Arrived', icon: CheckCircle2, ink: color.success },
  late: { label: 'Arrived (late)', icon: Clock, ink: brand.ink },
  no_show: { label: 'No-show', icon: XCircle, ink: MISSED },
  left: { label: 'Left', icon: LogOut, ink: brand.secondary },
};

/** Where somebody stands, as an icon and words. */
export function ArrivalMark({ status, label }: { status: AttendanceStatus; label?: string }) {
  const { icon: Icon, ink, label: words } = ARRIVAL[status] ?? ARRIVAL.not_checked_in;
  return (
    <View style={s.arrival}>
      <Icon size={19} strokeWidth={2.4} color={ink} />
      <Text style={[s.arrivalText, { color: ink }]}>{label ?? words}</Text>
    </View>
  );
}

/** A place, in strong words with its icon. */
export function PlaceLines({ name, detail }: { name: string; detail?: string | null }) {
  return (
    <View style={s.place}>
      <MapPin size={24} strokeWidth={2.1} color={brand.ink} />
      <View style={s.grow}>
        <Text style={s.placeName}>{name}</Text>
        {detail ? <Text style={s.detail}>{detail}</Text> : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  grow: { flex: 1 },
  label: { marginTop: 20, marginBottom: 8 },
  optional: { fontWeight: '500', color: brand.secondary },
  kinds: { marginTop: 10 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 72, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  optionOn: { backgroundColor: brand.ink },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  nameOn: { color: brand.paper },
  detail: { fontSize: 14.5, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary, marginTop: 2 },
  detailOn: { color: brand.onInk },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 60, paddingVertical: 8 },
  arrival: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  arrivalText: { fontSize: 15.5, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, flexShrink: 1 },
  place: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  placeName: { fontSize: 20, lineHeight: 24, fontWeight: '800', letterSpacing: -0.6, color: brand.ink },
});
