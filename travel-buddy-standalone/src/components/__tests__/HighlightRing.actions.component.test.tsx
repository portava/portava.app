import React from 'react';
import { Pressable, Text } from 'react-native';
import { fireEvent, render, userEvent } from '@testing-library/react-native';
import { HighlightRing } from '../HighlightRing.tsx';

it('lets the profile and highlight viewer be activated separately', async () => {
  const open = jest.fn();
  const profile = jest.fn();
  const view = await render(
    <HighlightRing hasActive allViewed size={48} onPress={open} accessibilityLabel="Rae highlights">
      <Pressable accessibilityRole="button" onPress={profile}><Text>Rae profile</Text></Pressable>
    </HighlightRing>,
  );
  await fireEvent.press(view.getByRole('button', { name: 'Rae profile' }));
  expect(open).not.toHaveBeenCalled();
  await fireEvent(view.getByRole('button', { name: 'Rae highlights' }), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
  expect(open).toHaveBeenCalledTimes(1);
  expect(profile).toHaveBeenCalledTimes(1);
});

it('lets a tap on the picture through to the circle around it when the ring has no press of its own', async () => {
  const open = jest.fn();
  const view = await render(
    <Pressable onPress={open}>
      <HighlightRing hasActive allViewed size={48}><Text>picture</Text></HighlightRing>
    </Pressable>,
  );
  await userEvent.setup().press(view.getByText('picture')); // a real tap: the innermost part that takes it gets it
  expect(open).toHaveBeenCalledTimes(1);
});
