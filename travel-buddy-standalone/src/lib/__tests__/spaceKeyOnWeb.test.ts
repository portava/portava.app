import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
import { answerSpaceOnWeb, spacePress } from '../spaceKeyOnWeb.ts';

const control = (role: string | null, more: Record<string, string> = {}, rest: object = {}) =>
  ({ tagName: 'DIV', getAttribute: (name: string) => (name === 'role' ? role : more[name] ?? null), ...rest });
const space = { key: ' ' };

test('the space bar presses every control that is switched or chosen', () => {
  for (const role of ['switch', 'radio', 'checkbox', 'tab', 'menuitem']) assert.equal(spacePress(space, control(role)), 'press', role);
});
test('it leaves alone what presses itself, what is followed with Enter, and what takes text', () => {
  assert.equal(spacePress(space, control('button')), null, 'react-native-web presses a button itself: a second press would undo it');
  assert.equal(spacePress(space, control('link')), null);
  assert.equal(spacePress(space, control(null)), null);
  assert.equal(spacePress(space, control('checkbox', {}, { tagName: 'INPUT' })), null, 'the browser presses a real checkbox itself');
  assert.equal(spacePress(space, control('switch', {}, { isContentEditable: true })), null);
  assert.equal(spacePress(space, null), null);
});
test('other keys, key combinations and an answered event stay what they are', () => {
  assert.equal(spacePress({ key: 'Enter' }, control('switch')), null);
  assert.equal(spacePress({ key: ' ', metaKey: true }, control('switch')), null);
  assert.equal(spacePress({ key: ' ', defaultPrevented: true }, control('switch')), null);
});
test('a held key presses once, and a switch that is off limits is not pressed, but neither scrolls the page', () => {
  assert.equal(spacePress({ key: ' ', repeat: true }, control('switch')), 'hold');
  assert.equal(spacePress(space, control('switch', { 'aria-disabled': 'true' })), 'hold');
});
test('one listener for the page, taken away again', () => {
  const heard: Array<(e: any) => void> = [];
  const page = { addEventListener: (_: string, f: any) => heard.push(f), removeEventListener: (_: string, f: any) => heard.splice(heard.indexOf(f), 1) } as unknown as Document;
  const stop = answerSpaceOnWeb(page);
  let pressed = 0, kept = 0;
  const hit = (more: object, role = 'switch') => heard.forEach(f => f({ key: ' ', preventDefault: () => { kept++; }, target: control(role, {}, { click: () => { pressed++; } }), ...more }));
  hit({}); hit({ repeat: true }); hit({}, 'button');
  assert.deepEqual([pressed, kept], [1, 2]);
  stop();
  assert.equal(heard.length, 0);
});
test('the whole web app listens once, from its outermost component, and no phone does', () => {
  const layout = readFileSync(fileURLToPath(new URL('../../../app/_layout.tsx', import.meta.url).href), 'utf8');
  assert.equal(layout.split('answerSpaceOnWeb(').length, 2);
  assert.match(layout, /function SpaceKeyOnWeb\(\) \{\s*useEffect\(\(\) => \(Platform\.OS === 'web' \? answerSpaceOnWeb\(\) : undefined\), \[\]\);/);
  assert.match(layout, /<\/DeploymentGate><SpaceKeyOnWeb \/><\/>\s*\);\s*\}/); // outside every gate
});
test('a phone has no page to listen to', () => { assert.doesNotThrow(() => answerSpaceOnWeb(undefined)()); });
