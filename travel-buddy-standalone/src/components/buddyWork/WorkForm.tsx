/** The parts of the forms a Buddy fills in: the application, the week, a package, an offer. */
import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Minus, Moon, Plus, Sun, Sunrise, Sunset, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { FieldLabel, TextField } from '../settings/SettingsUI.tsx';
import { PAD, column } from '../rentabuddy/BookingKit.tsx';
import { QUIET, ServicePhoto } from './WorkKit.tsx';
import { webState } from '../../lib/spokenOnWeb.ts';

/** How far somebody has come, as one slim line. */
export function StepLine({ step, of, label }: { step: number; of: number; label: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: of, now: step }} style={s.steps}>
      <View style={s.stepTrack}><View style={[s.stepOn, { width: `${Math.min(100, (step / Math.max(1, of)) * 100)}%` }]} /></View>
      <Text style={s.stepText}>{label}</Text>
    </View>
  );
}

/** The label of a field, and that it may stay empty. */
export function AskLabel({ children, optional }: { children: string; optional?: boolean }) {
  return (
    <View style={s.labelRow}>
      <FieldLabel>{children}</FieldLabel>
      {optional ? <Text style={s.optional}>(optional)</Text> : null}
    </View>
  );
}

/** A field with its label above. */
export function Ask({ label, optional, ...field }: { label: string; optional?: boolean } & React.ComponentProps<typeof TextField>) {
  return (
    <View style={s.ask}>
      <AskLabel optional={optional}>{label}</AskLabel>
      <TextField accessibilityLabel={label} {...field} />
    </View>
  );
}

/** One of several fields of the same kind, and the button that takes it away. */
export function ListField({ remove, onRemove, ...field }: { /** What is taken away, for the ear. Without it the field stays. */ remove?: string | null; onRemove: () => void } & React.ComponentProps<typeof TextField>) {
  return (
    <View style={s.listField}>
      <View style={{ flex: 1 }}><TextField {...field} /></View>
      {remove ? (
        <Pressable accessibilityRole="button" accessibilityLabel={remove} onPress={onRemove} style={({ pressed }) => [s.round, pressed && s.pressed]}>
          <X size={20} strokeWidth={2.4} color={brand.ink} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Something to agree to or to confirm. The whole row is the box. */
export function AgreeRow({ children, on, onPress, disabled, busy, onPanel = true }: { children: string; on: boolean; onPress: () => void; disabled?: boolean; busy?: boolean; onPanel?: boolean }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={children} accessibilityState={{ checked: on, disabled: !!disabled, busy: !!busy }} {...webState({ checked: on, disabled: !!disabled, busy: !!busy }, 'checkbox')} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.agree, onPanel && s.agreePaper, on && s.agreeOn, pressed && s.pressed]}>
      <View style={[s.box, on && s.boxOn]}>{on ? <Check size={17} strokeWidth={3.2} color={brand.ink} /> : null}</View>
      <Text style={[s.agreeText, on && { color: brand.paper }]}>{children}</Text>
    </Pressable>
  );
}

/** A kind of service as a tile with its photograph. It can be picked, or it only shows. */
export function ServiceTile({ service, label, sub, on, onPress }: { service: string; label: string; sub?: string; on?: boolean; onPress?: () => void }) {
  const { fontScale } = useWindowDimensions();
  const words = (
    <>
      <ServicePhoto service={service} style={StyleSheet.absoluteFill} />
      {onPress ? <View style={[s.tileMark, on && s.boxOn]}>{on ? <Check size={18} strokeWidth={3.2} color={brand.ink} /> : null}</View> : null}
      <View style={s.tileWords}>
        <Text style={s.tileLabel}>{label}</Text>
        {sub ? <Text style={s.tileSub}>{sub}</Text> : null}
      </View>
    </>
  );
  const style = [s.tile, sub && s.tileTall, fontScale > 1.25 && s.tileWide];
  return onPress
    ? <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!on }} {...webState({ checked: !!on }, 'checkbox')} onPress={onPress} style={({ pressed }) => [style, pressed && s.pressed]}>{words}{on ? <View pointerEvents="none" style={s.tileOn} /> : null}</Pressable>
    : <View style={style}>{words}</View>;
}

/** One less, one more, and the number between them in large print. */
export function Stepper({ value, less, more, onLess, onMore }: { value: string; less: string; more: string; onLess: () => void; onMore: () => void }) {
  const button = (Icon: LucideIcon, label: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.step, pressed && s.pressed]}><Icon size={22} strokeWidth={2.6} color={brand.paper} /></Pressable>
  );
  return (
    <View style={s.stepper}>
      {button(Minus, less, onLess)}
      <Text style={s.stepValue}>{value}</Text>
      {button(Plus, more, onMore)}
    </View>
  );
}

