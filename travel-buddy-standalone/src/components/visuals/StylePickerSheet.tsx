/**
 * StylePickerSheet — bottom sheet listing the 10 AI visual styles.
 *
 * Only style IDs are exposed here; the actual style instruction text lives
 * exclusively on the server and never leaves it.
 */
import React from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Check, Palette, TicketsPlane, type LucideIcon } from 'lucide-react-native';
import { avatar, space } from '../../theme/tokens.ts';
import { brand, corner } from '../../theme/brand.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { SheetHead, choice, field, sheet } from '../ui/formKit.tsx';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import type { VisualStyle } from '../../hooks/useVisualGeneration.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

// ── Style catalogue (IDs only — no server-side instruction text) ──────────────

interface StyleEntry {
  id: VisualStyle;
  label: string;
  desc: string;
  /** The mood of a photographic style. A drawn style has an icon instead: a photograph would show the opposite. */
  look: SceneName | LucideIcon;
}

export const VISUAL_STYLES: StyleEntry[] = [
  { id: 'portava_editorial',   label: 'Rumazi Editorial',   look: 'friends', desc: 'Premium travel-lifestyle photography, natural light' },
  { id: 'cinematic_travel',    label: 'Cinematic Travel',    look: 'road', desc: 'Dramatic lighting, wide anamorphic feel' },
  { id: 'premium_nightlife',   label: 'Premium Nightlife',   look: 'nightlife', desc: 'Warm ambient & neon accents, elegant crowd energy' },
  { id: 'tropical_social',     label: 'Tropical Social',     look: 'beach', desc: 'Bright coastal mood, golden-hour warmth' },
  { id: 'urban_explorer',      label: 'Urban Explorer',      look: 'crowd', desc: 'Modern city energy, clean architectural lines' },
  { id: 'food_and_dining',     label: 'Food & Dining',       look: 'dinner', desc: 'Appetizing editorial, warm interior light' },
  { id: 'outdoor_adventure',   label: 'Outdoor Adventure',   look: 'trail', desc: 'Expansive landscapes, crisp natural light' },
  { id: 'minimal_illustration',label: 'Minimal Illustration',look: Palette, desc: 'Clean vector-style, flat cohesive palette' },
  { id: 'passport_poster',     label: 'Passport Poster',     look: TicketsPlane, desc: 'Vintage travel-poster, bold retro palette' },
  { id: 'colorful_festival',   label: 'Colorful Festival',   look: 'sunset', desc: 'Vibrant atmosphere, saturated celebration' },
];

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  currentStyle?: string | null;
  onSelect: (style: VisualStyle) => void;
  onClose: () => void;
}

export function StylePickerSheet({ visible, currentStyle, onSelect, onClose }: Props) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable accessible={false} style={s.backdrop} onPress={onClose} />
      <View style={[sheet.body, s.sheet]}>
        <SheetHead title="Choose a style" onClose={onClose} closeLabel="Close style picker" />

        <ScrollView
          contentContainerStyle={s.list}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {VISUAL_STYLES.map((style) => {
            const active = style.id === currentStyle;
            return (
              <Pressable
                key={style.id}
                style={({ pressed }) => [s.row, active && choice.on, pressed && choice.pressed]}
                onPress={() => { onSelect(style.id); onClose(); }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }} {...webState({ selected: active })}
                accessibilityLabel={`${style.label}. ${style.desc}`}
              >
                {typeof style.look === 'string'
                  ? <CityPhoto scene={style.look} shade="none" width={180} height={180} style={s.look} />
                  : <View style={[s.look, s.drawn]}><style.look size={30} strokeWidth={2.1} color={brand.ink} /></View>}
                <View style={s.rowBody}>
                  <Text style={[s.label, active && choice.textOn]}>{style.label}</Text>
                  <Text style={[field.hint, active && choice.smallOn]}>{style.desc}</Text>
                </View>
                {active && <View style={s.mark}><Check size={18} strokeWidth={3} color={brand.ink} /></View>}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </Modal>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: { ...sheet.shade },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, marginHorizontal: 'auto', maxHeight: '86%' },
  list: { paddingHorizontal: 20, paddingBottom: 36, gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 10, borderRadius: corner.tile, backgroundColor: brand.soft },
  look: { width: 76, height: 76, borderRadius: 16 },
  drawn: { backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1, gap: 2 },
  label: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  mark: { width: avatar.s32, height: avatar.s32, borderRadius: avatar.s32 / 2, marginRight: 4, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
});
