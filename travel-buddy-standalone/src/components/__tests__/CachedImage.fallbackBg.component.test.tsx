/**
 * CachedImage's optional `fallbackBg` (census-media §31.13).
 *
 * When an image cannot load, CachedImage draws MediaFallback: a `haze` box
 * with the caption "Image unavailable". The caption was always `paper`, which
 * nobody can read on `haze` (1.19:1); it now takes the colour that reads on its
 * ground. Media's image sites pass `mute`, on which paper reads 5.27:1.
 *
 * Run with:  pnpm test:component
 */
import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { render } from '@testing-library/react-native';
import { CachedImage } from '../CachedImage.tsx';
import { color } from '../../theme/tokens.ts';

type Node = { props?: Record<string, unknown>; children?: Array<Node | string> | null };

/** The fallback box: the rendered node one of whose children is the caption. */
function boxOf(node: Node | null): Node | null {
  if (!node || typeof node !== 'object') return null;
  const kids = (node.children ?? []).filter((c): c is Node => typeof c !== 'string');
  if (kids.some((k) => (k.children ?? []).includes('Image unavailable'))) return node;
  for (const k of kids) { const hit = boxOf(k); if (hit) return hit; }
  return null;
}

async function fallbackBox(props: { fallbackBg?: string }) {
  const r = await render(<CachedImage source={{ uri: '' }} style={{ width: 120, height: 90 }} {...props} />);
  const caption = r.getByText('Image unavailable');
  const box = boxOf(r.toJSON() as unknown as Node);
  return {
    background: StyleSheet.flatten(box?.props?.style as StyleProp<ViewStyle>)?.backgroundColor,
    captionColor: StyleSheet.flatten(caption.props.style).color,
  };
}

describe('CachedImage fallbackBg', () => {
  it('without it, the fallback box stays `haze`, with a caption that can be read on it', async () => {
    expect(await fallbackBox({})).toEqual({ background: color.haze, captionColor: color.ink });
  });
  it('with it, the box takes the given ground and the caption is unchanged', async () => {
    expect(await fallbackBox({ fallbackBg: color.mute })).toEqual({ background: color.mute, captionColor: color.paper });
  });
  it('leaves the caption out of a picture too small for it, unless the caller names one', async () => {
    const small = await render(<CachedImage source={{ uri: '' }} style={{ width: 36, height: 36 }} />);
    expect(small.queryByText('Image unavailable')).toBeNull();
    const named = await render(<CachedImage source={{ uri: '' }} style={{ width: 36, height: 36 }} fallbackLabel="Map" />);
    expect(named.getByText('Map')).toBeTruthy();
  });
});
