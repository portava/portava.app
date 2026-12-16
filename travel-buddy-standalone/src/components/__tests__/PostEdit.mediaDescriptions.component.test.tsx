import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import EditPostScreen from '../../../app/post/edit/[id].tsx';
import { getPostById } from '../../services/posts.ts';
import { updateMediaDescription } from '../../services/postcards.ts';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn() }, useLocalSearchParams: () => ({ id: 'post-one' }),
}));
jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ userId: 'owner' }),
}));
jest.mock('../../services/posts.ts', () => ({
  ...jest.requireActual('../../services/posts.ts'),
  getPostById: jest.fn(), updatePost: jest.fn(),
}));
jest.mock('../../services/postcards.ts', () => ({
  ...jest.requireActual('../../services/postcards.ts'),
  updateMediaDescription: jest.fn(),
}));

it('lets the owner edit one attachment and only sends the changed description fields', async () => {
  (getPostById as jest.Mock).mockResolvedValue({ ok: true, data: {
    id: 'post-one', authorId: 'owner', visibility: 'public', content: '', media: [
      { id: 'photo-one', media_type: 'image', caption: 'Original', altText: null },
    ],
  } });
  (updateMediaDescription as jest.Mock).mockResolvedValue({ ok: true });
  await render(<EditPostScreen />);
  const field = await screen.findByLabelText('Photo 1 alt text');
  await fireEvent.changeText(field, 'A ramp beside the entrance');
  await fireEvent.press(screen.getByText('Save photo 1 description'));
  await waitFor(() => expect(updateMediaDescription).toHaveBeenCalledWith('post-one', 'photo-one', {
    altText: 'A ramp beside the entrance',
  }));
  expect(screen.getByLabelText('Photo 1 caption').props.value).toBe('Original');
});
