/**
 * Opening a saved or searched message in its conversation, on the mounted screen with its real list.
 *
 * Jest draws rows but measures nothing, so `Device` plays the phone: it gives every drawn row its height, reports the
 * new content size, moves the list when the list asks for it, and reports that scroll. Rows differ in height, as
 * messages do, so a place worked out from the average row is wrong until the rows around it are measured.
 */
import React from 'react';
import { Alert, AppState, FlatList, Keyboard, Platform, ScrollView } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { fetchSafetyMode } from '../safety/safetyModeApi.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { fetchCoordination, postQuickState } from '../coordination/coordinationApi.ts';
import * as messaging from '../../../services/messaging.ts';
import { fetchLayers } from '../layers/layersApi.ts';
import { sendTypedFromChat } from '../kinds/sendTypedFromChat.ts';

const mockParams: Record<string, string> = {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
let mockSnapshot: unknown = null;
const mockCache = { save: jest.fn(), clear: jest.fn() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional SDK transport stub. Keep session changes observable to the real owner checks.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }),
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentional provider stubs for the mounted route.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => mockSession }));
jest.mock('../../../context/CallContext', () => ({ useCallState: () => ({ phase: 'idle' }), useCallActions: () => ({ startDirectCall: jest.fn() }) }));
jest.mock('../../../context/BlockedIdsContext', () => ({
  ...jest.requireActual('../../../context/BlockedIdsContext'), useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set() }),
}));
// NOTE: intentionally exhaustive — the stored copy, one object for the whole test.
jest.mock('../../../hooks/useSnapshotCache.ts', () => ({ useSnapshotCache: () => ({ snapshot: mockSnapshot, ...mockCache }) }));
jest.mock('../conversation/conversationProjection.ts', () => ({
  ...jest.requireActual('../conversation/conversationProjection.ts'), fetchConversationProjection: jest.fn(async () => null),
}));
jest.mock('../sharedContext/api.ts', () => ({ ...jest.requireActual('../sharedContext/api.ts'), fetchConversationHeader: jest.fn() }));
jest.mock('../safety/safetyModeApi.ts', () => ({ ...jest.requireActual('../safety/safetyModeApi.ts'), fetchSafetyMode: jest.fn() }));
jest.mock('../coordination/coordinationApi.ts', () => ({ ...jest.requireActual('../coordination/coordinationApi.ts'), fetchCoordination: jest.fn(async () => ({ ok: false })), postQuickState: jest.fn() }));
/** Says to the screen that an edit was saved. The sheets themselves are the real ones. */
let mockEdited: (messageId?: string) => void = () => {};
jest.mock('../messageActions/ThreadActionSheets.tsx', () => {
  const real = jest.requireActual('../messageActions/ThreadActionSheets.tsx');
  return { ...real, ThreadActionSheets: (p: { onEdited: (messageId?: string) => void }) => { mockEdited = p.onEdited; return real.ThreadActionSheets(p); } };
});

jest.mock('../layers/layersApi.ts', () => ({ ...jest.requireActual('../layers/layersApi.ts'), fetchLayers: jest.fn(async () => ({ ok: false })) }));
jest.mock('../kinds/sendTypedFromChat.ts', () => ({ ...jest.requireActual('../kinds/sendTypedFromChat.ts'), sendTypedFromChat: jest.fn() }));
// NOTE: intentional stubs — the sheets that send have their own suites; here each says to the screen what became of it.
type Said = { onSent: (first?: unknown) => void; onUnconfirmed: () => void };
const mockSheets: Record<string, any> = {};
jest.mock('../gifs/GifPickerSheet.tsx', () => ({ GifPickerSheet: (p: object) => { mockSheets.gif = p; return null; } }));
jest.mock('../voice/VoiceRecorderSheet.tsx', () => ({ VoiceRecorderSheet: (p: object) => { mockSheets.voice = p; return null; } }));
jest.mock('../composer/TypedComposePrompt.tsx', () => ({ ...jest.requireActual('../composer/TypedComposePrompt.tsx'), TypedComposePrompt: (p: object) => { mockSheets.typed = p; return null; } }));
jest.mock('../composer/PortavaTripShareSheet.tsx', () => {
  const real = jest.requireActual('../composer/PortavaTripShareSheet.tsx');
  return { ...real, PortavaTripShareSheet: (p: object) => { mockSheets.trip = p; return null; }, usePortavaTripComposer: (...all: unknown[]) => (mockSheets.trips = real.usePortavaTripComposer(...all)) };
});
let mockPhoto: { media: object; send: jest.Mock } | null = null;
jest.mock('../../../hooks/useMessageMediaPicker', () => {
  const real = jest.requireActual('../../../hooks/useMessageMediaPicker');
  return { ...real, useMessageMediaPicker: () => { const picker = real.useMessageMediaPicker(); return mockPhoto ? { ...picker, media: mockPhoto.media, clearMedia: () => { mockPhoto = null; } } : picker; } };
});
jest.mock('../media/useChosenMediaSend.ts', () => {
  const real = jest.requireActual('../media/useChosenMediaSend.ts');
  return { ...real, useChosenMediaSend: (picker: object) => { const own = real.useChosenMediaSend(picker); return mockPhoto ? { sending: false, send: mockPhoto.send } : own; } };
});

