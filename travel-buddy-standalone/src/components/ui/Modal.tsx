import React, { useEffect, useRef } from 'react';
import { Alert, Modal as NativeModal, TextInput, type ModalProps, type NativeSyntheticEvent } from 'react-native';
import { coverOpened } from '../../lib/covers.ts';

const writing = () => Boolean(TextInput.State?.currentlyFocusedInput?.());
const stopWriting = () => new Promise<boolean>((answer) => {
  Alert.alert('Stop writing?', 'What you typed here is not saved.', [
    { text: 'Keep writing', style: 'cancel', onPress: () => answer(false) },
    { text: 'Stop', style: 'destructive', onPress: () => answer(true) },
  ], { onDismiss: () => answer(false) });
});

/**
 * React Native's Modal, which goes when a link or a notification opens a page: see lib/covers.ts. While somebody types
 * in it, it asks first. `keepsText`: it asks itself, keeps a draft, or has only a search field.
 */
export function Modal({ keepsText = false, ...props }: ModalProps & { keepsText?: boolean }) {
  const shown = props.visible !== false;
  const now = useRef({ back: props.onRequestClose, keepsText });
  now.current = { back: props.onRequestClose, keepsText };
  useEffect(() => shown ? coverOpened(
    () => now.current.back?.({ nativeEvent: undefined } as NativeSyntheticEvent<unknown>),
    async () => now.current.keepsText || !now.current.back || !writing() || stopWriting(),
  ) : undefined, [shown]);
  return <NativeModal {...props} />;
}
