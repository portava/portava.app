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

// The server fills the display name of somebody who shows none with the bare handle.
it('an author who shows no name is "@handle" once, seen and spoken; a name keeps the handle beside it', async () => {
  const by = (displayName: string) => ({ ...post('social_post'), actor: { userId: 'u1', displayName, handle: 'lab_ana' } }) as WallProjection;
  const view = await render(<WallObjectRenderer projection={by('lab_ana')} />);
  expect(screen.getByText('@lab_ana')).toBeTruthy();
  expect(screen.queryByText('lab_ana')).toBeNull();
  expect(screen.getByText(/^Posted /)).toBeTruthy();
  expect(screen.getByText('L', { includeHiddenElements: true })).toBeTruthy();
  expect(screen.getByTestId('wall-byline').props.accessibilityLabel).toMatch(/^@lab_ana, Posted /);
  await view.rerender(<WallObjectRenderer projection={by('Ana Reis')} />);
  expect(screen.getByText('Ana Reis')).toBeTruthy();
  expect(screen.getByTestId('wall-byline').props.accessibilityLabel).toMatch(/^Ana Reis, @lab_ana · Posted /);
});

it('a Postcard on the Wall names such an author the same way', async () => {
  await render(<WallObjectRenderer projection={{ ...post('postcard'), actor: { userId: 'u1', displayName: 'lab_ana', handle: 'lab_ana' } } as WallProjection} />);
  expect(screen.getByRole('button', { name: /^Postcard from/ }).props.accessibilityValue.text).toBe('@lab_ana, A long day in Kyoto');
});

it.each(['social_update', 'social_post'])('the words of a %s open it, and it closes again', async (objectType) => {
  await render(<WallObjectRenderer projection={post(objectType)} />);
  await fireEvent.press(screen.getByRole('button', { name: 'A long day in Kyoto' }));
  await fireEvent.press(screen.getByText('open post-1'));
  expect(screen.queryByText('open post-1')).toBeNull();
});
