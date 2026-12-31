/**
 * The text of a post on Watch in a browser: where the keyboard is when it opens and closes, what a screen reader hears,
 * and that the wheel at its end does not go on to the next video. Runs via jest.web.config.js.
 */
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WatchPostText } from '../WatchPostText.tsx';

const TEXT = 'Ten minutes after the rain stopped, every sign in the street stood twice in the puddles.';
let host: HTMLDivElement, root: Root, close: () => void;
function Page({ cut = true }: { cut?: boolean | 'unmeasured' }) {
  const [open, setOpen] = useState(false);
  close = () => setOpen(false);
  return <WatchPostText text={TEXT} lines={2} cut={cut} open={open} room={140} scrolls onOpen={setOpen} onHeight={() => {}} look={{ words: null, more: null }} />;
}
const show = (page: React.ReactElement) => act(async () => { root.render(page); });
const button = () => host.querySelector<HTMLElement>('[role="button"]')!;
const open = () => act(async () => { button().click(); });
const text = () => host.querySelector<HTMLElement>('[data-testid="watch-text-page"]');

beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

it('says whether it is open', async () => {
  await show(<Page />);
  expect([button().textContent, button().getAttribute('aria-expanded')]).toEqual([`${TEXT}Show more`, 'false']);
  await open();
  expect([button().textContent, button().getAttribute('aria-expanded')]).toEqual(['Show less', 'true']);
});

it('the open text takes the keyboard, so that the arrow keys move it, and is read as what it is', async () => {
  await show(<Page />);
  await open();
  const page = text()!;
  expect(document.activeElement).toBe(page);
  expect([page.tabIndex, page.getAttribute('role')]).toEqual([0, 'group']);
  expect(document.getElementById(page.getAttribute('aria-labelledby')!)!.textContent).toBe(TEXT);
});

it('"Show less" gives the keyboard back to the text', async () => {
  await show(<Page />);
  await open(); await open();
  expect(text()).toBeNull();
  expect(document.activeElement).toBe(button());
});

it('a text that closes with its video takes nobody along', async () => {
  await show(<Page />);
  await open();
  const elsewhere = document.createElement('button'); document.body.appendChild(elsewhere); elsewhere.focus();
  await act(async () => { close(); });
  expect(document.activeElement).toBe(elsewhere);
  elsewhere.remove();
});

it('keeps the wheel at its end, and no more than its room', async () => {
  await show(<Page />);
  await open();
  const look = getComputedStyle(text()!);
  expect(look.maxHeight).toBe('140px');
  expect(['auto', 'scroll']).toContain(look.overflowY);
  // jsdom does not know the property itself; react-native-web writes it as a class of its own.
  const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules)).map(rule => rule.cssText);
  expect(rules.some(rule => /overscroll-behavior/.test(rule)) || /overscroll/i.test(text()!.className + (text()!.getAttribute('style') ?? ''))).toBe(true);
});

it('the copy that is only measured is heard by nobody and pressed by nobody', async () => {
  await show(<Page cut="unmeasured" />);
  const hidden = host.querySelector<HTMLElement>('[aria-hidden="true"]')!;
  expect(hidden.textContent).toBe(TEXT);
  expect(button().contains(hidden)).toBe(false);
});

it('an open text is drawn anew where it has to be measured anew: a browser speaks up only for a height that changes', async () => {
  const page = (round: number) => <WatchPostText text={TEXT} lines={2} cut open room={140} scrolls round={round} onOpen={() => {}} onHeight={() => {}} look={{ words: null, more: null }} />;
  const words = () => Array.from(host.querySelectorAll('[id]')).find(node => node.textContent === TEXT);
  await show(page(0));
  const before = words();
  await show(page(0));
  expect(words()).toBe(before);
  await show(page(1));
  expect(words()).toBeTruthy();
  expect(words()).not.toBe(before);
});

it('a text that stands there whole is no button', async () => {
  await show(<Page cut={false} />);
  expect(button()).toBeNull();
  expect(host.textContent).toBe(TEXT);
});
