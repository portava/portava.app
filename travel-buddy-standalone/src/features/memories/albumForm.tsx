/**
 * What the two forms of a memory share: a new page of the album, and the same page changed.
 *
 *   FormPart      a question with its field under it
 *   PlaceField    the place, picked elsewhere, with a button of its own that takes it away again
 *   AudienceTiles who can see it, one tile each. The page says who may be offered; this draws what it is given
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronRight, MapPin, X, type LucideIcon } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { choice, field } from '../../components/ui/formKit.tsx';
import { album } from './albumLook.ts';

export function FormPart({ label, large, children }: { label: string; /** A part of the form with fields of its own. */ large?: boolean; children: React.ReactNode }) {
  return <View style={s.part}><Text accessibilityRole={large ? 'header' : undefined} style={large ? album.title : s.label}>{label}</Text>{children}</View>;
}

export function PlaceField({ name, onOpen, onClear, disabled, rowTestID, clearTestID }: {
  name: string | null; onOpen: () => void; onClear: () => void; disabled?: boolean; rowTestID: string; clearTestID: string;
}) {
  return (
    <View style={[field.box, field.row, s.place, disabled && field.off]}>
      <Pressable style={s.placeValue} onPress={onOpen} disabled={disabled} accessibilityRole="button"
        accessibilityLabel={name ? `Location: ${name}` : 'Add a location'} testID={rowTestID}>
        <MapPin size={22} color={name ? brand.strong : brand.secondary} strokeWidth={2.3} />
        <Text style={[field.text, s.placeName, !name && field.empty]} numberOfLines={2}>{name ?? 'Add a location (optional)'}</Text>
        {name ? null : <ChevronRight size={20} color={brand.secondary} strokeWidth={2.3} />}
      </Pressable>
      {name ? (
        <Pressable onPress={onClear} disabled={disabled} style={s.clear} accessibilityRole="button" accessibilityLabel="Clear location" testID={clearTestID}>
          <X size={19} color={brand.ink} strokeWidth={2.5} />
        </Pressable>
      ) : null}
    </View>
  );
}

export interface Audience<V extends string> { value: V; label: string; desc: string; icon: LucideIcon }

export function AudienceTiles<V extends string>({ options, value, onChange, disabled, role = 'radio', testID }: {
  options: readonly Audience<V>[]; value: V; onChange: (next: V) => void; disabled?: boolean; role?: 'radio' | 'button'; testID?: (value: V) => string;
}) {
  return (
    <View style={s.tiles}>
      {options.map(({ value: own, label, desc, icon: Icon }) => {
        const on = own === value;
        return (
          <Pressable key={own} onPress={() => onChange(own)} disabled={disabled} accessibilityRole={role} accessibilityState={{ selected: on }} aria-checked={role === 'radio' ? on : undefined} aria-pressed={role === 'button' ? on : undefined} testID={testID?.(own)}
            style={({ pressed }) => [choice.tile, s.tile, on && choice.on, disabled && field.off, pressed && choice.pressed]}>
            <Icon size={24} color={on ? brand.accent : brand.ink} strokeWidth={2.2} />
            <Text style={[s.tileName, on && choice.textOn]}>{label}</Text>
            <Text style={[choice.small, on && choice.smallOn]}>{desc}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  part: { gap: 12 },
  label: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.55, color: brand.ink },
  place: { minHeight: 60, paddingVertical: 4, paddingRight: 8 },
  placeValue: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
  placeName: { flex: 1, fontSize: 17 },
  clear: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: '45%', gap: 2, paddingVertical: 16 },
  tileName: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink, marginTop: 8 },
});
