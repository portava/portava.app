/**
 * Alert.alert in a browser (lib/webAlert.ts and WebAlertHost), with the real
 * react-native-web, whose own Alert.alert is an empty function.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Alert, Modal, Pressable, Text, TextInput } from 'react-native';
import { installWebAlert, webAlertInstalled } from '../../lib/webAlert.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { QUIET_MS, WebAlertHost } from '../WebAlertHost.tsx';

let root: Root;
let container: HTMLDivElement;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttons = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="web-alert"] [role="button"]'));
const words = () => buttons().map((button) => button.textContent);
const press = (text: string) => act(async () => { buttons().find((button) => button.textContent === text)!.click(); });
const key = (type: string, name: string, more = {}) => act(async () => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...more }));
});
/** Lets the first moment of a question pass, in which no press counts. */
let passed = 0;
const later = () => { passed += QUIET_MS; };
const escape = async () => { later(); await key('keydown', 'Escape'); await key('keyup', 'Escape'); };
const outside = () => act(async () => { document.querySelector<HTMLElement>('[data-testid="web-alert-backdrop"]')!.click(); });
const ask = (...args: Parameters<typeof Alert.alert>) => act(async () => { Alert.alert(...args); });
const show = (node: React.ReactNode) => act(async () => { root.render(<><WebAlertHost />{node}</>); });

const realNow = performance.now.bind(performance);
beforeAll(() => { jest.spyOn(performance, 'now').mockImplementation(() => realNow() + passed); });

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

/** A click of a mouse or a finger. The browser counts in `detail` the clicks that quickly follow each other in one place. */
const mouse = (text: string, detail = 1) => act(async () => {
  buttons().find((button) => button.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
});
/** What a browser does with a key on a <button>, and jsdom does not: Enter clicks at once and again while it is held, space when it is let go. */
async function pressKey(name: 'Enter' | ' ', held = 0) {
  const send = async (type: string, repeat = false) => {
    const event = new KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true });
    await act(async () => { at().dispatchEvent(event); });
    return !event.defaultPrevented;
  };
  const click = () => act(async () => { if (at().matches('button')) (at() as HTMLElement).click(); });
  for (let i = 0; i <= held; i++) if (await send('keydown', i > 0) && name === 'Enter') await click();
  if (await send('keyup') && name === ' ') await click();
}

