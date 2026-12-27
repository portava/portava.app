import { AppState } from 'react-native';
import { askUntilRead } from '../askUntilRead.ts';

let to: (state: 'active' | 'background') => void;
const removed = jest.fn();
const listen = AppState.addEventListener;
const present = AppState.currentState;
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
let stop: () => void;

beforeEach(() => {
  jest.useFakeTimers();
  removed.mockClear();
  AppState.addEventListener = ((_type: string, listener: (state: string) => void) => {
    to = state => { AppState.currentState = state; listener(state); };
    return { remove: removed };
  }) as never;
  AppState.currentState = 'active';
});
afterEach(() => {
  stop();
  jest.useRealTimers();
  AppState.addEventListener = listen;
  AppState.currentState = present;
});

it('asks more and more slowly until it was read, and then never again', async () => {
  const ask = jest.fn(async () => false);
  stop = askUntilRead(ask);
  expect(ask).toHaveBeenCalledTimes(1);
  let asked = 1;
  for (const pause of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
    await wait(pause - 1); expect(ask).toHaveBeenCalledTimes(asked);
    await wait(1); expect(ask).toHaveBeenCalledTimes(asked += 1);
  }
  ask.mockResolvedValue(true);
  await wait(30_000); expect(ask).toHaveBeenCalledTimes(asked += 1);
  to('active');
  await wait(600_000);
  expect(ask).toHaveBeenCalledTimes(asked);
  expect(removed).toHaveBeenCalled();
});

it('counts an error, and an ask without an answer, as not read', async () => {
  const ended = jest.fn();
  const ask = jest.fn<Promise<boolean>, [AbortSignal]>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(signal => new Promise(() => { signal.addEventListener('abort', ended); }))
    .mockResolvedValue(true);
  stop = askUntilRead(ask);
  await wait(2_000); expect(ask).toHaveBeenCalledTimes(2);
  await wait(15_000); expect(ended).toHaveBeenCalledTimes(1);
  await wait(4_000); expect(ask).toHaveBeenCalledTimes(3);
});

it('is quiet in the background, asks at once on the return, and never twice at the same time', async () => {
  let answer!: (read: boolean) => void;
  const ask = jest.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  stop = askUntilRead(ask);
  AppState.currentState = 'background';
  answer(false);
  await wait(300_000); expect(ask).toHaveBeenCalledTimes(1);
  to('active'); expect(ask).toHaveBeenCalledTimes(2);
  to('active'); expect(ask).toHaveBeenCalledTimes(2);
  answer(false); await wait(0);
  to('background');
  await wait(300_000); expect(ask).toHaveBeenCalledTimes(2);
});

it('ends with whoever started it, also while an answer is on its way', async () => {
  let answer!: (read: boolean) => void;
  const ask = jest.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  stop = askUntilRead(ask);
  answer(false);
  await wait(2_000); expect(ask).toHaveBeenCalledTimes(2);
  stop();
  answer(false);
  await wait(300_000);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(removed).toHaveBeenCalled();
});
