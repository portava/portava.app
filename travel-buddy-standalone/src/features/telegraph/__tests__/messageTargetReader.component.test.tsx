/**
 * When a conversation may move its reader, on the mounted screen with its real list. Three rules:
 * what the reader does (moves the list, writes, asks for the newest message) ends every way to a message that is still
 * being looked for, at once, while what the screen does by itself (follows a new message, shows what was sent) ends none
 * and never undoes a later choice; a list that is built anew, whatever the reason, stands where the reader was; and a
 * link that is looked for ends at its message or in words. Opening a message is in messageTarget.component.test.tsx.
 */
import React from 'react';
import { Alert, AppState, ScrollView } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import TelegraphThread from '../../../../app/messages/[id].tsx';
import { fetchConversationHeader } from '../sharedContext/api.ts';
import { fetchSafetyMode } from '../safety/safetyModeApi.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts';
import { messageOutbox } from '../outbox/runtime.ts';
import * as kinds from '../kinds/kindsApi.ts';
import * as messaging from '../../../services/messaging.ts';
import { telegraphRealtime } from '../../../services/telegraphRealtimeService.ts';
import { Device, row, type Row } from './messageListDevice.ts';

const mockParams: Record<string, string> = {};
const mockSession = { isAuthed: true, userId: 'viewer', sessionRevision: 1 };
let mockSnapshot: unknown = null;
/** Whether the chat is the screen in front, or another one lies over it. */
const mockFocus = { here: true, heard: new Set<() => void>(), subscribe: (f: () => void) => { mockFocus.heard.add(f); return () => mockFocus.heard.delete(f); } };
const goTo = async (here: boolean) => { await act(async () => { mockFocus.here = here; mockFocus.heard.forEach((f) => f()); }); };
const mockCache = { save: jest.fn(), clear: jest.fn() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void) => {
    const { useEffect, useSyncExternalStore } = require('react');
    const here = useSyncExternalStore(mockFocus.subscribe, () => mockFocus.here);
    useEffect(() => (here ? effect() : undefined), [effect, here]);
  },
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
jest.mock('../coordination/coordinationApi.ts', () => ({ ...jest.requireActual('../coordination/coordinationApi.ts'), fetchCoordination: jest.fn(async () => ({ ok: false })) }));
jest.mock('../layers/layersApi.ts', () => ({ ...jest.requireActual('../layers/layersApi.ts'), fetchLayers: jest.fn(async () => ({ ok: false })) }));
/** Says to the screen that an edit was saved. The sheets themselves are the real ones. */
let mockEdited: (messageId?: string) => void = () => {};
jest.mock('../messageActions/ThreadActionSheets.tsx', () => {
  const real = jest.requireActual('../messageActions/ThreadActionSheets.tsx');
  return { ...real, ThreadActionSheets: (p: { onEdited: (messageId?: string) => void }) => { mockEdited = p.onEdited; return real.ThreadActionSheets(p); } };
});
// NOTE: intentional stub — Ask reads the server and has its own suite; here it hands back what was tapped in it.
let mockTapped: (messageId: string) => void = () => {};
jest.mock('../ask/AskConversationSheet.tsx', () => ({ AskConversationSheet: (p: { onOpenMessage: (hit: object) => void }) => { mockTapped = (messageId) => p.onOpenMessage({ messageId }); return null; } }));
// NOTE: intentional stub — the sheet has its own suite; here it says that a meetup was made.
let mockMeetup: (meetup: object) => void = () => {};
jest.mock('../../../components/MeetupCreationSheet', () => ({ MeetupCreationSheet: (p: { onCreated: (meetup: object) => void }) => { mockMeetup = p.onCreated; return null; } }));
// NOTE: intentional stubs — choosing and uploading a photo have their own suites; here one is chosen, and `send` says when it arrived.
let mockPhoto: { media: object; send: () => Promise<object> } | null = null;
jest.mock('../../../hooks/useMessageMediaPicker', () => {
  const real = jest.requireActual('../../../hooks/useMessageMediaPicker');
  return { ...real, useMessageMediaPicker: () => { const picker = real.useMessageMediaPicker(); return mockPhoto ? { ...picker, media: mockPhoto.media, clearMedia: () => { mockPhoto = null; } } : picker; } };
});
jest.mock('../media/useChosenMediaSend.ts', () => {
  const real = jest.requireActual('../media/useChosenMediaSend.ts');
  return { ...real, useChosenMediaSend: (picker: object) => { const own = real.useChosenMediaSend(picker); return mockPhoto ? { sending: false, send: mockPhoto.send } : own; } };
});
// NOTE: the real sheet, with a stand-in for the microphone, the upload and the request. `voice.sent` is the server's answer.
const mockVoice: { sent: () => Promise<object>; record: (status: object) => void } = { sent: async () => ({}), record: () => {} };
jest.mock('../voice/VoiceRecorderSheet.tsx', () => {
  const real = jest.requireActual('../voice/VoiceRecorderSheet.tsx'), React = require('react');
  const recorder = { stopAndUnloadAsync: async () => null, getURI: () => 'file:///tmp/rec.m4a', setProgressUpdateInterval: () => {}, setOnRecordingStatusUpdate: (f: (status: object) => void) => { mockVoice.record = f; } };
  const seams = { createRecorder: async () => ({ ok: true, recorder }), upload: async () => ({ ok: true, data: { url: 'u', mimeType: 'audio/mp4', sizeBytes: 1 } }), send: () => mockVoice.sent() };
  return { ...real, VoiceRecorderSheet: (p: object) => React.createElement(real.VoiceRecorderSheet, { ...p, ...seams }) };
});
// NOTE: intentional stub — the picker has its own suite; `mockGif` is its Send, which answers with what it calls once the GIF has arrived.
let mockGif: () => () => void = () => () => {};
jest.mock('../gifs/GifPickerSheet.tsx', () => ({ GifPickerSheet: (p: { onSent: () => void }) => { mockGif = () => p.onSent; return null; } }));

