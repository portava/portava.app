import React from 'react';
import { AppState, Keyboard, Modal, Platform, Text as SheetText, type AppStateStatus } from 'react-native';
import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useNotifications, useRecentNotifications, useUnreadNotificationCount, useNotificationStream } from '../useNotifications.ts';
import { useUnreadCounts } from '../useMessaging.ts';
import { NotificationToastProvider, showNotificationToast } from '../../components/NotificationToast.tsx';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { emitNotificationEvent, subscribeNotificationEvents } from '../../services/notificationEvents.ts';
import { bumpSocialVersion } from '../useSocialVersion.ts';
import { forgetShownAlerts, phoneAlertBehavior } from '../../lib/foregroundAlerts.ts';
import * as safeNotifications from '../../lib/safeNotifications.ts';

// NOTE: intentionally exhaustive — control the observed SDK only.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — no SDK context bootstrap.
jest.mock('../../context/SessionContext.tsx', () => ({useSession: () => ({ userId: first })}));
// NOTE: intentionally exhaustive — no external subscriptions.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({telegraphRealtime: { subscribe: () => () => {} }}));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: () => mockToken(),
}));
// NOTE: intentionally exhaustive — no native push registration.
jest.mock('../../services/pushTokenService.ts', () => ({getDeviceTimezone: () => 'UTC'}));
// Expose the exact retained press handler after native unmount.
jest.mock('react-native', () => {
  const real = jest.requireActual('react-native');
  return new Proxy(real, { get: (target, key) => key === 'Pressable' ? target.View : Reflect.get(target, key) });
});
// Record the iOS window's accessibility mode without opening a native window.
jest.mock('react-native-screens', () => ({
  ...jest.requireActual('react-native-screens'),
  FullWindowOverlay: ({ children, unstable_accessibilityContainerViewIsModal: modal }: React.ComponentProps<typeof import('react-native-screens').FullWindowOverlay>) =>
    require('react').createElement(require('react-native').View, { testID: 'toast-window', accessibilityViewIsModal: modal }, children),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const initial = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const original = global.fetch;
const xhr = global.XMLHttpRequest;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const listeners = new Set<(state: AppStateStatus) => void>();
const requests: string[] = [];
let mockToken: () => Promise<string>;
function wire(value: unknown, status = 200) { return { ok: status === 200, status, json: async () => value }; }
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const row = (id: string, userId = first) => ({
  id, userId, category: 'trips' as const, priority: 'normal' as const, eventType: 'invite', title: 'Private ' + id,
  body: 'Invite', createdAt: new Date().toISOString(), actionUrl: '/feed', readAt: null, expiresAt: null,
  imageUrl: null, sourceType: null, sourceId: null, actorId: null, metadata: {}, privacyLevel: 'standard', dismissedAt: null,
});
const page = (id: string) => wire({ notifications: [row(id)], total: 3 });
let reply: (url: string) => unknown;
const streams: Stream[] = [];
class Stream {
  constructor() { streams.push(this); }
  open = jest.fn();
  setRequestHeader = jest.fn();
  abort = jest.fn();
  send = jest.fn();
  status = 200;
  responseText = '';
  readyState = 1;
  onreadystatechange?: () => void;
  state(value: number) { this.readyState = value; this.onreadystatechange?.(); }
  onprogress?: () => void;
  part(text: string) { this.responseText += text; this.onprogress?.(); }
  event(name: string, payload: unknown) { this.part('event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n'); }
}
beforeEach(() => {
  jest.clearAllMocks();
  forgetShownAlerts(); // the tests reuse their ids
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  mockToken = async () => observedOwnerAccessToken(first, 'one');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(first);
  seedObservedOwnerSession(first, 'one');
  requests.length = streams.length = 0;
  reply = url => url.includes('unread') ? wire({ unreadCount: 6, notifications: 7 }) : page('one');
  global.fetch = jest.fn(async url => { requests.push(String(url)); return reply(String(url)); }) as unknown as typeof fetch;
  global.XMLHttpRequest = Stream as unknown as typeof XMLHttpRequest;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, cb) => {
    listeners.add(cb);
    return {remove: () => { listeners.delete(cb); }};
  });
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (initial) Object.defineProperty(AppState,'currentState',initial);
  listeners.clear();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  global.XMLHttpRequest = xhr;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});
async function change(kind: string) {
  await act(async () => {
    if (kind === 'scope') return void invalidateDiscoveryCaches();
    if (kind === 'audience') return bumpSocialVersion();
    if (kind === 'background' || kind === 'active') { for (const fn of [...listeners]) fn(kind); return; }
    const user = kind === 'switch' ? second : kind === 'logout' ? null : first;
    mockToken = async () => user ? observedOwnerAccessToken(user, 'new') : '';
    setDiscoveryViewerFromSession(user);
    emitObservedAuthEvent(user ? 'SIGNED_IN' : 'SIGNED_OUT', user ? observedOwnerSession(user, 'new') : null);
  });
}
it.each(['switch', 'session', 'logout', 'scope', 'audience', 'background'])('retires inbox, both badges, recent and old callbacks on %s', async kind => {
  const {result} = await renderHook(() => ({
    inbox: useNotifications({limit: 1}), recent: useRecentNotifications(), bell: useUnreadNotificationCount(), tabs: useUnreadCounts(),
  }));
  await act(async () => { await result.current.recent.reload(); });
  const old = result.current;
  expect([old.inbox.notifications.length, old.recent.notifications.length, old.bell.count, old.tabs.notifications]).toEqual([1,1,6,7]);
  const late = deferred<unknown>();
  reply = () => late.promise;
  await act(async () => { void old.inbox.loadMore(); void old.bell.refresh(); void old.tabs.refresh(); void old.recent.reload(); });
  reply = () => wire({ notifications: [], total: 0, unreadCount: 0 });
  await change(kind);
  await act(async () => { late.resolve(wire({ notifications: [row('past')], total: 2, unreadCount: 9 })); });
  expect(result.current.inbox.notifications).toEqual([]);
  expect(result.current.recent.notifications).toEqual([]);
  expect(result.current.bell.count).toBe(0);
  expect(result.current.tabs.notifications).toBe(0);
  const n = requests.length;
  await act(async () => { await old.inbox.markRead('one'); await old.inbox.markAllRead(); await old.inbox.dismiss('one'); });
  expect(requests.length).toBe(n);
  if (kind === 'background') {
    reply = () => page('fresh');
    await change('active');
    expect(result.current.inbox.notifications.map(r => r.id)).toEqual(['fresh']);
  }
});
it('advances with the server cursor through shrinking totals and stops on the final page', async () => {
  reply = () => wire({notifications:[row('a')],total:3,nextCursor:'first_cut'});
  const {result} = await renderHook(() => useNotifications({limit:1,category:'trips'}));
  reply = () => wire({notifications:[row('b')],total:2,nextCursor:'second_cut'});
  await act(async () => { await result.current.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=first_cut');
  expect(requests.at(-1)).toContain('category=trips');
  expect(requests.at(-1)).not.toContain('offset=');
  reply = () => wire({notifications:[row('c')],total:9,nextCursor:null});
  await act(async () => { await result.current.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=second_cut');
  expect(result.current.notifications.map(n=>n.id)).toEqual(['a','b','c']);
  const n = requests.length;
  await act(async () => { await result.current.loadMore(); });
  expect(requests).toHaveLength(n);
  await act(async () => { await result.current.reload(); });
  expect(requests.at(-1)).not.toContain('cursor=');
  expect(result.current.notifications.map(n=>n.id)).toEqual(['c']);
});
it.each([undefined,'same_cursor',''])('retains the previous page for retry when continuation is invalid (%s)',async nextCursor => {
  reply = () => wire({notifications:[row('initial')],total:2,nextCursor:'same_cursor'});
  const {result} = await renderHook(() => useNotifications({limit:1}));
  reply = () => wire({notifications:[row('unexpected')],total:2,nextCursor});
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.notifications.map(n=>n.id)).toEqual(['initial']);
  expect(result.current.error).toBeTruthy();
  reply = () => wire({notifications:[row('retried')],total:2,nextCursor:null});
  await act(async () => { await result.current.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=same_cursor');
  expect(result.current.notifications.map(n=>n.id)).toEqual(['initial','retried']);
  expect(result.current.error).toBeNull();
});
it('keeps the cursor and the other pages when two remote dismissals overlap a continuation', async () => {
  reply=()=>wire({notifications:[row('a')],total:4,nextCursor:'first'});
  const {result}=await renderHook(()=>{useNotificationStream();return useNotifications({limit:1});});
  reply=()=>wire({notifications:[row('b')],total:4,nextCursor:'second'});
  await act(async()=>{await result.current.loadMore();});
  const held=deferred<unknown>();
  reply=()=>held.promise;
  await act(async()=>{void result.current.loadMore();});
  const s=streams[0]!;
  const prior=requests.length;
  reply=()=>wire({notifications:[row('d')],total:2,nextCursor:null});
  await act(async()=>{s.event('notification.dismissed',{id:'a'});s.event('notification.dismissed',{id:'c'});});
  expect(result.current.notifications.map(n=>n.id)).toEqual(['b']);
  await act(async()=>{held.resolve(wire({notifications:[row('c')],total:4,nextCursor:'third'}));});
  expect(result.current.notifications.map(n=>n.id)).toEqual(['b','d']);
  expect(result.current.total).toBe(2);
  expect(requests.slice(prior)).toHaveLength(1);
  expect(requests.at(-1)).toContain('cursor=second');
  await act(async()=>{await result.current.loadMore();});
  expect(requests).toHaveLength(prior+1);
});

it('bounds overlapping dismissal retries and resumes at the same cursor on explicit retry',async()=>{
  reply=()=>wire({notifications:[row('kept')],total:4,nextCursor:'cut'});
  const {result}=await renderHook(()=>{useNotificationStream();return useNotifications({limit:1});});
  const s=streams[0]!;
  const prior=requests.length;
  reply=()=>{
    const id='removed'+requests.length;
    s.event('notification.dismissed',{id});
    return wire({notifications:[row(id)],total:2,nextCursor:null});
  };
  await act(async()=>{await result.current.loadMore();});
  expect(requests.length-prior).toBe(2);
  expect(result.current.moreFailed).toBe(true);
  expect(result.current.notifications.map(n=>n.id)).toEqual(['kept']);
  reply=()=>wire({notifications:[row('last')],total:2,nextCursor:null});
  await act(async()=>{await result.current.loadMore();});
  expect(requests.at(-1)).toContain('cursor=cut');
  expect(result.current.notifications.map(n=>n.id)).toEqual(['kept','last']);
  expect(result.current.error).toBeNull();
});

it('a refresh supersedes a held continuation and discards the old cursor', async () => {
  reply = () => wire({notifications:[row('stale')],total:2,nextCursor:'old_cursor'});
  const {result} = await renderHook(() => useNotifications({limit:1}));
  const held = deferred<unknown>();
  reply = () => held.promise;
  await act(async () => { void result.current.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=old_cursor');
  reply = () => wire({notifications:[row('fresh')],total:2,nextCursor:'new_cursor'});
  await act(async () => { await result.current.reload(); });
  await act(async () => { held.resolve(wire({notifications:[row('late')],total:2,nextCursor:null})); });
  expect(result.current.notifications.map(n=>n.id)).toEqual(['fresh']);
  reply = () => wire({notifications:[row('final')],total:2,nextCursor:null});
  await act(async () => { await result.current.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=new_cursor');
  expect(result.current.notifications.map(n=>n.id)).toEqual(['fresh','final']);
});
it.each(['switch','logout','session','scope','audience','background'])('discards a pending cursor walk on %s', async kind => {
  reply = () => wire({notifications:[row('owned')], total:2, nextCursor:'viewer_page'});
  const {result} = await renderHook(() => useNotifications({limit:1}));
  const old = result.current;
  const held = deferred<unknown>();
  reply = () => held.promise;
  await act(async () => { void old.loadMore(); });
  expect(requests.at(-1)).toContain('cursor=viewer_page');
  reply = () => wire({notifications:[], total:0, nextCursor:null});
  await change(kind);
  await act(async () => { held.resolve(wire({notifications:[row('stale')], total:2, nextCursor:null})); });
  expect(result.current.notifications).toEqual([]);
  await act(async () => { await old.loadMore(); });
  expect(requests.filter(url=>url.includes('cursor=viewer_page'))).toHaveLength(1);
});

it('a successful background refresh clears a page error and retires its retry', async () => {
  reply = () => wire({notifications:[row('first')],total:2,nextCursor:'old_cursor'});
  const {result} = await renderHook(() => useNotifications({limit:1}));
  reply = () => wire({},503);
  await act(async () => { await result.current.loadMore(); });
  expect(result.current.moreFailed).toBe(true);
  expect(result.current.error).toBeTruthy();
  reply = () => wire({notifications:[row('updated')],total:1,nextCursor:null});
  await act(async () => { emitNotificationEvent(row('arrived')); });
  expect(result.current.notifications.map(n=>n.id)).toEqual(['updated']);
  expect(result.current.error).toBeNull();
  expect(result.current.moreFailed).toBe(false);
});

it('ignores a stale page on filter change and coalesces duplicate pagination', async () => {
  let category: 'trips' | 'plans' = 'trips';
  const {result, rerender} = await renderHook(() => useNotifications({category, limit: 1}));
  const late = deferred<unknown>();
  reply = () => late.promise;
  await act(async () => { void result.current.loadMore(); void result.current.loadMore(); });
  expect(requests.filter(u => u.includes('offset=1'))).toHaveLength(1);
  category = 'plans';
  reply = () => wire({ notifications: [{...row('plan'),category}], total: 1 });
  await rerender({});
  await act(async () => { late.resolve(page('old')); });
  expect(result.current.notifications.map(r => r.id)).toEqual(['plan']);
});
it.each(['markRead','dismiss','markAllRead'] as const)('reconciles a rejected %s and allows retry', async action => {
  const {result} = await renderHook(() => useNotifications());
  const run = () => action === 'markAllRead' ? result.current.markAllRead() : result.current[action]('one');
  reply = u => u.includes('?') ? page('one') : wire({ok: false}, 500);
  await act(async () => { await run(); });
  expect(result.current.notifications[0]?.readAt).toBeNull();
  expect(result.current.error).toBeTruthy();
  reply = u => u.includes('?') ? wire({notifications: [], total: 0}) : wire({ok:true, marked:1});
  await act(async () => { await run(); });
  expect(result.current.notifications).toEqual([]);
  expect(result.current.error).toBeNull();
});
it('refuses a mismatched token before a delayed write', async () => {
  const { result } = await renderHook(() => useNotifications());
  mockToken = async () => observedOwnerAccessToken(second, 'two');
  await act(async () => { await result.current.dismiss('one'); });
  expect(requests.some(u => u.includes('/dismiss'))).toBe(false);
});
function pressHandler(text: string): () => void {
  let node: ReturnType<typeof screen.getByText> | null = screen.getByText(text);
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error('Missing notification button');
  return node.props.onPress;
}
function Live() {
  useNotificationStream();
  const {notifications} = useNotifications();
  const { count } = useUnreadNotificationCount();
  const { Text } = require('react-native');
  return <NotificationToastProvider><Text>{notifications.map(n => n.id).join(',') + '/' + count}</Text></NotificationToastProvider>;
}
it('rereads the current inbox, recent rows and badge on a cross-worker refresh without creating a toast', async () => {
  const seen = jest.fn();
  const stop = subscribeNotificationEvents(seen);
  try {
    const {result} = await renderHook(() => {
      useNotificationStream();
      return {inbox:useNotifications(), recent:useRecentNotifications(), bell:useUnreadNotificationCount()};
    });
    await act(async () => { await result.current.recent.reload(); });
    const count = requests.length;
    const s = streams[0]!;
    reply = url => url.includes('unread') ? wire({unreadCount:2}) : page('current');
    await act(async () => { s.event('inbox.invalidated', {userId:second}); });
    expect(requests).toHaveLength(count);
    await act(async () => { s.event('inbox.invalidated', {}); });
    expect(result.current.inbox.notifications.map(r=>r.id)).toEqual(['current']);
    expect(result.current.recent.notifications.map(r=>r.id)).toEqual(['current']);
    expect(result.current.bell.count).toBe(2);
    expect(requests).toHaveLength(count+3);
    expect(seen).not.toHaveBeenCalled();
    await change('switch');
    const next = requests.length;
    await act(async () => { s.event('inbox.invalidated', {}); });
    expect(requests).toHaveLength(next);
  } finally { stop(); }
});

it('does not replay an earlier creation over a remote dismissal or retained callback',async () => {
  const seen=jest.fn();
  const stop=subscribeNotificationEvents(seen);
  try {
    const {result}=await renderHook(() => {
      useNotificationStream();
      return {inbox:useNotifications(),recent:useRecentNotifications()};
    });
    await act(async () => { await result.current.recent.reload(); });
    const old=result.current.inbox.notifications[0]!;
    const gate=deferred<unknown>();
    reply=()=>gate.promise;
    const s=streams[0]!;
    await act(async () => { s.event('notification.dismissed',{id:old.id}); });
    expect(result.current.inbox.isCurrent(old)).toBe(false);
    expect(result.current.recent.notifications).toEqual([]);
    await act(async () => { s.event('notification.created',row(old.id)); });
    expect(seen).not.toHaveBeenCalled();
    await act(async () => { gate.resolve(wire({notifications:[],total:0})); });
    expect(result.current.inbox.notifications).toEqual([]);
    expect(result.current.recent.notifications).toEqual([]);
  } finally { stop(); }
});

it('recovers a missed worker update once when the notification stream reconnects',async () => {
  jest.useFakeTimers();
  const {result}=await renderHook(() => { useNotificationStream(); return useNotifications(); });
  const originalCount=requests.length;
  await act(async () => { streams[0]!.state(2); streams[0]!.state(3); streams[0]!.state(4); });
  expect(requests).toHaveLength(originalCount);
  reply=()=>page('after-gap');
  await act(async () => { jest.advanceTimersByTime(5000); });
  expect(streams).toHaveLength(2);
  await act(async () => { streams[1]!.state(2); streams[1]!.state(3); streams[1]!.part(': ping\n\n'); });
  expect(result.current.notifications.map(r=>r.id)).toEqual(['after-gap']);
  expect(requests).toHaveLength(originalCount+1);
});

it('parses split stream frames once, reconciles dismissals and stops on access.revoked', async () => {
  const seen = jest.fn();
  const stop = subscribeNotificationEvents(seen);
  try {
    await render(<Live />);
    expect(screen.getByText('one/6')).toBeTruthy();
    const s = streams[0]!;
    const frame = 'event: notification.created\r\ndata: ' + JSON.stringify(row('new')) + '\r\n\r\n';
    await act(async () => { s.part(frame.slice(0,38)); s.part(frame.slice(38)); s.part(frame); });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Private new')).toBeTruthy();
    reply = u => u.includes('unread') ? wire({unreadCount: 5}) : wire({notifications: [],total: 0});
    await act(async () => { s.event('notification.dismissed', {id:'new'}); });
    expect(screen.queryByText('Private new')).toBeNull();
    expect(screen.getByText('/5')).toBeTruthy();
    await act(async () => { s.event('notification.created', row('last')); });
    expect(screen.getByText('Private last')).toBeTruthy();
    await act(async () => { s.event('access.revoked', {status:403}); s.event('notification.created', row('ghost')); });
    expect(screen.queryByText(/Private/)).toBeNull();
    expect(screen.getByText('/0')).toBeTruthy();
    expect(s.abort).toHaveBeenCalled();
    expect(streams).toHaveLength(1);
  } finally { stop(); }
});
it('silences a former stream, queued toast and retained navigation callback', async () => {
  const push = jest.spyOn(router, 'push');
  showNotificationToast(row('queued'));
  await change('switch');
  reply = () => wire({notifications: [], total: 0});
  await render(<Live />);
  expect(screen.queryByText('Private queued')).toBeNull();
  const s = streams[0]!;
  await act(async () => { s.event('notification.created', row('valid',second)); });
  expect(screen.getByText('Private valid')).toBeTruthy();
  const press = pressHandler('Private valid');
  await change('audience');
  await act(async () => { press(); s.event('notification.created',row('later',second)); });
  expect(push).not.toHaveBeenCalled();
  expect(screen.queryByText(/Private/)).toBeNull();
});
it('accepts the server projection without userId, normalizes local paths and rejects foreign events', async () => {
  const push = jest.spyOn(router,'push');
  await render(<Live />);
  const s = streams[0]!;
  const {id, category, priority, eventType, title, body, actionUrl, createdAt} = row('valid');
  await act(async () => {
    s.event('notification.created', row('foreign', second));
    s.event('notification.created', {...row('expired'), expiresAt: new Date(0).toISOString()});
  });
  expect(screen.queryByText(/Private/)).toBeNull();
  await act(async () => { s.event('notification.created', {id, category, priority, eventType, title, body, actionUrl, createdAt}); });
  await act(async () => { pressHandler('Private valid')(); });
  expect(push).toHaveBeenCalledWith('/(tabs)');
});
it.each(['ios', 'android'] as const)('keeps an ordinary banner nonmodal on %s and uses the window above iPhone sheets', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  await render(<NotificationToastProvider><Modal visible><SheetText>Comments</SheetText></Modal></NotificationToastProvider>);
  expect(screen.queryByTestId('toast-window')).toBeNull();
  await act(async () => { showNotificationToast(row('plain')); });
  expect(screen.getByText('Private plain')).toBeTruthy();
  const layer = screen.queryByTestId('toast-window');
  if (os === 'ios') {
    expect(layer?.props.accessibilityViewIsModal).toBe(false);
    expect(within(screen.getByTestId('toast-window')).getByText('Private plain')).toBeTruthy();
  } else expect(layer).toBeNull();
  expect(screen.getByText('Comments')).toBeTruthy();
  expect(dismiss).not.toHaveBeenCalled();
  await change('logout');
  expect(screen.queryByTestId('toast-window')).toBeNull();
  expect(screen.queryByText('Private plain')).toBeNull();
});
it('a notice the phone has already shown by push does not come a second time from the stream', async () => {
  await render(<Live />);
  phoneAlertBehavior({ notificationId: 'pushed' });
  await act(async () => { streams[0]!.event('notification.created', row('pushed')); streams[0]!.event('notification.created', row('fresh')); });
  expect(screen.queryByText('Private pushed')).toBeNull();
  expect(screen.getByText('Private fresh')).toBeTruthy();
});
it('sounds what is urgent and what somebody writes who asks for help, once, also when the push comes too', async () => {
  const alertNow = jest.spyOn(safeNotifications, 'alertNow').mockResolvedValue(true);
  await render(<Live />);
  const s = streams[0]!;
  await act(async () => { s.event('notification.created', { ...row('sos'), category: 'safe_return', priority: 'urgent' }); });
  expect(screen.getByText('Private sos')).toBeTruthy();
  expect(alertNow.mock.calls).toEqual([[{ title: 'Private sos', body: 'Invite', data: { actionUrl: '/feed' } }]]);
  expect(phoneAlertBehavior({ notificationId: 'sos' }).shouldPlaySound).toBe(false);
  await act(async () => { s.event('notification.created', { ...row('plea'), eventType: 'telegraph.message', cause: 'SAFETY' }); });
  expect(alertNow.mock.calls[1]).toEqual([{ title: 'Private plea', body: 'Invite', data: { actionUrl: '/feed' } }]);
  expect(phoneAlertBehavior({ notificationId: 'plea', cause: 'SAFETY' }).shouldShowBanner).toBe(false);
  await act(async () => { s.event('notification.created', { ...row('plain'), eventType: 'telegraph.message', cause: 'MESSAGE' }); });
  expect(screen.getByText('Private plain')).toBeTruthy();
  phoneAlertBehavior({ notificationId: 'pushed' }); // the push was quicker and has rung
  await act(async () => { s.event('notification.created', { ...row('pushed'), priority: 'urgent' }); });
  expect(alertNow).toHaveBeenCalledTimes(2);
});
it('does not connect after token resolution in the background', async () => {
  const delayed = deferred<string>();
  mockToken = () => delayed.promise;
  await renderHook(() => useNotificationStream());
  await change('background');
  await act(async () => { delayed.resolve(observedOwnerAccessToken(first,'one')); });
  expect(streams).toHaveLength(0);
  await change('active');
  expect(streams).toHaveLength(1);
});
it('drops foreign and expired REST data and never optimistically shows a foreign recent event', async () => {
  reply = () => wire({notifications: [row('foreign',second), {...row('expired'),expiresAt:new Date(0).toISOString()}], total:2});
  const {result} = await renderHook(() => ({ inbox: useNotifications(), recent: useRecentNotifications() }));
  await act(async () => { await result.current.recent.reload(); emitNotificationEvent(row('foreign',second)); });
  expect(result.current.inbox.notifications).toEqual([]);
  expect(result.current.recent.notifications).toEqual([]);
});

// NOTE: intentionally exhaustive — omit navigation chrome and real avatars.
jest.mock('../useNavBarCollapse', () => ({useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null}));
// NOTE: intentionally exhaustive — only the focus interval belongs to this screen.
jest.mock('../usePosts', () => ({FEED_FOCUS_TTL_MS: 1000}));
// NOTE: intentionally exhaustive — no profile lookups.
jest.mock('../../components/interaction/UserAvatarButton', () => ({UserAvatarButton: () => null}));
// NOTE: intentionally exhaustive — no profile lookups.
jest.mock('../../components/interaction/UserNameButton', () => ({UserNameButton: () => null}));
import ActivityCenter from '../../../app/notifications.tsx';
import { useNotificationPreferences } from '../useNotifications.ts';

it('does not report an unreadable inbox as all caught up and supports retry', async () => {
  reply = () => wire({}, 500);
  await render(<ActivityCenter />);
  expect(screen.queryByText('All caught up')).toBeNull();
  reply = () => page('fresh');
  await act(async () => { pressHandler('Try again')(); });
  expect(screen.getByText('Private fresh')).toBeTruthy();
});
it('ignores retained card and featured consent actions after the session changes', async () => {
  const push = jest.spyOn(router,'push');
  reply = () => wire({ notifications: [row('card'), {...row('permission'), eventType:'featured.permission_request',actionUrl:'/post/post1', metadata:{featuredId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', postId:'post1'}}], total:2 });
  await render(<ActivityCenter />);
  const tap = pressHandler('Private card');
  const accept = pressHandler('Accept');
  reply = () => wire({notifications: [], total:0});
  await change('session');
  await act(async () => { tap(); accept(); });
  expect(push).not.toHaveBeenCalled();
  expect(requests.filter(u => u.includes('/accept-permission/'))).toEqual([]);
});
it('keeps incoming invites scoped and does not accept from a retired Requests pane', async () => {
  reply = () => wire({notifications: [],total:0, items:[{id:'old', type:'trip_invite',direction:'incoming',targetName:'Private trip'}]});
  await render(<ActivityCenter />);
  await act(async () => { pressHandler('Requests')(); });
  const accept = pressHandler('Accept');
  reply = () => wire({notifications: [], total:0, items:[]});
  await change('switch');
  await act(async () => { accept(); });
  expect(requests.filter(u => u.endsWith('/accept'))).toEqual([]);
  expect(screen.queryByText('Private trip')).toBeNull();
});
it('keeps the last confirmed preferences only for this session and reloads saved categories', async () => {
  let muted = false;
  reply = () => wire({ok:true,preferences:{userId:first, pushEnabled:true},categoryPreferences:[{category:'trips',pushEnabled:!muted}]});
  const {result} = await renderHook(() => useNotificationPreferences());
  expect(result.current.categoryPreferences[0]?.pushEnabled).toBe(true);
  const save = result.current.save;
  muted = true;
  await act(async () => { await save({categoryPreferences:[{category:'trips',pushEnabled:false,inAppEnabled:true,emailEnabled:false,digestEnabled:false}]}); });
  expect(result.current.categoryPreferences[0]?.pushEnabled).toBe(false);
  await change('switch');
  const n = requests.length;
  await act(async () => { await save({pushEnabled:false}); });
  expect(requests).toHaveLength(n);
  expect(result.current.preferences).toBeNull();
});

it('clears a refused session, waits for foreground and then checks again', async () => {
  const { result } = await renderHook(() => useNotifications());
  expect(result.current.notifications).toHaveLength(1);
  reply = () => wire({},403);
  await act(async () => { await result.current.reload(); });
  expect(result.current.notifications).toHaveLength(0);
  const n = requests.length;
  await act(async () => { emitNotificationEvent(row('new')); });
  expect(requests).toHaveLength(n);
  reply = () => page('returned');
  await change('background');
  await change('active');
  expect(result.current.notifications[0]?.id).toBe('returned');
});
it('expires a notification in the foreground without waiting for the next safety poll', async () => {
  jest.useFakeTimers();
  const expiresAt = new Date(Date.now() + 1000).toISOString();
  reply = () => wire({notifications:[{...row('timed'),expiresAt}],total:1});
  const { result } = await renderHook(() => ({inbox:useNotifications(), recent:useRecentNotifications()}));
  await act(async () => { await result.current.recent.reload(); });
  expect(result.current.inbox.notifications).toHaveLength(1);
  expect(result.current.recent.notifications).toHaveLength(1);
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(result.current.inbox.notifications).toEqual([]);
  expect(result.current.recent.notifications).toEqual([]);
});
it('does not send a dismiss after audience withdrawal during token refresh', async () => {
  const { result } = await renderHook(() => useNotifications());
  const delayed = deferred<string>();
  mockToken = () => delayed.promise;
  await act(async () => { void result.current.dismiss('one'); });
  await change('audience');
  await act(async () => { delayed.resolve(observedOwnerAccessToken(first,'one')); });
  expect(requests.filter(url => url.endsWith('/dismiss'))).toEqual([]);
});
it('rejects a malformed success acknowledgement and coalesces duplicate taps', async () => {
  const { result } = await renderHook(() => useNotifications());
  const delayed = deferred<unknown>();
  reply = url => url.endsWith('/read') ? delayed.promise : page('one');
  await act(async () => { void result.current.markRead('one'); void result.current.markRead('one'); });
  expect(result.current.pending).toBe(1);
  expect(requests.filter(url => url.endsWith('/read'))).toHaveLength(1);
  await act(async () => { delayed.resolve(wire({ok:false})); });
  expect(result.current.pending).toBe(0);
  expect(result.current.error).toBeTruthy();
  expect(result.current.notifications[0]?.readAt).toBeNull();
});

import { TripInviteSheet } from '../../components/TripInviteSheet.tsx';
// NOTE: intentionally exhaustive — these invitations do not load images.
jest.mock('../../components/ui/Avatar.tsx', () => ({ Avatar: () => null }));
it.each(['switch','during-refresh','after-send'])('keeps the invitation and its local banner with the initiating viewer on %s', async kind => {
  const complete = jest.fn();
  const late = deferred<unknown>();
  const token = deferred<string>();
  reply = url => url.endsWith('/invite') ? late.promise : wire({ members:[],invited:[],groupMembers:[],otherFollowers: [{id:'guest', name:'Guest'}] });
  await render(<NotificationToastProvider>
    <TripInviteSheet visible tripId="trip" onDismiss={() => {}} onInviteSent={complete}/>
  </NotificationToastProvider>);
  const invite = pressHandler('Invite');
  if (kind === 'during-refresh') mockToken = () => token.promise;
  if (kind !== 'switch') await act(async () => { invite(); });
  reply = () => wire({members:[], invited:[],groupMembers:[],otherFollowers: []});
  await change(kind === 'switch' ? 'switch' : 'session');
  if (kind === 'switch') await act(async () => { invite(); });
  await act(async () => {
    token.resolve(observedOwnerAccessToken(first,'new'));
    late.resolve(wire({status: 'pending'}));
  });
  expect(requests.filter(url => url.endsWith('/invite'))).toHaveLength(kind === 'after-send' ? 1 : 0);
  expect(complete).not.toHaveBeenCalled();
  expect(screen.queryByText('Guest')).toBeNull();
  expect(screen.queryByText(/(Invite|Invitation) sent/)).toBeNull();
});

it.each(['invited','already_member','unconfirmed'])('uses the actual trip response for %s and sends once', async status => {
  const complete = jest.fn();
  const late = deferred<unknown>();
  reply = url => url.endsWith('/invite') ? late.promise : wire({ members:[],invited:[],groupMembers:[],otherFollowers: [{id:second, name:'Guest'}] });
  await render(<NotificationToastProvider>
    <TripInviteSheet visible tripId={first} onDismiss={() => {}} onInviteSent={complete}/>
  </NotificationToastProvider>);
  const invite = pressHandler('Invite');
  await act(async () => { invite(); invite(); });
  expect(requests.filter(url => url.endsWith('/invite'))).toHaveLength(1);
  expect(complete).not.toHaveBeenCalled();
  expect(screen.queryByText(/(Invite|Invitation) sent/)).toBeNull();
  await act(async () => { late.resolve(wire(status === 'already_member'
    ? {status, role:'member',idempotent:true} : status === 'invited' ? {status,tripId:first,userId:second} : {})); });
  await act(async () => { invite(); });
  expect(requests.filter(url => url.endsWith('/invite'))).toHaveLength(1);
  expect(complete).toHaveBeenCalledTimes(status === 'invited' ? 1 : 0);
  if (status === 'invited') expect(screen.getByText('Invitation sent')).toBeTruthy();
  else expect(screen.queryByText(/(Invite|Invitation) sent/)).toBeNull();
  if (status === 'unconfirmed') expect(screen.getByText('Invitation not confirmed')).toBeTruthy();
});

it.each(['incomplete','contradiction','member','pending','duplicates'])('checks the trip sheet roster for %s',async kind => {
  const guest = {id:second,name:'Guest'};
  reply = url => url.endsWith('/members')
    ? wire({members:kind === 'member' || kind === 'contradiction' ? [guest] : [],
      invited:kind === 'incomplete' ? undefined : ['pending','contradiction'].includes(kind) ? [guest] : []})
    : wire({groupMembers:[], otherFollowers:[guest,guest]});
  await render(<NotificationToastProvider>
    <TripInviteSheet visible tripId={first} onDismiss={() => {}}/>
  </NotificationToastProvider>);
  expect(screen.queryAllByText('Invite')).toHaveLength(kind === 'duplicates' ? 1 : 0);
  if (kind === 'incomplete' || kind === 'contradiction') expect(screen.getByText('Retry')).toBeTruthy();
  if (kind === 'pending') expect(screen.getByText('Pending')).toBeTruthy();
});

it('reads the guest list again before retrying an uncertain send on trip detail',async () => {
  const guest = {id:second,name:'Guest'};
  let committed = false;
  reply = url => {
    if (url.endsWith('/invite')) { committed = true; return wire({},503); }
    return url.endsWith('/members') ? wire({members:[],invited:committed ? [guest] : []})
      : wire({groupMembers:[],otherFollowers:[guest]});
  };
  await render(<NotificationToastProvider>
    <TripInviteSheet visible tripId={first} onDismiss={() => {}}/>
  </NotificationToastProvider>);
  const invite = pressHandler('Invite');
  await act(async () => { invite(); });
  await act(async () => { pressHandler('Check guest list')(); });
  expect(screen.getByText('Pending')).toBeTruthy();
  await act(async () => { invite(); });
  expect(requests.filter(url => url.endsWith('/invite'))).toHaveLength(1);
});
