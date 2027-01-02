import React from 'react';
import { AppState, Text } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { FeatureFlagsProvider, useFeatureFlags } from '../FeatureFlagsContext.tsx';

function State() {
  const { isEnabled, loading } = useFeatureFlags();
  return <Text testID="state">{loading ? 'loading' : isEnabled('map_contributions_enabled') ? 'on' : 'off'}</Text>;
}

const state = () => screen.getByTestId('state').props.children;
const mount = () => render(<FeatureFlagsProvider><State /></FeatureFlagsProvider>);
const reply = (value: boolean) => ({
  ok: true,
  json: async () => ({ flags: { map_contributions_enabled: value } }),
}) as Response;
let foreground: () => void; let background: () => void;
const refresh = () => act(async () => { foreground(); });

beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    foreground = () => listener('active'); background = () => listener('background');
    return { remove: jest.fn() };
  });
});

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

it('ignores a late startup response after the foreground refresh turned a feature off', async () => {
  let finish!: (value: Response) => void;
  const first = new Promise<Response>(resolve => { finish = resolve; });
  jest.spyOn(global, 'fetch').mockReturnValueOnce(first).mockResolvedValue(reply(false));
  await mount();
  expect(state()).toBe('loading');
  await refresh();
  expect(state()).toBe('off');
  await act(async () => { finish(reply(true)); });
  expect(state()).toBe('off');
});

it('checks response order after the body has finished loading', async () => {
  let finish!: (value: unknown) => void;
  const slowBody = new Promise(resolve => { finish = resolve; });
  jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply(false))
    .mockResolvedValueOnce({ ok: true, json: () => slowBody } as Response)
    .mockResolvedValue(reply(true));
  await mount();
  await refresh();
  await refresh();
  expect(state()).toBe('on');
  await act(async () => { finish({ flags: { map_contributions_enabled: false } }); });
  expect(state()).toBe('on');
});

it('keeps the last good settings when a refresh fails', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(reply(true)).mockRejectedValue(new Error('Offline'));
  await mount();
  expect(state()).toBe('on');
  await refresh();
  expect(state()).toBe('on');
});

it('keeps a failed startup closed and can recover on the next refresh', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: false } as Response).mockResolvedValue(reply(true));
  await mount();
  expect(state()).toBe('off');
  await refresh();
  expect(state()).toBe('on');
});

it('does not clear valid settings on a malformed list', async () => {
  jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(reply(true))
    .mockResolvedValue({ ok: true, json: async () => ({ flags: [] }) } as Response);
  await mount();
  await refresh();
  expect(state()).toBe('on');
});

it('does not finish loading on behalf of a newer request', async () => {
  let finish!: (value: Response) => void;
  let fail!: (reason: Error) => void;
  const first = new Promise<Response>(resolve => { finish = resolve; });
  const newer = new Promise<Response>((_, reject) => { fail = reject; });
  jest.spyOn(global, 'fetch').mockReturnValueOnce(first).mockReturnValue(newer);
  await mount();
  await refresh();
  await act(async () => { finish(reply(true)); });
  expect(state()).toBe('loading');
  await act(async () => { fail(new Error('Offline')); });
  expect(state()).toBe('off');
});

describe('an app that was started without a server', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('asks again by itself, more and more slowly, until the settings are there', async () => {
    const asked = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Offline'));
    await mount();
    expect(state()).toBe('off');
    await wait(2_000); expect(asked).toHaveBeenCalledTimes(2);
    await wait(3_999); expect(asked).toHaveBeenCalledTimes(2);
    await wait(1); expect(asked).toHaveBeenCalledTimes(3);
    await wait(120_000);
    const before = asked.mock.calls.length; expect(before).toBeLessThanOrEqual(9);
    asked.mockResolvedValue(reply(true));
    await wait(30_000);
    expect(state()).toBe('on');
    const settled = asked.mock.calls.length;
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(settled);
  });

  it('is quiet in the background and after it is gone', async () => {
    const asked = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Offline'));
    await mount();
    await act(async () => { background(); });
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(1);
    await refresh();
    expect(asked).toHaveBeenCalledTimes(2);
    await cleanup();
    await wait(300_000);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['is accepted and never answered', () => new Promise<Response>(() => {})],
    ['begins to answer and never ends', async () => ({ ok: true, json: () => new Promise(() => {}) }) as Response],
  ])('does not wait for ever for a request that %s', async (_what, never) => {
    const asked = jest.spyOn(global, 'fetch').mockImplementation(never);
    await mount();
    await wait(14_999); expect(state()).toBe('loading');
    await wait(1); expect(state()).toBe('off');
    asked.mockResolvedValue(reply(true));
    await wait(2_000);
    expect(state()).toBe('on');
  });
});