let history: Row[] = [], revision = 'r', device: Device, alert: jest.SpyInstance;
const page = (before?: number) => {
  const upTo = before === undefined ? history : history.filter((m) => m.sequence! < before);
  return { ok: true as const, data: { threadId: 'thread', historyRevision: revision, messages: upTo.slice(-50).reverse() } };
};
/** The newest page, asked for with no `before`, and the older ones; each test says when they answer and with what. */
let newest: () => Promise<unknown>, older: (before: number) => Promise<unknown>;
const asked = jest.fn(); // the older pages
const after = async <T,>(ms: number, value: () => T) => { await new Promise((r) => setTimeout(r, ms)); return value(); };
const unreachable = { ok: false, errorKind: 'network_unreachable', message: 'You are offline.' };
const withoutIt = (id: string) => (before: number) => after(100, () => { const all = page(before); return { ...all, data: { ...all.data, messages: all.data.messages.filter((m) => m.id !== id) } }; });

const appState = AppState.currentState;
beforeEach(() => {
  jest.useFakeTimers();
  AppState.currentState = 'active'; // else nothing is polled
  device = new Device(); history = Array.from({ length: 200 }, (_, i) => row(i + 1)); mockSnapshot = null; mockPhoto = null; revision = 'r'; mockFocus.here = true;
  Object.keys(mockParams).forEach((k) => delete mockParams[k]);
  mockParams.id = 'thread';
  setDiscoveryViewerFromSession('viewer'); seedObservedOwnerSession('viewer', 'session');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn((ScrollView as any).prototype, 'scrollTo').mockImplementation((to: any) => { device.asked = { y: to.y, animated: to.animated }; });
  newest = () => after(100, () => page()); older = (before) => after(100, () => page(before)); asked.mockReset();
  jest.spyOn(messaging, 'getThreadMessages').mockImplementation(((_: string, __?: string, ___?: string, before?: number) => {
    if (before === undefined) return newest();
    asked(before); return older(before);
  }) as never);
  jest.spyOn(messaging, 'resumeThreadMessages').mockResolvedValue({ ok: false } as never);
  jest.mocked(fetchConversationProjection).mockResolvedValue(null as never);
  jest.mocked(fetchSafetyMode).mockResolvedValue({ ok: false } as never);
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'trip', title: 'Porto', context: { kind: 'trip', id: 't' }, availabilityEnabled: false, participants: [] } } as never);
});
afterEach(() => { AppState.currentState = appState; disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); jest.useRealTimers(); jest.restoreAllMocks(); });

/** As on a phone, a list that went away and came back stands at its top, with nothing measured. */
const run = async (ms: number) => {
  for (let t = 0; t < ms; t += 20) { if (!device.list() && device.known.size) { const { extra, glide } = device; device = new Device(); device.extra = extra; device.glide = glide; } await device.run(20); }
};
const open = async (messageId?: string, ms = 3000) => {
  if (messageId) mockParams.messageId = messageId;
  const view = await render(<TelegraphThread />);
  await run(ms);
  return view;
};
/** The stored copy is behind the server by ten messages, and is on screen until the server answers. */
const openCopy = async (messageId?: string) => {
  const view = await open(messageId, 60);
  mockSnapshot = history.slice(-60, -10); // m141 to m190
  await view.rerender(<TelegraphThread />);
  await run(2500);
  expect(rows()).toContain('m190');
  expect(rows()).not.toContain('m200');
};
const rows = () => (device.list()!.props.data as { data?: { id: string } }[]).flatMap((r) => r.data ? [r.data.id] : []);
const titles = () => alert.mock.calls.map(([title]) => title);
const inTheMiddle = (id: string) => { expect(titles()).toEqual([]); expect(device.offCentre(id)).toBeLessThan(2); expect(screen.queryByTestId('chat-looking')).toBeNull(); };
const atTheEnd = () => expect(device.content - device.height - device.offset).toBeLessThan(40);

const mayWrite = { conversationId: 'thread', conversationType: 'trip', capabilities: { canSendMessage: true }, reasons: {}, degraded: false, conversation: { memberCount: 3, isE2ee: false, degraded: false } };
const write = async (ms = 0) => {
  jest.spyOn(messaging, 'sendMessage').mockImplementation((async () => { if (ms) await after(ms, () => null); const sent = row(201, { senderId: 'viewer' }); history = [...history, sent]; return { ok: true, data: sent }; }) as never);
  await fireEvent.changeText(screen.getByPlaceholderText('Write a Telegraph…'), 'row 201.');
  await act(async () => { screen.getByLabelText('Send message').props.onClick({}); }); // not waited for: it can ask the server first
};
/** What a reader does by themselves. `stay`: where they are then. */
const acts: Record<string, { act: () => Promise<void>; stay: () => void }> = {
  'drags the list': { act: async () => { await act(async () => { device.list()!.props.onScrollBeginDrag(device.scrollEvent()); }); device.asked = { y: 900 }; }, stay: () => expect(device.offset).toBe(900) },
  'moves the list with a scroll bar': { act: async () => { device.asked = { y: 900 }; }, stay: () => expect(device.offset).toBe(900) },
  'taps the status bar': { act: async () => { device.asked = { y: 900 }; await run(100); await act(async () => { device.list()!.props.onScrollToTop(device.scrollEvent(0)); }); device.asked = { y: 0 }; }, stay: () => expect(device.offset).toBe(0) },
  'taps "Jump to latest"': { act: async () => { device.asked = { y: 900 }; await run(100); await fireEvent.press(screen.getByTestId('chat-new-messages')); }, stay: atTheEnd },
  'writes a message': { act: () => write(), stay: () => { expect(screen.getByText('row 201.')).toBeTruthy(); atTheEnd(); } },
};