// NOTE: intentional stubs — the drawer and Ask read the server and have their own suites; here each hands back what was tapped in it.
const mockTapped: Record<'drawer' | 'ask', (id: string) => void> = { drawer: () => {}, ask: () => {} };
jest.mock('../drawer/ContentDrawerSheet.tsx', () => ({ ContentDrawerSheet: (p: { onOpenMessage: (id: string) => void }) => { mockTapped.drawer = p.onOpenMessage; return null; } }));
jest.mock('../ask/AskConversationSheet.tsx', () => ({ AskConversationSheet: (p: { onOpenMessage: (hit: object) => void }) => { mockTapped.ask = (messageId) => p.onOpenMessage({ messageId }); return null; } }));

/** Message n of a conversation, 1 the oldest. */
type Row = messaging.Message;
const TALL = [44, 210, 68, 44, 320, 92, 44, 132];
const heightOf = (n: number) => TALL[n % TALL.length]!;
const row = (n: number, more: object = {}): Row => ({
  id: `m${n}`, threadId: 'thread', senderId: n % 3 ? 'other' : 'viewer', senderName: null, senderHandle: null, senderAvatarUrl: null,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(), sequence: n, msgType: 'text', body: `row ${n}.`, displayBody: `row ${n}.`,
  originalBody: `row ${n}.`, deleted: false, reactions: [], ...more,
}) as unknown as Row;

let history: Row[] = [];
const pages = jest.fn();
/** 50 a page, newest first, before the cursor: what the server's route does. */
const page = (before?: number) => {
  const upTo = before === undefined ? history : history.filter((m) => m.sequence! < before);
  return { ok: true as const, data: { threadId: 'thread', historyRevision: 'r', messages: upTo.slice(-50).reverse() } };
};

class Device {
  height = 600; offset = 0; content = 0; readonly known = new Map<string, string>(); asked: { y: number } | null = null;
  list() { return screen.root!.queryAll((n) => n.type === 'RCTScrollView' && typeof n.props.onScrollToIndexFailed === 'function')[0] ?? null; }
  private text(node: { children: unknown[] }): string { return node.children.map((c) => typeof c === 'string' ? c : this.text(c as { children: unknown[] })).join(''); }
  /** Where every drawn row is now. */
  rows() {
    const at = new Map<string, { y: number; height: number }>(); let y = 0;
    const box = this.list()?.children.at(-1) as { children: { props: Record<string, any>; children: unknown[] }[] } | undefined;
    const cells: { node: any; key: string; y: number; height: number }[] = [];
    for (const node of box?.children ?? []) {
      const n = /row (\d+)\./.exec(this.text(node))?.[1];
      const height = n ? heightOf(Number(n)) + this.extra(Number(n)) : typeof node.props.onLayout === 'function' ? 30 : Number([node.props.style].flat().at(-1)?.height ?? 0);
      if (typeof node.props.onLayout === 'function') cells.push({ node, key: n ? `m${n}` : this.text(node), y, height });
      if (n) at.set(`m${n}`, { y, height });
      y += height;
    }
    return { at, cells, total: y };
  }
  extra: (n: number) => number = () => 0;
  private clamp(y: number) { return Math.max(0, Math.min(y, this.content - this.height)); }
  scrollEvent(y = this.offset) {
    return { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: this.content }, layoutMeasurement: { width: 400, height: this.height } }, timeStamp: Date.now() };
  }
  async resize(height: number) { this.height = height; await fireEvent(this.list()!, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } }); }
  /** Runs until the time is over; every tick lays out what was drawn and carries out the last scroll that was asked for. */
  async run(ms: number) {
    for (let t = 0; t < ms; t += 20) {
      const list = this.list();
      if (list) {
        if (!this.known.has('list')) { this.known.set('list', ''); await this.resize(this.height); }
        const { cells, total } = this.rows();
        for (const cell of cells) {
          const place = `${cell.y}:${cell.height}`;
          if (this.known.get(cell.key) === place) continue;
          this.known.set(cell.key, place);
          await act(async () => { cell.node.props.onLayout({ nativeEvent: { layout: { x: 0, y: cell.y, width: 400, height: cell.height } } }); });
        }
        if (total !== this.content) { this.content = total; await act(async () => { this.list()?.props.onContentSizeChange(400, total); }); }
        if (this.asked) {
          const y = this.clamp(this.asked.y); this.asked = null; this.offset = y;
          await act(async () => { this.list()?.props.onScroll(this.scrollEvent()); });
        }
      }
      await act(async () => { await jest.advanceTimersByTimeAsync(20); });
    }
  }
  /** How far the middle of a row is from the middle of the list; 0 also where the list ends before that. */
  offCentre(id: string) {
    const at = this.rows().at.get(id);
    if (!at) return Infinity;
    return Math.abs(this.offset - this.clamp(at.y + at.height / 2 - this.height / 2));
  }
}
let device: Device;
let alert: jest.SpyInstance;
const answer = async (text: string) => {
  const buttons = alert.mock.calls.at(-1)![2] as { text: string; onPress: () => void }[];
  await act(async () => { buttons.find((b) => b.text === text)!.onPress(); });
};

