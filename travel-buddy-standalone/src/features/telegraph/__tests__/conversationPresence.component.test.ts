import { act, renderHook, cleanup } from '@testing-library/react-native';
import { AppState, type ViewToken } from 'react-native';
import { useConversationTyping, TYPING_IDLE_MS, TYPING_TTL_MS } from '../lifecycle/useConversationTyping.ts';
import { useConversationViewport } from '../lifecycle/useConversationViewport.ts';
import type { ReadStateMessage } from '../lifecycle/useThreadReadState.ts';
import type { TelegraphEvent } from '../../../services/telegraphRealtimeService.ts';

const mockSendTyping = jest.fn();
const mockListeners = new Set<(event: TelegraphEvent) => void>();
// NOTE: isolated transport boundary: no real conversations or authentication.
jest.mock('../../../services/messaging.ts', () => ({ sendTyping: (...args: unknown[]) => mockSendTyping(...args) }));
// NOTE: isolated transport boundary; events are explicitly controlled below.
jest.mock('../../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: { subscribe: (listener: (event: TelegraphEvent) => void) => { mockListeners.add(listener); return () => mockListeners.delete(listener); } } }));
const appListeners = new Set<(state: string) => void>();
const emit = (type: TelegraphEvent['type'], userId = 'other', threadId: string | undefined = 'thread') => {
  for (const listener of [...mockListeners]) listener({type, threadId, payload:{userId}, ts:'2026-11-12T00:00:00Z'});
};
const app = (state: string) => { for (const listener of [...appListeners]) listener(state); };
beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active', writable: true });
  jest.useFakeTimers(); jest.clearAllMocks(); mockListeners.clear(); appListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, listener: (state: string) => void) => { appListeners.add(listener); return {remove:()=>appListeners.delete(listener)}; }) as never);
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); });

it('shows only other people in the exact thread, expires presence and honors stopped', async () => {
  const hook = await renderHook(() => useConversationTyping('thread', 'me'));
  await act(async()=> { emit('typing.started', 'me'); emit('typing.started', 'elsewhere', 'different'); for(const listener of mockListeners) listener({type:'typing.started', payload:{userId:'unscoped'}, ts:''}); });
  expect(hook.result.current.typingUserIds).toEqual([]);
  await act(async()=> { emit('typing.started'); }); expect(hook.result.current.typingUserIds).toEqual(['other']);
  await act(async()=> { emit('typing.stopped'); }); expect(hook.result.current.typingUserIds).toEqual([]);
  await act(async()=> { emit('typing.started'); await jest.advanceTimersByTimeAsync(TYPING_TTL_MS); });
  expect(hook.result.current.typingUserIds).toEqual([]);
});
it('sends one stop after idle, no repeated stop on every data-saver keystroke', async()=> {
  const hook=await renderHook(()=>useConversationTyping('thread','me'));
  await act(async()=> { hook.result.current.notifyTyping(true); hook.result.current.notifyTyping(true); });
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me']]);
  await act(async()=> { await jest.advanceTimersByTimeAsync(TYPING_IDLE_MS); for(let n=0;n<20;n++) hook.result.current.notifyTyping(false); });
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me'],['thread',false,'me']]);
});
it('stops and clears on background, suppresses events and sends until foreground',async()=> {
  const hook=await renderHook(()=>useConversationTyping('thread','me'));
  await act(async()=> { hook.result.current.notifyTyping(true); emit('typing.started'); app('background'); });
  expect(hook.result.current.typingUserIds).toEqual([]);
  await act(async()=> { emit('typing.started'); hook.result.current.notifyTyping(true); });
  expect(hook.result.current.typingUserIds).toEqual([]);
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me'],['thread',false,'me']]);
  await act(async()=> { app('active'); await jest.advanceTimersByTimeAsync(2000); hook.result.current.notifyTyping(true); });
  expect(mockSendTyping).toHaveBeenLastCalledWith('thread',true,'me');
});
it('clears old account typing without sending its stop under the replacement account',async()=> {
  const hook=await renderHook<ReturnType<typeof useConversationTyping>, {viewer: string}>(({viewer})=>useConversationTyping('thread',viewer),{initialProps:{viewer:'me'}});
  await act(async()=> { hook.result.current.notifyTyping(true); emit('typing.started'); });
  await hook.rerender({viewer:'next'});
  expect(hook.result.current.typingUserIds).toEqual([]);
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me']]);
  await act(async()=> { await jest.advanceTimersByTimeAsync(10_000); });
  expect(mockSendTyping).toHaveBeenCalledTimes(1);
});
it('leaving a conversation sends stop for that thread once, and revocation clears received presence',async()=> {
  const hook=await renderHook<ReturnType<typeof useConversationTyping>, {thread: string}>(({thread})=>useConversationTyping(thread,'me'),{initialProps:{thread:'thread'}});
  await act(async()=> { hook.result.current.notifyTyping(true); });
  await hook.rerender({thread:'second'});
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me'],['thread',false,'me']]);
  await act(async()=> { emit('typing.started','peer','second'); emit('access.revoked','peer','second'); });
  expect(hook.result.current.typingUserIds).toEqual([]);
});