describe.each(Object.keys(acts))('the reader %s while a message is looked for further back', (what) => {
  const { act: does, stay } = acts[what]!;
  beforeEach(() => { jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never); });
  const goesOn = async () => { await does(); await run(9000); stay(); expect(rows()[0]).toBe('m151'); expect(titles()).toEqual([]); expect(screen.queryByTestId('chat-looking')).toBeNull(); };

  it('on the way back after an edit: it is found, and the reader stays where they are', async () => {
    await open('m90');
    older = (before) => after(2000, () => page(before));
    await act(async () => { mockEdited('m90'); });
    await run(1000);
    expect(asked).toHaveBeenLastCalledWith(151); // the way back has begun
    await goesOn();
  });

  it('for a link: it is found, and the reader stays where they are', async () => {
    older = (before) => after(2000, () => page(before));
    await open('m120', 1500);
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    await goesOn();
  });
});

it('a meetup planned while a message is looked for ends that too: its card is written into the conversation', async () => {
  jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never);
  jest.mocked(fetchConversationHeader).mockResolvedValue({ ok: true, data: { threadId: 'thread', threadType: 'direct', availabilityEnabled: false,
    participants: [{ userId: 'other', availability: { enabled: false, state: null, intents: [], expiresAt: null }, safePresence: null, identity: { name: 'Jo', handle: 'jo', avatarUrl: null } }] } } as never);
  jest.spyOn(messaging, 'sendMessage').mockResolvedValue({ ok: false, errorKind: 'sign_in_unchecked', message: 'x' } as never);
  older = (before) => after(2000, () => page(before));
  await open('m120', 1000);
  expect(screen.getByTestId('chat-looking')).toBeTruthy();
  await fireEvent.press(screen.getAllByLabelText('Plan a meetup')[0]!);
  await act(async () => { mockMeetup({ id: 'meetup', title: 'Dinner' }); });
  await run(6000);
  expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
  expect(rows()[0]).toBe('m151');
  expect(screen.queryByTestId('chat-looking')).toBeNull();
  expect(titles()).toEqual([]);
});

it('a link that waits for the server is over too, once the reader goes on in the stored copy', async () => {
  let come!: () => void; newest = () => new Promise((resolve) => { come = () => resolve(page()); });
  await openCopy('m90');
  await acts['drags the list']!.act();
  await run(500);
  await act(async () => { come(); });
  await run(4000);
  expect(asked).not.toHaveBeenCalled();
  expect(titles()).toEqual([]);
});

describe('the server answers after the message was opened from a stored copy that is behind', () => {
  let come: () => void;
  beforeEach(() => { newest = () => new Promise((resolve) => { come = () => resolve(page()); }); });
  const answers = async () => { await act(async () => { come(); }); newest = () => after(100, () => page()); await run(3000); };

  it('a link that is still in the last page stays in front of the reader', async () => {
    await openCopy('m164');
    inTheMiddle('m164');
    await answers();
    expect(rows()[0]).toBe('m151');
    inTheMiddle('m164');
  });

  it('so does one tapped in the conversation', async () => {
    await openCopy();
    await act(async () => { mockTapped('m164'); });
    await run(2500);
    inTheMiddle('m164');
    await answers();
    inTheMiddle('m164');
  });
});

const entry = { ownerId: 'viewer', sessionId: 'session', clientId: 'c1', threadId: 'thread', createdAt: '2026-01-01T00:00:00.000Z', payload: {}, display: { body: 'waiting', msgType: 'text', subtype: null, replyToId: null, isE2ee: false }, attempts: 1, nextAttemptAt: 0, state: 'retryable' as const };
/** A message that waited on this phone is sent, and the conversation is read again for it. */
const outbox = () => {
  let sent!: () => void;
  jest.spyOn(messageOutbox, 'pending').mockResolvedValueOnce([entry]).mockResolvedValue([]);
  jest.spyOn(messageOutbox, 'replay').mockImplementationOnce(() => new Promise((resolve) => { sent = () => resolve(1); }));
  jest.spyOn(messageOutbox, 'isConfirmed').mockReturnValue(true);
  return async () => { await act(async () => { sent(); }); expect(device.list()).toBeNull(); };
};

describe('the list is built anew while a link is shown from the stored copy', () => {
  /** The first read fails, which puts the error page in place of the list; the next poll is answered. */
  const errorPage = async (id: string) => {
    let fail!: () => void; newest = () => new Promise((resolve) => { fail = () => resolve(unreachable); });
    await openCopy(id);
    await act(async () => { fail(); });
    expect(screen.getByLabelText('Retry loading messages')).toBeTruthy();
    newest = () => after(100, () => page());
    await run(8000);
  };
  it.each([['still in the last page', 'm164', 0], ['further back by now', 'm146', 1]])('by the error page: the link is opened, %s', async (_, id, reads) => {
    await errorPage(id);
    inTheMiddle(id);
    expect(asked).toHaveBeenCalledTimes(reads);
  });

  it('by the error page, and the message is gone: that is said once, at the end of the conversation', async () => {
    older = withoutIt('m146');
    await errorPage('m146');
    expect(titles()).toEqual(['Message unavailable']);
    atTheEnd();
  });

  it.each([['still in the last page', 'm164'], ['further back by now', 'm146']])('by the outbox, before the server has answered: the link is opened, %s', async (_, id) => {
    const sent = outbox();
    newest = () => new Promise(() => {});
    await openCopy(id);
    newest = () => after(100, () => page());
    await sent();
    await run(5000);
    inTheMiddle(id);
  });

  it('by the outbox, after the server has answered: the reader is where they were', async () => {
    const sent = outbox();
    await open('m120');
    inTheMiddle('m120');
    await sent();
    await run(5000);
    inTheMiddle('m120');
  });
});

