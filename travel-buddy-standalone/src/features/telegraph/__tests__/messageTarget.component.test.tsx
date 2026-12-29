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
  quiet = false; // a phone says nothing of a scroll to where the list stands already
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
          const y = this.clamp(this.asked.y), stays = y === this.offset; this.asked = null; this.offset = y;
          if (!stays || !this.quiet) await act(async () => { this.list()?.props.onScroll(this.scrollEvent()); });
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

  it.each(Object.keys(ways))('%s, sent in the stored copy by who came by a link: it is in front of them, and the link does not take them back', async (what) => {
    jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
    jest.mocked(fetchConversationProjection).mockResolvedValue({ conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } });
    if (what === 'a photo') mockPhoto = { media: { uri: 'file:///p.jpg', mediaType: 'image' }, send: jest.fn(async () => ({ ok: true })) };
    pages.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 100)); return { ok: false, errorKind: 'sign_in_unchecked', message: 'x' }; });
    const view = await open('m146', 60);
    mockSnapshot = history.slice(-60, -10);
    await view.rerender(<TelegraphThread />);
    await device.run(2000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    if (what === 'a trip') await act(async () => { mockSheets.trips.open(); });
    slowly();
    const reads = pages.mock.calls.length;
    await act(async () => { await ways[what]!(); });
    device = new Device();
    await device.run(6000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(pages.mock.calls.slice(reads).every(([before]) => before === undefined)).toBe(true);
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

/** What the reader can do to go somewhere else in the list, each with the place it leads to. */
const moves: Record<string, () => Promise<void>> = {
  'a drag': async () => { await act(async () => { device.list()!.props.onScrollBeginDrag?.(device.scrollEvent()); }); device.asked = { y: 900 }; },
  'a tap on the status bar': async () => { device.asked = { y: 900 }; await device.run(100); await act(async () => { device.list()!.props.onScrollToTop?.(device.scrollEvent(0)); }); device.asked = { y: 0 }; },
  'a tap on the button to the newest message': async () => { device.asked = { y: 900 }; await device.run(100); await fireEvent.press(screen.getByTestId('chat-new-messages')); },
  'a scroll that only the list reports, as with the scroll bar, a key or a screen reader': async () => { device.asked = { y: 900 }; },
};

describe('the reader moves in the last page while the way back is still being looked for', () => {
  const appState = AppState.currentState;
  beforeEach(() => { AppState.currentState = 'active'; });
  afterEach(() => { AppState.currentState = appState; });

  it.each(Object.keys(moves))('cut short after that, it leaves the reader where they went: %s', async (how) => {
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
    await moves[how]!();
    await device.run(500);
    const y = device.offset;
    revision = 'r2'; older = 100;
    await device.run(9000);
    expect(device.offset).toBeCloseTo(y);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('read again while the server has not answered yet, and only the stored copy is there', () => {
  const appState = AppState.currentState;
  beforeEach(() => { AppState.currentState = 'active'; });
  afterEach(() => { AppState.currentState = appState; });
  let online = false, older = 100;
  /** The reader is at `place` in the stored copy, and a GIF that nobody confirmed has the conversation read again, without a token. */
  const inTheCopy = async (copy: Row[], place: string, justBefore?: () => Promise<void>, link?: string) => {
    online = false; older = 100;
    pages.mockImplementation(async (before?: number) => {
      await new Promise((r) => setTimeout(r, before === undefined ? 100 : older));
      return online ? page(before) : { ok: false, errorKind: 'sign_in_unchecked', message: 'x' };
    });
    const view = await open(link, 60);
    mockSnapshot = copy;
    await view.rerender(<TelegraphThread />);
    await device.run(1500);
    if (place !== link) { device.asked = { y: 0 }; await device.run(500); } // the link itself is there already: nobody scrolls
    while (!device.rows().at.has(place) && device.offset < device.content - device.height) { device.asked = { y: device.offset + 400 }; await device.run(200); } // until it is drawn
    const at = device.rows().at.get(place)!;
    device.asked = { y: at.y + at.height / 2 - device.height / 2 };
    await device.run(1000);
    expect(device.offCentre(place)).toBeLessThan(2);
    await justBefore?.();
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(justBefore ? 300 : 2000);
  };

  it('the reader is at the same place in the copy, and still there once the server has answered', async () => {
    await inTheCopy(history.slice(-50), 'm164');
    expect(device.offCentre('m164')).toBeLessThan(2);
    online = true;
    await device.run(6000);
    expect(pages.mock.calls.every(([before]) => before === undefined)).toBe(true);
    expect(device.offCentre('m164')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('also when the place is no longer in the last page: it is looked for, and nobody says it is missing meanwhile', async () => {
    await inTheCopy(history.slice(-60, -10), 'm146');
    online = true; older = 4000;
    await device.run(12_000);
    expect((device.list()!.props.data as { data?: { id: string } }[]).at(-1)!.data!.id).toBe('m200'); // the server's end, no longer the copy's
    expect(pages).toHaveBeenCalledWith(151);
    expect(device.offCentre('m146')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('also when the server answers while the list is still settling on it in the copy', async () => {
    const reads = () => pages.mock.calls.length;
    await inTheCopy(history.slice(-60, -10), 'm146', async () => {
      for (let before = reads(); reads() === before;) await device.run(20); // a poll
      let every = 0;
      for (let before = reads(); reads() === before; every += 20) await device.run(20); // and the next
      await device.run(every - 500);
    });
    online = true; older = 4000;
    await device.run(12_000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each(Object.keys(moves))('who goes somewhere else in the copy is not pulled back when the server answers: %s', async (how) => {
    await inTheCopy(history.slice(-50), 'm164');
    await moves[how]!();
    await device.run(500);
    const y = device.offset;
    online = true;
    await device.run(6000);
    expect(device.offset).toBeCloseTo(y);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([['at the message of the link', 'm164'], ['further on', 'm170']])('opened with a link that the copy has, the reader keeps the place too: %s', async (_, place) => {
    await inTheCopy(history.slice(-50), place, undefined, 'm164');
    expect(device.offCentre(place)).toBeLessThan(2);
    online = true;
    await device.run(6000);
    expect(device.offCentre(place)).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('opened with a link that is no longer in the last page: the reader is brought back to it once, and not again after that', async () => {
    await inTheCopy(history.slice(-60, -10), 'm146', undefined, 'm146');
    online = true;
    await device.run(6000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    const reads = pages.mock.calls.length;
    device.asked = { y: device.content }; // on to the end, and read again there
    await device.run(1000);
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(4000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(pages.mock.calls.slice(reads).every(([before]) => before === undefined)).toBe(true);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each(Object.keys(moves))('opened with a link that is no longer in the last page, who went on from it is not taken back to it: %s', async (how) => {
    online = false; older = 100;
    pages.mockImplementation(async (before?: number) => {
      await new Promise((r) => setTimeout(r, 100));
      return online ? page(before) : { ok: false, errorKind: 'sign_in_unchecked', message: 'x' };
    });
    const view = await open('m146', 60);
    mockSnapshot = history.slice(-60, -10);
    await view.rerender(<TelegraphThread />);
    await device.run(2000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    device.asked = null;
    await moves[how]!();
    await device.run(500);
    online = true;
    await device.run(6000);
    expect(pages.mock.calls.every(([before]) => before === undefined)).toBe(true);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([[20, false], [60, false], [100, false], [40, true]])('refused %i ms after the list is there again (the server had answered before: %s): only the refusal is said, and let in again it opens at its end', async (after, answered) => {
    let refused = false;
    const reads = () => pages.mock.calls.length;
    await inTheCopy(history.slice(-50), 'm180', async () => {
      if (answered) { online = true; await device.run(6000); }
      for (let before = reads(); reads() === before;) await device.run(20); // a poll
      let every = 0;
      for (let before = reads(); reads() === before; every += 20) await device.run(20); // and the next
      await device.run(every - after); // the read takes 100, and so does the next poll
      refused = true;
      const wait = () => new Promise((r) => setTimeout(r, 100));
      pages.mockImplementationOnce(async () => { await wait(); return answered ? page() : { ok: false, errorKind: 'sign_in_unchecked', message: 'x' }; })
        .mockImplementation(async (before?: number) => { await wait(); return refused ? { ok: false, errorKind: 'forbidden', status: 403 } : page(before); });
    });
    await device.run(5000);
    expect(screen.getByText('Conversation unavailable.')).toBeTruthy();
    expect(screen.queryByText(/^row /)).toBeNull();
    expect(alert).not.toHaveBeenCalled();
    refused = false;
    device = new Device();
    await device.run(36_000); // the slower poll
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(device.content).toBeGreaterThan(device.height);
    expect(alert).not.toHaveBeenCalled();
  }, 60_000);

  it('nor who writes a message there: it stays in front of them', async () => {
    jest.spyOn(messaging, 'sendMessage').mockResolvedValue({ ok: false, errorKind: 'sign_in_unchecked', message: 'x' } as never);
    jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
    jest.mocked(fetchConversationProjection).mockResolvedValue({ conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } });
    await inTheCopy(history.slice(-50), 'm164');
    await fireEvent.changeText(screen.getByPlaceholderText('Write a Telegraph…'), 'On my way');
    await fireEvent.press(screen.getByLabelText('Send message'));
    await device.run(1000);
    expect(screen.getByText('On my way')).toBeTruthy();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    online = true;
    await device.run(6000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    jest.mocked(fetchConversationProjection).mockResolvedValue(null as never);
  });
});

it.each(['reading', 'on the way back', 'on the way back, after a drag'])('refused while further up, and let in again: the conversation opens at its end, without a notice (%s)', async (what) => {
  const appState = AppState.currentState;
  AppState.currentState = 'active';
  let refused = what === 'reading';
  await open('m90');
  pages.mockImplementation(async (before?: number) => {
    await new Promise((r) => setTimeout(r, before === undefined ? 100 : 2000));
    if (before !== undefined) refused = true;
    return refused ? { ok: false, errorKind: 'forbidden', status: 403 } : page(before);
  });
  if (what !== 'reading') {
    await act(async () => { mockEdited('m90'); });
    device = new Device();
    await device.run(1000);
    if (what.endsWith('drag')) await moves['a drag']!();
  }
  await device.run(9000);
  expect(screen.getByText('Conversation unavailable.')).toBeTruthy();
  expect(screen.queryByText(/^row /)).toBeNull();
  slowly();
  device = new Device();
  await device.run(36_000); // the slower poll
  expect(device.offset).toBeCloseTo(device.content - device.height);
  expect(device.content).toBeGreaterThan(device.height);
  expect(alert).not.toHaveBeenCalled();
  AppState.currentState = appState;
}, 60_000);

describe('a link to a message that the stored copy has, and the last page of the server no longer', () => {
  let older: () => Promise<unknown> = async () => page(151);
  /** The copy is on screen for `after`, then the server answers; every older page takes `ms`. */
  const answered = async (after: number, ms: number) => {
    let come!: () => void;
    pages.mockImplementation(async (before?: number) => { await new Promise((r) => setTimeout(r, before === undefined ? 100 : ms)); return before === undefined ? page() : older(); })
      .mockImplementationOnce(() => new Promise((resolve) => { come = () => resolve(page()); }));
    const view = await open('m146', 60);
    mockSnapshot = history.slice(-60, -10);
    await view.rerender(<TelegraphThread />);
    await device.run(after);
    expect((device.list()!.props.data as { data?: { id: string } }[]).at(-1)!.data!.id).toBe('m190'); // the copy's end
    await act(async () => { come(); });
  };
  /** The same, but the server is out of reach at first, and in the copy a GIF that nobody confirmed has it read again. */
  const readAgainInTheCopy = async (place = 'm146') => {
    let online = false;
    pages.mockImplementation(async (before?: number) => {
      await new Promise((r) => setTimeout(r, 100));
      return !online ? { ok: false, errorKind: 'sign_in_unchecked', message: 'x' } : before === undefined ? page() : older();
    });
    const view = await open('m146', 60);
    mockSnapshot = history.slice(-60, -10);
    await view.rerender(<TelegraphThread />);
    await device.run(2000);
    const at = device.rows().at.get(place)!;
    if (place !== 'm146') { device.asked = { y: at.y + at.height / 2 - device.height / 2 }; await device.run(1000); }
    expect(device.offCentre(place)).toBeLessThan(2);
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(2000);
    online = true;
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(5000);
  };
  const withoutIt = async () => { const all = page(151); return { ...all, data: { ...all.data, messages: all.data.messages.filter((m) => m.id !== 'm146') } }; };
  const titles = () => alert.mock.calls.map(([title]) => title);
  beforeEach(() => { older = async () => page(151); });

  it.each([[0, 4000], [100, 2600], [100, 4000], [1100, 4000], [2000, 4000]])('answered %i ms after the copy, the older page taking %i: nobody says it is missing while it is looked for', async (after, ms) => {
    await answered(after, ms);
    await device.run(ms - 500);
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    await device.run(4000);
    expect(alert).not.toHaveBeenCalled();
    expect(device.offCentre('m146')).toBeLessThan(2);
  });

  it('gone for good, that is said once', async () => {
    older = withoutIt;
    await answered(100, 1000);
    await device.run(9000);
    expect(titles()).toEqual(['Message unavailable']);
  });

  it.each([100, 2000])('answered %i ms after the copy, and read again while it is looked for: it is still the link that is opened', async (after) => {
    await answered(after, 4000);
    await device.run(1000);
    await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); });
    device = new Device();
    await device.run(9000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it('who sends something while it is looked for sees that', async () => {
    await answered(100, 4000);
    await device.run(1000);
    history = [...history, row(201, { senderId: 'viewer' })];
    await act(async () => { (mockSheets.gif as Said).onSent(); });
    device = new Device();
    await device.run(9000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });

  it('read again in the copy and then not to be reached: it is said, and can be tried again', async () => {
    older = async () => ({ ok: false, errorKind: 'network' });
    await readAgainInTheCopy();
    expect(titles()).toEqual(['Message not opened']);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    older = async () => page(151);
    await answer('Try again');
    await device.run(3000);
    expect(device.offCentre('m146')).toBeLessThan(2);
    expect(alert).toHaveBeenCalledTimes(1);
    // It was opened: a later way back to it that fails is silent, as any other.
    older = async () => ({ ok: false, errorKind: 'network' });
    await act(async () => { mockEdited('m146'); });
    device = new Device();
    await device.run(3000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('read again in the copy and gone for good: that is said once, at the end of the conversation', async () => {
    older = withoutIt;
    await readAgainInTheCopy();
    expect(titles()).toEqual(['Message unavailable']);
    expect(screen.queryByTestId('chat-looking')).toBeNull();
    expect(device.offset).toBeCloseTo(device.content - device.height);
  });

  it('read again in the copy and then opened: a later way back to it that fails is silent', async () => {
    await readAgainInTheCopy();
    expect(device.offCentre('m146')).toBeLessThan(2);
    older = async () => ({ ok: false, errorKind: 'network' });
    await act(async () => { mockEdited('m146'); });
    device = new Device();
    await device.run(3000);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });

  it('read again in the copy after the reader went on to another place: not to be reached, that is silent', async () => {
    older = async () => ({ ok: false, errorKind: 'network' });
    await readAgainInTheCopy('m149');
    expect(pages).toHaveBeenLastCalledWith(151);
    expect(device.offset).toBeCloseTo(device.content - device.height);
    expect(alert).not.toHaveBeenCalled();
  });
});

/**
 * The reader is at a message that only the stored copy has, brought there by a link or by a tap in the conversation.
 * Until the server has answered or the reader moves, that is where they are, and nothing else takes its place.
 */
describe('a message shown from the stored copy is the reader\'s place until the server has answered', () => {
  const failing = async () => ({ ok: false, errorKind: 'network' });
  const titles = () => alert.mock.calls.map(([title]) => title);
  const olderReads = () => pages.mock.calls.filter(([before]) => before !== undefined).length;
  const unconfirmed = async () => { await act(async () => { (mockSheets.gif as Said).onUnconfirmed(); }); device = new Device(); };
  const drag = async () => { await act(async () => { device.list()!.props.onScrollBeginDrag?.(device.scrollEvent()); }); device.asked = { y: 900 }; await device.run(300); };
  type How = { link?: string; older?: (before: number) => Promise<unknown>; ms?: number };
  let online = false;
  /** The copy of the messages up to `end` is on screen, and the server is out of reach until `online`. */
  const inTheCopy = async (end: number, { link, older = async (before) => page(before), ms = 100 }: How) => {
    online = false;
    pages.mockImplementation(async (before?: number) => {
      await new Promise((r) => setTimeout(r, before === undefined ? 100 : ms));
      return !online ? { ok: false, errorKind: 'sign_in_unchecked', message: 'x' } : before === undefined ? page() : older(before);
    });
    const view = await open(link, 60);
    mockSnapshot = history.slice(end - 50, end);
    await view.rerender(<TelegraphThread />);
    await device.run(2000);
  };
  /** The server answers `after` the tap, by the poll the screen makes by itself. */
  const tapped = async (from: 'drawer' | 'ask', id: string, after: number, how: How = {}, then?: () => Promise<void>) => {
    const appState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      await inTheCopy(190, how);
      const polled = async () => { let ms = 0; for (const before = pages.mock.calls.length; pages.mock.calls.length === before; ms += 20) await device.run(20); return ms; };
      await polled();
      const every = await polled();
      await device.run(every - after);
      online = true;
      await act(async () => { mockTapped[from](id); });
      await device.run(500); // the sheet it was tapped in goes away first
      await then?.();
      await device.run(after + 8000);
    } finally { AppState.currentState = appState; }
  };

  it.each(['m143', 'm146', 'm149', 'm150', 'm157'])('read again without a scroll, and the older page is not to be reached: that is said, for %s as for any other', async (link) => {
    history = Array.from({ length: 260 }, (_, i) => row(i + 1));
    await inTheCopy(180, { link, older: failing });
    expect(device.offCentre(link)).toBeLessThan(2);
    online = true;
    await unconfirmed();
    await device.run(5000);
    expect(titles()).toEqual(['Message not opened']);
    expect(device.offset).toBeCloseTo(device.content - device.height);
  });

  it.each(['m143', 'm146', 'm149', 'm150'])('read again without a scroll, first in the copy and then from the server: it is still the link that is in the middle, %s', async (link) => {
    await inTheCopy(190, { link });
    await unconfirmed();
    await device.run(2000);
    expect(device.offCentre(link)).toBeLessThan(2);
    online = true;
    await unconfirmed();
    await device.run(5000);
    expect(pages).toHaveBeenLastCalledWith(151);
    expect(device.offCentre(link)).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each([['ask', 600], ['drawer', 600], ['ask', 2500], ['drawer', 2500]] as const)('tapped in the conversation (%s), the server answering %i ms later without it: it is looked for, and nobody says it is missing', async (from, after) => {
    await tapped(from, 'm146', after, { ms: 3000 });
    expect(olderReads()).toBe(1);
    expect(alert).not.toHaveBeenCalled();
    expect(device.offCentre('m146')).toBeLessThan(2);
  });

  it('tapped in the conversation, and not to be reached once the server has answered: that is said once', async () => {
    await tapped('ask', 'm146', 600, { older: failing });
    expect(titles()).toEqual(['Message not opened']);
  });

  it('tapped in the conversation, and still in the last page of the server: nothing more is asked for, and it stays in the middle', async () => {
    await tapped('ask', 'm164', 600);
    expect(olderReads()).toBe(0);
    expect(alert).not.toHaveBeenCalled();
    expect(device.offCentre('m164')).toBeLessThan(2);
  });

  it('tapped in the conversation, and the reader goes on from it before the server answers: it is not looked for', async () => {
    await tapped('ask', 'm146', 1000, {}, drag);
    expect(olderReads()).toBe(0);
    expect(alert).not.toHaveBeenCalled();
  });

  it('tapped in the conversation, and the reader writes a message while the list is still settling there: it is not looked for, and nobody says it is missing', async () => {
    jest.spyOn(messaging, 'sendMessage').mockResolvedValue({ ok: false, errorKind: 'sign_in_unchecked', message: 'x' } as never);
    jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
    jest.mocked(fetchConversationProjection).mockResolvedValue({ conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } });
    await tapped('ask', 'm146', 800, {}, async () => {
      await fireEvent.changeText(screen.getByPlaceholderText('Write a Telegraph…'), 'On my way');
      await fireEvent.press(screen.getByLabelText('Send message'));
    });
    expect(screen.getByText('On my way')).toBeTruthy();
    expect(olderReads()).toBe(0);
    expect(alert).not.toHaveBeenCalled();
    expect(device.content - device.height - device.offset).toBeLessThan(40); // at the end, as the list itself counts it
    jest.mocked(fetchConversationProjection).mockResolvedValue(null as never);
  });

  it('tapped in the conversation, but deleted in the copy already: that is said once, also when the server answers', async () => {
    history = history.map((m) => m.id === 'm146' ? row(146, { deleted: true, body: null, displayBody: null, originalBody: null }) : m);
    await tapped('ask', 'm146', 600);
    expect(titles()).toEqual(['Message unavailable']);
  });

  it.each([
    ['not to be reached', failing, 'Message not opened'],
    ['gone', async (before: number) => { const all = page(before); return { ...all, data: { ...all.data, messages: all.data.messages.filter((m) => m.id !== 'm146') } }; }, 'Message unavailable'],
    ['further back than is read at once', async (before: number) => { const one = page(before); return { ...one, data: { ...one.data, messages: [row(before - 1, { id: `x${before}` })] } }; }, 'Not found yet'],
  ])('who goes elsewhere while the link is looked for stays there when it is %s', async (_, older, title) => {
    await inTheCopy(190, { link: 'm146', older, ms: 2000 });
    online = true;
    await unconfirmed();
    await device.run(1000);
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    await drag();
    expect(device.offset).toBe(900);
    await device.run(30_000);
    expect(titles()).toEqual([title]);
    expect(device.offset).toBe(900);
  });

  it('refused while the link is looked for, and let in again: it is looked for once more', async () => {
    const appState = AppState.currentState;
    AppState.currentState = 'active';
    await inTheCopy(190, { link: 'm146', ms: 1000, older: async () => ({ ok: false, errorKind: 'forbidden', status: 403 }) });
    online = true;
    await device.run(20_000);
    expect(screen.getByText('Conversation unavailable.')).toBeTruthy();
    expect(screen.queryByText(/^row /)).toBeNull();
    expect(alert).not.toHaveBeenCalled();
    slowly();
    device = new Device();
    await device.run(36_000); // the slower poll
    expect(device.offCentre('m146')).toBeLessThan(2);
    expect(alert).not.toHaveBeenCalled();
    AppState.currentState = appState;
  }, 60_000);

  it('an ordinary way back that fails after the reader went elsewhere leaves them there too', async () => {
    await open('m90');
    pages.mockImplementation(async (before?: number) => { await new Promise((r) => setTimeout(r, before === undefined ? 100 : 3000)); return before === undefined ? page() : failing(); });
    await act(async () => { mockEdited('m90'); });
    device = new Device();
    await device.run(1000);
    await drag();
    await device.run(6000);
    expect(device.offset).toBe(900);
    expect(alert).not.toHaveBeenCalled();
  });

  describe('and the list moves by itself before the server answers', () => {
    const appState = AppState.currentState;
    beforeEach(() => { AppState.currentState = 'active'; history = Array.from({ length: 260 }, (_, i) => row(i + 1)); }); // the last page is 211 to 260
    afterEach(() => { AppState.currentState = appState; });
    const lower = (by: number) => async () => { await device.resize(device.height - by); };
    /** Each leaves the reader where they were: at the end the list keeps its end, anywhere else it keeps its place. */
    const itself: Record<string, () => Promise<void>> = {
      'a bar comes in above it': lower(60),
      'the keyboard opens': lower(280),
      'the keyboard opens and closes again': async () => { await lower(280)(); await device.run(500); await lower(-280)(); device.asked ??= { y: device.offset }; },
      'three small bars, one after the other': async () => { for (let i = 0; i < 3; i++) { await lower(30)(); await device.run(400); } },
      'a picture makes a row higher': async () => { device.extra = (n) => (n === 187 ? 90 : 0); },
    };
    const answers = async () => { online = true; await device.run(25_000); };
    const foundAgain = (link: string) => {
      expect(olderReads()).toBe(1);
      expect(alert).not.toHaveBeenCalled();
      expect(device.offCentre(link)).toBeLessThan(2);
    };

    it.each([...Object.keys(itself).map((what) => ['m188', what]), ['m189', 'the keyboard opens'], ['m189', 'a picture makes a row higher'], ['m164', 'the keyboard opens and closes again']] as [string, string][])('opened by a link to %s, and %s: the link is found', async (link, what) => {
      await inTheCopy(190, { link });
      await itself[what]!();
      await device.run(1000);
      await answers();
      foundAgain(link);
    });

    it('a list that gets higher has less to scroll, and stands further up: the link is found', async () => {
      device.height = 320;
      await inTheCopy(190, { link: 'm188' });
      const y = device.offset;
      expect(device.content - device.height - y).toBeGreaterThan(40); // not at the end
      await lower(-280)();
      device.asked = { y };
      await device.run(500);
      expect(y - device.offset).toBeGreaterThan(40);
      await answers();
      foundAgain('m188');
    });

    it('the end it goes to is worked out too short at first: the link is found', async () => {
      await inTheCopy(190, { link: 'm189' });
      await lower(280)();
      device.asked = { y: device.content - device.height - 100 };
      await device.run(1000);
      expect(device.offset).toBeCloseTo(device.content - device.height);
      await answers();
      foundAgain('m189');
    });

    it('in a browser, which keeps the rows in place when one above them gets higher: the link is found', async () => {
      await inTheCopy(190, { link: 'm164' });
      device.extra = (n) => (n === 160 ? 90 : 0);
      device.asked = { y: device.offset + 90 };
      await device.run(1000);
      expect(device.offCentre('m164')).toBeLessThan(2);
      await answers();
      foundAgain('m164');
    });

    it.each(['the keyboard opens', 'a picture makes a row higher'])('tapped in the conversation where it was in sight already, so that nothing scrolled, and %s: the message is found', async (what) => {
      await inTheCopy(190, {});
      device.quiet = true;
      expect(device.offset).toBeCloseTo(device.content - device.height);
      await act(async () => { mockTapped.ask('m188'); });
      await device.run(2500);
      await itself[what]!();
      await device.run(1000);
      await answers();
      foundAgain('m188');
    });

    const byList = Object.keys(moves).at(-1)!;
    it.each([...Object.keys(moves).map((how) => ['m188', how]), ['m164', byList]] as [string, string][])('CONTROL: the reader goes on from %s after that, and is not taken back: %s', async (link, how) => {
      await inTheCopy(190, { link });
      await itself['the keyboard opens']!();
      await device.run(1000);
      await moves[how]!();
      await device.run(1000);
      await answers();
      expect(olderReads()).toBe(0);
      expect(alert).not.toHaveBeenCalled();
    });

    it('CONTROL: nor who goes to the end of the copy with the scroll bar', async () => {
      await inTheCopy(190, { link: 'm164' });
      await itself['the keyboard opens']!();
      await device.run(1000);
      device.asked = { y: device.content };
      await device.run(1000);
      await answers();
      expect(olderReads()).toBe(0);
      expect(alert).not.toHaveBeenCalled();
    });
  });
});
