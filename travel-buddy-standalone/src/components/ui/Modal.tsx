import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Alert, Platform, Pressable, type PressableProps, type TextInputProps, Modal as NativeModal, TextInput, View, type ViewProps, type ModalProps, type GestureResponderEvent, type NativeSyntheticEvent } from 'react-native';
import { coverOpened } from '../../lib/covers.ts';
import { captureObservedOwnerSnapshot } from '../../services/observedOwnerSnapshot.ts';

const writing = () => Boolean(TextInput.State?.currentlyFocusedInput?.());
const mayDrop = (typed: boolean) => new Promise<boolean>((answer) => {
  Alert.alert(typed ? 'Stop writing?' : 'Discard your changes?', typed ? 'What you typed here is not saved.' : 'What you changed here is not saved.', [
    { text: typed ? 'Keep writing' : 'Keep editing', style: 'cancel', onPress: () => answer(false) },
    { text: typed ? 'Stop' : 'Discard', style: 'destructive', onPress: () => answer(true) },
  ], { onDismiss: () => answer(false) });
});

// Keep only changed-field identities at sheet level. No draft contents are
// persisted, logged, or shared between nested sheets.
type Editing = {
  mark: (key: object, changed: boolean) => void;
  choose: (key: object, changed: boolean) => void;
  focus: (key: object, on: boolean) => void;
  forget: (key: object) => void;
  /** What a changed field held when it went, in memory only and for this opening; `back` gives it once. */
  leave: (name: string, field: { start: string; text: string }) => void;
  back: (name: string) => { start: string; text: string } | undefined;
  dismiss: (close: () => void) => void;
};
const EditingContext = React.createContext<Editing | null>(null);

/**
 * A field whose sheet asks before it drops what was typed. Only typing counts: a value that the sheet sets itself
 * (it arrived later, or the field was emptied after a save) is what the field starts from. A field that is gone no
 * longer counts either, until it comes back with the same text (its part of the sheet was built anew); a sheet that
 * keeps its text on another step says so with `dirty`. `saved` is what is stored, for a field that can come up with
 * something typed before already in it.
 */