it.each([['gone', 'Message unavailable'], ['there', null]])('Send, pressed before the server answered, goes on while the link is looked for: no line stays, and the message is %s', async (what, said) => {
  let come!: () => void, checked!: () => void;
  newest = () => new Promise((resolve) => { come = () => resolve(page()); });
  await openCopy('m146');
  jest.mocked(fetchConversationProjection).mockImplementation(() => new Promise((resolve) => { checked = () => resolve(mayWrite as never); }));
  older = what === 'gone' ? (before) => after(2000, () => null).then(() => withoutIt('m146')(before)) : (before) => after(2000, () => page(before));
  await write(); // it is not known yet whether the conversation is encrypted
  expect(messaging.sendMessage).not.toHaveBeenCalled();
  newest = () => after(100, () => page());
  await act(async () => { come(); });
  await run(500);
  expect(screen.getByTestId('chat-looking')).toBeTruthy();
  await act(async () => { checked(); });
  await run(9000);
  expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('chat-looking')).toBeNull();
  expect(titles()).toEqual(said ? [said] : []);
  atTheEnd();
});

describe('what this person may read changes while a link is looked for', () => {
  const changes = async () => {
    older = (before) => after(6000, () => page(before));
    await open('m120', 1000);
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    revision = 'r2'; older = (before) => after(100, () => page(before));
  };

  it('it is looked for in what they may read now, and once', async () => {
    await changes();
    await run(9000);
    inTheMiddle('m120');
    const reads = asked.mock.calls.length;
    // Read again later, the conversation keeps the reader's place and not the link's.
    await acts['drags the list']!.act();
    await run(500);
    device.asked = { y: device.content };
    await run(500);
    await act(async () => { mockEdited('m200'); });
    await run(5000);
    atTheEnd();
    expect(asked).toHaveBeenCalledTimes(reads);
  });

  it('gone from it, that is said once', async () => {
    await changes();
    older = withoutIt('m120');
    history = history.filter((m) => m.sequence! > 100);
    await run(12_000);
    expect(titles()).toEqual(['Message unavailable']);
    expect(screen.queryByTestId('chat-looking')).toBeNull();
  });
});

/** The message in the middle of the list, and how far the list is from its end. */
const middle = () => [...device.rows().at].find(([, { y, height }]) => y + height > device.offset + device.height / 2)![0];
const fromTheEnd = () => device.content - device.height - device.offset;
const above = async (points: number) => { device.asked = { y: device.content - device.height - points }; await run(1000); expect(Math.round(fromTheEnd())).toBe(points); };

