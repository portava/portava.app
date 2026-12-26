/** A post of words only had nothing to press on the Wall: not for the rest of a long text, not for its comments. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — the post itself has its own suites; here only which one opens counts.
jest.mock('../../../../../components/PostTakeover.tsx', () => ({
  PostTakeover: ({ postId, onClose }: { postId: string; onClose: () => void }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text onPress={onClose}>{`open ${postId}`}</Text>;
  },
}));

import { WallObjectRenderer } from '../../WallObjectRenderer.tsx';
import type { WallProjection } from '../../../types/wallProjection.ts';

const post = (objectType: string) => ({
  projectionId: 'w1', objectType, canonicalObjectId: 'post-1', actor: { id: 'u1', displayName: 'Ana', handle: 'ana' },
  publishedAt: '2026-12-24T10:00:00Z', visibility: 'public', actions: [], text: 'A long day in Kyoto',
}) as unknown as WallProjection;

it.each(['social_update', 'social_post'])('the words of a %s open it, and it closes again', async (objectType) => {
  await render(<WallObjectRenderer projection={post(objectType)} />);
  await fireEvent.press(screen.getByRole('button', { name: 'A long day in Kyoto' }));
  await fireEvent.press(screen.getByText('open post-1'));
  expect(screen.queryByText('open post-1')).toBeNull();
});