const message = (n: number, senderId='other'): ReadStateMessage => ({id:`m${n}`,senderId,createdAt:`2026-11-12T00:${String(n).padStart(2,'0')}:00Z`,sequence:n});
const view = (...ids: string[]) => ({viewableItems:ids.map(id=>({isViewable:true,item:{_t:'msg',data:{id}},key:id,index:0})) as ViewToken[]});
const scroll = (away:boolean) => ({nativeEvent:{contentSize:{height:1000,width:400},layoutMeasurement:{height:500,width:400},contentOffset:{y:away?0:500,x:0}}}) as Parameters<ReturnType<typeof useConversationViewport>['onScroll']>[0];
it('keeps history position, counts incoming arrivals, and only clears them after actual visibility',async()=> {
  const scrollToEnd=jest.fn(); const list={current:{scrollToEnd,scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const hook=await renderHook<ReturnType<typeof useConversationViewport>, {messages: ReadStateMessage[]}>(({messages})=>useConversationViewport('thread','me',messages,list),{initialProps:{messages:[message(1),message(2)]}});
  expect(hook.result.current.visibleMessageIds).toEqual([]); expect(hook.result.current.newMessageCount).toBe(0);
  await act(async()=> { hook.result.current.onContentSizeChange(); hook.result.current.onScroll(scroll(false)); hook.result.current.onScroll(scroll(true)); hook.result.current.onViewableItemsChanged(view('m1')); });
  scrollToEnd.mockClear();
  await hook.rerender({messages:[message(1),message(2),message(3)]});
  await act(async()=> { hook.result.current.onContentSizeChange(); });
  expect(scrollToEnd).not.toHaveBeenCalled(); expect(hook.result.current.newMessageCount).toBe(1);
  expect(hook.result.current.visibleMessageIds).toEqual(['m1']);
  await act(async()=> { hook.result.current.jumpToLatest(); });
  expect(scrollToEnd).toHaveBeenCalledWith({animated:true}); expect(hook.result.current.newMessageCount).toBe(1);
  await act(async()=> { hook.result.current.onViewableItemsChanged(view('m2','m3')); });
  expect(hook.result.current.newMessageCount).toBe(0);
});
it('automatically follows near the end, excludes history and own sends, and resets on viewer changes',async()=> {
  const scrollToEnd=jest.fn(); const list={current:{scrollToEnd,scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const hook=await renderHook<ReturnType<typeof useConversationViewport>, {messages: ReadStateMessage[]; viewer: string}>(({messages,viewer})=>useConversationViewport('thread',viewer,messages,list),{initialProps:{messages:[message(2)],viewer:'me'}});
  await act(async()=> { hook.result.current.onContentSizeChange(); }); scrollToEnd.mockClear();
  await hook.rerender({messages:[message(1),message(2)],viewer:'me'});
  await act(async()=> { hook.result.current.onContentSizeChange(); }); expect(scrollToEnd).not.toHaveBeenCalled();
  await hook.rerender({messages:[message(1),message(2),message(3,'me')],viewer:'me'});
  await act(async()=> { hook.result.current.onContentSizeChange(); hook.result.current.onViewableItemsChanged(view('m3')); });
  expect(scrollToEnd).toHaveBeenCalledTimes(1); expect(hook.result.current.newMessageCount).toBe(0);
  await hook.rerender({messages:[],viewer:'next'}); expect(hook.result.current.visibleMessageIds).toEqual([]); expect(hook.result.current.newMessageCount).toBe(0);
});

it('keeps the newest message in view while rows grow or a bar takes height, until the reader scrolls up',async()=> {
  const scrollToEnd=jest.fn(); const list={current:{scrollToEnd,scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const rows=[message(1),message(2)];
  const hook=await renderHook(()=>useConversationViewport('thread','me',rows,list));
  const at=(y:number)=>({nativeEvent:{contentSize:{height:1000,width:400},layoutMeasurement:{height:500,width:400},contentOffset:{y,x:0}}}) as Parameters<ReturnType<typeof useConversationViewport>['onScroll']>[0];
  await act(async()=> { hook.result.current.onContentSizeChange(); hook.result.current.onScroll(at(500)); });
  scrollToEnd.mockClear();
  await act(async()=> { hook.result.current.onLayout(); hook.result.current.onContentSizeChange(); });
  expect(scrollToEnd.mock.calls).toEqual([[{animated:false}],[{animated:false}]]);
  scrollToEnd.mockClear();
  await act(async()=> { hook.result.current.onScroll(at(430)); hook.result.current.onLayout(); hook.result.current.onContentSizeChange(); });
  expect(scrollToEnd).not.toHaveBeenCalled();
});

it('takes only a message before the oldest one for history: the time of this phone and the order of arrival decide nothing',async()=> {
  const scrollToEnd=jest.fn(); const list={current:{scrollToEnd,scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const mine=(createdAt:string): ReadStateMessage => ({id:'waiting',senderId:'me',createdAt,deliveryStatus:'failed'});
  for (const waiting of [mine('2030-01-01T00:00:00Z'),mine('2000-01-01T00:00:00Z')]) {
    const hook=await renderHook<ReturnType<typeof useConversationViewport>, {messages: ReadStateMessage[]}>(({messages})=>useConversationViewport('thread','me',messages,list),{initialProps:{messages:[waiting]}});
    const follows=async(...messages: ReadStateMessage[])=> { scrollToEnd.mockClear(); await hook.rerender({messages}); await act(async()=> { hook.result.current.onContentSizeChange(); }); return scrollToEnd.mock.calls.length===1; };
    expect(await follows(message(2),message(3),waiting)).toBe(true); // the first page: it is not new, and it is no history that came in above
    expect(hook.result.current.newMessageCount).toBe(0);
    expect(await follows(message(2),message(3),message(5,'me'),waiting)).toBe(true);
    expect(await follows(message(2),message(3),message(4),message(5,'me'),waiting)).toBe(true); // sent before the own one, and heard of after it
    expect(hook.result.current.newMessageCount).toBe(1);
    expect(await follows(message(1),message(2),message(3),message(4),message(5,'me'),waiting)).toBe(false); // history
    expect(hook.result.current.newMessageCount).toBe(1);
    await hook.unmount();
  }
});

it('goes the rest of the way when its jump to the end lands short, once, and never against the reader',async()=> {
  const scrollToOffset=jest.fn(); const list={current:{scrollToEnd:jest.fn(),scrollToOffset}} as Parameters<typeof useConversationViewport>[3];
  const rows=[message(1),message(2)];
  const hook=await renderHook(()=>useConversationViewport('thread','me',rows,list));
  const at=(y:number,height=392,content=601)=>({nativeEvent:{contentSize:{height:content,width:400},layoutMeasurement:{height,width:400},contentOffset:{y,x:0}}}) as Parameters<ReturnType<typeof useConversationViewport>['onScroll']>[0];
  const { onContentSizeChange, onLayout, onScroll } = hook.result.current;
  // As on an iPhone at a cold start: a line came under two rows, and the end was worked out without them.
  await act(async()=> { onContentSizeChange(); onLayout(); onScroll(at(145)); });
  expect(scrollToOffset.mock.calls).toEqual([[{offset:209,animated:false}]]);
  await act(async()=> { onScroll(at(209)); onScroll(at(200)); onScroll(at(185)); }); // it arrived; then the reader moves up
  expect(scrollToOffset).toHaveBeenCalledTimes(1);
  await act(async()=> { onScroll(at(209)); onLayout(); onScroll(at(206)); }); // a jump that moved nothing, then the reader
  expect(scrollToOffset).toHaveBeenCalledTimes(1);
  await act(async()=> { onScroll(at(100)); onContentSizeChange(); onScroll(at(100,392,700)); }); // reading further up
  expect(scrollToOffset).toHaveBeenCalledTimes(1);
});

it('on its way to the end it takes no late report for the reader, until a finger ends that',async()=> {
  const list={current:{scrollToEnd:jest.fn(),scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const hook=await renderHook<ReturnType<typeof useConversationViewport>, {messages: ReadStateMessage[]}>(({messages})=>useConversationViewport('thread','me',messages,list),{initialProps:{messages:[message(1),message(2)]}});
  const scrolls=async(y:number)=> { await act(async()=> { hook.result.current.onScroll({nativeEvent:{contentSize:{height:2000,width:400},layoutMeasurement:{height:500,width:400},contentOffset:{y,x:0}}} as Parameters<ReturnType<typeof useConversationViewport>['onScroll']>[0]); }); return hook.result.current.follows(); };
  await scrolls(800);
  await act(async()=> { hook.result.current.jumpToLatest(); });
  expect(await scrolls(740)).toBe(true);
  await act(async()=> { hook.result.current.release(); });
  expect(await scrolls(1420)).toBe(false);
  await hook.rerender({messages:[message(1),message(2),message(3)]}); // so near the end it follows again
  expect(hook.result.current.follows()).toBe(true);
  expect(await scrolls(1300)).toBe(false); // and this is the reader's
  await hook.unmount();
});

it('does not take the list for a reader: a jump that lands short, or a bar that opens, keeps the end',async()=> {
  const scrollToEnd=jest.fn(); const list={current:{scrollToEnd,scrollToOffset:jest.fn()}} as Parameters<typeof useConversationViewport>[3];
  const rows=[message(1),message(2)];
  const hook=await renderHook(()=>useConversationViewport('thread','me',rows,list));
  const at=(y:number,height:number,content:number)=>({nativeEvent:{contentSize:{height:content,width:400},layoutMeasurement:{height,width:400},contentOffset:{y,x:0}}}) as Parameters<ReturnType<typeof useConversationViewport>['onScroll']>[0];
  for (const event of [at(200,500,800), at(430,500,1000), at(430,420,1000), at(425,400,1000)]) { // short of the end; then two bars take 100, and the list slides with them
    scrollToEnd.mockClear();
    await act(async()=> { hook.result.current.onScroll(event); hook.result.current.onLayout(); hook.result.current.onContentSizeChange(); });
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
  }
  scrollToEnd.mockClear();
  await act(async()=> { hook.result.current.onScroll(at(380,400,1000)); hook.result.current.onLayout(); });
  expect(scrollToEnd).not.toHaveBeenCalled(); // the reader went up
});

it('a background stop waits behind an in-flight start and coalesces intermediate pulses', async()=> {
  let release!:()=>void;
  mockSendTyping.mockReturnValueOnce(new Promise<void>(resolve=>{release=resolve;}));
  const hook=await renderHook(()=>useConversationTyping('thread','me'));
  await act(async()=>{hook.result.current.notifyTyping(true);});
  await act(async()=>{await jest.advanceTimersByTimeAsync(2_100);hook.result.current.notifyTyping(true);app('background');});
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me']]);
  await act(async()=>{release();});
  expect(mockSendTyping.mock.calls).toEqual([['thread',true,'me'],['thread',false,'me']]);
});
