/**
 * TranslationToggle
 *
 * Renders the "Translated from X · See original" / "See translation" inline
 * toggle that appears below translatable content blocks.
 *
 * Pass the state object returned by useContentTranslation.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { space } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import type { ContentTranslationState } from '../hooks/useContentTranslation.ts';

interface Props {
  tx: ContentTranslationState;
}

export function TranslationToggle({ tx }: Props) {
  const { canTranslate, loading, translated, translationLabel, toggle } = tx;

  if (!canTranslate) return null;

  if (loading) {
    return (
      <View style={styles.row}>
        <ActivityIndicator size="small" color={brand.secondary} />
        <Text style={styles.labelText}> Translating…</Text>
      </View>
    );
  }

  if (translated) {
    return (
      <View style={styles.row}>
        {translationLabel ? (
          <Text style={styles.labelText}>{translationLabel}</Text>
        ) : null}
        {translationLabel ? <Text style={styles.separator}> · </Text> : null}
        <Pressable accessibilityRole="button" onPress={(event) => { event?.stopPropagation(); toggle(); }} hitSlop={8}>
          <Text style={styles.toggleText}>See original</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <Pressable accessibilityRole="button" onPress={(event) => { event?.stopPropagation(); toggle(); }} hitSlop={8}>
        <Text style={styles.toggleText}>See translation</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: space.xs,
    flexWrap: 'wrap',
  },
  labelText: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  separator: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  toggleText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
});
