import { renderHook, act } from '@testing-library/react-native';
import { Alert } from 'react-native';
// Exercise the real state machine with a controllable network response.
const mockStamp = jest.fn();
const mockUnstamp = jest.fn();
// NOTE: exhaustive service stub; the test controls the two mutation results and must not initialize native Supabase.
jest.mock('../../services/stamps.ts', () => ({ stampEntity:(...args: unknown[]) => mockStamp(...args), unstampEntity:(...args: unknown[]) => mockUnstamp(...args) }));
import { useStamp } from '../useStamp.ts';
beforeEach(() => { mockStamp.mockReset(); mockUnstamp.mockReset(); });
it('coalesces taps before a loading render', async () => {
  let resolve!: (v: unknown) => void;
  mockStamp.mockImplementation(() => new Promise((r) => { resolve=r; }));
  const { result } = await renderHook(() => useStamp({ entityType:'post',entityId:'one',initialCount:3,initialIsStamped:false }));
  let a!: Promise<unknown>; let b!: Promise<unknown>;
  await act(async () => { a=result.current.toggle(); b=result.current.toggle(); });
  expect(mockStamp).toHaveBeenCalledTimes(1);
  expect(a).toBe(b);
  await act(async () => { resolve({ ok:true,data:{ count:4,isStamped:true } }); await a; });
  expect(result.current.count).toBe(4);
  expect(result.current.isLoading).toBe(false);
});
it('cannot apply an old entity result to a new card', async () => {
  let resolve!: (v: unknown) => void;
  mockStamp.mockImplementation(() => new Promise((r) => { resolve=r; }));
  const { result, rerender } = await renderHook<ReturnType<typeof useStamp>, { id: string }>(({ id }) => useStamp({ entityType:'post',entityId:id,initialCount:10,initialIsStamped:false }), { initialProps:{ id:'one' } });
  let pending!: Promise<unknown>;
  await act(async () => { pending=result.current.toggle(); });
  await rerender({ id:'two' });
  await act(async () => { resolve({ ok:true,data:{ count:999,isStamped:true } }); await pending; });
  expect(result.current.count).toBe(10); expect(result.current.isStamped).toBe(false); expect(result.current.isLoading).toBe(false);
});
it.each([['refused', async () => ({ ok: false, message: 'db_error' })], ['unanswered', async () => { throw new Error('Network request failed'); }]])('a stamp that was %s goes back and says so', async (_how, answer) => {
  const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockStamp.mockImplementation(answer);
  const view = await renderHook(() => useStamp({ entityType:'post',entityId:'one',initialCount:3,initialIsStamped:false }));
  await act(async () => { await view.result.current.toggle(); });
  expect([view.result.current.count, view.result.current.isStamped]).toEqual([3, false]);
  expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not stamp this']);
  said.mockRestore();
});

