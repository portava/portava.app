/**
 * The sheets somebody writes a report, an edit or an emergency contact in. Each is mounted in its real Modal:
 * leaving with something typed asks once, whichever way they leave, also after the keyboard is gone. What is typed
 * never reaches another target or another login, and a late answer never closes the sheet that is open by then.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ReportPostSheet } from '../ReportPostSheet.tsx';
import { PlaceReportSheet } from '../PlaceReportSheet.tsx';
import { MessageReportSheet } from '../../features/telegraph/messageActions/MessageReportSheet.tsx';
import { EditMessageSheet } from '../../features/telegraph/messageActions/EditMessageSheet.tsx';
import { ThreadActionSheets } from '../../features/telegraph/messageActions/ThreadActionSheets.tsx';
import EmergencyContacts from '../../../app/profile/edit/emergency-contacts.tsx';

const mockSend = jest.fn();
let mockSession = { userId: 'ana', sessionRevision: 1, isAuthed: true, configured: true };
// NOTE: intentionally exhaustive — only who is signed in matters here.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
// NOTE: intentionally exhaustive — the real module reads the signed-in store.
jest.mock('../../services/observedOwnerSnapshot.ts', () => ({
  captureObservedOwnerSnapshot: () => { const then = mockSession; return { isCurrent: () => then === mockSession }; },
}));
jest.mock('../../services/reports', () => ({ ...jest.requireActual('../../services/reports'), reportContent: (...a: unknown[]) => mockSend(...a) }));
jest.mock('../../services/moderation.ts', () => ({ ...jest.requireActual('../../services/moderation.ts'), submitModerationReport: (...a: unknown[]) => mockSend(...a) }));
// NOTE: intentionally exhaustive — the real module builds a Supabase client at import time.
jest.mock('../../services/messaging.ts', () => ({
  reportMessage: (...a: unknown[]) => mockSend(...a),
  editThreadMessage: (...a: unknown[]) => mockSend(...a),
  MESSAGE_REPORT_REASONS: [{ code: 'spam', label: 'Spam or scam' }],
}));
const CONTACT = { id: 'c1', label: 'Sister', name: 'Test Contact', phone: null, email: null, notifyMethod: 'in_app', sortOrder: 0, createdAt: '', updatedAt: '' };
// NOTE: intentionally exhaustive — four calls, no network.
jest.mock('../../services/emergencyContacts.ts', () => ({
  listEmergencyContacts: async () => ({ contacts: [CONTACT] }),
  addEmergencyContact: (...a: unknown[]) => mockSend(...a),
  updateEmergencyContact: (...a: unknown[]) => mockSend(...a),
  deleteEmergencyContact: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

type Sheet = {
  name: string;
  ui: (target: string, close: () => void, visible?: boolean) => React.ReactElement;
  /** From the first step to the field. */
  toField: () => Promise<void>;
  field: () => ReturnType<typeof screen.getByTestId>;
  start: string;
  send: () => ReturnType<typeof screen.getByTestId>;
  /** What the person can press to leave, by name or test id. */
  leave: (() => Parameters<typeof fireEvent.press>[0])[];
  accepted: unknown;
};
const press = (el: Parameters<typeof fireEvent.press>[0]) => fireEvent.press(el);
/** A press whose work is still going on: the handler's promise is not waited for. */
const pressOn = async (el: ReturnType<typeof screen.getByTestId>) => {
  let node: typeof el | null = el;
  while (node && typeof node.props.onClick !== 'function') node = node.parent;
  await act(async () => { void node!.props.onClick({ stopPropagation() {}, persist() {} }); });
};
const byId = (id: string) => () => screen.getByTestId(id);
const SHEETS: Sheet[] = [
  {
    name: 'ReportPostSheet', start: '', accepted: { ok: true },
    ui: (target, close, visible = true) => <ReportPostSheet postId={target} visible={visible} onClose={close} />,
    toField: async () => { await press(screen.getByTestId('reason-other')); },
    field: () => screen.getByLabelText('Tell us more (optional)'), send: byId('report-post-submit'),
    leave: [byId('report-post-close'), () => screen.getByTestId('report-post-backdrop')],
  },
  {
    name: 'PlaceReportSheet', start: '', accepted: { ok: true },
    ui: (target, close, visible = true) => <PlaceReportSheet placeId={target} visible={visible} onClose={close} />,
    toField: async () => { await press(screen.getByTestId('place-report-cat-closed')); await press(screen.getByTestId('place-report-sheet-next')); },
    field: byId('place-report-sheet-details'), send: byId('place-report-sheet-submit'),
    leave: [byId('place-report-sheet-close-2'), byId('place-report-sheet-backdrop')],
  },
  {
    name: 'MessageReportSheet', start: '', accepted: { ok: true, data: { ok: true } },
    ui: (target, close, visible = true) => <MessageReportSheet messageId={target} visible={visible} onClose={close} />,
    toField: async () => { await press(screen.getByTestId('telegraph-message-report-reason-spam')); },
    field: byId('telegraph-message-report-detail'), send: byId('telegraph-message-report-submit'),
    leave: [() => screen.getByText('Cancel')],
  },
  {
    name: 'EditMessageSheet', start: 'meet at 7', accepted: { ok: true },
    ui: (target, close, visible = true) => <EditMessageSheet key={target} visible={visible} initialBody="meet at 7" onClose={close} onSubmit={(body) => mockSend(body)} />,
    toField: async () => {}, field: byId('telegraph-edit-input'), send: byId('telegraph-edit-save'),
    leave: [() => screen.getByText('Cancel')],
  },
];

