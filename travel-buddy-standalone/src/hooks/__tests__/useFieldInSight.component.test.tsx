/**
 * The text field in use must not stay behind the keyboard: on an iPhone a field for several lines, on Android every field
 * of a list that nothing makes smaller. Node lays nothing out, so the places of the boxes are given here, as measured on
 * the phones. They are given for `measure` only: `measureInWindow` leaves out the bar with the clock on Android.
 */
import React from 'react';
import { DeviceEventEmitter, Keyboard, Platform, StyleSheet, TextInput, type ScrollView } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { FormScrollView } from '../../components/ui/FormScrollView.tsx';
import { KeyboardSafeView } from '../../components/ui/KeyboardSafeView.tsx';
import { BringInSight } from '../useFieldInSight.ts';

const KEYBOARD = 546, own = Platform.OS, keyboard = { screenX: 0, screenY: KEYBOARD, width: 402, height: 328 };
interface Places { field: [top: number, height: number]; scrolled?: number; list?: [top: number, height: number]; elsewhere?: true }
let places: Places, moved: number[];

/** Draws a form whose boxes stand where `places` says, and answers how to bring the keyboard up and take it away. */
async function draw(form: (ref: React.Ref<ScrollView>) => React.ReactElement, at: Places) {
  places = at; moved = [];
  const list = React.createRef<ScrollView>(), said = jest.spyOn(Keyboard, 'addListener');
  await render(form(list));
  const box = list.current as any;
  box.scrollTo = ({ y }: { y: number }) => { moved.push(y); };
  box.getNativeScrollRef = () => ({ measure: (done: any) => { const [top, height] = places.list ?? [0, KEYBOARD]; done(0, 0, 402, height, 0, top); } });
  box.getInnerViewRef = () => ({ measure: (done: any) => done(0, 0, 402, 900, 0, (places.list?.[0] ?? 0) - (places.scrolled ?? 0)) });
  jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({
    measureLayout: (_in: unknown, done: any, not: any) => (places.elsewhere ? not() : done(16, places.field[0], 370, places.field[1])),
  } as any);
  const tell = (event: string) => act(async () => { for (const [name, listener] of said.mock.calls) if (name === event) (listener as any)({ endCoordinates: keyboard }); });
  return { up: () => tell('keyboardDidShow'), down: () => tell('keyboardDidHide') };
}
const wrapped = (ref: React.Ref<ScrollView>) => <KeyboardSafeView scrollViewRef={ref as React.RefObject<ScrollView>} scrollViewProps={{ testID: 'list' }}><TextInput multiline /></KeyboardSafeView>;
const alone = (ref: React.Ref<ScrollView>) => <FormScrollView ref={ref} testID="list" style={{ flex: 1 }} automaticallyAdjustKeyboardInsets><TextInput /></FormScrollView>;

afterEach(() => { Platform.OS = own; jest.restoreAllMocks(); DeviceEventEmitter.removeAllListeners(); });

describe('an iPhone', () => {
  it.each<[string, Places, number[]]>([
    ['a field behind the keyboard comes up until it stands clear of it', { field: [622, 44] }, [622 + 44 + 12 - KEYBOARD]],
    ['a list that was moved already goes on from there', { field: [900, 44], scrolled: 300 }, [900 + 44 + 12 - KEYBOARD]],
    ['a list that reaches below the keyboard counts only down to it', { field: [622, 44], list: [0, 874] }, [622 + 44 + 12 - KEYBOARD]],
    ['a field in sight stays where it is', { field: [400, 44] }, []],
    ['a field taller than the room shows its beginning', { field: [300, 700], list: [100, 446] }, [300 - 12]],
    ['a field of another list moves nothing here', { field: [622, 44], elsewhere: true }, []],
  ])('%s', async (_what, at, to) => {
    await (await draw(wrapped, at)).up();
    expect(moved).toEqual(to);
  });

  it('in a page sheet without a wrapper, places count from the top of the sheet', async () => {
    await (await draw(ref => <FormScrollView ref={ref} testID="list" sheetTop={62} automaticallyAdjustKeyboardInsets><TextInput multiline /></FormScrollView>, { field: [622, 44], list: [53, 759] })).up();
    expect(moved).toEqual([53 + 622 + 44 + 12 - (KEYBOARD - 62)]);
  });

  it('a field that grows while somebody writes at its end is followed, and not one that somebody changes further up', async () => {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true); jest.spyOn(Keyboard, 'metrics').mockReturnValue(keyboard);
    await draw(wrapped, { field: [300, 234] }); // ends 12 above the keyboard
    await fireEvent(screen.getByTestId('list'), 'contentSizeChange', 402, 900);
    places = { field: [300, 256] }; moved = [];
    await fireEvent(screen.getByTestId('list'), 'contentSizeChange', 402, 922);
    expect(moved).toEqual([22]);
    places = { field: [300, 700] }; moved = [];
    await fireEvent(screen.getByTestId('list'), 'contentSizeChange', 402, 944);
    expect(moved).toEqual([]);
  });
});

