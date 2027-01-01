import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import type { TripPlanItem, TripPlanItemStatus, TripPlanLockType } from '../../types/models.ts'; import { eventLeftHour } from '../../lib/planTime.ts';
import { color } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { choice, field } from '../ui/formKit.tsx';

// ── Lock type metadata (shared by selector + badges) ──────────────────────────

export const STATUS_LABEL: Record<TripPlanItemStatus, string> = {
  confirmed: 'Confirmed',
  tentative: 'Tentative',
  done:      'Done',
  cancelled: 'Cancelled', moved: 'Moved, confirm again',
}; export const statusLabel = (item: TripPlanItem): string => (eventLeftHour(item) ? 'Moved' : STATUS_LABEL[item.status] ?? item.status);

export const LOCK_LABEL: Record<TripPlanLockType, string> = {
  fixed:    'Fixed',
  flexible: 'Flexible',
  optional: 'Optional',
};

/** Short explanation of what each lock type means for Autopilot. */
export const LOCK_HINT: Record<TripPlanLockType, string> = {
  fixed:    'Autopilot never moves or replaces this item.',
  flexible: 'Autopilot may reschedule this item to fix conflicts.',
  optional: 'Autopilot may drop or swap this item if plans change.',
};

export const LOCK_STYLE: Record<TripPlanLockType, { bg: string; fg: string }> = {
  fixed:    { bg: brand.ink, fg: brand.paper },
  flexible: { bg: color.haze, fg: color.mute },
  optional: { bg: brand.tint, fg: brand.ink },
};

export const LOCK_OPTIONS: TripPlanLockType[] = ['fixed', 'flexible', 'optional'];

// ── Selector ──────────────────────────────────────────────────────────────────

export interface LockTypeSelectorProps {
  value: TripPlanLockType;
  onChange: (next: TripPlanLockType) => void;
}

/**
 * Fixed / Flexible / Optional chip row with a hint describing what the
 * selected type means for Autopilot.
 */
export function LockTypeSelector({ value, onChange }: LockTypeSelectorProps) {
  return (
    <View style={ls.wrap}>
      <View style={choice.row}>
        {LOCK_OPTIONS.map((lt) => {
          const active = value === lt;
          return (
            <Pressable
              key={lt}
              accessibilityRole="button"
              accessibilityState={{ selected: active }} aria-pressed={active}
              style={({ pressed }) => [choice.chip, active && choice.on, pressed && choice.pressed]}
              onPress={() => onChange(lt)}
            >
              <Text style={[choice.text, active && choice.textOn]}>{LOCK_LABEL[lt]}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={field.hint}>{LOCK_HINT[value]}</Text>
    </View>
  );
}

const ls = StyleSheet.create({
  wrap: { gap: 10 },
});
