/** A post that is only a photo has no words to write, and its author can still change who sees it. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import EditPost from '../edit/[id].tsx';
import { getPostById, updatePost } from '../../../src/services/posts.ts';

let mockBelow = true;
jest.mock('../../../src/services/posts.ts', () => ({ ...jest.requireActual('../../../src/services/posts.ts'), getPostById: jest.fn(), updatePost: jest.fn(async () => ({ ok: true })) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'p1' }), router: { back: jest.fn(), replace: jest.fn(), canGoBack: () => mockBelow } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — userId is the only session field the page reads, the others belong to the question before it is left.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'a', configured: true, loading: false, isAuthed: true }) }));
// Leaving with changes, in a real stack: postEdit.leaving.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), usePreventRemove: () => {} }));

const post = { id: 'p1', authorId: 'a', content: '', visibility: 'public', mediaUrls: [] as string[] };
beforeEach(() => { jest.clearAllMocks(); });
async function makePrivate(over: object) {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(getPostById).mockResolvedValue({ ok: true, data: { ...post, ...over } } as never);
  await render(<EditPost />);
  await fireEvent.press(await screen.findByLabelText('Visibility: Private'));
  await act(async () => { await fireEvent.press(screen.getByLabelText('Save changes')); });
  return alert;
}

it.each([['uploaded', { media: [{ id: 'm1' }] }], ['linked', { mediaUrls: ['https://example.com/a.jpg'] }]])('a photo that is %s needs no words', async (_how, over) => {
  const alert = await makePrivate(over);
  expect(updatePost).toHaveBeenCalledWith('p1', { content: '', visibility: 'private' });
  expect(alert).not.toHaveBeenCalled();
});

it('a post of words alone does', async () => {
  const alert = await makePrivate({ content: 'x' }).then(async (a) => a);
  expect(updatePost).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByPlaceholderText(/Share your travel moment/), ' ');
  await act(async () => { await fireEvent.press(screen.getByLabelText('Save changes')); });
  expect(updatePost).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('Empty caption', expect.any(String));
});

it('opened from a link there is no page below: after the save the post itself comes', async () => {
  mockBelow = false;
  await makePrivate({ content: 'x' });
  expect(router.replace).toHaveBeenCalledWith('/post/p1');
  expect(router.back).not.toHaveBeenCalled();
  mockBelow = true;
});

it('nothing can be typed or chosen that a save on its way would leave out', async () => {
  let answer!: (value: never) => void;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(updatePost).mockReturnValueOnce(new Promise(resolve => { answer = resolve as never; }));
  jest.mocked(getPostById).mockResolvedValue({ ok: true, data: { ...post, content: 'x' } } as never);
  await render(<EditPost />);
  const words = () => screen.getByPlaceholderText(/Share your travel moment/);
  await fireEvent.changeText(await screen.findByPlaceholderText(/Share your travel moment/), 'New words');
  const pressed = fireEvent.press(screen.getByLabelText('Save changes')); // ends with the save
  await waitFor(() => expect(words().props.editable).toBe(false));
  expect(screen.getByLabelText('Visibility: Private')).toBeDisabled();
  answer({ ok: false, message: 'offline' } as never);
  await pressed;
  await waitFor(() => expect(words().props).toMatchObject({ editable: true, value: 'New words' }));
  expect(alert).toHaveBeenCalledWith('Could not save', expect.any(String));
  expect(router.back).not.toHaveBeenCalled();
});
