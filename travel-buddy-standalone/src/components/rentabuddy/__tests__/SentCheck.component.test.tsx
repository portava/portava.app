/** The look after a lost reply, in the two moments the screens do not reach by themselves. */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { SentCheckNotice, useSentCheck, type FindSent, type SentCheck } from '../SentCheck.tsx';

let check: SentCheck;
function Screen() { check = useSentCheck(); return <SentCheckNotice check={check} what="offer" />; }
const look = (find: FindSent) => act(async () => { void check.look(find); });

it('a look that fails did not find that nothing was sent', async () => {
  await render(<Screen />);
  await look(async () => { throw new Error('broken'); });
  expect(screen.getByText(/could not be checked/)).toBeTruthy();
  expect(check.locked).toBe(true);
});

it('an answer that comes after the person went on says nothing about what is on the screen now', async () => {
  await render(<Screen />);
  let answer!: (id: string) => void;
  await look(() => new Promise((resolve) => { answer = resolve; }));
  expect(screen.getByText(/Checking whether your offer was sent/)).toBeTruthy(); // CONTROL
  await act(async () => { check.clear(); });
  await act(async () => { answer('found-1'); });
  expect(screen.queryByTestId('sent-check')).toBeNull();
  expect(check.locked).toBe(false);
});
