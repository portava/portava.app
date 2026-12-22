import { AppState, TextInput } from 'react-native';
import { afterWindowReturns, cancelWindowReturn, ANDROID_RETURN_MS } from '../androidWindowReturn.ts';

let listeners: [string, () => void][];
const emit = (name: string) => { for (const [event, handler] of listeners) if (event === name) handler(); };
let focusedInput: unknown;
beforeEach(() => {
  jest.useFakeTimers();
  listeners = [];
  focusedInput = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((event: string, handler: () => void) => {
    const entry: [string, () => void] = [event, handler];
    listeners.push(entry);
    return { remove: () => { listeners = listeners.filter(item => item !== entry); } };
  }) as never);
  Object.assign(TextInput, { State: { ...TextInput.State, currentlyFocusedInput: () => focusedInput } });
});
afterEach(() => { cancelWindowReturn(); jest.restoreAllMocks(); jest.useRealTimers(); });

it('pauses behind another dialog or in the background, and waits again on return', () => {
  const move = jest.fn();
  afterWindowReturns(move);
  jest.advanceTimersByTime(500);
  emit('blur');
  jest.advanceTimersByTime(60_000);
  expect(move).not.toHaveBeenCalled();
  emit('focus');
  jest.advanceTimersByTime(ANDROID_RETURN_MS - 1);
  expect(move).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(move).toHaveBeenCalledTimes(1);
  expect(listeners).toEqual([]);
});

it('gives way to a text field focused while waiting', () => {
  const move = jest.fn();
  afterWindowReturns(move);
  focusedInput = {};
  jest.advanceTimersByTime(ANDROID_RETURN_MS);
  expect(move).not.toHaveBeenCalled();
});

it('still returns when the same text field had focus before the menu closed', () => {
  focusedInput = {};
  const move = jest.fn();
  afterWindowReturns(move);
  jest.advanceTimersByTime(ANDROID_RETURN_MS);
  expect(move).toHaveBeenCalledTimes(1);
});

it('lets only the latest request move focus', () => {
  const first = jest.fn(); const second = jest.fn();
  afterWindowReturns(first);
  afterWindowReturns(second);
  jest.advanceTimersByTime(ANDROID_RETURN_MS * 2);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});