describe('the screen moves the list by itself after a message was tapped: the message is opened all the same', () => {
  beforeEach(() => {
    jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never);
    older = (before) => after(2000, () => page(before));
  });
  const taps = async (id = 'm60') => { await act(async () => { mockTapped(id); }); await run(600); expect(screen.getByTestId('chat-looking')).toBeTruthy(); };
  const opened = async (id = 'm60') => { await run(12_000); inTheMiddle(id); };

  it.each([0, 45, 80, 115])('somebody writes, and the list follows, the reader being %i points above the end', async (points) => {
    await open();
    await above(points);
    await taps();
    history = [...history, row(201)];
    await run(3500);
    expect(rows()).toContain('m201');
    atTheEnd(); // it followed
    await opened();
  });

  it('CONTROL: who goes up from the end with the scroll bar after that is left there', async () => {
    await open();
    await above(80);
    await taps();
    history = [...history, row(201)];
    await run(3500);
    const y = device.offset - 300;
    device.asked = { y };
    await run(9000);
    expect(device.offset).toBe(y);
    expect(rows()[0]).toBe('m151');
    expect(screen.queryByTestId('chat-looking')).toBeNull();
  });

  it.each([['while it is looked for', 2500], ['once it is in front of them', 9000]])('their text is confirmed %s', async (_, ms) => {
    await open();
    await above(2000);
    await write(ms);
    await run(200);
    await taps();
    await opened();
    expect(rows()).toContain('m201');
  });

  it('it was tapped while Send still asked whether the conversation is encrypted', async () => {
    let checked!: () => void;
    jest.mocked(fetchConversationProjection).mockResolvedValue(null as never);
    await open();
    jest.mocked(fetchConversationProjection).mockImplementation(() => new Promise((resolve) => { checked = () => resolve(mayWrite as never); }));
    await write();
    await taps();
    await act(async () => { checked(); });
    await opened();
    expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([['while it is looked for', 2500], ['once it is in front of them', 9000]])('their photo arrives %s', async (_, ms) => {
    mockPhoto = { media: { uri: 'file:///p.jpg', mediaType: 'image' }, send: () => after(ms, () => { history = [...history, row(201, { senderId: 'viewer' })]; return { ok: true }; }) };
    await open();
    await act(async () => { screen.getByLabelText('Send message').props.onClick({}); });
    await run(200);
    await taps();
    await run(ms);
    await opened();
  });

  it.each([['the scroll bar', 'moves the list with a scroll bar'], ['a finger', 'drags the list']])('nor is a reader who goes up with %s after Send brought down when the text is confirmed', async (_, how) => {
    await open();
    await write(2500);
    await run(500);
    atTheEnd();
    await acts[how]!.act();
    await run(6000);
    acts[how]!.stay();
  });
});

it.each(['drags the list', 'moves the list with a scroll bar'])('who %s, further up already, while Send still asks whether the conversation is encrypted stays there', async (how) => {
  let checked!: () => void;
  await open();
  await above(2000);
  jest.mocked(fetchConversationProjection).mockImplementation(() => new Promise((resolve) => { checked = () => resolve(mayWrite as never); }));
  await write();
  await acts[how]!.act();
  await run(500);
  await act(async () => { checked(); });
  await run(6000);
  expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
  acts[how]!.stay();
});

describe('the last page is asked for again before an earlier request for it is answered', () => {
  /** Every request for it from now on, in order. Each is answered when the test says so. */
  const requests = () => {
    const made: ((answer: object) => void)[] = [];
    newest = () => new Promise((resolve) => { made.push(resolve); });
    return { made, answer: async (n: number, answer: object = page()) => { await run(100); await act(async () => { made[n]!(answer); }); }, polled: async () => { while (!made.length) await run(20); } };
  };

  it.each([['m90', 100], ['m90', 1500], ['m120', 1500], ['m170', 100]])('for an edit, while it is polled: the reader stays at %s, the second answer being %i ms later', async (id, ms) => {
    await open(id);
    const { made, polled, answer } = requests();
    await polled();
    await act(async () => { mockEdited(id); });
    expect(made).toHaveLength(2);
    await answer(0);
    await run(ms);
    await answer(1);
    await run(5000);
    inTheMiddle(id);
  });

  it.each([['the first', 0, 1], ['the last', 1, 0]])('for an edit and by the outbox: the reader stays where they are, %s being answered first', async (_, first, second) => {
    const sent = outbox();
    await open('m90');
    const { made, answer } = requests();
    await act(async () => { mockEdited('m90'); });
    await sent();
    expect(made).toHaveLength(2);
    await answer(first);
    await run(1500);
    await answer(second);
    await run(5000);
    inTheMiddle('m90');
  });

  it('the earlier one fails: nothing is said of it, and the reader stays where they are', async () => {
    const sent = outbox();
    await open('m90');
    const { answer } = requests();
    await act(async () => { mockEdited('m90'); });
    await sent();
    await answer(0, unreachable);
    await run(500);
    expect(screen.queryByLabelText('Retry loading messages')).toBeNull();
    await answer(1);
    await run(5000);
    inTheMiddle('m90');
  });

  it('by the outbox, and the stored copy comes in after that: the link is opened', async () => {
    const sent = outbox(), { made, answer } = requests();
    const view = await open('m146', 60);
    await sent();
    expect(made).toHaveLength(2);
    mockSnapshot = history.slice(-60, -10); // m141 to m190
    await view.rerender(<TelegraphThread />);
    await run(1000);
    await answer(0);
    await run(1500);
    await answer(1);
    await run(5000);
    inTheMiddle('m146');
  });
});

describe.each([20, 45, 80, 115, 130, 200])('the list is built anew for a reader %i points above the end', (points) => {
  const stays = async (again: () => Promise<void>) => {
    const was = middle();
    await again();
    expect(device.list()).toBeNull();
    await run(5000);
    if (points <= 40) atTheEnd();
    expect(device.offCentre(was)).toBeLessThan(device.height / 2); // the row that was in the middle is still in front of the reader
    expect(titles()).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  };

  it('by an edit', async () => {
    await open();
    await above(points);
    await stays(async () => { await act(async () => { mockEdited(middle()); }); });
  });

  it('by the outbox', async () => {
    const sent = outbox();
    await open();
    await above(points);
    await stays(sent);
  });
});

it('who asks for the newest message and stops the list on its way there keeps that place, also when a row grows or the list is built anew', async () => {
  await open();
  await above(4000);
  await act(async () => { screen.getByTestId('chat-new-messages').props.onClick({}); });
  device.asked = { y: device.offset + 1500 };
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  await device.run(40);
  await act(async () => { device.list()!.props.onScrollBeginDrag(device.scrollEvent()); });
  const y = device.offset, was = middle();
  expect(Math.round(fromTheEnd())).toBe(2500);
  device.extra = (n) => (n === 199 ? 90 : 0);
  await run(1000);
  expect(device.offset).toBe(y);
  await act(async () => { mockEdited(was); });
  await run(5000);
  expect(device.offCentre(was)).toBeLessThan(device.height / 2);
});

describe('something sent from a sheet that was closed meanwhile arrives late', () => {
  const sheet = async (entry: string) => {
    await fireEvent.press(screen.getByTestId('telegraph-composer-plus'));
    await fireEvent.press(screen.getByTestId(`telegraph-composer-entry-${entry}`));
  };
  const typed = async (entry: string, ms: number) => {
    jest.spyOn(kinds, 'sendTypedMessage').mockImplementation((async () => { await after(ms, arrive); return { ok: true, data: { id: 'm201' } }; }) as never);
    await sheet(entry);
    await fireEvent.changeText(screen.getByTestId('telegraph-typed-compose-input'), 'An Thuong');
    await act(async () => { void fireEvent.press(screen.getByTestId('telegraph-typed-compose-send')); });
    await fireEvent.press(screen.getByLabelText('Cancel'));
    expect(screen.queryByTestId('telegraph-typed-compose')).toBeNull();
  };
  const arrive = () => { history = [...history, row(201, { senderId: 'viewer' })]; };
  /** Each sends, closes its sheet, and is answered `ms` later. */
  const ways: Record<string, (ms: number) => Promise<void>> = {
    'a voice message': async (ms) => {
      mockVoice.sent = async () => { await after(ms, arrive); return { ok: true, data: { id: 'm201' } }; };
      await sheet('VOICE');
      await act(async () => { void fireEvent.press(screen.getByTestId('telegraph-voice-record')); });
      await act(async () => { mockVoice.record({ durationMillis: 4000, metering: -20 }); });
      await act(async () => { void fireEvent.press(screen.getByTestId('telegraph-voice-stop')); });
      await act(async () => { void fireEvent.press(screen.getByTestId('telegraph-voice-send')); });
      expect(screen.getByTestId('telegraph-voice-close').props.accessibilityLabel).toBe('Close, keep sending');
      await fireEvent.press(screen.getByTestId('telegraph-voice-close'));
      expect(screen.queryByTestId('telegraph-voice-recorder')).toBeNull();
    },
    'a place': (ms) => typed('LOCATION', ms),
    'a Memory Note': (ms) => typed('MEMORY_NOTE', ms),
    'a GIF': async (ms) => { const sent = mockGif(); void after(ms, arrive).then(sent); },
  };
  const missing = () => titles().filter((title) => /unavailable|not opened|Not found/.test(String(title)));
  beforeEach(() => { jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never); });

  it.each(Object.keys(ways))('CONTROL: %s is in front of who has not moved since', async (what) => {
    await open();
    await above(2000);
    await ways[what]!(1500);
    await run(5000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    atTheEnd();
  });

  it.each(Object.keys(ways).flatMap((what) => [[what, 'is still looked for', 1500], [what, 'is in front of them', 9000]] as [string, string, number][]))('%s: the message they tapped after that %s, and stays the one that is opened', async (what, _, ms) => {
    older = (before) => after(2000, () => page(before));
    await open();
    await ways[what]!(ms);
    await act(async () => { mockTapped('m60'); });
    await run(600);
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    await run(24_000);
    expect(device.offCentre('m60')).toBeLessThan(2);
    expect(missing()).toEqual([]);
    expect(screen.queryByTestId('chat-looking')).toBeNull();
  });

  it.each(Object.keys(ways).flatMap((what) => [[what, 'drags the list', 0], [what, 'moves the list with a scroll bar', 0], [what, 'moves the list with a scroll bar', 2000]] as [string, string, number][]))('%s: who then %s, from %i points above the end, stays there', async (what, how, points) => {
    await open();
    await above(points);
    await ways[what]!(1500);
    await acts[how]!.act();
    await run(500);
    const was = middle();
    await run(6000);
    expect(rows()).toContain('m201');
    expect(device.offCentre(was)).toBeLessThan(device.height / 2);
  });
});

describe('what waits on this phone has the time of the phone, which says nothing about where the conversation goes on', () => {
  /** Newer than the whole page, and read from the phone before the first answer. It cannot be sent now. */
  const waits = () => {
    const newer = { ...entry, createdAt: '2026-01-02T00:00:00.000Z', nextAttemptAt: Number.MAX_SAFE_INTEGER };
    jest.spyOn(messageOutbox, 'pending').mockResolvedValue([newer]);
  };
  const opensAtTheEnd = async () => {
    await run(3000);
    expect(rows().at(-1)).toBe('c1');
    atTheEnd();
    expect(screen.queryByTestId('chat-new-messages')).toBeNull(); // nothing here is new
  };

  it('a conversation in which a message waits opens at its end', async () => {
    waits();
    await open(undefined, 60);
    await opensAtTheEnd();
  });

  it('also from the stored copy, and when the server answers after that', async () => {
    waits();
    let come!: () => void; newest = () => new Promise((resolve) => { come = () => resolve(page()); });
    const view = await open(undefined, 60);
    mockSnapshot = history.slice(-60, -10);
    await view.rerender(<TelegraphThread />);
    await opensAtTheEnd();
    await act(async () => { come(); });
    newest = () => after(100, () => page());
    await run(3000);
    expect(rows()).toContain('m200');
    atTheEnd();
  });

  it.each([['ahead', '2026-01-01T09:00:00.000Z'], ['behind', '2025-12-31T09:00:00.000Z']])('the clock of the phone is %s: after a text of their own the list keeps its end, for the next message and when it is built anew', async (_, now) => {
    jest.setSystemTime(new Date(now));
    jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never);
    await open();
    await write(500);
    await run(1500);
    atTheEnd();
    history = [...history, row(202)];
    await run(4000);
    expect(rows()).toContain('m202');
    atTheEnd();
    history = [...history, row(203, { senderId: 'viewer' })];
    await act(async () => { mockGif()(); });
    await run(4000);
    expect(rows()).toContain('m203');
    atTheEnd();
  });
});

