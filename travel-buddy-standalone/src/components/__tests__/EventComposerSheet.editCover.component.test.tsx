/**
 * EventComposerSheet, edit mode — removing or replacing the cover is saved.
 *
 * THE DEFECT. The sheet removed the cover from the form, but the save dropped
 * the emptied field: with nothing else changed no request was sent at all, so
 * the sheet closed as if it had saved and the old cover stayed.
 *
 * Saving a removal makes a second thing matter: picking a replacement empties
 * the cover before the upload, so a FAILED replacement must put the old cover
 * back or the next save would delete it.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type * as ImagePickerNS from 'expo-image-picker';
import { EventComposerSheet } from '../EventComposerSheet.tsx';
import { updateEvent, type EventSummary } from '../../services/events.ts';
import { uploadMedia } from '../../services/media.ts';

// NOTE: intentionally exhaustive — expo-image-picker requires native modules unavailable in jest-expo.
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images', Videos: 'Videos', All: 'All' } }));

// NOTE: intentionally exhaustive — uploadMedia calls the API server and Supabase auth stack.
jest.mock('../../services/media.ts', () => ({ uploadMedia: jest.fn() }));

// NOTE: intentionally exhaustive — createEvent/updateEvent hit the API server.
jest.mock('../../services/events.ts', () => ({ createEvent: jest.fn(), updateEvent: jest.fn() }));

// NOTE: intentionally exhaustive — useFeatureFlags imports the Supabase client and async-storage.
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));

let mockOnResult: ((asset: ImagePickerNS.ImagePickerAsset) => void) | null = null;
// NOTE: intentionally exhaustive — MediaSourceSheet launches a native picker; the stand-in hands assets over directly.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({
  MediaSourceSheet: (props: { onResult: (asset: ImagePickerNS.ImagePickerAsset) => void }) => {
    mockOnResult = props.onResult;
    return null;
  },
}));

// NOTE: intentionally exhaustive — the picker imports generation/fetch code that is not under test.
jest.mock('../visuals/GeneratedHeaderPicker.tsx', () => ({ GeneratedHeaderPicker: () => null }));
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalCalendarPicker.tsx', () => ({ GlobalCalendarPicker: () => null }));
// NOTE: intentionally exhaustive — picker components import native modal/gesture modules unavailable in jest-expo.
jest.mock('../selectors/GlobalTimePicker.tsx', () => ({ GlobalTimePicker: () => null }));
// NOTE: intentionally exhaustive — GlobalPlacePicker imports MapLibre native modules unavailable in jest-expo.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentionally exhaustive — VideoThumbnail imports expo-image, a native module unavailable in jest-expo.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
// NOTE: intentionally exhaustive — KeyboardAvoidingView's native keyboard metrics crash jest-expo.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: React.PropsWithChildren) => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return <View>{children}</View>;
  },
}));

const mockUpload = uploadMedia as jest.Mock;
const mockUpdate = updateEvent as jest.Mock;
const onDismiss = jest.fn();
const onCreated = jest.fn();
const onUpdated = jest.fn();

const event = (over = {}) => ({
  id: 'ev-1', title: 'Rooftop drinks', state: 'open', visibility: 'public', startsAt: '2030-06-07T20:00:00.000Z',
  locationName: 'Rooftop Bar', chatEnabled: true, waitlistEnabled: true, priceType: 'free',
  coverUrl: 'https://cdn.test/old.jpg', coverMediaType: 'image', ...over,
}) as unknown as EventSummary;
const PHOTO = { uri: 'file:///new.jpg', type: 'image', mimeType: 'image/jpeg', width: 1600, height: 900 } as ImagePickerNS.ImagePickerAsset;

async function mountEdit(over = {}) {
  await render(<EventComposerSheet onDismiss={onDismiss} onCreated={onCreated} onUpdated={onUpdated} initialEvent={event(over)} />);
}
async function save() {
  for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(screen.getByText('Save changes'));
}
const replaceCover = () => act(async () => { mockOnResult!(PHOTO); });
const remove = (kind = 'image') => screen.getByRole('button', { name: `Remove cover ${kind}` });

beforeEach(() => {
  jest.clearAllMocks();
  mockOnResult = null;
  mockUpload.mockReset();
  mockUpdate.mockReset().mockResolvedValue({ ok: true, data: event({ coverUrl: null, coverMediaType: null }) });
});

it.each(['image', 'video'])('removing an existing %s cover is sent, and nothing else is', async (kind) => {
  await mountEdit({ coverMediaType: kind });
  await fireEvent.press(remove(kind));
  await save();
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ coverUrl: null })));
  expect(mockUpdate.mock.calls).toEqual([
    ['ev-1', { coverUrl: null, coverMediaType: null, coverImageWidth: null, coverImageHeight: null }],
  ]);
});

it('a refused removal says so, keeps the sheet open, and can be retried', async () => {
  mockUpdate.mockResolvedValueOnce({ ok: false, message: 'Could not save' });
  await mountEdit();
  await fireEvent.press(remove());
  await save();
  expect(await screen.findByText('Could not save')).toBeTruthy();
  expect(onUpdated).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
  expect(mockUpdate.mock.calls[1]).toEqual(mockUpdate.mock.calls[0]);
});

it('a stale cover type is not a removal receipt even with an empty URL', async () => {
  mockUpdate.mockResolvedValueOnce({ ok: true, data: event({ coverUrl: null, coverMediaType: 'image' }) });
  await mountEdit();
  await fireEvent.press(remove());
  await save();
  expect(await screen.findByText(/Could not confirm removal/)).toBeTruthy();
  expect(onUpdated).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Save changes'));
  await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ coverUrl: null, coverMediaType: null })));
  expect(mockUpdate.mock.calls[1]).toEqual(mockUpdate.mock.calls[0]);
});

it('an untouched cover is not sent', async () => {
  await mountEdit();
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Sunset hike at Mount Batang'), 'Rooftop dinner');
  await save();
  await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
  expect(mockUpdate.mock.calls[0]).toEqual(['ev-1', { title: 'Rooftop dinner' }]);
});

it('an event without a cover sends nothing about it', async () => {
  await mountEdit({ coverUrl: null, coverMediaType: null });
  await save();
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('a replacement sends its own type and size, so none of the old ones survive', async () => {
  mockUpload.mockResolvedValueOnce({ ok: true, url: 'https://cdn.test/new.jpg', processed: true });
  await mountEdit({ coverMediaType: 'video' });
  await replaceCover();
  await save();
  await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
  expect(mockUpdate.mock.calls[0]).toEqual([
    'ev-1', { coverUrl: 'https://cdn.test/new.jpg', coverMediaType: 'image', coverImageWidth: null, coverImageHeight: null },
  ]);
});

it('two overlapping picks that both fail still do not delete the old cover', async () => {
  const finish: Array<(value: unknown) => void> = [];
  mockUpload.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
  await mountEdit();
  await replaceCover();
  await replaceCover(); // picked while the form's cover is already empty
  for (const done of finish) await act(async () => { done({ ok: false, message: 'Storage is full' }); });
  expect(finish).toHaveLength(2);
  expect(remove()).toBeTruthy();
  await save();
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
  expect(mockUpdate).not.toHaveBeenCalled();
});

it.each([
  ['upload', { ok: false, message: 'Storage is full' }, 'Storage is full'],
  ['format', { ok: true, url: 'https://cdn.test/new.heic', processed: false }, /re-upload/],
])('a replacement that fails (%s) keeps the old cover, and saving does not delete it', async (_kind, result, reason) => {
  mockUpload.mockResolvedValueOnce(result);
  await mountEdit({ coverMediaType: 'video' });
  await replaceCover();
  expect(screen.getByText(reason)).toBeTruthy();
  expect(remove('video')).toBeTruthy();
  await save();
  await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('a refused ticket link is shown at its field with the way out, whatever language the sentence is in', async () => {
  const said = 'Liên kết vé phải là liên kết https';
  mockUpdate.mockResolvedValueOnce({ ok: false, status: 400, code: 'invalid_payload', reason: 'TICKET_LINK_REFUSED', message: said });
  await mountEdit({ priceType: 'external', priceUrl: 'http://tickets.example/1' });
  await fireEvent.press(remove());
  await save();
  expect(await screen.findByTestId('event-ticket-link-refusal')).toHaveTextContent(new RegExp(said));
  expect(screen.getAllByText(said)).toHaveLength(1);
  await fireEvent.press(screen.getByTestId('event-ticket-link-remove'));
  expect(screen.queryByText(said)).toBeNull();
});
