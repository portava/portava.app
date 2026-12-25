/** A Wall postcard starts with its picture. Its date, "Not interested" and the button that opens the picture in full each have their own place on it. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { WallFeed } from '../WallFeed.tsx';

const item = (objectType: string) => ({
  projectionId: objectType, canonicalObjectId: objectType, objectType, publishedAt: '2026-12-01T12:00:00Z', visibility: 'public', actions: [],
  ...(objectType === 'postcard' ? { storyPresentation: true, media: [{ mediaId: 'm', kind: 'image', url: 'https://img.test/a.jpg' }] } : { text: 'post' }),
});
const at = (from: any) => { for (let up = from; up; up = up.parent) { const style = StyleSheet.flatten(up.props?.style); if (style?.position === 'absolute') return style; } return {}; };

it('nothing stands on anything else, and the control is not across the edge of a card', async () => {
  await render(<WallFeed items={[item('postcard'), item('social_post')] as any} mode="for_you" loading={false} refreshing={false} loadingMore={false} caughtUp={false} onEndReached={() => {}} onRefresh={() => {}} />);
  const date = at(screen.getByText('DEC 1'));
  expect([date.start, date.end, date.left, date.right]).toEqual([8, undefined, undefined, undefined]); // the full-screen button is at the end: 10 from the edge, 44 wide
  expect(at(screen.getByTestId('wall-not-interested-postcard')).end).toBeGreaterThanOrEqual(16 + 10 + 44);
  expect(at(screen.getByTestId('wall-not-interested-social_post')).end).toBeGreaterThanOrEqual(16); // the feed's own padding
});
