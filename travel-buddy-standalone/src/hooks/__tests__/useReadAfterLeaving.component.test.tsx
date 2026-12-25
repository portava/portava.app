/** A page reads again when the person comes back from another page, and not on the first visit. */
import React from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { NavigationContext } from '@react-navigation/native';
import { useReadAfterLeaving } from '../useRefreshOnReturn.ts';

const listeners = new Map<string, Set<() => void>>();
const navigation = {
  isFocused: () => true,
  addListener: (name: string, run: () => void) => {
    const all = listeners.get(name) ?? new Set();
    listeners.set(name, all.add(run));
    return () => { all.delete(run); };
  },
} as never;
const emit = (name: string) => act(async () => { listeners.get(name)?.forEach((run) => run()); });
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <NavigationContext.Provider value={navigation}>{children}</NavigationContext.Provider>
);

beforeEach(() => listeners.clear());

it('reads once for each return, never for the first visit', async () => {
  const read = jest.fn();
  await renderHook(() => useReadAfterLeaving(read), { wrapper });
  await emit('focus');
  expect(read).not.toHaveBeenCalled();
  await emit('blur');
  await emit('focus');
  expect(read).toHaveBeenCalledTimes(1);
  await emit('focus');
  expect(read).toHaveBeenCalledTimes(1);
});

it('keeps the leaving in mind while its reader changes, and calls the newest one', async () => {
  const [old, now] = [jest.fn(), jest.fn()];
  const { rerender, unmount } = await renderHook(({ read }: { read: () => void }) => useReadAfterLeaving(read), { wrapper, initialProps: { read: old } });
  await emit('blur');
  await rerender({ read: now });
  await emit('focus');
  expect(old).not.toHaveBeenCalled();
  expect(now).toHaveBeenCalledTimes(1);
  await emit('blur');
  await unmount();
  await emit('focus');
  expect(now).toHaveBeenCalledTimes(1);
});

it('does nothing outside a screen', async () => {
  const read = jest.fn();
  await renderHook(() => useReadAfterLeaving(read));
  expect(read).not.toHaveBeenCalled();
});
