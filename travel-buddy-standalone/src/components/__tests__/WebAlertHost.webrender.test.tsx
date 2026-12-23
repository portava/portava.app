/**
 * Alert.alert in a browser (lib/webAlert.ts and WebAlertHost), with the real
 * react-native-web, whose own Alert.alert is an empty function.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Alert, Modal, Pressable, Text } from 'react-native';
import { installWebAlert, webAlertInstalled } from '../../lib/webAlert.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { WebAlertHost } from '../WebAlertHost.tsx';

let root: Root;
let container: HTMLDivElement;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttons = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="web-alert"] [role="button"]'));
const words = () => buttons().map((button) => button.textContent);
const press = (text: string) => act(async () => { buttons().find((button) => button.textContent === text)!.click(); });
const key = (type: string, name: string, more = {}) => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...more }));
});
const escape = () => key('keyup', 'Escape');
const outside = () => act(async () => { document.querySelector<HTMLElement>('[data-testid="web-alert-backdrop"]')!.click(); });
const ask = (...args: Parameters<typeof Alert.alert>) => act(async () => { Alert.alert(...args); });
const show = (node: React.ReactNode) => act(async () => { root.render(<><WebAlertHost />{node}</>); });

beforeEach(async () => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await show(null);
});
afterEach(async () => {
  while (dialog() && buttons().length) await act(async () => { buttons()[0].click(); });
  await act(async () => { root.unmount(); });
  container.remove();
});

it('CONTROL: before it is installed a question is not seen', async () => {
  expect(webAlertInstalled()).toBe(false);
  await ask('Block Bea?', 'She will not see it.');
  expect(dialog()).toBeNull();
  installWebAlert(); // from here on, for the tests below
  expect(webAlertInstalled()).toBe(true);
});

it('shows the title, the message and every button with its own words, and does what was pressed, once', async () => {
  const done: string[] = [];
  await ask('I need help', 'Alert the host?', [
    { text: 'Cancel', style: 'cancel', onPress: () => { done.push('cancel'); } },
    { text: 'Alert the host', style: 'destructive', onPress: () => { done.push('host'); } },
    { text: 'Open Safe Return', onPress: () => { done.push('return'); } },
  ]);
  const box = dialog()!;
  expect(box.getAttribute('aria-modal')).toBe('true');
  expect(document.getElementById(box.getAttribute('aria-labelledby')!)!.textContent).toBe('I need help');
  expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe('Alert the host?');
  expect(words()).toEqual(['Cancel', 'Alert the host', 'Open Safe Return']);
  const host = buttons()[1];
  await act(async () => { host.click(); host.click(); });
  expect(done).toEqual(['host']);
  expect(dialog()).toBeNull();
});

it('a notice without buttons has "OK", and Escape closes it', async () => {
  await ask('Report sent');
  expect(words()).toEqual(['OK']);
  await press('OK');
  expect(dialog()).toBeNull();
  await ask('Report sent');
  await escape();
  expect(dialog()).toBeNull();
});

it('Escape is the cancel button, and never another one', async () => {
  const cancel = jest.fn(); const go = jest.fn();
  await ask('Leave?', '', [{ text: 'Leave', style: 'destructive', onPress: go }, { text: 'Stay', style: 'cancel', onPress: cancel }]);
  await outside(); // it may not be dismissed: nothing
  expect(dialog()).not.toBeNull();
  await escape();
  expect([cancel.mock.calls.length, go.mock.calls.length]).toEqual([1, 0]);
  await ask('Which one?', '', [{ text: 'One', onPress: go }, { text: 'Two', onPress: go }]);
  await escape();
  expect(words()).toEqual(['One', 'Two']);
  expect(go).not.toHaveBeenCalled();
});

it('a question that can be dismissed says so to its caller, and presses no button', async () => {
  const onDismiss = jest.fn(); const go = jest.fn();
  for (const leave of [outside, escape]) {
    await ask('Which one?', '', [{ text: 'One', onPress: go }, { text: 'Two', onPress: go }], { cancelable: true, onDismiss });
    await leave();
    expect(dialog()).toBeNull();
  }
  expect([onDismiss.mock.calls.length, go.mock.calls.length]).toEqual([2, 0]);
});

it('several questions are asked one after the other, also one that an answer asks', async () => {
  await act(async () => {
    Alert.alert('First', '', [{ text: 'Next', onPress: () => Alert.alert('Third') }]);
    Alert.alert('Second');
  });
  const seen: string[] = [];
  while (dialog()) { seen.push(dialog()!.querySelector('[role="heading"]')!.textContent!); await act(async () => { buttons()[0].click(); }); }
  expect(seen).toEqual(['First', 'Second', 'Third']);
});

it('the focus goes to the cancel button, stays in the question, and goes back', async () => {
  await show(<Pressable testID="origin" accessibilityRole="button"><Text>Block</Text></Pressable>);
  const origin = container.querySelector<HTMLElement>('[data-testid="origin"]')!;
  origin.focus();
  await ask('Block?', '', [{ text: 'Block', style: 'destructive' }, { text: 'Keep', style: 'cancel' }]);
  const at = () => document.activeElement!.textContent;
  expect(at()).toBe('Keep');
  await key('keydown', 'Tab');
  expect(at()).toBe('Block');
  await key('keydown', 'Tab', { shiftKey: true });
  expect(at()).toBe('Keep');
  await act(async () => { origin.focus(); });
  expect(at()).toBe('Keep');
  await press('Keep');
  expect(document.activeElement).toBe(origin);
});

it('a question asked while its sheet closes keeps the focus on the cancel button', async () => {
  const Page = ({ open }: { open: boolean }) => <>
    <Pressable testID="origin" accessibilityRole="button"><Text>Settings</Text></Pressable>
    <Modal visible={open} animationType="none"><Pressable testID="row" accessibilityRole="button"><Text>Block user</Text></Pressable></Modal>
  </>;
  await show(<Page open={false} />);
  container.querySelector<HTMLElement>('[data-testid="origin"]')!.focus();
  await show(<Page open />);
  document.querySelector<HTMLElement>('[data-testid="row"]')!.focus();
  await ask('Block user?', '', [{ text: 'Cancel', style: 'cancel' }, { text: 'Block', style: 'destructive' }]);
  await show(<Page open={false} />);
  expect(document.activeElement!.textContent).toBe('Cancel');
});

const at = () => document.activeElement!;
/** A sheet with a button that has the focus, from which a question is asked. */
async function sheet(animationType: 'none' | 'slide', close = jest.fn()) {
  await show(<Modal visible animationType={animationType} onRequestClose={close}><Pressable testID="row" accessibilityRole="button"><Text>Report</Text></Pressable></Modal>);
  const row = document.querySelector<HTMLElement>('[data-testid="row"]')!;
  return { close, row, arrive: () => act(async () => {
    let slide: HTMLElement | null = row;
    while (slide && !slide.matches('body > div > div')) slide = slide.parentElement;
    slide!.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'in' }));
  }) };
}

