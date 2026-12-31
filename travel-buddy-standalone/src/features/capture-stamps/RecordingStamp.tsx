import React, { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { BadgeCheck, Check } from 'lucide-react-native';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { brand } from '../../theme/brand.ts';
import { icon } from '../../theme/tokens.ts';
import { readRecordingStamp, type CaptureTarget, type RecordingStamp as Stamp } from './recordingStamp.ts';
import { webState } from '../../lib/spokenOnWeb.ts'; import { dayOnly } from '../../lib/dateTime/dayTime.ts';

export function RecordingStampOption({ selected, onChange, disabled }: { selected: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: !!disabled }} {...webState({ checked: selected, disabled: !!disabled }, 'checkbox')} disabled={disabled}
    onPress={() => onChange(!selected)} style={({ pressed }) => [s.option, disabled && s.off, pressed && s.pressed]}>
    <BadgeCheck color={brand.ink} size={22} strokeWidth={2.2} />
    <Text style={s.optionLabel}>Add a Rumazi recording stamp</Text>
    <View style={[s.box, selected && s.boxOn]}>{selected ? <Check color={brand.ink} size={17} strokeWidth={3} /> : null}</View>
  </Pressable>;
}

interface BadgeProps { targetType: CaptureTarget; targetId: string; onInspectChange?: (open: boolean) => void }
export function RecordingStampBadge({ targetType, targetId, onInspectChange }: BadgeProps) {
  const scope = usePrivateSurfaceKey();
  return <CurrentBadge key={`${scope}:${targetType}:${targetId}`} targetType={targetType} targetId={targetId} onInspectChange={onInspectChange} />;
}
function CurrentBadge({ targetType, targetId, onInspectChange }: BadgeProps) {
  const [stamp, setStamp] = useState<Stamp | null>(null);
  const [checking, setChecking] = useState(false);
  // A verification can outlive the badge (or its focus). Its alert and hold
  // both belong to the inspection that started it.
  const inspection = React.useRef<(() => void) | null>(null);
  const activity = useMediaSurfaceActivity(() => {
    inspection.current?.();
    setStamp(null);
    setChecking(false);
  });
  React.useLayoutEffect(() => () => { inspection.current?.(); }, []);
  useEffect(() => {
    const owner = activity.active ? captureMessagingOwnerRequest() : null;
    if (!owner) return;
    void readRecordingStamp(owner, targetType, targetId).then(result => {
      if (owner.isCurrent() && activity.isCurrent()) setStamp(result);
    }).catch(() => {});
    return () => owner.invalidate();
  }, [targetType, targetId, activity.active, activity.isCurrent]);
  async function verify() {
    if (checking || inspection.current || !activity.isCurrent()) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner) return;
    const done = () => {
      if (inspection.current !== done) return;
      inspection.current = null;
      owner.invalidate();
      onInspectChange?.(false);
    };
    inspection.current = done;
    setChecking(true); onInspectChange?.(true);
    try {
      const result = await readRecordingStamp(owner, targetType, targetId);
      if (inspection.current !== done || !owner.isCurrent() || !activity.isCurrent()) { done(); return; }
      setChecking(false);
      setStamp(result);
      if (result) Alert.alert('Rumazi recording stamp', `${result.code}\nRumazi issued this code for the recording uploaded to this ${targetType}.\nIssued ${dayOnly(result.issuedAt)}.`,
        [{ text: 'Done', onPress: done }], { cancelable: true, onDismiss: done });
      else { done(); Alert.alert('Recording stamp unavailable'); }
    } catch {
      if (inspection.current === done && owner.isCurrent() && activity.isCurrent()) {
        setChecking(false);
        Alert.alert('Couldn’t verify this stamp', 'Please try again.');
      }
      done();
    }
  }
  if (!stamp || !activity.active) return null;
  return <View style={s.badgeWrap}><Pressable accessibilityRole="button" accessibilityLabel={`Verify Rumazi recording stamp ${stamp.code}`}
    accessibilityState={{ busy: checking }} onPress={() => void verify()} style={s.badge}>
    <RecordingMark code={stamp.code} /><Text style={s.badgeText}>{stamp.code.replace(/^PV-([0-9A-F]{32})$/, (_full, digits: string) => 'PV-' + digits.match(/.{1,8}/g)!.join(' '))}</Text>
  </Pressable></View>;
}
// Each issued code has a distinct ink pattern. Only the server read verifies it.
function RecordingMark({ code }: { code: string }) {
  let hash = 2166136261;
  for (const char of code) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return <View accessible={false} importantForAccessibility="no-hide-descendants" style={s.mark}>
    {Array.from({ length: 25 }, (_, index) => {
      const column = index % 5;
      const bit = Math.floor(index / 5) * 3 + Math.min(column, 4 - column);
      return <View key={index} style={[s.dot, { opacity: ((hash >>> bit) & 1) || index === 12 ? 1 : 0 }]} />;
    })}
  </View>;
}
const s = StyleSheet.create({
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 18, backgroundColor: brand.soft },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.985 }] },
  optionLabel: { flex: 1, color: brand.ink, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3 },
  box: { width: icon.s26, height: icon.s26, borderRadius: 9, borderWidth: 2, borderColor: '#A4A5AE', alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  boxOn: { borderColor: brand.orange, backgroundColor: brand.orange },
  badgeWrap: { alignItems: 'flex-start' },
  badge: { maxWidth: '100%', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 16, backgroundColor: brand.ink },
  mark: { width: 20, height: 20, flexDirection: 'row', flexWrap: 'wrap' },
  dot: { width: 4, height: 4, backgroundColor: brand.accent },
  badgeText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: '700', fontVariant: ['tabular-nums'], color: brand.paper },
});