let question: jest.SpyInstance;
beforeEach(() => {
  mockSend.mockReset();
  mockSession = { userId: 'ana', sessionRevision: 1, isAuthed: true, configured: true };
  question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

const TYPED = '  exactly  this\nand this ';
const answer = async (text: 'Keep writing' | 'Stop') => {
  const buttons = question.mock.calls[question.mock.calls.length - 1]![2] as { text: string; onPress: () => void }[];
  await act(async () => { buttons.find((b) => b.text === text)!.onPress(); });
};
/** Android Back and the iOS swipe both arrive here. */
const back = (sheet: Pick<Sheet, 'field'>) => fireEvent(sheet.field(), 'requestClose', {});
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

describe.each(SHEETS)('$name', (sheet) => {
  async function open(target = 'one') {
    const close = jest.fn();
    const view = await render(sheet.ui(target, close));
    await sheet.toField();
    return { close, view };
  }
  async function type(text = TYPED) {
    await fireEvent(sheet.field(), 'focus');
    await fireEvent.changeText(sheet.field(), text);
    await fireEvent(sheet.field(), 'blur');
  }

  it('Back asks once; "Keep writing" leaves every character, "Stop" closes', async () => {
    const { close } = await open();
    await type();
    await back(sheet);
    await back(sheet);
    expect(question).toHaveBeenCalledTimes(1);
    await answer('Keep writing');
    expect(close).not.toHaveBeenCalled();
    expect(sheet.field().props.value).toBe(TYPED);
    await back(sheet);
    await answer('Stop');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('so does everything on it that closes it', async () => {
    const { close } = await open();
    await type();
    for (const control of sheet.leave) {
      await press(control());
      await answer('Keep writing');
    }
    expect(question).toHaveBeenCalledTimes(sheet.leave.length);
    expect(close).not.toHaveBeenCalled();
    expect(sheet.field().props.value).toBe(TYPED);
  });

  it('nothing typed, or typed and undone: it just closes', async () => {
    const { close, view } = await open();
    await back(sheet);
    expect(close).toHaveBeenCalledTimes(1);
    await view.rerender(sheet.ui('one', close, false));
    await view.rerender(sheet.ui('one', close));
    await sheet.toField();
    await type();
    await type(sheet.start);
    await back(sheet);
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('text for one target is not there for the next, and an old answer does not close that one', async () => {
    const { close, view } = await open('one');
    await type();
    await back(sheet);
    const other = jest.fn();
    await view.rerender(sheet.ui('two', other));
    await answer('Stop');
    expect(close).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    await sheet.toField();
    expect(sheet.field().props.value).toBe(sheet.start);
  });

  it('hidden and shown again, it starts empty', async () => {
    const { view } = await open();
    await type();
    await view.rerender(sheet.ui('one', jest.fn(), false));
    await view.rerender(sheet.ui('one', jest.fn()));
    await sheet.toField();
    expect(sheet.field().props.value).toBe(sheet.start);
  });

  it('a late answer does not touch the sheet that is open by then', async () => {
    const sent = deferred<unknown>();
    mockSend.mockReturnValueOnce(sent.promise);
    const { close, view } = await open('one');
    await type('about one');
    await pressOn(sheet.send());
    expect(mockSend).toHaveBeenCalledTimes(1);
    const other = jest.fn();
    await view.rerender(sheet.ui('two', other));
    await sheet.toField();
    await type('about two');
    jest.useFakeTimers();
    await act(async () => { sent.resolve(sheet.accepted); });
    await act(async () => { jest.advanceTimersByTime(5000); });
    jest.useRealTimers();
    expect(close).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(sheet.field().props.value).toBe('about two');
  });
});

describe.each(SHEETS.filter((s) => s.name !== 'EditMessageSheet'))('$name and the login', (sheet) => {
  it('what one person typed is gone for the next, and the old question closes nothing', async () => {
    const close = jest.fn();
    const view = await render(sheet.ui('one', close));
    await sheet.toField();
    await fireEvent.changeText(sheet.field(), TYPED);
    await back(sheet);
    mockSession = { ...mockSession, userId: 'ben', sessionRevision: 2 };
    await view.rerender(sheet.ui('one', close));
    await answer('Stop');
    expect(close).not.toHaveBeenCalled();
    await sheet.toField();
    expect(sheet.field().props.value).toBe('');
  });

  it('a report that was sent closes without a question', async () => {
    mockSend.mockResolvedValue(sheet.accepted);
    const close = jest.fn();
    await render(sheet.ui('one', close));
    await sheet.toField();
    await fireEvent.changeText(sheet.field(), TYPED);
    await press(sheet.send());
    await fireEvent(await screen.findByText(/Report (submitted|received|sent)/), 'requestClose', {});
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('a post report that was sent', () => {
  it('closes itself, but not the report about the next post', async () => {
    const [post] = SHEETS as [Sheet];
    mockSend.mockResolvedValue({ ok: true });
    jest.useFakeTimers();
    const close = jest.fn();
    const view = await render(post.ui('one', close));
    await post.toField();
    await press(post.send());
    expect(screen.getByText('Report submitted')).toBeTruthy();
    await view.rerender(post.ui('one', close, false));
    await view.rerender(post.ui('two', close));
    await post.toField();
    await fireEvent.changeText(post.field(), 'about two');
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(close).not.toHaveBeenCalled();
    expect(post.field().props.value).toBe('about two');
  });
});

describe('editing one message after another', () => {
  it('two messages that say the same do not share a draft', async () => {
    const sheets = (id: string) => <ThreadActionSheets threadId="t" editing={{ id, body: 'ok' } as never} onCloseEdit={() => {}} onEdited={() => {}}
      history={null} onCloseHistory={() => {}} askVisible={false} onCloseAsk={() => {}} />;
    const view = await render(sheets('m1'));
    await fireEvent.changeText(screen.getByTestId('telegraph-edit-input'), 'for the first');
    await view.rerender(sheets('m2'));
    expect(screen.getByTestId('telegraph-edit-input').props.value).toBe('ok');
  });

  it('Back does not close it while it is being saved, and a failed save keeps the text', async () => {
    const saving = deferred<unknown>();
    const close = jest.fn();
    await render(<EditMessageSheet visible initialBody="a" onClose={close} onSubmit={() => saving.promise as never} />);
    await fireEvent.changeText(screen.getByTestId('telegraph-edit-input'), 'b');
    await pressOn(screen.getByTestId('telegraph-edit-save'));
    await fireEvent(screen.getByTestId('telegraph-edit-input'), 'requestClose', {});
    expect(question).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await act(async () => { saving.resolve({ ok: false }); });
    expect(screen.getByTestId('telegraph-edit-error')).toBeTruthy();
    expect(screen.getByTestId('telegraph-edit-input').props.value).toBe('b');
  });
});

describe('emergency contacts', () => {
  const field = (label: string) => screen.getByLabelText(label);
  const edit = async () => { await render(<EmergencyContacts />); await press(await screen.findByLabelText('Edit Test Contact')); };

  it('asks for every field, on Back and on Close, and closes when a change is undone', async () => {
    await edit();
    for (const [label, was] of [['Name', 'Test Contact'], ['Label (optional)', 'Sister'], ['Phone (optional)', ''], ['Email (optional)', '']] as const) {
      question.mockClear();
      await fireEvent.changeText(field(label), 'changed');
      await fireEvent(field(label), 'requestClose', {});
      await answer('Keep writing');
      await press(screen.getByLabelText('Close'));
      await answer('Keep writing');
      expect(question).toHaveBeenCalledTimes(2);
      expect(field(label).props.value).toBe('changed');
      await fireEvent.changeText(field(label), was);
    }
    question.mockClear();
    await press(screen.getByLabelText('Close'));
    expect(question).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Close')).toBeNull();
  });

  it('a save closes without a question; the next contact starts empty', async () => {
    mockSend.mockResolvedValue({ ok: true, contact: { ...CONTACT, label: 'Aunt' } });
    await edit();
    await fireEvent.changeText(field('Label (optional)'), 'Aunt');
    await press(screen.getByLabelText('Save'));
    expect(screen.queryByLabelText('Close')).toBeNull();
    expect(question).not.toHaveBeenCalled();
    await press(screen.getByText('Add another contact'));
    expect(field('Label (optional)').props.value).toBe('');
  });

  it('a save that ends late leaves the form that is open by then', async () => {
    const saved = deferred<unknown>();
    mockSend.mockReturnValueOnce(saved.promise);
    await edit();
    await fireEvent.changeText(field('Label (optional)'), 'Aunt');
    await pressOn(screen.getByLabelText('Save'));
    await press(screen.getByLabelText('Close'));
    await answer('Stop');
    await press(screen.getByText('Add another contact'));
    await fireEvent.changeText(field('Name'), 'Someone new');
    await act(async () => { saved.resolve({ ok: true, contact: { ...CONTACT, label: 'Aunt' } }); });
    expect(field('Name').props.value).toBe('Someone new');
  });

  it('another login finds neither the form nor what was typed', async () => {
    const view = await render(<EmergencyContacts />);
    await press(await screen.findByLabelText('Edit Test Contact'));
    await fireEvent.changeText(field('Phone (optional)'), '000');
    mockSession = { ...mockSession, userId: 'ben', sessionRevision: 2 };
    await view.rerender(<EmergencyContacts />);
    await screen.findByLabelText('Edit Test Contact');
    expect(screen.queryByLabelText('Phone (optional)')).toBeNull();
  });
});

it('EditMessageSheet: while the edit is on its way it stays, and Back asks nothing that would change nothing', async () => {
  const sent = deferred<unknown>(), close = jest.fn();
  mockSend.mockReturnValueOnce(sent.promise);
  await render(<EditMessageSheet visible initialBody="meet at 7" onClose={close} onSubmit={(body) => mockSend(body)} />);
  const field = byId('telegraph-edit-input');
  await fireEvent.changeText(field(), 'meet at 8');
  await pressOn(screen.getByTestId('telegraph-edit-save'));
  await fireEvent(screen.getByTestId('telegraph-edit-sheet'), 'requestClose', {});
  expect([question.mock.calls.length, close.mock.calls.length, field().props.value]).toEqual([0, 0, 'meet at 8']);
  await act(async () => { sent.resolve({ ok: false }); });
  await back({ field });
  expect(question).toHaveBeenCalledTimes(1);
});
