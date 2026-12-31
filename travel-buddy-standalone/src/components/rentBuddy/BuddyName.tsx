import React from 'react';
import { Platform, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { BadgeCheck } from 'lucide-react-native';

interface BuddyNameProps {
  name: string;
  verified: boolean;
  /** The size of the mark, its ground and the check on it. */
  mark: number;
  fill: string;
  check: string;
  style: StyleProp<TextStyle>;
}

/** A name and the mark of a verified Buddy. The mark is a part of the text, so it stays at the last word when a long name takes two lines. */
export function BuddyName({ name, verified, mark, fill, check, style }: BuddyNameProps) {
  // It stands on the line of the text, and is moved to the middle of the capital letters.
  const lift = Math.round(mark / 2 - (StyleSheet.flatten(style).fontSize ?? 17) * 0.36);
  const badge = verified && <>{'\u00A0'}<View style={[s.mark, { width: mark, height: mark, transform: [{ translateY: lift }] }]}><BadgeCheck size={mark} strokeWidth={2.2} color={check} fill={fill} /></View></>;
  // A browser may put the mark alone on the next line, whatever the space before it is, so there it holds on to the last word.
  const from = name.lastIndexOf(' ') + 1, held = Platform.OS === 'web' && verified && name.length - from <= 9;
  return (
    <Text style={style} numberOfLines={2}>
      {held ? <>{name.slice(0, from)}<Text style={HELD}>{name.slice(from)}{badge}</Text></> : <>{name}{badge}</>}
    </Text>
  );
}

const HELD = { whiteSpace: 'nowrap' } as unknown as TextStyle;

const s = StyleSheet.create({ mark: { alignItems: 'center', justifyContent: 'center' } });
