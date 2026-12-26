/** A post that is only a photo has no words to write, and its author can still change who sees it. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import EditPost from '../edit/[id].tsx';
import { getPostById, updatePost } from '../../../src/services/posts.ts';

jest.mock('../../../src/services/posts.ts', () => ({ ...jest.requireActual('../../../src/services/posts.ts'), getPostById: jest.fn(), updatePost: jest.fn(async () => ({ ok: true })) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'p1' }), router: { back: jest.fn() } }));
// NOTE: intentionally exhaustive — userId is the only session field the page reads.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'a' }) }));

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
