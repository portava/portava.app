/** In a browser: the words over the next video, drawn ahead by the list, cannot be reached with the Tab key before the video is there. */
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { useInertOutOfSight, useTellSight } from '../WatchVideoControls.tsx';

const Video = ({ id, seen }: { id: string; seen: boolean }) => { useTellSight(id, seen); return null; };
const Words = ({ id }: { id: string }) => <View testID={id} {...useInertOutOfSight(id)} />;

it('only the words of the video on the screen can be reached, and it follows the scroll', async () => {
  const page = document.body.appendChild(document.createElement('div')), root = createRoot(page);
  const show = (seen: string | null) => act(async () => { root.render(<>{['a', 'b'].map(id => <React.Fragment key={id}><Video id={id} seen={seen === id} /><Words id={id} /></React.Fragment>)}</>); });
  const shut = () => ['a', 'b'].filter(id => page.querySelector(`[data-testid="${id}"]`)!.hasAttribute('inert'));
  await show('a');
  expect(shut()).toEqual(['b']);
  await show('b');
  expect(shut()).toEqual(['a']);
  await act(async () => { root.unmount(); });
});