it('the newest message was taken away: the list built anew, which now begins with an older one, is still at its end', async () => {
  await open();
  history = history.slice(0, -1);
  await act(async () => { mockEdited(); });
  await run(3000);
  expect(rows()[0]).toBe('m150');
  atTheEnd();
});

describe('the list is built anew while a message taller than the screen is in front of the reader', () => {
  const tall = (which: number) => { device.extra = (n) => (n === which ? 1000 : 0); };

  it.each([45, 80, 115, 200, 400])('the last one, the reader being %i points above its end', async (points) => {
    const sent = outbox();
    tall(200);
    await open();
    await above(points);
    expect(middle()).toBe('m200');
    await sent();
    await run(5000);
    expect(middle()).toBe('m200');
    expect(titles()).toEqual([]);
  });

  it('one further back, in which the reader has scrolled', async () => {
    const sent = outbox();
    tall(120);
    await open('m120');
    device.asked = { y: device.rows().at.get('m120')!.y + 100 };
    await run(1000);
    expect(middle()).toBe('m120');
    await sent();
    await run(6000);
    expect(middle()).toBe('m120');
    expect(titles()).toEqual([]);
  });
});

describe('the conversation is read again while another screen lies over it', () => {
  const comesBack = async () => {
    const sent = outbox();
    return async () => { await goTo(false); await run(200); await sent(); await run(3000); await goTo(true); await run(4000); };
  };

  it('the reader comes back to where they were', async () => {
    const there = await comesBack();
    await open('m120');
    inTheMiddle('m120');
    await there();
    inTheMiddle('m120');
  });

  it('and to the end, if they were there', async () => {
    const there = await comesBack();
    await open();
    await there();
    atTheEnd();
  });
});