export const DraftInput = React.forwardRef<TextInput, TextInputProps & { saved?: string }>(function DraftInput({ saved, ...props }, ref) {
  const editing = React.useContext(EditingContext);
  const [, drawn] = React.useReducer((n: number) => n + 1, 0);
  const field = useRef({ start: saved ?? props.value ?? props.defaultValue ?? '', last: props.value, typed: null as string | null }).current;
  const name = props.testID ?? props.accessibilityLabel ?? props.placeholder;
  useLayoutEffect(() => {
    const now = props.value ?? props.defaultValue ?? '';
    const before = name === undefined ? undefined : editing?.back(name);
    field.start = saved ?? (before && before.text === props.value ? before.start : now);
    editing?.mark(field, now !== field.start);
    return () => {
      const text = field.typed ?? field.last;
      if (name !== undefined && text !== undefined && text !== field.start) editing?.leave(name, { start: field.start, text });
      editing?.forget(field);
    };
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
  const leave = onPress && ((event: GestureResponderEvent) => {
    if (!editing) return onPress(event);
    event?.persist?.();
    editing.dismiss(() => latest.current?.(event));
  }); // VoiceOver touches the middle of a control, and over the middle of a backdrop lies its sheet. The tap comes without an event.
  return <Pressable {...props} onPress={leave} onAccessibilityTap={props.disabled ? undefined : leave as (() => void) | undefined} />;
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

/**
 * What was chosen in a sheet and not typed: a date, a category, a photo. Place it once inside the sheet, with everything
 * that closing would lose in `now`. `saved` holds the same in the same order as it was before the person chose anything.
 * Leave it out only where the sheet has those values from its first drawing on.
 */
export function DraftChoices({ now, saved }: { now: readonly unknown[]; saved?: readonly unknown[] }) {
  const editing = React.useContext(EditingContext);
  const key = useRef({}).current;
  const [current, before] = [JSON.stringify(now), saved && JSON.stringify(saved)];
  const opened = useRef({ editing, current });
  if (opened.current.editing !== editing) opened.current = { editing, current };
  const changed = current !== (before ?? opened.current.current);
  useLayoutEffect(() => { editing?.choose(key, changed); return () => editing?.forget(key); }, [editing, changed, key]);
  return null;
}

/** VoiceOver's escape gesture closes a sheet without a press on anything. */
export function DraftEscapeView({ onAccessibilityEscape, ...props }: ViewProps) {
  const dismiss = useDraftDismiss();
  return <View {...props} onAccessibilityEscape={onAccessibilityEscape && (() => dismiss(onAccessibilityEscape))} />;
}

type DraftProps = {
  /** Close the entire sheet for an incoming link when Back has another job. A minimized sheet no longer covers the route. */
  onCloseForNavigation?: (() => void) | null;
  /** The sheet keeps the text for the next time, or asks itself. */
  keepsText?: boolean;
  /** The sheet knows itself whether something typed would be lost, also on a step that does not show the field. This is then the whole answer; undefined leaves it to the fields. */
  dirty?: boolean;
  /** What the text is about (a reported post, an edited message). An answer about one never closes the sheet of the next. */
  draftFor?: string;
};

/**
 * In a browser: what had the keyboard before a sheet opened gets it back when the sheet is gone. react-native-web looks
 * for it only after the content is drawn, so a sheet whose field takes the focus by itself lost the place on the page.
 * `opener` is what opened the first of several sheets: a menu that opens a form is gone when the form closes.
 */
let opener: Element | null = null;
const holder = (): (Element | null)[] => {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return [];
  const at = document.activeElement;
  if (at && at !== document.body && !at.closest('[aria-modal="true"]')) opener = at;
  return [at, opener];
};
function GivesFocusBack({ to }: { to: (Element | null)[] }) {
  useEffect(() => () => {
    if (!to.length || (document.activeElement && document.activeElement !== document.body)) return;
    (to.find(each => each && each !== document.body && document.contains(each)) as HTMLElement | undefined)?.focus?.({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the content is gone
  return null;
}

/** A second press within this time belongs to a double tap: the question is still coming up. */
const LOST_AFTER_MS = 1000;

export function Modal({ keepsText = false, dirty, draftFor, onCloseForNavigation, ...props }: ModalProps & DraftProps) {
  const shown = props.visible !== false;
  const before = React.useMemo(() => (shown ? holder() : []), [shown]); // before the content is drawn
  const coversRoute = shown && onCloseForNavigation !== null;
  const now = useRef({ back: props.onRequestClose, onCloseForNavigation, keepsText, dirty });
  now.current = { back: props.onRequestClose, onCloseForNavigation, keepsText, dirty };
  const editing = React.useMemo(() => {
    const fields = new Set<object>();
    const choices = new Set<object>();
    const focused = new Set<object>();
    const gone = new Map<string, { start: string; text: string }>();
    let active = false;
    let asking: { since: number } | null = null;
    const changed = () => !now.current.keepsText && (now.current.dirty ?? fields.size + choices.size > 0);
    // A field that reports here is known to be unchanged. Any other one with the focus may hold something.
    const unknown = () => now.current.dirty === undefined && focused.size === 0 && writing();
    // No press reaches the sheet through an open question. One that comes later than a double tap shows that the phone lost it
    // (Android built its window anew, or showed another notice instead), so it is asked again and only the new answer counts.
    const confirm = async (pressed: boolean) => {
      if (!active || (asking && !(pressed && Date.now() - asking.since > LOST_AFTER_MS))) return false;
      const mine = asking = { since: Date.now() };
      const login = captureObservedOwnerSnapshot({ loginOnly: true });
      try { return await mayDrop(now.current.dirty === true || fields.size > 0 || choices.size === 0) && active && asking === mine && (!login || login.isCurrent()); }
      finally { if (asking === mine) asking = null; }
    };
    return {
      mount() { active = true; return () => { active = false; fields.clear(); choices.clear(); focused.clear(); gone.clear(); }; },
      mark(key: object, value: boolean) { if (value) fields.add(key); else fields.delete(key); },
      choose(key: object, value: boolean) { if (value) choices.add(key); else choices.delete(key); },
      focus(key: object, on: boolean) { if (on) focused.add(key); else focused.delete(key); },
      forget(key: object) { fields.delete(key); choices.delete(key); focused.delete(key); },
      leave(name: string, field: { start: string; text: string }) { gone.set(name, field); },
      back(name: string) { const field = gone.get(name); gone.delete(name); return field; },
      dismiss(close: () => void) {
        if (!changed()) { close(); return; }
        void confirm(true).then(ok => { if (ok) close(); });
      },
      mayGo: async () => now.current.keepsText || (!now.current.back && !now.current.onCloseForNavigation) || (!changed() && !unknown()) || confirm(false),
    };
  }, [shown, draftFor]); // eslint-disable-line react-hooks/exhaustive-deps -- one opening, about one thing
  useLayoutEffect(() => editing.mount(), [editing]);
  useEffect(() => coversRoute ? coverOpened(
    () => {
      if (now.current.onCloseForNavigation) now.current.onCloseForNavigation();
      else now.current.back?.({ nativeEvent: undefined } as NativeSyntheticEvent<unknown>);
    },
    editing.mayGo,
  ) : undefined, [coversRoute, editing]);
  return <NativeModal {...props} onRequestClose={props.onRequestClose && (event => {
    event?.persist?.();
    editing.dismiss(() => now.current.back?.(event));
  })}>
    <EditingContext.Provider value={editing}>{Platform.OS === 'web' ? <GivesFocusBack to={before} /> : null}{props.children}</EditingContext.Provider>
  </NativeModal>;
}
