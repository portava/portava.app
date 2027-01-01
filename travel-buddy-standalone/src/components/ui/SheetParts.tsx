/**
 * SheetParts: the one look of everything that rises over a page.
 *
 * A sheet is a white page with corners of 28 over a dark scrim, its name in large print on the left, a round close
 * button on the right, generous rows with bold words, and one main button at the foot. Taking something away comes
 * last, in the dark orange.
 *
 * These are parts and no container: how a sheet opens, closes, asks about a draft and holds the focus stays with the
 * sheet.
 *
 *   sheetLook        the scrim and the page
 *   SheetHandle      the grip at the top edge
 *   SheetHeader      name, close, and the way back on a second step
 *   SheetRow         something to do or to choose
 *   SheetButton      main, ink, quiet, danger
 *   SheetEnd         the room under the last row or button, above the home bar
 *   SheetFoot        keeps the main button in reach, below what scrolls
 *   SheetLabel       a heading inside a sheet
 *   SheetMessage     nothing here, or not loaded
 *   SheetSkeleton    rows that are still being read
 */
import React, { createContext, useContext } from 'react';
import {
  ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions,
  type AccessibilityRole, type AccessibilityState, type AccessibilityValue, type StyleProp, type TextStyle, type ViewStyle,
} from 'react-native';
import { SafeAreaInsetsContext, type EdgeInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronRight, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, sizeThatFits, voice } from '../../theme/brand.ts';
import { avatar, radius, space } from '../../theme/tokens.ts';
import { webName, webState } from '../../lib/spokenOnWeb.ts';
import { DraftDismiss } from './Modal.tsx';
import { ShimmerBox } from './ShimmerBox.tsx';
import { TicketShape } from './Ticket.tsx';

/** The room between the edge of a sheet and its words. */
export const SHEET_PAD = 20;
/** On a tablet or in a browser a sheet stays a column in the middle. */
export const SHEET_WIDTH = 560;

export const sheetLook = StyleSheet.create({
  /** Behind a sheet that is a sibling of it. */
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20,20,22,0.56)' },
  /** Around a sheet that is a child of it. */
  scrimAround: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20,20,22,0.56)' },
  page: {
    width: '100%',
    maxWidth: SHEET_WIDTH,
    alignSelf: 'center',
    backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
    shadowColor: brand.ink,
    shadowOpacity: 0.22,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: -6 },
    elevation: 12,
  },
  /** The page where nothing around it puts it at the foot of the screen. */
  pageAtFoot: { position: 'absolute', bottom: 0 },
});

/** For an input inside a box that shows the focus itself: a browser would draw a second, square ring in it. */
export const boxShowsFocus = (Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) as TextStyle;

export function SheetHandle() {
  return <View style={s.handle} accessibilityElementsHidden importantForAccessibility="no" />;
}

// Read as a context and not with useSafeAreaInsets, which throws where nobody measured the phone: a menu inside a row
// also stands in a preview or a test without that. It then keeps `min`.
const MeasuredInsets = SafeAreaInsetsContext ?? createContext<EdgeInsets | null>(null);

export { sizeThatFits };

/** The last thing in a sheet: its room above the home bar. */
export function SheetEnd({ min = space.lg }: { min?: number }) {
  const bottom = useContext(MeasuredInsets)?.bottom ?? 0;
  return <View style={{ height: Math.max(bottom, min) }} />;
}

interface SheetHeaderProps {
  title: string;
  /** One line under the name: what the sheet is about. */
  subtitle?: string | null;
  onClose?: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
  closeTestID?: string;
  /** On the second step of a sheet. */
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  backTestID?: string;
  /** An action beside the close button. */
  right?: React.ReactNode;
  /** A person's or a place's name stays on this many lines. */
  titleLines?: number;
  style?: StyleProp<ViewStyle>;
}

/** The close button asks before it drops what was typed (DraftDismiss); without a draft it just closes. */
export function SheetHeader({
  title, subtitle, onClose, closeLabel = 'Close', closeDisabled, closeTestID, onBack, backLabel = 'Back', backDisabled, backTestID, right, titleLines, style,
}: SheetHeaderProps) {
  const { width, fontScale } = useWindowDimensions();
  const room = Math.min(width, SHEET_WIDTH) - SHEET_PAD * 2 - ([onBack, onClose].filter(Boolean).length * (avatar.s44 + space.md));
  const size = sizeThatFits(title, room, fontScale, voice.section.fontSize, voice.section.fontSize);
  return (
    <View style={[s.header, style]}>
      {onBack ? (
        <SheetRoundButton icon={ArrowLeft} label={backLabel} onPress={onBack} disabled={backDisabled} testID={backTestID} />
      ) : null}
      <View style={s.headerWords}>
        <Text accessibilityRole="header" style={[s.title, { fontSize: size, lineHeight: Math.ceil(size * 1.15) }]} numberOfLines={titleLines}>{title}</Text>
        {subtitle ? <Text style={s.subtitle}>{subtitle}</Text> : null}
      </View>
      {right}
      {onClose ? (
        <DraftDismiss
          style={({ pressed }) => [s.round, pressed && s.pressed]} onPress={onClose} disabled={closeDisabled} hitSlop={8}
          accessibilityRole="button" accessibilityLabel={closeLabel} testID={closeTestID}
        >
          <X size={21} color={brand.ink} strokeWidth={2.3} />
        </DraftDismiss>
      ) : null}
    </View>
  );
}

