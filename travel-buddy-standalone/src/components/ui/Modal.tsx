import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Alert, Pressable, type PressableProps, type TextInputProps, Modal as NativeModal, TextInput, View, type ViewProps, type ModalProps, type NativeSyntheticEvent } from 'react-native';
import { coverOpened } from '../../lib/covers.ts';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';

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
  focus: (key: object, on: boolean) => void;
  forget: (key: object) => void;
  dismiss: (close: () => void) => void;
};
const EditingContext = React.createContext<Editing | null>(null);

/**
 * A field whose sheet asks before it drops what was typed. Only typing counts: a value that the sheet sets itself
 * (it arrived later, or the field was emptied after a save) is what the field starts from. A field that is gone no
 * longer counts either; a sheet that keeps its text on another step says so with `dirty`. `saved` is what is stored,
 * for a field that can come up with something typed before already in it.
 */
export const DraftInput = React.forwardRef<TextInput, TextInputProps & { saved?: string }>(function DraftInput({ saved, ...props }, ref) {
  const editing = React.useContext(EditingContext);
  const [, drawn] = React.useReducer((n: number) => n + 1, 0);
  const field = useRef({ start: saved ?? props.value ?? props.defaultValue ?? '', last: props.value, typed: null as string | null }).current;
  useLayoutEffect(() => {
    field.start = saved ?? props.value ?? props.defaultValue ?? '';
    editing?.mark(field, saved !== undefined && (props.value ?? props.defaultValue ?? '') !== saved);
    return () => editing?.forget(field);
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps -- where one opening of the sheet starts
  useLayoutEffect(() => {
    const { typed } = field;
    field.typed = null;
    // What the field holds now, not what was pressed: it can refuse a key or store it in another shape.
    if (typed !== null) editing?.mark(field, (props.value ?? typed) !== field.start);
    else if (props.value !== undefined && props.value !== field.last) {
      field.start = saved ?? props.value;
      editing?.mark(field, props.value !== field.start);
    }
    field.last = props.value;
  });
  return <TextInput {...props} ref={ref}
    onFocus={(event) => { editing?.focus(field, true); props.onFocus?.(event); }}
    onBlur={(event) => { editing?.focus(field, false); props.onBlur?.(event); }}
    onChangeText={(next) => {
      field.typed = next;
      drawn(); // the effect above also has to run when the sheet refuses the key and draws nothing
      props.onChangeText?.(next);
    }} />;
});

/** Explicit dismissals use the same question as Back. Successful saves close directly. */
export function DraftDismiss({ onPress, ...props }: PressableProps) {
  const editing = React.useContext(EditingContext);
  const latest = useRef(onPress);
  latest.current = onPress;
  return <Pressable {...props} onPress={onPress && (event => {
    if (!editing) return onPress(event);
    event?.persist?.();
    editing.dismiss(() => latest.current?.(event));
  })} />;
}

/** The same question for a control that is not a Pressable. Call it with what drops the text. */
export function useDraftDismiss(): (close: () => void) => void {
  const editing = React.useContext(EditingContext);
  return (close) => { if (editing) editing.dismiss(close); else close(); };
}

/** For a part of a sheet that keeps text of its own while its field is not shown. */
export function useDraftHeld(held: boolean) {
  const editing = React.useContext(EditingContext);
  const key = useRef({}).current;
  useLayoutEffect(() => { editing?.mark(key, held); return () => editing?.forget(key); }, [editing, held, key]);
}

/** VoiceOver's escape gesture closes a sheet without a press on anything. */
export function DraftEscapeView({ onAccessibilityEscape, ...props }: ViewProps) {
  const dismiss = useDraftDismiss();
  return <View {...props} onAccessibilityEscape={onAccessibilityEscape && (() => dismiss(onAccessibilityEscape))} />;
}

type DraftProps = {
  /** The sheet keeps the text for the next time, or asks itself. */
  keepsText?: boolean;
  /** The sheet knows itself whether something typed would be lost, also on a step that does not show the field. This is then the whole answer; undefined leaves it to the fields. */
  dirty?: boolean;
  /** What the text is about (a reported post, an edited message). An answer about one never closes the sheet of the next. */
  draftFor?: string;
};

export function Modal({ keepsText = false, dirty, draftFor, ...props }: ModalProps & DraftProps) {
  const shown = props.visible !== false;
  const now = useRef({ back: props.onRequestClose, keepsText, dirty });
  now.current = { back: props.onRequestClose, keepsText, dirty };
  const editing = React.useMemo(() => {
    const fields = new Set<object>();
    const focused = new Set<object>();
    let active = false;
    let asking = false;
    const changed = () => !now.current.keepsText && (now.current.dirty ?? fields.size > 0);
    // A field that reports here is known to be unchanged. Any other one with the focus may hold something.
    const unknown = () => now.current.dirty === undefined && focused.size === 0 && writing();
    const confirm = async () => {
      if (!active || asking) return false;
      asking = true;
      const login = captureObservedOwnerSnapshot({ loginOnly: true });
      try { return await stopWriting() && active && (!login || login.isCurrent()); }
      finally { asking = false; }
    };
    return {
      mount() { active = true; return () => { active = false; fields.clear(); focused.clear(); }; },
      mark(key: object, value: boolean) { if (value) fields.add(key); else fields.delete(key); },
      focus(key: object, on: boolean) { if (on) focused.add(key); else focused.delete(key); },
      forget(key: object) { fields.delete(key); focused.delete(key); },
      dismiss(close: () => void) {
        if (!changed()) { close(); return; }
        void confirm().then(ok => { if (ok) close(); });
      },
      mayGo: async () => now.current.keepsText || !now.current.back || (!changed() && !unknown()) || confirm(),
    };
  }, [shown, draftFor]); // eslint-disable-line react-hooks/exhaustive-deps -- one opening, about one thing
  useLayoutEffect(() => editing.mount(), [editing]);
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
