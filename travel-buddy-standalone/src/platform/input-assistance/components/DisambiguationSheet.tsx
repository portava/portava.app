/**
 * DisambiguationSheet — confidence-tiered clarification (spec §19, §27 bottom
 * sheet, §46).
 *
 * "Ambiguity must result in clarification choices, not silent guesses" (§19).
 * Renders the ranked candidates (e.g. Paris, France · Paris, Texas · Paris saved
 * collection) plus an always-present "Search «query» instead" escape so raw
 * input stays reachable (§19 LOW/VERY-LOW: do not auto-replace).
 *
 * Presented as a Modal bottom sheet. The keyboard is dismissed on open so the
 * choices are never trapped behind it (§46). Selecting a candidate resolves the
 * ambiguity; the parent owns what "resolve" does.
 */
import React, { useEffect } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, Keyboard } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Search } from 'lucide-react-native';
import type { InputSuggestion } from '../types/inputSuggestion.ts';
import { EntitySuggestionRow } from './EntitySuggestionRow.tsx';
import { usePrefersReducedMotion } from './reducedMotion.ts';
import { choice, sheet } from '../../../components/ui/formKit.tsx';
import { space, icon as iconToken } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';

export interface DisambiguationSheetProps {
  visible: boolean;
  /** The raw query being disambiguated (for the "Search … instead" row). */
  query: string;
  /** Ranked candidate entities (§19 MEDIUM confidence → multiple choices). */
  candidates: InputSuggestion[];
  onSelect: (s: InputSuggestion) => void;
  /** Fall back to a raw search on `query`. */
  onSearchInstead: (query: string) => void;
  onClose: () => void;
  /** Sheet title. Default derived from the query. */
  title?: string;
}

export function DisambiguationSheet({
  visible,
  query,
  candidates,
  onSelect,
  onSearchInstead,
  onClose,
  title,
}: DisambiguationSheetProps) {
  useEffect(() => {
    if (visible) Keyboard.dismiss(); // choices must not sit behind the keyboard (§46)
  }, [visible]);
  // §46 census G351: the OS "reduce motion" setting stops the slide.
  const reduceMotion = usePrefersReducedMotion();

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'slide'}
      testID="ia-disambiguation-modal"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable style={sheet.shade} onPress={onClose} onAccessibilityTap={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      <View style={[sheet.body, styles.sheet]} onAccessibilityEscape={onClose}>
        <Text style={[sheet.title, styles.title]} accessibilityRole="header">
          {title ?? `Which "${query}"?`}
        </Text>

        <ScrollView style={styles.list}>
          {candidates.map((c) => (
            <EntitySuggestionRow key={c.id} suggestion={c} onPress={onSelect} reasonColor={brand.secondary} />
          ))}
        </ScrollView>

        <Pressable
          onPress={() => onSearchInstead(query)}
          style={({ pressed }) => [sheet.second, pressed && choice.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Search ${query} instead`}
        >
          <Search size={iconToken.s20} strokeWidth={2.4} color={brand.ink} />
          <Text style={sheet.secondText} numberOfLines={1}>
            Search “{query}” instead
          </Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, marginHorizontal: 'auto', maxHeight: '86%', paddingHorizontal: space.lg, paddingBottom: space.xxl },
  title: { flex: undefined, paddingHorizontal: space.xs, paddingTop: space.xl, paddingBottom: space.sm },
  list: { flexGrow: 0, flexShrink: 1, marginBottom: space.md },
});