describe('something that opens in the form', () => {
  it.each<[string, Places, number[]]>([
    ['below the edge of the list comes up until its end is in sight', { field: [600, 260], list: [100, 700] }, [100 + 600 + 260 + 12 - (100 + 700)]],
    ['in sight stays where it is', { field: [300, 260], list: [100, 700] }, []],
    ['taller than the list shows its beginning', { field: [300, 900], list: [100, 700] }, [300 + 100 - 12 - 100]],
  ])('%s', async (_what, at, to) => {
    let bring: ((it: never) => void) | null = null;
    const Opened = () => { bring = React.useContext(BringInSight); return null; };
    await draw(ref => <FormScrollView ref={ref} testID="list"><Opened /></FormScrollView>, at);
    bring!({ measureLayout: (_in: unknown, done: (x: number, y: number, w: number, h: number) => void) => done(16, places.field[0], 370, places.field[1]) } as never);
    expect(moved).toEqual(to.map(y => y + (places.scrolled ?? 0)));
  });
  it('comes up above the keyboard, which is still there when somebody has just written in a field above', async () => {
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    jest.spyOn(Keyboard, 'metrics').mockReturnValue(keyboard as never);
    let bring: ((it: never) => void) | null = null;
    const Opened = () => { bring = React.useContext(BringInSight); return null; };
    await draw(ref => <FormScrollView ref={ref} testID="list" automaticallyAdjustKeyboardInsets><Opened /></FormScrollView>, { field: [400, 260], list: [0, 874] });
    bring!({ measureLayout: (_in: unknown, done: (x: number, y: number, w: number, h: number) => void) => done(16, 400, 370, 260) } as never);
    expect(moved).toEqual([400 + 260 + 12 - KEYBOARD]);
  });
  it('outside such a list nothing is asked to move', async () => {
    let bring: unknown = 'not asked';
    const Opened = () => { bring = React.useContext(BringInSight); return null; };
    await render(<Opened />);
    expect(bring).toBeNull();
  });
});

describe('Android', () => {
  const room = () => StyleSheet.flatten(screen.getByTestId('list').props.style)?.marginBottom ?? 0;
  it('a list that nothing makes smaller gives up the room of the keyboard, and takes it back', async () => {
    Platform.OS = 'android';
    const { up, down } = await draw(alone, { field: [622, 44], list: [100, 700] });
    await up();
    expect(room()).toBe(100 + 700 - KEYBOARD);
    places = { ...places, list: [100, KEYBOARD - 100] }; await up(); // the keyboard only changes its height
    expect(room()).toBe(100 + 700 - KEYBOARD);
    await down();
    expect(room()).toBe(0);
    expect(moved).toEqual([]); // the phone moves the list by itself
  });
  it('a list in a wrapper keeps its size: the wrapper makes the room', async () => {
    Platform.OS = 'android';
    await (await draw(wrapped, { field: [622, 44], list: [100, 700] })).up();
    expect(room()).toBe(0);
  });
});
