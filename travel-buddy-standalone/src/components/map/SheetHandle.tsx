/**
 * The handle of the place sheet, as a button. A tap opens the sheet one step further, and folds the open sheet by one.
 * A screen reader gets both directions as actions. A drag that starts here still goes to the box around it.
 */
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

type Snap = 'peek' | 'half' | 'full';
const MORE: Record<Snap, Snap | null> = { peek: 'half', half: 'full', full: null };
const LESS: Record<Snap, Snap | null> = { peek: null, half: 'peek', full: 'half' };

export function SheetHandle({ snap, onSnap, color }: { snap: Snap; onSnap: (snap: Snap) => void; color: string }) {
  const more = MORE[snap], less = LESS[snap];
  return (
    <Pressable
      testID="live-place-handle"
      style={s.room}
      onPress={() => onSnap(more ?? less!)}
      accessibilityRole="button"
      accessibilityLabel={more ? 'Show more' : 'Show less'}
      accessibilityState={{ expanded: snap !== 'peek' }}
      accessibilityActions={[...(more ? [{ name: 'more', label: 'Show more' }] : []), ...(less ? [{ name: 'less', label: 'Show less' }] : [])]}
      onAccessibilityAction={({ nativeEvent }) => { const next = nativeEvent.actionName === 'more' ? more : nativeEvent.actionName === 'less' ? less : null; if (next) onSnap(next); }}
    >
      <View style={[s.grip, { backgroundColor: color }]} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  // Its real size, not hitSlop: what the sheet draws below it would take the touch.
  room: { width: 88, height: 44, paddingTop: 8, alignItems: 'center' },
  grip: { width: 40, height: 5, borderRadius: 3 },
});
