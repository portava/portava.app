import React, { useEffect, useRef } from 'react';
import { Modal as NativeModal, type ModalProps, type NativeSyntheticEvent } from 'react-native';
import { coverOpened } from '../../lib/covers.ts';

/** React Native's Modal, which goes when a link or a notification opens a page: see lib/covers.ts. */
export function Modal(props: ModalProps) {
  const shown = props.visible !== false;
  const back = useRef(props.onRequestClose);
  back.current = props.onRequestClose;
  useEffect(() => shown ? coverOpened(() => back.current?.({ nativeEvent: undefined } as NativeSyntheticEvent<unknown>)) : undefined, [shown]);
  return <NativeModal {...props} />;
}