/** The bar at the foot of a sheet with the button that sends it. */
export function SheetFoot({ hint, children }: React.PropsWithChildren<{ /** What is missing before it can be sent. */ hint?: string | null }>) {
  const { bottom } = useSafeAreaInsets();
  return (
    <View style={[s.foot, { paddingBottom: bottom + 12 }]}>
      <View style={[column, { paddingHorizontal: PAD, gap: 10 }]}>
        {hint ? <Text style={s.footHint}>{hint}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const PART: LucideIcon[] = [Sunrise, Sun, Sunset, Moon];
const spoken = (hours: string) => hours.replace('–', ' to ').replace(/(\d)([ap]m)/g, (_, n: string, half: string) => `${n} ${half.toUpperCase()}`);

/** The week of a Buddy: a line for every day, a field for every part of it. All seven days and all four parts are seen at
 * once, and every field is large enough for a thumb. Below it stands which hours each part means. */
export function WeekGrid<T extends string>({ days, parts, isOn, onToggle, say, onDay }: {
  days: readonly T[]; parts: readonly { key: string; label: string; hours: string }[]; isOn: (day: T, part: string) => boolean;
  onToggle: (day: T, part: string) => void; /** The name of a field. */ say: (day: T, part: { key: string; label: string }) => string;
  /** Switches a whole day. */ onDay?: (day: T, on: boolean) => void;
}) {
  const large = useWindowDimensions().fontScale > 1.5; // then the names of the parts stand below each other
  return (
    <View style={{ gap: 18 }}>
      <View style={s.week}>
        <View style={s.weekRow}>
          <View style={s.weekDay} />
          {parts.map((p, i) => { const Icon = PART[i % 4]!; return <View key={p.key} style={s.weekPart}><Icon size={23} strokeWidth={2.2} color={brand.ink} /></View>; })}
        </View>
        {days.map((d) => {
          const all = parts.every((p) => isOn(d, p.key));
          return (
            <View key={d} style={s.weekRow}>
              {onDay ? (
                <Pressable accessibilityRole="checkbox" accessibilityLabel={`${d}, the whole day`} accessibilityState={{ checked: all }} {...webState({ checked: all }, 'checkbox')} onPress={() => onDay(d, !all)} style={({ pressed }) => [s.weekDay, s.weekDayButton, all && s.weekDayOn, pressed && s.pressed]}>
                  <Text maxFontSizeMultiplier={1.35} style={[s.weekDayText, all && { color: brand.paper }]}>{d}</Text>
                </Pressable>
              ) : <View style={s.weekDay}><Text maxFontSizeMultiplier={1.35} style={s.weekDayText}>{d}</Text></View>}
              {parts.map((p) => {
                const on = isOn(d, p.key);
                return (
                  <Pressable key={p.key} accessibilityRole="checkbox" accessibilityLabel={say(d, p)} accessibilityState={{ checked: on }} {...webState({ checked: on }, 'checkbox')} onPress={() => onToggle(d, p.key)} style={({ pressed }) => [s.weekCell, on && s.weekCellOn, pressed && s.pressed]}>
                    {on ? <Check size={20} strokeWidth={3} color={brand.ink} /> : null}
                  </Pressable>
                );
              })}
            </View>
          );
        })}
      </View>
      <View style={s.legend}>
        {parts.map((p, i) => { const Icon = PART[i % 4]!; return (
          <View key={p.key} style={[s.legendRow, large && s.legendLarge]}>
            <Icon size={20} strokeWidth={2.2} color={brand.ink} />
            <View style={{ flexShrink: 1 }}><Text style={s.legendLabel}>{p.label}</Text><Text style={s.legendHours}>{spoken(p.hours)}</Text></View>
          </View>
        ); })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  steps: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepTrack: { flex: 1, height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: '#E7E8EC' },
  stepOn: { height: 6, borderRadius: 3, backgroundColor: brand.orange },
  stepText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, fontVariant: ['tabular-nums'], color: brand.ink },

  labelRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 7 },
  optional: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: QUIET },
  ask: { gap: 7 },
  listField: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  round: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },

  agree: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, borderRadius: 20, paddingHorizontal: 17, paddingVertical: 14, backgroundColor: brand.soft },
  agreePaper: { backgroundColor: brand.paper },
  agreeOn: { backgroundColor: brand.ink },
  agreeText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  box: { width: avatar.s28, height: avatar.s28, borderRadius: 9, borderWidth: 2, borderColor: '#75757C', alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  boxOn: { borderColor: brand.orange, backgroundColor: brand.orange },

  tile: { flexGrow: 1, flexBasis: '45%', minHeight: 132, borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: brand.ink },
  tileTall: { minHeight: 188 },
  tileWide: { flexBasis: '100%' },
  tileWords: { paddingHorizontal: 12, paddingBottom: 13, paddingTop: 56, gap: 3 },
  tileLabel: { fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.6, color: brand.paper },
  tileSub: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.3, color: brand.paper },
  tileOn: { ...StyleSheet.absoluteFillObject, borderRadius: corner.tile, borderWidth: 4, borderColor: brand.orange },
  tileMark: { position: 'absolute', top: 13, right: 13, zIndex: 1, width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, borderWidth: 2.5, borderColor: brand.paper, alignItems: 'center', justifyContent: 'center' },

  stepper: { flexDirection: 'row', alignItems: 'center', gap: PAD },
  step: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  stepValue: { ...voice.code, minWidth: 48, textAlign: 'center', fontVariant: ['tabular-nums'], color: brand.ink },

  foot: {
    paddingTop: 12, backgroundColor: brand.paper,
    shadowColor: brand.ink, shadowOpacity: 0.12, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 14,
  },
  footHint: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, textAlign: 'center', color: brand.ink },

  week: { gap: 6 },
  weekRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  weekDay: { width: 54, minHeight: 32, justifyContent: 'center' },
  weekDayButton: { minHeight: 48, borderRadius: 16, alignItems: 'center', backgroundColor: brand.paper },
  weekDayOn: { backgroundColor: brand.ink },
  weekDayText: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  weekPart: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  weekCell: { flex: 1, minHeight: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#8A8A92', backgroundColor: brand.paper },
  weekCellOn: { borderColor: brand.orange, backgroundColor: brand.orange },
  legend: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 12, columnGap: 16 },
  legendRow: { flexDirection: 'row', gap: 10, flexGrow: 1, flexBasis: 128 },
  legendLarge: { flexBasis: '100%' },
  legendLabel: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  legendHours: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: QUIET },
});
