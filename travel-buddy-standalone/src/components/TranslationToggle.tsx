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
import { color, space, typography } from '../theme/tokens.ts';
import type { ContentTranslationState } from '../hooks/useContentTranslation.ts'; import { tr } from '../i18n/index.ts';

interface Props {
  tx: ContentTranslationState;
}

export function TranslationToggle({ tx }: Props) {
  const { canTranslate, loading, translated, translationLabel, toggle } = tx;

  if (!canTranslate) return null;

  if (loading) {
    return (
      <View style={styles.row}>
        <ActivityIndicator size="small" color={color.faint} />
        <Text style={styles.labelText}> {tr('telegraph.translating')}</Text>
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
          <Text style={styles.toggleText}>{tr('telegraph.seeOriginal')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <Pressable accessibilityRole="button" onPress={(event) => { event?.stopPropagation(); toggle(); }} hitSlop={8}>
        <Text style={styles.toggleText}>{tr('telegraph.seeTranslation')}</Text>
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
  labelText: {
    ...typography.caption,
    color: color.mute,
  },
  separator: {
    ...typography.caption,
    color: color.mute,
  },
  toggleText: {
    ...typography.caption,
    color: color.deep,
    textDecorationLine: 'underline',
  },
});
