/** The space bar in a browser, on the real controls of react-native-web: each is pressed once, and never twice. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import { answerSpaceOnWeb } from '../spaceKeyOnWeb.ts';

const pressed: string[] = [];
const Control = ({ role, name = role, disabled = false, children }: { role: string; name?: string; disabled?: boolean; children?: React.ReactNode }) => (
  <Pressable accessibilityRole={role as never} accessibilityLabel={name} disabled={disabled} accessibilityState={{ disabled }} onPress={() => { pressed.push(name); }}>
    <Text>{name}</Text>{children}
  </Pressable>
);

let root: Root, stop: () => void;
/**
 * A key as a browser sends it: down, down again while it is held, up, and then the click that a browser makes of it on a
 * <button>, which jsdom does not. Says whether the page would have scrolled.
 */
async function space(name: string, held = 0) {
  const at = document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
  at.focus();
  const send = (type: string, repeat = false) => { const event = new KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true, cancelable: true, repeat }); at.dispatchEvent(event); return !event.defaultPrevented; };
  const own = at.tagName === 'BUTTON';
  let scrolls = false;
  await act(async () => {
    scrolls = send('keydown');
    for (let i = 0; i < held; i++) scrolls = send('keydown', true) || scrolls;
    if (send('keyup') && scrolls && own) at.click();
  });
  return scrolls && !own; // a <button> answers the key and does not scroll
}
beforeEach(async () => {
  pressed.length = 0;
  stop = answerSpaceOnWeb();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(
    <View>
      {['switch', 'radio', 'checkbox', 'tab', 'menuitem', 'button', 'link'].map(role => <Control key={role} role={role} />)}
      <Control role="switch" name="shut" disabled />
      <Control role="button" name="row"><Control role="switch" name="inside" /></Control>
      <Switch accessibilityLabel="native" value={false} onValueChange={() => { pressed.push('native'); }} />
      <Control role="tab" name="around the field"><TextInput accessibilityLabel="Search" /></Control>
    </View>,
  ); });
});
afterEach(async () => { stop(); await act(async () => { root.unmount(); }); document.body.replaceChildren(); });

it.each(['switch', 'radio', 'checkbox', 'tab', 'menuitem', 'button'])('presses a %s once, also while the key is held, and the page stays where it is', async role => {
  expect(await space(role, 3)).toBe(false);
  expect(pressed).toEqual([role]);
});

it('without it, none but the button answers', async () => {
  stop();
  for (const role of ['switch', 'radio', 'checkbox', 'tab', 'menuitem', 'button']) await space(role);
  expect(pressed).toEqual(['button']);
});

it('presses a switch inside a row, and not the row', async () => {
  await space('inside');
  expect(pressed).toEqual(['inside']);
});

it('leaves a switch that is off limits alone, and does not scroll there', async () => {
  expect(await space('shut')).toBe(false);
  expect(pressed).toEqual([]);
});

it('leaves a link, a text field and the browser’s own checkbox to the browser', async () => {
  expect([await space('link'), await space('Search'), await space('native')]).toEqual([true, true, true]);
  expect(pressed).toEqual([]);
});
