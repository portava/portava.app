/**
 * The postcards of a Passport are pictures without words, so a screen reader used to call every one of them "Image" and
 * every menu "Postcard options". Each says its own caption or place now, and what its small signs show.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PostcardsTab } from '../PostcardsTab.tsx';

const mockPush = jest.fn();
// NOTE: intentionally exhaustive — the only surface of expo-router that the tab uses.
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
// NOTE: intentionally exhaustive — the picture itself is not under test.
jest.mock('../CachedImage', () => ({ CachedImage: () => null }));
// NOTE: intentionally exhaustive — the only export the tab uses; the real one asks a server.
jest.mock('../../services/mediaUrl', () => ({ useHydratedMedia: () => ({ resolved: {} }) }));

const item = (id: string, processing_status = 'ready', media_type = 'image') => ({ id, media_type, url: `https://x.test/${id}`, processing_status });
const card = (id: string, more: object) => ({ id, postId: id, mediaUrl: null, caption: null, locationName: null, locationCity: null, locationCountry: null, visibility: 'public', pinnedAt: null, createdAt: '2026-12-15T12:00:00Z', media: [item(id)], primaryMediaType: 'image', ...more });
const actions = { run: jest.fn(), busyId: null } as never;
const show = (...cards: object[]) => render(<PostcardsTab postcards={cards as never} isOwner actions={actions} />);
const said = (name: string) => screen.getByRole('button', { name }).props.accessibilityValue.text;

it('names a postcard by its caption, else by its place, and says what its signs show', async () => {
  await show(
    card('a', { caption: ' Lantern night ', locationCity: 'Hoi An', locationCountry: 'Vietnam', pinnedAt: '2026-12-02T00:00:00Z' }),
    card('b', { locationCity: 'Porto', media: [item('b1'), item('b2')] }),
    card('c', { caption: 'Still going', media: [item('c', 'pending')] }),
    card('d', { caption: 'Lost', media: [item('d', 'failed')] }),
    card('e', {}),
  );
  expect(said('Postcard: Lantern night')).toBe('Photo, Hoi An, Vietnam, Pinned, Dec 2026'); // the first card is the large one, and draws its date
  expect(said('Postcard from Porto')).toBe('Photo, 2 photos or videos');
  expect(said('Postcard: Still going')).toBe('Photo, Processing');
  expect(said('Postcard: Lost')).toBe('Photo, Failed');
  expect(said('Postcard')).toBe('Photo, Dec 2026'); // with no words of its own, the date is what is drawn
  expect(screen.queryByRole('button', { name: 'Image' })).toBeNull();
});

it('names each menu after its postcard, and a tile still opens the post', async () => {
  await show(card('a', { caption: 'Lantern night' }), card('b', { locationCity: 'Porto' }));
  expect(screen.getByRole('button', { name: 'Options, Postcard: Lantern night' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Options, Postcard from Porto' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Postcard from Porto' }));
  expect(mockPush).toHaveBeenCalledWith('/post/b');
});

it('a note that was dropped is not there the next time, and the menu opens on its first step', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await show(card('a', { caption: 'Lantern night' }));
  const menu = () => fireEvent.press(screen.getByRole('button', { name: 'Options, Postcard: Lantern night' }));
  await menu();
  await fireEvent.press(screen.getByText('Add note'));
  await fireEvent.changeText(screen.getByLabelText('Note'), 'With Ana');
  await fireEvent(screen.getByLabelText('Note'), 'requestClose', {});
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  await act(async () => { alert.mock.calls[0]![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
  await menu();
  await fireEvent.press(screen.getByText('Add note'));
  expect(screen.getByLabelText('Note').props.value).toBe('');
  alert.mockRestore();
});

it('a note that could not be saved is there again and is not dropped without a question; one that was saved or cleared is not', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let saves = false;
  const Page = () => {
    const [note, setNote] = React.useState<string | null>(null);
    const put = async (_id: string, next: string | null) => { if (saves) setNote(next); };
    const acting = { ...(actions as object), editNote: put, clearNote: (id: string) => put(id, null) } as never;
    return <PostcardsTab postcards={[card('a', { caption: 'Lantern night', note })] as never} isOwner actions={acting} />;
  };
  await render(<Page />);
  const menu = () => fireEvent.press(screen.getByRole('button', { name: 'Options, Postcard: Lantern night' }));
  const field = () => screen.getByLabelText('Note');
  await menu();
  await fireEvent.press(screen.getByText('Add note'));
  await fireEvent.changeText(field(), 'With Ana');
  await fireEvent.press(screen.getByText('Save'));
  await menu();
  await fireEvent.press(screen.getByText('Cancel')); // the menu alone, the note was not looked at
  await menu();
  await fireEvent.press(screen.getByText('Add note'));
  expect(field().props.value).toBe('With Ana');
  await fireEvent.press(screen.getByText('Cancel'));
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  expect(field().props.value).toBe('With Ana');

  saves = true;
  await fireEvent.press(screen.getByText('Save'));
  await menu();
  await fireEvent.press(screen.getByText('Edit note'));
  expect(field().props.value).toBe('With Ana');
  await fireEvent.press(screen.getByText('Clear note'));
  await menu();
  await fireEvent.press(screen.getByText('Add note'));
  expect(field().props.value).toBe('');
  await fireEvent.press(screen.getByText('Cancel'));
  expect(alert).toHaveBeenCalledTimes(1);
  alert.mockRestore();
});
