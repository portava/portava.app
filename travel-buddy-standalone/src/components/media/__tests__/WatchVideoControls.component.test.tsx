/** The controls of a video on Watch lie in the words over it, where a finger reaches them, and not under the layer that takes every touch. */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { useOnWatch, useWatchHas, WatchControls, WatchCue, WatchSlot } from '../WatchVideoControls.tsx';

const pressed = jest.fn();
const Button = ({ name }: { name: string }) => <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={() => pressed(name)}><Text>{name}</Text></Pressable>;
function Video({ id, playing = true, captions = true, cue = 'Hello there' }: { id?: string; playing?: boolean; captions?: boolean; cue?: string | null }) {
  const watch = useOnWatch(id);
  return (
    <View testID="video">
      {playing ? <>
        {captions ? <WatchSlot id={id} part="cue">{cue === null ? null : <Text>{cue}</Text>}</WatchSlot> : null}
        <WatchSlot id={id} part="captions" style={{ top: 12 }}><Button name={watch ? 'Captions' : 'CC On'} /></WatchSlot>
        <WatchSlot id={id} part="recovery"><Text>Original audio is still playing.</Text><Button name="Retry" /></WatchSlot>
        <WatchSlot id={id} part="privacy"><Button name="Manage AI audio permission" /></WatchSlot>
      </> : null}
    </View>
  );
}
function Words({ id, own = false, paused = false }: { id: string; own?: boolean; paused?: boolean }) {
  const on = useWatchHas(id, 'cue');
  return <View testID="words"><Text>{on ? 'captions are on' : 'captions are off'}</Text><WatchControls id={id} own={own} /><WatchCue id={id} below={100} above={300} width={300} paused={paused} /></View>;
}
const words = () => within(screen.getByTestId('words')), video = () => within(screen.getByTestId('video'));
beforeEach(() => pressed.mockClear());

it('shows the controls and the timed caption in the words, and each of them once', async () => {
  await render(<><Video id="v1" /><Words id="v1" /></>);
  expect(video().queryAllByRole('button')).toHaveLength(0);
  await fireEvent.press(words().getByRole('button', { name: 'Captions' }));
  expect(pressed).toHaveBeenCalledWith('Captions');
  expect(words().getByText('Hello there')).toBeTruthy();
  expect(screen.getAllByText('Hello there')).toHaveLength(1);
  expect(words().getByText('captions are on')).toBeTruthy();
  expect(words().getByText('Original audio is still playing.')).toBeTruthy();
});

it('follows what the video says now, and takes the caption away when captions go off', async () => {
  const view = await render(<><Video id="v1" /><Words id="v1" /></>);
  await view.rerender(<><Video id="v1" cue="And now this" /><Words id="v1" /></>);
  expect(words().getByText('And now this')).toBeTruthy();
  expect(screen.queryByText('Hello there')).toBeNull();
  await view.rerender(<><Video id="v1" captions={false} /><Words id="v1" /></>);
  expect(screen.queryByText('And now this')).toBeNull();
  expect(words().getByText('captions are off')).toBeTruthy();
});

it('offers the permission for AI audio to whoever made the video and to nobody else', async () => {
  const view = await render(<><Video id="v1" /><Words id="v1" /></>);
  expect(screen.queryByRole('button', { name: 'Manage AI audio permission' })).toBeNull();
  await view.rerender(<><Video id="v1" /><Words id="v1" own /></>);
  expect(words().getByRole('button', { name: 'Manage AI audio permission' })).toBeTruthy();
});

it('a paused video takes its controls with it, and their room stays so that the words do not jump', async () => {
  const view = await render(<><Video id="v1" /><Words id="v1" /></>);
  await view.rerender(<><Video id="v1" playing={false} /><Words id="v1" /></>);
  expect(words().queryAllByRole('button')).toHaveLength(0);
  expect(screen.getByTestId('watch-video-controls')).toBeTruthy();
});

it('one video says nothing over another, and a video without such controls has no empty row', async () => {
  await render(<><Video id="v1" /><Words id="v2" /></>);
  expect(screen.queryByTestId('watch-video-controls')).toBeNull();
  // No words host the first one: its controls stay inside it.
  expect(video().getByRole('button', { name: 'CC On' })).toBeTruthy();
});

it('in every other player the controls stay where they were', async () => {
  await render(<Video />);
  expect(video().getByRole('button', { name: 'CC On' })).toBeTruthy();
  expect(video().getByText('Hello there')).toBeTruthy();
});

it('on a low screen its row and the row of the place are one', async () => {
  const both = (oneRow: boolean) => <><Video id="v1" /><WatchControls id="v1" own={false} oneRow={oneRow}><Button name="Trip" /></WatchControls></>;
  const view = await render(both(false));
  const row = () => within(screen.getByTestId('watch-video-controls'));
  expect(row().queryByRole('button', { name: 'Trip' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Trip' })).toBeTruthy();
  await view.rerender(both(true));
  expect(row().getByRole('button', { name: 'Trip' })).toBeTruthy();
  expect(row().getByRole('button', { name: 'Captions' })).toBeTruthy();
});

it('a stopped video says so at its caption, and also between two of them and without captions', async () => {
  const mark = () => screen.queryByTestId('watch-paused', { includeHiddenElements: true });
  // At the edge of a caption it reaches over it a little. Alone it must not, because the words of the post are below.
  const overTheEdge = () => (StyleSheet.flatten(mark()!.props.style).marginBottom ?? 0) < 0;
  const view = await render(<><Video id="v1" /><Words id="v1" /></>);
  expect(mark()).toBeNull();
  await view.rerender(<><Video id="v1" /><Words id="v1" paused /></>);
  expect(mark()).toHaveTextContent('Paused');
  expect(overTheEdge()).toBe(true);
  expect(words().getByText('Hello there')).toBeTruthy();
  await view.rerender(<><Video id="v1" cue={null} /><Words id="v1" paused /></>);
  expect(mark()).toHaveTextContent('Paused');
  expect(overTheEdge()).toBe(false);
  await view.rerender(<><Video id="v1" captions={false} /><Words id="v1" paused /></>);
  expect(mark()).toHaveTextContent('Paused');
  expect(overTheEdge()).toBe(false);
});

it('the caption has the room between the bars and the words, stands at its foot, and grows down and never over the bars', async () => {
  await render(<><Video id="v1" /><Words id="v1" /></>);
  const inner = screen.getByText('Hello there').parent!, outer = inner.parent!;
  expect(StyleSheet.flatten(outer.props.style)).toMatchObject({ position: 'absolute', top: 100, bottom: 300 });
  // A flex-end column would push a long caption up and out of its box. One that is at least as high as the box hangs from the top.
  expect(StyleSheet.flatten(inner.props.style)).toMatchObject({ minHeight: '100%', justifyContent: 'flex-end' });
  expect(StyleSheet.flatten(inner.props.style)).not.toHaveProperty('height');
});

it('the buttons of the place stay the same when the first button of the captions comes in', async () => {
  // They hold the sheet of "Event", which closed under the finger at that moment.
  const mounted = jest.fn();
  const Place = () => { React.useEffect(() => { mounted(); }, []); return <Button name="Event" />; };
  const page = (loaded: boolean) => <>{loaded ? <Video id="v9" /> : null}<View key="words"><WatchControls id="v9" own={false}><Place /></WatchControls></View></>;
  await render(page(false));
  expect(screen.queryByRole('button', { name: 'Captions' })).toBeNull();
  await screen.rerender(page(true));
  expect(screen.getByRole('button', { name: 'Captions' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Event' })).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);
});