beforeEach(() => {
  jest.useFakeTimers();
  device = new Device(); history = Array.from({ length: 200 }, (_, i) => row(i + 1)); mockSnapshot = null;
  Object.keys(mockParams).forEach((k) => delete mockParams[k]);
  mockParams.id = 'thread'; mockSession.userId = 'viewer'; mockSession.sessionRevision = 1;
  setDiscoveryViewerFromSession('viewer'); seedObservedOwnerSession('viewer', 'session');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn((ScrollView as any).prototype, 'scrollTo').mockImplementation((to: any) => { device.asked = { y: to.y }; });
  pages.mockReset().mockImplementation(async (before?: number) => page(before));
  jest.spyOn(messaging, 'getThreadMessages').mockImplementation(((_: string, __?: string, ___?: string, sequence?: number) => pages(sequence)) as never);
  jest.spyOn(messaging, 'resumeThreadMessages').mockResolvedValue({ ok: false } as never);
  jest.mocked(fetchSafetyMode).mockResolvedValue({ ok: false } as never);
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: {
    threadId: 'thread', threadType: 'direct', availabilityEnabled: false,
    participants: [{ userId: 'other', availability: { enabled: false, state: null, intents: [], expiresAt: null }, safePresence: null, identity: { name: 'Jo', handle: 'jo', avatarUrl: null } }],
  } } as never);
});
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); jest.useRealTimers(); jest.restoreAllMocks(); });

const open = async (messageId?: string, ms = 3000) => {
  if (messageId) mockParams.messageId = messageId;
  const view = await render(<TelegraphThread />);
  await device.run(ms);
  return view;
};

describe.each(['ios', 'android'] as const)('on %s', (os) => {
  beforeEach(() => { jest.replaceProperty(Platform, 'OS', os); });

  it('CONTROL: without a message the conversation opens at its end', async () => {
    await open();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(pages).toHaveBeenCalledWith(undefined);
  });

  it.each([['near the end', 'm197'], ['on the first page', 'm154'], ['on the second page', 'm120'], ['on the last page', 'm3']])('brings a message %s into the middle, and it stays there', async (_, id) => {
    await open(id);
    expect(alert).not.toHaveBeenCalled();
    expect(device.offCentre(id)).toBeLessThan(2);
    const y = device.offset;
    await device.run(2000);
    expect(device.offset).toBe(y);
  });
});

it('the list\'s own first scroll to the end, reported late, does not take the message away', async () => {
  await open('m160', 400);
  await act(async () => { device.list()!.props.onScroll(device.scrollEvent(device.content - device.height)); });
  await device.run(2000);
  expect(device.offCentre('m160')).toBeLessThan(2);
});

