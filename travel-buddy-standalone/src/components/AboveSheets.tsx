import React, { useEffect, useReducer } from 'react';
import { AppState, Keyboard, Modal, Platform, View, type ModalProps } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

/** An alert has left the screen by then. */
const ALERT_GONE_MS = 700;

/**
 * For what must be seen at once, whatever is open: a question about somebody's safety, or a call.
 *
 * iOS refuses a <Modal> that is asked for beside an open sheet, and React Native never asks again. There it gets
 * a layer of its own above every sheet and page. Elsewhere it stays the <Modal>.
 *
 * Put no <Modal> into it: on iOS that would come up below this layer. An alert comes up above it.
 */
export function AboveSheets({ visible, children, ...modal }: ModalProps) {
  if (Platform.OS !== 'ios') return <Modal visible={visible} {...modal}>{children}</Modal>;
  return visible ? <Layer>{children}</Layer> : null;
}

/**
 * iOS puts the layer into the window in front whenever something is added to it. That can be the window of an alert
 * that is just closing, and the layer goes with it, or no window at all while the app is away. So something empty is
 * added once more: after a moment, and when the app is back. Not again later, or it would cover its own alerts.
 */
function Layer({ children }: { children: React.ReactNode }) {
  const [turn, addAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    Keyboard.dismiss(); // it would lie above the layer
    const soon = setTimeout(addAgain, ALERT_GONE_MS);
    const back = AppState.currentState === 'active' ? null : AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      back?.remove();
      addAgain();
    });
    return () => { clearTimeout(soon); back?.remove(); };
  }, []);
  return (
    <FullWindowOverlay>
      {children}
      <View key={turn} collapsable={false} pointerEvents="none" />
    </FullWindowOverlay>
  );
}
