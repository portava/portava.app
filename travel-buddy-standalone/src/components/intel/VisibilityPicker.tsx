/**
 * VisibilityPicker — who may see a Trail movement signal.
 *
 * Lists the seven visibilities the spec allows, private-first (the safe default).
 * "No public location sharing by default": `private` is preselected and sits at
 * the top; `public` is last. Each row states plainly what it exposes.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import {
  Lock, ChartBar, Users, UserCheck, Mail, Clock, Globe, type LucideIcon,
} from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { RadioMark, SettingsDivider } from '../settings/SettingsUI.tsx';
import { webName, webState } from '../../lib/spokenOnWeb.ts';
import {
  TRAIL_VISIBILITY_ORDER,
  VISIBILITY_META,
  type Visibility,
} from '../../lib/intel/contracts.ts';

const ICONS: Record<Visibility, LucideIcon> = {
  private: Lock,
  aggregate_only: ChartBar,
  crew: Users,
  followers: UserCheck,
  invite_only: Mail,
  delayed: Clock,
  public: Globe,
};

export interface VisibilityPickerProps {
  value: Visibility;
  onChange: (v: Visibility) => void;
}

export function VisibilityPicker({ value, onChange }: VisibilityPickerProps) {
  return (
    <View style={styles.list}>
      {TRAIL_VISIBILITY_ORDER.map((v, i) => {
        const meta = VISIBILITY_META[v];
        const Icon = ICONS[v];
        const selected = v === value;
        return (
          <React.Fragment key={v}>
          {i ? <SettingsDivider /> : null}
          <Pressable
            testID={`intel-visibility-${v}`}
            accessibilityRole="radio"
            accessibilityState={{ selected }} {...webState({ selected }, 'radio')}
            accessibilityLabel={meta.label} accessibilityHint={v === 'private' ? `Default. ${meta.description}` : meta.description} {...webName(meta.label, meta.description)}
            onPress={() => onChange(v)}
            style={({ pressed }) => [
              styles.row,
              pressed && styles.rowPressed,
            ]}
          >
            {/* The one row that shows it to everybody stands out */}
            <Icon size={22} strokeWidth={2.2} color={v === 'public' ? brand.orange : brand.ink} />
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>
                {meta.label}
                {v === 'private' ? <Text style={styles.defaultTag}>  · default</Text> : null}
              </Text>
              <Text style={styles.desc}>{meta.description}</Text>
            </View>
            <RadioMark on={selected} />
          </Pressable>
          </React.Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md },
  rowPressed: { opacity: 0.7 },
  label: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  defaultTag: { fontSize: 15, fontWeight: '500', letterSpacing: -0.15, color: brand.secondary },
  desc: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary, marginTop: 1 },
});
