/**
 * SectionHeader — the title above a group of rows.
 *
 * "Send on Telegraph", "Choose a chat", "Your circle".
 *
 * Four hand-rolled versions existed (TripInviteSheet, ShareSheet, Discovery, TagPreviewSheet), three of them small grey
 * capitals. They were as quiet as the small print under the rows, so a sheet had no order to it. The words are now a
 * heading in the voice of the brand, in sentence case, as the callers have always passed them.
 *
 * accessibilityRole="header" lets a screen reader jump between sections, which
 * none of the four originals offered.
 */
import React from 'react';
import { View, Text, StyleSheet, type ViewStyle, type StyleProp } from 'react-native';
import { brand, voice } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';

export interface SectionHeaderProps {
  /** Natural sentence case. It is shown as it is written. */
  children: string;
  /** Right-hand slot: a count, an action, a chevron. */
  accessory?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SectionHeader({ children, accessory, style, testID }: SectionHeaderProps) {
  return (
    <View style={[s.row, style]} testID={testID}>
      <Text
        style={s.label}
        accessibilityRole="header"
        // No numberOfLines and no fixed height: at 200% OS text size this
        // wraps to two lines and pushes the list down, rather than clipping.
        accessibilityLabel={children}
      >
        {children}
      </Text>
      {accessory ? <View style={s.accessory}>{accessory}</View> : null}
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    paddingBottom: space.sm,
  },
  label: { ...voice.card, fontSize: 19, lineHeight: 24, flexShrink: 1, color: brand.ink },
  accessory: { marginLeft: 'auto', paddingLeft: space.sm },
});

export default SectionHeader;