it('rows that grow above it while it settles do not push it out', async () => {
  await open('m160', 500);
  device.extra = (n) => (n > 150 && n < 160 ? 90 : 0); // pictures arrive
  await device.run(2500);
  expect(device.offCentre('m160')).toBeLessThan(2);
});

it('the keyboard takes height without sending the list to its end', async () => {
  await open('m160');
  const y = device.offset;
  await device.resize(300);
  await device.run(500);
  expect(device.offset).toBe(y);
});

it('the reader can scroll at once: the message is not pulled back', async () => {
  await open('m160', 300);
  await act(async () => { device.list()!.props.onScrollBeginDrag?.(device.scrollEvent()); });
  device.asked = { y: 0 };
  await device.run(2500);
  expect(device.offset).toBe(0);
});

it('messages of one moment: the right one of them, also across a page', async () => {
  history = Array.from({ length: 120 }, (_, i) => row(i + 1, { createdAt: '2026-01-01T00:00:00.000Z' }));
  await open('m70');
  expect(alert).not.toHaveBeenCalled();
  expect(device.offCentre('m70')).toBeLessThan(2);
  expect(device.rows().at.size).toBeGreaterThan(0);
});

it('waits for the server when only the stored copy is there, then goes to the message', async () => {
  let come!: () => void;
  pages.mockImplementationOnce(() => new Promise((resolve) => { come = () => resolve(page()); }));
  const view = await open('m90', 100);
  mockSnapshot = history.slice(-50, -10); // it is read from the phone, which takes a moment
  await view.rerender(<TelegraphThread />);
  await device.run(1000);
  expect(screen.getByText('row 190.')).toBeTruthy(); // the stored copy is on screen
  expect(alert).not.toHaveBeenCalled();
  expect(pages).toHaveBeenCalledTimes(1);
  await act(async () => { come(); });
  await device.run(3000);
  expect(alert).not.toHaveBeenCalled();
  expect(device.offCentre('m90')).toBeLessThan(2);
});

it('asks before it reads further back than twelve pages, and goes on from there', async () => {
  history = Array.from({ length: 900 }, (_, i) => row(i + 1));
  await open('m20', 1500);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0]![0]).toBe('Not found yet');
  expect(pages).toHaveBeenCalledTimes(13);
  expect(screen.queryByTestId('chat-looking')).toBeNull();
  await answer('Keep looking');
  await device.run(4000);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(device.offCentre('m20')).toBeLessThan(2);
  expect(pages.mock.calls.filter(([before]) => before !== undefined).map(([before]) => before)).toEqual(Array.from({ length: 17 }, (_, i) => 851 - 50 * i));
});

it('"Stop" leaves the conversation as it was', async () => {
  history = Array.from({ length: 900 }, (_, i) => row(i + 1));
  await open('m20', 1500);
  await device.run(20_000); // polls go on
  expect(alert).toHaveBeenCalledTimes(1);
  expect(device.offset).toBeCloseTo(device.content - device.height);
});

it.each([['a deleted message', (h: Row[]) => h.map((m) => m.id === 'm90' ? { ...m, deleted: true, body: null } : m)], ['one that is not there', (h: Row[]) => h.filter((m) => m.id !== 'm90')]] as const)('says that %s is not available and stays at the end', async (_, change) => {
  history = change(history) as Row[];
  await open('m90');
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Message unavailable']);
  expect(screen.queryByText('row 90.')).toBeNull();
  expect(device.offset).toBeCloseTo(device.content - device.height);
});

it('a lost connection can be tried again', async () => {
  pages.mockImplementationOnce(async () => page()).mockImplementationOnce(async () => ({ ok: false, errorKind: 'network' }));
  await open('m90', 1000);
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Message not opened']);
  await answer('Try again');
  await device.run(3000);
  expect(device.offCentre('m90')).toBeLessThan(2);
});

it('a member who was removed meanwhile sees the refusal, no message and no other notice', async () => {
  pages.mockImplementationOnce(async () => page()).mockImplementation(async () => ({ ok: false, errorKind: 'forbidden', status: 403 }));
  await open('m90');
  expect(screen.getByText('Conversation unavailable.')).toBeTruthy();
  expect(screen.queryByText(/^row /)).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});

