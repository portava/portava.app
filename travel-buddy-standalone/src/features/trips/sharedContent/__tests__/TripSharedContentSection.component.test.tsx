/**
 * TRIP-F24: TripSharedContentSection — each tab's three states and its writes.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { TripSharedContentSection } from '../TripSharedContentSection.tsx';
import * as real from '../tripSharedContent.ts';

function client(over: Partial<typeof real> = {}): typeof real {
  return {
    ...real,
    fetchNotes: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    fetchDocuments: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    fetchChecklists: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    fetchTripReminders: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    fetchActivity: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    reminderAlertsHere: jest.fn().mockResolvedValue(new Set()),
    ...over,
  } as typeof real;
}

it('notes: an empty list says so; a new note is sent and the list re-read', async () => {
  const c = client({
    fetchNotes: jest.fn().mockResolvedValueOnce({ state: 'ok', data: [] })
      .mockResolvedValue({ state: 'ok', data: [{ id: 'n1', title: null, content: 'Bring adapters', is_private: false, author_id: 'u', created_at: '2026-09-01T00:00:00Z' }] }),
    createNote: jest.fn().mockResolvedValue({ state: 'done', data: {}, status: 201 }),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await waitFor(() => screen.getByTestId('shared-notes-empty'));
  await fireEvent.changeText(screen.getByTestId('shared-note-input'), 'Bring adapters');
  await fireEvent.press(screen.getByTestId('shared-note-add'));
  await waitFor(() => screen.getByTestId('shared-note-n1'));
  expect(c.createNote).toHaveBeenCalledWith('t1', { title: null, content: 'Bring adapters', isPrivate: false });
});

it('a failed read is not an empty list: it says so and retries', async () => {
  const c = client({ fetchNotes: jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 500' }).mockResolvedValue({ state: 'ok', data: [] }) });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await waitFor(() => screen.getByTestId('shared-notes-unavailable'));
  expect(screen.queryByTestId('shared-notes-empty')).toBeNull();
  await fireEvent.press(screen.getByTestId('shared-notes-unavailable-retry'));
  await waitFor(() => screen.getByTestId('shared-notes-empty'));
});

it('documents: a write the server refused is shown, and a document body is read by id', async () => {
  const c = client({
    fetchDocuments: jest.fn().mockResolvedValue({ state: 'ok', data: [{ id: 'd1', title: 'Flight', document_type: 'itinerary', is_private: false, creator_id: 'u', created_at: 'x', updated_at: null }] }),
    fetchDocument: jest.fn().mockResolvedValue({ state: 'ok', data: { id: 'd1', title: 'Flight', content: 'TP 123', document_type: 'itinerary', is_private: false, creator_id: 'u', created_at: 'x', updated_at: null } }),
    createDocument: jest.fn().mockResolvedValue({ state: 'refused', status: 403, reason: 'not_member', detail: 'Not a trip member' }),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await fireEvent.press(screen.getByTestId('shared-tab-documents'));
  await waitFor(() => screen.getByTestId('shared-doc-d1'));
  await fireEvent.press(screen.getByTestId('shared-doc-d1'));
  await waitFor(() => screen.getByTestId('shared-doc-body-d1'));
  await fireEvent.changeText(screen.getByTestId('shared-doc-title'), 'Visa');
  await fireEvent.press(screen.getByTestId('shared-doc-add'));
  await waitFor(() => screen.getByText('Not a trip member'));
});

it('checklists: an item is ticked only when the server answers', async () => {
  const list = { id: 'c1', title: 'Packing', createdBy: 'u', createdAt: 'x', items: [{ id: 'i1', label: 'Passport', is_done: false, assigned_to: null, due_date: null, sort_order: 0 }] };
  const c = client({
    fetchChecklists: jest.fn().mockResolvedValue({ state: 'ok', data: [list] }),
    setChecklistItemDone: jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' }).mockResolvedValue({ state: 'done', data: {}, status: 200 }),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await fireEvent.press(screen.getByTestId('shared-tab-checklists'));
  await waitFor(() => screen.getByTestId('shared-checklist-item-i1'));
  await fireEvent.press(screen.getByTestId('shared-checklist-item-i1'));
  await waitFor(() => screen.getByTestId('shared-write-error'));
  expect(screen.getByText('0 of 1 done')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('shared-checklist-item-i1'));
  await waitFor(() => screen.getByText('1 of 1 done'));
});

it('reminders: says which ring on this device; a bad time is refused before sending', async () => {
  const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const c = client({
    fetchTripReminders: jest.fn().mockResolvedValue({ state: 'ok', data: [
      { id: 'r1', title: 'Check in', remind_at: ahead(1), is_sent: false, created_at: 'x' },
      { id: 'r2', title: 'Taxi', remind_at: ahead(2), is_sent: false, created_at: 'x' },
      { id: 'r3', title: 'Visa', remind_at: '2020-01-02T08:00:00Z', is_sent: false, created_at: 'x' },
    ] }),
    reminderAlertsHere: jest.fn().mockResolvedValue(new Set(['r1'])),
    createTripReminder: jest.fn(),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await fireEvent.press(screen.getByTestId('shared-tab-reminders'));
  await waitFor(() => screen.getByText(/rings on this device/));
  expect(screen.getAllByText(/ring on this device$/)).toHaveLength(1); // not why: another device, no permission, or a new login
  expect(screen.getAllByText(/on this device$/)).toHaveLength(2); // one that is over says nothing about ringing
  await fireEvent.changeText(screen.getByTestId('shared-reminder-title'), 'x');
  await fireEvent.changeText(screen.getByTestId('shared-reminder-when-date'), 'tomorrow');
  await fireEvent.press(screen.getByTestId('shared-reminder-add'));
  await waitFor(() => screen.getByText('Give it a title, a day and a time.'));
  expect(c.createTripReminder).not.toHaveBeenCalled();
});

it('activity is a host tab; a 403 is "hosts only", not an empty feed', async () => {
  const c = client({ fetchActivity: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'forbidden', status: 403 }) });
  const r = await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  expect(r.queryByTestId('shared-tab-activity')).toBeNull();
  const h = await render(<TripSharedContentSection tripId="t1" isHost client={c} />);
  await fireEvent.press(h.getByTestId('shared-tab-activity'));
  await waitFor(() => h.getByTestId('shared-activity-hosts-only'));
});

it('reminders: the day and time on this phone are sent as an instant, and the form is empty again', async () => {
  const c = client({
    fetchTripReminders: jest.fn().mockResolvedValue({ state: 'available', data: [] }),
    reminderAlertsHere: jest.fn().mockResolvedValue(new Set()),
    createTripReminder: jest.fn().mockResolvedValue({ state: 'done' }),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await fireEvent.press(screen.getByTestId('shared-tab-reminders'));
  await fireEvent.changeText(screen.getByTestId('shared-reminder-title'), 'Check in');
  await fireEvent.changeText(screen.getByTestId('shared-reminder-when-date'), '2099-01-01');
  await fireEvent.changeText(screen.getByTestId('shared-reminder-when-time'), '08:30');
  await fireEvent.press(screen.getByTestId('shared-reminder-add'));
  await waitFor(() => expect(screen.getByTestId('shared-reminder-title').props.value).toBe(''));
  expect(c.createTripReminder).toHaveBeenCalledWith('t1', 'Check in', new Date(2099, 0, 1, 8, 30).toISOString());
  expect(screen.getByTestId('shared-reminder-when-date').props.value).toBe('');
});

it.each([['rings here', ['new'], false], ['does not ring here', [], true]])('a reminder just added that %s', async (_name, here, said) => {
  const c = client({
    fetchTripReminders: jest.fn().mockResolvedValue({ state: 'ok', data: [] }),
    reminderAlertsHere: jest.fn().mockResolvedValue(new Set(here)),
    createTripReminder: jest.fn().mockResolvedValue({ state: 'done', data: { id: 'new' } }),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  await fireEvent.press(screen.getByTestId('shared-tab-reminders'));
  await fireEvent.changeText(screen.getByTestId('shared-reminder-title'), 'Check in');
  await fireEvent.changeText(screen.getByTestId('shared-reminder-when-date'), '2099-01-01');
  await fireEvent.changeText(screen.getByTestId('shared-reminder-when-time'), '08:30');
  await fireEvent.press(screen.getByTestId('shared-reminder-add'));
  await waitFor(() => expect(screen.getByTestId('shared-reminder-title').props.value).toBe(''));
  await waitFor(() => expect(Boolean(screen.queryByTestId('shared-reminder-silent'))).toBe(said));
});

it('keeps note privacy distinct from document privacy when changing tabs', async () => {
  const c = client({
    createNote: jest.fn().mockResolvedValue({state:'done',data:{},status:201}),
    createDocument: jest.fn().mockResolvedValue({state:'done',data:{},status:201}),
  });
  await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
  const note = await screen.findByRole('switch',{ name:'Only me and the owner, note' });
  await fireEvent(note,'valueChange',true);
  await fireEvent.changeText(screen.getByTestId('shared-note-input'),'Private note');
  await fireEvent.press(screen.getByTestId('shared-note-add'));
  expect(c.createNote).toHaveBeenCalledWith('t1',expect.objectContaining({ isPrivate:true }));
  await fireEvent.press(screen.getByTestId('shared-tab-documents'));
  const doc = await screen.findByRole('switch',{ name:'Only me and the owner, document' });
  // Existing policy defaults documents to private, independently of notes.
  expect(doc.props.value).toBe(true);
  await fireEvent(doc,'valueChange',false);
  expect(screen.getByRole('switch',{name:'Only me and the owner, document'}).props.value).toBe(false);
  await fireEvent(screen.getByRole('switch',{name:'Only me and the owner, document'}),'valueChange',true);
  await fireEvent.changeText(screen.getByTestId('shared-doc-title'),'Private document');
  await fireEvent.press(screen.getByTestId('shared-doc-add'));
  expect(c.createDocument).toHaveBeenCalledWith('t1',expect.objectContaining({ isPrivate:true }));
});

describe('a write whose answer was lost', () => {
  const lost = { state: 'unavailable', detail: 'offline' };
  const thenStored = (stored: unknown[]) => jest.fn().mockResolvedValueOnce({ state: 'ok', data: [] }).mockResolvedValue({ state: 'ok', data: stored });
  const open = async (c: typeof real, tab?: string) => {
    await render(<TripSharedContentSection tripId="t1" isHost={false} client={c} />);
    if (tab) await fireEvent.press(screen.getByTestId(`shared-tab-${tab}`));
  };
  const type = async (field: string, value: string) => fireEvent.changeText(await screen.findByTestId(field), value);
  const told = () => expect(screen.getByTestId('shared-write-error').props.children).toMatch(/could not confirm this change/);

  it('note: the list is read again and shows it, and the text and the message stay', async () => {
    const c = client({ fetchNotes: thenStored([{ id: 'n1', title: null, content: 'Bring adapters', is_private: false, author_id: 'u', created_at: '2026-09-01T00:00:00Z' }]), createNote: jest.fn().mockResolvedValue(lost) });
    await open(c);
    await type('shared-note-input', 'Bring adapters');
    await fireEvent.press(screen.getByTestId('shared-note-add'));
    await screen.findByTestId('shared-note-n1');
    told();
    expect(screen.getByTestId('shared-note-input').props.value).toBe('Bring adapters');
    expect(c.createNote).toHaveBeenCalledTimes(1);
  });

  it('document: the same', async () => {
    const c = client({ fetchDocuments: thenStored([{ id: 'd1', title: 'Visa', document_type: 'visa', is_private: true, creator_id: 'u', created_at: 'x', updated_at: null }]), createDocument: jest.fn().mockResolvedValue(lost) });
    await open(c, 'documents');
    await type('shared-doc-title', 'Visa');
    await fireEvent.press(screen.getByTestId('shared-doc-add'));
    await screen.findByTestId('shared-doc-d1');
    told();
    expect(screen.getByTestId('shared-doc-title').props.value).toBe('Visa');
  });

  it('checklist and its items: the same', async () => {
    const list = (items: unknown[]) => ({ id: 'c1', title: 'Packing', createdBy: 'u', createdAt: 'x', items });
    const c = client({
      fetchChecklists: jest.fn().mockResolvedValueOnce({ state: 'ok', data: [] }).mockResolvedValueOnce({ state: 'ok', data: [list([])] })
        .mockResolvedValue({ state: 'ok', data: [list([{ id: 'i1', label: 'Passport', is_done: false, assigned_to: null, due_date: null, sort_order: 0 }])] }),
      createChecklist: jest.fn().mockResolvedValue(lost), addChecklistItem: jest.fn().mockResolvedValue(lost),
    });
    await open(c, 'checklists');
    await type('shared-checklist-title', 'Packing');
    await fireEvent.press(screen.getByTestId('shared-checklist-add'));
    await screen.findByTestId('shared-checklist-c1');
    told();
    expect(screen.getByTestId('shared-checklist-title').props.value).toBe('Packing');
    await type('shared-checklist-item-input-c1', 'Passport');
    await fireEvent.press(screen.getByTestId('shared-checklist-item-add-c1'));
    await screen.findByTestId('shared-checklist-item-i1');
    told();
    expect(screen.getByTestId('shared-checklist-item-input-c1').props.value).toBe('Passport');
  });

  it('reminder: the same, and it says that this one does not ring here', async () => {
    const c = client({ fetchTripReminders: thenStored([{ id: 'r1', title: 'Check in', remind_at: '2099-01-01T08:00:00Z', is_sent: false, created_at: 'x' }]), createTripReminder: jest.fn().mockResolvedValue(lost) });
    await open(c, 'reminders');
    await type('shared-reminder-title', 'Check in');
    await type('shared-reminder-when-date', '2099-01-01');
    await type('shared-reminder-when-time', '08:00');
    await fireEvent.press(screen.getByTestId('shared-reminder-add'));
    await screen.findByTestId('shared-reminder-r1');
    told();
    expect(screen.getByTestId('shared-reminder-unsure')).toBeTruthy();
    expect(screen.getByTestId('shared-reminder-title').props.value).toBe('Check in');
  });

  it.each([
    ['refused', { state: 'refused', status: 403, reason: 'not_member', detail: 'Not a trip member' }, 'Not a trip member'],
    ['never sent', { state: 'unavailable', detail: 'not signed in', sent: false }, 'Nothing was saved, because the change was not sent (not signed in).'],
  ])('a write that was %s leaves the list as it is', async (_name, result, text) => {
    const c = client({ createNote: jest.fn().mockResolvedValue(result) });
    await open(c);
    await type('shared-note-input', 'Bring adapters');
    await fireEvent.press(screen.getByTestId('shared-note-add'));
    await screen.findByText(text);
    expect(c.fetchNotes).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('shared-notes-empty')).toBeTruthy();
  });
});
