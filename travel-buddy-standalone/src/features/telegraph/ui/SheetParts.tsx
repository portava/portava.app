import React from 'react';
import { Pressable, Text, View, type AccessibilityState } from 'react-native';
import { ChevronRight, X, type LucideIcon } from 'lucide-react-native';
import { useTelegraphTheme } from '../theme/telegraphTheme.ts';
import { spokenValue } from '../../../lib/spokenValue.ts';
import { makeSheetLook } from './look.ts';
import { RoundButton } from './RoundButton.tsx';

/** The handle, the name of the sheet and its round close button. */
export function SheetHead({ title, onClose, closeLabel = 'Close', closeTestID, titleTestID }: {
  title: string; onClose?: () => void; closeLabel?: string; closeTestID?: string; titleTestID?: string;
}) {
  const { palette, styles: s } = useTelegraphTheme(makeSheetLook);
  return (
    <>
      <View style={s.handle} />
      <View style={s.head}>
        <Text style={s.title} accessibilityRole="header" testID={titleTestID}>{title}</Text>
        {onClose ? (
          <RoundButton accessibilityLabel={closeLabel} onPress={onClose} testID={closeTestID}>
            <X size={20} strokeWidth={2.3} color={palette.recvText} />
          </RoundButton>
        ) : null}
      </View>
    </>
  );
}

/** One line of a sheet: a mark, what it does in words, and what is set now. */
export function SheetRow({ Icon, label, sub, value, danger, disabled, onPress, onLongPress, testID, accessibilityLabel, accessibilityHint, accessibilityState, chevron, children }: {
  Icon?: LucideIcon; label: string; sub?: string | null; value?: string | null; danger?: boolean; disabled?: boolean;
  onPress?: () => void; onLongPress?: () => void; testID?: string; accessibilityLabel?: string; accessibilityHint?: string; accessibilityState?: AccessibilityState;
  chevron?: boolean; children?: React.ReactNode;
}) {
  const { palette, styles: s } = useTelegraphTheme(makeSheetLook);
  const ink = danger ? palette.danger : palette.recvText;
  const inside = (
    <>
      {Icon ? <Icon size={22} strokeWidth={2.1} color={ink} /> : null}
      <View style={s.rowText}>
        <Text style={[s.rowLabel, danger && s.danger]}>{label}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
      </View>
      {value ? <Text style={s.rowValue}>{value}</Text> : null}
      {children}
      {chevron ? <ChevronRight size={18} strokeWidth={2.2} color={palette.mute} /> : null}
    </>
  );
  if (!onPress) return <View style={[s.row, disabled && s.rowOff]} testID={testID}>{inside}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityValue={spokenValue([sub, value].filter(Boolean).join(', '))} accessibilityHint={accessibilityHint} accessibilityState={accessibilityState}
      disabled={disabled} onPress={onPress} onLongPress={onLongPress} testID={testID}
      style={({ pressed }) => [s.row, disabled && s.rowOff, pressed && s.rowPressed]}>
      {inside}
    </Pressable>
  );
}
