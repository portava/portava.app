/**
 * A text field for several lines at the foot of a form must not stay behind the iPhone's keyboard. Node lays nothing
 * out, so the places of the boxes are given here, as measured on the phone: the list ends at the keyboard.
 */
import React from 'react';
import { DeviceEventEmitter, Keyboard, Platform, TextInput, type ScrollView } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { KeyboardSafeView } from '../../components/ui/KeyboardSafeView.tsx';

const KEYBOARD = 546, own = Platform.OS;
type Place = { field: [top: number, height: number]; scrolled?: number; list?: [top: number, height: number] };

/** Draws a form, gives its boxes a place, lets the keyboard come up, and answers how far the list was moved. */
async function movedTo({ field: [top, height], scrolled = 0, list: [listTop, listHeight] = [0, KEYBOARD] }: Place, ofThisList = true) {
  const list = React.createRef<ScrollView>(), said = jest.spyOn(Keyboard, 'addListener');
  await render(<KeyboardSafeView scrollViewRef={list}><TextInput multiline /></KeyboardSafeView>);
  const box = list.current as any; box.scrollTo.mockClear(); // one stand-in for every list
  box.getNativeScrollRef = () => ({ measureInWindow: (done: any) => done(0, listTop, 402, listHeight) });
  box.getInnerViewRef = () => ({ measureInWindow: (done: any) => done(0, listTop - scrolled, 402, 900) });
  jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({
    measureLayout: (_in: unknown, done: any, not: any) => (ofThisList ? done(16, top, 370, height) : not()),
  } as any);
  const listeners = said.mock.calls.filter(([name]) => name === 'keyboardDidShow').map(([, listener]) => listener as any);
  await act(async () => { for (const listener of listeners) listener({ endCoordinates: { screenX: 0, screenY: KEYBOARD, width: 402, height: 328 } }); });
  return (box.scrollTo as jest.Mock).mock.calls.map(([to]) => to.y);
}

afterEach(() => { Platform.OS = own; jest.restoreAllMocks(); DeviceEventEmitter.removeAllListeners(); });

it('a field behind the keyboard comes up until it stands clear of it', async () => {
  expect(await movedTo({ field: [622, 44] })).toEqual([622 + 44 + 12 - KEYBOARD]);
});
it('a list that was moved already goes on from there', async () => {
  expect(await movedTo({ field: [900, 44], scrolled: 300 })).toEqual([900 + 44 + 12 - KEYBOARD]);
});
it('a field in sight stays where it is', async () => {
  expect(await movedTo({ field: [400, 44] })).toEqual([]);
});
it('a field taller than the room shows its beginning', async () => {
  expect(await movedTo({ field: [300, 700], list: [100, 446] })).toEqual([300 - 12]);
});
it('a field of another list moves nothing here', async () => {
  expect(await movedTo({ field: [622, 44] }, false)).toEqual([]);
});
it('Android moves the list by itself', async () => {
  Platform.OS = 'android';
  expect(await movedTo({ field: [622, 44] })).toEqual([]);
});
