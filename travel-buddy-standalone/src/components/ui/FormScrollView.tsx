import React, { useImperativeHandle, useRef } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';
import { useFieldInSight } from '../../hooks/useFieldInSight.ts';

/**
 * The list of a form: a ScrollView that keeps the text field in use above the keyboard, on both phones.
 *
 * Inside KeyboardSafeScrollView, or a sheet with `avoidKeyboard`, use it as it is: the wrapper makes the room. Without
 * one give it `automaticallyAdjustKeyboardInsets`, which React Native knows on an iPhone only; Android gets the same here.
 * KeyboardSafeView has this list built in.
 */
export function FormScrollView({ ref, style, onContentSizeChange, ...props }: ScrollViewProps & { ref?: React.Ref<ScrollView> }) {
  const list = useRef<ScrollView>(null);
  useImperativeHandle(ref, () => list.current!);
  const { room, onHeight } = useFieldInSight(list, !!props.automaticallyAdjustKeyboardInsets);
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      {...props}
      ref={list}
      style={room ? [style, { marginBottom: room }] : style}
      onContentSizeChange={(width, height) => { onHeight(height); onContentSizeChange?.(width, height); }}
    />
  );
}
