import React from 'react';
import { Pressable, Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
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