it.each([
  ['the last button', [{ text: 'Inappropriate' }, { text: 'Spam' }, { text: 'Cancel', style: 'cancel' as const }]],
  ['the middle button', [{ text: 'Report' }, { text: 'Cancel', style: 'cancel' as const }, { text: 'Delete', style: 'destructive' as const }]],
])('asked from an open sheet, the focus is on Cancel, also when that is %s', async (_, choices) => {
  const { row } = await sheet('none');
  await act(async () => { row.focus(); });
  await ask('Report?', '', choices);
  expect(at().textContent).toBe('Cancel');
  await act(async () => { row.focus(); });
  expect(at().textContent).toBe('Cancel');
  await press('Cancel');
  expect(at()).toBe(row);
});

it.each([[false], [true]])('a question without a cancel button starts on the question itself, so Enter does nothing (sheet below: %s)', async (below) => {
  if (below) { const { row } = await sheet('none'); await act(async () => { row.focus(); }); }
  for (const choices of [[{ text: 'One' }, { text: 'Two' }], [{ text: 'Delete', style: 'destructive' as const }]]) {
    const go = jest.fn();
    await ask('Which one?', '', choices.map((choice) => ({ ...choice, onPress: go })));
    expect(at()).toBe(document.querySelector('[data-testid="web-alert"]'));
    await key('keydown', 'Enter'); await key('keyup', 'Enter');
    expect(go).not.toHaveBeenCalled();
    await key('keydown', 'Tab', { shiftKey: true });
    expect(at()).toBe(buttons().at(-1));
    await press(choices[0].text);
  }
  await ask('Report sent'); // CONTROL: a notice has nothing to choose
  expect(at().textContent).toBe('OK');
});

it('a question asked while a sheet slides in keeps the focus and Escape when the sheet has arrived', async () => {
  const { close, row, arrive } = await sheet('slide');
  const cancel = jest.fn();
  await ask('Report?', '', [{ text: 'Report' }, { text: 'Cancel', style: 'cancel', onPress: cancel }]);
  expect(at().textContent).toBe('Cancel');
  await arrive();
  expect(at().textContent).toBe('Cancel');
  await escape();
  expect([cancel.mock.calls.length, close.mock.calls.length]).toEqual([1, 0]);
  expect(dialog()?.contains(row)).toBe(true); // the sheet is still there, and it had really arrived
  await escape();
  expect(close).toHaveBeenCalledTimes(1);
});

it('CONTROL: a sheet that was opened after the question keeps its own focus and Escape', async () => {
  const cancel = jest.fn();
  await ask('Report?', '', [{ text: 'Report' }, { text: 'Cancel', style: 'cancel', onPress: cancel }]);
  const { close, row } = await sheet('none');
  await act(async () => { row.focus(); });
  expect(at()).toBe(row);
  await escape();
  expect([cancel.mock.calls.length, close.mock.calls.length]).toEqual([0, 1]);
  await show(null);
});

it('showAlert uses the same dialog, and not the browser\'s as well', async () => {
  const browser = { alert: jest.fn(), confirm: jest.fn() };
  Object.assign(window, browser);
  await act(async () => { showAlert('Cancel meetup?', 'All see it.', [{ text: 'Keep', style: 'cancel' }, { text: 'Cancel meetup' }]); });
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(words()).toEqual(['Keep', 'Cancel meetup']);
  expect([browser.alert.mock.calls, browser.confirm.mock.calls]).toEqual([[], []]);
});
