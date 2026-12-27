import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { DiscoveryEventPostCard } from '../DiscoveryEventPostCard.tsx';
import type { DiscoveryEventPost } from '../../../services/discovery.ts';

const post = (ageMs: number): DiscoveryEventPost => ({
  id: 'p', authorId: 'a', content: 'Setting up', mediaUrls: [], venueName: null, locationCity: 'Lisbon', publicLat: null, publicLng: null,
  createdAt: new Date(Date.now() - ageMs).toISOString(), likeCount: 0, commentCount: 0, linkedEventId: null, linkedEventTitle: null, venueLabel: null, sourceKind: 'venue_category',
});

// A fresh post said "0m ago"; a phone whose clock is behind the server's said "-1m ago".
it.each([[5_000, 'just now'], [-40_000, 'just now'], [3 * 60_000 + 5_000, '3m ago']])('a post of %d ms says %s', async (age, text) => {
  await render(<DiscoveryEventPostCard post={post(age)} />);
  expect(screen.getByText(text)).toBeTruthy();
});