it('an answer for the account before adds nothing and says nothing', async () => {
  let come!: () => void;
  pages.mockImplementationOnce(async () => page()).mockImplementationOnce(() => new Promise((resolve) => { come = () => resolve(page(151)); }));
  const view = await open('m120', 500);
  expect(screen.getByTestId('chat-looking')).toBeTruthy();
  history = [row(1, { id: 'n1', body: 'for the next account', displayBody: 'for the next account' })];
  mockSession.userId = 'next'; mockSession.sessionRevision = 2; delete mockParams.messageId;
  await act(async () => { setDiscoveryViewerFromSession('next'); seedObservedOwnerSession('next', 'second'); });
  await view.rerender(<TelegraphThread />);
  await act(async () => { come(); });
  await device.run(1000);
  expect(screen.queryByText(/^row /)).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});

it('leaving while it is looked for ends it quietly', async () => {
  let come!: () => void;
  pages.mockImplementationOnce(async () => page()).mockImplementationOnce(() => new Promise((resolve) => { come = () => resolve(page(151)); }));
  const view = await open('m90', 500);
  await view.unmount();
  await act(async () => { come(); await jest.advanceTimersByTimeAsync(3000); });
  expect(alert).not.toHaveBeenCalled();
  expect(pages).toHaveBeenCalledTimes(2);
});

it('a group: nobody is called by an account id', async () => {
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'group', availabilityEnabled: false, participants: [] } } as never);
  mockParams.threadType = 'group';
  history = history.map((m) => ({ ...m, senderId: '7f3c1a52-9d0e-4b6f-8a21-0c5d9e7b1f43' }));
  await open('m90');
  expect(device.offCentre('m90')).toBeLessThan(2);
  expect(screen.queryByText(/7f3c1a52/)).toBeNull();
});

it('an encrypted message that this phone cannot read is gone to like any other, and stays unread', async () => {
  history = history.map((m) => m.id === 'm90' ? { ...m, body: null, displayBody: null, originalBody: null, ciphertext: 'c2VjcmV0', e2eeFailed: true } as never : m);
  const places = jest.spyOn(FlatList.prototype, 'scrollToIndex');
  await open('m90');
  expect(alert).not.toHaveBeenCalled();
  const data = device.list()!.props.data as { data?: { id: string } }[];
  expect(data[places.mock.calls.at(-1)![0].index]!.data!.id).toBe('m90');
  expect(screen.queryByText(/c2VjcmV0/)).toBeNull();
  expect(Math.min(device.offCentre('m89'), device.offCentre('m91'))).toBeLessThan(device.height / 2); // its neighbours are on screen
});

it('the safety controls stay while somebody writes; what is only handy gives way', async () => {
  const shown: Record<string, () => void> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, run: () => void) => { shown[name] = run; return { remove() {} }; }) as never);
  jest.mocked(fetchSafetyMode).mockResolvedValue({ ok: true, data: { threadId: 'thread', generatedAt: 'x', mode: 'SAFETY_EVENT', since: 'x', raisedBy: 'other', clearedAt: null,
    reason: 'Someone in this conversation said they need help.', affordances: { promoted: ['OFFICIAL_HELP', 'BLOCK_OR_REPORT'], deprioritized: [] }, derivedFrom: 'THREAD_SAFETY_SIGNALS_ONLY' } } as never);
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
  await open('m160');
  expect(screen.getByText('View Trip')).toBeTruthy();
  await act(async () => { shown.keyboardDidShow!(); });
  await device.resize(300);
  await device.run(300);
  expect(screen.queryByText('View Trip')).toBeNull();
  expect(screen.getByTestId('telegraph-safety-affordance-OFFICIAL_HELP')).toBeTruthy();
  expect(screen.getByTestId('telegraph-safety-affordance-BLOCK_OR_REPORT')).toBeTruthy();
});

