/**
 * The first thing in a `Modal` that is not transparent: the room for the clock.
 *
 * Such a window begins at the very top of the screen, behind the clock and the battery, so without this the title and
 * the X lie under them. `sheet`: for `presentationStyle="pageSheet"` or `"formSheet"`. An iPhone shows these below the
 * clock and needs no room; Android knows no sheets of that kind, there they fill the screen like any other window.
 */
import React from 'react';
import { Platform, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color } from '../../theme/tokens.ts';

export function ClockRoom({ sheet, ground = color.paper }: { sheet?: boolean; ground?: ColorValue }) {
  return sheet && Platform.OS === 'ios' ? null : <Room ground={ground} />;
}

function Room({ ground }: { ground: ColorValue }) {
  return <View testID="clock-room" style={{ height: useSafeAreaInsets().top, backgroundColor: ground }} />;
}
