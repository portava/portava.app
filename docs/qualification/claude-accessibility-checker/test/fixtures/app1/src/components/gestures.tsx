import React from 'react';
import { View, Text, Pressable, PanResponder } from 'react-native';
import { GripVertical } from 'lucide-react-native';

const make = (onMove: () => void) => PanResponder.create({ onPanResponderRelease: onMove });
export const DragOnly = ({ move }: any) => { const pan = make(move); return <View><Text>Stamps</Text><View {...pan.panHandlers}><GripVertical /></View></View>; };
export const DragWithAction = ({ move }: any) => {
  const pan = make(move);
  return <View {...pan.panHandlers} accessible accessibilityLabel="Stamps" accessibilityActions={[{ name: 'increment', label: 'Move up' }]} onAccessibilityAction={move}><GripVertical /></View>;
};
export const DragWithButtons = ({ moveItem }: any) => {
  const pan = make(moveItem);
  return (
    <View>
      <View {...pan.panHandlers}><GripVertical /></View>
      <Pressable onPress={() => moveItem(-1)} accessibilityRole="button" accessibilityLabel="Move Stamps up"><GripVertical /></Pressable>
    </View>
  );
};
export const LongPressOnly = ({ menu }: any) => <Pressable onLongPress={menu} accessibilityRole="button"><Text>Message</Text></Pressable>;