describe('the panel for the plan, while the keyboard opens', () => {
  const keyboard: Record<string, () => void> = {};
  beforeEach(() => {
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, run: () => void) => { keyboard[name] = run; return { remove() {} }; }) as never);
    jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
    jest.mocked(fetchCoordination).mockClear().mockResolvedValue({ ok: true, data: { stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE', scanned: 1, coordination: {
      threadId: 'thread', generatedAt: 'x', plan: { objectId: 'plan', title: 'Dinner', startsAt: 'x', endsAt: 'y', leaveByAt: 'z' }, state: 'ACTIVE', coordinating: true,
      legalNext: [], quickStates: [], arrivedCount: 0, onMyWayCount: 0, decisions: [], commitments: [], rendezvous: [],
    } } } as never);
    // A notice can be posted only where the conversation is known not to be encrypted.
    jest.mocked(fetchConversationProjection).mockResolvedValue({ conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } });
  });
  afterEach(() => { jest.mocked(fetchConversationProjection).mockResolvedValue(null as never); jest.mocked(fetchCoordination).mockResolvedValue({ ok: false } as never); });
  const composer = () => screen.getByPlaceholderText('Write a Telegraph…');
  const title = () => screen.getByTestId('telegraph-announcement-title');

  it('an announcement can be written: its field and its words stay', async () => {
    await open(undefined, 500);
    await fireEvent.press(screen.getByTestId('telegraph-announcement-open'));
    await fireEvent(title(), 'focus');
    await act(async () => { keyboard.keyboardDidShow!(); });
    await fireEvent.changeText(title(), 'We meet at eight');
    await device.run(300);
    expect(title().props.value).toBe('We meet at eight');
    await act(async () => { keyboard.keyboardDidHide!(); });
    expect(title().props.value).toBe('We meet at eight');
  });

  it('gives way to the message being written, keeps what was begun in it, and is not read again', async () => {
    await open(undefined, 500);
    await fireEvent.press(screen.getByTestId('telegraph-announcement-open'));
    await fireEvent.changeText(title(), 'We meet at eight');
    const reads = jest.mocked(fetchCoordination).mock.calls.length;
    await fireEvent(composer(), 'focus');
    await act(async () => { keyboard.keyboardDidShow!(); });
    expect(screen.queryByTestId('telegraph-coordination-panel')).toBeNull();
    await act(async () => { keyboard.keyboardDidHide!(); });
    await device.run(300);
    expect(title().props.value).toBe('We meet at eight');
    expect(fetchCoordination).toHaveBeenCalledTimes(reads);
  });

  it('help can be asked for while a message is written, and what became of it is told there', async () => {
    jest.mocked(postQuickState).mockResolvedValue({ ok: false, error: 'rejected', message: 'Not possible.' } as never);
    await open(undefined, 500);
    await fireEvent(composer(), 'focus');
    await act(async () => { keyboard.keyboardDidShow!(); });
    await fireEvent.press(screen.getByTestId('telegraph-quick-state-NEED_HELP'));
    await device.run(100);
    expect(postQuickState).toHaveBeenCalledWith('thread', 'NEED_HELP');
    expect(screen.getByText(/contact someone you trust directly/)).toBeTruthy();
    await act(async () => { keyboard.keyboardDidHide!(); });
    await act(async () => { keyboard.keyboardDidShow!(); });
    expect(screen.getByText(/contact someone you trust directly/)).toBeTruthy();
  });
});

/** An answer that takes a while, as every one from the server does. */
const slowly = (ms = 100) => pages.mockImplementation(async (before?: number) => { await new Promise((r) => setTimeout(r, ms)); return page(before); });

it('an older message that was changed is still in front of the reader when the conversation is read again', async () => {
  await open('m90');
  slowly();
  history = history.map((m) => m.id === 'm90' ? row(90, { body: 'row 90. changed', displayBody: 'row 90. changed', originalBody: 'row 90. changed' }) : m);
  await act(async () => { mockEdited(); });
  device = new Device(); // the list is built anew
  await device.run(3000);
  expect(screen.getByText('row 90. changed')).toBeTruthy();
  expect(device.offCentre('m90')).toBeLessThan(2);
  expect(alert).not.toHaveBeenCalled();
});

it('an older message that was taken back meanwhile brings no further notice', async () => {
  await open('m90');
  slowly();
  history = history.filter((m) => m.id !== 'm90');
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(3000);
  expect(screen.getByText('row 200.')).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
});

it.each(['m30', 'm170'])('another message chosen on the way back is the one that is opened: %s', async (id) => {
  await open('m90');
  slowly(1000);
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(1200); // the end is there again, the older pages are on their way
  await act(async () => { mockTapped.drawer(id); });
  await device.run(9000);
  expect(device.offCentre(id)).toBeLessThan(2);
  expect(alert).not.toHaveBeenCalled();
});

it('at the end of the conversation, reading it again looks for nothing further back', async () => {
  await open();
  slowly();
  const reads = pages.mock.calls.length;
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(1000);
  expect(pages.mock.calls.slice(reads).every(([before]) => before === undefined)).toBe(true);
  expect(device.offset).toBeCloseTo(device.content - device.height);
});

it('a link that is not a message id looks for nothing', async () => {
  await open('../../admin?x=1');
  expect(pages).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();
});