describe('the list goes to its end while the swipe of the reader is still rolling', () => {
  /** One more report of the swipe, a little further up than the last one. */
  const rolls = async () => { await act(async () => { device.list()!.props.onScroll(device.scrollEvent(device.offset - 60)); }); };
  beforeEach(async () => {
    jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never);
    await open();
    device.glide = 300;
  });

  it.each([[600, 20], [600, 400], [2000, 20], [2000, 400]])('Send, from %i points above the end, the text being confirmed after %i ms: it is in front of them', async (points, ms) => {
    await above(points);
    await write(ms);
    await rolls();
    await run(4000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    atTheEnd();
    expect(screen.queryByTestId('chat-new-messages')).toBeNull();
  });

  it('"Jump to latest", and a row grows before the list is there: it ends at the newest message', async () => {
    await above(2000);
    await act(async () => { screen.getByTestId('chat-new-messages').props.onClick({}); });
    await rolls();
    device.extra = (n) => (n === 200 ? 200 : 0);
    await run(4000);
    atTheEnd();
  });

  it('CONTROL: a finger ends it at once, also after such a report', async () => {
    await above(2000);
    await write(400);
    await rolls();
    await run(100);
    await acts['drags the list']!.act();
    await run(4000);
    expect(rows()).toContain('m201');
    acts['drags the list']!.stay();
  });

  it('CONTROL: once the list is there, a scroll bar is the reader\'s again, although the phone says nothing of a scroll that changes nothing', async () => {
    device.quiet = true;
    await above(2000);
    await write(1500);
    await rolls();
    await run(600);
    atTheEnd();
    await acts['moves the list with a scroll bar']!.act();
    await run(4000);
    acts['moves the list with a scroll bar']!.stay();
  });
});

describe('in a browser, which keeps the rows in place, rows above and below the reader grow while a GIF is being sent', () => {
  const sends = async () => {
    jest.mocked(fetchConversationProjection).mockResolvedValue(mayWrite as never);
    await open();
    await above(2000);
    const sent = mockGif(), at = Number(middle().slice(1));
    void after(1500, () => { history = [...history, row(201, { senderId: 'viewer' })]; }).then(sent);
    device.extra = (n) => (n === at - 1 || n === at + 1 ? 200 : 0);
  };

  it('it is in front of who has not moved since', async () => {
    await sends();
    device.asked = { y: device.offset + 200 };
    await run(5000);
    expect(screen.getByText('row 201.')).toBeTruthy();
    atTheEnd();
  });

  it.each([['up', -300], ['down, further than the rows have grown', 700]])('CONTROL: who moves the list %s stays there', async (_, by) => {
    await sends();
    device.asked = { y: device.offset + by };
    await run(500);
    const was = middle();
    await run(5000);
    expect(rows()).toContain('m201');
    expect(device.offCentre(was)).toBeLessThan(device.height / 2);
  });
});

/** What the conversation holds of a message now. */
const holds = (id: string) => (device.list()!.props.data as { data?: Row }[]).find((r) => r.data?.id === id)?.data;
const changes = (id: string, more: object) => { history = history.map((m) => m.id === id ? { ...m, ...more } : m); };
const deleted = { deleted: true, body: '', displayBody: '', originalBody: '' }, edited = (id: string) => { const words = `row ${id.slice(1)}. new words`; return { body: words, displayBody: words, originalBody: words, editedAt: '2026-01-02T00:00:00.000Z' }; };

describe('the conversation is read again after an older message was edited and another deleted', () => {
  const reads = async () => {
    await open('m90');
    const made: ((answer: object) => void)[] = [], before = page();
    newest = () => new Promise((resolve) => { made.push(resolve); });
    changes('m90', edited('m90')); changes('m89', deleted);
    await act(async () => { mockEdited('m90'); });
    return { before, answer: async (n: number, answer: object = page()) => { while (made.length <= n) await run(100); await act(async () => { made[n]!(answer); }); } };
  };
  const shown = async () => {
    await run(5000);
    expect(holds('m90')?.displayBody).toBe('row 90. new words');
    expect(holds('m89')?.deleted).toBe(true);
    inTheMiddle('m90');
  };

  it('a poll is answered first: both are shown as they are now', async () => {
    const { answer, before } = await reads();
    await answer(1);
    await run(1000);
    await answer(0, before);
    await shown();
  });

  it('the read is lost, and the next poll is answered: the error page goes, and both are shown as they are now', async () => {
    const { answer } = await reads();
    await answer(0, unreachable);
    await run(500);
    expect(screen.getByLabelText('Retry loading messages')).toBeTruthy();
    await answer(1);
    await shown();
    expect(screen.queryByLabelText('Retry loading messages')).toBeNull();
  });
});

