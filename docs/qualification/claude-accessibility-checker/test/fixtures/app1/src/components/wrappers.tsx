import React from 'react';
import { View, Text, Pressable, Modal, type PressableProps } from 'react-native';
import { X, Heart } from 'lucide-react-native';

/** Forwards the label, so each caller is judged on what it passes. */
export function IconButton({ icon, label, onPress }: { icon: React.ReactNode; label?: string; onPress: () => void }) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>{icon}</Pressable>;
}
/** Same shape, but one caller forgets the label. */
export function LeakyIconButton({ icon, label, onPress }: { icon: React.ReactNode; label?: string; onPress: () => void }) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>{icon}</Pressable>;
}
/** Accepts accessibilityLabel and never uses it. */
export function SwallowsLabel({ onPress }: { onPress: () => void; accessibilityLabel?: string }) {
  return <Pressable onPress={onPress} accessibilityRole="button"><Heart size={20} /></Pressable>;
}
export function ForwardsRest({ children, ...rest }: PressableProps & { children: React.ReactNode }) {
  return <Pressable accessibilityRole="button" {...rest}>{children}</Pressable>;
}
export const UsesIconButton = ({ close }: any) => <View><IconButton icon={<X />} label="Close" onPress={close} /><IconButton icon={<Heart />} label="Like" onPress={close} /></View>;
export const UsesLeaky = ({ close }: any) => <View><LeakyIconButton icon={<X />} label="Close" onPress={close} /><LeakyIconButton icon={<Heart />} onPress={close} /></View>;
export const UsesSwallows = ({ like }: any) => <SwallowsLabel onPress={like} accessibilityLabel="Like" />;
export const UsesRest = ({ like }: any) => <ForwardsRest onPress={like} accessibilityLabel="Like"><Heart /></ForwardsRest>;

/** The card is accessible, so iOS reads it as one item and Save cannot be focused. */
export const CardSwallows = ({ open, save }: any) => (
  <Pressable style={{ padding: 1 }} onPress={open} accessibilityRole="button">
    <Text>Da Nang</Text>
    <InnerSave save={save} />
  </Pressable>
);
export const InnerSave = ({ save }: any) => <Pressable onPress={save} accessibilityRole="button" accessibilityLabel="Save"><Heart /></Pressable>;
/** The house repair: the wrapper steps out of the way. */
export const CardOpen = ({ open, save }: any) => (
  <Pressable onPress={open} accessible={false}>
    <Text accessibilityRole="button" onPress={open}>Da Nang</Text>
    <InnerSaveOk save={save} />
  </Pressable>
);
export const InnerSaveOk = ({ save }: any) => <Pressable onPress={save} accessibilityRole="button" accessibilityLabel="Save"><Heart /></Pressable>;
/** Sheet content nested in the tap-away layer. */
export const SheetNested = ({ shut, report }: any) => (
  <Modal visible><Pressable onPress={shut} accessibilityRole="button" accessibilityLabel="Close"><View><NestedReport report={report} /></View></Pressable></Modal>
);
export const NestedReport = ({ report }: any) => <Pressable onPress={report} accessibilityRole="button"><Text>Report</Text></Pressable>;
/** Sheet content beside the tap-away layer. */
export const SheetSibling = ({ shut, report }: any) => (
  <Modal visible><View><Pressable onPress={() => shut(false)} accessibilityRole="button" accessibilityLabel="Close" /><SiblingReport report={report} /></View></Modal>
);
export const SiblingReport = ({ report }: any) => <Pressable onPress={report} accessibilityRole="button"><Text>Report</Text></Pressable>;
/** A Modal is a new surface, so being written inside a Pressable does not matter. */
export const ModalInsidePressable = ({ open, pick }: any) => (
  <Pressable onPress={open} accessibilityRole="button"><Text>Choose</Text><Modal visible><InModal pick={pick} /></Modal></Pressable>
);
export const InModal = ({ pick }: any) => <Pressable onPress={pick} accessibilityRole="button"><Text>Today</Text></Pressable>;
