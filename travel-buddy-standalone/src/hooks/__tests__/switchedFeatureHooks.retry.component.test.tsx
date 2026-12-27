/**
 * Rent a Buddy and Find your circle each read their own switch, also on tabs that stay open as long as the app runs. An
 * app that was started without a server must not hide them until it is started again.
 */
import React from 'react';
import { AppState, Text } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { useRentABuddyFlag, _resetFlagCache } from '../useRentABuddyFlag.ts';
import { useCircleFlag, _resetCircleFlagCache } from '../useCircleFlag.ts';

const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
let background: () => void;

beforeEach(() => {
  jest.useFakeTimers();
  _resetFlagCache(); _resetCircleFlagCache();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    background = () => listener('background');
    return { remove: jest.fn() };
  });
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each([
  ['Rent a Buddy', useRentABuddyFlag, 'rent_buddy_enabled'],
  ['Find your circle', useCircleFlag, 'find_your_circle_enabled'],
])('%s', (_name, useSwitch, key) => {
  function State() {
    const { enabled, loading } = useSwitch();
    return <Text testID="state">{loading ? 'loading' : enabled ? 'on' : 'off'}</Text>;
  }
  const state = () => screen.getByTestId('state').props.children;

  it.each([
    ['the server cannot be reached', async () => { throw new Error('Offline'); }, 0],
    ['the server is not ready', async () => reply(503, { error: 'unavailable' }), 0],
    ['no answer comes', () => new Promise<Response>(() => {}), 15_000],
  ])('is there by itself after a start while %s', async (_what, fails, after) => {
    const asked = jest.spyOn(global, 'fetch').mockImplementation(fails);
    await render(<State />);
    await wait(after);
    expect(state()).toBe('off');
    asked.mockImplementation(async () => reply(200, { flags: { [key]: true } }));
    await wait(2_000);
    expect(state()).toBe('on');
    const settled = asked.mock.calls.length;
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(settled);
  });

  it('is not asked for again when it is switched off, in the background, or after its page has gone', async () => {
    const asked = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { flags: { [key]: false } }));
    await render(<State />);
    await wait(300_000);
    expect(state()).toBe('off');
    expect(asked).toHaveBeenCalledTimes(1);
    await cleanup();
    _resetFlagCache(); _resetCircleFlagCache();
    asked.mockRejectedValue(new Error('Offline'));
    await render(<State />);
    await wait(0);
    await act(async () => { background(); });
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(2);
    await cleanup();
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
