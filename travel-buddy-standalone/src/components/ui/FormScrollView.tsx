import React, { useImperativeHandle, useRef } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';
import { BringInSight, useFieldInSight } from '../../hooks/useFieldInSight.ts';

/**
 * The list of a form: a ScrollView that keeps the text field in use above the keyboard, on both phones.
 *
 * Inside KeyboardSafeScrollView, or a sheet with `avoidKeyboard`, use it as it is: the wrapper makes the room. Without
 * one give it `automaticallyAdjustKeyboardInsets`, which React Native knows on an iPhone only; Android gets the same here.
 * KeyboardSafeView has this list built in.
 *
 * `sheetTop`: in a `Modal` with `presentationStyle="pageSheet"` and without a wrapper, `insets.top`: there an iPhone
 * begins the sheet, and all places in it count from there.
 */
export function FormScrollView({ ref, style, onContentSizeChange, sheetTop = 0, ...props }: ScrollViewProps & { ref?: React.Ref<ScrollView>; sheetTop?: number }) {
  const list = useRef<ScrollView>(null);
  useImperativeHandle(ref, () => list.current!);
  const { room, onHeight, bring } = useFieldInSight(list, !!props.automaticallyAdjustKeyboardInsets, sheetTop);
  return (
    <BringInSight.Provider value={bring}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        {...props}
        ref={list}
        style={room ? [style, { marginBottom: room }] : style}
        onContentSizeChange={(width, height) => { onHeight(height); onContentSizeChange?.(width, height); }}
      />
    </BringInSight.Provider>
  );
}