describe.each(['drawer', 'ask'] as const)('a result tapped in the conversation: %s', (from) => {
  const tap = async (id: string, ms = 3000) => { await act(async () => { mockTapped[from](id); }); await device.run(ms); };

  it('goes to one that is shown without asking the server for more', async () => {
    await open();
    const read = pages.mock.calls.filter(([before]) => before !== undefined).length;
    await tap('m160');
    expect(device.offCentre('m160')).toBeLessThan(2);
    expect(pages.mock.calls.filter(([before]) => before !== undefined)).toHaveLength(read);
    expect(alert).not.toHaveBeenCalled();
  });

  it('reads back to an older one, and then to another', async () => {
    await open();
    await tap('m90');
    expect(alert).not.toHaveBeenCalled();
    expect(device.offCentre('m90')).toBeLessThan(2);
    await tap('m12');
    expect(device.offCentre('m12')).toBeLessThan(2);
    await tap('m90');
    expect(device.offCentre('m90')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('takes the place of the link the conversation was opened with', async () => {
    await open('m120');
    await tap('m30');
    expect(device.offCentre('m30')).toBeLessThan(2);
    const y = device.offset;
    await device.run(5000);
    expect(device.offset).toBe(y);
  });

  it('says so when it is gone, and looks again when it is tapped again', async () => {
    const all = history;
    history = history.filter((m) => m.id !== 'm90');
    await open();
    await tap('m90');
    expect(alert.mock.calls.map(([title]) => title)).toEqual(['Message unavailable']);
    history = all;
    await tap('m90', 4000);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(device.offCentre('m90')).toBeLessThan(2);
  });
});

describe('a found message that the strip above the list draws', () => {
  const OPEN = { ok: true as const, data: { threadId: 'thread', partitioned: true as const, now: [], talk: [],
    plan: [{ messageId: 'm90', senderId: 'other', createdAt: 'x', layer: 'PLAN' as const, kind: 'ACTION_PROPOSAL', title: 'Dinner at eight', openReason: 'action_unanswered' as const, nowReason: null }] } };
  beforeEach(() => { jest.mocked(fetchLayers).mockResolvedValue(OPEN); });
  afterEach(() => { jest.mocked(fetchLayers).mockResolvedValue({ ok: false, error: 'x' }); });
  const inTheStrip = () => {
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByText('Dinner at eight')).toBeTruthy();
    expect(screen.queryByText('row 90.')).toBeNull();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(screen.queryByTestId('chat-looking')).toBeNull();
  };

  it('opened by a link, it is there, and the list stands at its end', async () => {
    await open('m90', 1500);
    inTheStrip();
    await device.run(3000);
    inTheStrip();
  });

  it('also when the strip hears of it only after the message was found', async () => {
    jest.mocked(fetchLayers).mockImplementation(async () => { await new Promise((r) => setTimeout(r, 900)); return OPEN; });
    await open('m90', 4000);
    inTheStrip();
  });

  it.each(['drawer', 'ask'] as const)('tapped in the conversation: %s', async (from) => {
    await open();
    await act(async () => { mockTapped[from]('m90'); });
    await device.run(3000);
    inTheStrip();
  });
});

describe('something sent while an older message is being read', () => {
  const arrive = () => { history = [...history, row(201, { senderId: 'viewer' })]; };
  const ways: Record<string, () => Promise<void>> = {
    'a GIF': async () => { arrive(); (mockSheets.gif as Said).onSent(); },
    'a voice message': async () => { arrive(); (mockSheets.voice as Said).onSent(null); },
    'a structured message': async () => { jest.mocked(sendTypedFromChat).mockResolvedValue({ state: 'sent' }); arrive(); await mockSheets.typed.onSubmit('LOCATION', {}, () => false); },
    'a trip': async () => { arrive(); mockSheets.trip.onSent(mockSheets.trip.intent); },
    'a photo': async () => { arrive(); await fireEvent.press(screen.getByLabelText('Send message')); },
  };
  afterEach(() => { mockPhoto = null; jest.mocked(fetchConversationProjection).mockResolvedValue(null as never); });

  it.each(Object.keys(ways))('%s is in front of the person who sent it', async (what) => {
    jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
    jest.mocked(fetchConversationProjection).mockResolvedValue({ conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } });
    if (what === 'a photo') mockPhoto = { media: { uri: 'file:///p.jpg', mediaType: 'image' }, send: jest.fn(async () => ({ ok: true })) };
    await open('m90');
    if (what === 'a trip') await act(async () => { mockSheets.trips.open(); });
    slowly();
    await act(async () => { await ways[what]!(); });
    device = new Device();
    await device.run(3000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    // What is read again after that, for instance because a share was ended, looks for nothing further back.
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(3000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each(['gif', 'voice'])('without a confirmation the reader keeps the place: %s', async (what) => {
    await open('m90');
    slowly();
    await act(async () => { (mockSheets[what] as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(3000);
    expect(device.offCentre('m90')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });
});

it('the conversation read again twice, the second time on the way back: still the same place', async () => {
  await open('m90');
  slowly(1000);
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(1200); // its end is there, the older pages are on their way
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(9000);
  expect(device.offCentre('m90')).toBeLessThan(2);
  expect(alert).not.toHaveBeenCalled();
});

it('read again while the list is still settling on a message: it is brought back, and nobody says it is missing', async () => {
  await open('m90', 400);
  slowly();
  await act(async () => { mockEdited(); });
  device = new Device();
  await device.run(5000);
  expect(device.offCentre('m90')).toBeLessThan(2);
  expect(alert).not.toHaveBeenCalled();
});

describe('what this person may read of the conversation changes on the way back', () => {
  const appState = AppState.currentState;
  beforeEach(() => { AppState.currentState = 'active'; }); // else nothing is polled
  afterEach(() => { AppState.currentState = appState; });
  /** An edit at m90, and while the older pages are still on their way a poll brings the conversation under a new revision. */
  const cutShort = async () => {
    await open('m90');
    let revision = 'r', older = 6000;
    pages.mockImplementation(async (before?: number) => {
      await new Promise((r) => setTimeout(r, before === undefined ? 100 : older));
      const now = page(before);
      return { ...now, data: { ...now.data, historyRevision: revision } };
    });
    await act(async () => { mockEdited('m90'); });
    device = new Device();
    await device.run(1000);
    expect(pages).toHaveBeenLastCalledWith(151); // the way back has begun
    revision = 'r2'; older = 100;
    const reads = pages.mock.calls.length;
    await device.run(9000);
    expect(pages.mock.calls.slice(reads)).toContainEqual([undefined]); // the poll that told of it
  };

  it('the reader is at the end, as after any way back that cannot be gone', async () => {
    await cutShort();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });

  it('the place is forgotten: a later edit at the end leaves the reader there', async () => {
    await cutShort();
    device.asked = { y: device.content };
    await device.run(1000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    const reads = pages.mock.calls.length;
    await act(async () => { mockEdited('m200'); });
    device = new Device();
    await device.run(5000);
    expect(pages.mock.calls.slice(reads).every(([before]) => before === undefined)).toBe(true);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('a message taller than the screen', () => {
  const tall = (n: number) => (n === 90 ? 1500 : 0);
  const into = async () => {
    device.extra = tall;
    await open('m90');
    device.asked = { y: device.rows().at.get('m90')!.y + 500 };
    await device.run(1000);
    slowly();
  };
  const back = async () => { device = new Device(); device.extra = tall; await device.run(3000); };

  it('was changed: the reader is still in it', async () => {
    await into();
    await act(async () => { mockEdited('m90'); });
    await back();
    expect(device.offCentre('m90')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('was deleted: the reader is at the one before it', async () => {
    jest.spyOn(messaging, 'deleteMessage').mockResolvedValue({ ok: true } as never);
    await into();
    await fireEvent(screen.getByText('row 90.'), 'longPress');
    await fireEvent.press(screen.getByTestId('telegraph-delete-for-everyone'));
    history = history.map((m) => m.id === 'm90' ? { ...m, deleted: true, body: null, displayBody: null, originalBody: null } as never : m);
    await answer('Delete for everyone');
    alert.mockClear();
    await back();
    expect(device.offCentre('m89')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('a scroll that is no finger drag also ends the jump', () => {
  const scrolled = async (how: string) => {
    await open('m160', 300);
    await act(async () => { device.list()!.props[how]?.(device.scrollEvent()); });
    device.asked = { y: 0 };
    await device.run(2500);
    expect(device.offset).toBe(0);
  };
  it('a tap on the status bar', () => scrolled('onScrollToTop'));
  it.each(['onWheel', 'onTouchMove'])('in the browser: %s', async (how) => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await scrolled(how);
  });
});