/** As large and as round as the close button beside it. */
export function SheetRoundButton({ icon: Icon, label, onPress, disabled, testID }: {
  icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean; testID?: string;
}) {
  return (
    <Pressable
      style={({ pressed }) => [s.round, pressed && s.pressed]} onPress={onPress} disabled={disabled} hitSlop={6}
      accessibilityRole="button" accessibilityLabel={label} testID={testID}
    >
      <Icon size={21} color={brand.ink} strokeWidth={2.3} />
    </Pressable>
  );
}

export interface SheetRowProps {
  icon?: LucideIcon;
  /** In place of an icon: a face, or a mark of the app's own. */
  mark?: React.ReactNode;
  label: string;
  sub?: string | null;
  /** What is set now, at the end of the row. */
  value?: string | null;
  onPress?: () => void;
  /** Takes something away. */
  danger?: boolean;
  /** Leads to another step. */
  chevron?: boolean;
  /** In place of the chevron: a switch, a check, a button. */
  trailing?: React.ReactNode;
  disabled?: boolean;
  /** At work: in place of the icon, or at the end of a row that begins with a face. */
  busy?: boolean;
  labelLines?: number;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  accessibilityValue?: AccessibilityValue;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function SheetRow({
  icon: Icon, mark, label, sub, value, onPress, danger, chevron, trailing, disabled, busy, labelLines,
  accessibilityRole = 'button', accessibilityLabel, accessibilityHint, accessibilityState, accessibilityValue, testID, style,
}: SheetRowProps) {
  const ink = danger ? brand.strong : brand.ink;
  const body = (
    <>
      {mark ?? (Icon ? (
        <View style={s.rowIcon}>{busy ? <ActivityIndicator size="small" color={ink} /> : <Icon size={24} color={ink} strokeWidth={2.1} />}</View>
      ) : null)}
      <View style={s.rowWords}>
        <Text style={[s.rowLabel, { color: ink }]} numberOfLines={labelLines}>{label}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
      </View>
      {value ? <Text style={s.rowValue} numberOfLines={2}>{value}</Text> : null}
      {busy && (mark || !Icon) ? <ActivityIndicator size="small" color={ink} /> : trailing !== undefined ? trailing : chevron ? <ChevronRight size={20} color={brand.secondary} strokeWidth={2.2} /> : null}
    </>
  );
  if (!onPress) return <View style={[s.row, style]} testID={testID}>{body}</View>;
  return (
    <Pressable
      style={({ pressed }) => [s.row, pressed && s.rowPressed, disabled && s.off, style]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState}
      accessibilityValue={accessibilityValue}
      {...webState(accessibilityState, accessibilityRole)} {...webName(accessibilityLabel, accessibilityValue?.text)}
      testID={testID}
    >
      {body}
    </Pressable>
  );
}

/** `main`: the one thing to do in the sheet. `danger`: the one thing that takes something away. */
export type SheetButtonTone = 'main' | 'ink' | 'quiet' | 'danger';

export function SheetButton({
  label, onPress, tone = 'main', icon: Icon, busy, disabled, small, accessibilityLabel, accessibilityHint, accessibilityState, testID, style,
}: {
  label: string;
  onPress: () => void;
  tone?: SheetButtonTone;
  icon?: LucideIcon;
  /** Draws that it is at work, and keeps its name. `disabled` switches it off. */
  busy?: boolean;
  disabled?: boolean;
  /** As wide as its words. */
  small?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const off = !!disabled && !busy;
  const ink = off ? brand.secondary : tone === 'ink' ? brand.paper : tone === 'danger' ? brand.strong : brand.ink;
  return (
    <Pressable
      style={({ pressed }) => [s.button, s[tone], small && s.buttonSmall, off && s.buttonOff, pressed && s.pressed, style]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState ?? { disabled: !!disabled, busy: !!busy }}
      {...webState(accessibilityState ?? { busy: !!busy })}
      testID={testID}
    >
      {busy ? <ActivityIndicator size="small" color={ink} /> : (
        <>
          {Icon ? <Icon size={small ? 17 : 19} color={ink} strokeWidth={2.3} /> : null}
          <Text style={[s.buttonText, small && s.buttonTextSmall, { color: ink }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

export function SheetFoot({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.foot, style]}>{children}</View>;
}

export function SheetLabel({ children, right, style }: { children: string; right?: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.label, style]}>
      <Text accessibilityRole="header" style={s.labelText}>{children}</Text>
      {right}
    </View>
  );
}

/** What a sheet says in place of its rows. The ticket is orange where there is just nothing yet, and ink where something failed. */
export function SheetMessage({ icon: Icon, title, text, failed, action, testID }: {
  icon: LucideIcon;
  title: string;
  text?: string | null;
  failed?: boolean;
  action?: { label: string; onPress: () => void; accessibilityLabel?: string; testID?: string };
  testID?: string;
}) {
  return (
    <View style={s.message} testID={testID}>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={64} height={46} fill={failed ? brand.ink : brand.orange} tilted /></View>
        {/* In a box of its own: on web a bare drawing lies under the ticket, whatever the order here. */}
        <View><Icon size={24} color={failed ? brand.accent : brand.ink} strokeWidth={2.2} /></View>
      </View>
      <Text accessibilityRole={failed ? 'alert' : undefined} style={s.messageTitle}>{title}</Text>
      {text ? <Text style={s.messageText}>{text}</Text> : null}
      {action ? <SheetButton small tone="ink" label={action.label} accessibilityLabel={action.accessibilityLabel} onPress={action.onPress} testID={action.testID} style={s.messageAction} /> : null}
    </View>
  );
}

/** Rows in the shape of the result: a face or a tile, and two lines. */
export function SheetSkeleton({ rows = 4, face = 52, round = true, label = 'Loading' }: { rows?: number; face?: number; round?: boolean; label?: string }) {
  return (
    <View accessible accessibilityLabel={label} accessibilityState={{ busy: true }} style={s.skeleton}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={s.skeletonRow}>
          <ShimmerBox width={face} height={face} borderRadius={round ? face / 2 : 16} />
          <View style={s.skeletonWords}>
            <ShimmerBox width={`${[62, 48, 70, 54][i % 4] as 62}%`} height={15} borderRadius={8} />
            <ShimmerBox width={`${[34, 40, 28, 36][i % 4] as 34}%`} height={12} borderRadius={6} />
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  off: { opacity: 0.45 },

  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#D3D4DA', marginTop: 10, marginBottom: space.sm },

  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: SHEET_PAD, paddingTop: 6, paddingBottom: space.md },
  headerWords: { flex: 1, minHeight: 44, justifyContent: 'center' },
  title: { ...voice.section, color: brand.ink },
  subtitle: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 4 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: radius.pill, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },

  row: { flexDirection: 'row', alignItems: 'center', gap: space.lg, minHeight: 60, paddingHorizontal: SHEET_PAD, paddingVertical: 11 },
  rowPressed: { backgroundColor: brand.soft },
  rowIcon: { width: 28, alignItems: 'center' },
  rowWords: { flex: 1 },
  rowLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35 },
  rowSub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary, marginTop: 1 },
  rowValue: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, maxWidth: '42%', textAlign: 'right' },

  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm,
    minHeight: 54, borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: space.md,
  },
  buttonSmall: { minHeight: 44, paddingHorizontal: 18, paddingVertical: space.sm, alignSelf: 'flex-start' },
  main: { backgroundColor: brand.orange, minHeight: 56 },
  ink: { backgroundColor: brand.ink },
  quiet: { backgroundColor: brand.soft },
  danger: { backgroundColor: brand.tint },
  /** Its words stay readable: a faded orange with grey words did not. */
  buttonOff: { backgroundColor: brand.soft },
  buttonText: { ...voice.button, flexShrink: 1, textAlign: 'center' },
  buttonTextSmall: { fontSize: 15, letterSpacing: -0.25 },

  foot: { paddingHorizontal: SHEET_PAD, paddingTop: space.md, gap: 10 },

  label: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingHorizontal: SHEET_PAD, paddingTop: space.lg, paddingBottom: 6 },
  labelText: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink, flexShrink: 1 },

  message: { alignItems: 'flex-start', paddingHorizontal: SHEET_PAD, paddingTop: space.lg, paddingBottom: space.xl, gap: 6 },
  mark: { width: 64, height: 46, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  messageTitle: { ...voice.card, color: brand.ink },
  messageText: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  messageAction: { marginTop: 10 },

  skeleton: { paddingHorizontal: SHEET_PAD, paddingVertical: space.sm, gap: 18 },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  skeletonWords: { flex: 1, gap: 8 },
});
