/**
 * The two shared switches in a browser (real react-native-web): a screen reader finds each of them once, with its name
 * and its state, and there is room to press. react-native-web reads neither accessibilityState nor a role on a Switch:
 * the role landed on a second element without a name, beside the real one.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InkSwitch } from '../../../features/telegraph/ui/PageParts.tsx';
import { SaveBar, SettingsButton, SettingsSwitch, ToggleRow } from '../SettingsUI.tsx';

let root: Root;
const draw = (page: React.ReactNode) => act(async () => { root.render(page); });
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

const switches = () => Array.from(document.querySelectorAll<HTMLInputElement>('[role="switch"]'));
const heard = () => switches().map(each => [each.getAttribute('aria-label'), each.checked, each.disabled]);

it('says the name and the state of each switch once', async () => {
  const none = () => {};
  await draw(<>
    <SettingsSwitch accessibilityLabel="Use my trips" accessibilityRole="switch" value onValueChange={none} />
    <ToggleRow title="Show stamps" value={false} onValueChange={none} disabled />
    <InkSwitch accessibilityLabel="Save mobile data" value onValueChange={none} />
  </>);
  expect(heard()).toEqual([['Use my trips', true, false], ['Show stamps', false, true], ['Save mobile data', true, false]]);
});

it('gives each of them the room of a finger, and the ring of the app for the keyboard', async () => {
  await draw(<><SettingsSwitch accessibilityLabel="A" value /><InkSwitch accessibilityLabel="B" value /></>);
  for (const each of switches()) expect(each.parentElement!.matches('[data-roomy-switch]')).toBe(true);
  const styles = Array.from(document.querySelectorAll('style')).filter(style => style.textContent!.includes('data-roomy-switch'));
  expect(styles).toHaveLength(1);
  expect(styles[0].textContent).toContain('width:44px;height:44px');
  expect(styles[0].textContent).toContain(':focus-visible');
  // Ink alone is not seen on a dark page.
  expect(styles[0].textContent).toMatch(/outline:2px solid #141416;[^}]*box-shadow:0 0 0 7px #FFFFFF/i);
});

it('a press reaches the switch', async () => {
  const changed = jest.fn();
  await draw(<SettingsSwitch accessibilityLabel="Use my trips" value={false} onValueChange={changed} />);
  await act(async () => { switches()[0].click(); });
  expect(changed).toHaveBeenCalledWith(true);
});

it('a button that cannot be pressed now is grey with quiet words, not a pale version of its color', async () => {
  await draw(<><SettingsButton tone="main" label="Save" onPress={() => {}} disabled /><SettingsButton tone="main" label="Send" onPress={() => {}} /></>);
  const look = (at: number) => { const box = document.querySelectorAll<HTMLElement>('[role="button"]')[at], words = box.lastElementChild as HTMLElement; return [getComputedStyle(box).backgroundColor, getComputedStyle(words).color, getComputedStyle(box).opacity || '1']; };
  expect(look(0)).toEqual(['rgb(233, 234, 237)', 'rgb(104, 104, 111)', '1']);
  expect(look(1)).toEqual(['rgb(255, 77, 46)', 'rgb(20, 20, 22)', '1']);
});

it('a save that failed and has nothing left to save is as quiet as any other button that is off', async () => {
  await draw(<><SaveBar state="error" onPress={() => {}} disabled /><SaveBar state="error" onPress={() => {}} /></>);
  const look = (at: number) => { const box = document.querySelectorAll<HTMLElement>('[role="button"]')[at]; return [getComputedStyle(box).backgroundColor, getComputedStyle(box.lastElementChild!).color]; };
  expect(look(0)).toEqual(['rgb(244, 245, 247)', 'rgb(104, 104, 111)']);
  expect(look(1)).toEqual(['rgb(255, 77, 46)', 'rgb(20, 20, 22)']);
});
