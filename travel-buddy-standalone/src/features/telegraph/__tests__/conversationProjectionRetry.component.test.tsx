/**
 * whether a chat is encrypted was read once per opened chat. One failed read
 * kept the message field from sending until the chat was closed and opened again.
 */
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { telegraphRealtime, type TelegraphEvent } from '../../../services/telegraphRealtimeService.ts';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { RETRY_AFTER_MS, afterRead, useConversationProjection } from '../conversation/useConversationProjection.ts';

jest.mock('../conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../conversation/conversationProjection.ts'),
  fetchConversationProjection: jest.fn(),
}));

const read = jest.mocked(fetchConversationProjection);
const wire = (isE2ee: boolean | null, degraded = false) => ({
  conversationId: 't1', conversationType: 'direct', capabilities: { canSendMessage: true }, reasons: {}, degraded,
  conversation: { memberCount: 2, isE2ee, degraded },
});
let appState: (state: AppStateStatus) => void;
let stream: (event: TelegraphEvent) => void;

beforeEach(() => {
  jest.useFakeTimers();
  read.mockReset().mockResolvedValue(null);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => { appState = listener; return { remove: jest.fn() } as never; });
  jest.spyOn(telegraphRealtime, 'subscribe').mockImplementation((listener) => { stream = listener; return () => {}; });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

const open = async (id = 't1') => {
  const view = await renderHook(({ thread }: { thread: string }) => useConversationProjection(thread), { initialProps: { thread: id } });
  await act(async () => {});
  return view;
};
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

it('reads a few times by itself, with longer and longer waits, and then stops', async () => {
  const view = await open();
  expect(view.result.current.status).toBe('unavailable');
  for (const [n, wait] of RETRY_AFTER_MS.entries()) {
    await pass(wait - 1);
    expect(read).toHaveBeenCalledTimes(n + 1);
    await pass(1);
    expect(read).toHaveBeenCalledTimes(n + 2);
  }
  await pass(3_600_000);
  expect(read).toHaveBeenCalledTimes(RETRY_AFTER_MS.length + 1);
});

it.each([
  ['a failed read', null],
  ['an answer without the setting', wire(null, true)],
])('after %s the next one is used, and then it asks no more', async (_, first) => {
  read.mockResolvedValueOnce(first).mockResolvedValueOnce(wire(false));
  const view = await open();
  expect(view.result.current).not.toMatchObject({ isE2ee: false });
  await pass(RETRY_AFTER_MS[0]!);
  expect(view.result.current).toMatchObject({ status: 'ready', isE2ee: false, degraded: false });
  await pass(3_600_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([
  ['the app returns to the foreground', () => appState('active')],
  ['the stream reconnects', () => stream({ type: 'stream.resumed' } as TelegraphEvent)],
])('reads again when %s, also after the waits are used up', async (_, happens) => {
  const view = await open();
  await pass(3_600_000);
  const before = read.mock.calls.length;
  read.mockResolvedValueOnce(wire(true));
  await act(async () => { happens(); });
  expect(read).toHaveBeenCalledTimes(before + 1);
  expect(view.result.current).toMatchObject({ status: 'ready', isE2ee: true });
});

it('a read that never answers ends, and the next one is made', async () => {
  read.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(wire(false));
  const view = await open();
  expect(view.result.current.status).toBe('loading');
  await pass(15_000);
  expect(view.result.current.status).toBe('unavailable');
  await pass(RETRY_AFTER_MS[0]!);
  expect(view.result.current).toMatchObject({ isE2ee: false });
});

it('a later failure takes nothing away that is known', async () => {
  read.mockResolvedValueOnce(wire(true));
  const view = await open();
  await act(async () => { appState('active'); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.result.current).toMatchObject({ status: 'ready', isE2ee: true });
  const known = { status: 'ready' as const, canSendMessage: true, degraded: false, memberCount: 2, isE2ee: false };
  expect(afterRead(known, { ...known, degraded: true, isE2ee: null, canSendMessage: false })).toBe(known);
  expect(afterRead(known, { ...known, canSendMessage: false })).toMatchObject({ canSendMessage: false }); // CONTROL: a full answer replaces it
});

it('an answer that says the chat is encrypted counts, also when another part of it could not be read', async () => {
  read.mockResolvedValueOnce(wire(false)).mockResolvedValueOnce({ ...wire(true, true), capabilities: { canSendMessage: false } });
  const view = await open();
  expect(view.result.current).toMatchObject({ isE2ee: false, canSendMessage: true });
  let asked: boolean | null | 'closed' = null;
  await act(async () => { asked = await view.result.current.recheck(); });
  expect(asked).toBe(true);
  // CONTROL: the part that could not be read takes nothing away.
  expect(view.result.current).toMatchObject({ status: 'ready', isE2ee: true, canSendMessage: true, degraded: false });
});

it.each([[false], [true]])('an incomplete answer never makes a chat that is known to be encrypted a plain one (known from an incomplete answer: %s)', async (degraded) => {
  read.mockResolvedValueOnce(wire(true, degraded)).mockResolvedValueOnce(wire(false, true));
  const view = await open();
  let asked: boolean | null | 'closed' = null;
  await act(async () => { asked = await view.result.current.recheck(); });
  expect([asked, view.result.current.status === 'ready' && view.result.current.isE2ee]).toEqual([true, true]);
  read.mockResolvedValueOnce(wire(false)); // CONTROL: a complete answer is the server's word
  await act(async () => { asked = await view.result.current.recheck(); });
  expect(asked).toBe(false);
});

it('recheck shares the read on its way, and answers nothing about a chat that is no longer open', async () => {
  let finish!: (value: ReturnType<typeof wire>) => void;
  read.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  const view = await open();
  const asked = [view.result.current.recheck(), view.result.current.recheck()];
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { finish(wire(false)); });
  expect(await Promise.all(asked)).toEqual([false, false]);

  read.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  const old = view.result.current.recheck();
  await view.rerender({ thread: 't2' });
  await act(async () => { finish(wire(false)); });
  expect(await old).toBeNull();
  expect(view.result.current.status).not.toBe('ready');
});

it('a complete answer that the person cannot send here is final: it is not asked again by itself, and Send hears it', async () => {
  const closed = { ...wire(null), capabilities: { canSendMessage: false } };
  read.mockResolvedValue(closed);
  const view = await open();
  await pass(3_600_000);
  expect(read).toHaveBeenCalledTimes(1);
  let asked: unknown;
  await act(async () => { asked = await view.result.current.recheck(); });
  expect(asked).toBe('closed');
});

it('CONTROL: the same answer from a server that could not read everything is asked again, and stays unknown', async () => {
  read.mockResolvedValue({ ...wire(null, true), capabilities: { canSendMessage: false } });
  const view = await open();
  await pass(3_600_000);
  expect(read).toHaveBeenCalledTimes(RETRY_AFTER_MS.length + 1);
  let asked: unknown;
  await act(async () => { asked = await view.result.current.recheck(); });
  expect(asked).toBeNull();
});
