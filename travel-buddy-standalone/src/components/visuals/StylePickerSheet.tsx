/**
 * StylePickerSheet — bottom sheet listing the 10 AI visual styles.
 *
 * Only style IDs are exposed here; the actual style instruction text lives
 * exclusively on the server and never leaves it.
 */
import React from 'react';
import {
  Modal, View, Text, Pressable, ScrollView, StyleSheet,
} from 'react-native';
import { X, Check } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import type { VisualStyle } from '../../hooks/useVisualGeneration.ts'; import { tr, titleThen } from '../../i18n/index.ts';

// ── Style catalogue (IDs only — no server-side instruction text) ──────────────

interface StyleEntry {
  id: VisualStyle;
  label: string;
  desc: string;
  emoji: string;
}

export const VISUAL_STYLES: StyleEntry[] = [
  { id: 'portava_editorial',   label: tr('ui.portavaEditorial'),   emoji: '📸', desc: tr('ui.premiumTravelLifestylePhotographyNatural') },
  { id: 'cinematic_travel',    label: tr('ui.cinematicTravel'),    emoji: '🎬', desc: tr('ui.dramaticLightingWideAnamorphicFeel') },
  { id: 'premium_nightlife',   label: tr('ui.premiumNightlife'),   emoji: '🥂', desc: tr('ui.warmAmbientNeonAccentsElegantCrowdEnergy') },
  { id: 'tropical_social',     label: tr('ui.tropicalSocial'),     emoji: '🌴', desc: tr('ui.brightCoastalMoodGoldenHourWarmth') },
  { id: 'urban_explorer',      label: tr('ui.urbanExplorer'),      emoji: '🏙️', desc: tr('ui.modernCityEnergyCleanArchitecturalLines') },
  { id: 'food_and_dining',     label: tr('ui.foodDining'),       emoji: '🍽️', desc: tr('ui.appetizingEditorialWarmInteriorLight') },
  { id: 'outdoor_adventure',   label: tr('ui.outdoorAdventure'),   emoji: '🏔️', desc: tr('ui.expansiveLandscapesCrispNaturalLight') },
  { id: 'minimal_illustration',label: tr('ui.minimalIllustration'),emoji: '🎨', desc: tr('ui.cleanVectorStyleFlatCohesivePalette') },
  { id: 'passport_poster',     label: tr('ui.passportPoster'),     emoji: '🗺️', desc: tr('ui.vintageTravelPosterBoldRetroPalette') },
  { id: 'colorful_festival',   label: tr('ui.colorfulFestival'),   emoji: '🎉', desc: tr('ui.vibrantAtmosphereSaturatedCelebration') },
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
      <View style={s.sheet}>
        <View style={s.handle} />
        <View style={s.header}>
          <Text style={s.title}>{tr('ui.chooseAStyle')}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel={tr('ui.closeStylePicker')}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>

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
                style={({ pressed }) => [
                  s.row,
                  active && s.rowActive,
                  pressed && { opacity: 0.75 },
                ]}
                onPress={() => { onSelect(style.id); onClose(); }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={titleThen(style.label, style.desc)}
              >
                <Text style={s.emoji}>{style.emoji}</Text>
                <View style={s.rowBody}>
                  <Text style={[s.label, active && s.labelActive]}>{style.label}</Text>
                  <Text style={s.desc} numberOfLines={2}>{style.desc}</Text>
                </View>
                {active && <Check size={16} color={color.signal} />}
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
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.paperRaised,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: 32,
    maxHeight: '80%',
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    alignSelf: 'center',
    marginTop: space.sm,
    marginBottom: space.xs,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: {
    ...t.bodyStrong,
    color: color.ink,
    fontWeight: '700',
    flex: 1,
  },
  list: {
    padding: space.md,
    gap: space.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  rowActive: {
    borderColor: color.signal,
    backgroundColor: '#F0FDF4',
  },
  emoji: {
    fontSize: 22,
    lineHeight: 28,
    width: 28,
    textAlign: 'center',
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  label: {
    ...t.body,
    color: color.ink,
    fontWeight: '600',
    fontSize: 14,
  },
  labelActive: {
    color: color.signal,
  },
  desc: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
  },
});
