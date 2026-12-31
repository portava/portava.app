/** The sign of a stopped video: nothing lies on it, and it lies on nothing, whatever stands over the video beside it. */
import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { PlaySign, playerFeet, playSignAt, takenRoom, type Rect, type Size } from '../PlaySign.tsx';

const apart = (sign: { x: number; y: number; size: number }, r: Rect) => sign.x + sign.size <= r.x || sign.x >= r.x + r.width || sign.y + sign.size <= r.y || sign.y >= r.y + r.height;
const inside = (sign: { x: number; y: number; size: number }, box: Size) => sign.x >= 0 && sign.y >= 0 && sign.x + sign.size <= box.width && sign.y + sign.size <= box.height;
const plain = { fullscreen: false, signedIn: true, dubbing: false, fontScale: 1 };
/** As measured on a page 320 wide: the row, the note in two lines, a caption of three. */
const captions = { row: { width: 230, height: 44 }, words: { width: 296, height: 60 }, cue: { width: 288, height: 84 } };

it('stands in the middle, in its full size, while that is free', () => {
  expect(playSignAt({ width: 320, height: 400 }, takenRoom({ width: 320, height: 400 }, {}, plain))).toEqual({ x: 132, y: 172, size: 56 });
  // Full screen there is room for the note above and the caption below it.
  expect(playSignAt({ width: 320, height: 520 }, takenRoom({ width: 320, height: 520 }, { ...captions, seek: { width: 288, height: 52 } }, { ...plain, fullscreen: true }))).toEqual({ x: 132, y: 232, size: 56 });
});

it('is on nothing with captions on, in every size of player and of text, and close to the middle where there is room', () => {
  for (const [width, height] of [[320, 400], [390, 488], [320, 320], [390, 390], [358, 201], [320, 180]] as const) for (const fontScale of [1, 1.35, 2]) {
    const box = { width, height }, big = (s: Size) => ({ width: Math.min(width - 24, s.width * fontScale), height: s.height * fontScale });
    const taken = takenRoom(box, { row: { width: Math.min(width - 74, 230 * fontScale), height: Math.max(44, 16 + 20 * fontScale) }, words: big(captions.words), cue: big(captions.cue) }, { ...plain, fontScale });
    const at = playSignAt(box, taken);
    if (!at) continue;
    expect(inside(at, box)).toBe(true);
    for (const r of taken) expect(apart(at, r)).toBe(true);
  }
  const box = { width: 320, height: 400 }, at = playSignAt(box, takenRoom(box, captions, plain))!;
  expect(at.size).toBeGreaterThanOrEqual(44);
  expect(at.x + at.size / 2).toBe(160);
  expect(Math.abs(at.y + at.size / 2 - 200)).toBeLessThanOrEqual(12);
});

it('goes beside the buttons of the corner in a low video, and is not drawn at all where nothing is free', async () => {
  const low = { width: 280, height: 158 }, taken = takenRoom(low, { row: { width: 77, height: 44 } }, plain), at = playSignAt(low, taken)!;
  expect(at).not.toBeNull();
  for (const r of taken) expect(apart(at, r)).toBe(true);
  const none = { width: 120, height: 90 };
  await render(<PlaySign box={none} sizes={{ row: { width: 110, height: 80 } }} fullscreen={false} signedIn dubbing={false} />);
  expect(screen.queryByTestId('video-play-sign')).toBeNull();
});

it('a wide video on a phone says that it is stopped also while a caption leaves no place: the sign stands on the caption, and on nothing else', async () => {
  // As measured on the Wall on a page 320 wide, and a little wider.
  const usual = Dimensions.get('window'), text = (fontScale: number) => act(async () => { Dimensions.set({ window: { ...usual, fontScale }, screen: Dimensions.get('screen') }); });
  await text(1);
  for (const [box, cue] of [[{ width: 288, height: 162 }, { width: 256, height: 88 }], [{ width: 320, height: 180 }, { width: 288, height: 88 }]] as const) {
    const said = { row: { width: 214, height: 44 }, words: { width: 226, height: 42 }, cue };
    expect(playSignAt(box, takenRoom(box, said, plain))).toBeNull();
    const at = () => StyleSheet.flatten(screen.getByTestId('video-play-sign').props.style), sign = (sizes: object) => <PlaySign box={box} sizes={sizes} fullscreen={false} signedIn dubbing={false} />;
    const view = await render(sign(said)), there = at();
    for (const r of takenRoom(box, { ...said, cue: undefined }, plain)) expect(apart({ x: there.left, y: there.top, size: there.width }, r)).toBe(true);
    // The caption is drawn after the sign, and may not cover it.
    expect(StyleSheet.flatten(screen.getByTestId('video-play-sign').parent!.props.style).zIndex).toBe(1);
    // Between two captions it does not move.
    await view.rerender(sign({ ...said, cue: undefined })); expect(at()).toEqual(there);
    await view.rerender(sign(said)); expect(at()).toEqual(there);
    await view.unmount();
  }
  await text(usual.fontScale);
});

it('keeps clear of a message, of the button under it and of the language of the sound', () => {
  const box = { width: 320, height: 400 };
  const taken = takenRoom(box, { alert: { width: 300, height: 33 }, retry: { width: 180, height: 41 } }, { ...plain, dubbing: true }), at = playSignAt(box, taken)!;
  expect(taken).toHaveLength(6);
  for (const r of taken) expect(apart(at, r)).toBe(true);
});

it('stays where it is while the captions are asked for again, and moves only when something comes to lie on it', async () => {
  const box = { width: 320, height: 400 }, at = () => StyleSheet.flatten(screen.getByTestId('video-play-sign').props.style);
  const sign = (sizes: object) => <PlaySign box={box} sizes={sizes} fullscreen={false} signedIn dubbing={false} />;
  const view = await render(sign({ row: captions.row }));
  expect(at()).toMatchObject({ left: 132, top: 172, width: 56 });
  await view.rerender(sign(captions));
  const beside = at();
  expect(beside.top).toBeGreaterThan(172);
  await view.rerender(sign({ row: captions.row }));
  expect(at()).toEqual(beside);
  await view.rerender(sign(captions));
  expect(at()).toEqual(beside);
});

it('full screen the language of the sound stands above the bar of the position, and a caption above both', () => {
  expect(playerFeet(undefined, true)).toEqual({ audio: 12, cue: 76, alert: 50, retry: 150 });
  for (const dubbing of [true, false]) {
    const box = { width: 390, height: 760 }, seek = { width: 358, height: 72 }, cue = { width: 300, height: 64 };
    const taken = takenRoom(box, { seek, cue }, { ...plain, fullscreen: true, dubbing });
    for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
  }
});
