import React, { useEffect, useRef } from 'react';
import { Alert, Pressable, type PressableProps, type TextInputProps, Modal as NativeModal, TextInput, type ModalProps, type NativeSyntheticEvent } from 'react-native';
import { coverOpened } from '../../lib/covers.ts';

const writing = () => Boolean(TextInput.State?.currentlyFocusedInput?.());
const stopWriting = () => new Promise<boolean>((answer) => {
  Alert.alert('Stop writing?', 'What you typed here is not saved.', [
    { text: 'Keep writing', style: 'cancel', onPress: () => answer(false) },
    { text: 'Stop', style: 'destructive', onPress: () => answer(true) },
  ], { onDismiss: () => answer(false) });
});

// Keep only changed-field identities at sheet level. No draft contents are
// persisted, logged, or shared between nested sheets.
type Editing = {
  mark: (key: object, changed: boolean) => void;
  dismiss: (close: () => void) => void;
};
const EditingContext = React.createContext<Editing | null>(null);

export const DraftInput = React.forwardRef<TextInput, TextInputProps>(function DraftInput(props, ref) {
  const editing = React.useContext(EditingContext);
  const initial = useRef<string | undefined>(undefined);
  useEffect(() => { initial.current = undefined; }, [editing]);
  return <TextInput {...props} ref={ref} onChangeText={(next) => {
    initial.current ??= props.value ?? props.defaultValue ?? '';
    editing?.mark(initial, next !== initial.current);
    props.onChangeText?.(next);
  }} />;
});

/** Explicit dismissals use the same question as Back. Successful saves close directly. */
export function DraftDismiss({ onPress, ...props }: PressableProps) {
  const editing = React.useContext(EditingContext);
  return <Pressable {...props} onPress={onPress && (event => {
    if (!editing) return onPress(event);
    event.persist?.();
    editing.dismiss(() => onPress(event));
  })} />;
}

export function Modal({ keepsText = false, dirty = false, ...props }: ModalProps & { keepsText?: boolean; dirty?: boolean }) {
  const shown = props.visible !== false;
  const now = useRef({ back: props.onRequestClose, keepsText, dirty });
  now.current = { back: props.onRequestClose, keepsText, dirty };
  const editing = React.useMemo(() => {
    const fields = new Set<object>();
    let active = false;
    let asking = false;
    const changed = () => !now.current.keepsText && (fields.size > 0 || now.current.dirty);
    const confirm = async () => {
      if (!active || asking) return false;
      asking = true;
      try { return await stopWriting() && active; }
      finally { asking = false; }
    };
    return {
      mount() { active = true; return () => { active = false; fields.clear(); }; },
      mark(key: object, value: boolean) { if (value) fields.add(key); else fields.delete(key); },
      dismiss(close: () => void) {
        if (!changed()) { close(); return; }
        void confirm().then(ok => { if (ok) close(); });
      },
      mayGo: async () => now.current.keepsText || !now.current.back || (!changed() && !writing()) || confirm(),
    };
  }, [shown]);
  React.useLayoutEffect(() => editing.mount(), [editing]);
  useEffect(() => shown ? coverOpened(
    () => now.current.back?.({ nativeEvent: undefined } as NativeSyntheticEvent<unknown>),
    editing.mayGo,
  ) : undefined, [shown, editing]);
  return <NativeModal {...props} onRequestClose={props.onRequestClose && (event => {
    event?.persist?.();
    editing.dismiss(() => now.current.back?.(event));
  })}>
    <EditingContext.Provider value={editing}>{props.children}</EditingContext.Provider>
  </NativeModal>;
}