it('the sign-in could not be checked for that read, so the rows stay: the next poll has the older ones put right where they are', async () => {
  await open('m90');
  changes('m90', edited('m90')); changes('m89', deleted);
  newest = () => after(100, () => ({ ok: false, errorKind: 'sign_in_unchecked', message: 'x' }));
  await act(async () => { mockEdited('m90'); });
  await run(500);
  expect(rows()).toHaveLength(150);
  newest = () => after(100, () => page());
  await run(5000);
  expect(rows()).toHaveLength(150);
  expect(holds('m90')?.displayBody).toBe('row 90. new words');
  expect(holds('m89')?.deleted).toBe(true);
  expect(device.offCentre('m90')).toBeLessThan(device.height / 2);
});

it('a read is lost while the reader is at the end: the next poll takes the error page away, and they are at the end', async () => {
  await open();
  newest = () => after(100, () => unreachable);
  await act(async () => { mockEdited('m200'); });
  await run(500);
  expect(screen.getByLabelText('Retry loading messages')).toBeTruthy();
  await run(4000); // a poll that is lost too changes nothing
  expect(screen.getByLabelText('Retry loading messages')).toBeTruthy();
  newest = () => after(100, () => page());
  await run(5000);
  expect(screen.queryByLabelText('Retry loading messages')).toBeNull();
  atTheEnd();
});

describe('older pages that were loaded for a link are checked again', () => {
  let tell: (type: string, messageId?: string) => Promise<void>, front: (state: string) => Promise<void>;
  beforeEach(() => {
    const heard = new Set<(event: object) => void>(), states = new Set<(state: string) => void>();
    jest.spyOn(telegraphRealtime, 'subscribe').mockImplementation(((hear: (event: object) => void) => { heard.add(hear); return () => heard.delete(hear); }) as never);
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, hear: (state: string) => void) => { states.add(hear); return { remove: () => states.delete(hear) }; }) as never);
    tell = async (type, messageId) => { await act(async () => { heard.forEach((hear) => hear({ type, threadId: 'thread', payload: messageId ? { messageId } : {}, ts: '' })); }); };
    front = async (state) => { await act(async () => { AppState.currentState = state as never; states.forEach((hear) => hear(state)); }); };
  });
  const opens = async () => { await open('m90'); inTheMiddle('m90'); asked.mockClear(); };

  it.each([['message.deleted', deleted], ['message.unsent', deleted], ['message.updated', edited('m85')], ['message.translated', { displayBody: 'row 85. translated', translated: true, translationStatus: 'translated' }]])('when %s names one of them', async (type, now) => {
    await opens();
    changes('m85', now);
    await tell(type, 'm85');
    await run(2000);
    expect(holds('m85')).toMatchObject(now);
    expect(asked.mock.calls).toEqual([[151], [101]]);
    await run(9000);
    expect(asked).toHaveBeenCalledTimes(2); // once
    expect(rows()[0]).toBe('m51');
    expect(titles()).toEqual([]);
  });

  it('and one that is no longer there at all goes', async () => {
    await opens();
    history = history.filter((m) => m.id !== 'm85');
    await tell('message.deleted', 'm85');
    await run(2000);
    expect(rows()).not.toContain('m85');
    expect(rows()).toHaveLength(149);
  });

  it('but not when the message is in the last page, which is read anyway', async () => {
    await opens();
    changes('m170', edited('m170'));
    await tell('message.updated', 'm170');
    await run(4000);
    expect(holds('m170')).toMatchObject(edited('m170'));
    expect(asked).not.toHaveBeenCalled();
  });

  const withdrawn = { card: { kind: 'place', state: 'withheld' }, body: '', displayBody: '' };
  it.each<[string, () => Promise<void>]>([
    ['the app comes back to the front', async () => { await front('background'); await run(200); await front('active'); }],
    ['the reader comes back from another screen', async () => { await goTo(false); await run(200); await goTo(true); }],
    ['the live connection is there again', () => tell('stream.resumed')],
  ])('when %s: a shared place that was withdrawn is gone', async (_, back) => {
    changes('m85', { card: { kind: 'place', state: 'live', title: 'An Thuong' } });
    await opens();
    changes('m85', withdrawn);
    await back();
    await run(5000);
    expect(holds('m85')).toMatchObject(withdrawn);
  });

  it('and again after the next poll, when one of the pages could not be had', async () => {
    await opens();
    changes('m85', deleted);
    older = () => after(100, () => unreachable);
    await tell('message.deleted', 'm85');
    await run(1000);
    expect(holds('m85')?.deleted).toBe(false);
    older = (before) => after(100, () => page(before));
    await run(5000);
    expect(holds('m85')?.deleted).toBe(true);
  });

  it('also one that is deleted while the page with it is on its way', async () => {
    older = (before) => { const was = page(before); return after(2000, () => was); };
    await open('m90', 3500); // the second older page has been asked for
    expect(screen.getByTestId('chat-looking')).toBeTruthy();
    changes('m95', deleted);
    await tell('message.deleted', 'm95');
    older = (before) => after(100, () => page(before));
    await run(7000);
    inTheMiddle('m90');
    expect(holds('m95')?.deleted).toBe(true);
  });

  it('a slow answer to that brings no old words back once the conversation was read again', async () => {
    await opens();
    let late!: () => void;
    older = (before) => { const was = page(before); return new Promise((resolve) => { late = () => resolve(was); }); };
    await tell('message.updated', 'm85');
    await run(500);
    older = (before) => after(100, () => page(before));
    changes('m120', edited('m120'));
    await act(async () => { mockEdited('m90'); });
    await run(3000);
    expect(holds('m120')).toMatchObject(edited('m120'));
    await act(async () => { late(); });
    await run(1000);
    expect(holds('m120')).toMatchObject(edited('m120'));
  });
});
