/** The switch of the outing pages in a browser: a real switch that the space bar turns once, by the app's one listener. */
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { answerSpaceOnWeb } from '../../../lib/spaceKeyOnWeb.ts';
import { RoamSwitch } from '../roamLook.tsx';

let root: Root, stop: () => void, turns = 0;
function Page() {
  const [on, setOn] = useState(false);
  return <RoamSwitch label="Keep a waitlist" help="Travelers can wait for a place." on={on} run={() => { turns++; setOn(!on); }} />;
}
beforeEach(async () => {
  turns = 0;
  stop = answerSpaceOnWeb();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<Page />); });
});
afterEach(async () => { stop(); await act(async () => { root.unmount(); }); document.body.replaceChildren(); });

const control = () => document.querySelector<HTMLElement>('[role="switch"]')!;
async function press(key: string) {
  let scrolls = false;
  await act(async () => {
    for (const [type, repeat] of [['keydown', false], ['keydown', true], ['keyup', false]] as const) {
      const event = new KeyboardEvent(type, { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, repeat });
      control().dispatchEvent(event);
      if (type === 'keydown' && !event.defaultPrevented) scrolls = true;
    }
  });
  return scrolls;
}

it('says that it is a switch, what it does and whether it is on', async () => {
  expect(control().getAttribute('aria-label')).toBe('Keep a waitlist, Travelers can wait for a place.');
  expect(control().getAttribute('aria-checked')).toBe('false');
  expect(control().hasAttribute('aria-pressed')).toBe(false);
});

it('is turned once by the space bar, also while the key is held, and the page does not scroll', async () => {
  await act(async () => { control().focus(); });
  expect(document.activeElement).toBe(control());
  expect(await press(' ')).toBe(false);
  expect([turns, control().getAttribute('aria-checked')]).toEqual([1, 'true']);
  await press(' ');
  expect([turns, control().getAttribute('aria-checked')]).toEqual([2, 'false']);
});