// ── add(): the double tap's entry. It may only add, and says what it did (audit A0, 2027-01-02). ──────────────────
// A double tap used to call toggle() wherever the caller forgot to look first: on Watch it took a stamp away.
describe('add() only ever adds', () => {
  const open = () => { let answer!: (v: unknown) => void; return { promise: new Promise((r) => { answer = r; }), answer: (v: unknown) => answer(v) }; };
  const start = (initialIsStamped: boolean) => renderHook(() => useStamp({ entityType:'post',entityId:'one',initialCount:3,initialIsStamped }));

  it('stamps once and says "added"', async () => {
    const request = open(); mockStamp.mockReturnValue(request.promise);
    const { result } = await start(false);
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.add(); });
    expect(outcome).toBe('added');
    expect([result.current.isStamped, result.current.count, result.current.isLoading]).toEqual([true, 4, true]);
    await act(async () => { request.answer({ ok:true,data:{ count:4,isStamped:true } }); });
    expect([result.current.isStamped, result.current.count, result.current.isLoading]).toEqual([true, 4, false]);
    expect(mockStamp.mock.calls).toEqual([['post', 'one']]);
  });

  it('on a stamped item sends nothing and says "already"', async () => {
    const { result } = await start(true);
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.add(); });
    expect(outcome).toBe('already');
    expect([mockStamp.mock.calls.length, mockUnstamp.mock.calls.length]).toEqual([0, 0]);
    expect([result.current.isStamped, result.current.count]).toEqual([true, 3]);
  });

  it('two in one frame are one request: "added", then "already"', async () => {
    mockStamp.mockReturnValue(open().promise);
    const { result } = await start(false);
    const outcomes: string[] = [];
    await act(async () => { outcomes.push(result.current.add(), result.current.add()); });
    expect(outcomes).toEqual(['added', 'already']);
    expect(mockStamp).toHaveBeenCalledTimes(1);
    expect(result.current.count).toBe(4);
  });

  it('an add that follows a toggle in the same frame does not undo it', async () => {
    mockStamp.mockReturnValue(open().promise);
    const { result } = await start(false);
    let outcome: string | undefined;
    await act(async () => { void result.current.toggle(); outcome = result.current.add(); });
    expect(outcome).toBe('already');
    expect([mockStamp.mock.calls.length, mockUnstamp.mock.calls.length]).toEqual([1, 0]);
  });

  it('while a removal is on its way it says "busy" and adds nothing, also in the same frame', async () => {
    const removal = open(); mockUnstamp.mockReturnValue(removal.promise);
    const { result } = await start(true);
    const outcomes: string[] = [];
    await act(async () => { void result.current.toggle(); outcomes.push(result.current.add()); });
    await act(async () => { outcomes.push(result.current.add()); });
    expect(outcomes).toEqual(['busy', 'busy']);
    expect(mockStamp).not.toHaveBeenCalled();
    await act(async () => { removal.answer({ ok:true,data:{ count:2,isStamped:false } }); });
    expect([result.current.isStamped, result.current.count]).toEqual([false, 2]);
    // Once the removal has been answered the item can be stamped again.
    mockStamp.mockResolvedValue({ ok:true,data:{ count:3,isStamped:true } });
    await act(async () => { outcomes.push(result.current.add()); });
    expect(outcomes[2]).toBe('added');
  });

  it('an add the server refuses goes back, and the next one may try again', async () => {
    const said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockStamp.mockResolvedValueOnce({ ok:false,message:'db_error' }).mockResolvedValueOnce({ ok:true,data:{ count:4,isStamped:true } });
    const { result } = await start(false);
    await act(async () => { result.current.add(); });
    expect([result.current.isStamped, result.current.count, result.current.isLoading]).toEqual([false, 3, false]);
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.add(); });
    expect(outcome).toBe('added');
    expect([result.current.isStamped, result.current.count]).toEqual([true, 4]);
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });

  it('an answer for a card that has been reused for another post is not applied, and the new post can be stamped', async () => {
    const old = open(); mockStamp.mockReturnValueOnce(old.promise);
    const { result, rerender } = await renderHook<ReturnType<typeof useStamp>, { id: string }>(({ id }) => useStamp({ entityType:'post',entityId:id,initialCount:10,initialIsStamped:false }), { initialProps:{ id:'one' } });
    await act(async () => { result.current.add(); });
    await rerender({ id:'two' });
    mockStamp.mockResolvedValueOnce({ ok:true,data:{ count:11,isStamped:true } });
    let outcome: string | undefined;
    await act(async () => { outcome = result.current.add(); });
    expect(outcome).toBe('added');
    await act(async () => { old.answer({ ok:true,data:{ count:999,isStamped:true } }); });
    expect([result.current.isStamped, result.current.count, result.current.isLoading]).toEqual([true, 11, false]);
    expect(mockStamp.mock.calls).toEqual([['post', 'one'], ['post', 'two']]);
  });
});