describe('a press that was meant for something else', () => {
  const report = async () => {
    const spam = jest.fn();
    await ask('Bea', '', [{ text: 'Report', onPress: () => Alert.alert('Why?', '', [{ text: 'Spam', onPress: spam }, { text: 'Cancel', style: 'cancel' }]) }, { text: 'Cancel', style: 'cancel' }]);
    later();
    return spam;
  };

  it('a double click does not answer the next question, however slow it is, and a new click does', async () => {
    const spam = await report();
    await mouse('Report');
    await mouse('Spam', 2);
    later(); // a slow double click, as somebody can set it
    await mouse('Spam', 2); await mouse('Spam', 3);
    expect(spam).not.toHaveBeenCalled();
    expect(words()).toEqual(['Spam', 'Cancel']);
    await mouse('Spam');
    expect(spam).toHaveBeenCalledTimes(1);
  });

  it('a double tap, which is not counted, does not answer the next question', async () => {
    const spam = await report();
    await mouse('Report');
    await mouse('Spam');
    expect(spam).not.toHaveBeenCalled();
    await mouse('Spam', 2); // still in the first moment
    expect(spam).not.toHaveBeenCalled();
    later();
    await mouse('Spam', 3); // somebody who goes on clicking here is heard
    expect(spam).toHaveBeenCalledTimes(1);
  });

  it('nor does it dismiss the next question outside its buttons', async () => {
    const onDismiss = jest.fn();
    await ask('Which one?', '', [{ text: 'One' }, { text: 'Two' }], { cancelable: true, onDismiss });
    const click = () => act(async () => {
      document.querySelector('[data-testid="web-alert-backdrop"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    await click();
    expect(onDismiss).not.toHaveBeenCalled();
    later(); await click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it.each(['Enter', ' '] as const)('a key "%s" in the first moment, or one that is still held, does not answer; a new one does', async (name) => {
    await show(<Pressable testID="origin" accessibilityRole="button"><Text>Block</Text></Pressable>);
    container.querySelector<HTMLElement>('[data-testid="origin"]')!.focus();
    const ok = jest.fn();
    await ask('Report sent', '', [{ text: 'OK', onPress: ok }]);
    expect(at().textContent).toBe('OK');
    await pressKey(name);
    later();
    const repeated = new KeyboardEvent('keydown', { key: name, repeat: true, bubbles: true, cancelable: true });
    await act(async () => { at().dispatchEvent(repeated); });
    expect(repeated.defaultPrevented).toBe(true);
    expect(ok).not.toHaveBeenCalled();
    await pressKey(name, 2);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it('Enter that is held on one question does not answer the next', async () => {
    const spam = jest.fn();
    await ask('First', '', [{ text: 'Next', onPress: () => Alert.alert('Second', '', [{ text: 'Spam', onPress: spam }]) }]);
    later();
    await pressKey('Enter', 5);
    expect(words()).toEqual(['Spam']);
    expect(spam).not.toHaveBeenCalled();
  });

  it('Escape in the first moment closes neither the notice nor the sheet below', async () => {
    const { close } = await sheet('none');
    await ask('Report sent');
    await key('keydown', 'Escape'); await key('keyup', 'Escape');
    expect(words()).toEqual(['OK']);
    expect(close).not.toHaveBeenCalled();
    await escape();
    expect(words()).toEqual([]);
  });
});

it.each([
  ['a notice', undefined, 'OK'],
  ['a question', [{ text: 'Block', style: 'destructive' as const }, { text: 'Keep', style: 'cancel' as const }], 'Block'],
])('somebody who is typing does not answer %s with the next keys, and reaches its buttons with Tab', async (_, choices, first) => {
  await show(<TextInput testID="field" />);
  const field = container.querySelector<HTMLElement>('[data-testid="field"]')!;
  field.focus();
  await ask('Report sent', '', choices);
  expect(at()).toBe(document.querySelector('[data-testid="web-alert"]'));
  for (let i = 0; i < 3; i++) { await pressKey(' '); await pressKey('Enter'); later(); }
  expect(dialog()).not.toBeNull();
  await key('keydown', 'Tab');
  expect(at().textContent).toBe(first);
  await pressKey('Enter');
  expect(dialog()).toBeNull();
  expect(at()).toBe(field);
});

it('a long list of choices scrolls, and one or two buttons are never cut', async () => {
  // jsdom has no layout; what a browser scrolls and shrinks is decided by these styles.
  const area = () => {
    const box = document.querySelector<HTMLElement>('[data-testid="web-alert"]')!;
    let node = buttons()[0].parentElement!;
    while (node.parentElement !== box) node = node.parentElement!;
    expect(buttons().every((button) => node.contains(button))).toBe(true);
    const { overflowY, flexShrink, minHeight } = getComputedStyle(node);
    return { overflowY, flexShrink, minHeight };
  };
  await ask('Share with…', '', [...Array.from({ length: 10 }, (_, i) => ({ text: `Contact ${i}` })), { text: 'Cancel', style: 'cancel' }]);
  expect(area()).toEqual({ overflowY: 'auto', flexShrink: '100', minHeight: '186px' });
  await press('Cancel');
  for (const choices of [undefined, [{ text: 'One' }, { text: 'Two' }]]) {
    await ask('Report sent', '', choices);
    expect(area().flexShrink).toBe('0');
    await press(choices ? 'One' : 'OK');
  }
});

it('the open question has the role "dialog" and its name also when the sheet below has arrived later', async () => {
  const { row, arrive } = await sheet('slide');
  await ask('Report?', 'Why?', [{ text: 'Report' }, { text: 'Cancel', style: 'cancel' }]);
  const named = () => {
    const box = buttons()[0].closest('[role="dialog"]');
    return [box?.contains(row), box && document.getElementById(box.getAttribute('aria-labelledby')!)?.textContent];
  };
  expect(named()).toEqual([false, 'Report?']);
  await arrive();
  expect(row.closest('[role="dialog"]')).not.toBeNull(); // CONTROL: the sheet took the role over
  expect(named()).toEqual([false, 'Report?']);
});

describe('the account changes', () => {
  beforeEach(() => { setDiscoveryViewerFromSession('ann'); });
  afterEach(() => { setDiscoveryViewerFromSession(null); });
  const signIn = (id: string | null) => act(async () => { setDiscoveryViewerFromSession(id); });

  it('to another person: the open question and those that wait go, no button is pressed, and who waits for the answer is told', async () => {
    const pressed = jest.fn(); const onDismiss = jest.fn();
    await ask('Block Bea?', '', [{ text: 'Block', onPress: pressed }, { text: 'Cancel', style: 'cancel', onPress: pressed }]);
    await ask('Turn it off?', '', [{ text: 'Cancel', style: 'cancel', onPress: pressed }, { text: 'Turn off', onPress: pressed }], { onDismiss });
    await signIn('ben');
    expect(dialog()).toBeNull();
    expect([pressed.mock.calls.length, onDismiss.mock.calls.length]).toEqual([0, 1]);
    await ask('For Ben');
    expect(dialog()!.textContent).toContain('For Ben');
  });

  it('to nobody, or back to the same person: they still read what became of their call for help', async () => {
    await ask('Your request for help was not sent');
    await signIn(null);
    expect(dialog()!.textContent).toContain('Your request for help was not sent');
    await signIn('ann');
    expect(dialog()!.textContent).toContain('Your request for help was not sent');
    await signIn(null); await signIn('ben');
    expect(dialog()).toBeNull();
  });

  it('a notice told after signing out goes with the account it names, and stays for that person', async () => {
    const help = () => act(async () => { showAlert('Request for help', 'It was not sent.', undefined, { account: 'u:ann' }); });
    await signIn(null); await help();
    expect(dialog()!.textContent).toContain('It was not sent.');
    await signIn('ann');
    expect(dialog()!.textContent).toContain('It was not sent.');
    await signIn(null); await signIn('ben');
    expect(dialog()).toBeNull();
    await help(); // Ben is here already
    expect(dialog()).toBeNull();
  });

  it('a notice of nobody, or one that names no account while nobody is signed in, stays', async () => {
    await act(async () => { showAlert('For everybody', undefined, undefined, { account: null }); });
    await signIn('ben');
    expect(dialog()!.textContent).toContain('For everybody');
    await press('OK');
    await signIn(null); await ask('Check your email');
    await signIn('ben');
    expect(dialog()!.textContent).toContain('Check your email');
  });
});

it('an act that cannot be undone is red and never the strong button, and two answers may stand one under the other', async () => {
  const drawn = (text: string) => {
    const button = buttons().find((one) => one.textContent === text)!;
    const { backgroundColor, minHeight } = getComputedStyle(button);
    return { ground: backgroundColor, words: getComputedStyle(button.firstElementChild!).color, minHeight };
  };
  const RED = 'rgb(179, 38, 30)', INK = 'rgb(20, 20, 22)';
  await ask('Delete the trip?', 'It cannot be undone.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive' }]);
  expect(drawn('Delete')).toMatchObject({ words: RED, minHeight: '52px' });
  expect(drawn('Delete').ground).not.toBe(RED);
  expect(drawn('Cancel')).toMatchObject({ words: INK, minHeight: '52px' });
  expect(getComputedStyle(buttons()[0].parentElement!)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
  expect(document.activeElement!.textContent).toBe('Cancel');
  await press('Cancel');
  await ask('Leave the page?', '', [{ text: 'Cancel', style: 'cancel' }, { text: 'Leave' }]); // CONTROL: a plain answer is the strong one
  expect(drawn('Leave')).toMatchObject({ ground: INK, minHeight: '52px' });
  await press('Cancel');
});
