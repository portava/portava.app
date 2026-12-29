/**
 * EventComposerSheet — close, cover removal and header-suggestion dismissal
 * work with a screen reader (roadmap item 40, create and edit sheet).
 *
 * THE DEFECT. All three were bare X icons with no name or role, so a screen
 * reader announced nothing that told them apart.
 *
 * Every control is found by role and name on the REAL sheet, and every press is
 * checked by its effects on the save services and the parent's callbacks.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type * as ImagePickerNS from 'expo-image-picker';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { EventComposerSheet } from '../EventComposerSheet.tsx';
import { createEvent, updateEvent, type EventSummary } from '../../services/events.ts';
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
let mockCoverSheetOpen = false;
// NOTE: intentionally exhaustive — MediaSourceSheet launches a native picker; the stand-in hands assets over directly.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({
  MediaSourceSheet: (props: { visible: boolean; onResult: (asset: ImagePickerNS.ImagePickerAsset) => void }) => {
    mockOnResult = props.onResult;
    mockCoverSheetOpen = props.visible;
    return null;
  },
}));

let mockRegenerateTrigger: number | undefined;
// NOTE: intentionally exhaustive — the picker imports generation/fetch code; the sheet drives it only by this prop.
jest.mock('../visuals/GeneratedHeaderPicker.tsx', () => ({
  GeneratedHeaderPicker: (props: { regenerateTrigger?: number }) => {
    mockRegenerateTrigger = props.regenerateTrigger;
    return null;
  },
}));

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
  KeyboardSafeScrollView: ({ children }: any) => {
    const { View } = require('react-native');
    return <View>{children}</View>;
  },
}));

const mockUpload = uploadMedia as jest.Mock;
const mockCreate = createEvent as jest.Mock;
const mockUpdate = updateEvent as jest.Mock;
const onDismiss = jest.fn();
const onCreated = jest.fn();
const onUpdated = jest.fn();

const EVENT = {
  id: 'ev-1', title: 'Rooftop drinks', description: 'Bring a jacket', state: 'open', visibility: 'public',
  startsAt: '2030-06-07T20:00:00.000Z', locationName: 'Rooftop Bar', chatEnabled: true, waitlistEnabled: true,
  coverUrl: 'https://cdn.test/old.jpg', coverMediaType: 'image',
} as unknown as EventSummary;
const asset = (type: 'image' | 'video') => ({
  uri: `file:///cover.${type}`, type, mimeType: type === 'video' ? 'video/mp4' : 'image/jpeg', width: 1600, height: 900,
  duration: type === 'video' ? 5000 : null,
}) as ImagePickerNS.ImagePickerAsset;

const PICK_COVER = 'Camera or Photo Library';
const BANNER = 'Your details changed — update header?';
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const expectNothingSaved = () => {
  for (const effect of [mockCreate, mockUpdate, onCreated, onUpdated]) expect(effect).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  mockOnResult = null;
  mockCoverSheetOpen = false;
  mockRegenerateTrigger = undefined;
  mockUpload.mockReset();
  mockCreate.mockReset().mockResolvedValue({ ok: true, data: EVENT });
  mockUpdate.mockReset().mockResolvedValue({ ok: true, data: EVENT });
});

const mountCreate = () => render(<EventComposerSheet onDismiss={onDismiss} onCreated={onCreated} />);
const mountEdit = () => render(
  <EventComposerSheet onDismiss={onDismiss} onCreated={onCreated} onUpdated={onUpdated} initialEvent={EVENT} />,
);
const titleInput = () => screen.getByPlaceholderText('e.g. Sunset hike at Mount Batang');

describe('Header close', () => {
  it.each([
    ['creating', mountCreate, 'Close new event'],
    ['editing', mountEdit, 'Close event editor'],
  ])('while %s, dismisses once and saves nothing', async (_mode, mount, name) => {
    await mount();
    await fireEvent.changeText(titleInput(), 'Changed title');
    const close = button(name);
    expectSeparateAction(close);
    await fireEvent.press(close);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expectNothingSaved();
  });
});

it('announces a missing event title and clears the warning as the title is corrected', async () => {
  await mountCreate();
  await fireEvent.press(button('Next'));
  expect(screen.getByRole('alert')).toHaveTextContent('Title is required');
  await fireEvent.changeText(titleInput(), '  ');
  expect(screen.getByText('Title is required')).toBeTruthy();
  await fireEvent.changeText(titleInput(), 'Walk in the park');
  expect(screen.queryByText('Title is required')).toBeNull();
  expectNothingSaved();
});

describe('Cover removal', () => {
  it.each([
    ['image', 'Remove cover image', true],
    ['video', 'Remove cover video', false],
  ] as const)('removes an uploaded %s, and only once the upload has finished', async (type, name, processed) => {
    let finish!: (value: unknown) => void;
    mockUpload.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await mountCreate();
    await fireEvent.changeText(titleInput(), 'Rooftop drinks');
    await act(async () => { mockOnResult!(asset(type)); });
    expect(screen.getByText('Uploading…')).toBeTruthy();
    noButton(/^Remove cover/);

    await act(async () => { finish({ ok: true, url: `https://cdn.test/cover.${type}`, processed }); });
    const remove = button(name);
    expectSeparateAction(remove);
    await fireEvent.press(remove);
    noButton(/^Remove cover/);
    expect(screen.getByText(PICK_COVER)).toBeTruthy();
    expect(mockCoverSheetOpen).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();
    expectNothingSaved();

    for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByText('Next'));
    await fireEvent.press(screen.getByText('Save as draft'));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ title: 'Rooftop drinks' });
    expect(mockCreate.mock.calls[0][0].coverUrl).toBeUndefined();
    expect(mockCreate.mock.calls[0][0].coverMediaType).toBeUndefined();
  });

  it('removes the cover an edited event already has from the form', async () => {
    await mountEdit();
    await fireEvent.press(button('Remove cover image'));
    noButton(/^Remove cover/);
    expect(screen.getByText(PICK_COVER)).toBeTruthy();
    expectNothingSaved();
  });

  async function reviewAndSave() {
    for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByText('Next'));
    await fireEvent.press(screen.getByText('Save changes'));
  }

  it('sends only the cleared cover fields and retries after a failed save', async () => {
    const cleared = { ...EVENT, coverUrl: null, coverMediaType: null };
    mockUpdate.mockResolvedValueOnce({ ok: false, message: 'No connection' })
      .mockResolvedValueOnce({ ok: true, data: cleared });
    await mountEdit();
    await fireEvent.press(button('Remove cover image'));
    await reviewAndSave();
    const patch = { coverUrl: null, coverMediaType: null, coverImageWidth: null, coverImageHeight: null };
    expect(mockUpdate.mock.calls).toEqual([[EVENT.id, patch]]);
    expect(onUpdated).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Save changes'));
    expect(mockUpdate.mock.calls).toEqual([[EVENT.id, patch], [EVENT.id, patch]]);
    expect(onUpdated).toHaveBeenCalledWith(cleared);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('keeps the saved image if an attempted replacement fails, including an unsupported photo', async () => {
    mockUpload.mockResolvedValueOnce({ ok: false, message: 'Storage is full' })
      .mockResolvedValueOnce({ ok: true, processed: false, url: 'https://cdn.test/unreadable' });
    await mountEdit();
    for (const type of ['video', 'image'] as const) {
      await act(async () => { mockOnResult!(asset(type)); });
      expect(button('Remove cover image')).toBeTruthy();
    }
    await fireEvent.changeText(titleInput(), 'New title');
    await reviewAndSave();
    expect(mockUpdate.mock.calls).toEqual([[EVENT.id, { title: 'New title' }]]);
  });

  it('keeps an unconfirmed removal open when the response still contains the old cover', async () => {
    await mountEdit();
    await fireEvent.press(button('Remove cover image'));
    await reviewAndSave();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdated).not.toHaveBeenCalled();
    expect(screen.getByText(/could not confirm.*cover/i)).toBeTruthy();
  });

  it('offers no removal after a failed upload, and keeps the reason on screen', async () => {
    mockUpload.mockResolvedValueOnce({ ok: false, message: 'Storage is full' });
    await mountCreate();
    await act(async () => { mockOnResult!(asset('image')); });
    expect(screen.getByText('Storage is full')).toBeTruthy();
    noButton(/^Remove cover/);
    expect(screen.getByText(PICK_COVER)).toBeTruthy();
  });
});

describe('Header update suggestion', () => {
  async function offerUpdate() {
    await mountEdit();
    expect(screen.queryByText(BANNER)).toBeNull();
    await fireEvent.changeText(titleInput(), 'Rooftop dinner');
    expect(screen.getByText(BANNER)).toBeTruthy();
    expect(mockRegenerateTrigger).toBe(0);
  }

  it('Dismiss hides it without regenerating, losing the edit or closing the sheet', async () => {
    await offerUpdate();
    const dismiss = button('Dismiss header update suggestion');
    expectSeparateAction(dismiss);
    await fireEvent.press(dismiss);
    expect(screen.queryByText(BANNER)).toBeNull();
    noButton('Dismiss header update suggestion');
    expect(mockRegenerateTrigger).toBe(0);
    expect(titleInput().props.value).toBe('Rooftop dinner');
    expect(onDismiss).not.toHaveBeenCalled();
    expectNothingSaved();
  });

  it('Update still regenerates once and hides the suggestion', async () => {
    await offerUpdate();
    await fireEvent.press(screen.getByText('Update'));
    expect(mockRegenerateTrigger).toBe(1);
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(titleInput().props.value).toBe('Rooftop dinner');
    expect(onDismiss).not.toHaveBeenCalled();
    expectNothingSaved();
  });
});

describe('Buttons that say what they do in words', () => {
  it('are buttons on every step, and say while the event is being saved', async () => {
    await mountCreate();
    await fireEvent.changeText(titleInput(), 'Rooftop drinks');
    for (const name of [PICK_COVER, 'Pick a start date', 'Pick a start time', 'Pick an end date', 'Pick an end time']) expect(button(name)).toBeTruthy();
    await fireEvent.press(button('Next'));
    expect(button('Pick a location…')).toBeTruthy();
    await fireEvent.press(button('Back'));
    expect(button(PICK_COVER)).toBeTruthy();
    for (let i = 0; i < 3; i++) await fireEvent.press(button('Next'));
    expect(button('Publish event').props.accessibilityState).toMatchObject({ busy: false, disabled: false });

    let finish!: (value: unknown) => void;
    mockCreate.mockReset().mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pressed = fireEvent.press(button('Save as draft')); // settles only when the save has
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    for (const name of ['Publishing…', 'Save as draft']) expect(button(name).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    finish({ ok: true, data: EVENT });
    await pressed;
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  // Once chosen, only the value stood on it: "Fri, Jun 7" twice, and two hours.
  it('say which date or time they hold once one is chosen', async () => {
    await render(<EventComposerSheet onDismiss={onDismiss} onCreated={onCreated} onUpdated={onUpdated}
      initialEvent={{ ...EVENT, endsAt: '2030-06-08T23:30:00.000Z' }} />);
    const shown = [/^\w{3}, \w{3} \d+$/, /^\d+:\d\d( [AP]M)?$/].map((value) => screen.getAllByText(value).map((text) => text.props.children));
    const [[startDate, endDate], [startTime, endTime]] = shown as [string[], string[]];
    expect([startDate === endDate, startTime === endTime]).toEqual([false, false]);
    for (const name of [`Start date: ${startDate}`, `Start time: ${startTime}`, `End date: ${endDate}`, `End time: ${endTime}`]) expect(button(name)).toBeTruthy();
  });

  it('includes the one that updates the header', async () => {
    await mountEdit();
    await fireEvent.changeText(titleInput(), 'Rooftop dinner');
    await fireEvent.press(button('Update'));
    expect(mockRegenerateTrigger).toBe(1);
  });
});
